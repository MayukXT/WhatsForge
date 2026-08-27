// Builds the WhatsForge icon pack from assets/logo/WhatsForge-Logo.png.
//
//   node scripts/make-icons.mjs
//
// Two awkward things about the source art, both handled here:
//
// 1. It is a *checkerboard screenshot*, not a transparent PNG — colour type 2,
//    no alpha channel, with the fake transparency grid baked into the pixels.
//    So the alpha has to be reconstructed: flood the light, desaturated pixels
//    starting from the border. Filling from the outside is what protects the
//    white handset inside the flame, which is the same colour as the grid but
//    is enclosed by green and therefore unreachable.
// 2. The logo occupies about two thirds of the canvas. Cropping to the content
//    box before downscaling is the single biggest legibility win at 16-24px.
//
// No image dependencies on purpose: zlib is in Node, and the rest is a few
// hundred lines that we control the quality of. GDI+ would give us a blurrier
// downscale and a PowerShell escaping problem.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "assets/logo/WhatsForge-Logo.png");
const outDir = join(root, "assets/icons");

/** Sizes that go in the .ico. Windows picks per surface; 20 and 24 are the tray. */
const ICO_SIZES = [16, 20, 24, 32, 48, 64, 128, 256];
/** Standalone PNGs: the ico set plus larger ones for docs and the installer UI. */
const PNG_SIZES = [...ICO_SIZES, 512];
/** Raw RGBA for tao/tray-icon, which take pixels rather than a file. */
const RGBA_SIZES = [32, 64];

// ---------------------------------------------------------------- PNG decode

function chunks(buf) {
    if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
    const out = [];
    let off = 8;
    while (off < buf.length) {
        const len = buf.readUInt32BE(off);
        const type = buf.subarray(off + 4, off + 8).toString("latin1");
        out.push({ type, data: buf.subarray(off + 8, off + 8 + len) });
        off += 12 + len;
        if (type === "IEND") break;
    }
    return out;
}

/** Returns { width, height, rgba } with rgba as 4 bytes per pixel. */
function decodePng(buf) {
    const parts = chunks(buf);
    const ihdr = parts.find(c => c.type === "IHDR");
    if (!ihdr) throw new Error("PNG has no IHDR");

    const width = ihdr.data.readUInt32BE(0);
    const height = ihdr.data.readUInt32BE(4);
    const depth = ihdr.data[8];
    const colour = ihdr.data[9];
    const interlace = ihdr.data[12];

    if (depth !== 8) throw new Error(`only 8-bit PNGs supported, got ${depth}`);
    if (interlace !== 0) throw new Error("interlaced PNGs not supported");
    const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colour];
    if (!channels) throw new Error(`unsupported colour type ${colour}`);

    const raw = inflateSync(Buffer.concat(parts.filter(c => c.type === "IDAT").map(c => c.data)));

    const stride = width * channels;
    const lines = Buffer.alloc(height * stride);
    let pos = 0;
    for (let y = 0; y < height; y++) {
        const filter = raw[pos++];
        const line = raw.subarray(pos, pos + stride);
        pos += stride;
        const cur = lines.subarray(y * stride, (y + 1) * stride);
        const prev = y > 0 ? lines.subarray((y - 1) * stride, y * stride) : null;
        unfilter(filter, line, cur, prev, channels);
    }

    // Widen to RGBA whatever came in, so everything downstream has one shape.
    const rgba = Buffer.alloc(width * height * 4);
    for (let i = 0, n = width * height; i < n; i++) {
        const s = i * channels;
        const d = i * 4;
        if (channels === 1) {
            rgba[d] = rgba[d + 1] = rgba[d + 2] = lines[s];
            rgba[d + 3] = 255;
        } else if (channels === 2) {
            rgba[d] = rgba[d + 1] = rgba[d + 2] = lines[s];
            rgba[d + 3] = lines[s + 1];
        } else if (channels === 3) {
            rgba[d] = lines[s];
            rgba[d + 1] = lines[s + 1];
            rgba[d + 2] = lines[s + 2];
            rgba[d + 3] = 255;
        } else {
            lines.copy(rgba, d, s, s + 4);
        }
    }
    return { width, height, rgba };
}

