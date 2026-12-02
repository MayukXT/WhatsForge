/**
 * The bridge to WhatsApp's own React.
 *
 * Core does not bundle React, Preact or a component library. Everything it
 * renders is built from the instance already running in the page, because that
 * is the only way theme, density, locale, RTL and focus behaviour come out right
 * — and the only way they stay right after a WhatsApp release.
 *
 * There is no JSX here on purpose. A build-time JSX factory would hide the fact
 * that `createElement` belongs to somebody else's React, and the surface is
 * small enough that `h()` reads fine.
 */
import { log } from "../log";
import { resolve } from "../modules/find";

/** Only the parts of the host React namespace that core actually calls. */
export interface HostReact {
    createElement: (type: unknown, props?: Record<string, unknown> | null, ...kids: unknown[]) => unknown;
    Fragment: unknown;
    useState?: <S>(initial: S) => [S, (next: S | ((prev: S) => S)) => void];
    // Typed as returning void even though an effect may return its cleanup: a
    // void-returning parameter signature accepts any return value, and spelling
    // the union out is what the linter objects to.
    useEffect?: (effect: () => void, deps?: unknown[]) => void;
    version?: string;
}

interface HostReactDOM {
    createRoot?: (container: Element | DocumentFragment) => {
        render: (element: unknown) => void;
        unmount: () => void;
    };
    render?: (element: unknown, container: Element) => void;
    unmountComponentAtNode?: (container: Element) => boolean;
}

/** Whatever the host's React counts as an element. Opaque to us. */
export type Node = unknown;

let cached: HostReact | undefined;
let cachedDom: HostReactDOM | undefined;
let warned = false;
let warnedDom = false;

/**
 * Only a *successful* lookup is cached. Core boots at document_start, long
 * before WhatsApp has defined its React, so the first call always fails and
 * every later caller — the rail entry, once its anchor module shows up — has to
 * be able to try again.
 */
export function react(): HostReact | undefined {
    if (cached) return cached;

    const found = resolve({ byName: "react" });
    const candidate = found.exports as unknown as HostReact | undefined;
    if (!candidate || typeof candidate.createElement !== "function") {
        if (!warned) {
            warned = true;
            log.debug("ui", `host React not available yet — ${found.reason ?? "no createElement export"}`);
        }
        return undefined;
    }

    cached = candidate;
    log.debug("ui", `using host React ${candidate.version ?? "(unknown version)"}`);
    return cached;
}

/**
 * The host's ReactDOM.
 *
 * WhatsApp registers it as `ReactDOM` — measured on 2.2631.102.0, and getting the
 * name wrong is not a quiet failure: `reactDom()` returned undefined, the panel
 * never rendered, and the mount element sat there as an invisible full-viewport
 * layer eating every click. The alternatives are tried in case a future build
 * renames it, cheapest first.
 */
const REACT_DOM_NAMES = ["ReactDOM", "react-dom", "ReactDOMComet", "react-dom/client"] as const;

export function reactDom(): HostReactDOM | undefined {
    if (cachedDom) return cachedDom;

    for (const name of REACT_DOM_NAMES) {
        const found = resolve({ byName: name });
        const candidate = found.exports as unknown as HostReactDOM | undefined;
        if (
            candidate &&
            (typeof candidate.createRoot === "function" || typeof candidate.render === "function")
        ) {
            cachedDom = candidate;
            log.debug("ui", `using host ReactDOM from "${name}"`);
            return cachedDom;
        }
    }

    if (!warnedDom) {
        warnedDom = true;
        log.warn("ui", `no host ReactDOM — tried ${REACT_DOM_NAMES.join(", ")}; the panel stays absent`);
    }
    return undefined;
}

/**
 * `createElement`, or nothing at all.
 *
 * Returning null rather than throwing is the point: a surface that cannot be
 * built is simply absent instead of falling back to mismatched ad-hoc markup.
 */
export function h(type: unknown, props?: Record<string, unknown> | null, ...children: Node[]): Node {
    const host = react();
    if (!host || type == null) return null;
    return host.createElement(type, props ?? null, ...children);
}

export function fragment(...children: Node[]): Node {
    const host = react();
    if (!host) return null;
    return host.createElement(host.Fragment, null, ...children);
}

/**
 * Resolves one of WhatsApp's components.
 *
 * WhatsApp's design-system modules export the component as the whole module
 * (`require("WDSMenuBarItem.react")` *is* the function), while its own
 * newer captures expose it under default; feature modules use named exports.
 * All three shapes are handled, and anything
 * that is neither a function nor a React object — memo, forwardRef — is
 * refused rather than rendered blindly.
 */
export function component(moduleName: string, exportName?: string): unknown | undefined {
    const found = resolve({ byName: moduleName });
    if (!found.exports) {
        log.debug("ui", `${moduleName} did not resolve — ${found.reason ?? "unknown reason"}`);
        return undefined;
    }

    const candidate = exportName
        ? found.exports[exportName]
        : ((found.exports as Record<string, unknown>).default ?? found.exports);

    if (typeof candidate === "function") return candidate;
    if (candidate && typeof candidate === "object" && "$$typeof" in candidate) return candidate;

    log.debug("ui", `${moduleName}${exportName ? `.${exportName}` : ""} is not a component`);
    return undefined;
}
