// Runs one expression against the live WhatsApp page and prints the result.
//
//   pnpm inspect "location.href"
//   pnpm inspect < some-snippet.js
//
// This points at a real, logged-in account. Keep what you send read-only unless
// you have decided otherwise on purpose.
import { existsSync, readFileSync } from "node:fs";
import { findPage, Session } from "./cdp.mjs";

let expression = process.argv[2];
if (expression && existsSync(expression)) {
    expression = readFileSync(expression, "utf8");
} else if (!expression) {
    try {
        expression = readFileSync(0, "utf8");
    } catch {
        expression = "";
    }
}
if (!expression?.trim()) {
    console.error("nothing to evaluate — pass an expression or file path");
    process.exit(2);
}

const session = await Session.open(await findPage());
try {
    const value = await session.evaluate(expression);
    console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
} catch (err) {
    console.error(`page threw: ${err.message}`);
    process.exitCode = 1;
} finally {
    session.close();
}
