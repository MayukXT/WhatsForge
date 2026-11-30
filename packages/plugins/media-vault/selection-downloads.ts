import type { PluginContext } from "@whatsforge/core";
import { closeDialog, openDialog } from "../shared/dialog";
import { selectedMessagesAt } from "../shared/surfaces";
import {
    type Attachment,
    type DownloadData,
    type DownloadEntry,
    downloadErrorName,
    saveBatch,
    selectedAttachments
} from "./batch";

type PickerWindow = Window & {
    showDirectoryPicker?: (options: {
        mode: "readwrite";
        startIn: "downloads";
    }) => Promise<FileSystemDirectoryHandle>;
};
type Decoration = {
    disabled: boolean;
    ariaDisabled: string | null;
    tabIndex: string | null;
    label: string | null;
    click: EventListener;
};
type DownloadCapability = "ready" | "waiting" | "inactive" | "unsupported";

function downloadButtons(): HTMLButtonElement[] {
    const icons: Element[] = [
        ...document.querySelectorAll(
            "[data-wf-bulk-download], [data-icon*='download'], [data-testid='download']"
        )
    ];
    for (const title of document.getElementsByTagName("title")) {
        if (
            (title.textContent || title.getAttribute("data-wf-icon-title")) === "ic-download" &&
            title.closest("svg")
        ) {
            icons.push(title);
        }
    }
    return [...new Set(icons.map(icon => icon.closest("button")))].filter(
        (button): button is HTMLButtonElement => Boolean(button)
    );
}

function restoreButton(button: HTMLButtonElement, record: Decoration): void {
    button.removeEventListener("click", record.click, true);
    const propKey = Object.getOwnPropertyNames(button).find(key => key.startsWith("__reactProps"));
    const props = propKey ? (button as unknown as Attachment)[propKey] : undefined;
    button.disabled = typeof props?.disabled === "boolean" ? props.disabled : record.disabled;
    if (record.ariaDisabled === null) button.removeAttribute("aria-disabled");
    else button.setAttribute("aria-disabled", record.ariaDisabled);
    if (record.tabIndex === null) button.removeAttribute("tabindex");
    else button.setAttribute("tabindex", record.tabIndex);
    if (button.getAttribute("aria-label") === "Download selected files") {
        if (record.label === null) button.removeAttribute("aria-label");
        else button.setAttribute("aria-label", record.label);
    }
    delete button.dataset.wfBulkDownload;
    button.removeAttribute("aria-busy");
}

function resolveDownloadCapability(
    ctx: PluginContext,
    hasNativeSaver: boolean,
    hasNativeData: boolean
): { state: DownloadCapability; detail: string } {
    if (ctx.settings.bulkDownloads === false) {
        return { state: "inactive", detail: "Selected downloads are turned off." };
    }
    if (hasNativeSaver) {
        return {
            state: "ready",
            detail: "Select attachments, then use the native download button to choose a folder."
        };
    }
    if (typeof (window as PickerWindow).showDirectoryPicker !== "function") {
        return { state: "unsupported", detail: "This WebView does not expose a writable folder picker." };
    }
    if (!hasNativeData) {
        return { state: "waiting", detail: "Waiting for WhatsApp's attachment downloader." };
    }
    return {
        state: "ready",
        detail: "Select attachments, then use the native download button to choose a folder."
    };
}

/**
 * Native SVG icon titles leak names like "ic-download" into browser tooltips.
 * Keep the button's accessible name and the host's WDS tooltip while selected.
 */
