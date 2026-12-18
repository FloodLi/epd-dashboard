#!/usr/bin/env node
// 离线字形表生成器（零依赖）：
//   node scripts/gen-glyphs.mjs <font.bdf|font.hex> <charset.txt> <out.ts> [--format=auto|bdf|hex] [--ascent=13] [--small=9pt.bdf]
//
// 输出：
//   CN16  —— key 为 Unicode 码点，16 行 × 2 字节（16×16，行主序，MSB 在左）
//   NUM16 —— ASCII 段（U+0020..U+007E）8×16 数字/字母点阵，16 行 × 1 字节
//   传 --small 时额外输出原生 12px 小字表：
//   CN12  —— 12×14 点阵（每行 2 字节），NUM12 —— ASCII 8×14（每行 1 字节）
// 被裁掉的位丢弃；字符集里找不到的字形打印警告并跳过。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const CELL_WIDTH = 16;
const CELL_HEIGHT = 16;
const CELL_BYTES = (CELL_WIDTH / 8) * CELL_HEIGHT;

function parseArgs(argv) {
  const positional = [];
  const opts = { format: 'auto', ascent: null, small: null };
  for (const arg of argv) {
    if (arg.startsWith('--format=')) opts.format = arg.slice('--format='.length);
    else if (arg.startsWith('--ascent=')) opts.ascent = Number.parseInt(arg.slice('--ascent='.length), 10);
    else if (arg.startsWith('--small=')) opts.small = arg.slice('--small='.length);
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else positional.push(arg);
  }
  return { positional, opts };
}

function usage() {
  return [
    '用法: node scripts/gen-glyphs.mjs <font.bdf|font.hex> <charset.txt> <out.ts> [--format=auto|bdf|hex] [--ascent=13] [--small=9pt.bdf]',
    '  font        文泉驿 16px BDF，或 Unifont .hex（16×16 / 8×16）',
    '  charset.txt 需要的字符（空白忽略，重复字符自动去重）',
    '  out.ts      输出的 TypeScript 模块路径',
    '  --small=   可选：9pt BDF，额外输出原生 12px 小字表 CN12 / NUM12',
  ].join('\n');
}

/** 在 16×16 单元格的 (x, y) 处置位。 */
function setCellBit(cell, x, y) {
  if (x < 0 || y < 0 || x >= CELL_WIDTH || y >= CELL_HEIGHT) return;
  cell[y * 2 + (x >> 3)] |= 1 << (7 - (x & 7));
}

/** 把 BDF 单个字形按基线（baseline = ascent）放进 16×16 单元格。 */
function bdfGlyphToCell(glyph, ascent) {
  const { width, height, xoff, yoff, rows } = glyph;
  const cell = new Uint8Array(CELL_BYTES);
  const rowBytes = Math.ceil(width / 8);
  const top = ascent - (yoff + height);

  for (let gy = 0; gy < height; gy++) {
    const hex = rows[gy] ?? '';
    for (let gx = 0; gx < width; gx++) {
      const byteIndex = gx >> 3;
      if (byteIndex >= rowBytes) continue;
      const pair = hex.slice(byteIndex * 2, byteIndex * 2 + 2);
      if (pair.length < 2) continue;
      const byte = Number.parseInt(pair, 16);
      if (!Number.isFinite(byte)) continue;
      if (byte & (1 << (7 - (gx & 7)))) setCellBit(cell, xoff + gx, top + gy);
    }
  }
  return cell;
}

/** 把 BDF 单个字形按基线放进 8×16 单元格（NUM16，ASCII 段；超出 8px 的部分裁掉）。 */
function bdfGlyphToNum16Cell(glyph, ascent) {
  const { width, height, xoff, yoff, rows } = glyph;
  const cell = new Uint8Array(CELL_HEIGHT);
  const rowBytes = Math.ceil(width / 8);
  const top = ascent - (yoff + height);

  for (let gy = 0; gy < height; gy++) {
    const outY = top + gy;
    if (outY < 0 || outY >= CELL_HEIGHT) continue;
    const hex = rows[gy] ?? '';
    for (let gx = 0; gx < width; gx++) {
      const outX = xoff + gx;
      if (outX < 0 || outX >= 8) continue;
      const byteIndex = gx >> 3;
      if (byteIndex >= rowBytes) continue;
      const pair = hex.slice(byteIndex * 2, byteIndex * 2 + 2);
      if (pair.length < 2) continue;
      const byte = Number.parseInt(pair, 16);
      if (!Number.isFinite(byte)) continue;
      if (byte & (1 << (7 - (gx & 7)))) cell[outY] |= 1 << (7 - outX);
    }
  }
  return cell;
}

