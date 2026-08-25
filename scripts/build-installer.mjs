// Builds the installer. Assumes `pnpm build` has already produced the core
// bundle — `packages/loader/build.rs` refuses to compile if the bundle's build
// id does not match the stamped one, so a stale core fails the build rather
// than shipping.
//
//   node scripts/build-installer.mjs [--debug]
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";

const root = resolvePath(import.meta.dirname, "..");
const debug = process.argv.includes("--debug");
const profile = debug ? "debug" : "release";

const manifest = join(root, "packages/loader/Cargo.toml");
const args = ["build", "--manifest-path", manifest];
if (!debug) args.push("--release");

console.log(`cargo ${args.join(" ")}`);
try {
    execFileSync("cargo", args, { stdio: "inherit", cwd: root });
} catch {
    // cargo already printed the diagnostics; a stack trace on top adds nothing.
    process.exit(1);
}

const built = join(root, "packages/loader/target", profile, "whatsforge.exe");
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });
const setup = join(dist, "WhatsForge-Setup.exe");
copyFileSync(built, setup);

const coreId = readFileSync(join(root, "packages/core/dist/build-id.txt"), "utf8").trim();
const mb = (statSync(setup).size / 1024 / 1024).toFixed(2);
console.log(`\n${setup}\n  ${mb} MB, core ${coreId}, ${profile} build`);