function createTooltipCleaner(ctx: PluginContext) {
    const titles = new Map<SVGTitleElement, string>();
    const wrapperTitles = new Map<HTMLElement, string>();

    const clean = (hasActiveSelection: boolean) => {
        if (!hasActiveSelection && titles.size === 0 && wrapperTitles.size === 0) return;

        const svgTitles =
            ctx.settings.bulkDownloads === false || !hasActiveSelection
                ? []
                : document.querySelectorAll<SVGTitleElement>("svg title");
        for (const title of svgTitles) {
            const button = title.closest("button");
            if (!button?.getAttribute("aria-label") || !selectedMessagesAt(button)?.length) continue;
            if (title.textContent) {
                titles.set(title, title.textContent);
                title.setAttribute("data-wf-icon-title", title.textContent);
                title.textContent = "";
            }
            // A disabled WDSMenuBarItem falls back to an HTML title instead of WDSTooltip.
            // That wrapper is stale when we activate only the existing download button.
            if (!button.dataset.wfBulkDownload) continue;
            let parent: HTMLElement | null = button;
            for (let depth = 0; parent && depth < 4; depth++, parent = parent.parentElement) {
                if (parent.title) {
                    wrapperTitles.set(parent, parent.title);
                    parent.removeAttribute("title");
                }
            }
        }

        for (const [title, text] of titles) {
            const button = title.closest("button");
            if (
                ctx.settings.bulkDownloads !== false &&
                button?.isConnected &&
                selectedMessagesAt(button)?.length
            ) {
                continue;
            }
            if (!title.textContent) title.textContent = text;
            title.removeAttribute("data-wf-icon-title");
            titles.delete(title);
        }

        for (const [element, title] of wrapperTitles) {
            if (
                element.isConnected &&
                (element.matches("[data-wf-bulk-download]") ||
                    element.querySelector("[data-wf-bulk-download]"))
            ) {
                continue;
            }
            if (!element.hasAttribute("title")) element.setAttribute("title", title);
            wrapperTitles.delete(element);
        }
    };

    const restoreAll = () => {
        for (const [title, text] of titles) {
            if (!title.textContent) title.textContent = text;
            title.removeAttribute("data-wf-icon-title");
        }
        for (const [element, title] of wrapperTitles) {
            if (!element.hasAttribute("title")) element.setAttribute("title", title);
        }
        titles.clear();
        wrapperTitles.clear();
    };

    return { clean, restoreAll };
}

