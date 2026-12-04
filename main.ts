import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// --- PNG ENCODER ---

const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c;
}

function crc32(buf: Buffer | Uint8Array): number {
    let crc = -1;
    for (let i = 0; i < buf.length; i++) {
        crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ -1) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
    const len = data.length;
    const res = new Uint8Array(4 + 4 + len + 4);
    const view = new DataView(res.buffer);
    view.setUint32(0, len);
    const typeBuf = Buffer.from(type);
    res.set(typeBuf, 4);
    res.set(data, 8);
    const crc = crc32(res.subarray(4, 8 + len));
    view.setUint32(8 + len, crc);
    return res;
}

function encodePNG(width: number, height: number, pixels: Uint8Array): Uint8Array {
    const signature = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    
    const ihdrData = new Uint8Array(13);
    const ihdrView = new DataView(ihdrData.buffer);
    ihdrView.setUint32(0, width);
    ihdrView.setUint32(4, height);
    ihdrData[8] = 8; // bit depth
    ihdrData[9] = 2; // color type (RGB)
    ihdrData[10] = 0; // compression
    ihdrData[11] = 0; // filter
    ihdrData[12] = 0; // interlace
    
    const ihdr = makeChunk('IHDR', ihdrData);
    
    // IDAT - one filter byte 0 per scanline
    const scanlineSize = width * 3 + 1;
    const rawData = new Uint8Array(height * scanlineSize);
    for (let y = 0; y < height; y++) {
        rawData[y * scanlineSize] = 0; // filter 0
        rawData.set(pixels.subarray(y * width * 3, (y + 1) * width * 3), y * scanlineSize + 1);
    }
    
    const idat = makeChunk('IDAT', deflateSync(rawData));
    const iend = makeChunk('IEND', new Uint8Array(0));
    
    const totalLength = signature.length + ihdr.length + idat.length + iend.length;
    const res = new Uint8Array(totalLength);
    let offset = 0;
    res.set(signature, offset); offset += signature.length;
    res.set(ihdr, offset); offset += ihdr.length;
    res.set(idat, offset); offset += idat.length;
    res.set(iend, offset); offset += iend.length;
    return res;
}

// --- CANVAS & DRAWING ---

type Color = [number, number, number];

class Canvas {
    width: number;
    height: number;
    pixels: Uint8Array;

    constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.pixels = new Uint8Array(width * height * 3);
    }

    setPixel(x: number, y: number, color: Color) {
        x = Math.floor(x);
        y = Math.floor(y);
        if (x < 0 || x >= this.width || y < 0 || y >= this.height) return;
        const idx = (y * this.width + x) * 3;
        this.pixels[idx] = color[0];
        this.pixels[idx + 1] = color[1];
        this.pixels[idx + 2] = color[2];
    }

    fillRect(x: number, y: number, w: number, h: number, color: Color) {
        const x1 = Math.max(0, Math.floor(x));
        const y1 = Math.max(0, Math.floor(y));
        const x2 = Math.min(this.width, Math.floor(x + w));
        const y2 = Math.min(this.height, Math.floor(y + h));
        for (let py = y1; py < y2; py++) {
            for (let px = x1; px < x2; px++) {
                this.setPixel(px, py, color);
            }
        }
    }

    fillCircle(cx: number, cy: number, radius: number, color: Color) {
        const r2 = radius * radius;
        const x1 = Math.max(0, Math.floor(cx - radius));
        const y1 = Math.max(0, Math.floor(cy - radius));
        const x2 = Math.min(this.width, Math.ceil(cx + radius));
        const y2 = Math.min(this.height, Math.ceil(cy + radius));
        for (let y = y1; y < y2; y++) {
            for (let x = x1; x < x2; x++) {
                const dx = x - cx;
                const dy = y - cy;
                if (dx * dx + dy * dy <= r2) {
                    this.setPixel(x, y, color);
                }
            }
        }
    }

    ring(cx: number, cy: number, radius: number, thickness: number, color: Color) {
        const rInner = radius - thickness / 2;
        const rOuter = radius + thickness / 2;
        const ri2 = rInner * rInner;
        const ro2 = rOuter * rOuter;
        const x1 = Math.max(0, Math.floor(cx - rOuter));
        const y1 = Math.max(0, Math.floor(cy - rOuter));
        const x2 = Math.min(this.width, Math.ceil(cx + rOuter));
        const y2 = Math.min(this.height, Math.ceil(cy + rOuter));
        for (let y = y1; y < y2; y++) {
            for (let x = x1; x < x2; x++) {
                const dx = x - cx;
                const dy = y - cy;
                const dist2 = dx * dx + dy * dy;
                if (dist2 <= ro2 && dist2 >= ri2) {
                    this.setPixel(x, y, color);
                }
            }
        }
    }

    drawLineThick(x1: number, y1: number, x2: number, y2: number, thickness: number, color: Color) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist === 0) {
            this.fillCircle(x1, y1, thickness / 2, color);
            return;
        }
        const steps = Math.ceil(dist);
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            this.fillCircle(x1 + dx * t, y1 + dy * t, thickness / 2, color);
        }
    }

    fillTriangle(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, color: Color) {
        const minX = Math.max(0, Math.floor(Math.min(x1, x2, x3)));
        const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x1, x2, x3)));
        const minY = Math.max(0, Math.floor(Math.min(y1, y2, y3)));
        const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y1, y2, y3)));

        const area = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);

        for (let y = minY; y <= maxY; y++) {
            for (let x = minX; x <= maxX; x++) {
                const w1 = ((y2 - y3) * (x - x3) + (x3 - x2) * (y - y3)) / area;
                const w2 = ((y3 - y1) * (x - x3) + (x1 - x3) * (y - y3)) / area;
                const w3 = 1 - w1 - w2;
                if (w1 >= 0 && w2 >= 0 && w3 >= 0) {
                    this.setPixel(x, y, color);
                }
            }
        }
    }
}

function blend(c1: Color, c2: Color, t: number): Color {
    return [
        Math.round(c1[0] * (1 - t) + c2[0] * t),
        Math.round(c1[1] * (1 - t) + c2[1] * t),
        Math.round(c1[2] * (1 - t) + c2[2] * t)
    ];
}

// --- FONT ---

