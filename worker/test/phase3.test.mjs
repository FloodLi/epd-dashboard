// Phase 3 单测：RLE 与参考实现逐字节等价、BLE 协议会话与模拟固件全流程、
// 位平面预览、天气 JSON、/api/weather、兼容性提示、浏览器同构产物。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

import { rleCompress, rleCompressMTU, rleDecompress } from '../src/ble/rle.ts';
import {
  EPD_CMD_CHAR_UUID,
  EPD_CONFIG_SIZE,
  EPD_DEFAULT_MTU,
  EPD_MODEL_ID_583_TRI,
  EPD_SERVICE_UUID,
  EpdCmd,
  formatFirmwareVersion,
  parseEpdConfig,
  parseNotifyText,
  writeImageFlags,
} from '../src/ble/commands.ts';
import { EpdBleSession } from '../src/ble/session.ts';
import { describeBluetoothSupport } from '../src/ble/compat.ts';
import { EPD_PALETTE, planesToRgba, solidPlanes } from '../src/render/planes.ts';
import { renderTemplate } from '../src/render/templates/index.ts';
import { createSampleWeather } from '../src/weather/sample.ts';
import { deserializeWeatherVM, serializeWeatherVM } from '../src/weather/json.ts';
import { handleWeather } from '../src/api/weather.ts';
import { collectBrowserModules, BROWSER_MODULE_FILES } from '../scripts/build-public.mjs';
import workerDefault from '../src/index.ts';
import { BLACK, RED, WHITE } from '../src/render/canvas.ts';

const WORKER_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FIXED_NOW = new Date('2026-10-09T10:15:00+08:00');

// ── 参考实现（html/js/rle.js 为浏览器脚本，用 vm 取出两个函数） ──────────

const refRlePath = fileURLToPath(new URL('../../EPD-nRF5-selfuse/html/js/rle.js', import.meta.url));
const refSandbox = { console };
vm.createContext(refSandbox);
vm.runInContext(
  `${readFileSync(refRlePath, 'utf8')}\nthis.__refRle = { rleCompress, rleCompressMTU };`,
  refSandbox,
  { filename: 'reference-rle.js' },
);
const refRleCompress = refSandbox.__refRle.rleCompress;
const refRleCompressMTU = refSandbox.__refRle.rleCompressMTU;

// ── 测试数据 ──────────────────────────────────────────────────────────

function lcgBytes(n, seed = 0x12345678) {
  let s = seed >>> 0;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = (s >>> 24) & 0xff;
  }
  return out;
}

function patternBytes() {
  const parts = [];
  for (let len = 1; len <= 135; len++) {
    const byte = (len * 7) & 0xff;
    for (let i = 0; i < len; i++) parts.push(byte);
  }
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 200; i++) parts.push((i * 13 + round) & 0xff);
  }
  for (let i = 0; i < 1000; i++) parts.push(0);
  for (let r = 0; r < 5; r++) {
    for (let i = 0; i < 130; i++) parts.push(0xaa);
    parts.push(r);
  }
  // 129 个连续递增值（跨字面量上限边界）
  for (let i = 0; i < 129; i++) parts.push(i & 0xff);
  return new Uint8Array(parts);
}

function samplePlanes() {
  const vm0 = createSampleWeather('北京', FIXED_NOW);
  const bmp = renderTemplate({ template: 'weather', weather: vm0, now: FIXED_NOW });
  return bmp.toPlanes();
}

const UTF8 = new TextEncoder();

// ── 1. RLE 等价性 ─────────────────────────────────────────────────────

test('rleCompress / rleCompressMTU 与 html/js/rle.js 逐字节等价', () => {
  const zeroPlane = new Uint8Array(38880);
  const ffPlane = new Uint8Array(38880).fill(0xff);
  const planes = samplePlanes();
  const datasets = [
    ['空数组', new Uint8Array(0)],
    ['单字节', new Uint8Array([7])],
    ['两字节相同', new Uint8Array([5, 5])],
    ['三字节相同', new Uint8Array([5, 5, 5])],
    ['全 0 平面', zeroPlane],
    ['全 0xFF 平面', ffPlane],
    ['随机平面', lcgBytes(38880)],
    ['模式数据', patternBytes()],
    ['天气黑面', planes.black],
    ['天气红面', planes.red],
  ];

  for (const [name, data] of datasets) {
    for (const maxLit of [128, 100, 19]) {
      const mine = rleCompress(data, maxLit);
      const ref = refRleCompress(Array.from(data), maxLit);
      assert.deepEqual([...mine], [...ref], `${name} maxLiteralSize=${maxLit}`);
    }
    for (const chunkSize of [242, 128, 20]) {
      const mineChunks = rleCompressMTU(data, chunkSize).map((c) => [...c]);
      const refChunks = Array.from(refRleCompressMTU(Array.from(data), chunkSize), (c) => [...c]);
      assert.deepEqual(mineChunks, refChunks, `${name} maxChunkSize=${chunkSize}`);
    }
  }
});

