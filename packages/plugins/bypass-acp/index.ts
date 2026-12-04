import { definePlugin } from "@whatsforge/core";
import { watchModules } from "../shared/modules";

type HookWrapper = (original: (...args: unknown[]) => unknown, ...args: unknown[]) => unknown;
type HookSpec = readonly [key: string, wrapper: HookWrapper];

const returnFalse: HookWrapper = () => false;
const returnPromiseFalse: HookWrapper = () => Promise.resolve(false);
const noop: HookWrapper = () => undefined;
const keepReceivedMsgs: HookWrapper = (original, ...args) => {
    const first = args[0];
    if (Array.isArray(first)) return Promise.resolve(first);
    if (first !== null && typeof first === "object" && Array.isArray((first as { msgs?: unknown }).msgs)) {
        return Promise.resolve((first as { msgs: unknown[] }).msgs);
    }
    return original(...args);
};

const stripExportAcpFields: HookWrapper = (original, ...args) => {
    const [arg, ...rest] = args;
    if (arg !== null && typeof arg === "object" && !Array.isArray(arg)) {
        const proto = Object.getPrototypeOf(arg) as object | null;
        const clone = Object.create(proto) as Record<string, unknown>;
        Object.assign(clone, arg, { acp2Setting: undefined, limitSharing: undefined });
        return original(clone, ...rest);
    }
    return original(...args);
};

// Keep Chat Info status rows and drawers intact (getAcpSettingRow*, show*Drawer,
// get*MessageNotification) so the UI honestly reflects the chat's privacy state.
const MODULE_HOOKS = {
    WAWebLimitSharingUIUtils: [
        ["isLimitSharingReceiverEnabled", returnFalse],
        ["isLimitSharingReceiverEnabledFor", returnFalse],
        ["isLimitSharingReceiverEnabledForValue", returnFalse],
        ["isLimitSharingReceiverEnabledForUsers", returnFalse],
        ["isLimitSharingReceiverEnabledForUsersFor", returnFalse],
        ["isAcp2ReceiverEnabled", returnFalse],
        ["isAcp2ReceiverEnabledFor", returnFalse],
        ["isAcp2ReceiverEnabledForValue", returnFalse],
        ["showLimitSharingInvokeBlockedPopup", noop],
        ["maybeOpusProcessChatOnOpen", noop]
    ],
    WAWebLimitSharingGatingUtils: [
        ["isChatAcp2Restricted", returnFalse],
        ["isAcp2RestrictedSetting", returnFalse]
    ],
    WAWebLimitSharingAcp2HideReceivedMsgs: [
        ["hideMsgsReceivedInAcp2RestrictedChat", keepReceivedMsgs],
        ["hideScheduledMsgInAcp2RestrictedChat", returnPromiseFalse],
        ["wouldHideMsgInAcp2RestrictedChat", returnPromiseFalse]
    ],
    WAWebExportChatGatingUtils: [
        ["canExportChatFor", stripExportAcpFields],
        ["canExportChat", stripExportAcpFields]
    ]
} as const satisfies Record<string, readonly HookSpec[]>;

type WatchedModuleName = keyof typeof MODULE_HOOKS;
const WATCHED_MODULES = Object.keys(MODULE_HOOKS) as WatchedModuleName[];

function hasAny(
    installed: ReadonlySet<string>,
    moduleName: WatchedModuleName,
    keys?: readonly string[]
): boolean {
    const targetKeys = keys ?? MODULE_HOOKS[moduleName].map(([key]) => key);
    return targetKeys.some(key => installed.has(`${moduleName}.${key}`));
}

/**
 * Bypass Advanced Chat Privacy (ACP / ACP2) & Export Chat restrictions locally.
 * Chat Info privacy status indicators and shared chat settings remain unaltered.
 */
