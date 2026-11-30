import { definePlugin } from "@whatsforge/core";
import { isMessageBubble } from "../shared/safety";
import { messageScroller, rectInHost } from "../shared/surfaces";

/**
 * Stops the message list moving under you while you are reading older messages.
 *
 * The trick is what you anchor to. Anchoring to the distance from the bottom is
 * right when older messages load in above, and wrong when a new one arrives below —
 * it would drag you down to keep that distance. So this remembers an actual message
 * row and how far down the viewport it sat, and puts it back there afterwards. Both
 * cases then behave the same, because the thing being held still is the thing you
 * were looking at.
 *
 * Nothing is frozen while you are at the bottom of the conversation, so WhatsApp's
 * normal follow-the-latest-message behaviour is untouched.
 */
export default definePlugin({
    id: "scroll-lock",
    name: "Hold my place",
    description: "Stop the conversation jumping when new or older messages load in.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "productivity",
    tags: ["scrolling", "reading"],
    searchTerms: ["scroll", "jump", "freeze", "backscroll", "history", "anchor"],
    permissions: ["ui"],

    settings: {
        threshold: {
            type: "slider",
            label: "Counts as reading when I am this far up",
            hint: "Below this, you are treated as being at the bottom and nothing is held.",
            default: 80,
            min: 20,
            max: 400,
            step: 20,
            unit: "px"
        }
    },

    start(ctx) {
        let scroller: HTMLElement | undefined;
        let anchor: { row: HTMLElement; id: string; offset: number } | undefined;

        /**
         * WhatsApp's class names are hashed per build, so the scroller is found by
         * what it does rather than what it is called: inside `#main`, the one element
         * that both overflows and is allowed to scroll.
         */
        const findScroller = (): HTMLElement | undefined => {
            const main = document.querySelector("#main");
            if (!main) return undefined;
            if (scroller?.isConnected && main.contains(scroller)) return scroller;
            anchor = undefined;
            scroller = messageScroller(main);
            return scroller;
        };

        const remember = () => {
            const sc = findScroller();
            if (!sc) return;

            const fromBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight;
            if (fromBottom <= Number(ctx.settings.threshold)) {
                anchor = undefined;
                return;
            }

            // The first row whose bottom edge is still on screen — that is the one
            // the eye is on, and the one worth keeping still.
            const scTop = sc.getBoundingClientRect().top;
            for (const row of sc.querySelectorAll<HTMLElement>("div[data-id]")) {
                if (!isMessageBubble(row)) continue;
                const rect = row.getBoundingClientRect();
                if (rect.bottom > scTop) {
                    anchor = { row, id: row.dataset.id!, offset: rectInHost(rect, sc).top - sc.scrollTop };
                    return;
                }
            }
            anchor = undefined;
        };

        const restore = () => {
            const sc = findScroller();
            if (!sc || !anchor) return;
            if (!anchor.row.isConnected || !sc.contains(anchor.row) || anchor.row.dataset.id !== anchor.id) {
                anchor = undefined;
                return;
            }
            const want = rectInHost(anchor.row.getBoundingClientRect(), sc).top - anchor.offset;
            // The 1px slack keeps this from fighting sub-pixel layout and from
            // re-entering through the scroll event our own write produces.
            if (Math.abs(sc.scrollTop - want) > 1) sc.scrollTop = want;
        };

        // Scroll events do not bubble, so the only way to hear about the message
        // list's is to listen in the capture phase from the top.
        ctx.listen(
            document,
            "scroll",
            event => {
                const sc = findScroller();
                if (!sc || (event.target !== sc && event.target !== document)) return;
                remember();
            },
            { capture: true, passive: true }
        );
        ctx.listen(document, "load", restore, { capture: true });
        ctx.listen(window, "resize", restore);

        // Observed from the body rather than the scroller: switching chat replaces
        // the whole pane, and an observer bound to the old one would go quiet.
        let frame = 0;
        ctx.observe(document.body, { childList: true, subtree: true }, () => {
            if (!anchor || frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                restore();
            });
        });
        ctx.dispose(() => {
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
        });
    }
});
