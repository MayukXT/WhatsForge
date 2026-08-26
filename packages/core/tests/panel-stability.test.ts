import { describe, expect, it } from "vitest";
import { PANEL_CSS } from "../src/ui/panel/styles";

describe("panel navigation geometry", () => {
    it("keeps category navigation from flex-shrinking", () => {
        expect(PANEL_CSS).toContain("flex: 0 0 288px;");
        expect(PANEL_CSS).toContain("width: 288px;");
        expect(PANEL_CSS).toContain("width: 248px;");
        expect(PANEL_CSS).toContain("width: 224px;");
        expect(PANEL_CSS).not.toContain("flex: 0 1 288px;");
    });
});
