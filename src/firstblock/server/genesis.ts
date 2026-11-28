import { PublicKey } from "@solana/web3.js";
import type {
  Connection,
  ParsedInstruction,
  ParsedTransactionWithMeta,
  PartiallyDecodedInstruction,
  TokenBalance,
} from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import bs58 from "bs58";
import { chain, signatureBytes } from "./chain";
import { pump } from "./pump";

const createNames = new Set(["create", "create_v2", "create_v3"]);
const buyNames = new Set([
  "buy",
  "buy_v2",
  "buy_v3",
  "buy_exact_sol_in",
  "buy_exact_quote_in_v2",
  "buy_exact_quote_in_v3",
]);
const definitions = new Map(
  pump.pumpIdl.instructions
    .filter(({ name }) => createNames.has(name) || buyNames.has(name))
    .map((ix) => [Buffer.from(ix.discriminator).toString("hex"), ix]),
);

type Instruction = ParsedInstruction | PartiallyDecodedInstruction;
type Tx = Pick<ParsedTransactionWithMeta, "transaction" | "meta">;

export interface Creation {
  type: string;
  signature: string;
  slot: number;
  blockTime: number | null;
  creator: string | null;
  creatorSigned: boolean;
  authority: string | null;
  name: string | null;
  symbol: string | null;
  uri: string | null;
  decimals: number | null;
  tokenProgram: string;
  curveOwner: string | null;
  creatorHoldingsRaw: string | null;
}

export interface GenesisAnalysis {
  creation: Creation | null;
  completeness: "Complete" | "Partial Data" | "Unavailable";
  buyCoverage: "Complete" | "Partial Data" | "Unavailable";
  notes: string[];
  distribution: { owner: string; amountRaw: string }[];
  buys: {
    signature: string;
    buyer: string;
    instructions: number;
    netAmountRaw: string | null;
  }[];
  observedSupplyRaw: string | null;
  walletSupplyRaw: string | null;
  curveReserveRaw: string | null;
  creatorSlotHoldingsRaw: string | null;
  top1: string | null;
  top5: string | null;
}

const tokenProgramName = (id: string) =>
  id === TOKEN_2022_PROGRAM_ID.toBase58() ? "SPL Token-2022" : "SPL Token";
const instructions = (tx: Tx): Instruction[] => [
  ...tx.transaction.message.instructions,
  ...(tx.meta?.innerInstructions ?? []).flatMap((item) => item.instructions),
];

function pumpInstruction(ix: Instruction) {
  if ("parsed" in ix || !ix.programId.equals(pump.PUMP_PROGRAM_ID)) return null;
  let data: Buffer;
  try {
    data = Buffer.from(bs58.decode(ix.data));
  } catch {
    return null;
  }
  const def = definitions.get(data.subarray(0, 8).toString("hex"));
  if (!def) return null;
  const account = (...names: string[]) =>
    ix.accounts[
      def.accounts.findIndex(({ name }) => names.includes(name))
    ]?.toBase58();
  return { name: def.name, data, account };
}

function pumpCreateArgs(data: Buffer) {
  let offset = 8;
  const string = () => {
    const length = data.readUInt32LE(offset);
    offset += 4;
    if (length > 200 || offset + length > data.length)
      throw new Error("Invalid Pump string");
    const text = data.toString("utf8", offset, offset + length);
    offset += length;
    return text;
  };
  try {
    const name = string();
    const symbol = string();
    const uri = string();
    const creator = new PublicKey(
      data.subarray(offset, offset + 32),
    ).toBase58();
    return { name, symbol, uri, creator };
  } catch {
    return null;
  }
}

function balances(list: TokenBalance[] | null | undefined, mint: string) {
  return list?.filter((balance) => balance.mint === mint) ?? [];
}

function creationHoldings(tx: Tx, mint: string, owner: string) {
  const post = balances(tx.meta?.postTokenBalances, mint);
  if (
    !post.length ||
    post.some((item) => !item.owner && item.uiTokenAmount.amount !== "0")
  )
    return null;
  return post
    .reduce(
      (total, item) =>
        total + (item.owner === owner ? BigInt(item.uiTokenAmount.amount) : 0n),
      0n,
    )
    .toString();
}

