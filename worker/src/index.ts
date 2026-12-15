// Cloudflare Worker 入口：fetch 分流 + scheduled + 导出 Gateway Durable Object。
// 路由见 Doc/PLAN-Worker.md §2.3 / §6.4。

import type { Env } from './env.ts';
import { errorResponse, jsonResponse } from './api/http.ts';
import { handleDevices } from './api/devices.ts';
import { handleRefresh } from './api/refresh.ts';
import { handlePreview } from './api/preview.ts';
import { handleWeather } from './api/weather.ts';
import { Gateway } from './do/gateway.ts';

export { Gateway };

const GATEWAY_NAME = 'main';

function gatewayStub(env: Env) {
  return env.GATEWAY.get(env.GATEWAY.idFromName(GATEWAY_NAME));
}

async function handleStatus(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'GET') {
    return errorResponse('method not allowed', 405, { allow: 'GET' });
  }
  try {
    const res = await gatewayStub(env).fetch('https://gateway.internal/status');
    const body = await res.text();
    return new Response(body, {
      status: res.status,
      headers: {
        'content-type': res.headers.get('content-type') ?? 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    console.error('status error:', err instanceof Error ? err.message : String(err));
    return errorResponse('队列服务不可用', 502);
  }
}

async function handleScan(req: Request, env: Env): Promise<Response> {
  if (req.method === 'GET') {
    try {
      const res = await gatewayStub(env).fetch('https://gateway.internal/status');
      const data = (await res.json()) as { lastScan?: unknown };
      return jsonResponse({ ok: true, lastScan: data.lastScan ?? null });
    } catch (err) {
      console.error('scan status error:', err instanceof Error ? err.message : String(err));
      return errorResponse('队列服务不可用', 502);
    }
  }
  if (req.method !== 'POST') {
    return errorResponse('method not allowed', 405, { allow: 'GET, POST' });
  }
  const text = await req.text().catch(() => '');
  try {
    const res = await gatewayStub(env).fetch('https://gateway.internal/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: text || '{}',
    });
    const body = await res.text();
    return new Response(body, {
      status: res.status,
      headers: {
        'content-type': res.headers.get('content-type') ?? 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch (err) {
    console.error('scan error:', err instanceof Error ? err.message : String(err));
    return errorResponse('队列服务不可用', 502);
  }
}

/** Cron：枚举 D1 启用设备 → 交给 Gateway 入队（渲染在 DO 内做）。 */
export async function scheduled(
  controller: ScheduledController,
  env: Env,
  _ctx?: ExecutionContext,
): Promise<void> {
  const { results } = await env.DB.prepare(
    'SELECT alias FROM devices WHERE enabled = 1 ORDER BY sort_order, alias',
  ).all<{ alias: string }>();
  const aliases = (results ?? []).map((r) => r.alias);
  if (aliases.length === 0) return;

  const res = await gatewayStub(env).fetch('https://gateway.internal/enqueue', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ devices: aliases, reason: controller?.cron ?? 'scheduled' }),
  });
  if (!res.ok) {
    console.error(`scheduled enqueue 失败: HTTP ${res.status}`);
  }
}

export default {
  async fetch(req: Request, env: Env, _ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/device/ws') {
      const upgrade = (req.headers.get('Upgrade') ?? '').toLowerCase();
      if (upgrade !== 'websocket') {
        return new Response('expected websocket upgrade', { status: 426 });
      }
      const token = req.headers.get('X-Gateway-Token');
      if (!env.GATEWAY_WS_TOKEN || token !== env.GATEWAY_WS_TOKEN) {
        return new Response('forbidden', { status: 403 });
      }
      return gatewayStub(env).fetch(req);
    }

    if (url.pathname === '/api/devices' || url.pathname.startsWith('/api/devices/')) {
      return handleDevices(req, env);
    }
    if (url.pathname === '/api/refresh') {
      return handleRefresh(req, env);
    }
    if (url.pathname === '/api/status') {
      return handleStatus(req, env);
    }
    if (url.pathname === '/api/preview') {
      return handlePreview(req, env);
    }
    if (url.pathname === '/api/weather') {
      return handleWeather(req, env);
    }
    if (url.pathname === '/api/scan') {
      return handleScan(req, env);
    }
    if (url.pathname.startsWith('/api/')) {
      return errorResponse('not found', 404);
    }

    return env.ASSETS.fetch(req);
  },

  scheduled,
};
