// @ts-check
import { defineConfig, fontProviders } from "astro/config";
import sitemap from "@astrojs/sitemap";
import node from "@astrojs/node";
import vercel from "@astrojs/vercel";
import { loadEnv } from "vite";
const env = loadEnv(
  process.env.NODE_ENV || "production",
  process.cwd(),
  "PUBLIC_",
);
import { isNoindexRoute } from "./src/utils/seo.ts";
const site =
  process.env.PUBLIC_SITE_URL || env.PUBLIC_SITE_URL || "https://example.com";

export default defineConfig({
  site,
  ...(process.env.MINTLOG_PAGES_BUILD === "1" && {
    build: { inlineStylesheets: "always" },
  }),
  adapter:
    process.env.VERCEL === "1"
      ? vercel({
          excludeFiles: [
            "./.firstblock/records.db",
            "./.firstblock/records.db-wal",
            "./.firstblock/records.db-shm",
            "./.firstblock/records.db-journal",
          ],
        })
      : node({ mode: "standalone" }),
  devToolbar: { enabled: false },
  integrations: [
    sitemap({
      customPages: ["/launch", "/block-zero", "/explorer"].map(
        (path) => new URL(path, site).href,
      ),
      filter: (page) => !isNoindexRoute(new URL(page).pathname),
    }),
  ],
  fonts: [
    {
      name: "Inter",
      cssVariable: "--font-inter",
      provider: fontProviders.local(),
      options: {
        variants: [
          {
            weight: 400,
            style: "normal",
            src: ["./src/assets/fonts/inter-regular.woff2"],
          },
        ],
      },
    },
  ],
  vite: { build: { cssTarget: "safari15.4" } },
});
