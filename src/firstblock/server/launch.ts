import { randomUUID } from "node:crypto";
import {
  PACKET_DATA_SIZE,
  PublicKey,
  SendTransactionError,
  Transaction,
} from "@solana/web3.js";
import bs58 from "bs58";
import type {
  LaunchManifest,
  LaunchProgress,
  ProofStatus,
  QuotePreview,
} from "../types";
import {
  canonicalManifest,
  chain,
  publicKey,
  sha256,
  simulateCost,
  verifyManifest,
} from "./chain";
import { missingLaunchSettings } from "./env";
import { lookupCreation, readCreation } from "./genesis";
import type { Creation } from "./genesis";
import { AppError } from "./http";
import { launchForm, pinMetadata } from "./metadata";
import {
  BN,
  launchInstructions,
  readInstructions,
  transactionFor,
  writeInstructions,
} from "./pump";
import {
  insertQuote,
  limitUpload,
  readRecord,
  recentRecords,
  saveOutcome,
  savePreparation,
  saveSubmission,
} from "./records";
import type { RecordRow } from "./records";

const timeToSign = 8 * 60_000;
const txConfig = {
  commitment: "finalized",
  maxSupportedTransactionVersion: 1,
} as const;

function encodeUnsigned(tx: Transaction) {
  try {
    return tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString("base64");
  } catch {
    throw new AppError(
      422,
      "The launch exceeds Solana’s transaction size limit. Shorten the name or symbol, or try a zero initial buy.",
    );
  }
}

export async function quoteLaunch(
  request: Request,
  clientAddress: string,
): Promise<QuotePreview> {
  const missing = missingLaunchSettings();
  if (missing.length)
    throw new AppError(
      503,
      "Launch setup is required. Configure " + missing.join(", ") + ".",
    );
  const fields = await launchForm(request);
  const mint = publicKey(fields.mint);
  const user = publicKey(fields.wallet, "wallet address");
  if (
    !PublicKey.isOnCurve(mint.toBytes()) ||
    !PublicKey.isOnCurve(user.toBytes()) ||
    mint.equals(user)
  ) {
    throw new AppError(422, "Choose a signing wallet and a new mint address.");
  }
  await limitUpload(clientAddress);
  const rpc = await chain();
  const [balance, account] = await Promise.all([
    rpc.getBalanceAndContext(user, "confirmed"),
    rpc.getAccountInfo(mint, "confirmed"),
  ]);
  if (account)
    throw new AppError(409, "The proposed mint address is already in use.");
  if (BigInt(balance.value) <= BigInt(fields.lamports))
    throw new AppError(
      422,
      "The wallet needs enough SOL to cover the buy cap, account deposits, and transaction fee.",
    );
  const uri = await pinMetadata(fields);
  const block = await rpc.getLatestBlockhash("confirmed");
  const plan = await launchInstructions(
    rpc,
    {
      mint,
      user,
      name: fields.name,
      symbol: fields.symbol,
      uri,
      cap: new BN(fields.lamports),
    },
    block,
  );
  const tx = transactionFor(user, block, plan.instructions);
  const wire = encodeUnsigned(tx);
  const estimated = await simulateCost(rpc, wire, user, balance.context.slot);
  if (estimated.err) {
    const reason = JSON.stringify(estimated.err);
    throw new AppError(
      422,
      "Mainnet simulation failed (" +
        reason.slice(0, 160) +
        "). Check the wallet’s SOL balance and the initial buy amount before retrying.",
    );
  }
  const before =
    estimated.value.preBalances?.[0] ??
    (balance.context.slot === estimated.slot ? balance.value : undefined);
  const after =
    estimated.value.postBalances?.[0] ??
    estimated.value.accounts?.[0]?.lamports;
  const fee =
    estimated.value.fee ??
    (await rpc.getFeeForMessage(tx.compileMessage(), "confirmed")).value;
  if (typeof before !== "number" || typeof after !== "number" || fee === null) {
    throw new AppError(
      503,
      "The RPC did not return the data needed to estimate the transaction cost.",
    );
  }
  const debit = BigInt(before) - BigInt(after);
  const nonBuy = debit - BigInt(plan.buyDebit) - BigInt(fee);
  if (nonBuy < 0n) {
    throw new AppError(
      409,
      "The RPC could not reconcile the quoted costs. Preview the launch again.",
    );
  }

  const manifest: LaunchManifest = {
    purpose: "FIRSTBLOCK Launch Manifest",
    manifestVersion: 1,
    network: "solana:mainnet",
    developerWallet: user.toBase58(),
    tokenName: fields.name,
    tokenSymbol: fields.symbol,
    mintAddress: mint.toBase58(),
    metadataUri: uri,
    declaredInitialBuyLamports: fields.lamports,
    declaredInitialHoldingsRaw: plan.holdings,
    developerCommitment: fields.commitment,
    timestamp: new Date().toISOString(),
  };
  const quoteId = randomUUID();
  const expiresAt = Date.now() + timeToSign;
  const canonical = canonicalManifest(manifest);
  const manifestHash = sha256(canonical);
  await insertQuote({
    mint: manifest.mintAddress,
    quoteId,
    expiresAt,
    canonical,
    manifestHash,
    instructions: writeInstructions(plan.instructions),
  });
  return {
    quoteId,
    manifest,
    canonical,
    manifestHash,
    networkFeeLamports: String(fee),
    estimatedDebitLamports: debit.toString(),
    estimatedNonBuyDebitLamports: nonBuy.toString(),
    estimatedBuyDebitLamports: plan.buyDebit,
    expiresAt,
  };
}

