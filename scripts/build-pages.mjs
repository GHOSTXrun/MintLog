import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Use the Node adapter to prerender the public pages. Publish only its
// client output and provide static landing pages for server features.
const previewPages = { "block-zero": "genesis" };
const serverPages = {
  launch: ["Launch", "Token launches require the hosted MintLog server."],
  explorer: ["Explorer", "Live launch records require the hosted MintLog server."],
  "block-zero": ["Block Zero", "Live genesis analysis requires the hosted MintLog server."],
};
for (const [route, [title, message]] of Object.entries(serverPages)) {
  const feature = previewPages[route];
  writeFileSync(
    `src/pages/${route}.astro`,
    route === "launch" ? `---
import BaseLayout from "@/layouts/BaseLayout.astro";
import ContentLaunch from "@/components/Firstblock/ContentLaunch.astro";
---
<BaseLayout title="Launch" description="Prepare an SPL token launch on Solana.">
  <ContentLaunch staticPreview />
</BaseLayout>
` : feature ? `---
import BaseLayout from "@/layouts/BaseLayout.astro";
import PagesFeaturePreview from "@/components/Firstblock/PagesFeaturePreview.astro";
---
<BaseLayout title="${title}">
  <PagesFeaturePreview />
</BaseLayout>
` : `---
import BaseLayout from "@/layouts/BaseLayout.astro";
import Section from "@/components/Wrapper/Section.astro";
---
<BaseLayout title="${title}" description="${message}">
  <Section>
    <h1>${title}</h1>
    <p>${message}</p>
    <a href="/protocol">Read the protocol</a>
  </Section>
</BaseLayout>
`,
  );
}

const base = (process.env.PAGES_BASE_PATH ?? "").replace(/\/$/, "");
execFileSync("npm", ["run", "build", "--", ...(base ? ["--base", base] : [])], {
  stdio: "inherit",
  env: { ...process.env, MINTLOG_PAGES_BUILD: "1" },
});
const output = "dist/client";
for (const path of ["index.html", ...Object.keys(serverPages).map((name) => `${name}/index.html`)]) {
  if (!existsSync(join(output, path))) throw new Error(`Missing rendered page: ${path}`);
}

if (base) {
  for (const file of readdirSync(output, { recursive: true })) {
    if (!file.endsWith(".html")) continue;
    const path = join(output, file);
    const html = readFileSync(path, "utf8");
    const prefixed = html.replace(
      /(\b(?:href|src|action|poster)=)(["'])(\/(?!\/)[^"']*)\2/g,
      (_attribute, name, quote, url) => {
        while (url.startsWith(`${base}${base}/`)) url = url.slice(base.length);
        if (url === base || url.startsWith(`${base}/`)) {
          return `${name}${quote}${url}${quote}`;
        }
        return `${name}${quote}${base}${url}${quote}`;
      },
    );
    writeFileSync(path, prefixed);
  }
}

const homepage = readFileSync(join(output, "index.html"), "utf8");
const assets = [...new Set(
  Array.from(homepage.matchAll(/(?:href|src)=["']([^"']+)["']/g), ([, url]) => url)
    .filter((url) => url.includes("/_astro/") || url.endsWith("/mintlog-logo.jpg")),
)];
if (!assets.includes(`${base}/mintlog-logo.jpg`)) {
  throw new Error("The homepage is missing the correct MintLog logo URL.");
}
if (!homepage.includes(".project-hero_wrap")) {
  throw new Error("The homepage is missing its embedded styles.");
}
for (const asset of assets) {
  if (!asset.startsWith(`${base}/`) || !existsSync(join(output, asset.slice(base.length + 1)))) {
    throw new Error(`Missing or incorrectly prefixed homepage asset: ${asset}`);
  }
  console.log(`Verified homepage asset: ${asset}`);
}
