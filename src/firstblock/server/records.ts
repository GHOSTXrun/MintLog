import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient as remoteClient } from "@libsql/client/web";
import type { Client, Row } from "@libsql/client";
import { AppError } from "./http";
import { launchDatabaseSettings, runningOnVercel } from "./env";
import type { LaunchManifest, LaunchState } from "../types";

const schema = [
  `CREATE TABLE IF NOT EXISTS launches (
    mint TEXT PRIMARY KEY, quote_id TEXT UNIQUE NOT NULL, expires_ms INTEGER NOT NULL,
    manifest TEXT NOT NULL, manifest_hash TEXT NOT NULL, instructions TEXT NOT NULL,
    wallet_signature TEXT, prepared_tx TEXT, last_valid_height INTEGER,
    tx_signature TEXT UNIQUE, signed_tx TEXT, state TEXT NOT NULL,
    slot INTEGER, chain_time INTEGER, issue TEXT, observed_holdings TEXT
  )`,
  "CREATE INDEX IF NOT EXISTS launch_index ON launches(state, chain_time DESC)",
  "CREATE TABLE IF NOT EXISTS request_limits (key TEXT NOT NULL, window INTEGER NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (key, window))",
];

let initialized: Promise<Client> | undefined;

async function connect() {
  const { url, token } = launchDatabaseSettings();
  let client: Client;
  if (url && !url.startsWith("file:")) {
    if (!token)
      throw new AppError(503, "The launch record database token is missing.");
    client = remoteClient({ url, authToken: token });
  } else {
    if (runningOnVercel())
      throw new AppError(
        503,
        "Persistent launch storage is not configured on this deployment.",
      );
    const directory = resolve(".firstblock");
    if (!url) mkdirSync(directory, { recursive: true });
    const { createClient: localClient } = await import("@libsql/client");
    client = localClient({
      url: url || pathToFileURL(resolve(directory, "records.db")).href,
    });
  }
  try {
    await client.batch(schema, "write");
    return client;
  } catch (error) {
    client.close();
    throw error;
  }
}

export function database() {
  return (initialized ??= connect().catch((error) => {
    initialized = undefined;
    throw error;
  }));
}

export async function limitUpload(address: string) {
  const db = await database();
  const window = Math.floor(Date.now() / 600_000);
  const sql = `INSERT INTO request_limits VALUES (?, ?, 1)
    ON CONFLICT (key, window) DO UPDATE SET used = used + 1 WHERE used < ?`;
  const results = await db.batch(
    [
      {
        sql: "DELETE FROM request_limits WHERE window < ?",
        args: [window - 1],
      },
      {
        sql,
        args: [createHash("sha256").update(address).digest("hex"), window, 8],
      },
      { sql, args: ["all", window, 80] },
      {
        sql: "DELETE FROM launches WHERE state = 'quoted' AND expires_ms < ?",
        args: [Date.now() - 86_400_000],
      },
    ],
    "write",
  );
  if (!results[1].rowsAffected || !results[2].rowsAffected)
    throw new AppError(
      429,
      "Preview uploads are busy. Try again in a few minutes.",
    );
}

export interface RecordRow {
  mint: string;
  quoteId: string;
  expiresAt: number;
  manifest: LaunchManifest;
  canonical: string;
  manifestHash: string;
  instructions: string;
  walletSignature: string | null;
  prepared: string | null;
  lastValidHeight: number | null;
  signature: string | null;
  signed: string | null;
  state: LaunchState;
  slot: number | null;
  blockTime: number | null;
  issue: string | null;
  observedHoldings: string | null;
}

