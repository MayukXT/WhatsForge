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
