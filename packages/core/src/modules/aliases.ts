/**
 * Stable names for the parts of WhatsApp Web that plugins actually need.
 *
 * Every entry here was confirmed to resolve on WhatsApp for Windows
 * 2.2631.102.0 — nothing is included on the strength of looking plausible.
 * When WhatsApp renames a module this map is the single place that changes,
 * which is the whole reason plugins are encouraged to use `alias` over a raw
 * `byName`.
 *
 * Adding one: verify it against a real client first (`scripts/inspect.mjs`),
 * then keep the alias short and describe the concept, not the module.
 */
export const ALIASES: Readonly<Record<string, string>> = {
    // Identity and connection
    env: "Env",
    meUser: "WAWebUserPrefsMeUser",
    userPrefs: "WAWebUserPrefsGeneral",
    socket: "WAWebSocketModel",
    stream: "WAWebStreamModel",
    cmd: "WAWebCmd",
    wid: "WAWebWid",
    widFactory: "WAWebWidFactory",

    // Chats
    chats: "WAWebChatCollection",
    chatGetters: "WAWebChatGetters",
    // Native message-search context loads the saved anchor when it is not in memory.
    chatSearch: "WAWebChatMessageSearch",
    mutes: "WAWebMuteCollection",
    labels: "WAWebLabelCollection",
    groupMetadata: "WAWebGroupMetadataCollection",

    // Messages
    messages: "WAWebMsgCollection",
    msgGetters: "WAWebMsgGetters",
    msgKey: "WAWebMsgKey",
    msgBridgeApi: "WAWebMsgBridgeApi",
    lidMigration: "WAWebLidMigrationUtils",
    renderableMsgProcess: "WAWebMessageProcessRenderable",
    filterAndReplaceMessages: "WAWebApiFilterAndReplaceMessages",
    msgProcessorCache: "WAWebMessageProcessorCache",
    storeMsgs: "WAWebStoreMsgs",
    dbProcessRevokeMsgs: "WAWebDBProcessRevokeMsgs",
    dbProcessEditMsgs: "WAWebDBProcessEditProtocolMsgs",
    dbMsgUtils: "WAWebDBMsgUtils",
    offlineDelivery: "WAWebEventsWaitForOfflineDeliveryEnd",
    // Holds addAndSendMsgToChat — the outgoing send path. Wrapping anything in
    // here is a ban-risk surface and needs the messages:send permission.
    sendMessage: "WAWebSendMsgChatAction",
    revokeMessage: "WAWebRevokeMsgAction",
    downloads: "WAWebDownloadManager",
    downloadData: "WAWebFileSaverDownloadData",
    mediaBlobCache: "WAWebMediaInMemoryBlobCache",
    mediaStore: "WAWebMediaStore",
    mediaStorage: "WAWebMediaStorage",
    mmsMediaTypes: "WAWebMmsMediaTypes",
    windowsMediaFiles: "WAWebWindowsMediaFilesHelpers",
    messageAssociations: "WAWebMessageAssociationUIUtils",
    preferredMedia: "WAWebDualUploadsPreferredMsg",

    // Contacts and presence
    contacts: "WAWebContactCollection",
    contactApi: "WAWebApiContact",
    profilePics: "WAWebProfilePicThumbCollection",
    blocklist: "WAWebBlocklistCollection",
    // markComposing / markPaused / markRecording / sendPresence*
    presenceActions: "WAWebPresenceChatAction",
    presence: "WAWebPresenceCollection",

    // Read receipts. Not on `sendMessage`, which is where the obvious guess puts
    // them — sendSeen / sendSeenDebounced / markSeen / markUnread all live here.
    unreadActions: "WAWebUpdateUnreadChatAction",
    markPlayedAction: "WAWebMarkPlayedMsgAction",
    playedReceiptJob: "WAWebSendPlayedReceiptJob",
    statusBridge: "WAWebContactStatusBridge",
    readReceiptJob: "WAWebSendReadReceiptJob",
    exportChatGating: "WAWebExportChatGatingUtils",

    // UI. WhatsApp's own React and the design-system components core renders
    // with; see packages/core/src/ui/. These may export the component directly
    // or under default; the public component() resolver supports both.
    react: "react",
    reactDom: "ReactDOM",
    menuBarItem: "WDSMenuBarItem.react",
    flex: "WAWebFlex.react"
};

export type AliasName = keyof typeof ALIASES;
