import { createRequire } from "node:module";
import {
  ComputeBudgetProgram,
  PACKET_DATA_SIZE,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type {
  BlockhashWithExpiryBlockHeight,
  Connection,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import type BNType from "bn.js";
import { AppError } from "./http";

// The Pump SDK's published ESM entry cannot load Anchor's BN import under Node.
const load = createRequire(import.meta.url);
export const pump = load(
  "@pump-fun/pump-sdk",
) as typeof import("@pump-fun/pump-sdk");
export const BN = load("bn.js") as typeof BNType;
export const pumpDecimals = 6;

type CreateInput = {
  mint: PublicKey;
  user: PublicKey;
  name: string;
  symbol: string;
  uri: string;
  cap: BNType;
};

export function transactionFor(
  user: PublicKey,
  block: BlockhashWithExpiryBlockHeight,
  instructions: TransactionInstruction[],
) {
  return new Transaction({ feePayer: user, ...block }).add(...instructions);
}

export function writeInstructions(instructions: TransactionInstruction[]) {
  return JSON.stringify(
    instructions.map((ix) => ({
      programId: ix.programId.toBase58(),
      keys: ix.keys.map(({ pubkey, isSigner, isWritable }) => ({
        pubkey: pubkey.toBase58(),
        isSigner,
        isWritable,
      })),
      data: ix.data.toString("base64"),
    })),
  );
}

export function readInstructions(serialized: string): TransactionInstruction[] {
  const list: {
    programId: string;
    keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
    data: string;
  }[] = JSON.parse(serialized);
  return list.map(
    (ix) =>
      new TransactionInstruction({
        programId: new PublicKey(ix.programId),
        keys: ix.keys.map((key) => ({
          ...key,
          pubkey: new PublicKey(key.pubkey),
        })),
        data: Buffer.from(ix.data, "base64"),
      }),
  );
}

export async function launchInstructions(
  rpc: Connection,
  input: CreateInput,
  block: BlockhashWithExpiryBlockHeight,
) {
  const { mint, user, name, symbol, uri, cap } = input;
  const params = {
    mint,
    name,
    symbol,
    uri,
    user,
    creator: user,
    mayhemMode: false,
  };
  const compute = ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 });
  const create = await pump.PUMP_SDK.createV2Instruction(params);

  if (cap.isZero()) {
    return {
      instructions: [compute, create],
      holdings: "0",
      buyDebit: "0",
      buyInstruction: null,
    };
  }

  const online = new pump.OnlinePumpSdk(rpc);
  const [global, feeConfig] = await Promise.all([
    online.fetchGlobal(),
    online.fetchFeeConfig(),
  ]);
  const curve = {
    global,
    feeConfig,
    mintSupply: null,
    bondingCurve: null,
    quoteMint: NATIVE_MINT,
  };
  const amount = pump.getBuyTokenAmountFromSolAmount({ ...curve, amount: cap });
  const cost = pump.getBuySolAmountFromTokenAmount({ ...curve, amount });
  if (amount.isZero() || cost.gt(cap))
    throw new AppError(
      422,
      "The selected buy cap is too small for the current curve quote.",
    );

  let instructions = [
    compute,
    ...(await pump.PUMP_SDK.createV2AndBuyV2Instructions({
      ...params,
      global,
      amount,
      quoteAmount: cap,
      slippage: 0,
    })),
  ];
  let buyInstruction = "buy_v2";
  const message = transactionFor(user, block, instructions).compileMessage();
  let fits = false;
  try {
    fits =
      1 +
        message.header.numRequiredSignatures * 64 +
        message.serialize().byteLength <=
      PACKET_DATA_SIZE;
  } catch {
    // SOL also supports the smaller official buy instruction for atomic launches.
  }
  if (!fits) {
    const buybackFeeRecipient = global.buybackFeeRecipients.find(
      (key) => !key.equals(PublicKey.default),
    );
    if (!buybackFeeRecipient)
      throw new AppError(
        503,
        "Pump.fun has no active buyback fee recipient in its mainnet configuration.",
      );
    const associatedUser = getAssociatedTokenAddressSync(
      mint,
      user,
      false,
      TOKEN_2022_PROGRAM_ID,
    );
    // Default instruction budgets leave room for metadata in the legacy packet.
    instructions = [
      create,
      createAssociatedTokenAccountIdempotentInstruction(
        user,
        associatedUser,
        user,
        mint,
        TOKEN_2022_PROGRAM_ID,
      ),
      await pump.PUMP_SDK.getBuyInstructionRaw({
        user,
        mint,
        creator: user,
        amount,
        solAmount: cap,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        feeRecipient: pump.getFeeRecipient(global, false),
        buybackFeeRecipient,
      }),
    ];
    buyInstruction = "buy";
  }
  return {
    instructions,
    holdings: amount.toString(),
    buyDebit: cost.toString(),
    buyInstruction,
  };
}
