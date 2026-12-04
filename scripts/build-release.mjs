// Builds core + preloaded plugins, builds the release installer executable,
// verifies dist/WhatsForge-Setup.exe, and writes root version.json for OTA checks.
//
//   node scripts/build-release.mjs
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";

const root = resolvePath(import.meta.dirname, "..");
const pnpmBin = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = String(pkg.version || "0.0.0").trim();
const cargoToml = readFileSync(join(root, "packages/loader/Cargo.toml"), "utf8");
const cargoVersionMatch = cargoToml.match(/^version\s*=\s*"([^"]+)"/m);
const cargoVersion = cargoVersionMatch?.[1]?.trim();
if (!cargoVersion || cargoVersion !== version) {
    console.error(
        `Version mismatch: package.json=${version}, packages/loader/Cargo.toml=${cargoVersion ?? "unknown"}`
    );
    process.exit(1);
}

console.log(`Building WhatsForge v${version} release...`);
execFileSync(pnpmBin, ["build"], {
    stdio: "inherit",
    cwd: root,
    shell: process.platform === "win32"
});
execFileSync(process.execPath, [join(root, "scripts/build-installer.mjs")], {
    stdio: "inherit",
    cwd: root
});

const installerPath = join(root, "dist/WhatsForge-Setup.exe");
if (!existsSync(installerPath)) {
    console.error(`Expected installer missing at ${installerPath}`);
    process.exit(1);
}

const bytes = readFileSync(installerPath);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const size = statSync(installerPath).size;

const manifest = {
    version,
    url: `https://github.com/MayukXT/WhatsForge/releases/download/v${version}/WhatsForge-Setup.exe`,
    sha256,
    size,
    releaseName: `WhatsForge v${version}`,
    releaseNotes: `WhatsForge v${version} release`,
    releaseUrl: `https://github.com/MayukXT/WhatsForge/releases/tag/v${version}`
};

const manifestPath = join(root, "version.json");
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`);
console.log(
    `\nRelease ready:\n  Installer: ${installerPath} (${size} bytes)\n  SHA-256:   ${sha256}\n  Manifest:  ${manifestPath}`
);
