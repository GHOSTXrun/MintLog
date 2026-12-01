const rawAddress = "0x3099fa220fa764f0b5f967a0654da7a132032e2c";
const rawX =
  import.meta.env.PUBLIC_FIRSTBLOCK_X_URL?.trim() || "https://x.com/MintLogfun";

export const siteConfig = {
  contractAddress:
    rawAddress && /^0x[a-f0-9]{40}$/i.test(rawAddress)
      ? rawAddress
      : undefined,
  xUrl:
    rawX && /^https:\/\/(?:www\.)?x\.com\/[A-Za-z0-9_]{1,15}\/?$/.test(rawX)
      ? rawX
      : undefined,
  network: "Elysium Mainnet",
  navigation: [
    { label: "Home", href: "/" },
    { label: "Launch", href: "/launch" },
    { label: "Block Zero", href: "/block-zero" },
    { label: "Explorer", href: "/explorer" },
    { label: "Protocol", href: "/protocol" },
  ],
};
