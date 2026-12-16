// Worker 环境绑定类型（wrangler.toml 为唯一绑定配置来源）。

export interface Env {
  DB: D1Database;
  GATEWAY: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** 彩云天气 token（wrangler secret put CAIYUN_TOKEN） */
  CAIYUN_TOKEN?: string;
  /** /device/ws 鉴权 token（wrangler secret put GATEWAY_WS_TOKEN） */
  GATEWAY_WS_TOKEN?: string;
  /** 可选：任务最终失败时的群机器人 Webhook（wrangler secret put ALERT_WEBHOOK_URL） */
  ALERT_WEBHOOK_URL?: string;
}
