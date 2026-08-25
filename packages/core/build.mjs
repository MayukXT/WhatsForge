import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const outFile = resolve(here, "dist/whatsforge.js");
const watch = process.argv.includes("--watch");
const dev = watch || process.argv.includes("--dev");

/** @type {import("esbuild").BuildOptions} */
const options = {
    entryPoints: [resolve(here, "src/index.ts")],
    outfile: outFile,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome120",
    // The loader hands this to Page.addScriptToEvaluateOnNewDocument as a
    // string, so it must be one self-contained expression with no imports and
    // nothing that assumes a module scope.
    legalComments: "none",
    minify: !dev,
    sourcemap: false,
    define: {
        __WF_DEV__: String(dev)
    },
    logLevel: "info"
};

// The build id goes in the bundle and is what the loader compares against to
// decide whether to reinstall. Re-sending an unchanged script on every
// reconnect is what produced duplicate listeners in the predecessor project.
function stampBuildId() {
    const src = readFileSync(outFile, "utf8");
    const id = createHash("sha256").update(src).digest("hex").slice(0, 12);
    writeFileSync(outFile, src.replace("__WF_BUILD_ID__", id));
    writeFileSync(resolve(here, "dist/build-id.txt"), id);
    return id;
}

mkdirSync(resolve(here, "dist"), { recursive: true });

if (watch) {
    const ctx = await esbuild.context({
        ...options,
        plugins: [
            {
                name: "stamp",
                setup(build) {
                    build.onEnd(result => {
                        if (result.errors.length) return;
                        console.log(`whatsforge dev build ${stampBuildId()}`);
                    });
                }
            }
        ]
    });
    await ctx.watch();
    console.log("watching packages/core/src");
} else {
    await esbuild.build(options);
    console.log(`whatsforge build ${stampBuildId()}`);
}