test('rleDecompress 往返一致；rleCompressMTU 每块以完整码结尾且不超上限', () => {
  const datasets = [new Uint8Array(0), new Uint8Array([1, 1, 1]), lcgBytes(5000), patternBytes(), samplePlanes().black];
  for (const data of datasets) {
    assert.deepEqual([...rleDecompress(rleCompress(data))], [...data]);
  }

  const planes = samplePlanes();
  for (const data of [planes.black, planes.red]) {
    const chunks = rleCompressMTU(data, 242);
    assert.ok(chunks.length > 0);
    const rebuilt = [];
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 242, `chunk 超长: ${chunk.length}`);
      const decoded = rleDecompress(chunk); // 单独一块也必须是合法完整 RLE 流
      for (const b of decoded) rebuilt.push(b);
    }
    assert.deepEqual(rebuilt, [...data]);
    const compressedTotal = chunks.reduce((n, c) => n + c.length, 0);
    assert.ok(compressedTotal < data.length, '天气位平面应能被 RLE 压缩');
  }

  assert.throws(() => rleDecompress(new Uint8Array([0x85])), RangeError);
  assert.throws(() => rleDecompress(new Uint8Array([0x03, 1, 2])), RangeError);
});

// ── 2. BLE 命令 / 通知解析 ────────────────────────────────────────────

test('BLE UUID 契约、配置解析、通知文本与 WRITE_IMAGE flags', () => {
  assert.equal(EPD_SERVICE_UUID, '62750001-d828-918d-fb46-b6c11c675aec');
  assert.equal(EPD_CMD_CHAR_UUID, '62750002-d828-918d-fb46-b6c11c675aec');
  assert.equal(EPD_DEFAULT_MTU, 244);
  assert.equal(EPD_MODEL_ID_583_TRI, 0x10);

  const rawConfig = new Uint8Array([0x14, 0x13, 0x06, 0x05, 0x04, 0x03, 0x02, 0x10, 0xff, 0x12, 0x07, 0x00, 0x01]);
  assert.equal(EPD_CONFIG_SIZE, rawConfig.length);
  const cfg = parseEpdConfig(rawConfig);
  assert.deepEqual(cfg, {
    mosiPin: 0x14,
    sclkPin: 0x13,
    csPin: 0x06,
    dcPin: 0x05,
    rstPin: 0x04,
    busyPin: 0x03,
    bsPin: 0x02,
    modelId: 0x10,
    wakeupPin: 0xff,
    ledPin: 0x12,
    enPin: 0x07,
    displayMode: 0x00,
    weekStart: 0x01,
  });
  assert.equal(parseEpdConfig(rawConfig.slice(0, 12)), null);

  assert.deepEqual(parseNotifyText('mtu=244 rle=1'), { kind: 'mtu', mtu: 244, rle: true });
  assert.deepEqual(parseNotifyText('mtu=20 rle=0'), { kind: 'mtu', mtu: 20, rle: false });
  assert.deepEqual(parseNotifyText('t=1765000000'), { kind: 'time', ts: 1765000000 });
  assert.deepEqual(parseNotifyText('hello'), { kind: 'text', text: 'hello' });
  assert.equal(parseNotifyText('   '), null);

  assert.equal(writeImageFlags('bw', true, false), 0x02);
  assert.equal(writeImageFlags('bw', false, false), 0x00);
  assert.equal(writeImageFlags('bw', true, true), 0x06);
  assert.equal(writeImageFlags('red', true, false), 0x03);
  assert.equal(writeImageFlags('red', true, true), 0x07);
  assert.equal(writeImageFlags('red', false, false), 0x01);

  assert.equal(formatFirmwareVersion(new Uint8Array([0x1a])), '1.10');
  assert.equal(formatFirmwareVersion(UTF8.encode('1.6')), '1.6');
  assert.equal(formatFirmwareVersion(new Uint8Array(0)), null);
});

// ── 3. Web Bluetooth 直推会话（模拟固件） ─────────────────────────────

class FakeFirmwareChar {
  constructor() {
    this.writes = [];
    this.onWrite = null;
  }

  async writeValueWithResponse(bytes) {
    await this._write(bytes, true);
  }

  async writeValueWithoutResponse(bytes) {
    await this._write(bytes, false);
  }