async function quoteRecord(value: unknown) {
  if (typeof value !== "string" || !/^[0-9a-f-]{36}$/.test(value))
    throw new AppError(404, "This launch preview is unavailable.");
  const record = await readRecord({ quoteId: value });
  if (!record) throw new AppError(404, "This launch preview is unavailable.");
  return record;
}

export async function prepareLaunch(data: Record<string, unknown>) {
  const record = await quoteRecord(data.quoteId);
  if (record.state !== "quoted" && record.state !== "signed")
    throw new AppError(409, "This launch already has a submitted transaction.");
  if (Date.now() >= record.expiresAt)
    throw new AppError(
      409,
      "The preview expired. Edit the form and preview again.",
    );
  const signature = data.walletSignature;
  if (
    typeof signature !== "string" ||
    !verifyManifest(
      record.manifest,
      record.canonical,
      record.manifestHash,
      signature,
    )
  ) {
    throw new AppError(
      422,
      "The wallet signature does not verify against this launch manifest.",
    );
  }
  const rpc = await chain();
  const currentHeight = await rpc.getBlockHeight("confirmed");
  if (
    record.prepared &&
    record.lastValidHeight !== null &&
    currentHeight <= record.lastValidHeight
  ) {
    return { transaction: record.prepared };
  }
  const block = await rpc.getLatestBlockhash("confirmed");
  const tx = transactionFor(
    publicKey(record.manifest.developerWallet, "wallet address"),
    block,
    readInstructions(record.instructions),
  );
  const prepared = await savePreparation(
    record,
    signature,
    encodeUnsigned(tx),
    block.lastValidBlockHeight,
    currentHeight,
  );
  if (!prepared?.prepared || prepared.state !== "signed")
    throw new AppError(
      409,
      "This launch changed while preparing the transaction. Check its status.",
    );
  return { transaction: prepared.prepared };
}

export function launchProgress(
  record: RecordRow,
  issue = record.issue,
): LaunchProgress {
  return {
    state: record.state,
    mint: record.mint,
    signature: record.signature,
    slot: record.slot,
    issue,
  };
}