export function parseBDF(text, ascentOverride = null) {
  let ascent = 13;
  let sawAscent = false;
  const glyphs = new Map();
  const numGlyphs = new Map();
  let cur = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    if (!cur) {
      if (line.startsWith('FONT_ASCENT ')) {
        const n = Number.parseInt(line.slice('FONT_ASCENT '.length), 10);
        if (Number.isFinite(n)) {
          ascent = n;
          sawAscent = true;
        }
      }
      if (line.startsWith('STARTCHAR')) {
        cur = { encoding: null, width: 0, height: 0, xoff: 0, yoff: 0, rows: [], inBitmap: false };
      }
      continue;
    }

    if (line.startsWith('ENCODING ')) {
      const first = line.slice('ENCODING '.length).trim().split(/\s+/)[0];
      const n = Number.parseInt(first, 10);
      if (Number.isFinite(n)) cur.encoding = n;
    } else if (line.startsWith('BBX ')) {
      const parts = line.slice('BBX '.length).trim().split(/\s+/).map((v) => Number.parseInt(v, 10));
      if (parts.length >= 4 && parts.every(Number.isFinite)) {
        [cur.width, cur.height, cur.xoff, cur.yoff] = parts;
      }
    } else if (line === 'BITMAP') {
      cur.inBitmap = true;
    } else if (line.startsWith('ENDCHAR')) {
      if (cur.encoding !== null && cur.encoding >= 0 && cur.width > 0 && cur.height > 0) {
        glyphs.set(cur.encoding, cur);
      }
      cur = null;
    } else if (cur.inBitmap) {
      cur.rows.push(line);
    }
  }

  if (ascentOverride !== null && Number.isFinite(ascentOverride)) {
    ascent = ascentOverride;
  } else if (!sawAscent) {
    ascent = 13;
  }

  const out = new Map();
  for (const [cp, glyph] of glyphs) {
    out.set(cp, bdfGlyphToCell(glyph, ascent));
    if (cp >= 0x20 && cp <= 0x7e) numGlyphs.set(cp, bdfGlyphToNum16Cell(glyph, ascent));
  }
  return { ascent, glyphs: out, numGlyphs };
}

export function parseUnifontHex(text, ascentOverride = null) {
  const glyphs = new Map();
  const numGlyphs = new Map();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const cp = Number.parseInt(line.slice(0, sep).trim(), 16);
    if (!Number.isFinite(cp)) continue;
    const hex = line.slice(sep + 1).trim().replace(/\s+/g, '');
    // Unifont .hex：8×16 = 32 个 hex 字符（16 行 ×1 字节）；16×16 = 64 个（16 行 ×2 字节）
    if (hex.length !== 32 && hex.length !== 64) continue;
    if (!/^[0-9a-fA-F]+$/.test(hex)) continue;

    const rowBytes = hex.length / 16; // 2 或 4 个 hex 字符
    const cell = new Uint8Array(CELL_BYTES);
    const numCell = new Uint8Array(CELL_HEIGHT);
    for (let y = 0; y < CELL_HEIGHT; y++) {
      const rowStart = y * rowBytes;
      const b0 = Number.parseInt(hex.slice(rowStart, rowStart + 2), 16);
      if (rowBytes === 2) {
        cell[y * 2] = b0;
        numCell[y] = b0;
      } else {
        const b1 = Number.parseInt(hex.slice(rowStart + 2, rowStart + 4), 16);
        cell[y * 2] = b0;
        cell[y * 2 + 1] = b1;
        numCell[y] = b0;
      }
    }
    glyphs.set(cp, cell);
    if (cp >= 0x20 && cp <= 0x7e) numGlyphs.set(cp, numCell);
  }
  const ascent =
    ascentOverride !== null && Number.isFinite(ascentOverride)
      ? ascentOverride
      : 13;
  return { ascent, glyphs, numGlyphs };
}

export function readCharset(text) {
  const set = new Set();
  for (const ch of Array.from(text)) {
    if (/\s/.test(ch) || ch === '\uFEFF') continue;
    set.add(ch.codePointAt(0));
  }
  return [...set].sort((a, b) => a - b);
}

export function emitModule(ascent, entries, numEntries = []) {
  const lines = [
    '// 本文件由 scripts/gen-glyphs.mjs 生成，请勿手改。',
    '// CN16：16×16 点阵，16 行 × 2 字节；NUM16：8×16 ASCII，16 行 × 1 字节；行主序，MSB 在左。',
    'export const CN16_WIDTH = 16;',
    'export const CN16_HEIGHT = 16;',
    `export const CN16_ASCENT = ${ascent};`,
    'export const CN16: Record<number, Uint8Array> = {',
  ];
  for (const [cp, glyph] of entries) {
    const hexKey = `0x${cp.toString(16).padStart(4, '0')}`;
    const bytes = Array.from(glyph, (b) => `0x${b.toString(16).padStart(2, '0')}`).join(', ');
    lines.push(`  ${hexKey}: new Uint8Array([${bytes}]),`);
  }
  lines.push('};', '');
  lines.push(
    'export const NUM16_WIDTH = 8;',
    'export const NUM16_HEIGHT = 16;',
    `export const NUM16_ASCENT = ${ascent};`,
    'export const NUM16: Record<number, Uint8Array> = {',
  );
  for (const [cp, glyph] of numEntries) {
    const hexKey = `0x${cp.toString(16).padStart(4, '0')}`;
    const bytes = Array.from(glyph, (b) => `0x${b.toString(16).padStart(2, '0')}`).join(', ');
    lines.push(`  ${hexKey}: new Uint8Array([${bytes}]),`);
  }
  lines.push('};', '');
  return lines.join('\n');
}

