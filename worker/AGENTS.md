# worker/ — Cloudflare Worker 开发者/智能体指南

本文件面向在 `worker/` 目录中工作的 AI 编码智能体与开发者，定义该目录的职责边界、已冻结的跨端契约与实现红线。
实施细节（版式坐标、颜色映射、阶段任务）以 [`../Doc/PLAN-Worker.md`](../Doc/PLAN-Worker.md) 为准。

> 当前状态：**Phase 0~3 + Phase 5 已实现**（Phase 5 W5-1~W5-4：其余 7 个模板 calendar/dashboard/todo/agenda/timetable/datecard/poetry 与 `layout.ts`/`lunar.ts`/`samples.ts`、可选失败告警 `src/alert.ts`、`worker/README.md`、成本核对；`npm test` 62/62 通过；GitHub Actions 部署工作流 `.github/workflows/worker-deploy.yml` 已配置；`tsc --noEmit`、`wrangler dev`、云端 D1 建表/secret 与真实浏览器/真机直推待验证；Phase 4 依赖 esp32c3 跳过）
> 上级文档：[`../AGENTS.md`](../AGENTS.md)（项目总览，§7 为单 Worker 架构决策）
> 实施计划：[`../Doc/PLAN-Worker.md`](../Doc/PLAN-Worker.md)
> 固件契约：[`../EPD-nRF5-selfuse/AGENTS.md`](../EPD-nRF5-selfuse/AGENTS.md)

---

## 1. 职责与边界

`worker/` 只放**一个** Cloudflare Worker（单数，`name: "epd-dashboard"`），把连接层、定时任务、管理界面三合一：

1. **渲染**：纯 TypeScript 把天气等模板逐像素画成 648×480 三色位图，输出必须与
   `EPD-nRF5-selfuse/html/js/dithering.js` 的 `processImageData(..., 'threeColor')` 完全一致。
2. **推送**：通过 WebSocket 把位图下发给 `esp32/` 网关，由后者走 BLE GATT 写入固件 `WRITE_IMAGE (0x30)`。
3. **排队**：多屏刷新**全局串行**；只有收到 `stage: "refreshed"` 才放行下一块屏。
4. **管理页**：静态资源提供设备台账 CRUD、刷新触发、预览，以及浏览器 Web Bluetooth 直连 nRF52811 手动刷屏。

**本目录不做的事**：

- 不改 `EPD-nRF5-selfuse/` 固件（用户已拍板）。
- 不写 `esp32/` 固件，只在 `src/ws/protocol.ts` 定死并共享 WS 协议契约。
- 不做 P2 相册（`photo-398.png`）——P2 隐私边界要求不走公网 Worker。
- 暂不做 P3/P4（2.9"）模板；`devices` 表预留 `model_id/width/height/color` 字段。
- 不在 Worker 里做抗锯齿 / 矢量渲染（1bpp 墨水屏无灰度）。

---

## 2. 不可违反的跨端契约

### 2.1 固件侧固定值（不可改）

| 项 | 值 |
|---|---|
| Service UUID | `62750001-d828-918d-fb46-b6c11c675aec` |
| 命令特征 | `62750002-…`（write + notify） |
| 版本特征 | `62750003-…`（read，`APP_VERSION = 0x1a`） |
| 广播名 | `NRF_EPD_<MAC[1]><MAC[0]>`，如 `NRF_EPD_ABCD` |
| MTU / 分块 | 固件 MTU 247，notify 上报 `mtu=244`，BLE 分块 `mtu - 2 = 242` |
| 型号 ID | `0x10` = 648×480 三色 UC8179；`0x11` = 648×480 黑白 |

BLE 命令（详见 `EPD-nRF5-selfuse/AGENTS.md` §5.2）：