function matchesManifest(record: RecordRow, creation: Creation | null) {
  const manifest = record.manifest;
  return (
    creation?.type === "pump:create_v2" &&
    creation.creatorSigned &&
    creation.creator === manifest.developerWallet &&
    creation.tokenProgram === "SPL Token-2022" &&
    creation.name === manifest.tokenName &&
    creation.symbol === manifest.tokenSymbol &&
    creation.uri === manifest.metadataUri
  );
}

export function verifyHoldings(record: RecordRow): ProofStatus {
  if (
    !record.walletSignature ||
    !verifyManifest(
      record.manifest,
      record.canonical,
      record.manifestHash,
      record.walletSignature,
    )
  )
    return "Unverified";
  if (
    record.state === "submitted" ||
    (record.state === "signed" && record.expiresAt > Date.now())
  )
    return "Pending";
  if (record.state !== "finalized") return "Unverified";
  if (record.observedHoldings === null) return "Partial";
  return record.observedHoldings === record.manifest.declaredInitialHoldingsRaw
    ? "Verified"
    : "Mismatch";
}

export async function reconcile(record: RecordRow) {
  if (record.state !== "submitted" || !record.signature) return record;
  const rpc = await chain();
  const {
    value: [status],
  } = await rpc.getSignatureStatuses([record.signature], {
    searchTransactionHistory: true,
  });
  if (
    status?.confirmationStatus === "finalized" ||
    (status && status.confirmations === null)
  ) {
    if (status.err)
      return saveOutcome(record, "failed", {
        slot: status.slot,
        issue:
          "Solana finalized this transaction with an error. Open the transaction for the on-chain failure details.",
      });
    const tx = await rpc.getParsedTransaction(record.signature, txConfig);
    if (!tx?.meta) return record;
    const creation = readCreation(tx, record.mint);
    if (!matchesManifest(record, creation) || !creation) {
      return saveOutcome(record, "failed", {
        slot: tx.slot,
        blockTime: tx.blockTime,
        issue:
          "The finalized transaction did not contain the expected creation instruction.",
      });
    }
    return saveOutcome(record, "finalized", {
      slot: creation.slot,
      blockTime: creation.blockTime,
      creatorHoldings: creation.creatorHoldingsRaw,
    });
  }
  if (!status && record.lastValidHeight !== null) {
    const height = await rpc.getBlockHeight("finalized");
    if (
      height > record.lastValidHeight &&
      !(await rpc.getAccountInfo(publicKey(record.mint), "finalized"))
    ) {
      return saveOutcome(record, "expired", {
        issue:
          "The blockhash expired and the mint was absent at finalized commitment. Start a fresh preview to try again.",
      });
    }
  }
  return record;
}

function deserializeSigned(wire: unknown, record: RecordRow) {
  if (
    typeof wire !== "string" ||
    !/^[a-zA-Z0-9+/]+={0,2}$/.test(wire) ||
    wire.length > 1_644 ||
    !record.prepared
  ) {
    throw new AppError(422, "The signed transaction is missing or invalid.");
  }
  try {
    const bytes = Buffer.from(wire, "base64");
    if (bytes.length > PACKET_DATA_SIZE) throw new Error("Packet too large");
    const tx = Transaction.from(bytes);
    const prepared = Transaction.from(Buffer.from(record.prepared, "base64"));
    if (
      !tx.serializeMessage().equals(prepared.serializeMessage()) ||
      !tx.signature ||
      !tx.verifySignatures()
    ) {
      throw new Error("Signatures or message did not verify");
    }
    return {
      signature: bs58.encode(tx.signature),
      wire: bytes.toString("base64"),
    };
  } catch {
    throw new AppError(
      422,
      "The signed transaction did not match the reviewed launch or is missing a required signature.",
    );
  }
}

