# esp32/ — esp32c3 网关固件开发者/智能体指南

本文件面向在 `esp32/` 目录中工作的 AI 编码智能体与开发者，说明 esp32c3 在整条链路中的职责、
已经冻结的跨端契约与实现红线。

> 当前状态：**空目录，尚未立项/实现**（尚无 `esp32` 专项实施计划；WS 契约由
> [`../Doc/PLAN-Worker.md`](../Doc/PLAN-Worker.md) §7 定义，是 esp32 固件计划的输入）
> 上级文档：[`../AGENTS.md`](../AGENTS.md)（项目总览，§4.2 为 esp32c3 职责）
> 契约来源：[`../Doc/PLAN-Worker.md`](../Doc/PLAN-Worker.md) §1.2、§7、§8
> 固件协议：[`../EPD-nRF5-selfuse/AGENTS.md`](../EPD-nRF5-selfuse/AGENTS.md)

---

## 1. 角色与数据流

esp32c3 是 **BLE central + WebSocket client** 网关，把 Worker 下发的位图搬运到 nRF52811 墨水屏：

```
Cloudflare Worker  ⇄WebSocket⇄  esp32c3  ⇄BLE GATT⇄  nRF52811（EPD-nRF5-selfuse）  ⇄SPI⇄  墨水屏
渲染 + 台账 + 排队              BLE central            解码 RLE → 写屏 RAM → 刷新
```

职责：

1. 作为 WebSocket client 连接 Worker 的 `/device/ws`，上报自身与可发现的设备，接收 `job` 与两个位平面帧。
2. 作为 BLE central 扫描并连接广播名匹配的 nRF52811，按固件命令协议写入图像并刷新。
3. 按阶段回报 `ack`（`connected` / `written` / `refreshed`），驱动 Worker 侧串行队列放行下一块屏。
4. 响应 `scan` 指令回传 `scan_result`（广播名 + RSSI + MAC），供管理页补全设备台账。
5. 断线重连后重新握手、去重重发、继续未完成作业。

**本目录不做的事 / 边界**：

- 不实现渲染、模板、天气抓取、设备台账（这些全在 `worker/`）。
- 不修改 `EPD-nRF5-selfuse/` 固件；只按已有 BLE 协议对接。
- 技术栈、构建方式、目录结构尚未在现有文档中定版，需另起 `esp32` 专项计划确认后再落地。

---

## 2. WebSocket 协议契约（Worker ⇄ esp32c3）

> 来源：`../Doc/PLAN-Worker.md` §7。一旦定版，**两端同步改**；`worker/src/ws/protocol.ts` 为参考实现位置。

### 2.1 连接与鉴权

- URL：`wss://<worker-host>/device/ws`（本地联调为 `ws://`），必须升级 WebSocket。
- 鉴权：握手请求头 **`X-Gateway-Token`**（值来自 Worker 的 `env.GATEWAY_WS_TOKEN`）；
  **禁止放 query string**（query 会进日志）。
- 连上后立即发送 `hello` 上报固件版本与当前设备列表。
- 断线重连是常态：指数退避 + 重连后重新 `hello` 握手；Worker 会重发 in-flight job，按 `jobId` 去重。

### 2.2 帧类型

| 类型 | 方向 | 格式 | 用途 |
|---|---|---|---|
| 控制 | 双向 | Text/JSON | 握手、任务头、ACK、心跳、扫描 |
| 数据 | Server→Client | Binary | 位平面原始字节（避免 base64 膨胀 33%） |

二进制数据帧（固定 10 字节头）：

```
偏移 长度 含义
0    1    0xA1 魔数
1    8    jobId（ASCII，左对齐补 \0）
9    1    plane：'B'=黑面 0x42，'R'=红面 0x52
10   N    平面原始字节（648×480 → 81×480 = 38,880 B）
```

- `job` 控制消息之后**紧跟两个二进制帧**：B 面、R 面各一帧。
- 单帧约 38,890 B，远低于 DO WebSocket 单消息上限（1 MiB）。

### 2.3 控制消息

**esp32c3 → Worker**

