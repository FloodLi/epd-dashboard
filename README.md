# epd-dashboard

多型号墨水屏显示系统的工作区：通过 **Cloudflare Worker → esp32c3 网关 → nRF52811 固件 → 墨水屏** 这条链路，定时或手动刷新多块不同型号的电子纸屏幕。

> 本文件是工作区入口速览。完整的项目级说明与开发约束见 [`AGENTS.md`](./AGENTS.md)；
> 具体实施任务与进度以 [`Doc/`](./Doc/) 下的计划文档为准。

---

## 系统链路

```
┌───────────────────────────┐   WebSocket    ┌──────────────┐      BLE GATT      ┌──────────────────────────┐   SPI   ┌──────────┐
│    Cloudflare Worker      │ ◀════════════▶ │   esp32c3    │ ◀════════════════▶ │  nRF52811                │ ◀═════▶ │ EPD 面板 │
│  渲染 / 设备台账 / 排队     │                │  BLE central │                    │  EPD-nRF5-selfuse 固件    │         │ P1~P4    │
└───────────────────────────┘                └──────────────┘                    └──────────────────────────┘         └──────────┘
```

- **Cloudflare Worker**（`worker/`，Phase 3 代码已实现）：渲染 648×480 三色画面、管理设备台账、定时任务、WebSocket 长连接与多屏串行推送队列、Web 管理页（台账管理 + 预览 + Web Bluetooth 直推）。
- **esp32c3**（`esp32/`，规划中）：BLE central + WebSocket client，把 Worker 下发的位图经 GATT 写入 nRF52811。
- **EPD-nRF5-selfuse**（`EPD-nRF5-selfuse/`，已有固件）：nRF52811 固件与墨水屏驱动，支持日历、时钟、图片模式及 BLE OTA。
- **Web Bluetooth**：`EPD-nRF5-selfuse/html/` 提供浏览器端上位机，可在 Chrome / Edge / Bluefy 中直连屏幕传图。

---

## 屏幕支持状态

| # | 尺寸 | 分辨率（面板原生） | 颜色 | 驱动 IC | 用途 | 更新来源 | 固件支持状态 |
|---|---|---|---|---|---|---|---|
| P1 | 5.83" | 648 × 480 | 黑白红 | UC8179 | 主力信息屏 | Cloudflare Worker（定时 + 手动） | 代码已内置；2026-12-19 已补官方 V2 初始化、修复红面极性（清屏全红），并对照 inkboard 驱动改为整屏流式写入（去 PTIN/PTL/PTOUT）+ 保持 PON、断连不影响面板（方案 D），待上机验证；分页显示问题见修复计划 |
| P2 | 3.98" | 552 × 768 | 黑白红黄 | JD79665 | 相册显示 | 仅本地 NAS（不走公网 Worker） | 缺 552×768 型号与 GSST/LUT（总计划 Phase 4） |
| P3 | 2.9" | 296 × 128 | 黑白红 | SSD1675A | 时间、日历 | 本地 / 待定 | 待加型号（总计划 Phase 5） |
| P4 | 2.9" | 296 × 128 | 黑白 | SSD1608 | 时间、日历 | 本地 / 待定 | 需新驱动分支 + 时钟局刷（独立实施计划） |

> 已有型号 ID 是对外协议的一部分，不能修改；新 ID 从 `0x12` 起追加。详见 [`AGENTS.md`](./AGENTS.md) 与 [`EPD-nRF5-selfuse/AGENTS.md`](./EPD-nRF5-selfuse/AGENTS.md)。

---

## 目录结构

