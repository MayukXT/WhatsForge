/**
 * Values esbuild substitutes at build time. See `define` in build.mjs, and
 * `define` in vitest.config.mts for the values the suite runs against.
 */

/** False in a shipped build. Gates the debug log, the dev global, and re-throws. */
declare const __WF_DEV__: boolean;

/** The workspace version from package.json, e.g. "0.1.3". One source, one place. */
declare const __WF_VERSION__: string;
