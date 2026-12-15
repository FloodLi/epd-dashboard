// 彩云天气 v2.6 客户端 + 归一化（Worker / Node 测试均可运行，只依赖标准 fetch / URL）。
// 注意：token 只出现在请求 URL 路径中，不写日志、不写错误信息、不下发前端。

import type { DailyWeather, HourlyWeather, WeatherVM } from './types.ts';

export const CAIYUN_API_BASE = 'https://api.caiyunapp.com/v2.6';
export const CAIYUN_CACHE_TTL_SECONDS = 600;
export const CAIYUN_TIMEOUT_MS = 8000;

export class WeatherError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = 'WeatherError';
    this.code = code;
  }
}

interface CaiyunParams {
  token: string;
  lon: number;
  lat: number;
  city: string;
  now?: Date;
  timeoutMs?: number;
  /** 首次失败后再试的次数，默认 1（共 2 次请求）。 */
  retries?: number;
  fetchImpl?: typeof fetch;
}

type JsonObject = Record<string, unknown>;

function isObject(v: unknown): v is JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asObject(v: unknown): JsonObject {
  return isObject(v) ? v : {};
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

/** 彩云概率既可能是 0~1，也可能是 0~100；统一归一到 0~100 整数。 */
export function normalizeProbabilityPct(v: unknown): number | null {
  const n = finiteNumber(v);
  if (n === null) return null;
  const pct = n <= 1 && n >= 0 ? n * 100 : n;
  return clampPct(pct);
}

function parseDateOnly(s: string): Date | null {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) return null;
  // 取 UTC 04:00 = 北京时间当天 12:00，避免时区转换把日期推前一天
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 4, 0, 0));
}

function parseDateTime(v: unknown, fallback: Date): Date {
  const s = asString(v);
  if (!s) return fallback;
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return fallback;
  return d;
}

export function buildWeatherUrl(token: string, lon: number, lat: number): string {
  if (!token) throw new WeatherError('BAD_TOKEN', 'CAIYUN_TOKEN 未配置');
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    throw new WeatherError('BAD_COORDS', '经纬度非法');
  }
  const url = new URL(`${CAIYUN_API_BASE}/${encodeURIComponent(token)}/${lon},${lat}/weather`);
  url.searchParams.set('lang', 'zh_CN');
  url.searchParams.set('unit', 'metric');
  url.searchParams.set('alert', 'true');
  url.searchParams.set('dailysteps', '4');
  url.searchParams.set('hourlysteps', '24');
  return url.toString();
}

interface PrecipFields {
  precipNowPct: number | null;
  hourlyPct: (number | null)[];
}

/**
 * 降水概率降级链（§4.4）：
 *   1. minutely.probability[0]
 *   2. hourly.precipitation[0].probability
 *   3. realtime.precipitation.local.intensity > 0 ? 100 : 0
 *   4. null（模板隐藏该行、不画降水柱）
 */
export function resolvePrecipitation(result: JsonObject, realtime: JsonObject): PrecipFields {
  const minutely = asObject(result.minutely);
  const minutelyProb = asArray(minutely.probability);
  const hourly = asObject(result.hourly);
  const hourlyPrecip = asArray(hourly.precipitation);

  const hourlyPct = asArray(hourly.temperature).slice(0, 18).map((_, i) => {
    const item = asObject(hourlyPrecip[i]);
    return normalizeProbabilityPct(item.probability);
  });

  let precipNowPct = normalizeProbabilityPct(minutelyProb[0]);

  if (precipNowPct === null) {
    const firstHourly = asObject(hourlyPrecip[0]);
    precipNowPct = normalizeProbabilityPct(firstHourly.probability);
  }

  if (precipNowPct === null) {
    const realtimePrecip = asObject(asObject(realtime.precipitation).local);
    const intensity = finiteNumber(realtimePrecip.intensity);
    if (intensity !== null) precipNowPct = intensity > 0 ? 100 : 0;
  }

  return { precipNowPct, hourlyPct };
}

