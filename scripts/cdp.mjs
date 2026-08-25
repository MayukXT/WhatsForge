// Minimal CDP client for the WebView2 instance inside WhatsApp Desktop.
//
// No dependencies on purpose: Node has a global WebSocket and fetch, and the dev
// tooling should not need a package tree of its own to talk to a local port.
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The MSIX package family name. Stable across WhatsApp updates.
const PACKAGE = "5319275A.WhatsAppDesktop_cv1g1gvanyjgm";

export function profileDir() {
    const local = process.env.LOCALAPPDATA;
    if (!local) throw new Error("LOCALAPPDATA is not set — the dev tools only run on Windows");
    return join(local, "Packages", PACKAGE, "LocalCache", "EBWebView");
}

/**
 * WebView2 is launched with --remote-debugging-port=0, so the port is whatever
 * the OS handed out and it changes on every start. Never assume 9222: Windows
 * Widgets listens there, and you will happily attach to the wrong browser and
 * spend an hour wondering why the page has no WhatsApp in it.
 */
export function debugPort() {
    const file = join(profileDir(), "DevToolsActivePort");
    let raw;
    try {
        raw = readFileSync(file, "utf8");
    } catch {
        throw new Error(
            `no DevToolsActivePort at ${file} — WhatsApp is not running, or the loader is not installed`
        );
    }
    const port = Number(raw.split("\n")[0]?.trim());
    if (!Number.isInteger(port) || port <= 0)
        throw new Error(`unreadable DevToolsActivePort: ${JSON.stringify(raw)}`);
    return port;
}

export async function findPage(match = "web.whatsapp.com") {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort()}/json/list`)).json();
    const page = targets.find(t => t.type === "page" && String(t.url).includes(match));
    if (!page) {
        const seen = targets.map(t => `${t.type} ${t.url}`).join("\n  ");
        throw new Error(`no page target matching "${match}". Targets:\n  ${seen}`);
    }
    return page;
}

export class Session {
    #ws;
    #id = 0;
    #pending = new Map();
    #listeners = new Map();

    constructor(ws) {
        this.#ws = ws;
        ws.addEventListener("message", ev => this.#dispatch(JSON.parse(ev.data)));
    }

    static async open(page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((ok, bad) => {
            ws.addEventListener("open", ok, { once: true });
            ws.addEventListener("error", () => bad(new Error("could not open the debugger socket")), {
                once: true
            });
        });
        return new Session(ws);
    }

    #dispatch(msg) {
        if (msg.id !== undefined) {
            const settle = this.#pending.get(msg.id);
            if (!settle) return;
            this.#pending.delete(msg.id);
            if (msg.error) settle.bad(new Error(`${msg.error.message} (${msg.error.code})`));
            else settle.ok(msg.result);
            return;
        }
        for (const handler of this.#listeners.get(msg.method) ?? []) handler(msg.params);
    }

    send(method, params) {
        const id = ++this.#id;
        return new Promise((ok, bad) => {
            this.#pending.set(id, { ok, bad });
            this.#ws.send(JSON.stringify({ id, method, params }));
        });
    }

    on(event, handler) {
        const list = this.#listeners.get(event) ?? [];
        list.push(handler);
        this.#listeners.set(event, list);
    }

    /** Evaluates in the page and returns the value, throwing what the page threw. */
    async evaluate(expression) {
        const res = await this.send("Runtime.evaluate", {
            expression,
            returnByValue: true,
            awaitPromise: true,
            // WhatsApp's CSP has no unsafe-eval. The debugger can opt out of it;
            // page script cannot, which is why core never builds code from text.
            allowUnsafeEvalBlockedByCSP: true
        });
        if (res.exceptionDetails) {
            const d = res.exceptionDetails;
            throw new Error(d.exception?.description ?? d.text ?? "evaluation failed");
        }
        return res.result?.value;
    }

    close() {
        this.#ws.close();
    }
}
