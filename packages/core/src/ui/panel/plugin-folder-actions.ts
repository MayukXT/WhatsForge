import { getDiskPluginErrors, getOpenPluginsBridge, getRefreshPluginsBridge } from "../../plugins/disk";
import { requestHost } from "../../state/host-rpc";

type Action = "open" | "scan";
interface Feedback {
    action?: Action;
    phase: "idle" | "pending" | "success" | "error";
    message: string;
}

let feedback: Feedback = { phase: "idle", message: "" };
let clearResult: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

export const getFolderFeedback = () => feedback;

export function subscribeFolderFeedback(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function setFeedback(next: Feedback) {
    feedback = next;
    for (const listener of listeners) listener();
}

export async function runFolderAction(action: Action): Promise<void> {
    const open = action === "open";
    const send = open ? getOpenPluginsBridge() : getRefreshPluginsBridge();
    if (!send || feedback.phase === "pending") return;
    clearTimeout(clearResult);
    setFeedback({
        action,
        phase: "pending",
        message: open ? "Opening plugins folder…" : "Scanning plugins…"
    });
    const reply = await requestHost(send, {}, 30_000, "The loader didn’t respond. Try again.");
    const errors = open ? 0 : getDiskPluginErrors().length;
    if (reply.ok !== true || errors) {
        const message =
            reply.ok !== true
                ? String(
                      reply.error ||
                          (open
                              ? "Couldn’t open the plugins folder. Try again."
                              : "Couldn’t finish scanning plugins. Try again.")
                  )
                : `Scan finished. ${errors} plugin folder${errors === 1 ? "" : "s"} failed to load.`;
        setFeedback({ action, phase: "error", message });
        return;
    }
    setFeedback({
        action,
        phase: "success",
        message: open ? "Plugins folder opened." : "Plugins folder scanned."
    });
    clearResult = setTimeout(() => setFeedback({ phase: "idle", message: "" }), 1800);
}
