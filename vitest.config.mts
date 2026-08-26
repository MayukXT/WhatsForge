import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { moduleSource, VIRTUAL_ID } from "./scripts/plugin-discovery.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(resolve(here, "package.json"), "utf8"));

/**
 * The suite loads the real plugins, not fixtures — a plugin with a malformed
 * manifest or an unrecognised permission should fail the tests, not the first
 * person to run the build.
 */
const plugins = {
    name: "whatsforge-plugins",
    resolveId(id: string) {
        return id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined;
    },
    load(id: string) {
        return id === `\0${VIRTUAL_ID}` ? moduleSource() : undefined;
    }
};

export default defineConfig({
    // The hook engine's whole purpose is what it does when a plugin misbehaves in
    // a shipped build — in a dev build it deliberately re-throws instead — so the
    // suite runs against the production define.
    define: {
        __WF_DEV__: "false",
        // Read from package.json for the same reason the build does: the suite
        // asserts the version it ships with, so a bump cannot be half-applied.
        __WF_VERSION__: JSON.stringify(version)
    },
    plugins: [plugins],
    resolve: {
        alias: {
            "@whatsforge/core": resolve(here, "packages/core/src/api.ts")
        }
    },
    test: {
        include: ["packages/*/tests/**/*.test.ts"],
        environment: "node"
    }
});