export function readCreation(
  tx: ParsedTransactionWithMeta | null,
  mint: string,
): Creation | null {
  if (!tx?.meta || tx.meta.err || !tx.transaction.signatures[0]) return null;
  const list = instructions(tx);
  const base = {
    signature: tx.transaction.signatures[0],
    slot: tx.slot,
    blockTime: tx.blockTime ?? null,
  };
  for (const ix of list) {
    const parsed = pumpInstruction(ix);
    if (
      !parsed ||
      !createNames.has(parsed.name) ||
      parsed.account("mint", "base_mint") !== mint
    )
      continue;
    const args = pumpCreateArgs(parsed.data);
    const creator = args?.creator ?? null;
    const program = parsed.account("token_program", "base_token_program");
    return {
      ...base,
      type: "pump:" + parsed.name,
      name: args?.name ?? null,
      symbol: args?.symbol ?? null,
      uri: args?.uri ?? null,
      creator,
      creatorSigned:
        !!creator &&
        tx.transaction.message.accountKeys.some(
          (key) => key.signer && key.pubkey.toBase58() === creator,
        ),
      authority: null,
      decimals:
        balances(tx.meta.postTokenBalances, mint)[0]?.uiTokenAmount.decimals ??
        null,
      tokenProgram: program ? tokenProgramName(program) : "Unavailable",
      curveOwner: parsed.account("bonding_curve") ?? null,
      creatorHoldingsRaw: creator ? creationHoldings(tx, mint, creator) : null,
    };
  }
  for (const ix of list) {
    if (
      !("parsed" in ix) ||
      (!ix.programId.equals(TOKEN_PROGRAM_ID) &&
        !ix.programId.equals(TOKEN_2022_PROGRAM_ID))
    )
      continue;
    const { type, info } = ix.parsed;
    if (
      !["initializeMint", "initializeMint2"].includes(type) ||
      info?.mint !== mint
    )
      continue;
    return {
      ...base,
      type,
      creator: null,
      creatorSigned: false,
      authority:
        typeof info.mintAuthority === "string" ? info.mintAuthority : null,
      name: null,
      symbol: null,
      uri: null,
      decimals: typeof info.decimals === "number" ? info.decimals : null,
      tokenProgram: tokenProgramName(ix.programId.toBase58()),
      curveOwner: null,
      creatorHoldingsRaw: null,
    };
  }
  return null;
}

const txConfig = {
  commitment: "finalized",
  maxSupportedTransactionVersion: 1,
} as const;

export async function lookupCreation(
  rpc: Connection,
  mint: PublicKey,
  knownSignature?: string,
) {
  const address = mint.toBase58();
  if (knownSignature) {
    signatureBytes(knownSignature);
    const tx = await rpc.getParsedTransaction(knownSignature, txConfig);
    const creation = readCreation(tx, address);
    return {
      tx,
      creation,
      note: creation
        ? null
        : "The supplied signature did not return a finalized creation for this mint.",
    };
  }

  let before: string | undefined;
  for (let page = 0; page < 4; page++) {
    const batch = await rpc.getSignaturesForAddress(
      mint,
      { before, limit: 1_000 },
      "finalized",
    );
    if (!batch.length && !before)
      return {
        tx: null,
        creation: null,
        note: "The RPC returned no finalized history for this mint.",
      };
    if (batch.length < 1_000) {
      // When a page ends exactly at the boundary, the previous page's last signature is the earliest known one.
      const candidates = batch.length
        ? batch
            .slice(-20)
            .reverse()
            .filter((item) => !item.err)
            .map((item) => item.signature)
        : before
          ? [before]
          : [];
      for (let start = 0; start < candidates.length; start += 4) {
        const results = await Promise.allSettled(
          candidates
            .slice(start, start + 4)
            .map((id) => rpc.getParsedTransaction(id, txConfig)),
        );
        for (const result of results) {
          if (result.status !== "fulfilled") continue;
          const tx = result.value;
          const creation = readCreation(tx, address);
          if (creation) return { tx, creation, note: null };
        }
      }
      return {
        tx: null,
        creation: null,
        note: "A supported creation instruction was unavailable in archived history. Supply a known creation signature if you have one.",
      };
    }
    before = batch.at(-1)?.signature;
  }
  return {
    tx: null,
    creation: null,
    note: "The creation is beyond this lookup’s 4,000-signature limit. Supply the creation signature to inspect its slot.",
  };
}

