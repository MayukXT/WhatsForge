import type { PluginContext } from "@whatsforge/core";

type Modules = ReadonlyMap<string, Record<string, unknown>>;

/** Bind native hooks on factory execution instead of polling a settled registry. */
export function watchModules(
    ctx: PluginContext,
    names: readonly string[],
    update: (modules: Modules) => void
): () => void {
    const modules = new Map<string, Record<string, unknown>>();
    let stopped = false;
    const refresh = () => {
        if (!stopped) update(modules);
    };
    if (typeof ctx.onModule === "function") {
        refresh();
        for (const name of names) {
            ctx.onModule(name, exports => {
                if (stopped) return;
                modules.set(name, exports);
                refresh();
            });
        }
    } else {
        // Compatibility with earlier plugin contexts and external fixture hosts.
        const scan = () => {
            for (const name of names) {
                const exports = ctx.module?.(name);
                if (exports) modules.set(name, exports);
            }
            refresh();
        };
        scan();
        ctx.interval(scan, 1000);
    }
    ctx.dispose(() => {
        stopped = true;
        modules.clear();
    });
    return refresh;
}