function unfilter(type, line, cur, prev, bpp) {
    const len = line.length;
    for (let i = 0; i < len; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev ? prev[i] : 0;
        const c = prev && i >= bpp ? prev[i - bpp] : 0;
        let value = line[i];
        switch (type) {
            case 0:
                break;
            case 1:
                value += a;
                break;
            case 2:
                value += b;
                break;
            case 3:
                value += (a + b) >> 1;
                break;
            case 4: {
                const p = a + b - c;
                const pa = Math.abs(p - a);
                const pb = Math.abs(p - b);
                const pc = Math.abs(p - c);
                value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
                break;
            }
            default:
                throw new Error(`unknown PNG filter ${type}`);
        }
        cur[i] = value & 0xff;
    }
}

// ---------------------------------------------------------------- PNG encode

const CRC = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c;
    }
    return table;
})();

function crc32(buf) {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
}

function chunk(type, data) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
}

function encodePng({ width, height, rgba }) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6; // RGBA
    const stride = width * 4;
    const raw = Buffer.alloc(height * (stride + 1));
    for (let y = 0; y < height; y++) {
        raw[y * (stride + 1)] = 0; // no per-line filter; these are tiny
        rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr),
        chunk("IDAT", deflateSync(raw, { level: 9 })),
        chunk("IEND", Buffer.alloc(0))
    ]);
}

// ------------------------------------------------------------- alpha rebuild

/**
 * A pixel belongs to the fake transparency grid if it is light and almost
 * colourless. The grid is #ffffff / #f8f8f8; the logo's lightest real pixels
 * are the white handset and a thin white flame outline, both of which we only
 * reach if they touch the border — and they do not.
 */
