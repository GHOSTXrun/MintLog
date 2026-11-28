import bs58 from "bs58";
import { Buffer } from "buffer";
import { formatUnits, sol } from "../types";
import type { LaunchProgress, QuotePreview } from "../types";
import { walletError, walletSession } from "./wallet";
import type { Keypair } from "@solana/web3.js";

const root = document.querySelector<HTMLElement>("[data-launch]");
if (root?.dataset.staticPreview === "true") mountDraft(root);
else if (root) mount(root);

function mountDraft(panel: HTMLElement) {
  const form = panel.querySelector<HTMLFormElement>("[data-launch-form]");
  const button = panel.querySelector<HTMLButtonElement>("[data-preview-button]");
  const status = panel.querySelector<HTMLElement>("[data-launch-status]");
  if (!form || !button || !status) return;

  button.disabled = false;
  form.addEventListener("input", () => {
    status.hidden = true;
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const draft = new FormData(form);
    const image = draft.get("image");
    const amount = String(draft.get("initialBuy"));
    if (!(image instanceof File) || !["image/png", "image/jpeg", "image/webp"].includes(image.type) || image.size > 2_500_000 || image.size === 0) {
      status.textContent = "Choose a PNG, JPEG, or WebP image up to 2.5 MB.";
    } else {
      status.textContent = `Draft ready: ${draft.get("name")} (${draft.get("symbol")}), image ${image.name}, initial buy ${amount} SOL. Your draft has not been uploaded or signed.`;
    }
    status.hidden = false;
  });
}