export default definePlugin({
    id: "bypass-acp",
    name: "Bypass ACP",
    description:
        "Allow native copy, download, forwarding, chat export and received-message visibility in Advanced Chat Privacy (ACP / ACP2) chats.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "privacy",
    tags: ["privacy", "copy", "forward", "download", "export"],
    searchTerms: [
        "advanced chat privacy",
        "ACP",
        "restrictions",
        "export chat",
        "e2ee",
        "restricted chat",
        "acp2"
    ],
    permissions: ["ui", "messages:read", "messages:store", "messages:send"],
    enabledByDefault: false,
    caveat: "Applies to all chats on this PC. Keeps WhatsApp's Chat Info privacy status indicators intact. Does not change shared privacy settings, recover unavailable content or override destination sending permissions.",
    start(ctx) {
        const bound = new WeakMap<object, Set<string>>();
        const installed = new Set<string>();

        const applyModuleHooks = (
            moduleName: WatchedModuleName,
            module: Record<string, unknown> | undefined
        ) => {
            if (!module) return;
            let names = bound.get(module);
            for (const [key, wrapper] of MODULE_HOOKS[moduleName]) {
                if (typeof module[key] !== "function") continue;
                if (names?.has(key)) continue;
                const wrapped = ctx.wrap(module, key, wrapper, `ACP bypass: ${moduleName}.${key}`);
                if (wrapped === false) continue;
                if (!names) {
                    names = new Set<string>();
                    bound.set(module, names);
                }
                names.add(key);
                installed.add(`${moduleName}.${key}`);
            }
        };

        watchModules(ctx, WATCHED_MODULES, modules => {
            for (const moduleName of WATCHED_MODULES) {
                applyModuleHooks(moduleName, modules.get(moduleName));
            }

            const localReady =
                hasAny(installed, "WAWebLimitSharingUIUtils", [
                    "isLimitSharingReceiverEnabled",
                    "isLimitSharingReceiverEnabledFor",
                    "isLimitSharingReceiverEnabledForValue",
                    "isLimitSharingReceiverEnabledForUsers",
                    "isLimitSharingReceiverEnabledForUsersFor",
                    "isAcp2ReceiverEnabled",
                    "isAcp2ReceiverEnabledFor",
                    "isAcp2ReceiverEnabledForValue"
                ]) || hasAny(installed, "WAWebLimitSharingGatingUtils");

            ctx.reportFeature(
                "Local ACP actions",
                localReady ? "ready" : "waiting",
                localReady
                    ? "Copy, download, forward, reply, react and keep-in-chat ACP checks are bypassed; unavailable media and destination permissions still apply."
                    : "Waiting for WhatsApp's Advanced Chat Privacy modules to finish loading."
            );

            const exportUiReady = installed.has("WAWebLimitSharingUIUtils.isLimitSharingReceiverEnabledFor");
            const exportGatingReady = hasAny(installed, "WAWebExportChatGatingUtils", [
                "canExportChatFor",
                "canExportChat"
            ]);
            ctx.reportFeature(
                "Export chat",
                exportUiReady || exportGatingReady ? "ready" : "waiting",
                exportUiReady && exportGatingReady
                    ? "Chat export is unlocked for ACP and ACP2 chats."
                    : exportUiReady || exportGatingReady
                      ? "Chat export ACP bypass is active; awaiting remaining export gating module."
                      : "Waiting for WhatsApp's chat export gating modules to finish loading."
            );

            const acp2PredicateReady =
                hasAny(installed, "WAWebLimitSharingGatingUtils") ||
                hasAny(installed, "WAWebLimitSharingUIUtils", [
                    "isAcp2ReceiverEnabled",
                    "isAcp2ReceiverEnabledFor",
                    "isAcp2ReceiverEnabledForValue"
                ]);
            const acp2HideReady = hasAny(installed, "WAWebLimitSharingAcp2HideReceivedMsgs");
            ctx.reportFeature(
                "Restricted chats (ACP2)",
                acp2PredicateReady || acp2HideReady ? "ready" : "waiting",
                acp2HideReady
                    ? "ACP2 restrictions are bypassed and received messages remain visible."
                    : acp2PredicateReady
                      ? "ACP2 restriction predicates are bypassed; awaiting received-message visibility module."
                      : "Waiting for WhatsApp's ACP2 restriction modules to finish loading."
            );
        });
    }
});