| 命令 | 值 | 说明 |
|---|---|---|
| `INIT` | `0x01` | `[model_id]` → notify `mtu=244 rle=1` 与 `t=<ts>` |
| `CLEAR` / `REFRESH` | `0x02` / `0x05` | **会顺带把 `display_mode` 置为 `MODE_PICTURE`** |
| `SET_TIME` | `0x20` | `ts[4] BE + tz[int8] + mode[1]` |
| `WRITE_IMAGE` | `0x30` | `flags[1] + data`；bit0 0=黑面/1=红面，bit1 首块，bit2 RLE |
| `SET_CONFIG` | `0x90` | **Worker / 管理页永不下发**（可能改 `wakeup_pin` 导致设备 System OFF） |

### 2.2 三色像素格式（渲染输出唯一正确形态）

```
byteWidth = ceil(width / 8)                      // 648 / 8 = 81
black = Uint8Array(height * byteWidth)           // 38,880 B
red   = Uint8Array(height * byteWidth)           // 38,880 B
```

- 位序：MSB 在左，`bit = 7 - (x % 8)`；每行按 `byteWidth` 对齐。
- 语义：白 → black=1, red=1；黑 → black=0, red=1；红 → black=1, red=0。
- 灰度：`round(0.299r + 0.587g + 0.114b) >= 140` 为白，否则黑；
  红面判定：`r > 160 && r > g && r > b` 为红，否则白。
- 发送顺序不可反：**先 black 面（首块 flags `0x02|0x04`）→ 再 red 面（`0x01|0x02|0x04`）→ 最后 `REFRESH 0x05`**。

### 2.3 RLE 契约（三端必须逐字节一致）

重复段：`control & 0x80` → 长度 `(control & 0x7F) + 3`（3~130），后跟 1 字节填充值；
字面量段：`control` → 长度 `control + 1`（1~128），后跟对应字节。

- 压缩侧（`src/ble/rle.ts`）必须与 `EPD-nRF5-selfuse/html/js/rle.js` 等价；
- **每块必须以完整编码单元结尾**（`codeLen = (control & 0x80) ? 2 : control + 2`）；
- 三端一致：`worker/src/ble/rle.ts` ↔ `html/js/rle.js` ↔ 固件 `EPD/EPD_service.c:rle_decompress_from`。

### 2.4 WebSocket 协议（Worker ⇄ esp32c3）

契约来源：`Doc/PLAN-Worker.md` §7，**定版后两端同步改**。

- 入口：`GET /device/ws`，`Upgrade: websocket`，鉴权走请求头 **`X-Gateway-Token`**；**禁止放 query string**（会进日志）。
- 控制帧：Text/JSON；数据帧：Server→Client Binary。

二进制帧：

```
偏移 长度 含义
0    1    0xA1 魔数
1    8    jobId（ASCII，左对齐补 \0）
9    1    plane：'B'=黑面 0x42，'R'=红面 0x52
10   N    平面原始字节（648×480 → 81×480 = 38,880 B）
```

控制消息要点：

| 方向 | `t` | 关键字段 |
|---|---|---|
| C→S | `hello` | `fw`、`devices: ["NRF_EPD_ABCD", ...]` |
| C→S | `ack` | `id`、`dev`、`stage`（`connected` / `written` + `plane` / `refreshed`）、失败时 `ok:false, err` |
| C→S | `pong` | `ts` |
| C→S | `scan_result` | `devices: [{ adv, rssi, mac }]` |
| S→C | `job` | `id`、`dev`、`modelId`、`w`、`h`、`color`、`planes:["B","R"]`、`timeoutMs`；随后紧跟 B 面、R 面两个二进制帧 |
| S→C | `ping` | 30 s 一次 |
| S→C | `scan` | `durationMs` |

**判据**：只有 `stage === "refreshed"` 才算这块屏画完，队列才放行下一块。
`jobId` 由 Worker 生成（`crypto.randomUUID()` 去连字符取前 8 位大写十六进制，正好填满二进制帧 8 字节 ASCII 字段），重发不变；esp32c3 靠 jobId 幂等去重。

### 2.5 彩云天气 API