```
epd-dashboard/
├── README.md                 ← 本文件
├── AGENTS.md                  ← 项目总览与通用约束（链路、架构、契约摘要）
├── .github/workflows/        ← GitHub Actions（build.yml 固件构建打包、static.yml 发布 Pages、worker-deploy.yml 测试 + 部署 Worker；均仅手动触发）
├── Doc/                      ← 计划与设计文档（不提交 GitHub）
│   ├── PLAN.md               ← 固件总开发计划
│   ├── PLAN-Worker.md        ← Cloudflare Worker 实施计划
│   ├── PLAN-UC8179-583-display-fix.md
│   └── PLAN-SSD1608-290-clock-partial.md
├── EPD-nRF5-selfuse/         ← nRF52811 固件仓库（含 Web Bluetooth 前端）
├── esp32/                    ← esp32c3 网关工程（当前为空，规划中）
│   └── AGENTS.md              ← 网关契约与实现红线
├── worker/                   ← Cloudflare Worker 工程（Phase 3 代码已实现）
│   ├── AGENTS.md              ← Worker 契约、架构与开发约定
│   ├── schema.sql            ← D1 建表脚本
│   ├── public/               ← 管理页（index.html / app.js / style.css）、preview.html、生成产物 js/
│   ├── scripts/              ← 字形表 / 预览 / 浏览器同构模块生成脚本
│   └── src/                  ← 渲染/彩云客户端/BLE 直推 + 服务端（D1 API、DO 队列、WS 协议、Cron）
```

---

## 当前状态与路线

| 模块 | 状态 | 说明 |
|---|---|---|
| `EPD-nRF5-selfuse/` 固件 | 已有基础与 CI | 日历/时钟/图片模式、BLE 协议、OTA；新增屏幕与修复按 `Doc/` 计划推进 |
| `worker/` | Phase 0~3 + Phase 5 代码已实现，待部署/真机验证 | 渲染（8 个模板：weather/calendar/dashboard/todo/agenda/timetable/datecard/poetry，648×480 三色）+ 彩云归一化 + 服务端（D1 schema、`/api/devices`、`/api/refresh`、`/api/status`、`/api/weather`、`/api/preview`、`/api/scan`、Gateway DO 串行队列、WS 协议、`scheduled`）+ 管理页与 Web Bluetooth 直推（`public/`、`src/ble/`）+ 可选失败告警；单测 62/62 通过；GitHub Actions 部署工作流已配置；`tsc --noEmit`/`wrangler dev`/云端 D1 建表与真实浏览器直推待验证；部署步骤见 [`worker/README.md`](./worker/README.md)，计划见 [`Doc/PLAN-Worker.md`](./Doc/PLAN-Worker.md) |
| `esp32/` | 规划中（空目录） | WS 协议契约已由 `Doc/PLAN-Worker.md` §7 定死，专项固件计划待立项；见 [`esp32/AGENTS.md`](./esp32/AGENTS.md) |
| P1 5.83" UC8179 | 待上机验证 / 修复中 | 2026-12-19：V2 初始化 + 红面极性修复；对照 inkboard 参考驱动改为整屏 DTM1/DTM2 流式写入（去掉 GUI 每页 PTIN/PTL/PTOUT 与刷新前 PTL）以修复黑字偏灰，刷新后保持 PON、断连/重连不对面板做任何动作（方案 D，替代无效的方案 A/C），待 CI 构建/烧录验证；分页显示问题修复计划见 [`Doc/PLAN-UC8179-583-display-fix.md`](./Doc/PLAN-UC8179-583-display-fix.md)、黑度/断连发灰见 [`Doc/PLAN-UC8179-583-disconnect-contrast.md`](./Doc/PLAN-UC8179-583-disconnect-contrast.md) |
| P4 2.9" SSD1608 | 计划中 | 时钟 + 局部刷新实施计划见 [`Doc/PLAN-SSD1608-290-clock-partial.md`](./Doc/PLAN-SSD1608-290-clock-partial.md) |

Worker 计划分阶段推进：**Phase 0** 工程骨架与渲染原语 → **Phase 1** weather 模板与彩云接入 → **Phase 2** D1 / DO / Cron / WS 服务端 → **Phase 3** 管理页与 Web Bluetooth 直推（代码已实现，待浏览器/真机验证）→ **Phase 4** 端到端联调（依赖 esp32c3）→ **Phase 5** 其余模板与收尾（代码已实现，单测 62/62；Phase 4 依赖 esp32c3 跳过）。

---

## Worker 部署（GitHub Actions）

工作流：[`.github/workflows/worker-deploy.yml`](./.github/workflows/worker-deploy.yml)

