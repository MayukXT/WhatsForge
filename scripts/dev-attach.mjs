// Loads the built core into the running WhatsApp Desktop client and reports what
// it found. This is the dev-loop stand-in for the Rust loader.
//
//   pnpm attach            build once, inject, report, stream logs
//   pnpm attach --once     inject, report, exit
//   pnpm attach --watch    re-inject whenever dist/whatsforge.js changes
//
// It only ever registers a document_start script and reloads the page: no
// messages are sent, nothing in the account is touched.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findPage, Session } from "./cdp.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundlePath = join(root, "packages/core/dist/whatsforge.js");
const pluginsDir = join(root, "packages/core/dist/plugins");

const once = process.argv.includes("--once");
const watching = process.argv.includes("--watch");

function readBundle() {
    try {
        return readFileSync(bundlePath, "utf8");
    } catch {
        console.error(
            `no build at ${bundlePath} — run "pnpm dev" or "node packages/core/build.mjs --dev" first`
        );
        process.exit(2);
    }
}

const REPORT = `(() => {
    const wf = window.__whatsforge;
    if (!wf) return null;
    const aliases = {};
    for (const [alias, name] of Object.entries(wf.aliases)) {
        const found = wf.find({ alias });
        aliases[alias] = found.exports ? name : \`FAILED (\${found.reason})\`;
    }
    return { buildId: wf.buildId, modules: wf.moduleCount(), hooks: wf.hooks.hookCount(), aliases };
})()`;

/**
 * Waits for the flood of module definitions to go quiet, so aliases are judged
 * fairly. It never fully stops: WhatsApp loads plenty of modules lazily as you
 * move around the UI, so the registry keeps growing after this returns.
 */
async function waitForQuiet(session, timeoutMs = 30000) {
    const started = Date.now();
    let last = -1;
    let stable = 0;
    while (Date.now() - started < timeoutMs) {
        await new Promise(r => setTimeout(r, 500));
        const count = await session.evaluate("window.__whatsforge ? window.__whatsforge.moduleCount() : -1");
        if (count < 0) continue;
        if (count === last) {
            if (++stable >= 3) return count;
        } else {
            stable = 0;
            last = count;
        }
    }
    return last;
}

const page = await findPage();
const session = await Session.open(page);
await session.send("Page.enable");
await session.send("Runtime.enable");

// Only our own output; the page's console is noisy and none of it is ours to read.
session.on("Runtime.consoleAPICalled", ({ type, args }) => {
    const first = args?.[0]?.value;
    if (typeof first !== "string" || !first.includes("WhatsForge")) return;
    const text = args
        .slice(1)
        .filter(
            a =>
                !(
                    typeof a.value === "string" &&
                    (a.value.startsWith("background:") || a.value.startsWith("color:"))
                )
        )
        .map(a => a.value ?? a.description ?? a.type)
        .join(" ");
    console.log(`  [page:${type}] ${text}`);
});

const scriptIds = [];

function buildDevPluginScripts() {
    if (!existsSync(pluginsDir)) return [];
    const entries = readdirSync(pluginsDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort();
    const manifest = [];
    const factories = [];
    for (const folder of entries) {
        const entryPath = join(pluginsDir, folder, "index.js");
        if (!existsSync(entryPath)) continue;
        const code = readFileSync(entryPath, "utf8");
        const hash = createHash("sha256").update(code).digest("hex").slice(0, 16);
        manifest.push({ folder, origin: "builtin", hash, entry: "index.js" });
        factories.push(
            `(() => {\nconst factories = globalThis[Symbol.for('whatsforge.disk_plugins_factories')];\nif (!factories) return;\nfactories[${JSON.stringify(folder)}] = function(WhatsForge, definePlugin) {\nreturn function(require, module, exports) {\n"use strict";\n${code}\n};\n};\n})();\n//# sourceURL=whatsforge-plugin/${folder}/index.js`
        );
    }
    if (manifest.length === 0) return [];
    return [
        `(() => { globalThis[Symbol.for('whatsforge.disk_plugins_managed')] = true; globalThis[Symbol.for('whatsforge.disk_plugins_factories')] = Object.create(null); globalThis[Symbol.for('whatsforge.disk_plugins')] = ${JSON.stringify(manifest)}; })()`,
        ...factories,
        "(() => { const payloads = globalThis[Symbol.for('whatsforge.disk_plugins')] || []; const sync = globalThis[Symbol.for('whatsforge.disk_plugins.sync')]; if (typeof sync === 'function') sync(payloads); return payloads.length; })()"
    ];
}

async function clearRegisteredScripts() {
    for (const identifier of scriptIds.splice(0)) {
        await session.send("Page.removeScriptToEvaluateOnNewDocument", { identifier }).catch(() => undefined);
    }
}

async function inject() {
    await clearRegisteredScripts();
    const pluginScripts = buildDevPluginScripts();
    for (const pluginSource of pluginScripts) {
        const { identifier } = await session.send("Page.addScriptToEvaluateOnNewDocument", {
            source: pluginSource
        });
        scriptIds.push(identifier);
    }
    const source = readBundle();
    const id = readFileSync(join(root, "packages/core/dist/build-id.txt"), "utf8").trim();
    const { identifier } = await session.send("Page.addScriptToEvaluateOnNewDocument", { source });
    scriptIds.push(identifier);
    console.log(
        `registered build ${id} (${(source.length / 1024).toFixed(1)}kb, ${Math.max(0, pluginScripts.length - 2)} plugins)`
    );

    // The whole point is running before WhatsApp's bundle, so a reload is not
    // optional — evaluating it now would be too late for __d.
    await session.send("Page.reload");
    console.log("reloading the page…");

    const modules = await waitForQuiet(session);
    const report = await session.evaluate(REPORT);
    if (!report) {
        console.error("core did not install — check the page console for what threw");
        process.exitCode = 1;
        return;
    }

    const failures = Object.entries(report.aliases).filter(([, v]) => v.startsWith("FAILED"));
    console.log(`\n  modules recorded  ${report.modules} (quiet at ${modules}, still grows lazily)`);
    console.log(`  hooks active      ${report.hooks}`);
    console.log(
        `  aliases resolved  ${Object.keys(report.aliases).length - failures.length}/${Object.keys(report.aliases).length}`
    );
    for (const [alias, why] of failures) console.log(`    ${alias}: ${why}`);
    console.log("");
}

await inject();

if (once) {
    await clearRegisteredScripts();
    session.close();
    process.exit();
}

if (watching) {
    let timer;
    watch(bundlePath, () => {
        clearTimeout(timer);
        timer = setTimeout(() => inject().catch(err => console.error(err.message)), 300);
    });
    console.log("watching the bundle — edit, rebuild, and the page reloads itself");
}

console.log("attached. Ctrl-C to detach and remove the injected script.\n");
process.on("SIGINT", async () => {
    try {
        await clearRegisteredScripts();
        console.log("\ndetached — reload WhatsApp once to get a clean page");
    } finally {
        session.close();
        process.exit();
    }
});