- `GET https://api.caiyunapp.com/v2.6/{token}/{经度},{纬度}/weather?lang=zh_CN&unit=metric&alert=true&dailysteps=4&hourlysteps=24`
- **路径经度在前、纬度在后**；响应 `location` 是 `[纬度, 经度]`（顺序相反）。
- `token` 只从 **`env.CAIYUN_TOKEN`**（`wrangler secret put`）读取，**绝不入库、不进前端**。
- `minutely` 仅企业套餐返回；`probability` 字段可用性随套餐变化 → 按 `Doc/PLAN-Worker.md` §4.4 四级降级链处理，`null` 时版式自动让位。
- 屏上绝不显示英文报错；失败保留上一帧（不刷新）优于刷出 `ERROR`。

### 2.6 管理页取数与同构产物

- `GET /api/weather?alias=<别名>` 或 `?city=北京&lon=…&lat=…` 返回 `WeatherVM` JSON（时间字段为 epoch ms）：
  `{ ok: true, source: 'caiyun' | 'sample', weather }`。彩云 token 仍只在 Worker 内使用；无 token / 坐标 / 请求失败回退示例数据，响应中绝不出现 token。
- 浏览器端用同构模块渲染预览与直推：`src/render/*`、`src/weather/{types,json}.ts`、`src/ble/*` 由 `scripts/build-public.mjs`（Node 内置 `stripTypeScriptTypes`，零依赖）生成到 `public/js/`，相对 import 的 `.ts` 改写为 `.js`。**改完同构模块必须运行 `npm run build:public`**。
- 模板注册表 `src/render/templates/index.ts` 共 8 个模板：`weather` / `calendar` / `dashboard` / `todo` / `agenda` / `timetable` / `datecard` / `poetry`。
  `weather` 由彩云数据渲染；其余模板当前由同构纯计算的示例 VM（`src/render/templates/samples.ts`，基于 `now` 生成农历/节气/周数与示例文案）渲染，
  `renderTemplate({ template, weather, now, data })` 支持显式传入 `data` 覆盖。所有模板右上角电量区（`x>=576, y<44`）必须留白。
- 新增模板文案汉字需追加到 `scripts/charset-weather.txt` 并重跑 `npm run glyphs`（`src/render/glyphs.ts` 为生成产物，不手改；脚本用 12pt 字库生成 CN16/NUM16，并用 `--small=9pt.bdf` 生成原生 12×14 小字表 CN12/NUM12）；`test/phase5.test.mjs` 会捕获缺字告警。
- 模板字号/笔画规范（清晰度与对比度）：正文用原生 `cn16`(16px) 或原生 `cn12`(12px) 点阵，`scale` 只用正整数（2×/3×/4×…），不再用 0.625/0.75/0.875/1.125/1.75 等小数缩放；标题与红底标签用 `bold: true`（伪粗体：横向 +1px、纵向 +scale px，1×/2×/3× 均生效；2× 标题横画 2→4px、竖画 4→5px），顶栏与日期卡主分隔线用 2px，复选框 2px 边框；小字说明/日期/周数/时间等用 `cn12`；月历星期条为白底黑/红字 + 2px 底边线 + 加粗星期字（不再大面积铺黑底）。新增文本若使用到未入表字符必须补字符集并重生成字形表。
- Web Bluetooth 直推：`src/ble/session.ts` 的 `EpdBleSession` 每次 `pushImage()` 依次发 `INIT（硬件复位驱动）→ CLEAR(refresh=0，清显存不刷屏) → WRITE_IMAGE(黑面, 'bw') → WRITE_IMAGE(红面, 'red') → REFRESH`；流控默认逐块 `writeValueWithResponse`（`EPD_INTERLEAVED_COUNT=0`），避免 50 块无响应连发在固件写事件队列溢出时丢块导致花屏/旧帧残留；`REFRESH` 后无 BUSY 回执通道，页面只提示等待约 2~3 s。
- 管理页额外按钮：「清屏（白）」发 `CLEAR([1])` 清显存并全刷白；「测试全黑」用 `solidPlanes(648, 480, 'black')`（`black` 全 0、`red` 全 0xFF）生成整屏纯黑，走同一 `pushImage()` 链路，用于隔离判断黑度不足来自面板/驱动还是模板内容。

---

## 3. 架构与状态归属

