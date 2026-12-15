// Worker 环境绑定类型（wrangler.jsonc 为唯一绑定配置来源）。

export interface Env {
  DB: D1Database;
  GATEWAY: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** 彩云天气 token（wrangler secret put CAIYUN_TOKEN） */
  CAIYUN_TOKEN?: string;
  /** /device/ws 鉴权 token（wrangler secret put GATEWAY_WS_TOKEN） */
  GATEWAY_WS_TOKEN?: string;
}
