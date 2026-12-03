import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { discover, VIRTUAL_ID } from "../../scripts/plugin-discovery.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outFile = resolve(here, "dist/whatsforge.js");
const pluginsOutRoot = resolve(here, "dist/plugins");
const watch = process.argv.includes("--watch");
const dev = watch || process.argv.includes("--dev");

/**
 * One version, read from the workspace root.
 *
 * It used to be a literal in updater.ts, a second literal in the panel's version
 * pill and a third in package.json, so a release meant remembering three places
 * and the pill was already a release behind.
 */
const { version } = JSON.parse(readFileSync(resolve(here, "../../package.json"), "utf8"));

/**
 * Shipped builds discover and execute preloaded + custom plugins from disk
 * (`%LOCALAPPDATA%\WhatsForge\plugins\`) rather than baking them inside core,
 * while Vitest still loads the full virtual catalog via vitest.config.mts.
 */
const plugins = {
    name: "whatsforge-plugins",
    setup(build) {
        build.onResolve({ filter: new RegExp(`^${VIRTUAL_ID}$`) }, () => ({
            path: VIRTUAL_ID,
            namespace: "wf-plugins"
        }));
        build.onLoad({ filter: /.*/, namespace: "wf-plugins" }, () => ({
            contents: "export default [];\n",
            resolveDir: here,
            loader: "ts"
        }));
    }
};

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
    banner: {
        js: `/*! Phosphor Icons (https://phosphoricons.com)\n${readFileSync(resolve(here, "../../assets/licenses/Phosphor-LICENSE.txt"), "utf8")}*/`
    },
    minify: !dev,
    sourcemap: false,
    // Plugins import from "@whatsforge/core" rather than reaching into the tree,
    // so the surface they see is the same one runtime-loaded plugins will get.
    alias: {
        "@whatsforge/core": resolve(here, "src/api.ts")
    },
    define: {
        __WF_DEV__: String(dev),
        __WF_VERSION__: JSON.stringify(version)
    },
    plugins: [plugins],
    logLevel: "info"
};

// The build id goes in the bundle and is what the loader compares against to
// decide whether to reinstall. Re-sending an unchanged script on every
// reconnect without checking its id would produce duplicate listeners.
function stampBuildId() {
    const src = readFileSync(outFile, "utf8");
    const iconData = `data:image/png;base64,${readFileSync(
        resolve(here, "../../assets/icons/whatsforge-64.png")
    ).toString("base64")}`;
    const withIcon = src.replace("__WF_ICON_DATA__", iconData);
    const id = createHash("sha256").update(withIcon).digest("hex").slice(0, 12);
    writeFileSync(outFile, withIcon.replace("__WF_BUILD_ID__", id));
    writeFileSync(resolve(here, "dist/build-id.txt"), id);
    return id;
}

async function buildPreloadedPlugins(buildId) {
    rmSync(pluginsOutRoot, { recursive: true, force: true });
    mkdirSync(pluginsOutRoot, { recursive: true });
    const firstParty = discover().filter(entry => entry.origin === "first-party");
    for (const entry of firstParty) {
        const folder = basename(dirname(entry.file));
        const pluginOutDir = resolve(pluginsOutRoot, folder);
        mkdirSync(pluginOutDir, { recursive: true });
        await esbuild.build({
            entryPoints: [entry.file],
            outfile: resolve(pluginOutDir, "index.js"),
            bundle: true,
            format: "cjs",
            platform: "browser",
            target: "chrome120",
            external: ["@whatsforge/core"],
            legalComments: "none",
            minify: !dev,
            sourcemap: false,
            define: {
                __WF_DEV__: String(dev),
                __WF_VERSION__: JSON.stringify(version)
            },
            logLevel: "silent"
        });
        writeFileSync(
            resolve(pluginOutDir, "plugin.json"),
            `${JSON.stringify({ folder, builtin: true, entry: "index.js", buildId }, null, 2)}\n`
        );
    }
    return firstParty.length;
}

mkdirSync(resolve(here, "dist"), { recursive: true });

if (watch) {
    const ctx = await esbuild.context({
        ...options,
        plugins: [
            ...options.plugins,
            {
                name: "stamp",
                setup(build) {
                    build.onEnd(async result => {
                        if (result.errors.length) return;
                        const id = stampBuildId();
                        const count = await buildPreloadedPlugins(id);
                        console.log(`whatsforge dev build ${id} (${count} preloaded plugins)`);
                    });
                }
            }
        ]
    });
    await ctx.watch();
    console.log("watching packages/core/src");
} else {
    await esbuild.build(options);
    const id = stampBuildId();
    const count = await buildPreloadedPlugins(id);
    console.log(`whatsforge v${version} build ${id} with ${count} plugins`);
}