  async _write(bytes, withResponse) {
    const buf = Uint8Array.from(bytes);
    this.writes.push({ cmd: buf[0], payload: buf.slice(1), withResponse, totalBytes: buf.length });
    if (this.onWrite) this.onWrite(buf);
  }
}

/** 模拟固件侧解码所有 WRITE_IMAGE，校验 flags 与 RLE 流并还原两个位平面。 */
function decodeFirmwareWrites(writes) {
  const planeBytes = { black: [], red: [] };
  const imageWrites = { black: [], red: [] };
  let refreshCount = 0;
  let initPayload = null;
  const initCount = writes.filter((w) => w.cmd === EpdCmd.INIT).length;
  const clears = [];

  for (const w of writes) {
    assert.ok(w.totalBytes <= 244, `单次 BLE 写超长: ${w.totalBytes}`);
    if (w.cmd === EpdCmd.INIT) {
      initPayload = [...w.payload];
      assert.equal(w.withResponse, true);
      continue;
    }
    if (w.cmd === EpdCmd.CLEAR) {
      clears.push([...w.payload]);
      assert.equal(w.withResponse, true);
      continue;
    }
    if (w.cmd === EpdCmd.REFRESH) {
      refreshCount++;
      assert.equal(w.withResponse, true);
      continue;
    }
    if (w.cmd === EpdCmd.WRITE_IMAGE) {
      assert.ok(w.payload.length >= 2, 'WRITE_IMAGE 至少要有 flags + 数据');
      const flags = w.payload[0];
      const chunk = w.payload.slice(1);
      assert.ok(chunk.length <= 242, `WRITE_IMAGE 数据块超长: ${chunk.length}`);
      const isRed = (flags & 0x01) !== 0;
      const first = (flags & 0x02) !== 0;
      const rle = (flags & 0x04) !== 0;
      const plane = isRed ? 'red' : 'black';
      const info = { flags, first, rle, chunkLen: chunk.length, withResponse: w.withResponse };
      if (imageWrites[plane].length === 0) assert.equal(first, true, `${plane} 首块必须带 begin 标志`);
      else assert.equal(first, false, `${plane} 非首块不应带 begin 标志`);
      imageWrites[plane].push(info);
      const bytes = rle ? rleDecompress(chunk) : chunk;
      for (const b of bytes) planeBytes[plane].push(b);
      continue;
    }
    assert.fail(`未预期的 BLE 命令: 0x${w.cmd.toString(16)}`);
  }

  return {
    initPayload,
    initCount,
    clears,
    refreshCount,
    imageWrites,
    black: new Uint8Array(planeBytes.black),
    red: new Uint8Array(planeBytes.red),
  };
}