```
worker/（单脚本）
├── fetch
│   ├── /device/ws      → env.GATEWAY.get(idFromName('main')) → DO
│   ├── /api/devices    → D1 增删改查
│   ├── /api/refresh    → 指定别名立即入队
│   ├── /api/status     → 队列/在线快照（调试）
│   ├── /api/preview    → 渲染结果 PNG（调试）
│   └── /*              → env.ASSETS（管理页）
├── scheduled           → 枚举 D1 启用设备 → 入队
└── class Gateway（DO）  → WS 长连接（hibernation API）+ 串行队列 + alarm
```

| 状态 | 存放 | 理由 |
|---|---|---|
| 设备台账（别名/广播名/MAC/型号/经纬度/模板/启用） | **D1**（`DB`） | Cron 与 Web 页都需要 |
| WS 连接、待发队列、in-flight job、最后在线 | **DO storage**（SQLite 后端） | 连接态只能 DO 持有 |
| 渲染结果缓存（可选） | Cache API | 省 CPU |

关键决策（详见 `../AGENTS.md` §7 与 `Doc/PLAN-Worker.md` §2、§8）：

- **渲染在 DO 里做**：DO 单线程串行，天然对齐「一块画完再画下一块」，也不必跨进程传 78 KB。
- **队列全局单条**：esp32c3 同一时刻只能维持一条 BLE 连接，且固件 `m_epd` 是单例。
- **无网关在线不丢 job**：队列只堆积；同一别名去重保留最新；上线后推完。
- **不抢 120 s 广播窗口**：默认 `wakeup_pin = 0xFF`，广播 120 s 超时后自动重启，永远可连；
  因此 Worker 永不发 `SET_CONFIG (0x90)`。
- **路由保护**：`wrangler.toml` 必须配置 `assets.run_worker_first: ["/device/ws", "/api/*"]`，否则 WS 会被静态资源吃掉。
- **Cron**：`5 * * * *` 每小时刷新天气；`0 3 * * *` 凌晨消残影。

DO 队列状态机与超时（`src/queue/dispatcher.ts`）：

```
PENDING → SENT → WRITING_B → WRITING_R → REFRESHING → DONE
             │         │           │            │
             └─────────┴── 超时 / ack ok=false ─┴→ 重试（≤2 次）→ FAILED（不阻塞下一块）
```

超时：`SENT` 15 s、`WRITING_B` 45 s、`WRITING_R` 45 s、`REFRESHING` 30 s、总 job 150 s。
每次迁移持久化到 `ctx.storage`，用 `ctx.storage.setAlarm()` 推进；DO 被驱逐后由
`blockConcurrencyWhile()` 恢复，并把 `current` 重新置为 `SENT` 重发。`dispatch()` 用 Promise 链防重入。

---

## 4. 目标目录结构

> 规划结构（`Doc/PLAN-Worker.md` §2.1 / §13）；Phase 0 起步时按此落地。