type BalanceMeta = {
  preTokenBalances?: TokenBalance[] | null;
  postTokenBalances?: TokenBalance[] | null;
};
type AccountBalance = { amount: bigint; owner: string | null };

function applyBalances(
  meta: BalanceMeta,
  keys: string[],
  mint: string,
  target: Map<string, AccountBalance>,
) {
  const pre = balances(meta.preTokenBalances, mint);
  const post = balances(meta.postTokenBalances, mint);
  const after = new Set(post.map((item) => item.accountIndex));
  let complete =
    Array.isArray(meta.preTokenBalances) &&
    Array.isArray(meta.postTokenBalances);
  for (const item of pre) {
    const key = keys[item.accountIndex];
    if (!key || (!target.has(key) && item.uiTokenAmount.amount !== "0"))
      complete = false;
    if (key && !after.has(item.accountIndex)) target.delete(key);
  }
  for (const item of post) {
    const key = keys[item.accountIndex];
    if (!key) {
      complete = false;
      continue;
    }
    const prior = target.get(key);
    const amount = BigInt(item.uiTokenAmount.amount);
    const owner = item.owner ?? prior?.owner ?? null;
    if (!owner && amount > 0n) complete = false;
    target.set(key, { amount, owner });
  }
  return { complete, observed: !!(pre.length || post.length) };
}

function percent(amount: bigint, total: bigint) {
  if (!total) return null;
  const hundredths = (amount * 10_000n) / total;
  return (Number(hundredths) / 100).toFixed(2) + "%";
}

function buysFor(tx: Tx, mint: string) {
  const items: GenesisAnalysis["buys"] = [];
  const buyers = new Map<string, number>();
  for (const ix of instructions(tx)) {
    const parsed = pumpInstruction(ix);
    const buyer = parsed?.account("user");
    if (
      parsed &&
      buyer &&
      buyNames.has(parsed.name) &&
      parsed.account("mint", "base_mint") === mint
    ) {
      buyers.set(buyer, (buyers.get(buyer) ?? 0) + 1);
    }
  }
  const pre = balances(tx.meta?.preTokenBalances, mint);
  const post = balances(tx.meta?.postTokenBalances, mint);
  const usable =
    Array.isArray(tx.meta?.preTokenBalances) &&
    Array.isArray(tx.meta?.postTokenBalances) &&
    [...pre, ...post].every(
      (row) => row.owner || row.uiTokenAmount.amount === "0",
    );
  const holdings = (rows: TokenBalance[], owner: string) =>
    rows.reduce(
      (sum, row) =>
        sum + (row.owner === owner ? BigInt(row.uiTokenAmount.amount) : 0n),
      0n,
    );
  for (const [buyer, count] of buyers) {
    items.push({
      signature: tx.transaction.signatures[0],
      buyer,
      instructions: count,
      netAmountRaw:
        usable && pre.length + post.length
          ? (holdings(post, buyer) - holdings(pre, buyer)).toString()
          : null,
    });
  }
  return items;
}

