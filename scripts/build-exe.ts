/**
 * Build the standalone, single-file Hydra LLM Studio executable with Bun. The
 * UI files (ui/) are embedded inside the executable, so it runs on its own
 * with no ui folder beside it. It opens in its own app window (Edge or
 * Chrome) when one is available.
 *
 *   dist/HydraLLMStudio.exe   (or dist/HydraLLMStudio on macOS/Linux)
 *
 * Run with: bun run build:exe
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const dist = join(root, "dist");
const isWindows = process.platform === "win32";
const exeName = isWindows ? "HydraLLMStudio.exe" : "HydraLLMStudio";
const outfile = join(dist, exeName);
const iconPath = join(root, "assets", "hydra.ico");

function fail(message: string): never {
  console.error(`build-exe: ${message}`);
  process.exit(1);
}

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown };
    const raw = typeof pkg.version === "string" ? pkg.version.trim().replace(/^v/i, "") : "";
    const parts = raw.split(".").map((part) => Number.parseInt(part, 10));
    if (parts.length >= 3 && parts.slice(0, 3).every((part) => Number.isInteger(part) && part >= 0)) {
      return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
    }
  } catch {
    // fall through to the safe default below
  }
  return "0.0.0.0";
}

if (!existsSync(join(root, "src", "server.ts"))) fail("src/server.ts was not found. Run this from the repository.");
if (!existsSync(join(root, "ui", "index.html"))) fail("ui/index.html was not found.");
if (isWindows && !existsSync(iconPath)) fail(`The Windows icon was not found: ${iconPath}`);

mkdirSync(dist, { recursive: true });
rmSync(outfile, { force: true });

const args = [
  process.execPath,
  "build",
  join(root, "src", "server.ts"),
  "--compile",
  "--asset",
  join(root, "ui"),
  "--outfile",
  outfile,
];
if (isWindows) {
  args.push(
    "--windows-hide-console",
    `--windows-icon=${iconPath}`,
    "--windows-title=Hydra LLM Studio",
    "--windows-publisher=Hydra LLM Studio",
    `--windows-version=${packageVersion()}`,
    "--windows-description=Local LLM downloader, model library and chat studio",
    "--windows-copyright=Copyright (c) Hydra LLM Studio",
  );
}

console.log(`Bundling ${exeName} (${process.platform}/${process.arch}) with Bun ${Bun.version}...`);
const result = Bun.spawnSync(args, { cwd: root, stdout: "inherit", stderr: "inherit" });
if (result.exitCode !== 0) fail(`bun build --compile failed with exit code ${result.exitCode}.`);
if (!existsSync(outfile)) fail("The executable was not created.");

// The UI is inside the executable now. Remove any old copied ui folder.
const uiDest = join(dist, "ui");
rmSync(uiDest, { recursive: true, force: true });

for (const [source, target] of [
  ["README.md", "README.md"],
  ["docs/SETUP.md", "SETUP.md"],
  ["SECURITY.md", "SECURITY.md"],
  ["LICENSE", "LICENSE"],
] as const) {
  const from = join(root, source);
  if (existsSync(from)) cpSync(from, join(dist, target));
}

const sizeMb = (statSync(outfile).size / (1024 * 1024)).toFixed(1);
console.log(`Built ${outfile} (${sizeMb} MB).`);
console.log("The UI is embedded in the executable. It runs as a single file.");
