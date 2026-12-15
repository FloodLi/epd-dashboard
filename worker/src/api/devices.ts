// /api/devices CRUD（D1，见 Doc/PLAN-Worker.md §6.2）。
// 支持：
//   GET    /api/devices              列表
//   GET    /api/devices/:alias       单条
//   POST   /api/devices              新建
//   PATCH  /api/devices[/:alias]     部分更新（alias 也可放 body/query）
//   DELETE /api/devices[/:alias]     删除（alias 也可放 query/body）
// 字段使用与 D1 一致的 snake_case；也兼容 camelCase 输入。

import type { Env } from '../env.ts';
import { TEMPLATE_NAMES, type TemplateName } from '../render/templates/index.ts';
import { errorResponse, jsonResponse, readJsonObject } from './http.ts';

export interface DeviceRow {
  alias: string;
  name: string;
  adv_name: string | null;
  mac: string | null;
  model_id: number;
  width: number;
  height: number;
  color: number;
  template: string;
  location_name: string | null;
  location_lon: number | null;
  location_lat: number | null;
  sort_order: number;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export const ALIAS_PATTERN = /^[a-z0-9_-]{1,32}$/;
export const ADV_NAME_PATTERN = /^NRF_EPD_[0-9A-F]{4}$/;
const MAC_PATTERN = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

export function isValidAlias(alias: unknown): alias is string {
  return typeof alias === 'string' && ALIAS_PATTERN.test(alias);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pick(body: Record<string, unknown>, snake: string, camel?: string): { present: boolean; value: unknown } {
  if (Object.prototype.hasOwnProperty.call(body, snake)) return { present: true, value: body[snake] };
  if (camel && Object.prototype.hasOwnProperty.call(body, camel)) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

function validateName(v: unknown): Valid<string> {
  if (typeof v !== 'string') return { ok: false, error: 'name 必须是字符串' };
  const name = v.trim();
  if (!name) return { ok: false, error: 'name 不能为空' };
  if (name.length > 64) return { ok: false, error: 'name 不能超过 64 字符' };
  return { ok: true, value: name };
}

function validateAdvName(v: unknown): Valid<string | null> {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false, error: 'adv_name 必须是字符串或 null' };
  const s = v.trim().toUpperCase();
  if (!s) return { ok: true, value: null };
  if (!ADV_NAME_PATTERN.test(s)) {
    return { ok: false, error: 'adv_name 必须形如 NRF_EPD_ABCD（4 位十六进制）' };
  }
  return { ok: true, value: s };
}

function validateMac(v: unknown): Valid<string | null> {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false, error: 'mac 必须是字符串或 null' };
  const s = v.trim();
  if (!s) return { ok: true, value: null };
  if (!MAC_PATTERN.test(s)) return { ok: false, error: 'mac 格式应为 AA:BB:CC:DD:EE:FF' };
  return { ok: true, value: s.toUpperCase() };
}

function validateInt(v: unknown, field: string, min: number, max: number): Valid<number> {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    return { ok: false, error: `${field} 必须是 ${min}~${max} 的整数` };
  }
  return { ok: true, value: n };
}

function validateNullableNumber(v: unknown, field: string, min: number, max: number): Valid<number | null> {
  if (v === null || v === undefined || v === '') return { ok: true, value: null };
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) {
    return { ok: false, error: `${field} 必须是 ${min}~${max} 的数字或 null` };
  }
  return { ok: true, value: n };
}

function validateLocationName(v: unknown): Valid<string | null> {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false, error: 'location_name 必须是字符串或 null' };
  const s = v.trim();
  if (s.length > 64) return { ok: false, error: 'location_name 不能超过 64 字符' };
  return { ok: true, value: s || null };
}

function validateTemplate(v: unknown): Valid<TemplateName> {
  if (typeof v !== 'string' || !(TEMPLATE_NAMES as readonly string[]).includes(v)) {
    return { ok: false, error: `template 必须是已支持模板之一：${TEMPLATE_NAMES.join(', ')}` };
  }
  return { ok: true, value: v as TemplateName };
}

function validateEnabled(v: unknown): Valid<number> {
  if (v === true || v === 1 || v === '1' || v === 'true') return { ok: true, value: 1 };
  if (v === false || v === 0 || v === '0' || v === 'false') return { ok: true, value: 0 };
  return { ok: false, error: 'enabled 必须是 0/1 或布尔值' };
}

function validateModelId(v: unknown): Valid<number> {
  const r = validateInt(v, 'model_id', 0, 255);
  if (!r.ok) return r;
  if (r.value !== 16 && r.value !== 17) {
    return { ok: false, error: 'model_id 仅支持 16（0x10 三色）或 17（0x11 黑白）' };
  }
  return r;
}

function pathAlias(url: URL): string | null {
  const prefix = '/api/devices/';
  if (!url.pathname.startsWith(prefix)) return null;
  const rest = url.pathname.slice(prefix.length);
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return '';
  }
}

