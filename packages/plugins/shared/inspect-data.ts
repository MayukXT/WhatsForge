/** Bound traversal without executing host getters/toJSON or walking DOM objects. */
export function inspectData(value: unknown, includeInternal = false): unknown {
    const seen = new WeakSet<object>();
    let remaining = 1000;
    const visit = (input: unknown, depth: number): unknown => {
        if (--remaining < 0) return "[Size limit]";
        if (typeof input === "bigint") return `${input}n`;
        if (typeof input === "string")
            return input.length > 8000 ? `${input.slice(0, 8000)}…[truncated]` : input;
        if (typeof input === "function") return "[Function]";
        if (!input || typeof input !== "object") return input;
        if (typeof Node !== "undefined" && input instanceof Node) return "[DOM node]";
        if (seen.has(input)) return "[Circular]";
        if (depth >= 5) return "[Depth limit]";
        seen.add(input);
        const output: Record<string, unknown> = {};
        let entries: [string, PropertyDescriptor][];
        try {
            entries = Object.entries(Object.getOwnPropertyDescriptors(input));
        } catch {
            return "[Unavailable]";
        }
        if (Array.isArray(input)) {
            const descriptors = new Map(entries);
            const length = Math.min(50, Number(descriptors.get("length")?.value) || 0);
            return Array.from({ length }, (_, index) => {
                const descriptor = descriptors.get(String(index));
                return !descriptor
                    ? null
                    : "value" in descriptor
                      ? visit(descriptor.value, depth + 1)
                      : "[Getter]";
            });
        }
        for (const [key, descriptor] of entries.slice(0, 100)) {
            if (!includeInternal && (key.startsWith("__") || typeof descriptor.value === "function"))
                continue;
            Object.defineProperty(output, key, {
                value: "value" in descriptor ? visit(descriptor.value, depth + 1) : "[Getter]",
                enumerable: true
            });
        }
        return output;
    };
    return visit(value, 0);
}