function read(row: Row): RecordRow {
  const canonical = String(row.manifest);
  const nullableText = (key: string) =>
    row[key] == null ? null : String(row[key]);
  const nullableNumber = (key: string) =>
    row[key] == null ? null : Number(row[key]);
  return {
    mint: String(row.mint),
    quoteId: String(row.quote_id),
    expiresAt: Number(row.expires_ms),
    manifest: JSON.parse(canonical),
    canonical,
    manifestHash: String(row.manifest_hash),
    instructions: String(row.instructions),
    walletSignature: nullableText("wallet_signature"),
    prepared: nullableText("prepared_tx"),
    lastValidHeight: nullableNumber("last_valid_height"),
    signature: nullableText("tx_signature"),
    signed: nullableText("signed_tx"),
    state: String(row.state) as LaunchState,
    slot: nullableNumber("slot"),
    blockTime: nullableNumber("chain_time"),
    issue: nullableText("issue"),
    observedHoldings: nullableText("observed_holdings"),
  };
}

export async function readRecord(key: { mint: string } | { quoteId: string }) {
  const filter = "mint" in key ? "mint" : "quote_id";
  const value = "mint" in key ? key.mint : key.quoteId;
  const result = await (
    await database()
  ).execute({
    sql: "SELECT * FROM launches WHERE " + filter + " = ?",
    args: [value],
  });
  return result.rows[0] ? read(result.rows[0]) : null;
}

export async function insertQuote(input: {
  mint: string;
  quoteId: string;
  expiresAt: number;
  canonical: string;
  manifestHash: string;
  instructions: string;
}) {
  const result = await (
    await database()
  ).execute({
    sql: "INSERT INTO launches (mint,quote_id,expires_ms,manifest,manifest_hash,instructions,state) VALUES (?,?,?,?,?,?,'quoted') ON CONFLICT(mint) DO NOTHING",
    args: [
      input.mint,
      input.quoteId,
      input.expiresAt,
      input.canonical,
      input.manifestHash,
      input.instructions,
    ],
  });
  if (!result.rowsAffected)
    throw new AppError(
      409,
      "This mint already has a launch preview. Edit the form and preview again to create a fresh mint.",
    );
}

export async function savePreparation(
  record: RecordRow,
  signature: string,
  prepared: string,
  height: number,
  currentHeight: number,
) {
  await (
    await database()
  ).execute({
    sql: `UPDATE launches SET wallet_signature = ?, prepared_tx = ?, last_valid_height = ?, state = 'signed'
      WHERE quote_id = ? AND state IN ('quoted','signed') AND expires_ms > ?
      AND (prepared_tx IS NULL OR last_valid_height < ?)`,
    args: [
      signature,
      prepared,
      height,
      record.quoteId,
      Date.now(),
      currentHeight,
    ],
  });
  return readRecord({ quoteId: record.quoteId });
}

export async function saveSubmission(
  record: RecordRow,
  signature: string,
  wire: string,
) {
  await (
    await database()
  ).execute({
    sql: `UPDATE launches SET signed_tx = ?, tx_signature = ?, state = 'submitted'
      WHERE quote_id = ? AND state = 'signed' AND tx_signature IS NULL AND prepared_tx = ?`,
    args: [wire, signature, record.quoteId, record.prepared],
  });
  return readRecord({ quoteId: record.quoteId });
}

export async function saveOutcome(
  record: RecordRow,
  state: "finalized" | "failed" | "expired",
  details: {
    slot?: number;
    blockTime?: number | null;
    creatorHoldings?: string | null;
    issue?: string;
  } = {},
) {
  await (
    await database()
  ).execute({
    sql: `UPDATE launches SET state = ?, slot = ?, chain_time = ?, observed_holdings = ?, issue = ?, signed_tx = NULL
      WHERE mint = ? AND state = 'submitted' AND tx_signature = ?`,
    args: [
      state,
      details.slot ?? null,
      details.blockTime ?? null,
      details.creatorHoldings ?? null,
      details.issue ?? null,
      record.mint,
      record.signature,
    ],
  });
  return (await readRecord({ mint: record.mint })) ?? record;
}

export async function recentRecords(
  state: "submitted" | "finalized",
  limit: number,
) {
  const by =
    state === "finalized"
      ? "COALESCE(chain_time, 0) DESC, slot DESC"
      : "expires_ms DESC";
  const result = await (
    await database()
  ).execute({
    sql: "SELECT * FROM launches WHERE state = ? ORDER BY " + by + " LIMIT ?",
    args: [state, limit],
  });
  return result.rows.map(read);
}