- **仅手动触发**：在 GitHub Actions 页面选择 `Deploy Worker` → `Run workflow`；无 push / PR 自动触发。
- `test` job：Node 22 下零依赖执行 `npm test`（58/58）与 `node --check public/app.js`。
- `deploy` job：校验 token 权限后用 `cloudflare/wrangler-action@v4`（Wrangler 4）部署 `worker/`，部署成功后同步 Worker secrets（`CAIYUN_TOKEN`、`GATEWAY_WS_TOKEN` 与可选 `ALERT_WEBHOOK_URL`）。
- 必须配置的 GitHub repository secrets：

| Secret | 用途 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API Token（Workers Scripts 编辑权限；创建 D1 还需 D1 编辑权限） |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账户 ID |
| `CAIYUN_TOKEN` | 彩云天气 API token（部署时同步为 Worker secret） |
| `GATEWAY_WS_TOKEN` | `/device/ws` 鉴权 token（部署时同步为 Worker secret） |
| `ALERT_WEBHOOK_URL` | 可选：任务最终失败时推送的群机器人 Webhook（部署时同步为 Worker secret） |

首次部署前一次性操作：D1 数据库 `epd-dashboard-db` 由 `wrangler deploy` 按 `database_name` 自动创建并绑定（`worker/wrangler.toml` 不再写 `database_id`，无需手工填 UUID）；首次部署成功后再执行 `schema.sql` 建表：`wrangler d1 execute epd-dashboard-db --remote --file=schema.sql`。

更完整的部署步骤、secret 设置、D1 初始化、监控与成本核对见 [`worker/README.md`](./worker/README.md)。

---

## 文档导航

| 我想了解… | 去哪里 |
|---|---|
| 整体架构、硬件清单、BLE 契约摘要、单 Worker 决策 | [`AGENTS.md`](./AGENTS.md) |
| 固件目录、构建、BLE 命令、RLE、驱动与固件红线 | [`EPD-nRF5-selfuse/AGENTS.md`](./EPD-nRF5-selfuse/AGENTS.md) |
| esp32c3 网关的 WS / BLE 契约与实现要求 | [`esp32/AGENTS.md`](./esp32/AGENTS.md) |
| Worker 的渲染管线、D1/DO 队列、目录与开发约定 | [`worker/AGENTS.md`](./worker/AGENTS.md) |
| 固件总计划与阶段进度 | [`Doc/PLAN.md`](./Doc/PLAN.md) |
| Worker 实施计划（含彩云 API、版式、WS 协议） | [`Doc/PLAN-Worker.md`](./Doc/PLAN-Worker.md) |
| P1 5.83" 分页显示修复 | [`Doc/PLAN-UC8179-583-display-fix.md`](./Doc/PLAN-UC8179-583-display-fix.md) |
| P4 2.9" SSD1608 时钟 + 局部刷新 | [`Doc/PLAN-SSD1608-290-clock-partial.md`](./Doc/PLAN-SSD1608-290-clock-partial.md) |
| 彩云天气接口格式 | [`refs/彩云API.md`](./refs/彩云API.md) |

---

## 开发约束摘要

1. **不在本机安装依赖、不在本机构建固件、不直接执行 `wrangler deploy`**：固件构建与 Worker 部署（`.github/workflows/worker-deploy.yml`）均在 GitHub Actions 执行；本机只做零依赖单测与脚本生成。
2. **计划文档留在 `Doc/`，不提交到 GitHub**；`AGENTS.md` 也不提交。
3. **改固件代码 / 提交代码前先与用户确认**；`EPD-nRF5-selfuse/` 的 `tools/priv.pem`、已有型号 ID、`0x29000` 上限等红线不可触碰。
4. **跨端协议不可单方面修改**：BLE UUID / 命令 / RLE 三端一致；Worker ⇄ esp32c3 的 WS 协议修改需两端同步。
5. **密钥不入库**：彩云 token 与网关 token 只通过环境变量 / `wrangler secret` 注入，绝不进入前端或日志。
6. 各组件更详细的约束见对应目录的 `AGENTS.md`。
