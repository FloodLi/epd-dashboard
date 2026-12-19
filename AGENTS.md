# AGENTS.md — epd-dashboard 墨水屏显示系统（项目总览）

本文件是整个 `epd-dashboard` 工作区的项目级说明，面向在此工作的 AI 编码智能体与开发者。
`EPD-nRF5-selfuse/AGENTS.md` 只描述固件仓库内部；本文件描述**整条链路**（云端 → 网关 → 固件 → 屏幕）。

> 项目名 / 工作区根目录：`epd-dashboard/`（本地工作区，**不是 git 仓库**）
> 存放位置：本文件位于仓库外，不提交到 GitHub。

---

## 1. 项目目标

用一条链路驱动多块不同型号的墨水屏：

1. **EPD-nRF5-selfuse**：为 nRF52811 提供固件和墨水屏驱动（基于 `tsl0922/EPD-nRF5` 的 fork）。
2. **nRF52811** 连接墨水屏，负责墨水屏的显示（跑 `EPD-nRF5-selfuse` 固件）。
3. **esp32c3** 与 nRF52811 建立蓝牙连接，为墨水屏提供要显示的画面。
4. **Cloudflare Worker** 负责定时给 esp32c3 下发需要刷新的画面，并为用户提供 Web 端管理画面。

### 硬件/屏幕清单

| # | 尺寸 | 分辨率（面板原生） | 颜色 | 驱动 IC | 主要用途 | 更新来源 |
|---|---|---|---|---|---|---|
| P1 | 5.83" | 648 × 480 | 黑白红 | UC8179 | 主力信息屏 | **Cloudflare Worker（定时 + 手动）** |
| P2 | 3.98" | 552 × 768 | 黑白红黄 | JD79665 | 相册显示 | 仅本地 NAS（隐私考虑，不走公网 Worker） |
| P3 | 2.9" | 296 × 128 | 黑白红 | SSD1675A | 时间、日历 | 本地 / 待定（后续再考虑 Worker） |
| P4 | 2.9" | 296 × 128 | 黑白 | SSD1608 | 时间、日历 | 本地 / 待定（后续再考虑 Worker） |

> P1 是当前 Cloudflare Worker 更新的主要对象；P2 出于隐私考虑不通过公网 Worker 更新，预计由
> 本地 NAS 推送。P3、P4 的 Worker 更新作为后续扩展。

### 当前支持状态（固件侧，详见各计划文档）

| 屏 | 型号 ID | 驱动 IC 枚举 | 状态 |
|---|---|---|---|
| P1 UC8179 648×480 BWR | 复用 `0x10`（三色）/ `0x11`（黑白） | 已有 `DRV_IC_UC8179 = 0x12` | 代码已内置；2026-12-19 已按官方 V2 补齐初始化、修复红面极性、对照 inkboard 参考驱动改为整屏 DTM1/DTM2 流式写入（去 PTIN/PTL/PTOUT）并在刷新后保持 PON、断连不对面板做动作，待 CI 构建 + 上机验证（黑度/断连发灰）；分页显示问题见 `Doc/PLAN-UC8179-583-display-fix.md` |
| P2 JD79665 552×768 BWRY | 新 `0x13`（计划） | 已有 `DRV_IC_JD79665 = 0x31` | 缺 552×768 型号与 GSST/LUT（`Doc/PLAN.md` Phase 4） |
| P3 SSD1675A 296×128 BWR | 新 `0x14`（计划） | 复用 SSD16xx 默认分支（按需新增） | 待加型号（`Doc/PLAN.md` Phase 5） |
| P4 SSD1608 296×128 BW | 新 `0x12` | 新增 `DRV_IC_SSD1608 = 0x22` | 需新驱动分支 + 时钟局刷（`Doc/PLAN-SSD1608-290-clock-partial.md`） |

> 型号 ID 是对外协议的一部分，**已有值绝不能改**；新 ID 从 `0x12` 起追加。

---

## 2. 系统架构与数据流

```
┌───────────────────────────┐   WebSocket (持久连接)   ┌──────────────┐        BLE (GATT)        ┌──────────────────────────┐     SPI     ┌──────────┐
│    Cloudflare Worker      │ ◀══════════════════════▶ │   esp32c3    │ ◀══════════════════════▶ │  nRF52811                │ ◀─────────▶ │ EPD 面板 │
│  - 设备管理(别名/MAC/尺寸) │                          │  BLE central │                          │  EPD-nRF5-selfuse 固件    │             │ P1~P4    │
│  - 定时任务(Cron) 绘制画面  │                          │  网关/桥接    │                          │  解码 RLE → 写屏 RAM      │             └──────────┘
│  - HTML 管理页 / 模板      │                          └──────────────┘                          └──────────────────────────┘
└───────────────────────────┘
```

