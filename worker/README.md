# epd-dashboard Worker

Cloudflare Worker（`name: "epd-dashboard"`）：把天气/日历/日程等模板渲染为 648×480 三色位图（2 个 1bpp 位平面），
通过 Durable Object 的 WebSocket 长连接下发给 esp32c3 网关，由网关经 BLE 写入 nRF52811 电子纸屏。
同时提供 D1 设备台账 API、Cron 定时刷新和浏览器管理页（含 Web Bluetooth 直推预览）。

- 架构契约与开发红线见 [`AGENTS.md`](./AGENTS.md)
- 完整实施计划见 [`../Doc/PLAN-Worker.md`](../Doc/PLAN-Worker.md)

## 模板

| 模板 | 说明 |
|---|---|
| `weather` | 天气（彩云天气数据；无 token/失败时回退示例） |
| `calendar` | 月历（公历 + 农历 + 节气/节日 + 休/班 + 周数） |
| `dashboard` | 总览（左：日期/天气；右：留言/日程/待办） |
| `todo` | 待办分组清单（进度 + 复选框 + 完成删除线） |
| `agenda` | 日程列表（按日分组，全天红标签） |
| `timetable` | 课程表（今日列红底、当前课红底白字、休课红字） |
| `datecard` | 日期卡（超大日号 + 干支生肖 + 周数 + 节气倒计时） |
| `poetry` | 古诗词（红标题 + 朝代作者 + 居中正文 + 右下红印章） |

所有模板均为 648×480 三色；**右上角电量区（`x >= 576, y < 44`）必须留白**，由 nRF52811 固件本地读取电压后绘制。
字号与笔画：正文使用原生 16px（`cn16`/`num16`）或原生 12px（`cn12`/`num12`，文泉驿 9pt 点阵）字形，放大只用整数倍（2×/3×/4×…）；标题与红底标签启用伪粗体（横向 +1px、纵向 +scale px，放大标题同样生效），主分隔线与复选框使用 2px 笔画，避免小数缩放带来的粗细不均与发虚；月历星期条使用浅底黑/红字 + 2px 底线，避免细白字压黑底发虚。
`weather` 使用 `/api/weather` 的彩云数据；其余模板当前使用 `src/render/templates/samples.ts` 的示例 VM（按当前时间纯计算生成），
后续可在 `Gateway.renderJob` 接入真实数据源并传入 `renderTemplate({ template, weather, now, data })`。

## 部署（GitHub Actions，仅手动触发）

工作流：[`../.github/workflows/worker-deploy.yml`](../.github/workflows/worker-deploy.yml)

### 1. 配置 GitHub Repository Secrets

在 GitHub 仓库 `Settings → Secrets and variables → Actions` 添加：

| Secret | 必填 | 用途 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | 是 | Cloudflare API Token（见下方权限） |
| `CLOUDFLARE_ACCOUNT_ID` | 是 | Cloudflare 账户 ID |
| `CAIYUN_TOKEN` | 是 | 彩云天气 API token（部署时同步为 Worker secret） |
| `GATEWAY_WS_TOKEN` | 是 | `/device/ws` 鉴权 token（esp32c3 需配置同一个值） |
| `ALERT_WEBHOOK_URL` | 否 | 任务最终失败时 POST 群机器人 Webhook（飞书/企微文本消息兼容） |

`CLOUDFLARE_API_TOKEN` 至少需要账户级权限：**Workers Scripts → Edit**、**D1 → Edit**（用于 `wrangler.toml` 按
`database_name = "epd-dashboard-db"` 自动创建并绑定 D1）；Token 的 Account Resources 必须包含该账户。
建议直接用 Cloudflare 控制台模板 **Edit Cloudflare Workers** 创建。

### 2. 首次部署并初始化 D1

1. 打开 GitHub Actions → **Deploy Worker** → **Run workflow**（仅支持 `workflow_dispatch` 手动触发）。
2. 工作流先跑 `test` job（`npm test` + `node --check public/app.js`），通过后由 `cloudflare/wrangler-action@v4`
   执行 `wrangler deploy`；随后以 `wrangler secret bulk` 同步 Worker secrets（首次部署时 Worker 尚不存在，故在部署之后执行）。
3. 首次部署会自动创建 D1 数据库 `epd-dashboard-db`（`wrangler.toml` 未写 `database_id`）。部署成功后执行一次建表：

```bash
cd worker
wrangler d1 execute epd-dashboard-db --remote --file=schema.sql
```

也可以在 Cloudflare Dashboard → D1 → `epd-dashboard-db` → Console 中粘贴 `schema.sql` 内容执行。
表中需先有至少一条 `enabled = 1` 的设备记录，Cron（每小时第 5 分钟）才会为其入队刷新。

