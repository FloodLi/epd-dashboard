// GET /api/weather?alias=p1 或 ?city=北京&lon=116.4&lat=39.9
// 返回归一化后的 WeatherVM（JSON，时间为 epoch ms），供管理页同构渲染 / 直推使用。
// 彩云 token 只在 Worker 内使用；请求失败或无 token / 坐标时回退示例数据（source=sample）。

import type { Env } from '../env.ts';
import { fetchWeather } from '../weather/caiyun.ts';
import { serializeWeatherVM } from '../weather/json.ts';
import { createSampleWeather } from '../weather/sample.ts';
import type { WeatherVM } from '../weather/types.ts';
import { isValidAlias } from './devices.ts';
import { errorResponse, jsonResponse } from './http.ts';

interface LocationRow {
  location_name: string | null;
  location_lon: number | null;
  location_lat: number | null;
}

function parseCoord(raw: string | null, min: number, max: number): number | null {
  if (raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

export async function handleWeather(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'GET') {
    return errorResponse('method not allowed', 405, { allow: 'GET' });
  }
  const url = new URL(req.url);
  const alias = url.searchParams.get('alias');

  let city = (url.searchParams.get('city') ?? '北京').trim().slice(0, 32) || '北京';
  let lon: number | null = parseCoord(url.searchParams.get('lon'), -180, 180);
  let lat: number | null = parseCoord(url.searchParams.get('lat'), -90, 90);

  if (alias !== null && alias !== '') {
    if (!isValidAlias(alias)) return errorResponse('alias 格式非法', 400);
    try {
      const row = await env.DB.prepare(
        'SELECT location_name, location_lon, location_lat FROM devices WHERE alias = ?',
      )
        .bind(alias)
        .first<LocationRow>();
      if (!row) return errorResponse(`设备不存在: ${alias}`, 404);
      city = (row.location_name ?? '').trim().slice(0, 32) || '北京';
      lon = typeof row.location_lon === 'number' && Number.isFinite(row.location_lon) ? row.location_lon : null;
      lat = typeof row.location_lat === 'number' && Number.isFinite(row.location_lat) ? row.location_lat : null;
    } catch (err) {
      console.error('weather device query error:', err instanceof Error ? err.message : String(err));
      return errorResponse('设备查询失败', 500);
    }
  }

  let vm: WeatherVM | null = null;
  let source: 'caiyun' | 'sample' = 'sample';
  if (env.CAIYUN_TOKEN && lon !== null && lat !== null) {
    try {
      vm = await fetchWeather({ token: env.CAIYUN_TOKEN, lon, lat, city, now: new Date() });
      source = 'caiyun';
    } catch {
      // 不记录异常详情，避免任何凭据/URL 泄漏到日志；直接回退示例数据
      vm = null;
    }
  }
  if (!vm) vm = createSampleWeather(city, new Date());

  return jsonResponse({ ok: true, source, weather: serializeWeatherVM(vm) });
}