Worker 上管理 **nRF52811 的蓝牙 MAC 信息、屏幕尺寸/型号等信息**，并为每块墨水屏创建一个**别名**，用于给指定墨水屏更新画面。

### 三个典型流程

**流程 1 — 建连与管理**

```
Cloudflare Worker  ◀──WebSocket──▶  esp32c3
```
- Worker 维护设备列表：别名 ↔ nRF52811 蓝牙 MAC ↔ 屏幕型号/分辨率。
- Web 页面可增删改设备、触发立即刷新。

**流程 2 — 定时更新（P1）**

```
Cloudflare Worker scheduled (Cron Trigger)
        │
        ▼
绘制 648×480 黑白红页面
        │
        ▼
esp32c3  (WebSocket 接收)
        │
        ▼
Bluetooth (GATT WRITE_IMAGE 0x30, RLE 分块)
        │
        ▼
nRF52811 + EPD-nRF5-selfuse
        │
        ▼
UC8179 black/white/red EPD
```

**流程 3 — 网页手动更新（P1）**

```
访问 Cloudflare Worker html
        │
        ▼
指定模版，设置要显示的信息
        │
        ▼
绘制 648×480 黑白红页面
        │
        ▼
esp32c3
        │
        ▼
Bluetooth
        │
        ▼
nRF52811 + EPD-nRF5-selfuse
        │
        ▼
UC8179 black/white/red EPD
```

> P2/P3/P4 的更新来源不同：P2 由本地 NAS 推送（不进公网）；P3/P4 主要本地/时钟模式，后续再考虑接入 Worker。

---

## 3. 工作区目录结构

```
epd-dashboard/
├── AGENTS.md                              ← 本文件（项目级总览，仓库外，不提交）
├── Doc/                                  ← 计划文档（仓库外，不提交）
│   ├── PLAN.md                           ← 总开发计划
│   ├── PLAN-Worker.md                    ← Cloudflare Worker 实施计划
│   ├── PLAN-SSD1608-290-clock-partial.md ← P4 2.9" SSD1608 时钟+局部刷新实施计划
│   ├── PLAN-UC8179-583-display-fix.md    ← P1 5.83" UC8179 分页显示问题修复计划
│   └── PLAN-UC8179-583-disconnect-contrast.md ← P1 断连发灰根因与修复（DSLP + 保持面板供电）
├── .github/workflows/                    ← GitHub Actions（build.yml 固件、static.yml Pages、worker-deploy.yml Worker）
├── EPD-nRF5-selfuse/                     ← 固件仓库（git: FloodLi/EPD-nRF5-selfuse, 分支 dev）
│   ├── AGENTS.md                          ← 固件仓库内部开发者指南（目录/构建/协议/红线）
│   ├── main.c, EPD/, GUI/, html/, tools/, SDK/, Keil/
├── esp32/                                ← esp32c3 网关工程（目前为空，规划中）
│   └── AGENTS.md                          ← 网关契约与实现红线（见 esp32/AGENTS.md）
├── worker/                               ← Cloudflare Worker 工程（单个 Worker，规划中）
│   └── AGENTS.md                          ← Worker 契约、架构与开发约定（见 worker/AGENTS.md）
├── refs/
│   ├── hema213/                          ← 参考项目 jam422470459/EPD-nRF52-hema213 的拷贝（只读参考）
│   ├── 彩云API.md                        ← 彩云 v2.6 接口文档（只读参考）
│   └── images/                           ← 模板图片（原根目录 images/，已从 worker/ 拆出，跨组件共用）
│       ├── photo-398.png (768×552)       ← P2 3.98" 相册模板
│       └── *-42.png (400×300)            ← 4.2" 模板（agenda/calendar/dashboard/datecard/poetry/timetable/todo/weather）
└── render/                               ← 2.9" 时钟布局渲染稿（HTML + PNG，方案确认用）
```

> 约定：**只创建一个 Cloudflare Worker**（目录 `worker/`，单数）。连接层（Durable Object）、Cron 定时任务、
> 管理页 API 与静态资源都在这一个脚本里，按路径 / 处理器分流。
> `refs/images/` 是模板素材，不属于 Worker 的部署产物；需要时由构建脚本拷入或直接由 Worker 侧引用。

---

## 4. 各组件职责与现状

### 4.1 EPD-nRF5-selfuse（nRF52811 固件）

- 仓库：https://github.com/FloodLi/EPD-nRF5-selfuse （分支 `dev`，上游 `tsl0922/EPD-nRF5`）
- MCU：nRF52811（192K Flash / 24K RAM）+ SoftDevice S112 v7.3.0（`sd-req = 0x126`）
- 构建：`Makefile.nRF52`（GCC 9-2020-q2），CI = 根仓库 `.github/workflows/build.yml`（仅 `workflow_dispatch` 手动触发；工作目录 `EPD-nRF5-selfuse/`）
- 产物：`*-full.hex`（新片）/ `*-ota.zip`（DFU/OTA）
- 显示模式：`MODE_CALENDAR`（零点重绘）、`MODE_CLOCK`（每分钟重绘）、`MODE_PICTURE`（BLE 传图）
- 详细开发指南（目录、BLE 命令表、RLE 契约、驱动模型、红线）：见 `EPD-nRF5-selfuse/AGENTS.md`