async function getDevice(env: Env, alias: string): Promise<DeviceRow | null> {
  const row = await env.DB.prepare('SELECT * FROM devices WHERE alias = ?').bind(alias).first<DeviceRow>();
  return row ?? null;
}

async function checkAdvConflict(env: Env, advName: string | null, excludeAlias?: string): Promise<boolean> {
  if (!advName) return false;
  const row = excludeAlias
    ? await env.DB.prepare('SELECT alias FROM devices WHERE adv_name = ? AND alias != ?')
        .bind(advName, excludeAlias)
        .first<{ alias: string }>()
    : await env.DB.prepare('SELECT alias FROM devices WHERE adv_name = ?')
        .bind(advName)
        .first<{ alias: string }>();
  return !!row;
}

async function handleCreate(req: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(req);
  if (!body.ok) return errorResponse(body.error, 400);
  const b = body.value;

  const aliasRaw = b.alias;
  if (!isValidAlias(aliasRaw)) {
    return errorResponse('alias 必须匹配 ^[a-z0-9_-]{1,32}$', 400);
  }
  const alias = aliasRaw;

  const nameR = validateName(b.name);
  if (!nameR.ok) return errorResponse(nameR.error, 400);

  const advR = validateAdvName(pick(b, 'adv_name', 'advName').value);
  if (!advR.ok) return errorResponse(advR.error, 400);

  const macR = validateMac(pick(b, 'mac').value);
  if (!macR.ok) return errorResponse(macR.error, 400);

  const modelR = validateModelId(pick(b, 'model_id', 'modelId').value ?? 16);
  if (!modelR.ok) return errorResponse(modelR.error, 400);
  const modelId = modelR.value;

  const widthR = validateInt(pick(b, 'width').value ?? 648, 'width', 1, 4096);
  if (!widthR.ok) return errorResponse(widthR.error, 400);
  const heightR = validateInt(pick(b, 'height').value ?? 480, 'height', 1, 4096);
  if (!heightR.ok) return errorResponse(heightR.error, 400);

  const defaultColor = modelId === 17 ? 1 : 2;
  const colorR = validateInt(pick(b, 'color').value ?? defaultColor, 'color', 1, 4);
  if (!colorR.ok) return errorResponse(colorR.error, 400);

  const templateR = validateTemplate(pick(b, 'template').value ?? 'weather');
  if (!templateR.ok) return errorResponse(templateR.error, 400);

  const locNameR = validateLocationName(pick(b, 'location_name', 'locationName').value);
  if (!locNameR.ok) return errorResponse(locNameR.error, 400);
  const lonR = validateNullableNumber(pick(b, 'location_lon', 'locationLon').value, 'location_lon', -180, 180);
  if (!lonR.ok) return errorResponse(lonR.error, 400);
  const latR = validateNullableNumber(pick(b, 'location_lat', 'locationLat').value, 'location_lat', -90, 90);
  if (!latR.ok) return errorResponse(latR.error, 400);

  const sortR = validateInt(pick(b, 'sort_order', 'sortOrder').value ?? 0, 'sort_order', -1_000_000, 1_000_000);
  if (!sortR.ok) return errorResponse(sortR.error, 400);

  const enabledR = validateEnabled(pick(b, 'enabled').value ?? 1);
  if (!enabledR.ok) return errorResponse(enabledR.error, 400);

  const existing = await getDevice(env, alias);
  if (existing) return errorResponse(`alias 已存在: ${alias}`, 409);
  if (await checkAdvConflict(env, advR.value)) {
    return errorResponse(`adv_name 已被其它设备占用: ${advR.value}`, 409);
  }

  const now = Date.now();
  try {
    await env.DB.prepare(
      `INSERT INTO devices
        (alias, name, adv_name, mac, model_id, width, height, color, template,
         location_name, location_lon, location_lat, sort_order, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        alias,
        nameR.value,
        advR.value,
        macR.value,
        modelId,
        widthR.value,
        heightR.value,
        colorR.value,
        templateR.value,
        locNameR.value,
        lonR.value,
        latR.value,
        sortR.value,
        enabledR.value,
        now,
        now,
      )
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE|PRIMARY KEY/i.test(msg)) {
      return errorResponse('alias 或 adv_name 冲突', 409);
    }
    return errorResponse('写入设备失败', 500);
  }

  const created = await getDevice(env, alias);
  return jsonResponse({ ok: true, device: created }, 201);
}

async function handleUpdate(req: Request, env: Env, url: URL): Promise<Response> {
  const body = await readJsonObject(req);
  if (!body.ok) return errorResponse(body.error, 400);
  const b = body.value;

  const aliasCandidate = pathAlias(url) ?? url.searchParams.get('alias') ?? (typeof b.alias === 'string' ? b.alias : null);
  if (!isValidAlias(aliasCandidate)) {
    return errorResponse('缺少合法 alias（路径 / query / body）', 400);
  }
  const alias = aliasCandidate;

  const existing = await getDevice(env, alias);
  if (!existing) return errorResponse(`设备不存在: ${alias}`, 404);

  const sets: string[] = [];
  const values: unknown[] = [];
  const add = (column: string, value: unknown): void => {
    sets.push(`${column} = ?`);
    values.push(value);
  };

  const nameF = pick(b, 'name');
  if (nameF.present) {
    const r = validateName(nameF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    add('name', r.value);
  }

  const advF = pick(b, 'adv_name', 'advName');
  if (advF.present) {
    const r = validateAdvName(advF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    if (await checkAdvConflict(env, r.value, alias)) {
      return errorResponse(`adv_name 已被其它设备占用: ${r.value}`, 409);
    }
    add('adv_name', r.value);
  }

  const macF = pick(b, 'mac');
  if (macF.present) {
    const r = validateMac(macF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    add('mac', r.value);
  }

  const modelF = pick(b, 'model_id', 'modelId');
  if (modelF.present) {
    const r = validateModelId(modelF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    add('model_id', r.value);
  }

  for (const [snake, camel, min, max] of [
    ['width', undefined, 1, 4096],
    ['height', undefined, 1, 4096],
    ['color', undefined, 1, 4],
    ['sort_order', 'sortOrder', -1_000_000, 1_000_000],
  ] as const) {
    const f = pick(b, snake, camel);
    if (f.present) {
      const r = validateInt(f.value, snake, min, max);
      if (!r.ok) return errorResponse(r.error, 400);
      add(snake, r.value);
    }
  }

  const tplF = pick(b, 'template');
  if (tplF.present) {
    const r = validateTemplate(tplF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    add('template', r.value);
  }

  const locNameF = pick(b, 'location_name', 'locationName');
  if (locNameF.present) {
    const r = validateLocationName(locNameF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    add('location_name', r.value);
  }

  const lonF = pick(b, 'location_lon', 'locationLon');
  if (lonF.present) {
    const r = validateNullableNumber(lonF.value, 'location_lon', -180, 180);
    if (!r.ok) return errorResponse(r.error, 400);
    add('location_lon', r.value);
  }

  const latF = pick(b, 'location_lat', 'locationLat');
  if (latF.present) {
    const r = validateNullableNumber(latF.value, 'location_lat', -90, 90);
    if (!r.ok) return errorResponse(r.error, 400);
    add('location_lat', r.value);
  }

  const enabledF = pick(b, 'enabled');
  if (enabledF.present) {
    const r = validateEnabled(enabledF.value);
    if (!r.ok) return errorResponse(r.error, 400);
    add('enabled', r.value);
  }

  if (sets.length === 0) return errorResponse('没有可更新字段', 400);

  add('updated_at', Date.now());
  values.push(alias);
  await env.DB.prepare(`UPDATE devices SET ${sets.join(', ')} WHERE alias = ?`)
    .bind(...values)
    .run();

  const updated = await getDevice(env, alias);
  return jsonResponse({ ok: true, device: updated });
}

async function handleDelete(req: Request, env: Env, url: URL): Promise<Response> {
  let body: Record<string, unknown> = {};
  const text = await req.text().catch(() => '');
  if (text.trim()) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (isObject(parsed)) body = parsed;
    } catch {
      return errorResponse('请求体不是合法 JSON', 400);
    }
  }
  const aliasCandidate = pathAlias(url) ?? url.searchParams.get('alias') ?? (typeof body.alias === 'string' ? body.alias : null);
  if (!isValidAlias(aliasCandidate)) {
    return errorResponse('缺少合法 alias（路径 / query / body）', 400);
  }
  const alias = aliasCandidate;

  const existing = await getDevice(env, alias);
  if (!existing) return errorResponse(`设备不存在: ${alias}`, 404);

  await env.DB.prepare('DELETE FROM devices WHERE alias = ?').bind(alias).run();
  return jsonResponse({ ok: true, alias });
}

/** /api/devices 路由入口（含 /api/devices/:alias）。 */
export async function handleDevices(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const method = req.method.toUpperCase();
  const itemAlias = pathAlias(url);

  try {
    if (method === 'GET') {
      const alias = itemAlias ?? url.searchParams.get('alias');
      if (alias) {
        if (!isValidAlias(alias)) return errorResponse('alias 格式非法', 400);
        const device = await getDevice(env, alias);
        if (!device) return errorResponse(`设备不存在: ${alias}`, 404);
        return jsonResponse({ ok: true, device });
      }
      const { results } = await env.DB.prepare('SELECT * FROM devices ORDER BY sort_order, alias').all<DeviceRow>();
      return jsonResponse({ ok: true, devices: results ?? [] });
    }

    if (method === 'POST') {
      if (itemAlias) return errorResponse('新建设备请 POST /api/devices，不要在路径里带 alias', 400);
      return await handleCreate(req, env);
    }

    if (method === 'PATCH') {
      return await handleUpdate(req, env, url);
    }

    if (method === 'DELETE') {
      return await handleDelete(req, env, url);
    }

    return errorResponse('method not allowed', 405, { allow: 'GET, POST, PATCH, DELETE' });
  } catch (err) {
    console.error('devices API error:', err instanceof Error ? err.message : String(err));
    return errorResponse('设备接口内部错误', 500);
  }
}
