export const chain = {
  chainId: "0x53b",
  chainName: "Elysium Mainnet",
  nativeCurrency: { name: "Elysium", symbol: "ELY", decimals: 18 },
  rpcUrls: ["https://rpc.elysiumchain.tech"],
  blockExplorerUrls: ["https://explorer.elysiumchain.tech"],
};

export const addressPattern = /^0x[0-9a-f]{40}$/i;
export const transactionPattern = /^0x[0-9a-f]{64}$/i;

type Request = { method: string; params?: unknown[] };
export type Provider = { request(input: Request): Promise<unknown> };

export function provider(): Provider {
  const wallet = (window as Window & { ethereum?: Provider }).ethereum;
  if (!wallet) throw new Error("Open MintLog in a browser with an EVM wallet, such as MetaMask.");
  return wallet;
}

export async function connect(wallet: Provider): Promise<string> {
  if (await wallet.request({ method: "eth_chainId" }) !== chain.chainId) {
    try {
      await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chain.chainId }] });
    } catch (error) {
      if ((error as { code?: number })?.code !== 4902) throw error;
      await wallet.request({ method: "wallet_addEthereumChain", params: [chain] });
      if (await wallet.request({ method: "eth_chainId" }) !== chain.chainId) {
        await wallet.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chain.chainId }] });
      }
    }
  }
  const accounts = await wallet.request({ method: "eth_requestAccounts" }) as string[];
  const account = accounts[0];
  if (!account || !addressPattern.test(account)) throw new Error("Connect an Elysium wallet account.");
  if (await wallet.request({ method: "eth_chainId" }) !== chain.chainId) throw new Error("Switch to Elysium Mainnet.");
  return account;
}

async function requestRpc<T>(method: string, params: unknown[]): Promise<T> {
  const response = await fetch(chain.rpcUrls[0], {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Elysium RPC is unavailable.");
  const body = await response.json();
  if (!body || body.error || !("result" in body)) throw new Error("Elysium could not complete this lookup.");
  return body.result as T;
}

export async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  if (await requestRpc<string>("eth_chainId", []) !== chain.chainId) {
    throw new Error("Could not verify the Elysium network.");
  }
  return requestRpc<T>(method, params);
}

export function tokenDeploymentData(bytecode: string, name: string, symbol: string, supply: bigint): string {
  const word = (value: bigint) => value.toString(16).padStart(64, "0");
  const encode = (value: string) => {
    const bytes = new TextEncoder().encode(value);
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return word(BigInt(bytes.length)) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
  };
  if (!/^0x(?:[0-9a-f]{2})+$/i.test(bytecode)) throw new Error("Token bytecode is unavailable.");
  if (supply <= 0n || supply >= 2n ** 256n) throw new Error("Enter a valid positive supply.");
  const encodedName = encode(name);
  const encodedSymbol = encode(symbol);
  return bytecode + word(96n) + word(96n + BigInt(encodedName.length / 2)) + word(supply) + encodedName + encodedSymbol;
}

export function basePath(route: string): string {
  return import.meta.env.BASE_URL.replace(/\/$/, "") + route;
}
