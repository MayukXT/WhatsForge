/**
 * Everything a plugin is allowed to import.
 *
 * Plugins import from `@whatsforge/core`, which is this file. The rest of core
 * — the module registry, the hook engine, the settings store — is deliberately
 * not reachable from a plugin, so that the day plugins load at runtime instead
 * of being compiled in, this surface is already the whole capability boundary
 * rather than something that has to be invented then.
 */

export type { MessageEvent, MessageLike } from "./modules/messages";
export {
    type AlertAction,
    type AlertInput,
    type AlertSeverity,
    clearAlert,
    dismissToast,
    getActiveAlertCount,
    getAlerts,
    getWarningAlertCount,
    pushAlert,
    subscribeAlerts,
    type WhatsForgeAlert
} from "./notifications";
export {
    blockNotifications,
    isRecentIncoming,
    notificationsBlocked,
    onNotificationPolicyChange,
    refreshNotificationPolicy
} from "./plugins/notifications";
export { SCOPE_OPTIONS } from "./plugins/scope";
export type {
    BooleanOption,
    NumberOption,
    Permission,
    PluginAccountRisk,
    PluginCategory,
    PluginContext,
    PluginDef,
    PluginOption,
    PluginRisk,
    SelectOption,
    SettingsSchema,
    SettingsValues,
    SliderOption,
    StringOption
} from "./plugins/types";
export { definePlugin } from "./plugins/types";
export {
    arrayBufferToBase64,
    base64ToArrayBuffer,
    deleteHostSoundAsset,
    FOCUS_SESSION_STORAGE_KEY,
    type FocusSessionRecord,
    type HostSoundRecord,
    isHostVaultConnected,
    mirrorHostSoundAsset,
    notifyHostStateChanged,
    readHostBinding,
    readHostFocusSession,
    readHostSoundAssets,
    readHostSoundMeta,
    requestHostSoundAssets,
    saveHostFocusSession
} from "./state/host-bridge";
export { requestHost } from "./state/host-rpc";
export {
    exportRewindHistory,
    formatStorageBytes,
    getCachedRewindStats,
    getRewindStats,
    importRewindHistory,
    isRewindVaultAvailable,
    listProtectedRewindRecords,
    type RewindConfigPatch,
    type RewindMediaMode,
    type RewindVaultStats,
    readRewindRecord,
    readRewindRecordStatus,
    reportRewindVaultStats,
    saveRewindBatch,
    saveRewindRecord,
    subscribeRewindRestored,
    subscribeRewindStats,
    updateRewindConfig
} from "./state/rewind-bridge";
export { component, fragment, type HostReact, h, react } from "./ui/host";
export {
    closeWhatsForgePanel,
    type RailButtonDef,
    railButtonTarget,
    registerRailButton,
    updateRailButton
} from "./ui/rail-buttons";