function isGrid(rgba, i) {
    const r = rgba[i];
    const g = rgba[i + 1];
    const b = rgba[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    return max >= 232 && max - min <= 14;
}

function stripGrid({ width, height, rgba }) {
    const out = Buffer.from(rgba);
    const seen = new Uint8Array(width * height);
    const queue = new Int32Array(width * height);
    let head = 0;
    let tail = 0;

    const push = (x, y) => {
        if (x < 0 || y < 0 || x >= width || y >= height) return;
        const p = y * width + x;
        if (seen[p]) return;
        if (!isGrid(rgba, p * 4)) return;
        seen[p] = 1;
        queue[tail++] = p;
    };

    for (let x = 0; x < width; x++) {
        push(x, 0);
        push(x, height - 1);
    }
    for (let y = 0; y < height; y++) {
        push(0, y);
        push(width - 1, y);
    }

    while (head < tail) {
        const p = queue[head++];
        const x = p % width;
        const y = (p - x) / width;
        out[p * 4 + 3] = 0;
        push(x - 1, y);
        push(x + 1, y);
        push(x, y - 1);
        push(x, y + 1);
    }

    let cleared = 0;
    for (let i = 3; i < out.length; i += 4) if (out[i] === 0) cleared++;
    return { width, height, rgba: out, cleared };
}

/** Tight content box, edge-to-edge for maximum legibility and OS icon parity. */
function cropSquare({ width, height, rgba }, marginRatio = 0.0) {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (rgba[(y * width + x) * 4 + 3] < 8) continue;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    if (maxX < 0) throw new Error("every pixel came out transparent — check isGrid()");

    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const side = Math.max(w, h);
    const margin = Math.round(side * marginRatio);
    const box = side + margin * 2;
    const originX = minX - Math.round((box - w) / 2);
    const originY = minY - Math.round((box - h) / 2);

    const out = Buffer.alloc(box * box * 4);
    for (let y = 0; y < box; y++) {
        const sy = originY + y;
        if (sy < 0 || sy >= height) continue;
        for (let x = 0; x < box; x++) {
            const sx = originX + x;
            if (sx < 0 || sx >= width) continue;
            rgba.copy(out, (y * box + x) * 4, (sy * width + sx) * 4, (sy * width + sx) * 4 + 4);
        }
    }
    return { width: box, height: box, rgba: out, content: { w, h } };
}

// ------------------------------------------------------------------- resample

function lanczos3(x) {
    if (x === 0) return 1;
    const a = Math.abs(x);
    if (a >= 3) return 0;
    const px = Math.PI * a;
    return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
}

/** Mitchell-Netravali. Softer than Lanczos and, crucially, no ringing halo. */
function mitchell(x) {
    const a = Math.abs(x) * 2;
    const b = 1 / 3;
    const c = 1 / 3;
    if (a < 1) {
        return ((12 - 9 * b - 6 * c) * a * a * a + (-18 + 12 * b + 6 * c) * a * a + (6 - 2 * b)) / 6;
    }
    if (a < 2) {
        return (
            ((-b - 6 * c) * a * a * a +
                (6 * b + 30 * c) * a * a +
                (-12 * b - 48 * c) * a +
                (8 * b + 24 * c)) /
            6
        );
    }
    return 0;
}

/**
 * Separable resample on premultiplied alpha — without premultiplying, the
 * colour of fully transparent pixels bleeds into the edge and a dark logo on
 * transparent gets a grey halo.
 *
 * Lanczos is sharper and right for the big sizes. At 32px and below its
 * overshoot shows up as a visible light rim against the charcoal gear, so those
 * use Mitchell instead.
 */
function resize(src, size) {
    const kernel = size >= 64 ? lanczos3 : mitchell;
    const radius = size >= 64 ? 3 : 2;

    const pre = new Float32Array(src.width * src.height * 4);
    for (let i = 0; i < src.width * src.height; i++) {
        const a = src.rgba[i * 4 + 3] / 255;
        pre[i * 4] = src.rgba[i * 4] * a;
        pre[i * 4 + 1] = src.rgba[i * 4 + 1] * a;
        pre[i * 4 + 2] = src.rgba[i * 4 + 2] * a;
        pre[i * 4 + 3] = src.rgba[i * 4 + 3];
    }

    const pass = (input, inW, inH, outW) => {
        const out = new Float32Array(outW * inH * 4);
        const scale = inW / outW;
        // Support widens with the downscale factor, which is what makes this an
        // area average rather than point sampling every Nth pixel.
        const support = Math.max(radius, radius * scale);
        for (let x = 0; x < outW; x++) {
            const centre = (x + 0.5) * scale - 0.5;
            const from = Math.max(0, Math.ceil(centre - support));
            const to = Math.min(inW - 1, Math.floor(centre + support));
            const weights = [];
            let total = 0;
            for (let s = from; s <= to; s++) {
                const w = kernel((s - centre) / Math.max(1, scale));
                weights.push(w);
                total += w;
            }
            if (total === 0) continue;
            for (let y = 0; y < inH; y++) {
                let r = 0;
                let g = 0;
                let b = 0;
                let a = 0;
                for (let s = from; s <= to; s++) {
                    const w = weights[s - from] / total;
                    const p = (y * inW + s) * 4;
                    r += input[p] * w;
                    g += input[p + 1] * w;
                    b += input[p + 2] * w;
                    a += input[p + 3] * w;
                }
                const d = (y * outW + x) * 4;
                out[d] = r;
                out[d + 1] = g;
                out[d + 2] = b;
                out[d + 3] = a;
            }
        }
        return out;
    };

    const transpose = (input, w, h) => {
        const out = new Float32Array(input.length);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const s = (y * w + x) * 4;
                const d = (x * h + y) * 4;
                out[d] = input[s];
                out[d + 1] = input[s + 1];
                out[d + 2] = input[s + 2];
                out[d + 3] = input[s + 3];
            }
        }
        return out;
    };

    let work = pass(pre, src.width, src.height, size);
    work = transpose(work, size, src.height);
    work = pass(work, src.height, size, size);
    work = transpose(work, size, size);

    const rgba = Buffer.alloc(size * size * 4);
    for (let i = 0; i < size * size; i++) {
        const a = Math.min(255, Math.max(0, Math.round(work[i * 4 + 3])));
        rgba[i * 4 + 3] = a;
        if (a === 0) continue;
        const scale = 255 / a;
        for (let c = 0; c < 3; c++) {
            rgba[i * 4 + c] = Math.min(255, Math.max(0, Math.round(work[i * 4 + c] * scale)));
        }
    }
    return { width: size, height: size, rgba };
}