```
worker/
├── wrangler.toml               # D1 / DO / assets / cron / observability
├── README.md                   # 部署步骤 / secret 设置 / D1 初始化 / 模板与成本说明（W5-3）
├── package.json                # 仅 devDependencies：wrangler、typescript、@cloudflare/workers-types
├── tsconfig.json
├── schema.sql                  # D1 建表
├── test/
│   ├── phase0.test.mjs         # 位平面比对 + 字形生成器单测（node --test）
│   ├── phase1.test.mjs         # 彩云归一化/降级/重试 + 天气版式/图标/字形覆盖
│   ├── phase2.test.mjs         # 协议/设备 CRUD/PNG/队列状态机/Gateway 串行/重试/重连/路由/Cron
│   ├── phase3.test.mjs         # RLE 等价/模拟固件 BLE 会话/预览/天气 JSON//api/weather/产物同步
│   └── phase5.test.mjs         # 农历/节气/节日/周数 + 7 个新模板版式/电量区/无缺字/预览/可选告警
├── scripts/
│   ├── gen-glyphs.mjs          # 离线：BDF / Unifont-HEX → 字形表 TS（提交产物）
│   ├── build-preview.mjs       # 生成纯净假数据预览 public/preview.html
│   ├── build-public.mjs        # 生成 public/js/（同构 TS → 浏览器 ESM，零依赖）
│   ├── charset-weather.txt     # 预置城市名等字符集
│   └── fetch-font.sh           # 说明用，不自动跑
├── public/                     # 静态资源（管理页）
│   ├── index.html              # 管理页：台账 / 队列状态 / 预览 / Web Bluetooth 直推
│   ├── preview.html            # 本地假数据预览
│   ├── app.js                  # UI + 预览 + Web Bluetooth 连接/推送
│   ├── style.css
│   └── js/                     # ★ 生成产物：src/render、src/weather/{types,json}、src/ble → 浏览器 ESM
└── src/
    ├── index.ts                # fetch 分流 + scheduled + 导出 Gateway
    ├── alert.ts                # 可选失败告警（ALERT_WEBHOOK_URL，job 最终失败时 POST）
    ├── env.ts                  # 绑定类型（DB / GATEWAY / ASSETS / secret）
    ├── api/
    │   ├── http.ts             # JSON 响应 / 请求体工具
    │   ├── devices.ts          # /api/devices CRUD（D1）
    │   ├── refresh.ts          # /api/refresh 立即入队
    │   ├── weather.ts          # /api/weather：WeatherVM JSON（管理页取数，失败回退示例）
    │   └── preview.ts          # /api/preview（PNG）
    ├── do/gateway.ts           # Gateway Durable Object（WS hibernation + 渲染 + 队列宿主）
    ├── queue/dispatcher.ts     # 串行队列状态机 + 持久化 + 超时重试
    ├── ws/protocol.ts          # WS 消息类型 + 编解码（与 esp32 共享）
    ├── render/                 # ★ 同构：Worker 与浏览器共用
    │   ├── canvas.ts           # Bitmap 原语 + toPlanes()
    │   ├── ascii5x7.ts         # 手写 ASCII 5×7 点阵（num8 + 缺字兜底）
    │   ├── glyphs.ts           # 生成产物：中文/数字点阵表
    │   ├── icons.ts            # 天气/箭头位图（battery 备用）
    │   ├── planes.ts           # 三色位平面 → RGBA（预览 canvas）
    │   └── templates/
    │       ├── weather.ts      # 5.83" 天气版式
    │       ├── calendar.ts     # 月历（农历/节气/节日/休班）
    │       ├── dashboard.ts    # 总览（天气 + 留言/日程/待办）
    │       ├── todo.ts         # 待办分组
    │       ├── agenda.ts       # 日程列表
    │       ├── timetable.ts    # 课程表
    │       ├── datecard.ts     # 日期卡
    │       ├── poetry.ts       # 古诗词
    │       ├── layout.ts       # 版式共用工具（顶栏/折行/标签/复选框/圆等）
    │       ├── lunar.ts        # 农历/干支/生肖/节气/节日/周数纯计算
    │       ├── samples.ts      # 其余模板示例 VM（纯计算）
    │       ├── layout.ts       # 版式工具（cn12/cn16 字号、粗体、标签、复选框）
    │       ├── types.ts        # 模板 VM 类型
    │       └── index.ts        # 模板注册表（8 个模板）
    ├── ble/                    # ★ 浏览器 Web Bluetooth 直推（纯逻辑，可 Node 单测）
    │   ├── rle.ts              # RLE 压缩 + 按码边界分块 + 解码校验
    │   ├── commands.ts         # UUID / 命令 / epd_config_t / 通知解析
    │   ├── session.ts          # EpdBleSession：握手、双平面分块与流控、REFRESH
    │   └── compat.ts           # Web Bluetooth 兼容性提示（Safari / iOS）
    └── weather/
        ├── caiyun.ts           # 彩云客户端 + 字段归一化
        ├── types.ts
        ├── json.ts             # WeatherVM ↔ JSON（epoch ms）
        └── sample.ts           # 示例天气数据（无 token / 失败回退）
```