// ── 原生 12px 小字表（CN12 12×14 / NUM12 8×14）────────────────────────
const SMALL_WIDTH = 12;
const SMALL_HEIGHT = 14;
const SMALL_ASCII_WIDTH = 8;

function smallGlyphCell(glyph, ascent) {
  const { width, height, xoff, yoff, rows } = glyph;
  const cell = new Uint8Array(2 * SMALL_HEIGHT);
  const rowBytes = Math.ceil(width / 8);
  const top = ascent - (yoff + height);
  for (let gy = 0; gy < height; gy++) {
    const outY = top + gy;
    if (outY < 0 || outY >= SMALL_HEIGHT) continue;
    const hex = rows[gy] ?? '';
    for (let gx = 0; gx < width; gx++) {
      const outX = xoff + gx;
      if (outX < 0 || outX >= SMALL_WIDTH) continue;
      const byteIndex = gx >> 3;
      if (byteIndex >= rowBytes) continue;
      const pair = hex.slice(byteIndex * 2, byteIndex * 2 + 2);
      if (pair.length < 2) continue;
      const byte = Number.parseInt(pair, 16);
      if (Number.isFinite(byte) && byte & (1 << (7 - (gx & 7)))) {
        cell[outY * 2 + (outX >> 3)] |= 1 << (7 - (outX & 7));
      }
    }
  }
  return cell;
}

function smallAsciiCell(glyph, ascent) {
  const { width, height, xoff, yoff, rows } = glyph;
  const cell = new Uint8Array(SMALL_HEIGHT);
  const rowBytes = Math.ceil(width / 8);
  const top = ascent - (yoff + height);
  for (let gy = 0; gy < height; gy++) {
    const outY = top + gy;
    if (outY < 0 || outY >= SMALL_HEIGHT) continue;
    const hex = rows[gy] ?? '';
    for (let gx = 0; gx < width; gx++) {
      const outX = xoff + gx;
      if (outX < 0 || outX >= SMALL_ASCII_WIDTH) continue;
      const byteIndex = gx >> 3;
      if (byteIndex >= rowBytes) continue;
      const pair = hex.slice(byteIndex * 2, byteIndex * 2 + 2);
      if (pair.length < 2) continue;
      const byte = Number.parseInt(pair, 16);
      if (Number.isFinite(byte) && byte & (1 << (7 - (gx & 7)))) {
        cell[outY] |= 1 << (7 - (outX & 7));
      }
    }
  }
  return cell;
}

/** 解析 9pt BDF，打包为 12×14 小字单元（基线与 FONT_ASCENT 对齐）。 */
export function parseSmallBDF(text, ascentOverride = null) {
  let ascent = 12;
  let sawAscent = false;
  const glyphs = new Map();
  const numGlyphs = new Map();
  let cur = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (!cur) {
      if (line.startsWith('FONT_ASCENT ')) {
        const n = Number.parseInt(line.slice('FONT_ASCENT '.length), 10);
        if (Number.isFinite(n)) {
          ascent = n;
          sawAscent = true;
        }
      }
      if (line.startsWith('STARTCHAR')) {
        cur = { encoding: null, width: 0, height: 0, xoff: 0, yoff: 0, rows: [], inBitmap: false };
      }
      continue;
    }
    if (line.startsWith('ENCODING ')) {
      const first = line.slice('ENCODING '.length).trim().split(/\s+/)[0];
      const n = Number.parseInt(first, 10);
      if (Number.isFinite(n)) cur.encoding = n;
    } else if (line.startsWith('BBX ')) {
      const parts = line.slice('BBX '.length).trim().split(/\s+/).map((v) => Number.parseInt(v, 10));
      if (parts.length >= 4 && parts.every(Number.isFinite)) {
        [cur.width, cur.height, cur.xoff, cur.yoff] = parts;
      }
    } else if (line === 'BITMAP') {
      cur.inBitmap = true;
    } else if (line.startsWith('ENDCHAR')) {
      if (cur.encoding !== null && cur.encoding >= 0 && cur.width > 0 && cur.height > 0) {
        glyphs.set(cur.encoding, cur);
      }
      cur = null;
    } else if (cur.inBitmap) {
      cur.rows.push(line);
    }
  }

  if (ascentOverride !== null && Number.isFinite(ascentOverride)) {
    ascent = ascentOverride;
  } else if (!sawAscent) {
    ascent = 12;
  }

  const out = new Map();
  for (const [cp, glyph] of glyphs) {
    out.set(cp, smallGlyphCell(glyph, ascent));
  }
  const nums = new Map();
  for (const [cp, glyph] of glyphs) {
    if (cp >= 0x20 && cp <= 0x7e) nums.set(cp, smallAsciiCell(glyph, ascent));
  }
  return { ascent, glyphs: out, numGlyphs: nums };
}