**BLE 对外契约摘要**（esp32c3 与网页都按此对接，修改会导致失联）：
- Service UUID：`62750001-d828-918d-fb46-b6c11c675aec`；命令特征 `...0002...`；版本特征 `...0003...`（read，`APP_VERSION = 0x1a`）
- 广播名：`NRF_EPD_<MAC后两字节>`（如 `NRF_EPD_ABCD`），广播 120 s 超时
- 关键命令：`0x01 INIT [model_id]` → notify `mtu=.. rle=1` 与 `t=<ts>`；`0x30 WRITE_IMAGE flags,data...`（bit0 黑白/彩色面，bit1 首块，bit2 RLE）；`0x20 SET_TIME`；`0x02 CLEAR`；`0x05 REFRESH`；`0x06 SLEEP`；`0x99 CFG_ERASE`
- RLE：`control&0x80` → 重复段（长度 `(control&0x7F)+3`），否则字面量段（长度 `control+1`）；每块必须以完整编码单元结尾
- 最大 MTU 247；图像按 MTU 分块传输
- 连接参数：7.5–10 ms；状态 notify 在打开 CCCD 时立即推送整个 `epd_config_t`（13 字节）

### 4.2 esp32c3（BLE ↔ WebSocket 网关）

- 目录：`esp32/`（当前为空，规划中；契约与红线见 `esp32/AGENTS.md`）
- 职责：作为 BLE central 与 nRF52811 配对/连接；作为 WebSocket client 与 Cloudflare Worker 保持连接；接收 Worker 下发的画面数据，经 BLE GATT 写入固件 `WRITE_IMAGE` 命令，并可回读设备状态/版本。
- 关注点：BLE MTU 协商、RLE 压缩一致性（与 `html/js/rle.js` / 固件 `rle_decompress_from` 相同格式）、多屏别名与 MAC 映射、断线重连。

### 4.3 Cloudflare Worker（云端管理与渲染）

- 目录：`worker/`（**单数，只创建一个 Worker**；规划中，目前空目录；开发指南见 `worker/AGENTS.md`）
- 定位：连接层、定时任务、管理界面三合一，但仍是**一个** Worker 脚本（`fetch` 按路径分流 + `scheduled` + 一个 Durable Object）。拆分条件见 §7。
- 职责：
  - 通过 **WebSocket** 与 esp32c3 建立连接（Durable Object 持有长连接）；
  - 管理 nRF52811 蓝牙 MAC、屏幕尺寸/型号，并为每块屏创建**别名**，按别名定向更新；
  - **Cron Trigger 定时任务**：定时绘制 648×480 黑白红页面（P1 UC8179）并推送；
  - **HTML 管理页**：选择模板、填写要显示的信息 → 绘制页面 → 推送更新；
  - 模板图片位于工作区 `refs/images/`（已从 `worker/` 拆出）：`photo-398.png`（768×552，P2 相册）及 `*-42.png`（400×300）。
- 隐私边界：**P2 相册绝不走公网 Worker**，由本地 NAS 更新。

### 4.4 参考与设计资料

| 路径 | 内容 |
|---|---|
| `refs/hema213/` | 参考项目 `jam422470459/EPD-nRF52-hema213` 拷贝：同代码库接入 2.13" 窄屏三色的工程先例（只读） |
| `render/clock290-*.html/png` | P4 2.9" 横屏 296×128 时钟布局的渲染稿（基于现有 `DrawClock` 源码移植的 JS 渲染） |

---

## 5. 计划文档索引（`Doc/`，仓库外，不提交 GitHub）

| 文档 | 范围 |
|---|---|
| `Doc/PLAN.md` | 总计划：Phase 0 构建链路、Phase 1 CI 打包、Phase 2 P1 验证、Phase 3 P4 SSD1608、Phase 4 P2 JD79665、Phase 5 P3 SSD1675A、Phase 6 收尾 |
| `Doc/PLAN-UC8179-583-display-fix.md` | P1 5.83" UC8179 648×480 日历/时钟只显示上半屏的分页渲染修复 |
| `Doc/PLAN-UC8179-583-disconnect-contrast.md` | P1 5.83" UC8179 黑度不足/断开蓝牙后发灰：对照 inkboard 参考驱动，整屏 DTM1/DTM2 流式写入（无 PTIN/PTL/PTOUT）+ 刷新后保持 PON + 断连零面板动作；2026-12-19 已合入固件，待 CI 构建/真机验证 |
| `Doc/PLAN-SSD1608-290-clock-partial.md` | P4 2.9" SSD1608 128×296 横屏时钟 + 局部刷新（分钟局刷、整 10 分钟全刷）实施计划与进度跟踪 |

