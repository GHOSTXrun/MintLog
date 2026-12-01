import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative, isAbsolute } from "node:path";

const work = mkdtempSync(join(tmpdir(), "mintlog-compiler-"));
try {
  const args = ["install", "--prefix", work, "--no-package-lock", "--ignore-scripts",
    "--no-audit", "--no-fund", "solc@0.8.30", "@openzeppelin/contracts@5.4.0"];
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run the compiler through npm.");
  execFileSync(process.execPath, [npm, ...args], { stdio: "inherit" });
  const require = createRequire(join(work, "package.json"));
  const solc = require("solc");
  const vendor = join(work, "node_modules");
  const source = "contracts/MintLogToken.sol";
  const input = {
    language: "Solidity",
    sources: { [source]: { content: readFileSync(source, "utf8") } },
    settings: {
      evmVersion: "paris",
      optimizer: { enabled: true, runs: 200 },
      outputSelection: { "*": { "*": ["evm.bytecode.object"] } }
    }
  };
  const compiled = JSON.parse(solc.compile(JSON.stringify(input), {
    import(path) {
      const file = resolve(vendor, path);
      const name = relative(vendor, file);
      if (!name.startsWith("@openzeppelin/") || isAbsolute(name)) return { error: "Unsupported import" };
      return { contents: readFileSync(file, "utf8") };
    }
  }));
  const errors = (compiled.errors ?? []).filter(item => item.severity === "error");
  if (errors.length) throw new Error(errors.map(item => item.formattedMessage).join("\n"));
  const bytecode = compiled.contracts[source].MintLogToken.evm.bytecode.object;
  if (!/^[0-9a-f]+$/i.test(bytecode)) throw new Error("Missing compiled bytecode");
  mkdirSync("public/generated", { recursive: true });
  writeFileSync("public/generated/mintlog-token.json", JSON.stringify({ bytecode: "0x" + bytecode }));
} finally {
  rmSync(work, { recursive: true, force: true });
}