test('EpdBleSession：握手 → INIT → MTU/RLE → 黑面 → 红面 → REFRESH（模拟固件还原一致）', async () => {
  const char = new FakeFirmwareChar();
  const progress = [];
  const session = new EpdBleSession({ char, onProgress: (p) => progress.push(p) });
  char.onWrite = (buf) => {
    if (buf[0] === EpdCmd.INIT) {
      // 模拟固件收到 INIT 后立即 notify mtu/rle 与时间
      assert.equal(session.onNotification(UTF8.encode('mtu=244 rle=1')).kind, 'mtu');
      assert.equal(session.onNotification(UTF8.encode('t=1765000000')).kind, 'time');
    }
  };

  // 开启通知后第一条通知是 13 字节 epd_config_t
  const rawConfig = new Uint8Array([0x14, 0x13, 0x06, 0x05, 0x04, 0x03, 0x02, 0x10, 0xff, 0x12, 0x07, 0x00, 0x01]);
  const cfgNotify = session.onNotification(rawConfig);
  assert.equal(cfgNotify.kind, 'config');
  assert.equal(cfgNotify.config.modelId, 0x10);
  assert.equal(session.mtu, 244);
  assert.equal(session.rleSupport, false);

  await session.init();
  assert.equal(session.mtu, 244);
  assert.equal(session.chunkSize, 242);
  assert.equal(session.rleSupport, true);
  assert.equal(session.firmwareTime, 1765000000);

  const planes = samplePlanes();
  await session.pushImage(planes);

  const decoded = decodeFirmwareWrites(char.writes);
  assert.deepEqual(decoded.initPayload, [0x10]);
  assert.equal(decoded.refreshCount, 1);
  // 显式 init 一次 + pushImage 内部重新 INIT 一次；推送前清 RAM（refresh=0，不白屏闪烁）
  assert.equal(decoded.initCount, 2);
  assert.deepEqual(decoded.clears, [[0]]);
  const cmdSeq = char.writes.map((w) => w.cmd);
  assert.deepEqual(
    cmdSeq.filter((c) => c !== EpdCmd.WRITE_IMAGE),
    [EpdCmd.INIT, EpdCmd.INIT, EpdCmd.CLEAR, EpdCmd.REFRESH],
  );
  assert.deepEqual([...decoded.black], [...planes.black]);
  assert.deepEqual([...decoded.red], [...planes.red]);

  // 黑面在前、红面在后；RLE 生效时 flags bit2 置位
  const blackWrites = decoded.imageWrites.black;
  const redWrites = decoded.imageWrites.red;
  assert.ok(blackWrites.length > 0 && redWrites.length > 0);
  assert.ok(blackWrites.every((w) => w.rle), '天气位平面应走 RLE');
  assert.ok(redWrites.every((w) => w.rle), '天气位平面应走 RLE');

  // 流控：默认逐块带响应确认（interleavedCount=0），避免无响应连发丢块/错位
  for (const list of [blackWrites, redWrites]) {
    for (let i = 0; i < list.length; i++) {
      assert.equal(list[i].withResponse, true, `${list === blackWrites ? 'black' : 'red'} 第 ${i} 块应带响应`);
    }
  }

  // 进度回调：每块一次，序号 1..N
  const blackProgress = progress.filter((p) => p.step === 'bw');
  const redProgress = progress.filter((p) => p.step === 'red');
  assert.equal(blackProgress.length, blackWrites.length);
  assert.equal(redProgress.length, redWrites.length);
  assert.equal(blackProgress[0].chunkIndex, 1);
  assert.equal(blackProgress.at(-1).chunkIndex, blackProgress.length);
  assert.equal(blackProgress[0].totalChunks, blackWrites.length);
  assert.equal(blackProgress[0].useRle, true);
  assert.ok(progress.every((p) => typeof p.elapsedMs === 'number' && p.elapsedMs >= 0));
});

test('EpdBleSession：不支持 RLE / RLE 不划算时退回原始分块 + 流控（interleavedCount=2）', async () => {
  // 1) 未收到 mtu 通知：默认 MTU 244、RLE 关 → 原始 242 字节分块
  const char1 = new FakeFirmwareChar();
  const session1 = new EpdBleSession({ char: char1, interleavedCount: 2 });
  const random = lcgBytes(38880);
  await session1.writeImage(random, 'bw');
  const d1 = decodeFirmwareWrites(char1.writes);
  assert.equal(d1.imageWrites.black.length, Math.ceil(38880 / 242));
  assert.ok(d1.imageWrites.black.every((w) => !w.rle));
  assert.equal(d1.imageWrites.black.at(-1).chunkLen, 38880 - 160 * 242);
  assert.deepEqual([...d1.black], [...random]);
  // 流控：每 2 个无响应 + 1 个带响应
  d1.imageWrites.black.forEach((w, i) => {
    assert.equal(w.withResponse, i % 3 === 2, `第 ${i} 块流控`);
  });

  // 2) RLE 开但随机数据压缩后更大 → 自动退回原始分块（flags bit2 = 0）
  const char2 = new FakeFirmwareChar();
  const session2 = new EpdBleSession({ char: char2 });
  session2.onNotification(UTF8.encode('mtu=244 rle=1'));
  assert.equal(session2.rleSupport, true);
  await session2.writeImage(random, 'red');
  const d2 = decodeFirmwareWrites(char2.writes);
  assert.equal(d2.imageWrites.red.length, Math.ceil(38880 / 242));
  assert.ok(d2.imageWrites.red.every((w) => !w.rle && (w.flags & 0x01) === 1));
  assert.deepEqual([...d2.red], [...random]);

  // 3) 自定义 MTU：分块 = mtu - 2，且每次写入总长 <= mtu
  const char3 = new FakeFirmwareChar();
  const session3 = new EpdBleSession({ char: char3 });
  session3.onNotification(UTF8.encode('mtu=52 rle=1'));
  assert.equal(session3.chunkSize, 50);
  await session3.writeImage(lcgBytes(500), 'bw');
  const d3 = decodeFirmwareWrites(char3.writes);
  assert.ok(char3.writes.every((w) => w.totalBytes <= 52));
  assert.deepEqual([...d3.black], [...lcgBytes(500)]);
});