const FONT_DATA: Record<string, string[]> = {
    'A': [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    'B': ["####.", "#...#", "####.", "#...#", "#...#", "#...#", "####."],
    'C': [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
    'D': ["###..", "#..#.", "#...#", "#...#", "#...#", "#..#.", "###.."],
    'E': ["#####", "#....", "####.", "#....", "#....", "#....", "#####"],
    'F': ["#####", "#....", "####.", "#....", "#....", "#....", "#...."],
    'G': [".####", "#....", "#.###", "#...#", "#...#", "#...#", ".###."],
    'H': ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    'I': [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
    'J': ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
    'K': ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
    'L': ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
    'M': ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#", "#...#"],
    'N': ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
    'O': [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    'P': ["####.", "#...#", "####.", "#....", "#....", "#....", "#...."],
    'Q': [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
    'R': ["####.", "#...#", "####.", "#.#..", "#..#.", "#...#", "#...#"],
    'S': [".####", "#....", ".###.", "....#", "....#", "....#", "####."],
    'T': ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
    'U': ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    'V': ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
    'W': ["#...#", "#...#", "#...#", "#...#", "#.#.#", "##.##", "#...#"],
    'X': ["#...#", "#...#", ".#.#.", "..#..", ".#.#.", "#...#", "#...#"],
    'Y': ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
    'Z': ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
    '0': [".###.", "#..##", "#.#.#", "##..#", "#...#", "#...#", ".###."],
    '1': ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
    '2': [".###.", "#...#", "....#", "..##.", ".#...", "#....", "#####"],
    '3': ["####.", "....#", "...#.", "..##.", "....#", "####.", "####."],
    '4': ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
    '5': ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
    '6': [".####", "#....", "####.", "#...#", "#...#", "#...#", ".###."],
    '7': ["#####", "....#", "...#.", "..#..", ".#...", ".#...", ".#..."],
    '8': [".###.", "#...#", ".###.", "#...#", "#...#", "#...#", ".###."],
    '9': [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
    ' ': [".....", ".....", ".....", ".....", ".....", ".....", "....."],
    '.': [".....", ".....", ".....", ".....", ".....", ".....", ".#..."],
    ',': [".....", ".....", ".....", ".....", ".....", ".#...", "#...."],
    ':': [".....", ".#...", ".....", ".....", ".....", ".#...", "....."],
    ';': [".....", ".#...", ".....", ".....", ".....", ".#...", "#...."],
    '\'': ["..#..", ".#...", ".....", ".....", ".....", ".....", "....."],
    '-': [".....", ".....", ".....", ".###.", ".....", ".....", "....."],
    '+': [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
    '%': ["#...#", "...#.", "..#..", ".#...", "#...#", ".....", "....."],
    '$': [".#...", "#####", "#.#..", ".###.", "..#.#", "#####", "..#.."],
    '(': ["..#..", ".#...", "#....", "#....", "#....", ".#...", "..#.."],
    ')': ["#....", ".#...", "..#..", "..#..", "..#..", ".#...", "#...."],
    '!': ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
    '?': [".###.", "#...#", "....#", "...#.", "..#..", ".....", "..#.."],
    '/': ["....#", "...#.", "..#..", ".#...", "#....", ".....", "....."],
    '&': [".###.", "#...#", ".###.", "#.#.#", "#...#", "#..##", ".##.#"],
    '·': [".....", ".....", ".....", ".###.", ".###.", ".....", "....."],
};

function drawText(canvas: Canvas, x: number, y: number, text: string, scale: number, color: Color) {
    const chars = text.toUpperCase().split('');
    let curX = x;
    for (const char of chars) {
        const glyph = FONT_DATA[char] || FONT_DATA['?'];
        for (let row = 0; row < 7; row++) {
            for (let col = 0; col < 5; col++) {
                if (glyph[row][col] === '#') {
                    canvas.fillRect(curX + col * scale, y + row * scale, scale, scale, color);
                }
            }
        }
        curX += 6 * scale;
    }
}

function measureText(text: string, scale: number): number {
    return text.length * 6 * scale - (text.length > 0 ? scale : 0);
}

function drawTextWrapped(canvas: Canvas, x: number, y: number, text: string, scale: number, color: Color, maxWidth: number, lineHeight: number): number {
    const words = text.split(' ');
    let curX = x;
    let curY = y;
    let line = "";
    
    for (const word of words) {
        const testLine = line + (line === "" ? "" : " ") + word;
        const width = measureText(testLine, scale);
        if (width > maxWidth && line !== "") {
            drawText(canvas, x, curY, line, scale, color);
            line = word;
            curY += lineHeight;
        } else {
            line = testLine;
        }
    }
    if (line !== "") {
        drawText(canvas, x, curY, line, scale, color);
        curY += lineHeight;
    }
    return curY;
}

// --- NEWSPAPER ---
const PAPER: Color = [247, 243, 233];
const INK: Color = [25, 25, 36];
const RED: Color = [179, 49, 42];
const BLUE: Color = [36, 86, 166];
const GOLD: Color = [201, 147, 10];
const GRAY: Color = [74, 74, 82];

const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outputDir, { recursive: true });

const canvas = new Canvas(1024, 1024);
canvas.fillRect(0, 0, 1024, 1024, PAPER);

// 1. MASTHEAD
canvas.drawLineThick(28, 20, 996, 20, 2, INK);
canvas.drawLineThick(28, 27, 996, 27, 1, INK);
drawText(canvas, 96, 42, "THE WORLD IN ONE PICTURE", 6, INK);
canvas.fillRect(28, 98, 968, 46, RED);
drawText(canvas, 122, 103, "THURSDAY · 3 DECEMBER 2026", 5, PAPER);
canvas.drawLineThick(28, 158, 996, 158, 1, INK);

// 2. LEAD PANEL
// border
canvas.drawLineThick(28, 170, 996, 170, 1, INK);
canvas.drawLineThick(28, 372, 996, 372, 1, INK);
canvas.drawLineThick(28, 170, 28, 372, 1, INK);
canvas.drawLineThick(996, 170, 996, 372, 1, INK);

drawText(canvas, 48, 186, "LEAD STORY · STRAIT OF HORMUZ", 3, RED);
drawText(canvas, 48, 214, "TANKER EXPLODES IN THE", 6, INK);
drawText(canvas, 48, 268, "STRAIT OF HORMUZ", 6, INK);
drawText(canvas, 48, 326, "IRGC SAYS THE SHIP HIT A SEA MINE LEAVING", 3, GRAY);
drawText(canvas, 48, 350, "THE STRAIT UNDER US ESCORT · OIL FEARS RISE", 3, GRAY);

// tanker icon
const tx = 848, ty = 240;
// hull (trapezoid)
canvas.fillTriangle(856, 268, 972, 268, 856, 300, INK);
canvas.fillTriangle(972, 268, 856, 300, 972, 300, INK);
// deckhouse
canvas.fillRect(865, 240, 60, 28, INK);
// funnel
canvas.fillRect(880, 230, 20, 10, INK);
// wavy lines
canvas.drawLineThick(856, 306, 972, 306, 1, GRAY);
canvas.drawLineThick(856, 318, 972, 318, 1, GRAY);
canvas.drawLineThick(856, 330, 972, 330, 1, GRAY);
// starburst
canvas.drawLineThick(848, 262, 858, 262, 1, RED);
canvas.drawLineThick(853, 257, 853, 267, 1, RED);

// 3. SIX PANELS
const drawPanel = (x: number, y: number, tag: string, color: Color, headline: string[], summary: string[], iconType: string) => {
    // border
    canvas.drawLineThick(x, y, x + 472, y, 1, color);
    canvas.drawLineThick(x, y + 188, x + 472, y + 188, 1, color);
    canvas.drawLineThick(x, y, x, y + 188, 1, color);
    canvas.drawLineThick(x + 472, y, x + 472, y + 188, 1, color);
    
    drawText(canvas, x + 18, y + 14, tag, 3, color);
    drawText(canvas, x + 18, y + 42, headline[0], 4, INK);
    drawText(canvas, x + 18, y + 80, headline[1], 4, INK);
    drawText(canvas, x + 18, y + 118, summary[0], 3, GRAY);
    drawText(canvas, x + 18, y + 142, summary[1], 3, GRAY);
    drawText(canvas, x + 18, y + 166, summary[2], 3, GRAY);
    
    // icon area x+panel_width-48
    const ix = x + 472 - 48;
    const iy = y + 10;
    if (iconType === 'city') {
        canvas.fillRect(ix, iy+10, 8, 20, INK);
        canvas.fillRect(ix+10, iy+5, 8, 25, INK);
        canvas.fillRect(ix+20, iy+15, 8, 15, INK);
        canvas.fillTriangle(ix+5, iy+10, ix+15, iy, ix+25, iy+10, RED);
    } else if (iconType === 'coin') {
        canvas.ring(ix+15, iy+15, 15, 3, GOLD);
        canvas.drawLineThick(ix, iy+25, ix+30, iy+5, 2, INK);
    } else if (iconType === 'folder') {
        canvas.fillRect(ix, iy+5, 30, 20, INK);
        canvas.fillRect(ix+5, iy+15, 10, 5, RED);
    } else if (iconType === 'chip') {
        canvas.fillRect(ix, iy, 20, 20, BLUE);
        canvas.fillRect(ix-2, iy+2, 2, 4, INK); canvas.fillRect(ix-2, iy+8, 2, 4, INK); canvas.fillRect(ix-2, iy+14, 2, 4, INK);
        canvas.fillRect(ix+20, iy+2, 2, 4, INK); canvas.fillRect(ix+20, iy+8, 2, 4, INK); canvas.fillRect(ix+20, iy+14, 2, 4, INK);
    } else if (iconType === 'mtn') {
        canvas.fillTriangle(ix, iy+30, ix+15, iy, ix+30, iy+30, GRAY);
        canvas.fillTriangle(ix+10, iy+30, ix+25, iy+5, ix+40, iy+30, GRAY);
        canvas.drawLineThick(ix, iy+30, ix+40, iy+30, 2, BLUE);
    } else if (iconType === 'sun') {
        canvas.fillCircle(ix+15, iy+15, 10, GOLD);
        // rays... simpler
    }
};

const P_X = [28, 524];
const P_Y = [388, 584, 780];
drawPanel(P_X[0], P_Y[0], "UKRAINE", BLUE, ["RUSSIAN STRIKES", "KILL 25 IN UKRAINE"], ["GERMAN EMBASSY IN KYIV", "DAMAGED · BERLIN SUMMONS", "RUSSIA'S AMBASSADOR"], "city");
drawPanel(P_X[1], P_Y[0], "MARKETS", GOLD, ["BITCOIN DOWN 14%", "TO A TWO-YEAR LOW"], ["US WARNS AI IS BREAKING", "ENCRYPTION · BTC NEAR", "$52,000 · GOLD $3,800"], "coin");
drawPanel(P_X[0], P_Y[1], "WASHINGTON", RED, ["SENATE VOTES TO", "OPEN EPSTEIN FILES"], ["UNANIMOUS VOTE SENDS THE", "RELEASE BILL TO TRUMP", "ENDING YEARS OF SECRECY"], "folder");
drawPanel(P_X[1], P_Y[1], "TECH", BLUE, ["NVIDIA CHIEF FACES", "THE SENATE"], ["HUANG TESTIFIES ON AI", "CHIPS AND CHINA - SHARES", "SLIP BEFORE THE HEARING"], "chip");
drawPanel(P_X[0], P_Y[2], "ASIA", RED, ["NEPAL DECLARES", "4,000 MISSING DEAD"], ["AUGUST FLOOD TOLL CLIMBS", "TO 5,366 AS THE MISSING", "ARE DECLARED DEAD"], "mtn");
drawPanel(P_X[1], P_Y[2], "CLIMATE", GOLD, ["STRONGEST EL NINO", "ON RECORD"], ["WMO: THE RECORD EL NINO", "RUNS INTO 2027 · GAZA", "TENTS FLOODED BY STORMS"], "sun");

// 4. TICKER
canvas.fillRect(0, 974, 1024, 50, INK);
drawText(canvas, 28, 979, "RIYADH: MISSILE DEBRIS INJURES 4 · UKRAINE HITS", 3, PAPER);
drawText(canvas, 28, 1000, "TATARSTAN REFINERY · SALESFORCE -9% · OIL -2%", 3, PAPER);

// Self-check
const check = (text: string, scale: number, maxWidth: number, label: string) => {
    if (measureText(text, scale) > maxWidth) console.error(`WARNING: ${label} exceeds width!`);
};
check("THE WORLD IN ONE PICTURE", 6, 996 - 28, "Masthead");
check("THURSDAY · 3 DECEMBER 2026", 5, 996 - 28, "Date Band");
check("LEAD STORY · STRAIT OF HORMUZ", 3, 996 - 28, "Kicker");
check("TANKER EXPLODES IN THE", 6, 996 - 48, "Headline L1");
check("STRAIT OF HORMUZ", 6, 996 - 48, "Headline L2");
check("RIYADH: MISSILE DEBRIS INJURES 4 · UKRAINE HITS", 3, 996 - 28, "Ticker L1");
check("TATARSTAN REFINERY · SALESFORCE -9% · OIL -2%", 3, 996 - 28, "Ticker L2");

// Write PNG
const pngData = encodePNG(1024, 1024, canvas.pixels);
const outputPath = join(outputDir, 'entry.png');
writeFileSync(outputPath, pngData);

console.log(`Generated: ${outputPath}`);
console.log(`File size: ${pngData.length} bytes`);

