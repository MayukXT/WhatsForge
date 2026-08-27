// Finds the plugin folders and writes the one module that imports them all.
//
// ADR 0003: plugins are compiled in, and adding a folder is enough — so nothing
// hand-maintains a list. The same source has to be available to esbuild (the
// shipped bundle) and to vitest (the test run), which is why the discovery lives
// here rather than inside either config.
import { existsSync, readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The specifier core imports. Not a real file on disk. */
export const VIRTUAL_ID = "virtual:whatsforge-plugins";

const SOURCES = [
    ["packages/plugins", "first-party"],
    // Gitignored. Somebody forking to add their own plugin drops it here and
    // rebuilds; nothing else in the tree needs to know.
    ["packages/userplugins", "user"]
];

function foldersIn(dir) {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
        .map(entry => resolve(dir, entry.name, "index.ts"))
        .filter(existsSync)
        .sort();
}

export function discover() {
    const found = [];
    for (const [relative, origin] of SOURCES) {
        for (const file of foldersIn(resolve(root, relative))) found.push({ file, origin });
    }
    return found;
}

export function moduleSource() {
    const found = discover();
    const imports = found
        // Forward slashes: esbuild and vite both take an absolute path, but a
        // Windows backslash inside a string literal is an escape.
        .map((entry, i) => `import p${i} from ${JSON.stringify(entry.file.replaceAll("\\", "/"))};`)
        .join("\n");
    const list = found.map((_, i) => `p${i}`).join(", ");
    return `${imports}\nexport default [${list}];\n`;
}
