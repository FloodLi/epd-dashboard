// API 响应 / JSON 请求体工具（零依赖；Workers 与 Node 单测共用）。

export function jsonResponse(data: unknown, status: number = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

export function errorResponse(message: string, status: number, headers: Record<string, string> = {}): Response {
  return jsonResponse({ ok: false, error: message }, status, headers);
}

export type JsonBodyResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; error: string };

export async function readJsonObject(req: Request): Promise<JsonBodyResult> {
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, error: '无法读取请求体' };
  }
  if (!text.trim()) return { ok: true, value: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: '请求体不是合法 JSON' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: '请求体必须是 JSON 对象' };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}
