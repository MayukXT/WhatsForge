/**
 * Permissions, and the risk they add up to.
 *
 * The point of deriving risk rather than declaring it: a plugin used to be able
 * to mark itself `safe` while reading every message on the account. Now the
 * badge is a function of what it asked for, so the only way to look safe is to
 * be safe.
 */
import type { Permission, PluginRisk } from "./types";

interface Grant {
    risk: PluginRisk;
    /** What the user is told, in the second person, before switching it on. */
    plain: string;
}

const FIXED: Record<string, Grant> = {
    ui: {
        risk: "safe",
        plain: "Add buttons and styling inside WhatsApp"
    },
    "chats:read": {
        risk: "safe",
        plain: "See your chat and contact names"
    },
    "messages:read": {
        risk: "safe",
        plain: "See messages while WhatsApp is open"
    },
    "messages:store": {
        risk: "caution",
        plain: "Keep a copy of messages on this PC"
    },
    "presence:write": {
        // Presence and read-receipt suppression changes account-visible
        // behavior. It has no send permission, but it belongs in the strict
        // warning tier because WhatsApp can change or enforce it server-side.
        risk: "risky",
        plain: "CRITICAL account-safety capability: change what WhatsApp tells other people about you — typing, recording, read receipts (low but non-zero account risk)"
    },
    "messages:send": {
        risk: "risky",
        plain: "Send messages as you"
    },
    native: {
        risk: "caution",
        plain: "Talk to the WhatsForge program running outside WhatsApp"
    }
};

const ORDER: Record<PluginRisk, number> = { safe: 0, caution: 1, risky: 2 };

function grantFor(permission: Permission): Grant | undefined {
    const fixed = FIXED[permission];
    if (fixed) return fixed;

    if (permission.startsWith("net:")) {
        const host = permission.slice(4);
        return { risk: "caution", plain: `Connect to ${host}` };
    }
    if (permission.startsWith("fs:")) {
        const scope = permission.slice(3);
        return { risk: "caution", plain: `Read and write files in the WhatsForge ${scope} folder` };
    }
    return undefined;
}

/** The highest risk in the list. An empty list is `safe`. */
export function riskOf(permissions: readonly Permission[]): PluginRisk {
    let worst: PluginRisk = "safe";
    for (const permission of permissions) {
        const grant = grantFor(permission);
        // An unknown permission is not treated as harmless — it is treated as
        // the worst case, because the alternative is a typo hiding a capability.
        const risk = grant?.risk ?? "risky";
        if (ORDER[risk] > ORDER[worst]) worst = risk;
    }
    return worst;
}

/** One line per permission, for the panel and the consent prompt. */
export function explain(permissions: readonly Permission[]): string[] {
    return permissions.map(p => grantFor(p)?.plain ?? `Unrecognised permission: ${p}`);
}

/**
 * Rejected at registration, not at use. Each of these is a mistake a plugin
 * author can make once and never notice.
 */
export function problemsWith(permissions: readonly Permission[]): string[] {
    const problems: string[] = [];
    for (const permission of permissions) {
        if (permission === ("messages:bulk" as Permission)) {
            problems.push("messages:bulk is refused — sending to more than one recipient is not available");
            continue;
        }
        if (permission.startsWith("net:") || permission.startsWith("fs:")) {
            const rest = permission.slice(permission.indexOf(":") + 1);
            if (!rest || rest === "*" || rest.includes("*")) {
                problems.push(`${permission} must name one concrete host or folder, not a pattern`);
            }
            continue;
        }
        if (!FIXED[permission]) problems.push(`unknown permission: ${permission}`);
    }
    return problems;
}
