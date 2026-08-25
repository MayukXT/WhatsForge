import { defineConfig } from "vitest/config";

export default defineConfig({
    // The hook engine's whole purpose is what it does when a plugin misbehaves in
    // a shipped build — in a dev build it deliberately re-throws instead — so the
    // suite runs against the production define.
    define: {
        __WF_DEV__: "false"
    },
    test: {
        include: ["packages/*/tests/**/*.test.ts"],
        environment: "node"
    }
});
