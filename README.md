# FIRSTBLOCK

FIRSTBLOCK creates Solana Mainnet tokens through the official Pump.fun program. It records signed launch manifests and compares them with finalized genesis transactions. The website is built from [LANDPACK](https://github.com/lauroguedes/landpack) using Astro, Lumos, and plain CSS.

## Run locally

Use Node.js 22.12 or newer and npm 9.6.5 or newer.

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4322
```

Open [the local preview](http://127.0.0.1:4322/). The homepage, protocol, and lookups work without launch configuration. Read-only lookups can use Solana’s public RPC, subject to its rate and archival limits. The explorer initially reads an empty local SQLite database.

Copy [the environment example](.env.example) to `.env` when you want to configure mainnet launches.

| Setting                                                   | Purpose                                                                                                                                                                                                     |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SOLANA_RPC_URL`                                          | Server-only Solana Mainnet RPC supporting recent blockhashes, simulations, submission, finalized transaction history, and block lookup. The server verifies the cluster’s genesis hash. Required to launch. |
| `PINATA_JWT`                                              | Server-only Pinata upload credential. Required to pin public image and metadata files to IPFS.                                                                                                              |
| `FIRSTBLOCK_IPFS_GATEWAY`                                 | Optional public HTTPS gateway for the pinned image URL. Defaults to `https://ipfs.io/ipfs/`, which also serves the compact metadata URI stored in the mint.                                                 |
| `FIRSTBLOCK_DATABASE_URL` and `FIRSTBLOCK_DATABASE_TOKEN` | Durable remote libSQL/Turso storage for Vercel. Locally, the default SQLite file is `.firstblock/records.db`.                                                                                               |
| `PUBLIC_SITE_URL`                                         | Public origin for canonical links, sitemap, and social cards.                                                                                                                                               |
| `PUBLIC_FIRSTBLOCK_CA` and `PUBLIC_FIRSTBLOCK_X_URL`      | Optional public project addresses. Keep them empty until confirmed.                                                                                                                                         |

In a compatible Solana wallet browser, connect to Launch and supply token details. Preview uploads the image and metadata publicly and simulates the unsigned transaction. Your wallet signs the exact JSON manifest and separately approves the mainnet transaction. Retrying a submitted launch resends the same signed transaction while its blockhash remains valid.

## Verification and data coverage

- The official `@pump-fun/pump-sdk` is pinned to 4.3.1. Creation uses `create_v2` and Token-2022 with SOL as the curve currency. A zero buy creates without buying. For a positive amount, creation and the buy are atomic. The app prefers `buy_v2` when it fits in the Solana packet and otherwise uses the smaller official SOL `buy` path. The submitted buy instruction encodes the displayed SOL cap.
- The preview reports Solana’s transaction fee and a simulated payer debit. On a buy, the budget includes trading fees. Account deposits appear separately from the fee and estimated buy. Actual costs are recorded by Solana.
- The Ed25519 wallet signature is over compact UTF-8 JSON with sorted field names. SHA-256 is computed over the same bytes. This is an off-chain public record. The signed timestamp is part of the declaration and has no separate on-chain timestamp proof.
- The mint keypair is generated on the client and retained in memory until the transaction is signed. The server receives the public mint and signed transaction bytes. The manifest, quote, and transaction state are written to durable storage before broadcasting. A hidden or closed launch page can be reconciled through the proof or explorer.
- Proof checks the finalized mint, creation authority and token metadata against the declaration. The holdings check is scoped to the end of the creation transaction. Block Zero displays end-of-slot balances separately. RPC history lookup uses up to 4,000 mint-indexed signatures and supports a known creation signature for older or very active mints.
- Genesis buy decoding covers supported Pump.fun instructions. The full block’s available balance metadata drives distribution. Instruction details are fetched for up to 12 additional matching transactions. Missing data is marked Partial Data or Unavailable. Wallets are addresses and cannot establish common ownership or transaction bundling.

```sh
npm run check
npm run build
npm run seo:check -- --allow-placeholder
```

Run `npm run og:generate` to rebuild the social card after changing brand content.

## Vercel

Set the framework preset to Astro and use the included Astro Vercel adapter. Vercel sets `VERCEL=1` for its build. Use the default Astro build command and leave the output-directory override unset. Configure `PUBLIC_SITE_URL`, `SOLANA_RPC_URL`, and `PINATA_JWT` for the deployment environment. A linked Turso Cloud database supplies `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`. To set the connection manually, provide `FIRSTBLOCK_DATABASE_URL` and `FIRSTBLOCK_DATABASE_TOKEN` together. The app creates its record tables on first use. The Vercel runtime requires remote storage so later invocations can see the same data.

For a local check of the Vercel output, set `VERCEL=1` for `npm run build`. For a local Node production build, use `npm run build` without that flag and launch the output with `node dist/server/entry.mjs`.

Primary references include the [Pump.fun program docs](https://github.com/pump-fun/pump-public-docs), [Pump.fun fee schedule](https://pump.fun/docs/fees), and [Astro Vercel adapter guide](https://docs.astro.build/en/guides/integrations-guide/vercel/).

## Credits

The original [LANDPACK](https://github.com/lauroguedes/landpack) template is by Lauro Guedes and is distributed under the included [MIT License](LICENSE). Its component system uses [Lumos for Astro](https://lumosframework.com/docs/). See [LUMOS.md](LUMOS.md) for component conventions.