function mount(panel: HTMLElement) {
  const get = <T extends HTMLElement>(selector: string) =>
    panel.querySelector<T>(selector)!;
  const form = get<HTMLFormElement>("[data-launch-form]");
  const fields = get<HTMLFieldSetElement>("[data-launch-fields]");
  const preview = get("[data-launch-preview]");
  const result = get("[data-launch-result]");
  const status = get("[data-launch-status]");
  const previewButton = get<HTMLButtonElement>("[data-preview-button]");
  const manifestButton = get<HTMLButtonElement>("[data-manifest-button]");
  const transactionButton = get<HTMLButtonElement>("[data-transaction-button]");
  const editButton = get<HTMLButtonElement>("[data-edit-button]");
  const checkButton = get<HTMLButtonElement>("[data-check-button]");
  const resendButton = get<HTMLButtonElement>("[data-resend-button]");
  const resetButton = get<HTMLButtonElement>("[data-reset-button]");
  const proofLink = get<HTMLAnchorElement>("[data-proof-link]");
  const storageKey = "firstblock.pendingLaunch";

  let quote: QuotePreview | undefined;
  let mintKey: Keypair | undefined;
  let walletSignature = "";
  let signedWire = "";
  let busy = false;
  let attempts = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let tracked: { quoteId: string; mint: string } | undefined;
  let progress: LaunchProgress | undefined;
  const configured = panel.dataset.configured === "true";

  function tell(text: string) {
    status.hidden = !text;
    status.textContent = text;
  }

  function render() {
    const active = walletSession.current()?.account.address;
    const matching = !!active && active === quote?.manifest.developerWallet;
    const tracking = !!tracked;
    const terminal =
      progress && ["finalized", "failed", "expired"].includes(progress.state);
    preview.hidden = !quote || tracking;
    result.hidden = !tracking;
    fields.disabled = busy || !!quote || tracking;
    previewButton.disabled = busy || !configured || !!quote || tracking;
    manifestButton.hidden = !!walletSignature;
    transactionButton.hidden = !walletSignature;
    manifestButton.disabled = busy || !matching;
    transactionButton.disabled = busy || !matching;
    editButton.disabled = busy;
    checkButton.disabled = busy || !!terminal;
    checkButton.hidden = !!terminal;
    resendButton.hidden = !signedWire && progress?.state !== "submitted";
    resendButton.disabled = busy || !!terminal;
    if (terminal) resendButton.hidden = true;
    resetButton.hidden =
      !terminal && !(progress?.state === "signed" && !signedWire);
    resetButton.disabled = busy;
    proofLink.href = tracked ? "/proof/" + tracked.mint : "/block-zero";

    if (tracking && tracked) {
      const labels = {
        quoted: "Awaiting manifest",
        signed: "Manifest signed",
        submitted: "Pending",
        finalized: "Finalized",
        failed: "Failed",
        expired: "Expired",
      };
      get('[data-result="state"]').textContent = progress
        ? labels[progress.state]
        : "Checking";
      get('[data-result="mint"]').textContent = tracked.mint;
      get('[data-result="slot"]').textContent =
        progress?.slot?.toLocaleString("en-US") ?? "Unavailable";
      const signature = get<HTMLAnchorElement>('[data-result="signature"]');
      signature.textContent = progress?.signature ?? "Unavailable";
      if (progress?.signature)
        signature.href = "https://explorer.solana.com/tx/" + progress.signature;
      else signature.removeAttribute("href");
    }
  }

  async function work(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    render();
    try {
      await action();
    } catch (error) {
      tell(walletError(error, "This step could not be completed. Try again."));
    } finally {
      busy = false;
      render();
    }
  }

  function showQuote(value: QuotePreview) {
    const manifest = value.manifest;
    const items = {
      token: manifest.tokenName + " (" + manifest.tokenSymbol + ")",
      mint: manifest.mintAddress,
      wallet: manifest.developerWallet,
      cap: sol(manifest.declaredInitialBuyLamports),
      holdings:
        formatUnits(manifest.declaredInitialHoldingsRaw, 6) +
        " " +
        manifest.tokenSymbol,
      fee: sol(value.networkFeeLamports),
      deposits: sol(value.estimatedNonBuyDebitLamports),
      buy: sol(value.estimatedBuyDebitLamports),
      debit: sol(value.estimatedDebitLamports),
      expiry: new Date(value.expiresAt).toLocaleTimeString(),
      hash: value.manifestHash,
      canonical: value.canonical,
    };
    for (const [key, data] of Object.entries(items))
      get('[data-quote="' + key + '"]').textContent = data;
    get<HTMLAnchorElement>("[data-metadata-link]").href = manifest.metadataUri;
  }

  function stash(value?: { quoteId: string; mint: string }) {
    tracked = value;
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {}
  }

  function clear() {
    clearTimeout(pollTimer);
    attempts = 0;
    quote = undefined;
    mintKey = undefined;
    walletSignature = "";
    signedWire = "";
    progress = undefined;
    stash();
    tell("");
    render();
  }

  function update(next: LaunchProgress) {
    progress = next;
    if (next.state === "finalized") {
      tell(
        "Solana finalized the transaction and MintLog verified the mint creation.",
      );
      signedWire = "";
      mintKey = undefined;
    } else if (next.state === "submitted") {
      tell(
        next.issue ?? "Waiting for finalized confirmation on Solana Mainnet.",
      );
    } else if (next.state === "signed") {
      tell(
        "The manifest is saved. A signed transaction has not been recorded yet.",
      );
    } else {
      tell(next.issue ?? "The launch has no finalized creation.");
    }
    render();
  }

  function schedule() {
    clearTimeout(pollTimer);
    if (progress?.state === "submitted" && attempts < 24) {
      attempts++;
      pollTimer = setTimeout(() => {
        if (busy) {
          schedule();
          return;
        }
        void work(check);
      }, 4_000);
    }
  }

  async function check() {
    if (!tracked) return;
    clearTimeout(pollTimer);
    try {
      update(
        await request<LaunchProgress>(
          "/api/launch/status?mint=" + encodeURIComponent(tracked.mint),
        ),
      );
    } catch (error) {
      if (
        error instanceof RequestError &&
        error.status === 404 &&
        !signedWire
      ) {
        const mint = tracked.mint;
        update({
          state: "failed",
          mint,
          signature: null,
          slot: null,
          issue: error.message,
        });
        return;
      }
      throw error;
    } finally {
      schedule();
    }
  }

  async function broadcast() {
    if (!tracked) return;
    tell("Submitting the wallet-signed transaction to Solana Mainnet…");
    try {
      update(
        await post<LaunchProgress>("submit", {
          quoteId: tracked.quoteId,
          ...(signedWire && { transaction: signedWire }),
        }),
      );
      attempts = 0;
      schedule();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith("The blockhash expired before submission.") &&
        quote &&
        mintKey
      ) {
        stash();
        signedWire = "";
        progress = undefined;
      }
      throw error;
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!configured || busy || quote || tracked || !form.reportValidity())
      return;
    const state = walletSession.current();
    if (!state) {
      tell("Connect a wallet before previewing your launch.");
      get<HTMLButtonElement>("[data-wallet-open]").click();
      return;
    }
    const formData = new FormData(form);
    const image = formData.get("image");
    if (!(image instanceof File) || image.size > 2_500_000) {
      tell("Choose a PNG, JPEG, or WebP image up to 2.5 MB.");
      return;
    }
    void work(async () => {
      tell("Uploading metadata and simulating the launch on Solana Mainnet…");
      const { Keypair } = await import("@solana/web3.js");
      mintKey = Keypair.generate();
      formData.set("wallet", state.account.address);
      formData.set("mint", mintKey.publicKey.toBase58());
      quote = await request<QuotePreview>("/api/launch/quote", {
        method: "POST",
        body: formData,
      });
      showQuote(quote);
      tell(
        "Review the launch and sign the manifest when ready. The manifest signature spends no SOL.",
      );
      render();
      if (!manifestButton.disabled) manifestButton.focus();
      else preview.scrollIntoView({ block: "nearest" });
    });
  });

  manifestButton.addEventListener(
    "click",
    () =>
      void work(async () => {
        if (!quote) return;
        tell("Review and sign the Launch Manifest in your wallet…");
        const signature = bs58.encode(
          await walletSession.signManifest(
            quote.manifest.developerWallet,
            new TextEncoder().encode(quote.canonical),
          ),
        );
        await post("prepare", {
          quoteId: quote.quoteId,
          walletSignature: signature,
        });
        walletSignature = signature;
        tell(
          "The signed manifest is saved. Review and approve the separate mainnet transaction to launch.",
        );
      }),
  );

  transactionButton.addEventListener(
    "click",
    () =>
      void work(async () => {
        if (!quote || !mintKey || !walletSignature) return;
        const { transaction } = await post<{ transaction: string }>("prepare", {
          quoteId: quote.quoteId,
          walletSignature,
        });
        const { Transaction } = await import("@solana/web3.js");
        const localMint = mintKey;
        const tx = Transaction.from(Buffer.from(transaction, "base64"));
        tx.partialSign(localMint);
        const partiallySigned = tx.serialize({ requireAllSignatures: false });
        tell("Review the mainnet transaction, then confirm it in your wallet…");
        const signed = Transaction.from(
          await walletSession.signTransaction(
            quote.manifest.developerWallet,
            new Uint8Array(partiallySigned),
          ),
        );
        if (!signed.serializeMessage().equals(tx.serializeMessage()))
          throw new Error("The wallet returned a changed transaction.");
        if (!signed.verifySignatures(false))
          throw new Error("The transaction signatures are invalid.");
        if (
          signed.signatures.some(
            (item) =>
              item.publicKey.equals(localMint.publicKey) && !item.signature,
          )
        )
          signed.partialSign(localMint);
        signedWire = signed.serialize().toString("base64");
        stash({ quoteId: quote.quoteId, mint: quote.manifest.mintAddress });
        render();
        await broadcast();
      }),
  );

  editButton.addEventListener("click", clear);
  resetButton.addEventListener("click", clear);
  checkButton.addEventListener("click", () => {
    attempts = 0;
    void work(check);
  });
  resendButton.addEventListener("click", () => void work(broadcast));
  walletSession.subscribe(render);

  try {
    const prior = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (
      prior &&
      typeof prior.quoteId === "string" &&
      /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(prior.mint)
    ) {
      tracked = prior;
      void work(check);
    }
  } catch {}
  render();
}

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data)
    throw new RequestError(
      response.status,
      data?.error ?? "The server could not complete the request.",
    );
  return data;
}

function post<T>(route: string, payload: object) {
  return request<T>("/api/launch/" + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}