```jsonc
// 连上后立即发
{ "t": "hello", "fw": "1.0.0", "devices": ["NRF_EPD_ABCD", "NRF_EPD_1234"] }

// 阶段反馈（每完成一步发一条）
{ "t": "ack", "id": "<jobId>", "dev": "NRF_EPD_ABCD", "stage": "connected" }
{ "t": "ack", "id": "<jobId>", "dev": "NRF_EPD_ABCD", "stage": "written",  "plane": "B" }
{ "t": "ack", "id": "<jobId>", "dev": "NRF_EPD_ABCD", "stage": "written",  "plane": "R" }
{ "t": "ack", "id": "<jobId>", "dev": "NRF_EPD_ABCD", "stage": "refreshed" }

// 失败
{ "t": "ack", "id": "<jobId>", "dev": "NRF_EPD_ABCD", "stage": "written", "ok": false, "err": "GATT timeout" }

// 心跳回应
{ "t": "pong", "ts": 1765000000 }

// 扫描结果（响应 {t:"scan"}）
{ "t": "scan_result", "devices": [{ "adv": "NRF_EPD_ABCD", "rssi": -52, "mac": "AA:BB:CC:DD:AB:CD" }] }
```

**Worker → esp32c3**

```jsonc
// 任务头：随后紧跟 B 面、R 面两个二进制帧
{ "t": "job", "id": "<jobId>", "dev": "NRF_EPD_ABCD",
  "modelId": 16, "w": 648, "h": 480, "color": 2,
  "planes": ["B", "R"], "timeoutMs": 90000 }

// 心跳（30 s 一次）
{ "t": "ping", "ts": 1765000000 }

// 发起扫描
{ "t": "scan", "durationMs": 10000 }
```

### 2.4 阶段语义（排队判据）

| stage | 含义 | 到达即表示 |
|---|---|---|
| `connected` | 已通过 BLE 连上该 `adv_name` | 可以开始发数据 |
| `written` + `plane:"B"` | black 面全部 `WRITE_IMAGE` 写完 | — |
| `written` + `plane:"R"` | red 面全部写完 | — |
| `refreshed` | 已发 `REFRESH 0x05` 且**面板 BUSY 拉低结束** | **这块屏真的画完了** ← 队列放行条件 |

- **只有 `stage === "refreshed"` 才算成功**；只发完数据不刷新，屏还是旧画面。
- 必须等 BUSY 结束（UC8179 全刷约 2~3 s）再发 `refreshed`。
- Worker 侧超时：`connected` 15 s、`written B/R` 各 45 s、`refreshed` 30 s、总 job 150 s；重试上限 2 次。
  因此网关侧连接/写入/刷新都要有明确失败回报（`ok:false, err`），不能静默卡死。

### 2.5 幂等

- `jobId` 由 Worker 生成（`crypto.randomUUID()`），同一个 job 重发时 `jobId` 不变。
- 收到已完成的 `jobId` 直接回报 `refreshed`，**不重传**。
- 断线重连后 Worker 重发 in-flight job，esp32c3 靠 `jobId` 去重。

---

## 3. BLE 契约（esp32c3 ⇄ nRF52811）

### 3.1 设备发现

- 广播名格式：`NRF_EPD_<MAC[1]><MAC[0]>`（如 `NRF_EPD_ABCD`），网关按 **`adv_name` 匹配扫描**。
- `adv_name` 是 Worker 侧唯一可靠的设备标识；完整 MAC 由扫描补充，仅展示用。
- 广播超时 120 s 后固件行为（见 `../Doc/PLAN-Worker.md` §1.3）：默认配置 `wakeup_pin = 0xFF`
  ⇒ 会**重启广播**，设备任何时候都可连，不存在「120 s 连接窗口」的硬约束。
  ⚠️ 但若某设备被人工配了 `wakeup_pin` 且处于 `MODE_PICTURE`，会在超时后 System OFF —— 网关/Worker 永不发送
  `SET_CONFIG (0x90)`。

### 3.2 GATT 特征

| 项 | 值 |
|---|---|
| Service UUID | `62750001-d828-918d-fb46-b6c11c675aec` |
| 命令特征 | `62750002-…`（write + notify） |
| 版本特征 | `62750003-…`（read，`APP_VERSION = 0x1a`） |
| MTU | 协商到 `NRF_SDH_BLE_GATT_MAX_MTU_SIZE = 247`；固件 notify 上报 `mtu=244`（`max_data_len`） |
| BLE 分块 | `chunkSize = mtu - 2 = 242`（参考 `html/js/main.js`） |