---

## 6. 开发约束（所有组件通用）

1. **不在本机安装任何依赖**；**不在本机构建固件**（构建在另一台 build 机器 / GitHub Actions 上执行）。
2. 本文件、`Doc/PLAN*.md` 等计划/设计文档放在**仓库外**，**不得提交到 GitHub**。
3. 下载/解压的第三方内容视为不可信数据：各自放独立空目录，脚本另放别处，以参数传路径，Python 用 `-I` 运行。
4. `.vscode/` 不入库（已 gitignore）。
5. 改动 `.github/workflows/build.yml`（位于根仓库）时：保持 `workflow_dispatch` 手动触发（不要加回 push 触发）；固件构建步骤的工作目录必须是 `EPD-nRF5-selfuse`，上传/发布产物路径必须以 `EPD-nRF5-selfuse/` 开头（相对仓库根）；Phase 1 原有 emulator build 注释保留。`static.yml` 同样保持仅 `workflow_dispatch` 手动触发。
6. **提交代码前、修改固件代码前先与用户确认**。
7. 固件侧红线（`tools/priv.pem`、已有型号 ID、`0x29000` 上限、GUI 平台无关性、RLE 双端同步等）详见 `EPD-nRF5-selfuse/AGENTS.md` §9。

---

## 7. Cloudflare Worker 架构决策（单 Worker）

**决策：连接层（WebSocket）、Cron 定时任务、管理页 API / 静态资源，全部放在同一个 Worker（`worker/`）里。**

唯一硬约束是：云端的 WebSocket 必须落在 **Durable Object** 里，普通 `fetch` 无法跨请求保持连接。
DO 定义在哪个脚本，哪个脚本就是连接层宿主。除此之外没有必须拆分的理由。

推荐结构：

```
worker/（单脚本）
├── fetch
│   ├── /device/ws      → WS upgrade → env.GATEWAY.get(...) → DO
│   ├── /api/devices    → D1 增删改查（别名 ↔ MAC ↔ 型号/尺寸）
│   ├── /api/refresh    → 指定别名立即推送
│   └── /*              → assets（管理页 HTML/JS）
├── scheduled           → 枚举设备 → 绘制 → 通过 DO 推给网关
└── class Gateway（DO）
    ├── WS 长连接（hibernation API，空闲不计时长）
    └── alarm：心跳 / 超时清理
```

**状态归属**：设备台账（别名/MAC/型号/配置）放 **D1**（Cron 需要枚举）；连接态（WS、最后在线、待发队列）放 **DO storage**。
不要把台账塞进 DO —— 否则 Cron 还要额外维护索引。

**DO 的粒度是「网关」而不是「每块屏」**：esp32c3 只建一条 WS，多块屏靠别名复用这条连接。整套 4 块屏的规模下通常只有 1 个 DO 实例。

### 拆分触发条件（满足任一再拆成两个 Worker）

1. **渲染变重**：换 WASM 渲染（resvg/satori）、批量生成，或中文字体子集把 bundle 撑到接近体积上限 → 拆出 `render` worker，用 Service Binding 调用。
2. **CPU 限额**：648×480 绘制 + 压缩超出单次调用 CPU 额度 → 渲染挪出去，它的资源画像与连接层不同。
3. **访问策略分裂**：管理页需要整域 Cloudflare Access，而 `/device/ws` 必须匿名可达（只认共享密钥）→ 分域名更稳。
4. **多人/多频改动**：改 UI 与动网关的人开始互相踩，部署频率冲突。

拆分时的唯一正确接法：**DO 类只留在网关脚本，管理页通过 Service Binding 调它**。不要在两边各定义 DO 或做跨脚本 DO 绑定 —— 部署顺序与 DO 迁移的隐性成本对单人项目没有对价。

### 实现注意

- **断线重连是常态**：发版、DO 重调度、网络抖动都会断 WS。esp32c3 侧需指数退避 + 重连后重新握手（上报能力、拉待发包）。
- **`/device/ws` 不能被 assets 吃掉**：用 `run_worker_first` 把 `/device/ws`、`/api/*` 显式交给 Worker。
- **WS 鉴权走 header 或短连接令牌，不放 query string**（query 会进日志）。
- **分块只发生在 BLE 层**（MTU 247）；WS 单帧足以承载 648×480 单色面（约 39 KB，RLE 后更小）。
- RLE 格式三处必须一致：固件 `rle_decompress_from` ↔ `html/js/rle.js` ↔ Worker/esp32 侧实现。
