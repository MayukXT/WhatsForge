/** Version and release information supplied by the Windows tray app. */
import { BUILD_ID } from "../../../log";
import {
    applyUpdate,
    CURRENT_VERSION,
    checkForUpdates,
    getUpdateInfo,
    RELEASES_URL,
    REPO_NAME,
    REPO_OWNER
} from "../../../updater";
import { h, type Node } from "../../host";
import { ArrowUpRightIcon, RefreshIcon, WhatsForgeAssetLogo } from "../../icons";
import { SettingsDisclosure, SettingsHeader } from "./SettingsSections";

function externalLink(label: string, href: string, className: string): Node {
    return h(
        "a",
        { href, target: "_blank", rel: "noopener noreferrer", className },
        label,
        ArrowUpRightIcon({ size: 16 })
    );
}

export function AboutView(): Node {
    const info = getUpdateInfo();
    const releaseTitle = info.updateAvailable
        ? `Version ${info.latestVersion} available`
        : info.error
          ? "Update check failed"
          : info.checkedAt > 0
            ? "You’re up to date"
            : "Awaiting first update check";
    const releaseDetail =
        info.error ||
        (info.checkedAt > 0
            ? `Last checked ${new Date(info.checkedAt).toLocaleString()}.`
            : "The WhatsForge tray app checks for new releases.");
    const repo = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
    return h(
        "div",
        { className: "wf-about-view wf-settings-view" },
        SettingsHeader("About"),
        h(
            "section",
            { className: "wf-group-card wf-about-product", "aria-label": "WhatsForge version and updates" },
            h(
                "div",
                { className: "wf-about-banner" },
                h("span", { className: "wf-about-logo" }, WhatsForgeAssetLogo({ size: 48 })),
                h(
                    "div",
                    { className: "wf-about-identity" },
                    h("h3", { className: "wf-about-banner-title" }, "WhatsForge"),
                    h(
                        "p",
                        { className: "wf-about-banner-sub" },
                        "A local plugin platform for WhatsApp Desktop on Windows."
                    ),
                    h(
                        "p",
                        { className: "wf-version-details" },
                        h("span", null, "Version ", h("strong", null, CURRENT_VERSION)),
                        h("span", null, "Build ", h("code", null, BUILD_ID))
                    )
                )
            ),
            h(
                "div",
                { className: "wf-release-row" },
                h(
                    "div",
                    { className: "wf-setting-copy" },
                    h(
                        "h4",
                        { className: `wf-setting-label${info.error ? " wf-release-error" : ""}` },
                        releaseTitle
                    ),
                    h("p", { className: "wf-setting-hint" }, releaseDetail)
                ),
                h(
                    "div",
                    { className: "wf-release-actions" },
                    h(
                        "button",
                        {
                            type: "button",
                            className: "wf-btn-secondary",
                            disabled:
                                info.status === "checking" ||
                                info.status === "downloading" ||
                                info.status === "verifying",
                            onClick: () => checkForUpdates()
                        },
                        RefreshIcon({ size: 14 }),
                        info.status === "checking" ? "Checking…" : "Check updates"
                    ),
                    externalLink(
                        "View releases",
                        info.releaseUrl || RELEASES_URL,
                        "wf-btn-secondary wf-release-link"
                    ),
                    info.updateAvailable
                        ? info.canOneClickUpdate
                            ? h(
                                  "button",
                                  {
                                      type: "button",
                                      className: "wf-btn-primary",
                                      disabled:
                                          info.status === "downloading" ||
                                          info.status === "verifying" ||
                                          info.status === "installing",
                                      onClick: () => applyUpdate(false)
                                  },
                                  info.status === "downloading"
                                      ? `Downloading ${info.progress}%…`
                                      : info.status === "verifying"
                                        ? "Verifying…"
                                        : info.status === "installing"
                                          ? "Restarting…"
                                          : `Update to v${info.latestVersion}`
                              )
                            : externalLink(
                                  "Download",
                                  info.releaseUrl || RELEASES_URL,
                                  "wf-btn-primary wf-release-link"
                              )
                        : null
                )
            ),
            info.status === "downloading" || info.status === "verifying" || info.status === "installing"
                ? h(
                      "div",
                      { className: "wf-ota-progress" },
                      h("span", { style: { transform: `scaleX(${Math.max(8, info.progress) / 100})` } })
                  )
                : null,
            info.updateAvailable && (info.releaseName || info.releaseNotes)
                ? SettingsDisclosure(
                      "Release notes",
                      h(
                          "div",
                          { className: "wf-release-notes" },
                          info.releaseName
                              ? h("h4", { className: "wf-setting-label" }, info.releaseName)
                              : null,
                          info.releaseNotes
                              ? h("pre", { className: "wf-update-notes" }, info.releaseNotes)
                              : null
                      )
                  )
                : null
        ),
        h(
            "section",
            null,
            h("h3", { className: "wf-settings-heading" }, "Project"),
            h(
                "dl",
                { className: "wf-group-card wf-project-links" },
                AboutMeta("Maintained by", REPO_OWNER, `https://github.com/${REPO_OWNER}`),
                AboutMeta("Source", "GitHub", repo),
                AboutMeta("License", "MIT", `${repo}/blob/main/LICENSE`)
            )
        ),
        h(
            "section",
            null,
            h("h3", { className: "wf-settings-heading" }, "How it works"),
            h(
                "div",
                { className: "wf-about-steps" },
                AboutStep(
                    "01",
                    "Runtime injection",
                    "The Windows loader connects to WhatsApp’s WebView through CDP and adds the panel at runtime. WhatsApp keeps its installed files and web resources."
                ),
                AboutStep(
                    "02",
                    "Local-first settings",
                    "Your plugin choices and Appearance settings stay on this device. Export a JSON backup to move your setup to another PC."
                ),
                AboutStep(
                    "03",
                    "Scoped permissions",
                    "Each plugin lists the capabilities it needs. Open its details to review those permissions before enabling it."
                )
            )
        )
    );
}

function AboutMeta(label: string, value: string, href: string): Node {
    return h(
        "div",
        { className: "wf-project-link" },
        h("dt", { className: "wf-about-meta-label" }, label),
        h("dd", null, externalLink(value, href, "wf-about-link"))
    );
}

function AboutStep(index: string, title: string, description: string): Node {
    return h(
        "div",
        { className: "wf-about-step" },
        h("span", { className: "wf-about-step-index" }, index),
        h("div", { className: "wf-about-step-copy" }, h("h4", null, title), h("p", null, description))
    );
}