export async function submitLaunch(
  data: Record<string, unknown>,
): Promise<LaunchProgress> {
  let record = await quoteRecord(data.quoteId);
  if (record.state === "signed") {
    const candidate = deserializeSigned(data.transaction, record);
    const rpc = await chain();
    if (
      record.lastValidHeight === null ||
      (await rpc.getBlockHeight("confirmed")) > record.lastValidHeight
    ) {
      throw new AppError(
        409,
        "The blockhash expired before submission. Request a fresh transaction from the signed manifest.",
      );
    }
    const saved = await saveSubmission(
      record,
      candidate.signature,
      candidate.wire,
    );
    if (!saved?.signature)
      throw new AppError(
        409,
        "This launch changed before it could be submitted. Open its proof to check the status.",
      );
    if (saved.signature !== candidate.signature)
      throw new AppError(
        409,
        "A different transaction was already submitted for this mint.",
      );
    record = saved;
  }
  if (record.state !== "submitted") {
    if (record.state === "quoted")
      throw new AppError(
        409,
        "Sign the launch manifest before submitting a transaction.",
      );
    return launchProgress(record);
  }
  if (
    typeof data.transaction === "string" &&
    record.signed !== data.transaction
  ) {
    throw new AppError(
      409,
      "The recorded transaction for this mint is different.",
    );
  }
  let reported: string | null = null;
  try {
    record = await reconcile(record);
    if (record.state !== "submitted" || !record.signed)
      return launchProgress(record);
    const rpc = await chain();
    const signature = await rpc.sendRawTransaction(
      Buffer.from(record.signed, "base64"),
      {
        skipPreflight: false,
        preflightCommitment: "confirmed",
        maxRetries: 3,
      },
    );
    if (signature !== record.signature)
      reported =
        "The RPC returned an unexpected submission result. Checking the wallet’s original signature.";
  } catch (error) {
    reported =
      error instanceof SendTransactionError
        ? "The RPC returned a preflight or submission error. Check the recorded signature before retrying."
        : "The RPC could not acknowledge submission. Check status or retry the same signed transaction.";
  }
  return launchProgress(record, reported);
}

export async function checkLaunch(mint: string) {
  const record = await readRecord({ mint: publicKey(mint).toBase58() });
  if (!record || record.state === "quoted")
    throw new AppError(404, "No signed launch is recorded for this mint.");
  try {
    return launchProgress(await reconcile(record));
  } catch {
    return launchProgress(
      record,
      "The RPC is temporarily unavailable. The recorded signature can still be checked.",
    );
  }
}

export async function explorerRecords() {
  const submitted = await recentRecords("submitted", 6);
  await Promise.allSettled(submitted.map(reconcile));
  return recentRecords("finalized", 40);
}

export async function proofFor(mint: PublicKey, knownSignature?: string) {
  const address = mint.toBase58();
  let record: RecordRow | null = null;
  let creation: Creation | null = null;
  let note: string | null = null;
  try {
    record = await readRecord({ mint: address });
    if (!record?.walletSignature) record = null;
  } catch {
    note = "The launch record database could not be reached.";
  }
  if (record?.state === "submitted") {
    try {
      record = await reconcile(record);
    } catch {
      note = "The RPC could not confirm the latest submission status.";
    }
  }
  if (record?.state === "signed" && !record.signature)
    note = "The manifest is signed. No creation submission is recorded.";
  if (!record) {
    try {
      const result = await lookupCreation(await chain(), mint, knownSignature);
      creation = result.creation;
      note = [note, result.note].filter(Boolean).join(" ") || null;
    } catch {
      note = [note, "The RPC could not retrieve the finalized creation."]
        .filter(Boolean)
        .join(" ");
    }
  }
  return {
    record,
    creation,
    note,
    binding: (record?.state === "finalized" || creation
      ? "Verified"
      : (record?.state === "signed" && record.expiresAt > Date.now()) ||
          record?.state === "submitted"
        ? "Pending"
        : "Unverified") as ProofStatus,
    signatureVerification: (record?.walletSignature
      ? verifyManifest(
          record.manifest,
          record.canonical,
          record.manifestHash,
          record.walletSignature,
        )
        ? "Verified"
        : "Mismatch"
      : "Unverified") as ProofStatus,
    commitmentStatus: record
      ? verifyHoldings(record)
      : ("Unverified" as ProofStatus),
  };
}
