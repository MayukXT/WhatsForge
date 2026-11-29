export const DEFAULT_PARAMS = [
    "utm_*",
    "fbclid",
    "gclid",
    "dclid",
    "msclkid",
    "igshid",
    "igsh",
    "si",
    "mc_cid",
    "mc_eid",
    "ref_src",
    "ref_url",
    "_branch_match_id",
    "vero_id",
    "yclid"
];

let cachedRulesRaw: string | undefined;
let cachedRuleList: string[] = [];

function parsedRules(rules: string): string[] {
    if (rules !== cachedRulesRaw) {
        cachedRulesRaw = rules;
        cachedRuleList = rules
            .split("\n")
            .map(value => value.trim().toLowerCase())
            .filter(Boolean);
    }
    return cachedRuleList;
}

export function cleanOne(raw: string, rules: string, stripInstagramMdxt = true): string {
    if (!raw.includes("://") || !raw.includes("?")) return raw;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return raw;
    }
    if (!/^https?:$/.test(url.protocol)) return raw;
    const params = parsedRules(rules);
    const instagram = /(^|\.)instagram\.com$/i.test(url.hostname);
    const doomed = [...url.searchParams.keys()].filter(key => {
        const name = key.toLowerCase();
        return (
            (stripInstagramMdxt && instagram && name === "mdxt") ||
            params.some(rule => (rule.endsWith("*") ? name.startsWith(rule.slice(0, -1)) : name === rule))
        );
    });
    if (!doomed.length) return raw;
    // Preserve the encoding/order of every functional parameter and the fragment.
    // URLSearchParams serialization alone would normalize signed query strings.
    const hash = raw.indexOf("#");
    const end = hash < 0 ? raw.length : hash;
    const question = raw.indexOf("?");
    if (question < 0 || question > end) return raw;
    const keep = raw
        .slice(question + 1, end)
        .split("&")
        .filter(pair => {
            try {
                return !doomed.includes(decodeURIComponent(pair.split("=")[0]!.replace(/\+/g, " ")));
            } catch {
                return true;
            }
        });
    return raw.slice(0, question) + (keep.length ? `?${keep.join("&")}` : "") + raw.slice(end);
}

export function cleanAll(text: string, rules: string, stripInstagramMdxt = true): string {
    if (!text.includes("://") || !text.includes("?")) return text;
    return text.replace(/https?:\/\/\S+/gi, match => {
        const tail = /[.,!?;:)\]}'"]+$/.exec(match)?.[0] || "";
        return cleanOne(tail ? match.slice(0, -tail.length) : match, rules, stripInstagramMdxt) + tail;
    });
}

export function cleanRanges(
    text: string,
    rules: string,
    stripInstagramMdxt = true
): Array<{ start: number; original: string; cleaned: string }> {
    const ranges: Array<{ start: number; original: string; cleaned: string }> = [];
    for (const match of text.matchAll(/https?:\/\/\S+/gi)) {
        const cleaned = cleanAll(match[0], rules, stripInstagramMdxt);
        if (cleaned !== match[0]) ranges.push({ start: match.index, original: match[0], cleaned });
    }
    return ranges;
}

/** A single paste range; edits outside it move the bookmark, edits inside invalidate it. */
export class PasteUndo {
    constructor(
        public draft: string,
        public start: number,
        public cleaned: string,
        public original: string
    ) {}
    update(next: string): boolean {
        if (next === this.draft) return true;
        let left = 0;
        while (left < Math.min(next.length, this.draft.length) && next[left] === this.draft[left]) left++;
        let right = 0;
        while (
            right < Math.min(next.length, this.draft.length) - left &&
            next[next.length - 1 - right] === this.draft[this.draft.length - 1 - right]
        )
            right++;
        const oldEnd = this.draft.length - right;
        if (oldEnd <= this.start) this.start += next.length - this.draft.length;
        else if (left < this.start + this.cleaned.length) return false;
        this.draft = next;
        return next.slice(this.start, this.start + this.cleaned.length) === this.cleaned;
    }
}
