#!/usr/bin/env node
// 生成 public/preview.html：本地双击即可查看 648×480 三色天气页（内置假数据位图，无网络/无依赖）。
// 用法：node scripts/build-preview.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeWeather } from '../src/weather/caiyun.ts';
import { renderWeather, WEATHER_HEIGHT, WEATHER_WIDTH } from '../src/render/templates/weather.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..', 'public', 'preview.html');
const OUT_PNG = resolve(HERE, '..', 'public', 'preview.png');
const NOW = new Date('2026-10-09T10:15:00+08:00');

function isoHours(startMs, count) {
  return Array.from({ length: count }, (_, i) =>
    new Date(startMs + i * 3600_000).toISOString(),
  );
}

function makeRawWeather(kind) {
  const startMs = new Date('2026-10-09T10:00:00+08:00').getTime();
  const hours = isoHours(startMs, 18);
  const baseTemps = [20, 20, 19, 19, 18, 17, 16, 16, 15, 15, 15, 16, 17, 19, 22, 24, 26, 26];
  const rainProbs = [0.55, 0.6, 0.65, 0.7, 0.75, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1, 0.05, 0, 0, 0, 0];

  const rain = kind === 'rain';
  const degrade = kind === 'degrade';

  const realtime = {
    temperature: rain ? 17 : 20,
    apparent_temperature: rain ? 15 : 17,
    humidity: rain ? 0.82 : 0.29,
    skycon: rain ? 'LIGHT_RAIN' : 'CLEAR_NIGHT',
    wind: { speed: rain ? 4.2 : 2.2, direction: rain ? 180 : 225 },
  };
  if (!degrade) realtime.precipitation = { local: { intensity: 0 } };

  const hourly = {
    temperature: baseTemps.map((v, i) => ({
      datetime: hours[i],
      value: rain ? v - 3 : v,
    })),
    precipitation: baseTemps.map((_, i) => {
      if (degrade) return { datetime: hours[i], value: 0 };
      if (rain) return { datetime: hours[i], value: rainProbs[i] > 0 ? 0.2 : 0, probability: rainProbs[i] };
      return { datetime: hours[i], value: 0, probability: 0 };
    }),
  };

  const dates = ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12'];
  const daily = {
    temperature: dates.map((date, i) => ({
      date,
      min: rain ? [12, 12, 13, 14][i] : [14, 14, 14, 15][i],
      max: rain ? [21, 22, 23, 24][i] : [26, 27, 26, 26][i],
    })),
    skycon: dates.map((date, i) => ({
      date,
      value: rain
        ? ['LIGHT_RAIN', 'MODERATE_RAIN', 'CLOUDY', 'PARTLY_CLOUDY_DAY'][i]
        : ['CLEAR_NIGHT', 'CLEAR_DAY', 'CLEAR_DAY', 'PARTLY_CLOUDY_DAY'][i],
    })),
  };

  const result = {
    realtime,
    hourly,
    daily,
    forecast_keypoint: '未来两小时不会下雨，放心出门吧',
  };
  if (!degrade) result.minutely = { probability: [rain ? 0.65 : 0, 0, 0, 0] };

  return {
    status: 'ok',
    api_version: 'v2.6',
    result,
  };
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** 把三色位平面转成标准 PNG（无第三方依赖，供本地查看/截图）。 */
function planesToPng(planes, width, height) {
  const byteWidth = Math.ceil(width / 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const idx = y * byteWidth + (x >> 3);
      const mask = 1 << (7 - (x & 7));
      const b = (planes.black[idx] & mask) !== 0;
      const r = (planes.red[idx] & mask) !== 0;
      const o = rowStart + 1 + x * 3;
      if (b && r) { raw[o] = 255; raw[o + 1] = 255; raw[o + 2] = 255; }
      else if (!b && r) { raw[o] = 24; raw[o + 1] = 24; raw[o + 2] = 24; }
      else { raw[o] = 195; raw[o + 1] = 48; raw[o + 2] = 48; }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const cases = [
  {
    key: 'standard',
    label: '标准（晴天 · 电量区留白）',
    city: '北京',
    raw: makeRawWeather('standard'),
  },
  {
    key: 'rain',
    label: '降水示例（红色降水柱）',
    city: '上海',
    raw: makeRawWeather('rain'),
  },
  {
    key: 'degrade',
    label: '缺字段（无降水概率）',
    city: '北京',
    raw: makeRawWeather('degrade'),
  },
];

const previews = {};
for (const c of cases) {
  const vm = normalizeWeather(c.raw, c.city, NOW);
  const bmp = renderWeather(vm, { now: NOW });
  const planes = bmp.toPlanes();
  previews[c.key] = {
    label: c.label,
    black: Buffer.from(planes.black).toString('base64'),
    red: Buffer.from(planes.red).toString('base64'),
  };
}

const standardCase = cases.find((c) => c.key === 'standard');
const standardVm = normalizeWeather(standardCase.raw, standardCase.city, NOW);
const standardPlanes = renderWeather(standardVm, { now: NOW }).toPlanes();

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>epd-dashboard · 5.83&quot; 天气模板本地预览</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 24px;
    font: 14px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #f4f5f7; color: #222;
  }
  main { max-width: 720px; margin: 0 auto; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .sub { margin: 0 0 16px; color: #666; font-size: 12px; }
  .tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .tabs button {
    border: 1px solid #bbb; background: #fff; color: #222;
    padding: 6px 12px; border-radius: 6px; cursor: pointer; font: inherit;
  }
  .tabs button.active { background: #1f2937; color: #fff; border-color: #1f2937; }
  .frame {
    display: inline-block; padding: 10px; background: #fff;
    border: 1px solid #d0d4da; border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0,0,0,.08);
  }
  canvas {
    display: block; width: ${WEATHER_WIDTH}px; height: ${WEATHER_HEIGHT}px;
    max-width: 100%; height: auto; aspect-ratio: ${WEATHER_WIDTH} / ${WEATHER_HEIGHT};
    image-rendering: pixelated; image-rendering: crisp-edges;
    background: #fff;
  }
  .foot { color: #777; font-size: 12px; margin-top: 12px; }
</style>
</head>
<body>
<main>
  <h1>epd-dashboard · 5.83&quot; 天气模板（${WEATHER_WIDTH}×${WEATHER_HEIGHT}）</h1>
  <p class="sub">假数据本地预览 · 三色位图由 Worker 同构渲染代码生成 · 版式见 Doc/PLAN-Worker.md §4</p>
  <div class="tabs" id="tabs"></div>
  <div class="frame"><canvas id="epd" width="${WEATHER_WIDTH}" height="${WEATHER_HEIGHT}"></canvas></div>
  <p class="foot">当前：<span id="caption"></span></p>
</main>
<script>
const W = ${WEATHER_WIDTH}, H = ${WEATHER_HEIGHT}, BW = Math.ceil(W / 8);
const PREVIEWS = ${JSON.stringify(previews)};

function decodeBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const canvas = document.getElementById('epd');
const ctx = canvas.getContext('2d');
const img = ctx.createImageData(W, H);
const data = img.data;

function draw(key) {
  const p = PREVIEWS[key];
  if (!p) return;
  const black = decodeBase64(p.black);
  const red = decodeBase64(p.red);
  for (let y = 0; y < H; y++) {
    const row = y * BW;
    for (let x = 0; x < W; x++) {
      const mask = 1 << (7 - (x & 7));
      const idx = row + (x >> 3);
      const b = (black[idx] & mask) !== 0;
      const r = (red[idx] & mask) !== 0;
      const o = (y * W + x) * 4;
      let R, G, B;
      if (b && r) { R = 255; G = 255; B = 255; }        // 白
      else if (!b && r) { R = 24; G = 24; B = 24; }     // 黑
      else { R = 195; G = 48; B = 48; }                  // 红（black=0, red=0）
      data[o] = R; data[o + 1] = G; data[o + 2] = B; data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  document.getElementById('caption').textContent = p.label;
  for (const btn of document.querySelectorAll('#tabs button')) {
    btn.classList.toggle('active', btn.dataset.key === key);
  }
}

const tabs = document.getElementById('tabs');
for (const [key, p] of Object.entries(PREVIEWS)) {
  const btn = document.createElement('button');
  btn.dataset.key = key;
  btn.textContent = p.label;
  btn.addEventListener('click', () => draw(key));
  tabs.appendChild(btn);
}
draw('standard');
</script>
</body>
</html>
`;

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, html, 'utf8');
writeFileSync(OUT_PNG, planesToPng(standardPlanes, WEATHER_WIDTH, WEATHER_HEIGHT));
console.error(`已生成 ${OUT}（${cases.length} 个预览场景，${(html.length / 1024).toFixed(1)} KB）及 ${OUT_PNG}`);
