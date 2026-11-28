const officialMint = "";
const rawAddress = officialMint || import.meta.env.PUBLIC_FIRSTBLOCK_CA?.trim();
const rawX =
  import.meta.env.PUBLIC_FIRSTBLOCK_X_URL?.trim() || "https://x.com/MintLogfun";

export const siteConfig = {
  contractAddress:
    rawAddress && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawAddress)
      ? rawAddress
      : undefined,
  xUrl:
    rawX && /^https:\/\/(?:www\.)?x\.com\/[A-Za-z0-9_]{1,15}\/?$/.test(rawX)
      ? rawX
      : undefined,
  network: "Solana Mainnet",
  navigation: [
    { label: "Home", href: "/" },
    { label: "Launch", href: "/launch" },
    { label: "Block Zero", href: "/block-zero" },
    { label: "Explorer", href: "/explorer" },
    { label: "Protocol", href: "/protocol" },
  ],
};