test('EpdBleSession：pushImage 可关闭 reinit / 选择 flash 清屏', async () => {
  const char = new FakeFirmwareChar();
  const session = new EpdBleSession({ char });
  await session.init();
  await session.pushImage(samplePlanes(), { clear: 'flash', reinit: false });
  const decoded = decodeFirmwareWrites(char.writes);
  assert.equal(decoded.initCount, 1, 'reinit=false 不应追加 INIT');
  assert.deepEqual(decoded.clears, [[1]], 'flash 模式 CLEAR 需带 refresh=1');
  assert.equal(decoded.refreshCount, 1);
  assert.deepEqual([...decoded.black], [...samplePlanes().black]);

  // clear=false 时不再发 CLEAR；clear() 默认 refresh=1
  const char2 = new FakeFirmwareChar();
  const session2 = new EpdBleSession({ char: char2 });
  await session2.pushImage(samplePlanes(), { clear: false, reinit: false });
  assert.ok(!char2.writes.some((w) => w.cmd === EpdCmd.CLEAR));
  await session2.clear();
  assert.deepEqual([...char2.writes.at(-1).payload], [1]);
  await session2.clear(false);
  assert.deepEqual([...char2.writes.at(-1).payload], [0]);
});

test('EpdBleSession：写失败向上抛出且不阻塞后续写', async () => {
  const char = new FakeFirmwareChar();
  const session = new EpdBleSession({ char });
  let failOnce = true;
  char.onWrite = (buf) => {
    if (failOnce && buf[0] === EpdCmd.WRITE_IMAGE) {
      failOnce = false;
      throw new Error('GATT timeout');
    }
  };
  const data = lcgBytes(100);
  await assert.rejects(() => session.writeImage(data, 'bw'), /GATT timeout/);
  assert.equal(char.writes.length, 1);
  // 后续写入仍然执行
  await session.write(EpdCmd.REFRESH, null, true);
  assert.equal(char.writes.at(-1).cmd, EpdCmd.REFRESH);
});

// ── 4. 预览位平面 → RGBA ──────────────────────────────────────────────

test('planesToRgba 按白/黑/红反解且与 Bitmap 像素一致', () => {
  const vm0 = createSampleWeather('北京', FIXED_NOW);
  const bmp = renderTemplate({ template: 'weather', weather: vm0, now: FIXED_NOW });
  const planes = bmp.toPlanes();
  const rgba = planesToRgba(planes.black, planes.red, bmp.width, bmp.height);
  assert.equal(rgba.length, bmp.width * bmp.height * 4);

  let white = 0;
  let black = 0;
  let red = 0;
  for (let y = 0; y < bmp.height; y++) {
    for (let x = 0; x < bmp.width; x++) {
      const o = (y * bmp.width + x) * 4;
      const ink = bmp.get(x, y);
      const expected = ink === WHITE ? EPD_PALETTE.white : ink === BLACK ? EPD_PALETTE.black : EPD_PALETTE.red;
      assert.equal(rgba[o], expected[0]);
      assert.equal(rgba[o + 1], expected[1]);
      assert.equal(rgba[o + 2], expected[2]);
      assert.equal(rgba[o + 3], 255);
      if (ink === WHITE) white++;
      else if (ink === BLACK) black++;
      else red++;
    }
  }
  assert.ok(white > 0 && black > 0 && red > 0, '三色都应出现');
  assert.throws(() => planesToRgba(new Uint8Array(10), new Uint8Array(10), 10, 10), RangeError);
});

test('solidPlanes：全屏纯黑测试图编码正确、预览全黑，并可经 BLE 会话整屏推送', async () => {
  const width = 648;
  const height = 480;
  const black = solidPlanes(width, height, 'black');
  assert.equal(black.black.length, 81 * height);
  assert.equal(black.red.length, 81 * height);
  assert.ok(black.black.every((v) => v === 0), '黑面应为全 0');
  assert.ok(black.red.every((v) => v === 0xff), '红面应为全 0xFF');
  const rgba = planesToRgba(black.black, black.red, width, height);
  for (let i = 0; i < rgba.length; i += 4) {
    assert.equal(rgba[i], EPD_PALETTE.black[0]);
    assert.equal(rgba[i + 1], EPD_PALETTE.black[1]);
    assert.equal(rgba[i + 2], EPD_PALETTE.black[2]);
  }

  // 白 / 红与 Bitmap.toPlanes 编码一致；非 8 倍数宽度行尾补齐为白（不会漏出黑点）
  const white = solidPlanes(8, 2, 'white');
  assert.deepEqual([...white.black], [255, 255]);
  assert.deepEqual([...white.red], [255, 255]);
  const red = solidPlanes(8, 2, 'red');
  assert.deepEqual([...red.black], [0, 0]);
  assert.deepEqual([...red.red], [0, 0]);
  const narrow = solidPlanes(10, 1, 'black');
  assert.deepEqual([...narrow.black], [0x00, 0x3f]);
  assert.deepEqual([...narrow.red], [0xff, 0xff]);
  assert.throws(() => solidPlanes(0, 10, 'black'), RangeError);

  // 模拟固件整屏推送：INIT → CLEAR → 黑面 → 红面 → REFRESH，解码后逐字节还原
  const char = new FakeFirmwareChar();
  const session = new EpdBleSession({ char });
  session.onNotification(UTF8.encode('mtu=244 rle=1'));
  await session.pushImage(black);
  const decoded = decodeFirmwareWrites(char.writes);
  assert.equal(decoded.refreshCount, 1);
  assert.deepEqual(decoded.clears, [[0]]);
  assert.deepEqual([...decoded.black], [...black.black]);
  assert.deepEqual([...decoded.red], [...black.red]);
  assert.ok(decoded.imageWrites.black.length <= 3, '整屏纯色 RLE 后应只需极少分块');
  assert.ok(decoded.imageWrites.red.length <= 3, '整屏纯色 RLE 后应只需极少分块');
});