export function hookSelectionDownloads(ctx: PluginContext): void {
    const buttons = new Map<HTMLButtonElement, Decoration>();
    const tooltips = createTooltipCleaner(ctx);
    let stopped = false;
    let busy = false;
    let active: AbortController | undefined;
    let dialog: HTMLElement | undefined;
    let capability = "";

    const nativeData = () => ctx.alias("downloadData") as Attachment | undefined;
    const nativeSaver = () => {
        const helper = ctx.alias("windowsMediaFiles") as Attachment | undefined;
        try {
            return typeof helper?.selectFolderAndSaveFiles === "function" &&
                helper.supportsBulkMediaSaving?.() === true
                ? helper
                : undefined;
        } catch {
            return undefined;
        }
    };

    const showError = (message: string) => {
        closeDialog(dialog);
        const backdrop = document.createElement("div");
        backdrop.innerHTML = `
            <div class="wf-bulk-dialog">
                <h3>Files could not be saved</h3>
                <p role="alert"></p>
                <div class="wf-bulk-actions">
                    <button type="button">Close</button>
                </div>
            </div>
        `;
        backdrop.querySelector("p")!.textContent = message;
        backdrop.querySelector("button")!.addEventListener("click", () => closeDialog(backdrop));
        openDialog(backdrop, "Files could not be saved", () => {
            if (dialog === backdrop) dialog = undefined;
        });
        dialog = backdrop;
    };

    const showProgress = (directory: FileSystemDirectoryHandle, messages: Attachment[]) => {
        closeDialog(dialog);
        const controller = new AbortController();
        active = controller;
        const backdrop = document.createElement("div");
        backdrop.className = "wf-bulk-backdrop";
        backdrop.innerHTML = `
            <div class="wf-bulk-dialog">
                <h3>Download selected files</h3>
                <p class="wf-bulk-summary" role="status" aria-live="polite"></p>
                <progress aria-label="Files saved" value="0" max="1"></progress>
                <ul class="wf-bulk-results"></ul>
                <div class="wf-bulk-actions">
                    <button type="button" class="wf-bulk-retry" hidden>Retry unsuccessful files</button>
                    <button type="button" class="wf-bulk-cancel">Cancel</button>
                </div>
            </div>
        `;
        const summary = backdrop.querySelector<HTMLElement>(".wf-bulk-summary")!;
        const progress = backdrop.querySelector<HTMLProgressElement>("progress")!;
        const list = backdrop.querySelector<HTMLUListElement>("ul")!;
        const cancel = backdrop.querySelector<HTMLButtonElement>(".wf-bulk-cancel")!;
        const retry = backdrop.querySelector<HTMLButtonElement>(".wf-bulk-retry")!;
        let finished = false;
        const rows: HTMLLIElement[] = [];

        const update = (entries: DownloadEntry[]) => {
            if (stopped || !backdrop.isConnected) return;
            const saved = entries.filter(entry => entry.state === "saved").length;
            const failed = entries.filter(entry => entry.state === "failed").length;
            const pending = entries.some(entry => entry.state === "waiting" || entry.state === "saving");
            progress.max = Math.max(1, entries.length);
            progress.value = saved;
            const suffix = controller.signal.aborted ? " Saving canceled." : pending ? " Saving…" : "";
            summary.textContent = `${saved} of ${entries.length} saved to ${directory.name}.${failed ? ` ${failed} failed.` : ""}${suffix}`;

            entries.forEach((entry, index) => {
                let row = rows[index];
                if (!row) {
                    row = document.createElement("li");
                    rows[index] = row;
                    list.append(row);
                }
                row.dataset.state = entry.state;
                row.textContent = `${entry.name} — ${entry.state}${entry.detail ? `: ${entry.detail}` : ""}`;
            });
        };

        cancel.addEventListener("click", () => {
            if (finished) {
                closeDialog(backdrop);
                return;
            }
            controller.abort();
            cancel.disabled = true;
            cancel.textContent = "Canceling…";
        });

        openDialog(backdrop, "Download selected files", () => {
            controller.abort();
            if (dialog === backdrop) dialog = undefined;
        });
        dialog = backdrop;

        const data = nativeData();
        return saveBatch(
            messages,
            directory,
            message => {
                if (typeof data?.getMsgDownloadData !== "function") {
                    return Promise.reject(new Error("Native download data is unavailable"));
                }
                return data.getMsgDownloadData(message, true) as Promise<DownloadData>;
            },
            controller.signal,
            update
        ).then(entries => {
            finished = true;
            if (stopped || !backdrop.isConnected) return;
            cancel.disabled = false;
            cancel.textContent = "Close";
            const unsuccessful = entries.filter(entry => entry.state !== "saved").map(entry => entry.message);
            retry.hidden = !unsuccessful.length;
            retry.addEventListener(
                "click",
                () => {
                    if (busy || stopped) return;
                    busy = true;
                    void showProgress(directory, unsuccessful).finally(() => {
                        busy = false;
                    });
                },
                { once: true }
            );
            ctx.reportFeature(
                "Selected downloads",
                unsuccessful.length ? "degraded" : "ready",
                `${entries.length - unsuccessful.length} of ${entries.length} files saved. No file contents are kept by the plugin.`
            );
        });
    };

    const start = async (button: HTMLButtonElement) => {
        if (busy || stopped || ctx.settings.bulkDownloads === false) return;
        busy = true;
        button.setAttribute("aria-busy", "true");
        let usingNative = false;
        try {
            const selected = selectedMessagesAt(button);
            if (!selected?.length) return;
            const messages = selectedAttachments(ctx, selected);
            if (!messages.length) return;
            const saver = nativeSaver();
            if (saver) {
                usingNative = true;
                // The Windows bridge owns the chooser, decryption, download and extraction.
                // Its promise does not certify disk completion (or distinguish cancellation).
                await saver.selectFolderAndSaveFiles(messages);
                if (!stopped) {
                    ctx.reportFeature(
                        "Selected downloads",
                        "ready",
                        "Saving is handled by WhatsApp's Windows folder chooser. Canceled choices do not download files."
                    );
                }
                return;
            }
            const picker = (window as PickerWindow).showDirectoryPicker;
            if (!picker || typeof nativeData()?.getMsgDownloadData !== "function") return;
            // Keep this before the first await: the chooser needs the real click's activation.
            const directory = await picker.call(window, { mode: "readwrite", startIn: "downloads" });
            if (!stopped && ctx.settings.bulkDownloads !== false) await showProgress(directory, messages);
        } catch (error) {
            if (!stopped && downloadErrorName(error) !== "AbortError") {
                const message = usingNative
                    ? "WhatsApp could not start saving these attachments. Check that they can be opened in the chat, then try again."
                    : "The folder picker could not open. Choose an accessible folder and allow file access, then try again.";
                ctx.reportFeature("Selected downloads", "degraded", message);
                ctx.log.warn(
                    `Selected downloads: ${usingNative ? "Windows save" : "folder picker"} failed (${downloadErrorName(error) || "unknown error"}).`
                );
                showError(message);
            }
        } finally {
            busy = false;
            button.removeAttribute("aria-busy");
        }
    };

    const scan = () => {
        const nextCapability = resolveDownloadCapability(
            ctx,
            Boolean(nativeSaver()),
            typeof nativeData()?.getMsgDownloadData === "function"
        );
        if (capability !== nextCapability.state) {
            capability = nextCapability.state;
            ctx.reportFeature("Selected downloads", nextCapability.state, nextCapability.detail);
        }

        const enabled = nextCapability.state === "ready";
        if (!enabled) active?.abort();

        const selectedByButton = new Map<HTMLButtonElement, Attachment[]>();
        if (enabled) {
            for (const button of downloadButtons()) {
                const selected = selectedMessagesAt(button);
                if (selected?.length) selectedByButton.set(button, selected);
            }
        }

        for (const [button, record] of buttons) {
            if (!button.isConnected || !selectedByButton.has(button)) {
                restoreButton(button, record);
                buttons.delete(button);
            }
        }

        for (const [button, selected] of selectedByButton) {
            if (!selectedAttachments(ctx, selected).length) {
                const record = buttons.get(button);
                if (record) {
                    restoreButton(button, record);
                    buttons.delete(button);
                }
                continue;
            }
            if (!buttons.has(button)) {
                const click: EventListener = event => {
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    void start(button);
                };
                buttons.set(button, {
                    disabled: button.disabled,
                    ariaDisabled: button.getAttribute("aria-disabled"),
                    tabIndex: button.getAttribute("tabindex"),
                    label: button.getAttribute("aria-label"),
                    click
                });
                button.addEventListener("click", click, true);
            }
            button.disabled = false;
            button.setAttribute("aria-disabled", "false");
            button.tabIndex = 0;
            button.setAttribute("aria-label", "Download selected files");
            button.dataset.wfBulkDownload = "ready";
        }
        tooltips.clean(selectedByButton.size > 0);
    };

    ctx.style(`
button[data-wf-bulk-download="ready"] {
    color: var(--text-primary, #e9edef) !important;
    opacity: 1 !important;
    pointer-events: auto;
    cursor: pointer;
}
button[data-wf-bulk-download="ready"] * {
    color: inherit !important;
    opacity: 1 !important;
}
button[data-wf-bulk-download="ready"]:focus-visible {
    outline: 2px solid var(--wf-green, var(--WDS-accent, #25d366));
    outline-offset: 3px;
}
button[data-wf-bulk-download="ready"][aria-busy="true"] {
    cursor: progress;
}
.wf-bulk-dialog {
    padding: 24px;
}
.wf-bulk-dialog h3 {
    margin: 0 0 12px;
    font-size: 18px;
}
.wf-bulk-dialog p {
    line-height: 1.5;
}
.wf-bulk-dialog progress {
    width: 100%;
    accent-color: var(--wf-green, var(--WDS-accent, #25d366));
}
.wf-bulk-results {
    list-style: none;
    padding: 0;
    max-height: 40vh;
    overflow: auto;
}
.wf-bulk-results li {
    padding: 10px 0;
    overflow-wrap: anywhere;
    border-bottom: 1px solid var(--border-default, #3b4145);
    font-size: 13px;
}
.wf-bulk-results [data-state="failed"] {
    border-inline-start: 2px solid var(--wds-cool-gray-negative, #e85a4f);
    padding-inline-start: 10px;
    font-weight: 600;
}
.wf-bulk-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 12px;
    margin-top: 20px;
}
.wf-bulk-actions button {
    border: 1px solid var(--border-default, #3b4145);
    background: transparent;
    color: inherit;
    padding: 8px 16px;
}
`);

    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    ctx.listen(
        document,
        "click",
        () => {
            if (clickTimer !== undefined) clearTimeout(clickTimer);
            clickTimer = setTimeout(() => {
                clickTimer = undefined;
                scan();
            }, 120);
        },
        { capture: true }
    );
    ctx.dispose(() => {
        if (clickTimer !== undefined) {
            clearTimeout(clickTimer);
            clickTimer = undefined;
        }
    });
    ctx.interval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        scan();
    }, 1500);
    scan();

    ctx.dispose(() => {
        stopped = true;
        active?.abort();
        closeDialog(dialog);
        for (const [button, record] of buttons) restoreButton(button, record);
        buttons.clear();
        tooltips.restoreAll();
    });
}