export async function analyzeGenesis(
  mint: PublicKey,
  knownSignature?: string,
): Promise<GenesisAnalysis> {
  const rpc = await chain();
  const address = mint.toBase58();
  const { tx, creation, note } = await lookupCreation(
    rpc,
    mint,
    knownSignature,
  );
  const result: GenesisAnalysis = {
    creation,
    completeness: "Unavailable",
    buyCoverage: "Unavailable",
    notes: note ? [note] : [],
    distribution: [],
    buys: [],
    observedSupplyRaw: null,
    walletSupplyRaw: null,
    curveReserveRaw: null,
    creatorSlotHoldingsRaw: null,
    top1: null,
    top5: null,
  };
  if (!creation || !tx?.meta) return result;

  const entries = new Map<string, AccountBalance>();
  let observed = false;
  let complete = true;
  const apply = (meta: BalanceMeta, keys: string[]) => {
    const coverage = applyBalances(meta, keys, address, entries);
    observed ||= coverage.observed;
    complete &&= coverage.complete;
  };
  const block = await rpc
    .getParsedBlock(creation.slot, {
      ...txConfig,
      transactionDetails: "accounts",
      rewards: false,
    })
    .catch(() => null);
  const startIndex =
    block?.transactions.findIndex(
      ({ transaction }) => transaction.signatures[0] === creation.signature,
    ) ?? -1;
  const details = [tx];
  let buyComplete = startIndex >= 0 && Array.isArray(tx.meta.innerInstructions);
  if (!block || startIndex < 0) {
    result.notes.push(
      "Full genesis-slot data could not be retrieved. The creation transaction is shown by itself.",
    );
    complete = false;
    apply(
      tx.meta,
      tx.transaction.message.accountKeys.map(({ pubkey }) => pubkey.toBase58()),
    );
  } else {
    const candidates: string[] = [];
    // Use every available account balance in the slot. Fetch instruction bodies only for matching transactions.
    for (const [index, item] of block.transactions.entries()) {
      if (index < startIndex) continue;
      const { meta, transaction } = item;
      const keys = transaction.accountKeys.map(({ pubkey }) =>
        pubkey.toBase58(),
      );
      if (!meta) {
        complete = false;
        buyComplete = false;
        continue;
      }
      if (meta.err) continue;
      const knownAccount = keys.some(
        (key) =>
          key === address || key === creation.curveOwner || entries.has(key),
      );
      const tokenBalance = !!(
        balances(meta.preTokenBalances, address).length ||
        balances(meta.postTokenBalances, address).length
      );
      if (index !== startIndex && !knownAccount && !tokenBalance) continue;
      apply(meta, keys);
      if (
        index !== startIndex &&
        keys.includes(pump.PUMP_PROGRAM_ID.toBase58())
      )
        candidates.push(transaction.signatures[0]);
    }
    const maxDetails = 12;
    if (candidates.length > maxDetails) {
      buyComplete = false;
      result.notes.push(
        "Buy instructions are shown for the first 12 additional matching transactions in this slot.",
      );
    }
    for (
      let start = 0;
      start < Math.min(candidates.length, maxDetails);
      start += 4
    ) {
      const resolved = await Promise.allSettled(
        candidates
          .slice(start, Math.min(start + 4, maxDetails))
          .map((id) => rpc.getParsedTransaction(id, txConfig)),
      );
      for (const item of resolved) {
        if (item.status === "fulfilled" && item.value?.meta) {
          details.push(item.value);
          if (!Array.isArray(item.value.meta.innerInstructions))
            buyComplete = false;
        } else {
          buyComplete = false;
        }
      }
    }
  }

  result.buys = details.flatMap((item) => buysFor(item, address));
  result.buyCoverage = buyComplete ? "Complete" : "Partial Data";
  if (!buyComplete && block && startIndex >= 0)
    result.notes.push("Some genesis-slot buy instruction data is unavailable.");
  if (!observed) {
    result.notes.push(
      "Token balance metadata is unavailable for this mint in the returned transactions.",
    );
    return result;
  }
  if (!complete && startIndex >= 0)
    result.notes.push(
      "Some token balances or wallet owners are missing from the genesis slot.",
    );

  const wallets = new Map<string, bigint>();
  let reserve = 0n;
  let total = 0n;
  for (const { amount, owner } of entries.values()) {
    total += amount;
    if (!owner || amount <= 0n) continue;
    if (owner === creation.curveOwner) reserve += amount;
    else wallets.set(owner, (wallets.get(owner) ?? 0n) + amount);
  }
  const sorted = [...wallets].sort((a, b) =>
    a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] > b[1] ? -1 : 1,
  );
  const walletSupply = sorted.reduce((sum, [, amount]) => sum + amount, 0n);
  result.completeness = complete ? "Complete" : "Partial Data";
  result.distribution = sorted
    .slice(0, 40)
    .map(([owner, amount]) => ({ owner, amountRaw: amount.toString() }));
  result.observedSupplyRaw = total.toString();
  result.walletSupplyRaw = walletSupply.toString();
  result.curveReserveRaw = creation.curveOwner ? reserve.toString() : null;
  result.creatorSlotHoldingsRaw = creation.creator
    ? (wallets.get(creation.creator)?.toString() ?? (complete ? "0" : null))
    : null;
  result.top1 = percent(sorted[0]?.[1] ?? 0n, walletSupply);
  result.top5 = percent(
    sorted.slice(0, 5).reduce((sum, [, amount]) => sum + amount, 0n),
    walletSupply,
  );
  return result;
}