4. 打开 `https://epd-dashboard.<你的子域>.workers.dev/` 进入管理页，添加设备（alias、广播名 `NRF_EPD_XXXX`、地点与经纬度、模板）。

### 3. 可选：失败告警

配置 `ALERT_WEBHOOK_URL`（GitHub secret）并在 Actions 重新部署后生效；未配置时静默跳过，不影响主流程。
告警只在队列 job 最终失败（重试耗尽 / 总超时 / 渲染失败达到上限）时触发一次，消息含设备 alias、原因、时间、模板与 jobId。

## 本地开发与测试（零依赖）

本机无需 `npm install` 即可运行测试与生成脚本（Node 22+）：

```bash
cd worker
npm test                # node --test，覆盖渲染/农历/协议/队列/D1/API 等
node --check public/app.js
npm run build:public    # 把同构模块（src/render、src/ble、src/weather）生成到 public/js
npm run glyphs          # 12pt + 9pt 字库 + charset-weather.txt → CN16/CN12 字形表
npm run preview         # 生成本地可在浏览器打开的 public/preview.html
```

- 管理页「手动刷屏（Web Bluetooth 直连）」除「清屏（白）」外提供「测试全黑」：写入 648×480 整屏纯黑（黑面全 `0x00`、红面全 `0xFF`，无文字/灰阶），用于隔离测试黑度不足是面板/驱动还是模板内容导致；测试后重新点「生成预览」即可恢复。
- 修改 `src/render/**`、`src/ble/**`、`src/weather/{types,json}.ts` 后必须运行 `npm run build:public`；
  单测 `test/phase3.test.mjs` 会校验 `public/js/` 与 `src/` 逐字节同步。
- 新增模板文案后需把用到的汉字加入 `scripts/charset-weather.txt` 并重跑 `npm run glyphs`；
  `test/phase5.test.mjs` 会捕获渲染缺字告警。
- `npm run check`（`tsc --noEmit`）、`npm run dev`（`wrangler dev`）与 `npm run deploy` 需要先安装 devDependencies；
  **本仓库约定部署统一走 GitHub Actions**，不在本机直接 `wrangler deploy`。

## HTTP 路由

| 路由 | 方法 | 说明 |
|---|---|---|
| `/device/ws` | GET (Upgrade) | esp32c3 网关 WebSocket，需 `X-Gateway-Token` 请求头 |
| `/api/devices`、`/api/devices/:alias` | GET/POST/PATCH/DELETE | D1 设备台账 CRUD |
| `/api/refresh` | POST | 指定 `alias` 或全部启用设备立即入队 |
| `/api/status` | GET | 队列 / 网关在线快照（调试） |
| `/api/weather` | GET | `?alias=` 或 `?city=&lon=&lat=` 返回 `WeatherVM` JSON（失败回退示例） |
| `/api/preview` | GET | `?template=<name>` 输出 648×480 三色 PNG（调试，默认 `weather`） |
| `/api/scan` | GET/POST | 触发网关扫描附近设备 / 读取上次扫描结果 |
| `/` 及其他静态路径 | GET | `public/` 管理页与生成产物 |

## 监控

- `wrangler.toml` 已启用 `[observability] enabled = true`，可在 Cloudflare Dashboard → Workers → Logs 查看日志与错误。
- 命令行实时查看：`wrangler tail epd-dashboard`。
- 队列 `lastError` 会出现在管理页与 `/api/status` 中；可选 `ALERT_WEBHOOK_URL` 用于失败推送。

## 成本核对

按 4 块屏 × 每小时 1 次 × 24 h = **96 次/天**：

| 项 | 用量 | Free 额度 | 结论 |
|---|---|---|---|
| Workers 请求 | ~100 次/天 | 100 k/天 | 充足 |
| D1 读/写 | 每次 Cron 1 次查询 + 少量写入 | 5 M 读 / 100 k 写/天 | 充足 |
| DO 请求 | 同入队/连接/心跳 | 1 M/月 | 充足 |
| Cron | 1 次/小时 + 1 次/天 | 1 min 粒度 | 充足 |
| Bundle | 渲染模块 + 字形表 + 图标约数百 KB | 3 MiB Free / 10 MiB Paid | 充足 |

唯一需要注意的约束是 **Free 计划 CPU 10 ms/次**：648×480 渲染 + 位平面/PNG 编码更接近 10~40 ms，
建议生产使用 **Workers Paid（$5/月，30 s CPU）**，或将渲染结果用 Cache API 缓存减少重复渲染。
