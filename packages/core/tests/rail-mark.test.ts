/**
 * The rail mark, and the installer's copy of it.
 *
 * Both bugs this file guards against shipped: the mark was drawn in the full
 * 500-unit box so it measured smaller than its neighbours, and the installer's
 * "look for this icon" mock held its own hand-typed path data that had degraded
 * into 15,000 characters of repeated arc segments and rendered as a blob.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mockSvg, railMark } from "../../../scripts/sync-rail-mark.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const iconsSource = readFileSync(resolve(root, "packages/core/src/ui/icons.ts"), "utf8");
const installerHtml = readFileSync(resolve(root, "packages/loader/src/ui/index.html"), "utf8");

/** Ink extents of the whole mark, measured with getBBox() on the live client. */
const INK = { x: 56, y: 32.6, width: 401.4, height: 444.7 };
/** WhatsApp's own rail glyphs on the same build: a 24px box holding 21.2 x 16 ink. */
const NEIGHBOUR = { box: 24, inkWidth: 21.2, inkHeight: 16 };

function railViewBox(): [number, number, number, number] {
    const raw = iconsSource.match(/RAIL_VIEWBOX = "([^"]+)"/)?.[1];
    expect(raw, "RAIL_VIEWBOX must exist in icons.ts").toBeTruthy();
    const parts = raw!.trim().split(/\s+/).map(Number);
    expect(parts).toHaveLength(4);
    return parts as [number, number, number, number];
}

function railSize(): number {
    const raw = iconsSource.match(/const size = props\?\.size \?\? (\d+);[\s\S]*?wf-rail-icon/)?.[1];
    expect(raw, "ForgeMark must have a default size").toBeTruthy();
    return Number(raw);
}

describe("rail mark geometry", () => {
    it("crops to the artwork instead of drawing the empty 500-unit box", () => {
        const [x, y, width, height] = railViewBox();
        expect(width).toBeLessThan(500);
        expect(height).toBeLessThan(500);
        // The box has to contain the ink, or the mark gets clipped.
        expect(x).toBeLessThanOrEqual(INK.x);
        expect(y).toBeLessThanOrEqual(INK.y);
        expect(x + width).toBeGreaterThanOrEqual(INK.x + INK.width);
        expect(y + height).toBeGreaterThanOrEqual(INK.y + INK.height);
    });

    it("renders no smaller than WhatsApp's own glyphs", () => {
        const [, , vbWidth, vbHeight] = railViewBox();
        const size = railSize();
        // What the browser does with preserveAspectRatio="xMidYMid meet".
        const scale = Math.min(size / vbWidth, size / vbHeight);
        const inkWidth = INK.width * scale;
        const inkHeight = INK.height * scale;

        expect(inkWidth).toBeGreaterThanOrEqual(NEIGHBOUR.inkWidth);
        expect(inkHeight).toBeGreaterThanOrEqual(NEIGHBOUR.inkHeight);
        // And not so large it overflows the 40px slot it sits in.
        expect(size).toBeLessThanOrEqual(32);
    });

    it("stays within a couple of pixels of its neighbours' box", () => {
        expect(Math.abs(railSize() - NEIGHBOUR.box)).toBeLessThanOrEqual(2);
    });
});

describe("installer rail mock", () => {
    it("matches the mark core actually renders", () => {
        // If this fails: node scripts/sync-rail-mark.mjs
        expect(installerHtml).toContain(mockSvg());
    });

    it("carries real path data, not a degraded copy", () => {
        const { gear, flame, handset } = railMark();
        for (const [name, path] of Object.entries({ gear, flame, handset })) {
            expect(installerHtml, `${name} path`).toContain(path);
            // The corrupt path was ~15k chars of near-identical repeated arcs. Real
            // ones are a few thousand and have no long self-repeating run.
            expect(path.length, `${name} length`).toBeLessThan(9000);
        }
    });

    it("uses the same viewBox as the rail", () => {
        expect(installerHtml).toContain(`viewBox="${railMark().viewBox}"`);
        expect(railMark().viewBox).toBe(railViewBox().join(" ").replace(/\.0\b/g, ""));
    });
});
