import { createHash, createPublicKey, verify } from "node:crypto";
import { Connection, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import type { LaunchManifest } from "../types";
import { AppError } from "./http";
import { setting } from "./env";

const mainnetHash = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const mainnetPublic = "https://api.mainnet-beta.solana.com";
let checked: Promise<Connection> | undefined;

export function chain() {
  return (checked ??= startConnection().catch((error) => {
    checked = undefined;
    throw error;
  }));
}

async function startConnection() {
  const rpc = new Connection(setting("SOLANA_RPC_URL") || mainnetPublic, {
    commitment: "finalized",
    disableRetryOnRateLimit: true,
    fetch: (input, init) =>
      fetch(input, { ...init, signal: AbortSignal.timeout(14_000) }),
  });
  const hash = await rpc.getGenesisHash();
  if (hash !== mainnetHash)
    throw new AppError(503, "The configured Solana RPC is not Mainnet.");
  return rpc;
}

export function publicKey(value: unknown, label = "mint address") {
  if (
    typeof value !== "string" ||
    !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
  ) {
    throw new AppError(400, "Enter a valid Solana " + label + ".");
  }
  try {
    return new PublicKey(value);
  } catch {
    throw new AppError(400, "Enter a valid Solana " + label + ".");
  }
}

export function signatureBytes(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value)
  ) {
    throw new AppError(400, "Enter a valid Solana signature.");
  }
  const bytes = bs58.decode(value);
  if (bytes.length !== 64)
    throw new AppError(400, "Enter a valid Solana signature.");
  return bytes;
}

export function canonicalManifest(manifest: LaunchManifest) {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  );
}

export const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

export function verifyManifest(
  manifest: LaunchManifest,
  canonical: string,
  hash: string,
  signature: string,
) {
  try {
    if (canonicalManifest(manifest) !== canonical || sha256(canonical) !== hash)
      return false;
    const point = publicKey(
      manifest.developerWallet,
      "developer wallet",
    ).toBuffer();
    const key = createPublicKey({
      key: Buffer.concat([
        Buffer.from("302a300506032b6570032100", "hex"),
        point,
      ]),
      format: "der",
      type: "spki",
    });
    return verify(
      null,
      Buffer.from(canonical, "utf8"),
      key,
      signatureBytes(signature),
    );
  } catch {
    return false;
  }
}

type SimulationValue = {
  err: unknown;
  fee?: number | null;
  preBalances?: number[] | null;
  postBalances?: number[] | null;
  accounts?: ({ lamports: number } | null)[] | null;
};

export async function simulateCost(
  rpc: Connection,
  wire: string,
  payer: PublicKey,
  minContextSlot: number,
) {
  // The compatibility SDK discards the current RPC's paired pre/post simulation balances.
  const response = await fetch(rpc.rpcEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(14_000),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "simulateTransaction",
      params: [
        wire,
        {
          encoding: "base64",
          commitment: "confirmed",
          sigVerify: false,
          minContextSlot,
          innerInstructions: true,
          accounts: { addresses: [payer.toBase58()], encoding: "base64" },
        },
      ],
    }),
  });
  if (!response.ok)
    throw new AppError(503, "The RPC could not simulate the launch.");
  const data: {
    result?: { context: { slot: number }; value: SimulationValue };
  } = await response.json();
  if (!data.result?.value || !data.result.context)
    throw new AppError(503, "The RPC could not return a simulation result.");
  return {
    slot: data.result.context.slot,
    value: data.result.value,
    err: data.result.value.err,
  };
}
