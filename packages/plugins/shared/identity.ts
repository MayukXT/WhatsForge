/** Shared identity helpers for PN (@c.us) <-> LID (@lid) matching and phone-number masking. */
import type { PluginContext } from "@whatsforge/core";
import { jidOf, safeJid } from "./safety";

interface LidMigrationModule {
    toLid?: (jid: unknown) => unknown;
    toPhoneNumber?: (jid: unknown) => unknown;
    getCurrentLid?: (jid: unknown) => unknown;
}

/** Returns all known equivalent JID forms for a contact/user (`@c.us`, `@lid`, raw user part). */
export function equivalentJids(ctx: PluginContext, raw: unknown): Set<string> {
    const out = new Set<string>();
    const base = jidOf(raw);
    if (!base) return out;
    out.add(base);
    const mig = ctx.alias("lidMigration") as LidMigrationModule | undefined;
    if (!mig) return out;
    try {
        for (const fn of [mig.toLid, mig.toPhoneNumber, mig.getCurrentLid]) {
            if (typeof fn !== "function") continue;
            const mapped = jidOf(fn(base));
            if (mapped) out.add(mapped);
        }
    } catch {
        // Ignore private addressing conversion mismatches.
    }
    return out;
}

export function jidMatchesSet(ctx: PluginContext, raw: unknown, targetSet: ReadonlySet<string>): boolean {
    if (!raw || targetSet.size === 0) return false;
    const direct = safeJid(jidOf(raw));
    if (direct && targetSet.has(direct)) return true;
    for (const candidate of equivalentJids(ctx, raw)) {
        if (targetSet.has(candidate)) return true;
    }
    return false;
}

export function jidLookupValue<T>(ctx: PluginContext, raw: unknown, map: Record<string, T>): T | undefined {
    const direct = jidOf(raw);
    if (direct && Object.hasOwn(map, direct)) return map[direct];
    for (const candidate of equivalentJids(ctx, raw)) {
        if (Object.hasOwn(map, candidate)) return map[candidate];
    }
    return undefined;
}

/** Replaces raw phone-number titles (e.g. "+91 98765 43210") so numbers never leak into status widgets. */
export function safeChatTitle(title: string): string {
    const trimmed = title.replace(/\s+/g, " ").trim();
    if (!trimmed) return "a chat";
    const digitsOnly = trimmed.replace(/[\s+()-]/g, "");
    if (/^\d{6,16}$/.test(digitsOnly)) return "a chat";
    return trimmed;
}

/** Returns all known PN/LID JIDs belonging to the signed-in account. */
export function currentUserJids(ctx: PluginContext): Set<string> {
    const ids = new Set<string>();
    const me = ctx.module("WAWebUserPrefsMeUser") as
        | { getMeUser?: () => unknown; getMaybeMeLidUser?: () => unknown }
        | undefined;
    for (const candidate of [me?.getMeUser?.(), me?.getMaybeMeLidUser?.()]) {
        for (const jid of equivalentJids(ctx, candidate)) {
            ids.add(jid);
        }
    }
    return ids;
}