D1 主表 `devices`：主键 `alias`（`[a-z0-9_-]{1,32}`）、`name`、`adv_name`（唯一索引）、`mac`、
`model_id`、`width`、`height`、`color`、`template`、`location_name/lon/lat`、
`sort_order`、`enabled`、`created_at/updated_at`（完整 DDL 见 `Doc/PLAN-Worker.md` §6.2）。

---

## 5. 渲染红线

1. **同构**：`src/render/` 不 import 任何 Cloudflare / Node 专有 API（`Buffer` 也不行），
   只用 `Uint8Array` / `Math` / `Date`。Worker 定时渲染、浏览器预览、浏览器 BLE 直推共用同一份代码。
2. **零运行时依赖**：不引入 `canvas` / `sharp` / `resvg` / `satori`；位图原语自写。
3. **颜色是枚举不是 RGB**：`type Ink = 0 | 1 | 2`（白/黑/红），直接 `toPlanes()` 出两平面。
4. **字形表是生成产物**：`src/render/glyphs.ts` 由 `scripts/gen-glyphs.mjs` 生成，不手改；
   字体候选文泉驿点阵宋体 12pt（CN16/NUM16）+ 9pt（原生 CN12/NUM12，GPLv2 + 嵌入例外）或 GNU Unifont（OFL-1.1），脚本里做成可插拔 `FontSource`。
5. **缺字兜底必须保留**：未知码点画 `□` 并告警；字符集预置全国地级市名，避免运行时城市名空白。
6. **版式以 `Doc/PLAN-Worker.md` §4 为准**：4.2"（400×300）→ 5.83"（648×480）是重排不是等比放大；
   元素坐标、折线换算、降级链全部按该节实现。
7. **电量区留白**：顶栏右上角（x≈576..642，y 8..38）由 nRF52811 固件本地读取电压并绘制；Worker 不渲染电压/电池图标、不存 `voltage_note`，渲染时该区域留白，星期固定画在 x=528。

---

## 6. 开发与验证约定

- **本机不 `npm install`、不 `wrangler deploy`、不编固件**（用户约束）。云端操作（D1 建表、secret、部署）
  通过 GitHub Actions 工作流 `.github/workflows/worker-deploy.yml` 执行，或在 Cloudflare 控制台 / 另一台机器执行。
- 每阶段按 `Doc/PLAN-Worker.md` §10 的交付物与 DoD 验收，并同步勾选 §10 与 §12 进度表。
- 最低验证组合：
  - `npm test`（当前 62/62：Phase 0~3 + Phase 5 全部单测，含 Node 模拟 esp32c3 全流程、D1/SQLite 适配、模拟 nRF52811 的 BLE 直推全流程）；
  - `toPlanes()` 与 `html/js/dithering.js` 的 `processImageData(..., 'threeColor')` 逐字节比对；
  - `src/ble/rle.ts` 与 `html/js/rle.js` 逐字节等价测试；
  - 改动同构模块后运行 `npm run build:public`，`phase3.test.mjs` 会校验 `public/js/` 与 `src/` 同步；
  - 类型检查（`tsc --noEmit`，在有依赖的环境执行）；
  - 模拟 esp32c3（`wscat` / Node 脚本）跑通 `hello → job → 二进制帧 → ack(refreshed)`；
  - 管理页在 Chrome/Edge（桌面）或 Bluefy（iOS）验证 Web Bluetooth；Safari 需提示。
- `wrangler.toml` 为唯一绑定配置来源；改绑定后同步检查 `run_worker_first`、DO migration、Cron。
- secret 清单：`CAIYUN_TOKEN`、`GATEWAY_WS_TOKEN`（必填）与可选 `ALERT_WEBHOOK_URL`（仅通过 GitHub Actions / `wrangler secret put` 注入，不写入仓库）。

### 6.1 GitHub Actions 部署（`.github/workflows/worker-deploy.yml`）

