/**
 * About, and whatever the loader has found out about newer releases.
 *
 * There is no "check now" button. Core cannot reach GitHub — the page's
 * connect-src refuses it — so the tray app does the checking and this view
 * reports what it left behind. A button that always failed was worse than none.
 */
import { BUILD_ID } from "../../../log";
import {
    CURRENT_VERSION,
    RELEASES_URL,
    REPO_NAME,
    REPO_OWNER,
    refreshUpdateInfo,
    type UpdateInfo
} from "../../../updater";
import { h, type Node } from "../../host";
import { ArrowUpRightIcon, GithubIcon, WhatsForgeAssetLogo } from "../../icons";

function updateLine(info: UpdateInfo): string {
    if (info.updateAvailable) return `Version ${info.latestVersion} is available.`;
    if (info.error) return info.error;
    if (info.checkedAt > 0) {
        return `Up to date, as of ${new Date(info.checkedAt).toLocaleString()}.`;
    }
    return "The WhatsForge tray app checks for new versions and will say so here.";
}

export function AboutView(_props?: { onUpdate?: () => void }): Node {
    // The loader may write its findings after core booted, so read again rather
    // than trusting the value from boot.
    const updateInfo = refreshUpdateInfo();

    return h(
        "div",
        { className: "wf-about-view" },
        h(
            "div",
            { className: "wf-content-header" },
            h(
                "div",
                null,
                h("h2", null, "About"),
                h("p", null, "A native plugin platform for official WhatsApp Desktop on Windows.")
            )
        ),

        h(
            "div",
            { className: "wf-about-banner" },
            h("span", { className: "wf-about-logo" }, WhatsForgeAssetLogo({ size: 48 })),
            h(
                "div",
                { className: "wf-about-identity" },
                h("h3", { className: "wf-about-banner-title" }, "WhatsForge for WhatsApp Desktop"),
                h(
                    "p",
                    { className: "wf-about-banner-sub" },
                    "A local-first runtime for carefully scoped WhatsApp extensions."
                ),
                h(
                    "div",
                    { className: "wf-about-meta-grid" },
                    AboutMeta("Version", CURRENT_VERSION),
                    AboutMeta("Build", BUILD_ID),
                    AboutMeta("Maintained by", REPO_OWNER),
                    AboutMeta("License", "MIT")
                ),
                h(
                    "div",
                    { className: "wf-about-links" },
                    h(
                        "a",
                        {
                            href: `https://github.com/${REPO_OWNER}/${REPO_NAME}`,
                            target: "_blank",
                            rel: "noopener noreferrer",
                            className: "wf-about-link"
                        },
                        GithubIcon({ size: 17 }),
                        h("span", null, "GitHub"),
                        ArrowUpRightIcon({ size: 15 })
                    ),
                    h(
                        "a",
                        {
                            href: updateInfo.releaseUrl || RELEASES_URL,
                            target: "_blank",
                            rel: "noopener noreferrer",
                            className: "wf-about-link"
                        },
                        h("span", null, "Releases"),
                        ArrowUpRightIcon({ size: 15 })
                    )
                )
            )
        ),

        h(
            "div",
            { className: "wf-group-card wf-about-update" },
            h(
                "div",
                { className: "wf-group-row wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-text" },
                    h("span", { className: "wf-plugin-name" }, "Release status"),
                    h("p", { className: "wf-plugin-desc" }, updateLine(updateInfo))
                ),
                h(
                    "a",
                    {
                        href: updateInfo.releaseUrl || RELEASES_URL,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        className: "wf-btn-secondary"
                    },
                    "View releases"
                )
            ),
            updateInfo.updateAvailable
                ? h(
                      "div",
                      { className: "wf-update-banner" },
                      h(
                          "div",
                          { className: "wf-update-banner-head" },
                          h(
                              "strong",
                              { className: "wf-update-title" },
                              updateInfo.releaseName || `WhatsForge v${updateInfo.latestVersion}`
                          ),
                          h(
                              "a",
                              {
                                  href: updateInfo.releaseUrl || RELEASES_URL,
                                  target: "_blank",
                                  rel: "noopener noreferrer",
                                  className: "wf-btn-primary"
                              },
                              "Download"
                          )
                      ),
                      updateInfo.releaseNotes
                          ? h("pre", { className: "wf-update-notes" }, updateInfo.releaseNotes)
                          : null
                  )
                : null
        ),

        h("h3", { className: "wf-section-title" }, "How it works"),
        h("p", { className: "wf-section-hint" }, "A quick explanation of what happens on your PC."),
        h(
            "div",
            { className: "wf-about-steps" },
            AboutStep(
                "01",
                "Runtime injection",
                "The loader attaches WhatsForge to WhatsApp's WebView through CDP. It adds the panel at runtime; it does not replace WhatsApp's installed files or served web resources."
            ),
            AboutStep(
                "02",
                "Local-first settings",
                "Plugin choices and Appearance settings stay in WhatsForge's local store. Export creates one JSON backup you can move between machines."
            ),
            AboutStep(
                "03",
                "Scoped permissions",
                "Each plugin declares the capabilities it needs. Risk labels and the details panel let you review those requests before enabling it."
            )
        )
    );
}

function AboutMeta(label: string, value: string): Node {
    return h(
        "div",
        { className: "wf-about-meta" },
        h("span", { className: "wf-about-meta-label" }, label),
        h("span", { className: "wf-about-meta-value", title: value }, value)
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
