export type ProofStatus =
  "Verified" | "Pending" | "Unverified" | "Mismatch" | "Partial";
export type LaunchState =
  "quoted" | "signed" | "submitted" | "finalized" | "failed" | "expired";

export interface LaunchManifest {
  purpose: "FIRSTBLOCK Launch Manifest";
  manifestVersion: 1;
  network: "solana:mainnet";
  developerWallet: string;
  tokenName: string;
  tokenSymbol: string;
  mintAddress: string;
  metadataUri: string;
  declaredInitialBuyLamports: string;
  declaredInitialHoldingsRaw: string;
  developerCommitment: string;
  timestamp: string;
}

export interface QuotePreview {
  quoteId: string;
  manifest: LaunchManifest;
  canonical: string;
  manifestHash: string;
  networkFeeLamports: string;
  estimatedDebitLamports: string;
  estimatedNonBuyDebitLamports: string;
  estimatedBuyDebitLamports: string | null;
  expiresAt: number;
}

export interface LaunchProgress {
  state: LaunchState;
  mint: string;
  signature: string | null;
  slot: number | null;
  issue: string | null;
}

export function formatUnits(
  raw: string | null | undefined,
  decimals: number,
): string {
  if (raw == null) return "Unavailable";
  if (!decimals) return raw;
  if (raw.startsWith("-")) return "-" + formatUnits(raw.slice(1), decimals);
  const padded = raw.padStart(decimals + 1, "0");
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return padded.slice(0, -decimals) + (fraction ? "." + fraction : "");
}

export const sol = (raw: string | null) =>
  raw == null ? "Unavailable" : formatUnits(raw, 9) + " SOL";
export const shortKey = (key: string) => key.slice(0, 6) + "…" + key.slice(-5);
