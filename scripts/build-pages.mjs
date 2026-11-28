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
      (attribute, name, quote, url) => {
        if (url === base || url.startsWith(`${base}/`)) return attribute;
        return `${name}${quote}${base}${url}${quote}`;
      },
    );
    writeFileSync(path, prefixed);
  }
}
