// POST /api/refresh：立即刷新指定别名（或全部启用设备）。
// 请求体：{ "alias": "p1" } 或 {} / { "all": true }。

import type { Env } from '../env.ts';
import { errorResponse, jsonResponse, readJsonObject } from './http.ts';
import { isValidAlias } from './devices.ts';

interface EnqueueResponse {
  ok?: boolean;
  enqueued?: number;
  status?: unknown;
  error?: string;
}

export async function handleRefresh(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'POST') {
    return errorResponse('method not allowed', 405, { allow: 'POST' });
  }
  const body = await readJsonObject(req);
  if (!body.ok) return errorResponse(body.error, 400);

  const url = new URL(req.url);
  const aliasRaw = body.value.alias ?? url.searchParams.get('alias') ?? null;
  let aliases: string[];

  if (aliasRaw !== null && aliasRaw !== undefined && aliasRaw !== '') {
    if (!isValidAlias(aliasRaw)) return errorResponse('alias 格式非法', 400);
    aliases = [aliasRaw];
  } else {
    const { results } = await env.DB.prepare(
      'SELECT alias FROM devices WHERE enabled = 1 ORDER BY sort_order, alias',
    ).all<{ alias: string }>();
    aliases = (results ?? []).map((r) => r.alias);
  }

  if (aliases.length === 0) {
    return jsonResponse({ ok: true, enqueued: 0, aliases: [] });
  }

  try {
    const stub = env.GATEWAY.get(env.GATEWAY.idFromName('main'));
    const res = await stub.fetch('https://gateway.internal/enqueue', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        devices: aliases,
        reason: typeof body.value.reason === 'string' ? body.value.reason : 'manual',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as EnqueueResponse;
    if (!res.ok) {
      return errorResponse(data.error || '入队失败', 502);
    }
    return jsonResponse({
      ok: true,
      enqueued: data.enqueued ?? aliases.length,
      aliases,
      status: data.status ?? null,
    });
  } catch (err) {
    console.error('refresh error:', err instanceof Error ? err.message : String(err));
    return errorResponse('队列服务不可用', 502);
  }
}
