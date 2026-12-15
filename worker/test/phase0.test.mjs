// Phase 0 单测：渲染原语与三色位平面打包，字节级对齐 EPD-nRF5-selfuse/html/js/dithering.js。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Bitmap, WHITE, BLACK, RED } from '../src/render/canvas.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const GENERATOR = join(HERE, '..', 'scripts', 'gen-glyphs.mjs');

function loadReferenceProcessImageData() {
  const reference = join(ROOT, 'EPD-nRF5-selfuse', 'html', 'js', 'dithering.js');
  const source = readFileSync(reference, 'utf8');
  const fn = new Function(`${source}; return { processImageData };`)();
  return fn.processImageData;
}

function rgbaFor(ink) {
  if (ink === WHITE) return [255, 255, 255, 255];
  if (ink === BLACK) return [0, 0, 0, 255];
  return [255, 0, 0, 255]; // RED
}

test('toPlanes() 8×8 三色图案与 dithering.js processImageData 逐字节一致', () => {
  const width = 8;
  const height = 8;
  const bitmap = new Bitmap(width, height);
  const rgba = new Uint8Array(width * height * 4);
  const inks = [WHITE, BLACK, RED];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ink = inks[(x + y) % 3];
      bitmap.set(x, y, ink);
      rgba.set(rgbaFor(ink), (y * width + x) * 4);
    }
  }

  const processImageData = loadReferenceProcessImageData();
  const ref = processImageData({ data: rgba, width, height }, 'threeColor');
  assert.equal(ref.length, 16); // 8×8：两个平面各 1 字节/行 × 8 行

  const planes = bitmap.toPlanes();
  const byteWidth = Math.ceil(width / 8);
  assert.deepEqual(planes.black, ref.slice(0, byteWidth * height));
  assert.deepEqual(planes.red, ref.slice(byteWidth * height));
});

test('toPlanes() 宽度非 8 倍数时末字节未用位为 0', () => {
  const bitmap = new Bitmap(5, 2, WHITE);
  const planes = bitmap.toPlanes();
  assert.deepEqual(Array.from(planes.black), [0b11111000, 0b11111000]);
  assert.deepEqual(Array.from(planes.red), [0b11111000, 0b11111000]);
});

test('Bitmap 基础图元与 5×7 占位字形可渲染', () => {
  const bitmap = new Bitmap(64, 24, WHITE);
  bitmap.rect(0, 0, 64, 24, BLACK);
  bitmap.dashedHLine(2, 60, 12, BLACK);
  bitmap.line(2, 2, 60, 20, RED);

  const drawn = bitmap.text('20°C OK', 4, 4, { font: 'num8', ink: BLACK, align: 'left' });
  assert.ok(drawn > 0);
  assert.equal(bitmap.get(0, 0), BLACK);
  assert.ok(bitmap.text('中文A1', 4, 4, { font: 'cn16', ink: BLACK, align: 'center' }) > 0);

  const planes = bitmap.toPlanes();
  assert.equal(planes.black.length, 8 * 24);
  assert.equal(planes.red.length, 8 * 24);
});

test('gen-glyphs.mjs 解析 BDF 并输出可加载的 CN16 子集', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'epd-gen-'));
  try {
    const rows = Array.from({ length: 16 }, (_, y) => {
      if (y === 1) return '4001'; // bit14 + bit0
      if (y === 15) return '8000'; // bit15
      return '0000';
    });
    const bdf = [
      'STARTFONT 2.1',
      'FONT_ASCENT 13',
      'FONT_DESCENT 3',
      'STARTCHAR jing',
      'ENCODING 20140', // U+4EAC 京
      'DWIDTH 16 0',
      'BBX 16 16 0 -3',
      'BITMAP',
      ...rows,
      'ENDCHAR',
      'STARTCHAR unused',
      'ENCODING 29233', // U+7221 爱
      'DWIDTH 16 0',
      'BBX 16 16 0 -3',
      'BITMAP',
      ...Array.from({ length: 16 }, () => 'FFFF'),
      'ENDCHAR',
      'ENDFONT',
      '',
    ].join('\n');
    const bdfPath = join(dir, 'font.bdf');
    const charsetPath = join(dir, 'charset.txt');
    const outPath = join(dir, 'out.ts');
    writeFileSync(bdfPath, bdf, 'utf8');
    writeFileSync(charsetPath, '京京\n', 'utf8');

    execFileSync(process.execPath, [GENERATOR, bdfPath, charsetPath, outPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const mod = await import(`${pathToFileURL(outPath).href}?t=${Date.now()}`);
    assert.equal(mod.CN16_ASCENT, 13);
    assert.equal(mod.CN16_HEIGHT, 16);
    assert.equal(mod.CN16_WIDTH, 16);
    assert.equal(Object.keys(mod.CN16).length, 1);
    const glyph = mod.CN16[0x4eac];
    assert.equal(glyph.length, 32);
    assert.deepEqual(Array.from(glyph.slice(0, 4)), [0x00, 0x00, 0x40, 0x01]);
    assert.deepEqual(Array.from(glyph.slice(30, 32)), [0x80, 0x00]);
    assert.equal(mod.CN16[0x7231], undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gen-glyphs.mjs 解析 Unifont HEX', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'epd-gen-'));
  try {
    const row0 = '8001';
    const hex = row0 + '0000'.repeat(15);
    assert.equal(hex.length, 64);
    const hexPath = join(dir, 'font.hex');
    const charsetPath = join(dir, 'charset.txt');
    const outPath = join(dir, 'out.ts');
    writeFileSync(hexPath, `4E00:${hex}\n4E01:0000000000\n`, 'utf8');
    writeFileSync(charsetPath, '一丁', 'utf8');

    execFileSync(process.execPath, [GENERATOR, hexPath, charsetPath, outPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const mod = await import(`${pathToFileURL(outPath).href}?t=${Date.now()}`);
    assert.equal(mod.CN16_ASCENT, 13);
    assert.deepEqual(Array.from(mod.CN16[0x4e00].slice(0, 2)), [0x80, 0x01]);
    assert.equal(mod.CN16[0x4e01], undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