// ── 5. 天气 JSON 与管理页 API ─────────────────────────────────────────

function weatherRawPayload() {
  const baseMs = new Date('2026-10-09T10:00:00+08:00').getTime();
  const hours = Array.from({ length: 24 }, (_, i) => ({
    datetime: new Date(baseMs + i * 3600_000).toISOString(),
    value: 20 - Math.min(i, 8) + Math.max(0, i - 10),
  }));
  const dates = ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12'];
  return {
    status: 'ok',
    api_version: 'v2.6',
    result: {
      realtime: {
        temperature: 20,
        apparent_temperature: 17,
        humidity: 0.29,
        skycon: 'CLEAR_NIGHT',
        wind: { speed: 2.2, direction: 225 },
        precipitation: { local: { intensity: 0 } },
      },
      minutely: { probability: [0.42, 0, 0, 0] },
      hourly: {
        temperature: hours,
        precipitation: hours.map((_, i) => ({
          datetime: hours[i].datetime,
          value: 0,
          probability: i < 2 ? 0.25 : 0,
        })),
      },
      daily: {
        temperature: dates.map((date, i) => ({ date, min: 14 + i, max: 26 + i })),
        skycon: dates.map((date, i) => ({
          date,
          value: i === 0 ? 'CLEAR_NIGHT' : i === 1 ? 'CLEAR_DAY' : 'CLOUDY',
        })),
      },
      forecast_keypoint: '未来两小时不会下雨',
    },
  };
}

function fakeDeviceDb(rows = {}) {
  return {
    prepare() {
      let bound = [];
      return {
        bind(...params) {
          bound = params;
          return this;
        },
        async first() {
          return rows[bound[0]] ?? null;
        },
      };
    },
  };
}

test('serializeWeatherVM / deserializeWeatherVM 往返一致且渲染结果相同', () => {
  const vm0 = createSampleWeather('北京', FIXED_NOW);
  const json = JSON.parse(JSON.stringify(serializeWeatherVM(vm0)));
  assert.equal(typeof json.updatedAt, 'number');
  assert.equal(typeof json.hourly[0].at, 'number');

  const back = deserializeWeatherVM(json);
  assert.ok(back.updatedAt instanceof Date);
  assert.equal(back.updatedAt.getTime(), vm0.updatedAt.getTime());
  assert.equal(back.city, vm0.city);
  assert.equal(back.hourly.length, vm0.hourly.length);
  assert.equal(back.hourly[3].at.getTime(), vm0.hourly[3].at.getTime());
  assert.equal(back.daily[2].skycon, vm0.daily[2].skycon);
  assert.equal(back.precipNowPct, vm0.precipNowPct);

  const a = renderTemplate({ template: 'weather', weather: vm0, now: FIXED_NOW }).toPlanes();
  const b = renderTemplate({ template: 'weather', weather: back, now: FIXED_NOW }).toPlanes();
  assert.deepEqual([...b.black], [...a.black]);
  assert.deepEqual([...b.red], [...a.red]);

  // 容忍缺失可选字段、忽略脏条目
  const lenient = deserializeWeatherVM({
    city: '上海',
    temp: 18,
    hourly: [{ at: 1765000000000, temp: 19 }, { at: 'bad', temp: 'x' }, null],
    daily: [{ at: 1765000000000, skycon: 'CLOUDY', min: 10, max: 20 }, { at: 1, min: 1 }],
  });
  assert.equal(lenient.city, '上海');
  assert.equal(lenient.hourly.length, 1);
  assert.equal(lenient.hourly[0].precipPct, null);
  assert.equal(lenient.daily.length, 1);
  assert.throws(() => deserializeWeatherVM(null), TypeError);
  assert.throws(() => deserializeWeatherVM([]), TypeError);
});