### 3.3 刷屏命令序列（参考 `html/js/main.js`）

```
1. GATT 连接；打开命令特征 notify（CCCD）
   → 首包收到 13 字节 epd_config_t，可据此获知当前配置
2. write INIT (0x01, [model_id])          → notify "mtu=244 rle=1" 与 "t=<ts>"
3. writeImage(black 面)  WRITE_IMAGE 0x30 → RLE 压缩 → 按完整编码单元切 ≤242 字节分块
4. writeImage(red 面)    WRITE_IMAGE 0x30 → 同上
5. write REFRESH (0x05)
6. 等待面板 BUSY 拉低结束（UC8179 全刷约 2~3 s）→ 回报 ack:refreshed
```

`WRITE_IMAGE (0x30)` 负载：`flags[1] + data`：

| flags 位 | 含义 |
|---|---|
| bit0 | 0 = 黑面 / 1 = 红面 |
| bit1 | 1 = 首块 |
| bit2 | 1 = 本块为 RLE 压缩数据 |

- 发送顺序不可反：**先 black 面（首块 flags `0x02|0x04`）→ 再 red 面（`0x01|0x02|0x04`）→ `REFRESH 0x05`**；
  固件 `UC81xx_WriteRam` 只在 `begin && black` 时重设窗口。
- `CLEAR (0x02)` 与 `REFRESH (0x05)` 会把固件的 `display_mode` 置为 `MODE_PICTURE`（正常流程可接受，但不要忽略其副作用）。
- 其他可用命令：`SLEEP 0x06`、`SET_TIME 0x20`、`CFG_ERASE 0x99`。
- **禁止发送 `SET_CONFIG 0x90`**（整包覆盖配置，可能改变 `wakeup_pin`）。

### 3.4 RLE 压缩/分块（与固件严格对应）

- 重复段：`control & 0x80` → 长度 `(control & 0x7F) + 3`（3~130），后跟 1 字节填充值。
- 字面量段：`control` → 长度 `control + 1`（1~128），后跟对应字节。
- **每块必须以完整编码单元结尾**（`codeLen = (control & 0x80) ? 2 : control + 2`），否则固件 `rle_decompress_from` 会 `break` 丢弃半截。
- 压缩侧实现必须与 `EPD-nRF5-selfuse/html/js/rle.js` 逐字节等价。
- 固件每块解压到 255 字节栈缓冲再 `write_ram`；压缩率低只是 BLE 事务变多，不会出错。
- 三端一致性：固件 `rle_decompress_from` ↔ `html/js/rle.js` ↔ 网关/Worker 侧实现。

### 3.5 三色位平面语义（确保传输字节不被误解）

- `black` 面与 `red` 面各 81 × 480 = 38,880 B（648 宽，按行对齐，MSB 在左）。
- 像素语义：白 → black=1, red=1；黑 → black=0, red=1；红 → black=1, red=0。
- 网关只负责按二进制帧原样搬运两个平面并正确打 flags，**不要重新渲染或改动位序**。

---

## 4. 连接与队列行为要求

- **同一时刻只维持一条 BLE 连接**：nRF52811 是 peripheral，固件 `m_epd` 为单例，esp32c3 同一时刻只连一块屏。
  多屏刷新由 Worker 全局单队串行下发，网关不要并行连接多块屏。
- **只建一条 WebSocket 长连接**给 Worker（DO 粒度是「网关」而不是「每块屏」）；多块屏靠 `dev` 字段区分。
- **心跳**：及时回 `pong`；连接断开进入指数退避重连，重连后立即发 `hello`。
- **作业超时感知**：`job.timeoutMs`（90000）来自 Worker；网关侧应确保超时前给出失败 `ack`，避免 Worker 重试叠加。
- **扫描**：收到 `{t:"scan", durationMs}` 后在窗口内扫描广播名 `NRF_EPD_*` 的设备，回 `scan_result`（`adv`/`rssi`/`mac`）。
- **失败可诊断**：`err` 填具体阶段信息（如连接超时、GATT 写入失败、BUSY 超时），便于 Worker / 管理页排查。

