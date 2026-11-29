import type { PluginContext } from "@whatsforge/core";
import { cleanAll, cleanOne } from "./clean";

export function cleanLinkPresentation(ctx: PluginContext): void {
    const texts = new Map<Text, { raw: string; clean: string }>();
    const links = new Map<HTMLAnchorElement, { raw: string; clean: string }>();
    let checkedText = new WeakMap<Text, string>();
    let checkedHref = new WeakMap<HTMLAnchorElement, string>();
    let lastRules: string | undefined;
    let lastStripMdxt: boolean | undefined;
    let applying = false;
    let stopped = false;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    const restore = () => {
        applying = true;
        try {
            for (const [node, value] of texts) {
                if (node.data === value.clean) node.data = value.raw;
            }
            for (const [node, value] of links) {
                if (node.getAttribute("href") === value.clean) node.setAttribute("href", value.raw);
            }
            texts.clear();
            links.clear();
            checkedText = new WeakMap();
            checkedHref = new WeakMap();
        } finally {
            applying = false;
        }
    };

    const scan = () => {
        if (stopped || applying || typeof document.querySelectorAll !== "function") return;
        if (ctx.settings.onDisplay === false) return restore();

        const rules = String(ctx.settings.params ?? "");
        const stripMdxt = ctx.settings.stripInstagramMdxt !== false;
        if (rules !== lastRules || stripMdxt !== lastStripMdxt) {
            lastRules = rules;
            lastStripMdxt = stripMdxt;
            checkedText = new WeakMap();
            checkedHref = new WeakMap();
        }

        applying = true;
        try {
            for (const node of texts.keys()) {
                if (!node.isConnected) texts.delete(node);
            }
            for (const node of links.keys()) {
                if (!node.isConnected) links.delete(node);
            }

            const main = document.querySelector("#main");
            if (!main) return;

            for (const bubble of main.querySelectorAll("div[data-id]")) {
                const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                    const node = walker.currentNode as Text;
                    const data = node.data;
                    if (checkedText.get(node) === data) continue;
                    if (node.parentElement?.closest("button, svg, [contenteditable]")) continue;

                    const previous = texts.get(node);
                    const raw = previous && data === previous.clean ? previous.raw : data;
                    const clean = cleanAll(raw, rules, stripMdxt);
                    if (raw !== clean) {
                        texts.set(node, { raw, clean });
                        if (data !== clean) node.data = clean;
                        checkedText.set(node, clean);
                    } else {
                        if (previous) {
                            if (data === previous.clean) node.data = raw;
                            texts.delete(node);
                        }
                        checkedText.set(node, node.data);
                    }
                }

                for (const link of bubble.querySelectorAll<HTMLAnchorElement>("a[href]")) {
                    const href = link.getAttribute("href") || "";
                    if (checkedHref.get(link) === href) continue;

                    const previous = links.get(link);
                    const raw = previous && href === previous.clean ? previous.raw : href;
                    const clean = cleanOne(raw, rules, stripMdxt);
                    if (raw !== clean) {
                        links.set(link, { raw, clean });
                        if (href !== clean) link.setAttribute("href", clean);
                        checkedHref.set(link, clean);
                    } else {
                        if (previous) {
                            if (href === previous.clean) link.setAttribute("href", raw);
                            links.delete(link);
                        }
                        checkedHref.set(link, link.getAttribute("href") || "");
                    }
                }
            }
        } finally {
            applying = false;
        }
    };

    ctx.listen(
        document,
        "copy",
        event => {
            if (ctx.settings.onCopy === false) return;
            const selection = window.getSelection();
            const node = selection?.anchorNode;
            const element = node instanceof Element ? node : node?.parentElement;
            if (!element?.closest("#main div[data-id]")) return;
            const raw = selection?.toString() || "";
            const clean = cleanAll(
                raw,
                String(ctx.settings.params ?? ""),
                ctx.settings.stripInstagramMdxt !== false
            );
            const clipboard = (event as ClipboardEvent).clipboardData;
            if (clipboard && raw !== clean) {
                clipboard.setData("text/plain", clean);
                event.preventDefault();
            }
        },
        { capture: true }
    );

    ctx.listen(
        document,
        "click",
        event => {
            if (ctx.settings.onDisplay === false && ctx.settings.onOpen === false) return;
            if (!(event.target instanceof Element)) return;
            const link = event.target.closest<HTMLAnchorElement>("#main div[data-id] a[href]");
            if (!link) return;
            const raw = links.get(link)?.raw || link.href;
            const clean = cleanOne(
                raw,
                String(ctx.settings.params ?? ""),
                ctx.settings.stripInstagramMdxt !== false
            );
            if (raw === clean) return;
            // React can capture the old URL. Let the corrected anchor navigate normally.
            const destination = ctx.settings.onOpen === false ? raw : clean;
            links.set(link, { raw, clean: destination });
            link.setAttribute("href", destination);
            event.stopImmediatePropagation();
        },
        { capture: true }
    );

    const bound = new WeakSet<object>();
    const bindCopy = (mod = ctx.module?.("WAWebCopyToClipboard") as Record<string, unknown> | undefined) => {
        if (!mod || bound.has(mod) || typeof mod.copyTextToClipboard !== "function") return;
        ctx.wrap(
            mod,
            "copyTextToClipboard",
            (original, ...args) => {
                if (ctx.settings.onCopy !== false && typeof args[0] === "string") {
                    args[0] = cleanAll(
                        args[0],
                        String(ctx.settings.params ?? ""),
                        ctx.settings.stripInstagramMdxt !== false
                    );
                }
                return original(...args);
            },
            "Clean native copied URLs"
        );
        bound.add(mod);
    };
    ctx.onModule?.("WAWebCopyToClipboard", exports => bindCopy(exports));

    const scheduleScan = () => {
        if (stopped || applying || debounceTimer !== undefined) return;
        debounceTimer = setTimeout(() => {
            debounceTimer = undefined;
            if (!stopped) scan();
        }, 100);
    };

    ctx.observe?.(document.body, { subtree: true, childList: true, characterData: true }, records => {
        if (stopped || applying) return;
        for (const rec of records) {
            const el = rec.target instanceof Element ? rec.target : rec.target.parentElement;
            if (!el) continue;
            if (el.closest("#main footer, #whatsforge-panel-mount")) continue;
            if (el.closest("#main") || document.querySelector("#main")) {
                scheduleScan();
                return;
            }
        }
    });

    ctx.interval(() => {
        bindCopy();
        scan();
    }, 2000);

    ctx.dispose(() => {
        stopped = true;
        if (debounceTimer !== undefined) clearTimeout(debounceTimer);
        debounceTimer = undefined;
        restore();
    });

    bindCopy();
    scan();
}
