// Copies the rail mark from core into the installer's "look for this icon" mock.
//
//   node scripts/sync-rail-mark.mjs           write the mock
//   node scripts/sync-rail-mark.mjs --check   fail if it is out of date
//
// The mock existed as hand-maintained path data in index.html, and it drifted into
// a 15,000-character soup of repeated arc segments that rendered as a green blob —
// which is what shipped. There is no way to keep two copies of a 4KB path in step
// by hand, so one of them is generated and the test asserts it.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const iconsFile = resolve(root, "packages/core/src/ui/icons.ts");
const htmlFile = resolve(root, "packages/loader/src/ui/index.html");

/** Matches the mock's <svg>…</svg>, which carries no class of its own. */
const MOCK = /<svg viewBox="[^"]*" fill="currentColor" aria-hidden="true">[\s\S]*?<\/svg>/;

const collapse = value => value.replace(/\s+/g, " ").trim();

/** Pulls one path out of an exported `const NAME = { key: `…` }` object. */
function pathFrom(source, objectName, key) {
    const object = source.match(new RegExp(`export const ${objectName}[\\s\\S]*?\\n\\};`));
    if (!object) throw new Error(`${objectName} not found in icons.ts`);
    const path = object[0].match(new RegExp(`${key}: \`([^\`]+)\``));
    if (!path) throw new Error(`${objectName}.${key} not found in icons.ts`);
    return collapse(path[1]);
}

export function railMark() {
    const source = readFileSync(iconsFile, "utf8");

    const viewBox = source.match(/RAIL_VIEWBOX = "([^"]+)"/)?.[1];
    if (!viewBox) throw new Error("RAIL_VIEWBOX not found in icons.ts");

    const gear = pathFrom(source, "INACTIVE_PATHS", "gear");
    const flame = pathFrom(source, "INACTIVE_PATHS", "flame");
    const phone = pathFrom(source, "INACTIVE_PATHS", "phone");

    // Same slice ForgeMark makes: the handset alone, filled, so it survives at 26px.
    const at = phone.indexOf("M 290.97");
    const handset = at < 0 ? phone : phone.slice(at);

    return { viewBox, gear, flame, handset };
}

/** The exact markup the installer should contain. */
export function mockSvg() {
    const { viewBox, gear, flame, handset } = railMark();
    const pad = " ".repeat(24);
    return [
        `<svg viewBox="${viewBox}" fill="currentColor" aria-hidden="true">`,
        `${pad}<path d="${gear}"/>`,
        `${pad}<path fill-rule="evenodd" d="${flame}"/>`,
        `${pad}<path d="${handset}"/>`,
        `${" ".repeat(20)}</svg>`
    ].join("\n");
}

const html = readFileSync(htmlFile, "utf8");
const current = html.match(MOCK);
if (!current) {
    console.error(`could not find the rail mock in ${htmlFile}`);
    process.exit(1);
}

const wanted = mockSvg();

if (process.argv.includes("--check")) {
    if (current[0] === wanted) {
        console.log("installer rail mock is up to date");
    } else {
        console.error("installer rail mock is out of date — run: node scripts/sync-rail-mark.mjs");
        process.exit(1);
    }
} else if (current[0] === wanted) {
    console.log("installer rail mock already up to date");
} else {
    writeFileSync(htmlFile, html.replace(MOCK, wanted));
    console.log(`installer rail mock synced (${wanted.length} chars, viewBox ${railMark().viewBox})`);
}