test('/api/weather：示例回退、设备别名取城市、彩云成功/失败与路由', async () => {
  // 1) 无 token 直接返回示例数据
  const res1 = await handleWeather(new Request('https://x/api/weather?city=%E4%B8%8A%E6%B5%B7'), {
    DB: fakeDeviceDb(),
  });
  assert.equal(res1.status, 200);
  const json1 = await res1.json();
  assert.equal(json1.ok, true);
  assert.equal(json1.source, 'sample');
  assert.equal(json1.weather.city, '上海');
  assert.equal(typeof json1.weather.updatedAt, 'number');
  assert.ok(Array.isArray(json1.weather.hourly));

  // 2) 按别名查设备坐标/城市
  const db = fakeDeviceDb({
    p1: { location_name: '杭州', location_lon: 120.15, location_lat: 30.28 },
  });
  const res2 = await handleWeather(new Request('https://x/api/weather?alias=p1'), { DB: db });
  const json2 = await res2.json();
  assert.equal(json2.source, 'sample');
  assert.equal(json2.weather.city, '杭州');

  // 3) 未知设备 / 非法别名 / 方法
  assert.equal((await handleWeather(new Request('https://x/api/weather?alias=nope'), { DB: db })).status, 404);
  assert.equal((await handleWeather(new Request('https://x/api/weather?alias=BAD%20ALIAS'), { DB: db })).status, 400);
  assert.equal(
    (await handleWeather(new Request('https://x/api/weather', { method: 'POST' }), { DB: db })).status,
    405,
  );

  // 4) 彩云成功（stub fetch）：token 只出现在上游请求，不回显客户端
  const originalFetch = globalThis.fetch;
  let upstreamUrl = '';
  globalThis.fetch = async (url) => {
    upstreamUrl = String(url);
    return new Response(JSON.stringify(weatherRawPayload()), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const env = {
      DB: fakeDeviceDb({ p1: { location_name: '北京', location_lon: 116.4, location_lat: 39.9 } }),
      CAIYUN_TOKEN: 'super-secret-token',
    };
    const res3 = await handleWeather(new Request('https://x/api/weather?alias=p1'), env);
    const json3 = await res3.json();
    assert.equal(json3.source, 'caiyun');
    assert.equal(json3.weather.city, '北京');
    assert.equal(json3.weather.temp, 20);
    assert.equal(json3.weather.precipNowPct, 42);
    assert.ok(upstreamUrl.includes('/v2.6/super-secret-token/116.4,39.9/weather'));
    assert.ok(!JSON.stringify(json3).includes('super-secret-token'));

    // 5) 彩云失败 → 回退示例数据
    globalThis.fetch = async () => {
      throw new Error('network down');
    };
    const res4 = await handleWeather(new Request('https://x/api/weather?alias=p1'), env);
    const json4 = await res4.json();
    assert.equal(res4.status, 200);
    assert.equal(json4.source, 'sample');
    assert.equal(json4.weather.city, '北京');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 6) Worker 路由注册
  const routeRes = await workerDefault.fetch(
    new Request('https://example.com/api/weather?city=%E5%8C%97%E4%BA%AC'),
    { DB: fakeDeviceDb(), ASSETS: { fetch: async () => new Response('asset') } },
    {},
  );
  assert.equal(routeRes.status, 200);
  assert.equal((await routeRes.json()).ok, true);
});

// ── 6. 兼容性提示（W3-6） ─────────────────────────────────────────────

test('describeBluetoothSupport：iOS/Safari 提示 Bluefy，支持时放行', () => {
  const iosSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const r1 = describeBluetoothSupport(iosSafari, false);
  assert.equal(r1.supported, false);
  assert.ok(r1.message.includes('Bluefy'));

  const macSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  const r2 = describeBluetoothSupport(macSafari, false);
  assert.equal(r2.supported, false);
  assert.ok(r2.message.includes('Chrome') && r2.message.includes('Edge'));

  const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
  assert.equal(describeBluetoothSupport(chrome, true).supported, true);
  const r3 = describeBluetoothSupport(chrome, false);
  assert.equal(r3.supported, false);
  assert.ok(r3.message.includes('Chrome'));

  const androidChrome = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
  assert.ok(describeBluetoothSupport(androidChrome, false).message.includes('Chrome'));
});

// ── 7. 浏览器同构产物与页面静态校验 ───────────────────────────────────

test('public/js 生成产物与 src 同步，且浏览器 ESM 可直接导入（渲染/RLE 与 TS 版本一致）', async () => {
  const modules = collectBrowserModules();
  assert.equal(modules.size, BROWSER_MODULE_FILES.length);
  for (const [rel, code] of modules) {
    const file = join(WORKER_ROOT, 'public', 'js', rel);
    assert.ok(existsSync(file), `缺少生成产物 public/js/${rel}，请运行 npm run build:public`);
    assert.equal(readFileSync(file, 'utf8'), code, `public/js/${rel} 已过期，请运行 npm run build:public`);
    assert.ok(!/\bimport\s+type\b/.test(code), `生成产物仍含 TS 语法: ${rel}`);
  }

  const browserTemplates = await import('../public/js/render/templates/index.js');
  const browserRle = await import('../public/js/ble/rle.js');
  const browserJson = await import('../public/js/weather/json.js');

  const vm0 = createSampleWeather('北京', FIXED_NOW);
  const tsPlanes = renderTemplate({ template: 'weather', weather: vm0, now: FIXED_NOW }).toPlanes();
  const browserVm = browserJson.deserializeWeatherVM(JSON.parse(JSON.stringify(serializeWeatherVM(vm0))));
  const browserBitmap = browserTemplates.renderTemplate({ template: 'weather', weather: browserVm, now: FIXED_NOW });
  const browserPlanes = browserBitmap.toPlanes();
  assert.equal(browserBitmap.width, 648);
  assert.equal(browserBitmap.height, 480);
  assert.deepEqual([...browserPlanes.black], [...tsPlanes.black]);
  assert.deepEqual([...browserPlanes.red], [...tsPlanes.red]);

  assert.deepEqual([...browserRle.rleCompress(tsPlanes.black)], [...rleCompress(tsPlanes.black)]);
});

test('管理页静态资源：HTML 引用 app.js/style.css，模块 import 可解析，前端不含任何 secret 且不下发 SET_CONFIG', () => {
  const indexHtml = readFileSync(join(WORKER_ROOT, 'public', 'index.html'), 'utf8');
  const appJs = readFileSync(join(WORKER_ROOT, 'public', 'app.js'), 'utf8');
  const styleCss = readFileSync(join(WORKER_ROOT, 'public', 'style.css'), 'utf8');

  assert.ok(indexHtml.includes('src="/app.js"'));
  assert.ok(indexHtml.includes('href="/style.css"'));
  assert.ok(styleCss.includes('image-rendering: pixelated'));
  for (const id of [
    'device-tbody', 'device-form', 'ble-compat', 'ble-source', 'btn-render',
    'btn-ble-connect', 'btn-ble-push', 'btn-ble-black', 'btn-ble-clear', 'ble-canvas', 'ble-conn-state', 'ble-log',
  ]) {
    assert.ok(indexHtml.includes(`id="${id}"`), `index.html 缺少 #${id}`);
    assert.ok(appJs.includes(`'${id}'`) || appJs.includes(`"${id}"`), `app.js 未使用 #${id}`);
  }

  // app.js 的相对模块 import 必须指向已存在的生成文件
  const importRe = /from\s+['"](\.[^'"]+)['"]/g;
  for (const m of appJs.matchAll(importRe)) {
    const target = join(WORKER_ROOT, 'public', resolve('/', m[1]).slice(1));
    assert.ok(existsSync(target), `app.js 引用了不存在的模块: ${m[1]}`);
  }
  assert.ok(appJs.includes("'/api/devices'"));
  assert.ok(appJs.includes('/api/refresh'));
  assert.ok(appJs.includes('/api/status'));
  assert.ok(appJs.includes('/api/weather'));
  assert.ok(appJs.includes('requestDevice'));

  // 前端不得出现 token 名称或 SET_CONFIG 命令
  for (const file of ['index.html', 'app.js', 'style.css']) {
    const text = readFileSync(join(WORKER_ROOT, 'public', file), 'utf8');
    assert.ok(!text.includes('CAIYUN_TOKEN'), `${file} 不应出现 CAIYUN_TOKEN`);
    assert.ok(!text.includes('GATEWAY_WS_TOKEN'), `${file} 不应出现 GATEWAY_WS_TOKEN`);
    assert.ok(!/\bSET_CONFIG\b/.test(text), `${file} 不得提供 SET_CONFIG`);
  }
  const sessionJs = readFileSync(join(WORKER_ROOT, 'public', 'js', 'ble', 'session.js'), 'utf8');
  assert.ok(!/\bSET_CONFIG\b/.test(sessionJs));
  assert.ok(!/0x90/.test(sessionJs));
});
