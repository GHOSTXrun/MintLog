import { getWallets } from "@wallet-standard/app";

type Wallet = ReturnType<ReturnType<typeof getWallets>["get"]>[number];
type Account = Wallet["accounts"][number];
type Connected = { wallet: Wallet; account: Account };

const mainnet = "solana:mainnet";
const registry = getWallets();
const selectedKey = "firstblock.wallet";
const subscribers = new Set<() => void>();
let connected: Connected | undefined;
let unlisten: (() => void) | undefined;
let choosing = false;

const feature = <T>(wallet: Wallet, name: keyof Wallet["features"]) =>
  wallet.features[name] as T | undefined;
type Connect = {
  connect(options?: {
    silent?: boolean;
  }): Promise<{ accounts: readonly Account[] }>;
};
type Events = {
  on(
    event: "change",
    listener: (event: { accounts?: readonly Account[] }) => void,
  ): () => void;
};
type SignMessage = {
  signMessage(input: {
    account: Account;
    message: Uint8Array;
  }): Promise<readonly { signature: Uint8Array; signedMessage: Uint8Array }[]>;
};
type SignTransaction = {
  supportedTransactionVersions: readonly (number | "legacy")[];
  signTransaction(input: {
    account: Account;
    transaction: Uint8Array;
    chain: string;
  }): Promise<readonly { signedTransaction: Uint8Array }[]>;
};

function remember(name?: string) {
  try {
    if (name) sessionStorage.setItem(selectedKey, name);
    else sessionStorage.removeItem(selectedKey);
  } catch {}
}

function findAccount(accounts: readonly Account[]) {
  return accounts.find(
    (account) =>
      account.chains.includes(mainnet) &&
      account.features.includes("solana:signMessage") &&
      account.features.includes("solana:signTransaction"),
  );
}

function notify() {
  for (const callback of subscribers) callback();
}

function select(wallet: Wallet, account: Account) {
  unlisten?.();
  connected = { wallet, account };
  remember(wallet.name);
  unlisten = feature<Events>(wallet, "standard:events")?.on(
    "change",
    ({ accounts }) => {
      if (!accounts || connected?.wallet !== wallet) return;
      const active = findAccount(accounts);
      connected = active ? { wallet, account: active } : undefined;
      if (!active) remember();
      notify();
    },
  );
  notify();
}

function menuWallets() {
  return registry
    .get()
    .filter((wallet) => {
      const sign = feature<SignTransaction>(wallet, "solana:signTransaction");
      return (
        wallet.chains.includes(mainnet) &&
        !!feature(wallet, "standard:connect") &&
        !!feature(wallet, "solana:signMessage") &&
        sign?.supportedTransactionVersions.includes("legacy")
      );
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function restore() {
  if (connected || choosing) return;
  try {
    const name = sessionStorage.getItem(selectedKey);
    const wallet = menuWallets().find((item) => item.name === name);
    if (!wallet) return;
    const account = findAccount(wallet.accounts);
    if (account) select(wallet, account);
  } catch {}
}

registry.on("register", () => {
  restore();
  notify();
});
registry.on("unregister", (...wallets) => {
  if (connected && wallets.includes(connected.wallet)) {
    unlisten?.();
    connected = undefined;
    remember();
  }
  notify();
});
restore();

export const walletSession = {
  list: menuWallets,
  current: () => connected,
  subscribe(callback: () => void) {
    subscribers.add(callback);
    return () => subscribers.delete(callback);
  },
  async connect(wallet: Wallet) {
    if (choosing) return;
    choosing = true;
    try {
      const response = await feature<Connect>(
        wallet,
        "standard:connect",
      )?.connect();
      const account = findAccount(response?.accounts ?? wallet.accounts);
      if (!account)
        throw new Error(
          "Choose an account that supports Solana Mainnet message and transaction signing.",
        );
      select(wallet, account);
    } finally {
      choosing = false;
    }
  },
  async disconnect() {
    const wallet = connected?.wallet;
    unlisten?.();
    unlisten = undefined;
    connected = undefined;
    remember();
    notify();
    if (wallet)
      await feature<{ disconnect(): Promise<void> }>(
        wallet,
        "standard:disconnect",
      )
        ?.disconnect()
        .catch(() => undefined);
  },
  async signManifest(expectedWallet: string, message: Uint8Array) {
    const state = requireAccount(expectedWallet);
    const [result] = await feature<SignMessage>(
      state.wallet,
      "solana:signMessage",
    )!.signMessage({
      account: state.account,
      message,
    });
    requireAccount(expectedWallet);
    if (
      !result ||
      result.signedMessage.length !== message.length ||
      !message.every((byte, index) => byte === result.signedMessage[index])
    ) {
      throw new Error(
        "The wallet did not sign the exact Launch Manifest bytes.",
      );
    }
    return result.signature;
  },
  async signTransaction(expectedWallet: string, transaction: Uint8Array) {
    const state = requireAccount(expectedWallet);
    const [result] = await feature<SignTransaction>(
      state.wallet,
      "solana:signTransaction",
    )!.signTransaction({
      account: state.account,
      transaction,
      chain: mainnet,
    });
    requireAccount(expectedWallet);
    if (!result?.signedTransaction)
      throw new Error("The wallet did not return a signed transaction.");
    return result.signedTransaction;
  },
};

function requireAccount(address: string) {
  if (!connected || connected.account.address !== address) {
    throw new Error("Reconnect the developer wallet shown in this preview.");
  }
  return connected;
}

export function walletError(error: unknown, fallback: string) {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === 4001
  )
    return "The request was declined in your wallet.";
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