// ---------------------------------------------------------------------- .ico

/**
 * 32-bit bottom-up DIB with the 1bpp AND mask an ICONDIR entry still expects.
 * Used for 64px and below: PNG-in-ico is legal since Vista but a DIB is what
 * every shell surface has always read correctly, and at these sizes it is small.
 */
function dibEntry({ width, height, rgba }) {
    const header = Buffer.alloc(40);
    header.writeUInt32LE(40, 0);
    header.writeInt32LE(width, 4);
    header.writeInt32LE(height * 2, 8); // colour rows + mask rows
    header.writeUInt16LE(1, 12);
    header.writeUInt16LE(32, 14);
    header.writeUInt32LE(width * height * 4, 20);

    const pixels = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
        const sy = height - 1 - y; // DIBs are bottom-up
        for (let x = 0; x < width; x++) {
            const s = (sy * width + x) * 4;
            const d = (y * width + x) * 4;
            pixels[d] = rgba[s + 2]; // BGRA
            pixels[d + 1] = rgba[s + 1];
            pixels[d + 2] = rgba[s];
            pixels[d + 3] = rgba[s + 3];
        }
    }

    const maskStride = Math.ceil(width / 32) * 4;
    const mask = Buffer.alloc(maskStride * height); // all zero = all opaque
    return Buffer.concat([header, pixels, mask]);
}

function buildIco(images) {
    const entries = images.map(img => ({
        size: img.width,
        // 256 needs PNG compression to stay a sane size; below that, DIB.
        data: img.width >= 128 ? encodePng(img) : dibEntry(img)
    }));

    const dir = Buffer.alloc(6 + entries.length * 16);
    dir.writeUInt16LE(0, 0);
    dir.writeUInt16LE(1, 2); // 1 = icon
    dir.writeUInt16LE(entries.length, 4);

    let offset = dir.length;
    entries.forEach((entry, i) => {
        const at = 6 + i * 16;
        dir[at] = entry.size >= 256 ? 0 : entry.size; // 0 means 256
        dir[at + 1] = entry.size >= 256 ? 0 : entry.size;
        dir[at + 2] = 0; // palette size
        dir[at + 3] = 0;
        dir.writeUInt16LE(1, at + 4); // planes
        dir.writeUInt16LE(32, at + 6); // bpp
        dir.writeUInt32LE(entry.data.length, at + 8);
        dir.writeUInt32LE(offset, at + 12);
        offset += entry.data.length;
    });

    return Buffer.concat([dir, ...entries.map(e => e.data)]);
}

// ----------------------------------------------------------------------- main

mkdirSync(outDir, { recursive: true });

const decoded = decodePng(readFileSync(source));
const stripped = stripGrid(decoded);
const cropped = cropSquare(stripped);

const pct = ((stripped.cleared / (decoded.width * decoded.height)) * 100).toFixed(1);
console.log(`source     ${decoded.width}x${decoded.height}, ${pct}% cleared as background grid`);
console.log(`content    ${cropped.content.w}x${cropped.content.h} -> square ${cropped.width}`);

const scaled = new Map();
for (const size of new Set([...PNG_SIZES, ...RGBA_SIZES])) {
    scaled.set(size, resize(cropped, size));
}

for (const size of PNG_SIZES) {
    const file = join(outDir, `whatsforge-${size}.png`);
    writeFileSync(file, encodePng(scaled.get(size)));
}
console.log(`png        ${PNG_SIZES.join(", ")}`);

for (const size of RGBA_SIZES) {
    writeFileSync(join(outDir, `whatsforge-${size}.rgba`), scaled.get(size).rgba);
}
console.log(`rgba       ${RGBA_SIZES.join(", ")} (tao window + tray)`);

const ico = buildIco(ICO_SIZES.map(s => scaled.get(s)));
writeFileSync(join(outDir, "whatsforge.ico"), ico);
console.log(`ico        ${ICO_SIZES.join(", ")} — ${(ico.length / 1024).toFixed(1)}kb`);
