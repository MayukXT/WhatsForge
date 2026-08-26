/**
 * The WhatsForge panel: a nav pane on the left, one view on the right.
 *
 * It mounts inside WhatsApp's own main container rather than floating over it, so
 * the surrounding chrome — window controls, drag regions, the nav rail — keeps
 * working, and the panel's Appearance view can intentionally theme both the host
 * client and this surface through semantic tokens.
 */
import { all } from "../../plugins";
import type { PluginCategory } from "../../plugins/types";
import { settingsStore } from "../../state/settings";
import { CURRENT_VERSION, getUpdateInfo } from "../../updater";
import { h, type Node } from "../host";
import {
    BackupIcon,
    CloseIcon,
    DevIcon,
    type IconProps,
    InfoIcon,
    PluginIcon,
    SettingsIcon,
    ThemeIcon,
    WhatsForgeAssetLogo
} from "../icons";
import { injectPanelStyles } from "./styles";
import { AboutView } from "./views/AboutView";
import { BackupView } from "./views/BackupView";
import { DeveloperView } from "./views/DeveloperView";
import { GeneralView } from "./views/GeneralView";
import { PluginsView } from "./views/PluginsView";
import { ThemesView } from "./views/ThemesView";

export interface WhatsForgePanelProps {
    onClose?: (() => void) | undefined;
    onUpdate?: (() => void) | undefined;
}

const TABS: readonly { id: string; label: string; icon: (props?: IconProps) => Node }[] = [
    { id: "plugins", label: "Plugins", icon: PluginIcon },
    { id: "themes", label: "Appearance", icon: ThemeIcon },
    { id: "general", label: "General", icon: SettingsIcon },
    { id: "backup", label: "Backup & restore", icon: BackupIcon },
    { id: "dev", label: "Diagnostics", icon: DevIcon },
    { id: "about", label: "About", icon: InfoIcon }
];

/**
 * Panel-local UI state, deliberately not persisted. Which category pill is
 * selected and which row is open are not settings — restoring them on next
 * launch would be surprising, and they would need migrating like everything else
 * in the config.
 */
let searchQuery = "";
let category: PluginCategory | "all" = "all";
let expanded: string | undefined;

/** Puts WhatsApp back on the Chats tab when the panel closes. */
export function returnToChats(): void {
    if (typeof document === "undefined") return;
    const chatsBtn = Array.from(document.querySelectorAll("button")).find(
        b => b.getAttribute("aria-label") === "Chats" || b.getAttribute("data-testid") === "menu-bar-chats"
    );
    chatsBtn?.click();
}

export function WhatsForgePanel(props?: WhatsForgePanelProps): Node {
    injectPanelStyles();

    const activeTab = settingsStore.getActiveTab();
    const general = settingsStore.getGeneral();
    // `required` plugins are core machinery the user cannot switch off, so they
    // are not part of the count or the list.
    const entries = all().filter(e => !e.def.required);

    const update = () => props?.onUpdate?.();
    const updateInfo = getUpdateInfo();

    const versionNode = updateInfo.updateAvailable
        ? h(
              "button",
              {
                  type: "button",
                  className: "wf-version-pill is-action",
                  title: "Open the About tab",
                  "aria-label": `Open About to review version ${updateInfo.latestVersion}`,
                  onClick: () => {
                      settingsStore.setActiveTab("about");
                      update();
                  }
              },
              `v${CURRENT_VERSION} · v${updateInfo.latestVersion} available`
          )
        : h("span", { className: "wf-version-pill" }, `v${CURRENT_VERSION}`);

    const handleClose = () => {
        settingsStore.closePanel();
        props?.onClose?.();
        if (general.collapseOnNav) returnToChats();
    };

    const renderActiveView = (): Node => {
        switch (activeTab) {
            case "themes":
                return ThemesView({ onUpdate: update });
            case "general":
                return GeneralView({ onUpdate: update });
            case "backup":
                return BackupView({ onUpdate: update });
            case "dev":
                return DeveloperView();
            case "about":
                return AboutView({ onUpdate: update });
            default:
                return PluginsView({
                    entries,
                    searchQuery,
                    category,
                    expanded,
                    onCategory: next => {
                        category = next;
                    },
                    onSearch: next => {
                        searchQuery = next;
                        // A filtered-out row would otherwise leave its open
                        // detail pane attached to whatever takes its place.
                        expanded = undefined;
                    },
                    onExpand: next => {
                        expanded = next;
                    },
                    onUpdate: update
                });
        }
    };

    return h(
        "div",
        { id: "whatsforge-panel-host", className: "wf-panel-host", "data-testid": "whatsforge-panel" },
        h(
            "aside",
            { className: "wf-nav-pane" },
            h(
                "div",
                { className: "wf-nav-header" },
                h(
                    "div",
                    { className: "wf-brand-container" },
                    h("span", { className: "wf-brand-mark" }, WhatsForgeAssetLogo({ size: 32 })),
                    h("div", null, h("span", { className: "wf-brand-title" }, "WhatsForge"), versionNode)
                ),
                h(
                    "button",
                    {
                        className: "wf-close-btn",
                        type: "button",
                        title: "Close WhatsForge (Esc)",
                        "aria-label": "Close WhatsForge",
                        onClick: handleClose
                    },
                    CloseIcon({ size: 18 })
                )
            ),

            h(
                "div",
                { className: "wf-categories-list" },
                TABS.map(tab =>
                    h(
                        "button",
                        {
                            key: tab.id,
                            type: "button",
                            className: `wf-nav-item ${activeTab === tab.id ? "active" : ""}`,
                            "aria-label": tab.label,
                            "aria-current": activeTab === tab.id ? "page" : undefined,
                            onClick: () => {
                                settingsStore.setActiveTab(tab.id);
                                update();
                            }
                        },
                        h(
                            "div",
                            { className: "wf-nav-item-left" },
                            tab.icon({ size: 18 }),
                            h("span", null, tab.label)
                        ),
                        tab.id === "plugins"
                            ? h("span", { className: "wf-nav-count" }, String(entries.length))
                            : null
                    )
                )
            ),

            h(
                "div",
                { className: "wf-nav-footer" },
                h(
                    "div",
                    { className: "wf-nav-footer-text" },
                    h("span", {
                        className: `wf-status-dot${general.enabled ? "" : " paused"}`,
                        "aria-hidden": true
                    }),
                    h(
                        "div",
                        null,
                        h("span", { className: "title" }, "WhatsForge"),
                        h("span", { className: "sub" }, general.enabled ? "Running" : "Paused")
                    )
                ),
                h(
                    "label",
                    { className: "wf-switch", title: "Turn every plugin on or off at once" },
                    h("input", {
                        type: "checkbox",
                        "aria-label": "Enable all WhatsForge plugins",
                        checked: general.enabled,
                        onChange: (e: { target: { checked: boolean } }) => {
                            settingsStore.updateGeneral({ enabled: e.target.checked });
                            update();
                        }
                    }),
                    h("span", { className: "wf-slider" })
                )
            )
        ),

        // Keyed by tab so each switch re-enters with the view transition.
        h(
            "section",
            { className: "wf-content-pane" },
            h("div", { key: activeTab, className: "wf-view" }, renderActiveView())
        )
    );
}