- **触发**：**仅手动**（`workflow_dispatch`），在 GitHub Actions 页面运行 `Deploy Worker`；无 push / PR 自动触发。
- **`test` job**：Node 22，零依赖执行 `npm test`（62/62）与 `node --check public/app.js`（无需 `npm install`）。
- **`deploy` job**：测试通过后先由 preflight 校验 4 个必填 repository secrets、逐项探测 Cloudflare token 权限 → `cloudflare/wrangler-action@v4`（Wrangler 4）执行 `wrangler deploy`（D1 按 `database_name` 自动创建/查找，无需 `database_id`）→ 部署成功后用 `wrangler secret bulk` 同步 `CAIYUN_TOKEN`、`GATEWAY_WS_TOKEN`（以及可选 `ALERT_WEBHOOK_URL`）。
- **必配 GitHub repository secrets**：`CLOUDFLARE_API_TOKEN`（Workers Scripts 编辑权限；建 D1 还需 D1 编辑权限）、`CLOUDFLARE_ACCOUNT_ID`、`CAIYUN_TOKEN`、`GATEWAY_WS_TOKEN`；可选 `ALERT_WEBHOOK_URL`。
- **首次部署前一次性操作**：直接部署即可（`wrangler.toml` 不写 `database_id`，Wrangler 会按 `database_name = "epd-dashboard-db"` 查找，缺失则自动创建并绑定）→ 首次部署成功后执行 `wrangler d1 execute epd-dashboard-db --remote --file=schema.sql` 建表。
- 根 `.gitignore` 的 `render/` 已改为 `/render/`：否则会误忽略 `worker/src/render/` 与 `worker/public/js/render/`，GitHub checkout 后会缺文件导致部署失败。

---

## 7. 红线（不要做的事）

1. **不把 `CAIYUN_TOKEN` / `GATEWAY_WS_TOKEN` / `ALERT_WEBHOOK_URL` 写进代码、前端、D1 或日志**。
2. **永不发送 `SET_CONFIG (0x90)`**；管理页也不提供改 `wakeup_pin` 的入口（否则设备 System OFF）。
3. **WS 鉴权不放 query string**；`/device/ws` 与 `/api/*` 必须保留在 `run_worker_first`。
4. **不改 `EPD-nRF5-selfuse/` 下任何固件代码**；不声称在本地部署或构建验证过。
5. **不单方面修改 WS 协议 / 二进制帧布局 / BLE 命令契约**；改动必须同步 `esp32/` 与固件参考实现。
6. **不恢复 P2 相册到公网 Worker**；不删除 `.workbuddy/`。
7. **不手改生成物**（`src/render/glyphs.ts`、`public/js/**` 等）；`public/js/` 由 `npm run build:public` 从 `src/` 生成；不引入需要安装的运行时渲染依赖。
8. 计划文档留在 `../Doc/`，不提交 GitHub；本目录的源码/配置归属待确认后按项目约定提交。

---

## 8. 快速定位表

| 我想… | 去哪 |
|---|---|
| 查总架构与单 Worker 决策 | `../AGENTS.md` §7 |
| 查实施顺序、任务清单、进度 | `../Doc/PLAN-Worker.md` §10 / §12 |
| 查 weather 版式坐标与字段映射 | `../Doc/PLAN-Worker.md` §4 |
| 查部署步骤 / secret / D1 初始化 | `README.md` |
| 查 WS 消息格式与阶段语义 | `../Doc/PLAN-Worker.md` §7（本文件 §2.4 摘要） |
| 查 D1 表结构 | `../Doc/PLAN-Worker.md` §6.2 |
| 查队列状态机与超时 | `../Doc/PLAN-Worker.md` §8 |
| 查 BLE 命令 / RLE / 三色打包参考实现 | `../EPD-nRF5-selfuse/AGENTS.md` §5.2~5.3、`html/js/{main,rle,dithering}.js` |
| 查管理页 BLE 直推逻辑（握手 / 流控 / 分块） | `src/ble/{session,commands,rle,compat}.ts`、`public/app.js` |
| 查彩云 API 契约 | `../refs/彩云API.md` |
| 查版式原稿 | `../refs/images/weather-42.png` 等 `*-42.png` |
