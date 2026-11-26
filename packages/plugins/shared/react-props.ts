let cachedFiberKey: string | undefined;

/** Read-only, cached lookup for an element's current React fiber node. */
export function reactFiber(element: Element): Record<string, any> | undefined {
    try {
        const record = element as unknown as Record<string, any>;
        let fiber = cachedFiberKey ? record[cachedFiberKey] : undefined;
        if (!fiber) {
            const key = Object.getOwnPropertyNames(element).find(name => name.startsWith("__reactFiber"));
            if (!key) return undefined;
            cachedFiberKey = key;
            fiber = record[key];
        }
        return fiber && typeof fiber === "object" ? (fiber as Record<string, any>) : undefined;
    } catch {
        return undefined;
    }
}

/** Read-only, bounded bridge to a native component's current props. */
export function nativeProps(
    element: Element,
    accept: (props: Record<string, any>) => boolean
): Record<string, any> | undefined {
    try {
        let fiber = reactFiber(element);
        for (let i = 0; fiber && i < 48; i++, fiber = fiber.return) {
            const props = fiber.memoizedProps;
            if (props && accept(props)) return props;
        }
    } catch {
        /* A recycled native surface is simply unavailable. */
    }
    return undefined;
}
