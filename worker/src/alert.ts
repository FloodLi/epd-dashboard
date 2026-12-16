// 可选失败告警：配置 ALERT_WEBHOOK_URL 后，任务最终失败时 POST 一条 JSON（兼容飞书/企微/通用 Webhook）。
// 未配置时静默跳过，不影响主流程；网络异常也不阻断队列。

import type { Env } from './env.ts';

export interface FailureAlert {
  alias: string;
  message: string;
  at: number;
  template?: string;
  jobId?: string;
}

export function buildAlertText(alert: FailureAlert): string {
  const time = new Date(alert.at).toISOString();
  const parts = [`[epd-dashboard] 刷屏失败`, `设备 ${alert.alias}`, `时间 ${time}`];
  if (alert.message) parts.push(`原因 ${alert.message}`);
  return parts.join(' · ');
}

/** 发送告警（fire-and-forget）；返回是否实际发起了请求。 */
export function notifyFailure(env: Env, alert: FailureAlert): boolean {
  const url = (env.ALERT_WEBHOOK_URL ?? '').trim();
  if (!url) return false;
  const text = buildAlertText(alert);
  const payload = JSON.stringify({
    // 飞书 / 企微群机器人都接受 text 字段；同时保留结构化字段便于通用 Webhook 使用
    msgtype: 'text',
    text: { content: text },
    ...alert,
    summary: text,
  });
  try {
    void fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: payload,
    }).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}
