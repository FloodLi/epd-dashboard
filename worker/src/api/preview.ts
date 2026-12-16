// /api/preview：把模板渲染为 1bpp 三色 PNG（调试用，见 Doc/PLAN-Worker.md §9.4）。
// PNG 编码只用标准 CompressionStream('deflate') + 手写 CRC32，无第三方依赖。

import type { Env } from '../env.ts';
import { renderTemplate, TEMPLATE_NAMES, type TemplateName } from '../render/templates/index.ts';
import type { WeatherVM } from '../weather/types.ts';
import { fetchWeather } from '../weather/caiyun.ts';
import { createSampleWeather } from '../weather/sample.ts';
import { errorResponse, jsonResponse } from './http.ts';

export { createSampleWeather };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u32be(v: number): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = (v >>> 24) & 0xff;
  b[1] = (v >>> 16) & 0xff;
  b[2] = (v >>> 8) & 0xff;
  b[3] = v & 0xff;
  return b;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]);
  const body = new Uint8Array(typeBytes.length + data.length);
  body.set(typeBytes, 0);
  body.set(data, typeBytes.length);
  const out = new Uint8Array(4 + body.length + 4);
  out.set(u32be(data.length), 0);
  out.set(body, 4);
  out.set(u32be(crc32(body)), 4 + body.length);
  return out;
}

async function deflateZlib(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw.buffer as ArrayBuffer]).stream().pipeThrough(new CompressionStream('deflate'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

/** 三色位平面 → RGB PNG（白 / 黑 / 红；与 public/preview.png 同配色）。 */
export async function planesToPng(
  black: Uint8Array,
  red: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const byteWidth = Math.ceil(width / 8);
  if (black.length < byteWidth * height || red.length < byteWidth * height) {
    throw new RangeError('位平面长度不足');
  }
  const stride = width * 3 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const idx = y * byteWidth + (x >> 3);
      const mask = 1 << (7 - (x & 7));
      const b = (black[idx]! & mask) !== 0;
      const r = (red[idx]! & mask) !== 0;
      const o = rowStart + 1 + x * 3;
      if (b && r) {
        raw[o] = 255;
        raw[o + 1] = 255;
        raw[o + 2] = 255;
      } else if (!b && r) {
        raw[o] = 24;
        raw[o + 1] = 24;
        raw[o + 2] = 24;
      } else {
        raw[o] = 195;
        raw[o + 1] = 48;
        raw[o + 2] = 48;
      }
    }
  }
  const ihdr = new Uint8Array(13);
  ihdr.set(u32be(width), 0);
  ihdr.set(u32be(height), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = await deflateZlib(raw);
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** GET /api/preview?template=weather&city=北京[&lon=116.4&lat=39.9] → image/png（其余模板用示例数据） */
export async function handlePreview(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return errorResponse('method not allowed', 405, { allow: 'GET, HEAD' });
  }
  const url = new URL(req.url);
  const templateRaw = url.searchParams.get('template') ?? 'weather';
  if (!(TEMPLATE_NAMES as readonly string[]).includes(templateRaw)) {
    return errorResponse(`未知模板: ${templateRaw}`, 400);
  }
  const template = templateRaw as TemplateName;
  const city = (url.searchParams.get('city') ?? '北京').trim().slice(0, 32) || '北京';

  let vm: WeatherVM | null = null;
  const lonRaw = url.searchParams.get('lon');
  const latRaw = url.searchParams.get('lat');
  const lon = lonRaw !== null && lonRaw !== '' ? Number(lonRaw) : NaN;
  const lat = latRaw !== null && latRaw !== '' ? Number(latRaw) : NaN;
  if (Number.isFinite(lon) && Number.isFinite(lat) && env.CAIYUN_TOKEN) {
    try {
      vm = await fetchWeather({ token: env.CAIYUN_TOKEN, lon, lat, city, now: new Date() });
    } catch {
      vm = null;
    }
  }
  if (!vm) vm = createSampleWeather(city, new Date());

  try {
    const bmp = renderTemplate({ template, weather: vm, now: vm.updatedAt });
    const planes = bmp.toPlanes();
    const png = await planesToPng(planes.black, planes.red, bmp.width, bmp.height);
    return new Response(req.method === 'HEAD' ? null : png, {
      status: 200,
      headers: {
        'content-type': 'image/png',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    console.error('preview error:', err instanceof Error ? err.message : String(err));
    return jsonResponse({ ok: false, error: '预览渲染失败' }, 500);
  }
}
