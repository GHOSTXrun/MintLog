import { getSecret } from "astro:env/server";

export const setting = (key: string) =>
  (process.env[key] || getSecret(key))?.trim() || undefined;
export const runningOnVercel = () => process.env.VERCEL === "1";

export function launchDatabaseSettings() {
  const url = setting("FIRSTBLOCK_DATABASE_URL");
  if (!url && runningOnVercel()) {
    return {
      url: setting("TURSO_DATABASE_URL"),
      token: setting("TURSO_AUTH_TOKEN"),
    };
  }
  return { url, token: setting("FIRSTBLOCK_DATABASE_TOKEN") };
}

export function missingLaunchSettings() {
  const missing = [];
  if (!setting("SOLANA_RPC_URL")) missing.push("SOLANA_RPC_URL");
  if (!setting("PINATA_JWT")) missing.push("PINATA_JWT");
  const { url, token } = launchDatabaseSettings();
  if (runningOnVercel() && (!url || url.startsWith("file:")))
    missing.push("FIRSTBLOCK_DATABASE_URL");
  if (url && !url.startsWith("file:") && !token)
    missing.push("FIRSTBLOCK_DATABASE_TOKEN");
  return missing;
}