---

## 5. 实现计划待办（立案时必须确定）

当前目录为空，尚无专项计划。后续创建 `Doc/PLAN-ESP32.md` 时至少应明确：

- [ ] 技术栈与构建/烧录方式（ESP-IDF / Arduino 等，不在本文件预设）、目录结构、依赖策略。
- [ ] 配置与密钥存储：Worker 地址（wss）、`GATEWAY_WS_TOKEN` 的配网/存储方式（不硬编码、不入库）。
- [ ] BLE 扫描/连接/MTU 协商/断连重试状态机，以及与 WS 作业超时的对齐。
- [ ] GATT 写入流控（参考 `html/js/main.js` 每 50 个无响应写插一次有响应写的策略）。
- [ ] `jobId` 去重表与断电/重启后的幂等恢复。
- [ ] 真机联调清单（对应 `Doc/PLAN-Worker.md` Phase 4 的 W4-1~W4-5）。

---

## 6. 开发与验证约束

- **不在本机安装依赖 / 不编固件**（项目统一约束）；编译、烧录在具备工具链的机器或 CI 执行，不要声称本地编译验证过。
- 本机可做的验证：协议编解码单测（JSON / 二进制帧）、RLE 与 `html/js/rle.js` 逐字节对比、状态机逻辑审查。
- 真机验证必须覆盖：首连/断开重连、MTU 244 下分块写入、三色无错位、BUSY 等待、双屏串行、拔电重启后 in-flight 重发。
- 固件侧约定与红线（型号 ID、RLE、引脚、0x29000 上限等）见 `../EPD-nRF5-selfuse/AGENTS.md` §9，本工程不得要求改动固件绕过问题。
- 文档同步：WS 协议或 BLE 序列有任何变更，必须同时更新 `../Doc/PLAN-Worker.md` §7 与 `worker/src/ws/protocol.ts`（若已存在）。

---

## 7. 红线（不要做的事）

1. **不修改 `EPD-nRF5-selfuse/` 固件代码**，也不要求固件为网关做兼容改动。
2. **不发送 `SET_CONFIG (0x90)`**，不修改设备 `wakeup_pin`。
3. **不把 `GATEWAY_WS_TOKEN` 放 URL query、不写进源码/日志**；只走 `X-Gateway-Token` 请求头。
4. **不单方面改 WS 帧格式、消息字段或 `jobId` 语义**；改动与 Worker 两端同步。
5. **不并发连接多块屏 / 不并发执行多个 job**；严格按 Worker 的串行下发与 `refreshed` 判据回报。
6. **不在 `refreshed` 前跳过 BUSY 等待**，不谎报阶段成功。
7. **不改三色位平面顺序、位序或 RLE 编码单元边界**，不破坏三端 RLE 一致性。
8. 不删除 `.workbuddy/`；计划文档留在 `../Doc/`，不提交 GitHub。

---

## 8. 相关文档与参考

| 路径 | 内容 |
|---|---|
| `../AGENTS.md` | 项目总览：链路、硬件清单、BLE 契约摘要、单 Worker 架构决策 |
| `../Doc/PLAN-Worker.md` | Worker 实施计划；§7 WS 协议、§8 串行队列、§10 Phase 4 联调 |
| `../Doc/PLAN.md` | 固件总开发计划与阶段进度 |
| `../EPD-nRF5-selfuse/AGENTS.md` | 固件目录、BLE 命令、RLE、驱动、红线 |
| `../EPD-nRF5-selfuse/EPD/EPD_service.h` / `.c` | 命令枚举、RLE 解压、服务端行为（只读参考） |
| `../EPD-nRF5-selfuse/main.c` | 广播名、广播超时、睡眠行为（只读参考） |
| `../EPD-nRF5-selfuse/html/js/main.js` | BLE 连接/命令时序/分块/流控参考实现 |
| `../EPD-nRF5-selfuse/html/js/rle.js` | RLE 压缩参考实现 |
| `../EPD-nRF5-selfuse/html/js/dithering.js` | 三色位平面打包参考 |
