# MintLog

MintLog deploys fixed-supply ERC-20 contracts directly from an EVM wallet on Elysium Mainnet (chain ID 1339). The deploying wallet receives the entire supply and pays network gas in ELY. Deployment does not create a trading pool.

## Run and build

Use Node.js 22.12 or newer.

```sh
npm ci
npm run dev
npm run check
npm run build
```

The dev and production builds compile `contracts/MintLogToken.sol` using Solidity 0.8.30 and OpenZeppelin Contracts 5.4.0. The compilation step downloads these pinned packages from npm and generates a browser-readable deployment artifact. No server private key is required.

## Ethereum-compatible wallet and public records

Connect a browser wallet, review the token parameters and estimated gas, then approve a contract-creation transaction. Enter the resulting transaction hash in Block Zero or Deployment Proof. Explorer accepts a contract address. These tools use Elysium’s public RPC and provide a link to the Elysium explorer if direct lookup is unavailable.

The original chain’s addresses, records, and signed declarations are not converted to EVM records. This deployment uses the public Elysium transaction receipt as the proof.

GitHub Pages publishes the prerendered client output. Use `PUBLIC_SITE_URL` for the canonical origin. An optional `PUBLIC_FIRSTBLOCK_CA` must be an EVM address for the MintLog project token on Elysium.

See the [Elysium network documentation](https://docs.elysiumchain.tech/docs/network-endpoints) and the [OpenZeppelin ERC-20 documentation](https://docs.openzeppelin.com/contracts/5.x/erc20).

The [LANDPACK](https://github.com/lauroguedes/landpack) Astro template is distributed under the included [MIT License](LICENSE).