/** 把彩云原始响应转成模板使用的 WeatherVM；字段缺失按降级链处理。 */
export function normalizeWeather(payload: unknown, city: string, now: Date = new Date()): WeatherVM {
  const root = asObject(payload);
  if (root.status !== undefined && root.status !== 'ok') {
    const msg = asString(root.error) || '彩云返回非 ok 状态';
    throw new WeatherError('API_ERROR', msg);
  }
  const result = asObject(root.result);
  const realtime = asObject(result.realtime);
  if (Object.keys(realtime).length === 0) {
    throw new WeatherError('BAD_PAYLOAD', '彩云响应缺少 realtime');
  }

  const temp = finiteNumber(realtime.temperature);
  if (temp === null) {
    throw new WeatherError('BAD_PAYLOAD', '彩云响应缺少 realtime.temperature');
  }
  const apparent = finiteNumber(realtime.apparent_temperature) ?? temp;

  const humidityRaw = finiteNumber(realtime.humidity) ?? 0;
  const humidityPct = clampPct(humidityRaw <= 1 ? humidityRaw * 100 : humidityRaw);

  const wind = asObject(realtime.wind);
  const windSpeedMs = finiteNumber(wind.speed) ?? 0;
  // 兼容 direction（度）与 wind_direction
  const windDirDeg = finiteNumber(wind.direction) ?? finiteNumber(realtime.wind_direction) ?? 0;

  const skycon = asString(realtime.skycon) || 'UNKNOWN';

  const hourlyObj = asObject(result.hourly);
  const hourlyTemps = asArray(hourlyObj.temperature);
  const hourlyPrecip = asArray(hourlyObj.precipitation);
  const { precipNowPct } = resolvePrecipitation(result, realtime);

  const fallbackStart = new Date(now.getTime());
  const hourly: HourlyWeather[] = [];
  for (let i = 0; i < hourlyTemps.length && hourly.length < 18; i++) {
    const item = asObject(hourlyTemps[i]);
    const t = finiteNumber(item.value);
    if (t === null) continue;
    const at = parseDateTime(item.datetime, new Date(fallbackStart.getTime() + i * 3600_000));
    const pItem = asObject(hourlyPrecip[i]);
    hourly.push({ at, temp: t, precipPct: normalizeProbabilityPct(pItem.probability) });
  }

  const dailyObj = asObject(result.daily);
  const dailyTemps = asArray(dailyObj.temperature);
  const dailySkycons = asArray(dailyObj.skycon);
  const skyByDate = new Map<string, string>();
  for (const raw of dailySkycons) {
    const item = asObject(raw);
    const date = asString(item.date);
    const value = asString(item.value);
    if (date && value) skyByDate.set(date, value);
  }

  const daily: DailyWeather[] = [];
  for (let i = 0; i < dailyTemps.length && daily.length < 4; i++) {
    const item = asObject(dailyTemps[i]);
    const min = finiteNumber(item.min);
    const max = finiteNumber(item.max);
    if (min === null || max === null) continue;
    const dateStr = asString(item.date);
    const parsed = parseDateOnly(dateStr);
    const fallbackDay = new Date(now.getTime() + i * 86_400_000);
    const at = parsed ?? fallbackDay;
    const skyItem = asObject(dailySkycons[i]);
    const skycon = skyByDate.get(dateStr) || asString(skyItem.value) || 'UNKNOWN';
    daily.push({ at, skycon, min, max });
  }

  const today = daily[0];
  const todayMin = today ? today.min : temp;
  const todayMax = today ? today.max : temp;

  return {
    city,
    updatedAt: new Date(now.getTime()),
    skycon,
    temp,
    apparent,
    humidityPct,
    windDirDeg,
    windSpeedMs,
    precipNowPct,
    todayMin,
    todayMax,
    hourly,
    daily,
    keypoint: asString(result.forecast_keypoint),
  };
}

/** 请求彩云综合天气；超时/网络错误/非 ok 重试 1 次。 */
export async function fetchWeather(params: CaiyunParams): Promise<WeatherVM> {
  const {
    token,
    lon,
    lat,
    city,
    now = new Date(),
    timeoutMs = CAIYUN_TIMEOUT_MS,
    retries = 1,
    fetchImpl = globalThis.fetch,
  } = params;

  if (typeof fetchImpl !== 'function') throw new WeatherError('NO_FETCH', '当前环境不支持 fetch');
  const url = buildWeatherUrl(token, lon, lat);
  const maxAttempts = Math.max(1, retries + 1);
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        let detail = '';
        try {
          const body = asObject(await res.json());
          detail = asString(body.error);
        } catch {
          // 响应体不是 JSON 时只保留状态码
        }
        throw new WeatherError(`HTTP_${res.status}`, detail || `HTTP ${res.status}`);
      }

      let payload: unknown;
      try {
        payload = await res.json();
      } catch {
        throw new WeatherError('BAD_JSON', '彩云响应不是合法 JSON');
      }
      return normalizeWeather(payload, city, now);
    } catch (err) {
      lastError = err;
      if (attempt + 1 >= maxAttempts) break;
    }
  }

  if (lastError instanceof WeatherError) throw lastError;
  const name = lastError instanceof Error ? lastError.name : 'unknown';
  throw new WeatherError('NETWORK_ERROR', `彩云请求失败: ${name}`);
}
