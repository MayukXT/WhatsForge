// Screenshots the installer window through its own debug port, for eyeballing
// the layout without a human at the machine. Dev-only; never shipped.
//
//   node scripts/shot-installer.mjs <port> <out.png> [action]
//
// `action` is an optional IPC action name to send first (e.g. `install`), so a
// later page can be captured without clicking anything.
import { writeFileSync } from "node:fs";
import { Session } from "./cdp.mjs";

const port = Number(process.argv[2] ?? 9333);
const out = process.argv[3] ?? "out.png";
const script = process.argv[4];

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find(t => t.type === "page" && t.title === "WhatsForge Setup");
if (!page) throw new Error("no installer window on that port");

const session = await Session.open(page);
try {
    if (script) {
        await session.evaluate(script);
        await new Promise(r => setTimeout(r, 400));
    }
    const shot = await session.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(out, Buffer.from(shot.data, "base64"));
    console.log(out);
} finally {
    session.close();
}