export function emitSmallSection(ascent, entries, numEntries = []) {
  const lines = [
    'export const CN12_WIDTH = 12;',
    'export const CN12_HEIGHT = 14;',
    `export const CN12_ASCENT = ${ascent};`,
    'export const CN12: Record<number, Uint8Array> = {',
  ];
  for (const [cp, glyph] of entries) {
    const hexKey = `0x${cp.toString(16).padStart(4, '0')}`;
    const bytes = Array.from(glyph, (b) => `0x${b.toString(16).padStart(2, '0')}`).join(', ');
    lines.push(`  ${hexKey}: new Uint8Array([${bytes}]),`);
  }
  lines.push('};', '');
  lines.push(
    'export const NUM12_WIDTH = 8;',
    'export const NUM12_HEIGHT = 14;',
    `export const NUM12_ASCENT = ${ascent};`,
    'export const NUM12: Record<number, Uint8Array> = {',
  );
  for (const [cp, glyph] of numEntries) {
    const hexKey = `0x${cp.toString(16).padStart(4, '0')}`;
    const bytes = Array.from(glyph, (b) => `0x${b.toString(16).padStart(2, '0')}`).join(', ');
    lines.push(`  ${hexKey}: new Uint8Array([${bytes}]),`);
  }
  lines.push('};', '');
  return lines.join('\n');
}

export function subsetGlyphs(font, charset) {
  const entries = [];
  const numEntries = [];
  const missing = [];
  for (const cp of charset) {
    const glyph = font.glyphs.get(cp);
    if (glyph) entries.push([cp, glyph]);
    else missing.push(cp);
    const numGlyph = font.numGlyphs?.get(cp);
    if (numGlyph) numEntries.push([cp, numGlyph]);
  }
  return { entries, numEntries, missing };
}

function main() {
  const { positional, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || positional.length !== 3) {
    console.error(usage());
    process.exit(opts.help ? 0 : 1);
  }
  const [fontPath, charsetPath, outPath] = positional;
  const format =
    opts.format === 'auto'
      ? extname(fontPath).toLowerCase() === '.hex'
        ? 'hex'
        : 'bdf'
      : opts.format;
  if (format !== 'bdf' && format !== 'hex') {
    console.error(`不支持的格式: ${opts.format}`);
    process.exit(1);
  }

  const fontText = readFileSync(fontPath, 'utf8');
  const font =
    format === 'hex' ? parseUnifontHex(fontText, opts.ascent) : parseBDF(fontText, opts.ascent);
  const charset = readCharset(readFileSync(charsetPath, 'utf8'));
  const { entries, numEntries, missing } = subsetGlyphs(font, charset);

  if (missing.length > 0) {
    const labels = missing
      .slice(0, 20)
      .map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, '0')}(${String.fromCodePoint(cp)})`)
      .join(', ');
    console.error(`警告: 字体中缺少 ${missing.length} 个字符，已跳过: ${labels}${missing.length > 20 ? ' …' : ''}`);
  }

  let output = emitModule(font.ascent, entries, numEntries);
  let smallInfo = '';
  if (opts.small) {
    const smallText = readFileSync(opts.small, 'utf8');
    const smallFont = parseSmallBDF(smallText, null);
    const smallSubset = subsetGlyphs(smallFont, charset);
    output += `\n${emitSmallSection(smallFont.ascent, smallSubset.entries, smallSubset.numEntries)}`;
    smallInfo = `；CN12 ${smallSubset.entries.length} 个字形，NUM12 ${smallSubset.numEntries.length} 个字形，ascent=${smallFont.ascent}`;
    if (smallSubset.missing.length > 0) {
      console.error(`警告: 小字字体缺少 ${smallSubset.missing.length} 个字符，已跳过`);
    }
  }

  const outAbs = resolve(outPath);
  mkdirSync(dirname(outAbs), { recursive: true });
  writeFileSync(outAbs, output, 'utf8');
  console.error(`已生成 ${outPath}: CN16 ${entries.length} 个字形，NUM16 ${numEntries.length} 个字形，ascent=${font.ascent}${smallInfo}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
