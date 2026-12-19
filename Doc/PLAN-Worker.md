# Cloudflare Worker 实现计划（epd-dashboard 云端）

> 工作区：`epd-dashboard/`（**不是 git 仓库**）
> 目标目录：`worker/`（单数，只创建一个 Worker）
> 关联计划：[AGENTS.md](../AGENTS.md) §7 架构决策、[PLAN.md](./PLAN.md)（固件）、[PLAN-UC8179-583-display-fix.md](./PLAN-UC8179-583-display-fix.md)
> 硬件：P1 5.83" UC8179 648×480 黑白红（型号 ID `0x10`）
> 计划创建日期：2026-12-15
> 存放位置：**仓库外**（`epd-dashboard/Doc/PLAN-Worker.md`），不提交 GitHub

---

## 0. 目标与范围

### 0.1 要做的事

```
Cloudflare Worker  ⇄WebSocket⇄  esp32c3  ⇄BLE GATT⇄  nRF52811  ⇄SPI⇄  UC8179 5.83" 面板
  渲染 + 台账 + 排队              BLE central              EPD-nRF5-selfuse
```

1. **渲染**：在 Worker 里用纯 TypeScript 把「天气 / 日历 / 待办 …」等模板**逐像素**画成 648×480 三色位图，产出的字节与
   `EPD-nRF5-selfuse/html/js/dithering.js` 的 `processImageData(..., 'threeColor')` **完全一致**。
2. **推送**：把位图通过 WebSocket 下发给 esp32c3，由后者用 BLE GATT 写入固件 `WRITE_IMAGE (0x30)`。
3. **排队**：多块屏同时刷新时**串行**下发；esp32c3 反馈「上一块写完了」才发下一块。
4. **管理页**：浏览器（Chrome/Edge/Bluefy）里既能通过 **Web Bluetooth 直连 nRF52811** 手动刷屏，也能管理设备台账、触发定时任务。

### 0.2 本轮**不做**的事

| 不做 | 原因 |
|---|---|
| 改固件 | 用户已拍板：**不改 nRF52811 固件**，靠广播名 `NRF_EPD_XXXX` 定向推送 |
| 写 esp32c3 固件 | 属 `esp32/` 工程；本计划只**定死 WS 协议契约**，另起计划实现 |
| 支持 P2 相册（`photo-398.png`） | 用户明确先忽略；且 P2 隐私边界要求**不走公网 Worker** |
| 支持 P3/P4（2.9"） | 后续扩展，本计划预留型号字段但不实现模板 |
| 在 Worker 里做高品质抗锯齿/矢量渲染 | 1bpp 墨水屏无灰度，抗锯齿无意义 |

### 0.3 模板优先级

| 顺序 | 模板 | 源图 | 目标尺寸 | 状态 |
|---|---|---|---|---|
| **P0（本计划）** | `weather` | `refs/images/weather-42.png`（400×300） | **648×480** | 版式设计与字段映射见 §4 |
| P1 | `calendar` / `dashboard` / `agenda` / `todo` / `timetable` / `datecard` / `poetry` | `refs/images/*-42.png` | 648×480 | 复用 weather 建立的渲染原语，逐张补版式 |
| — | `photo-398` | `refs/images/photo-398.png`（768×552） | — | **忽略** |

> 4.2"(400×300) → 5.83"(648×480) 不是等比缩放：宽高比 4:3 与 27:20 不同，**必须重新排布**，不是 `scale(1.62)`。

---

## 1. 现状盘点（已核对，2026-12-15）

### 1.1 目录

| 路径 | 现状 |
|---|---|
| `worker/` | Phase 0~3 已实现（渲染原语/weather 模板/彩云客户端 + 服务端 D1/DO/API/WS 协议 + 管理页/Web Bluetooth 直推） |
| `esp32/` | **空目录**（另起计划） |
| `refs/images/` | 8 张 400×300 模板 + `photo-398.png` |
| `refs/彩云API.md` | 彩云 v2.6 综合接口文档（已读，120 行） |
| `EPD-nRF5-selfuse/html/js/` | Web Bluetooth 上位机参考实现（`main.js` / `rle.js` / `dithering.js`） |

### 1.2 已确认的跨端契约（**不可改**）

| 项 | 值 | 出处 |
|---|---|---|
| Service UUID | `62750001-d828-918d-fb46-b6c11c675aec` | `EPD/EPD_service.h` |
| 命令特征 | `62750002-…`（write + notify） | 同上 |
| 版本特征 | `62750003-…`（read，`APP_VERSION = 0x1a`） | 同上 |
| 广播名 | `NRF_EPD_<MAC[1]><MAC[0]>`（如 `NRF_EPD_ABCD`） | `main.c:312` |
| 广播超时 | 120 s → `BLE_ADV_EVT_IDLE` → **重启广播**（见 1.3） | `main.c:56, 405` |
| MTU | `NRF_SDH_BLE_GATT_MAX_MTU_SIZE = 247` → `max_data_len = 244` | `sdk_config.h:10083`、`EPD_service.h:56` |
| BLE 分块 | `chunkSize = mtu - 2 = 242`（`mtu` 取 notify 报的 `244`） | `html/js/main.js:113` |
| 型号 ID | `0x10` = 648×480 三色 UC8179；`0x11` = 648×480 黑白 | `EPD/UC81xx.c:302-304` |

**命令表**（`EPD/EPD_service.h:64-80`）：

| 命令 | 值 | 负载 |
|---|---|---|
| `SET_PINS` | `0x00` | 7~9 字节引脚（mosi/sclk/cs/dc/rst/busy/bs/[en]） |
| `INIT` | `0x01` | `[model_id]` → notify `mtu=244 rle=1` + `t=<ts>` |
| `CLEAR` | `0x02` | `[true]`，**顺带把 display_mode 置为 `MODE_PICTURE`** |
| `REFRESH` | `0x05` | 无，**顺带把 display_mode 置为 `MODE_PICTURE`** |
| `SLEEP` | `0x06` | 无 |
| `SET_TIME` | `0x20` | `ts[4] BE + tz[int8] + mode[1]` |
| `WRITE_IMAGE` | `0x30` | `flags[1] + data`（bit0: 0=黑面/1=红面；bit1: 首块；bit2: RLE） |
| `CFG_ERASE` | `0x99` | 无 → 复位 |

### 1.3 固件睡眠行为（**修正了先前的一个错误假设**）

`main.c:405-419`：

```c
case BLE_ADV_EVT_IDLE:
    if (m_epd.config.wakeup_pin != 0xFF) {
        if (m_epd.config.display_mode == MODE_PICTURE) sleep_mode_enter();  // System OFF
        else setup_wakeup_pin(m_epd.config.wakeup_pin);
    } else {
        advertising_start();   // ← 默认走这里
    }
```

默认配置宏 `EPD_CFG_52811 = {0x14,0x13,0x06,0x05,0x04,0x03,0x02,0x02,0xFF,0x12,0x07}`
（`EPD/EPD_service.c:27`，字段顺序见 `EPD/EPD_config.h`）⇒ **`wakeup_pin = 0xFF`**。

**结论：只要不写 `SET_PINS` 之外的配置去改 `wakeup_pin`，设备永远不会进 System OFF，广播 120 s 超时后会自动重启。**
⇒ esp32c3 **任何时候都能连上**，不存在「120 s 连接窗口」的硬约束。这对排队机制是重大利好（见 §8）。

> ⚠️ 反过来：如果哪天有人把 `wakeup_pin` 配成非 `0xFF`，而 `display_mode` 已被 `CLEAR`/`REFRESH` 置成 `MODE_PICTURE`，
> 设备会在下一次广播超时后 **System OFF**，只能按键唤醒。**Worker 侧永不下发会改 `wakeup_pin` 的配置**（即永不用 `SET_CONFIG 0x90`）。

### 1.4 RLE 契约（三端必须一致）

`EPD/EPD_service.c:33-58` 的 `rle_decompress_from`：

```c
uint8_t control = src[*src_pos];
if (control & 0x80) {                 // 重复段
    uint32_t count = (control & 0x7F) + 3;   // 3 ~ 130
    // 下一字节为填充值
} else {                              // 字面量段
    uint32_t count = control + 1;             // 1 ~ 128
}
```

- 压缩侧（`html/js/rle.js`）：
  - 重复段长度上限 **130**（`runLen < 130`），编码 2 字节
  - 字面量段长度上限 **≤ 128**（`maxLiteralSize`），编码 `1 + count` 字节
  - **每块必须以完整编码单元结尾**（`codeLen = (control & 0x80) ? 2 : control + 2`）
- 解压侧：固件 `rle_out[UINT8_MAX]`（**255 字节栈缓冲**），解不下整个码时就 `break` 交给下一次 `write_ram`
  ⇒ RLE 压缩率低时只是「一次写入的字节变少」，**不会出错**，只是 BLE 事务变多。

### 1.5 三色像素格式（**渲染管线的唯一正确输出**）

`html/js/dithering.js:700-737` `processImageData(imageData, 'threeColor')`：

```
byteWidth = ceil(width / 8)           // 648 / 8 = 81
blackWhiteData = Uint8Array(height * byteWidth)   // 81 × 480 = 38,880 B
redWhiteData   = Uint8Array(height * byteWidth)   // 38,880 B
processedData  = blackWhiteData ++ redWhiteData   // 77,760 B

逐像素：
  grayscale       = round(0.299r + 0.587g + 0.114b)
  blackPlane  bit = grayscale >= 140 ? 1 : 0        // 1 = 白，0 = 黑
  redPlane    bit = (r > 160 && r > g && r > b) ? 0 : 1   // 0 = 红，1 = 白
  位序：MSB 在左，bitIndex = 7 - (x % 8)
```

**语义归纳**：

| 目标墨色 | black 面 bit | red 面 bit |
|---|---|---|
| 白 | 1 | 1 |
| 黑 | **0** | 1 |
| 红 | 1 | **0** |

- 两个平面**各自按行对齐**（不是整幅连续），`byteWidth = 81`，末字节高 0 位不用（648 = 81×8 刚好整除，无填充位）。
- 发送顺序：**先 black 面（flags `0x02|0x04` 首块）→ 再 red 面（flags `0x01|0x02|0x04` 首块）→ 最后 `REFRESH 0x05`**。
- `UC81xx_WriteRam` 里 `begin && black` 才 `SetWindow(0,0,648,480)`，红面首块不重设窗口 ⇒ **顺序不能反**（`EPD/UC81xx.c:250-269`）。

### 1.6 彩云 API（`refs/彩云API.md`）

```
GET https://api.caiyunapp.com/v2.6/{token}/{经度},{纬度}/weather
    ?lang=zh_CN&unit=metric&alert=true&dailysteps=4&hourlysteps=24
```

- **路径里经度在前、纬度在后**；响应 `location` 是 `[纬度, 经度]`（反过来！）
- 一次打包 `result.realtime` / `minutely` / `hourly` / `daily` / `alert` / `forecast_keypoint`
- `minutely` **仅企业套餐返回**；`hourly.*.precipitation[].probability`、`daily.*.precipitation_probability` 是否返回**取决于套餐版本**
  ⇒ 必须**运行时探测 + 降级**
- 错误结构：`{"status":"failed","error":"...","api_version":"2.6"}`

---

## 2. 系统架构

### 2.1 单 Worker 拓扑（沿用 AGENTS.md §7 决策）

```
worker/
├── wrangler.toml
├── package.json
├── tsconfig.json
├── schema.sql                       # D1 建表
├── scripts/
│   ├── gen-glyphs.mjs              # 离线：BDF → 字形表 TS（提交产物）
│   ├── build-preview.mjs           # 生成 public/preview.html（假数据静态预览）
│   ├── build-public.mjs            # 生成 public/js/（同构 TS → 浏览器 ESM，零依赖）
│   ├── charset-weather.txt         # 预置城市名字符集
│   └── fetch-font.sh               # 说明用，不自动跑（本机不装依赖）
├── public/                          # 静态资源（管理页）
│   ├── index.html                  # 管理页：台账 / 队列状态 / 预览 / Web Bluetooth 直推
│   ├── app.js                       # UI 逻辑 + Web Bluetooth 连接/推送
│   ├── style.css
│   ├── js/                         # ★ 生成产物：src/render、src/weather/{types,json}、src/ble → ESM
│   ├── preview.html                # 本地假数据预览
│   └── preview.png
└── src/
    ├── index.ts                     # fetch 分流 + scheduled + 导出 Gateway DO
    ├── api/
    │   ├── devices.ts               # /api/devices CRUD（D1）
    │   ├── refresh.ts               # /api/refresh 立即推送
    │   ├── weather.ts               # /api/weather 返回 WeatherVM JSON（管理页同构渲染/直推取数）
    │   └── preview.ts               # /api/preview 返回 PNG（调试用）
    ├── do/
    │   └── gateway.ts               # class Gateway extends DurableObject
    ├── queue/
    │   └── dispatcher.ts            # 串行队列状态机
    ├── ws/
    │   └── protocol.ts              # WS 消息类型 + 编解码（双端共享）
    ├── render/                       # ★ 同构：Worker 与浏览器共用
    │   ├── canvas.ts                # Bitmap 原语（fill/line/rect/text/bitmap）
    │   ├── glyphs.ts                # 生成产物：中文/数字点阵表
    │   ├── ascii5x7.ts              # 手写 ASCII 5×7 点阵（num8 / 缺字兜底）
    │   ├── icons.ts                 # 图标位图（天气/箭头；battery 备用）
    │   ├── planes.ts                # 位平面 → RGBA（预览 canvas）
    │   └── templates/
    │       ├── weather.ts           # 5.83" 天气版式
    │       └── index.ts             # 模板注册表
    ├── ble/                          # ★ 浏览器 Web Bluetooth 直推（纯逻辑，可 Node 单测）
    │   ├── rle.ts                   # RLE 压缩 + 按码边界分块 + 解码校验
    │   ├── commands.ts              # UUID / 命令 / epd_config_t / 通知解析
    │   ├── session.ts               # 握手、WRITE_IMAGE 分块与流控、REFRESH
    │   └── compat.ts                # Web Bluetooth 兼容性提示（Safari / iOS）
    └── weather/
        ├── caiyun.ts                # 彩云客户端 + 字段归一化
        ├── types.ts
        ├── json.ts                  # WeatherVM ↔ JSON（epoch ms）
        └── sample.ts                # 示例天气数据（无 token / 失败回退）
```

### 2.2 状态归属

| 状态 | 存放 | 理由 |
|---|---|---|
| 设备台账（别名 / 广播名 / MAC / 型号 / 经纬度 / 模板 / 启用） | **D1** | Cron 需要枚举；Web 页需要 CRUD |
| WS 连接、待发队列、in-flight job、最后在线 | **DO storage**（SQLite 后端） | 连接态只有 DO 能持有 |
| 渲染结果缓存（同一时刻同一模板） | **Cache API**（可选） | 省 CPU |

### 2.3 路由表

| 路径 | 处理 |
|---|---|
| `GET /device/ws` | WS Upgrade → `env.GATEWAY.get(idFromName('main')).fetch(req)` |
| `GET/POST/PATCH/DELETE /api/devices` | D1 CRUD（`run_worker_first` 保护） |
| `POST /api/refresh` | 指定别名立即入队 |
| `GET /api/status` | 队列 / 在线状态快照（调试） |
| `GET /api/weather?alias=…` 或 `?city=北京&lon=…&lat=…` | 返回归一化 WeatherVM JSON（管理页同构渲染/直推取数；无 token/失败回退示例数据） |
| `GET /api/preview?template=weather&…` | 返回 1bpp 位图转 PNG，本地看效果 |
| `POST/GET /api/scan` | 通过网关扫描附近设备 / 读取上次 `scan_result`（管理页路径 B） |
| `*` | `env.ASSETS`（管理页） |

---

## 3. 渲染管线（`src/render/`）

### 3.1 设计原则

1. **同构**：`render/` 里不 `import` 任何 Cloudflare 或 Node 专有 API（`Buffer` 也不行），只用 `Uint8Array` / `Math` / `Date`。
   ⇒ Worker 定时渲染 + 浏览器预览 + 浏览器 BLE 直推，**同一份代码**。
2. **零运行时依赖**：不引入 `canvas` / `sharp` / `resvg` / `satori`。全部自写位图原语。
3. **颜色是枚举不是 RGB**：`type Ink = 0 | 1 | 2`（白/黑/红）。写完直接 `toPlanes()` 出两个位平面，不经过 RGBA。

### 3.2 `Bitmap` 原语 API（`canvas.ts`）

```ts
export const WHITE = 0, BLACK = 1, RED = 2;
export type Ink = 0 | 1 | 2;

export class Bitmap {
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number, fill?: Ink);

  fill(ink: Ink): void;
  set(x: number, y: number, ink: Ink): void;           // 越界忽略
  get(x: number, y: number): Ink;

  hline(x0: number, x1: number, y: number, ink: Ink): void;
  vline(x: number, y0: number, y1: number, ink: Ink): void;
  rect(x: number, y: number, w: number, h: number, ink: Ink): void;      // 描边 1px
  fillRect(x: number, y: number, w: number, h: number, ink: Ink): void;
  line(x0: number, y0: number, x1: number, y1: number, ink: Ink): void;  // Bresenham
  dashedHLine(x0: number, x1: number, y: number, ink: Ink, on?: number, off?: number): void;

  text(s: string, x: number, y: number, opt: TextOpt): number;   // 返回绘制宽度
  drawBitmap(src: Bitmap, x: number, y: number, ink: Ink, scale?: number): void;

  toPlanes(): { black: Uint8Array; red: Uint8Array };  // 81×480 各一
}

interface TextOpt { font: FontId; ink: Ink; align?: 'left' | 'center' | 'right'; scale?: number; }
```

`text()` 的 `scale` 用**最近邻整数放大**（墨水屏本身就是块状像素风，模板里的「20」正是这个观感）。

### 3.3 字形表（`glyphs.ts`，**离线生成、提交产物**）

| 字体 ID | 用途 | 来源 | 尺寸 |
|---|---|---|---|
| `cn16` | 中文正文 / 城市名 / 星期 / 风 | 文泉驿点阵宋体 16px BDF | 16×16 |
| `num16` | 小号数字 / 单位 | 同上（ASCII 段） | 8×16 |
| `num8` | 极小号（轴标签、脚注） | 自制 5×7 点阵 | 5×7 |

**大号「20」与「°C」**：`cn16`/`num16` 的 `scale: 4`（64px）或 `scale: 3`（48px）最近邻放大，**第一版不另做字形**。
若观感不可接受，再单独手绘 40×64 数字点阵（10 个数字 ≈ 3.2 KB）。

**模板字号/笔画约定（2026-12-19 优化）**：正文优先原生 16px（`cn16`/`num16`）或原生 12px（`cn12`/`num12`，来自 `wenquanyi_9ptb.bdf` 的 12×14/8×14 点阵），大号数字与标题只用整数倍 `scale`（2×/3×/4×…）；标题/标签可设 `bold: true`（伪粗体：横向 +1px、纵向 +scale px，任意整数倍缩放均生效；月历 2× 标题横画 2→4px、竖画 4→5px），避免原先 0.625/0.75/0.875/1.125/1.75 等小数缩放造成的笔画粗细不均与细节丢失；月历星期条改用白底黑/红字 + 2px 底边线，避免细白线压在黑底上发虚。

**离线脚本 `scripts/gen-glyphs.mjs` 的契约**：

```
输入：<bdf 文件路径> <字符集 txt> <输出 ts 路径>
输出：export const CN16: Record<number, Uint8Array>;   // key = codePoint，value = 16 行 × 2 字节
      export const CN16_ASCENT = 13;
      export const CN16_HEIGHT = 16;
      // 传 --small=wenquanyi_9ptb.bdf 时追加原生 12px 小字表：
      export const CN12: Record<number, Uint8Array>;   // 12×14（每行 2 字节）
      export const NUM12: Record<number, Uint8Array>;  // ASCII 8×14（每行 1 字节）
```

- BDF 是**纯文本**格式，用 `node:fs` 逐行解析，**零依赖**
- 字符集来自「模板里出现的所有中文字符」的并集，写死在 `scripts/charset-weather.txt`
  （城市名是用户输入的，**必须额外兜底**：见 §3.4）
- 生成产物入库（`glyphs.ts` 体积估算：weather 模板约 60 个汉字 × 32 B ≈ 2 KB，可接受）

> **许可**：文泉驿点阵宋体为 GPLv2 + 字体嵌入例外；若需更宽松，改用 **GNU Unifont `.hex`**（纯文本、OFL-1.1/GPL+例外），
> 解析方式等价（`HEX` 格式：`<码点>:<16 行 32 位十六进制>`）。二者在脚本里做成可插拔的 `FontSource`。

### 3.4 缺字兜底（**必须做，否则城市名会变空白**）

城市名 / 风向 / 天气描述是**运行时任意字符串**，不可能全部预生成。

| 策略 | 说明 |
|---|---|
| ① 字符集白名单 | `devices` 表存 `charset_ok`；管理页校验城市名只含字形表已覆盖的字，否则提示 |
| ② 缺字画「□」 | `text()` 遇未知码点画 16×16 空心方框，并 `console.warn` |
| ③ 构建期扩充 | `scripts/charset-weather.txt` 里预置全国 300+ 地级市名 + 34 个省会 + 常见县，覆盖 95% 场景 |

**第一版采用 ② + ③**：兜底不崩，预置常用字。

### 3.5 图标（`icons.ts`）

1bpp 位图，每张用字符串字面量写（`.` = 白，`#` = 黑，`R` = 红），编译期转 `Uint8Array`：

```ts
const SUN = bitmap(`
....#....
..#...#..
....#....
#########
....#....
..#...#..
....#....
`);
```

首批需要：`sun` / `moon`（月牙，红黑双色）/ `cloud` / `cloudSun` / `rain` / `snow` / `thunder` / `fog` / `arrow`。
`battery` 图标保留备用：右上角电量区由 nRF52811 固件本地绘制（见 §4.5），Worker 模板不使用。

> 月牙在模板里是**红色填充 + 黑色描边**，用两图层叠加实现（先 `RED` 实心，再 `BLACK` 描边）。

---

## 4. weather 模板 · 5.83" 648×480 版式

### 4.1 4.2" → 5.83" 重排策略

| 维度 | 4.2" (400×300) | 5.83" (648×480) | 处理 |
|---|---|---|---|
| 宽 | 400 | 648 | +62% |
| 高 | 300 | 480 | +60% |
| 宽高比 | 4:3 (1.333) | 27:20 (1.35) | 接近，但仍需重算 |
| 顶栏 | 单行 | 单行（更宽松） | 字号 14 → 18/20 |
| 主体 | 左「大温度」+ 右「3 天」 | 同，左列加宽 | 大数字 96 → 132 px |
| 折线图 | 高度 ~70 px | 高度 ~150 px | **纵向拉伸，可标 6 个数据点** |

### 4.2 版式坐标（像素，左上原点）

```
┌──────────────────────────────────────────────────────────────────────┐ 0
│ 北京  更新于 10:15                    10月9日  星期五   （电量留白）│ 8..38   顶栏
├──────────────────────────────────────────────────────────────────────┤ 44      分隔线
│                                                                      │
│  ◗◗          ┌────┐┌────┐  °C        明天   ☀   14~27°C           │ 56..190
│  ◗◗          │ 20 ││ 20 │                ·····················        │
│  ◗◗          └────┘└────┘            后天   ☀   14~26°C           │
│   月牙         晴        14~26°C         ·····················        │
│               体感 17°C   湿度 29%     周五   ☁   15~26°C           │ 200..250
│               西南风 2级  降水 0%                                    │
├──────────────────────────────────────────────────────────────────────┤ 258     分隔线
│                                       →气温(℃)  ▨降水概率(%)       │ 264
│        20°                                                          │
│             18°         17°                       26°   26°         │ 280..420
│                  15°                                                 │
│     ▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁        │ 428     基线
├──────────────────────────────────────────────────────────────────────┤ 434     轴
│ 现在      1时      5时      9时      13时      17时                 │ 440..462
└──────────────────────────────────────────────────────────────────────┘ 480
```

### 4.3 元素表

| # | 元素 | 位置 (x,y) | 字号 / 尺寸 | 内容示例 | 数据来源（彩云字段） |
|---|---|---|---|---|---|
| 1 | 城市名 | 18, 10 | `cn16` @ 20 | 北京 | `devices.location_name` |
| 2 | 更新时间 | 96, 14 | `cn16` @ 12 | 更新于 10:15 | 渲染时刻（本地时区） |
| 3 | 日期 | 430, 10 | `cn16` @ 16 | 10月9日 | `now` |
| 4 | 星期 | 528, 10 | `cn16` @ 16 | 星期五 | `now` |
| 5 | 电量区（留白） | ~576..642, 8..38 | — | （白） | 见 4.5：nRF52811 固件本地绘制 |
| 6 | 电池图标 | — | — | 不渲染 | 见 4.5（`battery` 图标仅保留备用） |
| 7 | 天气图标 | 20, 62 | 84×84 | 月牙 | `realtime.skycon` |
| 8 | 大温度 | 122, 58 | `num16` @ scale 4（64×64/字） | 20 | `round(realtime.temperature)` |
| 9 | 单位 | 232, 104 | `cn16` @ 18 | °C | 常量 |
| 10 | 天气描述 | 150, 168 | `cn16` @ 20 | 晴 | `realtime.skycon` 映射中文 |
| 11 | 今日温区 | 268, 176 | `cn16` @ 14 | 14~26°C | `daily.temperature[0].min/max` |
| 12 | 体感 | 150, 204 | `cn16` @ 14 | 体感 17°C | `realtime.apparent_temperature` |
| 13 | 湿度 | 300, 204 | `cn16` @ 14 | 湿度 29% | `realtime.humidity`（0~1 → %） |
| 14 | 风 | 150, 230 | `cn16` @ 14 | 西南风 2级 | `realtime.wind.direction` + `speed` |
| 15 | 降水概率 | 300, 230 | `cn16` @ 14 | 降水 0% | 见 4.4 降级 |
| 16 | 3 天预报 · 行 i | 400, 56 + i×52 | `cn16` @ 14 | 明天 ☀ 14~27°C | `daily[1..3]` |
| 17 | 预报分隔虚线 | 398~630, 82 + i×52 | `dashedHLine` 2/3 | · · · | — |
| 18 | 图例 · 气温 | 470, 264 | `cn16` @ 12 | → 气温(℃) | 常量（红色箭头） |
| 19 | 图例 · 降水 | 556, 264 | `cn16` @ 12 | ▨ 降水概率(%) | 常量（红色方块） |
| 20 | 温度折线 | 40..620 / y 285..410 | `line` 2px | 逐时折线 | `hourly.temperature[0..17]` |
| 21 | 数据点 | 每 4 小时 | 5×5 实心 + 上方标签 | 20° / 18° / … | 同上 |
| 22 | 降水柱 | 40..620 / y 410 向上 | 红实心 3px 宽 | ▁▁▁ | `hourly.precipitation[].probability` |
| 23 | X 轴刻度线 | y 428..434 | 1px 黑 | │ │ │ | — |
| 24 | X 轴标签 | 28, 440 | `cn16` @ 12 | **现在**(红) / 1时 / 5时 / 9时 / 13时 / 17时 | `hourly.datetime` |

**折线图坐标换算**：

```ts
const X0 = 40, X1 = 620, Y_TOP = 285, Y_BOT = 410;
const tMin = Math.min(...temps), tMax = Math.max(...temps);
const tLo = Math.floor((tMin - 1) / 5) * 5;        // 向下取整到 5 的倍数
const tHi = Math.ceil((tMax + 1) / 5) * 5;
const yOf = (t: number) => Math.round(Y_BOT - (t - tLo) / (tHi - tLo) * (Y_BOT - Y_TOP));
const xOf = (h: number) => Math.round(X0 + h / 17 * (X1 - X0));   // h = 0..17
```

> **X 轴只到 17 时**：模板画的是 `now .. now+17h` 共 18 个整点。若 `hourly` 返回 24 个点，**只取前 18 个**；
> 若返回不足（套餐限制），按实际数量重算 `xOf` 的除数。

### 4.4 降水概率的降级链（**必做**）

模板要求「当前降水概率 %」与「逐时降水概率柱」。彩云字段可得性随套餐变化：

| 优先级 | 字段 | 条件 |
|---|---|---|
| 1 | `minutely.probability` | 企业套餐才返回；取 `minutely.probability[0]`（0~1） |
| 2 | `hourly.precipitation[0].probability` | 部分版本返回 |
| 3 | `realtime.precipitation.local.intensity > 0 ? 100 : 0` | 兜底（只能给 0/100） |
| 4 | 隐藏该行 + 柱状图归零 | 最终兜底 |

**实现**：`normalizeWeather()` 输出 `{ precipNowPct: number | null, precipHourly: (number|null)[] }`；
`null` 时版式自动让位（不画柱子、行高压缩 1 行）。

### 4.5 右上角电量区（**留白，由固件本地绘制**）

- nRF52811 固件**本地读取电池电压并绘制电量显示**（电压文案 + 电池图标），位置在屏幕右上角。
- Worker 渲染 weather 模板时，顶栏右侧（约 x 576..642，y 8..38）**整块留白**：不传、不存、也不渲染电压与电池图标；星期文本固定画在 x=528（止于 576）。
- `devices` 表不再需要 `voltage_note` 字段，管理页不提供手填电压。

### 4.6 天空状况映射（`skycon` → 中文 + 图标）

| `skycon` | 中文 | 图标 |
|---|---|---|
| `CLEAR_DAY` | 晴 | `sun` |
| `CLEAR_NIGHT` | 晴 | `moon` |
| `PARTLY_CLOUDY_DAY` | 多云 | `cloudSun` |
| `PARTLY_CLOUDY_NIGHT` | 多云 | `moon` + `cloud` |
| `CLOUDY` | 阴 | `cloud` |
| `LIGHT_RAIN` | 小雨 | `rain` |
| `MODERATE_RAIN` | 中雨 | `rain` |
| `HEAVY_RAIN` | 大雨 | `rain` |
| `STORM_RAIN` | 暴雨 | `thunder` |
| `LIGHT_SNOW` / `MODERATE_SNOW` / `HEAVY_SNOW` / `STORM_SNOW` | 小/中/大/暴雪 | `snow` |
| `FOG` / `HAZE` | 雾 / 霾 | `fog` |
| `DUST` / `SAND` | 浮尘 / 沙尘 | `fog` |
| `WIND` | 大风 | `wind` |
| 其它 | `—` | `cloud` |

**风向**：`wind.direction` 是**度**（0=北，顺时针）。八方位映射 `北/东北/东/东南/南/西南/西/西北`，取 `round(deg / 45) % 8`。
**风力**：`wind.speed` 单位 m/s，按蒲福风级表转「N级」（`<0.3`→0, `<1.6`→1, `<3.4`→2, `<5.5`→3, `<8.0`→4, `<10.8`→5, `<13.9`→6, …）。

---

## 5. 彩云天气集成（`src/weather/`）

### 5.1 请求

```ts
const url = new URL(`https://api.caiyunapp.com/v2.6/${token}/${lon},${lat}/weather`);
url.searchParams.set('lang', 'zh_CN');
url.searchParams.set('unit', 'metric');
url.searchParams.set('alert', 'true');
url.searchParams.set('dailysteps', '4');       // 今天 + 3 天
url.searchParams.set('hourlysteps', '24');
```

- `token` 来自 **`env.CAIYUN_TOKEN`**（`wrangler secret put`），**绝不入库、绝不进前端**
- 超时：`AbortSignal.timeout(8000)`；失败重试 1 次
- 缓存：`caches.default` 按 `lon,lat` 缓存 **10 分钟**（彩云实况 1~5 分钟滚动，10 分钟足够）

### 5.2 归一化（`normalizeWeather()`）

```ts
interface WeatherVM {
  city: string;
  updatedAt: Date;
  skycon: string;
  temp: number;            // realtime.temperature
  apparent: number;        // realtime.apparent_temperature
  humidityPct: number;     // round(realtime.humidity * 100)
  windDirDeg: number;      // realtime.wind.direction
  windSpeedMs: number;     // realtime.wind.speed
  precipNowPct: number | null;
  todayMin: number; todayMax: number;
  hourly: { at: Date; temp: number; precipPct: number | null }[];   // 取 18 条
  daily: { at: Date; skycon: string; min: number; max: number }[];  // 取 4 条
  keypoint: string;        // result.forecast_keypoint
}
```

### 5.3 错误处理

| 情况 | 行为 |
|---|---|
| `status !== 'ok'` | 抛 `WeatherError(code, message)`，**沿用上一次成功的缓存**（KV/Cache），没有则用占位版式 |
| `hourly` 缺失 | 折线图区域画「暂无数据」 |
| `daily` 不足 4 条 | 预报行按实际条数渲染 |
| 网络超时 | 重试 1 次，仍失败则同上 |

> 屏上**绝不显示英文错误**；失败时保留上一帧内容（EPD 不刷新）比刷出「ERROR」更好。

---

## 6. Worker 服务端

### 6.1 `wrangler.toml`

```toml
#:schema node_modules/wrangler/config-schema.json
name = "epd-dashboard"
main = "src/index.ts"
compatibility_date = "2026-12-01"
compatibility_flags = ["nodejs_compat"]

[assets]
directory = "./public"
binding = "ASSETS"
run_worker_first = ["/device/ws", "/api/*"]

[[durable_objects.bindings]]
name = "GATEWAY"
class_name = "Gateway"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["Gateway"]

# 不填 database_id：wrangler deploy 时按 database_name 查找，不存在则自动创建并绑定
[[d1_databases]]
binding = "DB"
database_name = "epd-dashboard-db"

[triggers]
crons = ["5 * * * *", "0 3 * * *"]

[observability]
enabled = true
```

- `5 * * * *`：每小时第 5 分钟刷新天气
- `0 3 * * *`：凌晨 3 点整刷一次（消残影）
- **`run_worker_first` 是必须的**：否则 `/device/ws` 会被静态资源 404 掉（AGENTS.md §7 实现注意）

### 6.2 D1 表结构（`schema.sql`）

```sql
CREATE TABLE IF NOT EXISTS devices (
  alias         TEXT PRIMARY KEY,        -- 别名，URL 安全：[a-z0-9_-]{1,32}
  name          TEXT NOT NULL,           -- 显示名
  adv_name      TEXT,                    -- 广播名 NRF_EPD_XXXX（浏览器可得）
  mac           TEXT,                    -- 完整 MAC（esp32c3 扫描补充，可空）
  model_id      INTEGER NOT NULL DEFAULT 16,   -- 0x10
  width         INTEGER NOT NULL DEFAULT 648,
  height        INTEGER NOT NULL DEFAULT 480,
  color         INTEGER NOT NULL DEFAULT 2,    -- 2 = 三色
  template      TEXT NOT NULL DEFAULT 'weather',
  location_name TEXT,
  location_lon  REAL,
  location_lat  REAL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_devices_adv ON devices(adv_name) WHERE adv_name IS NOT NULL;
```

> `adv_name` 是唯一可靠的设备标识（浏览器拿不到 MAC）。`mac` 只用于展示，esp32c3 按 **`adv_name` 前缀匹配扫描**。

### 6.3 `scheduled()`

```ts
async function scheduled(controller, env, ctx) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM devices WHERE enabled = 1 ORDER BY sort_order, alias'
  ).all<DeviceRow>();
  if (!results.length) return;

  const gw = env.GATEWAY.get(env.GATEWAY.idFromName('main'));
  await gw.fetch('https://do/enqueue', {
    method: 'POST',
    body: JSON.stringify({ devices: results.map(r => r.alias), reason: controller.cron }),
  });
}
```

> **渲染在 DO 里做还是 schedule 里做？** ⇒ **在 DO 里做**。理由：DO 是单线程串行的，天然对齐「一块屏画完再画下一块」，
> 且渲染结果直接进队列，不用跨进程传 77 KB。

### 6.4 `fetch()` 分流骨架

```ts
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/device/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected ws', { status: 426 });
      if (req.headers.get('X-Gateway-Token') !== env.GATEWAY_WS_TOKEN) return new Response('forbidden', { status: 403 });
      return env.GATEWAY.get(env.GATEWAY.idFromName('main')).fetch(req);
    }
    if (url.pathname === '/api/devices') return handleDevices(req, env);
    if (url.pathname === '/api/refresh') return handleRefresh(req, env);
    if (url.pathname === '/api/status')  return handleStatus(env);
    if (url.pathname === '/api/weather') return handleWeather(req, env);
    if (url.pathname === '/api/preview') return handlePreview(req, env);
    return env.ASSETS.fetch(req);
  },
  scheduled,
};
export { Gateway } from './do/gateway';
```

> **WS 鉴权放 header**（`X-Gateway-Token`），**不放 query string**（query 会进日志，AGENTS.md §7）。
> 浏览器 `WebSocket` API 不能设自定义 header ⇒ 管理页的「WS 调试」走 `/api/status` 的 SSE 或轮询，不走 `/device/ws`。

---

## 7. WebSocket 协议（Worker ⇄ esp32c3）

> 这个契约是 **esp32c3 固件计划的输入**，一旦定版，两端同步改。

### 7.1 帧类型

| 类型 | 方向 | 格式 | 用途 |
|---|---|---|---|
| 控制 | 双向 | **Text/JSON** | 握手、任务、ACK、心跳 |
| 数据 | Server→Client | **Binary** | 位平面原始字节（避免 base64 膨胀 33%） |

### 7.2 二进制数据帧

```
偏移  长度  含义
0     1     0xA1                  魔数
1     8     jobId（8 字节 ASCII，左对齐补 \0）
9     1     plane：'B' = 黑面 0x42，'R' = 红面 0x52
10    N     平面原始字节（648×480 → 81×480 = 38,880 B）
```

> `jobId` 由 `crypto.randomUUID()` 去掉连字符后取前 8 位大写十六进制（如 `A1B2C3D4`），
> 正好放进 8 字节字段；控制消息 `id` 与二进制帧头部使用同一个 8 字符 jobId。

单帧 38,890 B，远低于 DO WebSocket 单条消息上限（1 MiB）。

### 7.3 控制消息

**Client → Server**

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

**Server → Client**

```jsonc
// 任务头：随后紧跟两个二进制帧（B 面、R 面）
{ "t": "job", "id": "<jobId>", "dev": "NRF_EPD_ABCD",
  "modelId": 16, "w": 648, "h": 480, "color": 2,
  "planes": ["B", "R"], "timeoutMs": 90000 }

// 心跳（30 s 一次）
{ "t": "ping", "ts": 1765000000 }

// 发起扫描
{ "t": "scan", "durationMs": 10000 }
```

### 7.4 阶段语义（**排队机制的判据**）

| stage | 含义 | 到达即表示 |
|---|---|---|
| `connected` | esp32c3 已通过 BLE 连上该 `adv_name` | 可以开始发数据 |
| `written` + `plane:"B"` | black 面全部 `WRITE_IMAGE` 写完 | — |
| `written` + `plane:"R"` | red 面全部写完 | — |
| `refreshed` | 已发 `REFRESH 0x05` 且**面板 BUSY 拉低结束** | **这块屏真的画完了** ← 队列放行条件 |

> **只有 `stage === "refreshed"` 才算成功**。只发完数据不刷新，屏幕还是旧画面。
> esp32c3 必须等 `EPD_WaitBusy` 结束（UC8179 全刷约 2~3 s）再发 `refreshed`。

### 7.5 幂等

- `jobId` 由 Worker 生成（`crypto.randomUUID()` 派生 8 位大写十六进制，适配二进制帧 8 字节字段），**同一个 job 重发时 jobId 不变**
- esp32c3 收到已完成的 `jobId` 直接回 `refreshed`，不重传
- 断线重连后 Worker **重发 in-flight job**，esp32c3 靠 jobId 去重

---

## 8. 多屏推送排队机制

### 8.1 为什么必须串行

1. **BLE 物理限制**：nRF52811 是 peripheral，esp32c3 作为 central **同一时刻只能维持一条连接**（多连接会抢占带宽、且固件的 `ble_epd_t` 是单例）。
2. **固件单例**：`EPD_service.c` 的 `m_epd` 全局唯一，连接句柄只有一个。
3. **屏幕刷新耗时长**：UC8179 全刷 2~3 s，期间 BUSY 拉低，写 RAM 会失败。

⇒ **队列是全局单条，不是每屏一条并行**。

### 8.2 状态机（`queue/dispatcher.ts`，跑在 DO 内）

```
                 ┌──────────────────────────────────────────────┐
                 │                                              │
   enqueue ──▶ PENDING ──dispatch──▶ SENT ──ack:connected──▶ WRITING_B ──ack──▶ WRITING_R ──ack──▶ REFRESHING
                                                                                                  │
                                                                                       ack:refreshed
                                                                                                  ▼
                                                                                                DONE
                                   任一步骤超时 / ack ok=false ──▶ 重试 (≤ N 次) ──▶ FAILED
```

| 状态 | 超时 | 超时动作 |
|---|---|---|
| `SENT`（等 connected） | 15 s | 重试（重启广播等待 / 重发 job） |
| `WRITING_B` | 45 s | 重试 |
| `WRITING_R` | 45 s | 重试 |
| `REFRESHING` | 30 s | 重试 |
| 总 job | 150 s | 标记 `FAILED`，**继续下一块**（不阻塞整队） |

**重试上限 2 次**，第 3 次失败写日志并跳过。

### 8.3 持久化（DO storage）

```ts
interface QueueState {
  current: Job | null;          // 正在跑的
  pending: Job[];               // 等待的（FIFO）
  lastError: { alias: string; message: string; at: number } | null;
}
```

- 每次状态迁移 `ctx.storage.put('queue', state)`
- 用 `ctx.storage.setAlarm(now + 1000)` 驱动推进（DO 的 alarm 天然串行、可休眠）
- **DO 实例被驱逐后重启**：`blockConcurrencyWhile()` 里从 storage 恢复，把 `current` 重新置为 `SENT` 并重发

### 8.4 关键实现点

```ts
async dispatch() {
  const st = await this.load();
  if (st.current) return;                  // 已有 in-flight，不并发
  const next = st.pending.shift();
  if (!next) return;
  st.current = next;
  await this.save(st);
  await this.sendJob(next);                // 渲染 + 发 job 头 + 两个二进制帧
  await this.ctx.storage.setAlarm(Date.now() + 1000);
}

async onAck(msg) { /* 校验 jobId → 迁移状态 → dispatch() 推进下一块 */ }
async alarm()    { /* 检查超时 → 重试或失败 → dispatch() */ }
```

**防重入**：DO 是单线程的，但 `await` 之间可能交错 ⇒ 用 `this.lock`（Promise 链）串行化 `dispatch()`。

### 8.5 无网关在线时

- `hello` 未到达（没有 WS 连接）⇒ 队列只堆积，`alarm` 每 30 s 检查一次，不耗 CPU
- **不丢弃**：`enabled=1` 的屏的 job 保留最近 1 条（同一别名去重，只留最新）
- 上线后一次性推完

### 8.6 与 120 s 广播超时的关系（**已澄清**）

| 假设 | 实际 |
|---|---|
| ~~120 s 后设备睡眠，必须抢窗口~~ | ❌ 错。`wakeup_pin = 0xFF`（默认）⇒ 120 s 后**重启广播**，永远可连 |
| 真正需要担心的 | ✅ 若某块屏被人为配了 `wakeup_pin` 且处于 `MODE_PICTURE`，会 System OFF。Worker 永不发 `SET_CONFIG (0x90)`，**不会触发** |

⇒ **排队不需要「抢 120 s 窗口」的复杂逻辑**，只需正常的 connect 超时重试（15 s）。

---

## 9. 管理页（`public/`，Web Bluetooth）

### 9.1 页面结构

```
┌─ 设备列表 ─────────────────────────────────────────────┐
│ 别名   名称    广播名          型号      状态   操作    │
│ p1    客厅大屏 NRF_EPD_ABCD   5.83"三色 在线   [刷屏]   │
│ p2    卧室     NRF_EPD_1234   3.98"     离线   [刷屏]   │
│                                    [+ 添加设备]        │
└────────────────────────────────────────────────────────┘

┌─ 手动刷屏（Web Bluetooth 直连）────────────────────────┐
│ [连接附近的屏幕]  NRF_EPD_ABCD  MTU: 244  RLE: 开      │
│ 模板: [weather ▾]  城市: [北京]                        │
│ ┌─ 预览 648×480 ──────┐  [推送到屏幕]                 │
│ │  (canvas 预览)       │                              │
│ └─────────────────────┘                              │
└────────────────────────────────────────────────────────┘
```

### 9.2 三条设备接入路径

| 路径 | 实现 | 得到什么 |
|---|---|---|
| **A. 浏览器 Web Bluetooth** | `navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }] })` | `device.name` = `NRF_EPD_XXXX`（**拿不到 MAC**） |
| **B. esp32c3 扫描** | 管理页 `POST /api/scan` → 通过 WS 发 `{t:"scan"}` → 网关回 `scan_result`（含 MAC + RSSI） | `adv_name` + 完整 `mac` |
| **C. 手动输入** | 表单填别名 + 广播名 + 型号 | 全部手工 |

**推荐组合**：A 取广播名 → 用户填别名 → 若要 MAC 则走 B 补齐。**没有 B 也能工作**（推送只认 `adv_name`）。

### 9.3 浏览器直推流程（复用 `html/js/` 的逻辑）

```
1. requestDevice → gatt.connect
2. getPrimaryService(SVC) → getCharacteristic(CMD)
3. startNotifications → 收 13 字节 epd_config_t（第一个包）
4. write(INIT, [0x10])            → notify "mtu=244 rle=1"
5. 渲染（调用 render/templates/weather.ts，同构）→ black / red 两平面
6. writeImage(black, 'bw')        → RLE 压缩 → 按 242 字节码边界分块
7. writeImage(red,   'red')
8. write(REFRESH)
9. 等待 BUSY 结束 → 完成
```

**流控**：默认逐块 `writeValueWithResponse`（`EPD_INTERLEAVED_COUNT = 0`）；每次 `pushImage` 先重新 `INIT` + `CLEAR(refresh=0)` 清显存，再写黑/红平面 + `REFRESH`。原参考实现「每 50 个无响应写插 1 个带响应写」在只发 50~55 块的月历帧上确认次数过少，固件写事件队列满时会静默丢块导致花屏/旧帧残留，worker 侧不再沿用。

> ⚠️ **iOS Safari 不支持 Web Bluetooth** ⇒ 用 **Bluefy** 浏览器；桌面用 **Chrome / Edge**。

### 9.4 预览

- 管理页用 `<canvas>` 把 `Bitmap.toPlanes()` 经 `src/render/planes.ts` 的 `planesToRgba()` 反解成 RGBA 画出来（白 / 黑 / 红配色与 `/api/preview` PNG 一致）
- 也可 `GET /api/preview?template=weather&city=北京` 返回 PNG（Worker 里手写 PNG 编码器，~60 行，用 `DecompressionStream`/`CompressionStream('deflate')`）

### 9.5 实现落点（Phase 3）

- **页面**：`public/index.html` + `public/app.js` + `public/style.css` —— 设备台账增删改 / 单块或全部刷新 / 队列与网关状态轮询（5 s）/ 预览 canvas / Web Bluetooth 直推 / 日志面板。
- **取数**：管理页先请求 `GET /api/weather?alias=<设备别名>`（或 `?city=北京`）拿到归一化 `WeatherVM` JSON（`src/weather/json.ts` 序列化，时间为 epoch ms）；彩云 token 仍只在 Worker 内使用，无 token 或请求失败回退 `src/weather/sample.ts` 示例数据（`source=sample`），前端不感知 token。
- **同构产物**：`scripts/build-public.mjs` 用 Node 内置 `module.stripTypeScriptTypes`（零依赖）把 `src/render/*`、`src/weather/{types,json}.ts`、`src/ble/*` 转成浏览器 ESM 输出到 `public/js/`，并把相对 import 的 `.ts` 后缀改写为 `.js`。改动这些同构模块后运行 `npm run build:public`；`phase3.test.mjs` 会对比磁盘产物与源文件一致性。
- **BLE 会话**：`src/ble/session.ts`（`EpdBleSession`）封装 `INIT → 收到 mtu/rle → pushImage()`（重新 `INIT` → `CLEAR` 清显存 → `writeImage(black,'bw')` → `writeImage(red,'red')` → `REFRESH`），默认逐块带响应流控（`interleavedCount=0`）；`src/ble/commands.ts` 负责 UUID/命令/`epd_config_t`/文本通知解析；`src/ble/compat.ts` 负责 Safari/iOS（Bluefy）提示。
- **直推约束**：只走 `0x10`（5.83" 三色 648×480）双平面协议；页面不提供 `SET_CONFIG (0x90)` / 改 `wakeup_pin` 的入口；`REFRESH` 后无阻塞等待 BUSY 的通道，界面提示等待约 2~3 s 并标注「刷新完成前请不要操作」。
- **隔离测试按钮**：管理页提供「清屏（白）」（`session.clear(true)`）与「测试全黑」（`solidPlanes(648, 480, 'black')` → 黑面全 0、红面全 0xFF，整屏纯黑经 `pushImage()` 推送），用于判断黑度不足来自面板/驱动还是模板内容。

---

## 10. 阶段计划

> 状态图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞
> **本机不装依赖、不 `npm install`、不 `wrangler deploy`**；所有验证在浏览器本地 + Cloudflare 控制台人工执行。

### Phase 0 — 工程骨架与渲染原语

- [x] **W0-1** 建 `worker/` 骨架：`package.json`（仅 `devDependencies`：`wrangler`、`typescript`、`@cloudflare/workers-types`）、`tsconfig.json`、`wrangler.toml`
- [x] **W0-2** `src/render/canvas.ts`：`Bitmap` 类（fill / set / line / rect / fillRect / hline / vline / dashedHLine / drawBitmap / toPlanes）
- [x] **W0-3** `src/render/glyphs.ts` 的**占位版**：手写 ASCII 5×7 点阵（数字 + 大小写字母 + 常用标点）先跑通管线
  （实际落在 `src/render/ascii5x7.ts`；`glyphs.ts` 保持生成产物目标文件，缺字时回退 `ascii5x7.ts`）
- [x] **W0-4** `scripts/gen-glyphs.mjs`：BDF / Unifont-HEX 解析器（零依赖）+ 子集化 + 输出 TS
- [x] **W0-5** 单测：`toPlanes()` 输出与 `html/js/dithering.js` 的 `processImageData` 逐字节比对（用固定 8×8 图案）

**交付物**：能在 Node 里 `render(template)` 出 `{black, red}` 两个 `Uint8Array`。
**DoD**：8×8 测试图案的字节与参考实现**完全一致**；`tsc --noEmit` 通过。

> 当前状态：`node --test test/*.test.mjs` 5/5 通过（2026-12-15）；本机按约定不装依赖，`tsc --noEmit` 待在有依赖的环境执行。

### Phase 1 — weather 模板（5.83"）+ 彩云接入

- [x] **W1-1** `src/weather/caiyun.ts`：请求 + 超时 + 重试 + 归一化 + 降级链（§4.4）
- [x] **W1-2** `src/render/icons.ts`：首批 10 个图标（§3.5）
- [x] **W1-3** `src/render/templates/weather.ts`：按 §4.3 元素表逐项实现
- [x] **W1-4** 中文子集：`scripts/charset-weather.txt` 预置 300+ 城市名，生成 `glyphs.ts`
- [x] **W1-5** `public/preview.html`：本地双击即可用假数据渲染出 648×480 预览（`<canvas>` + `image-rendering: pixelated`）
- [ ] **W1-6** 视觉验收：与 `refs/images/weather-42.png` 的版式意图逐项对照，截图给用户确认

**交付物**：`preview.html` 打开即见 5.83" 天气页。
**DoD**：用户确认版式；缺字段（降水概率）时版式自动让位不崩；中文无缺字（□）；右上角电量区留白。

> 当前状态：W1-1~W1-5 已完成，`npm test` 17/17 通过（2026-12-16）；`preview.html` 含标准/降水/缺字段 3 个场景，右上角电量区留白待固件本地绘制。W1-6 待用户查看 `worker/public/preview.html` 确认版式；`tsc --noEmit` 仍待有依赖环境。

### Phase 2 — Worker 服务端（D1 + DO + Cron + WS）

- [x] **W2-1** `schema.sql` + `wrangler d1 execute --file=schema.sql`（云端执行）
  （`schema.sql` 已落地；本机按约定不装 wrangler，云端建表待人工执行）
- [x] **W2-2** `src/api/devices.ts`：CRUD（校验 `alias` 格式、`adv_name` 唯一）；另含 `src/api/http.ts`、`src/api/refresh.ts`、`src/api/preview.ts`
- [x] **W2-3** `src/ws/protocol.ts`：消息类型 + 编解码（`TextEncoder`/`TextDecoder`，零依赖）
- [x] **W2-4** `src/do/gateway.ts`：`WebSocketPair` + hibernation API（`ctx.acceptWebSocket()`）+ `webSocketMessage` / `webSocketClose` / `alarm`
- [x] **W2-5** `src/queue/dispatcher.ts`：状态机（§8.2）+ 持久化 + 超时重试
- [x] **W2-6** `scheduled()`：枚举 D1 → 入队
- [x] **W2-7** `GET /api/status`：队列快照（调试用）
- [x] **W2-8** 用 `wscat` / 一段 Node 脚本模拟 esp32c3 跑通全流程
  （内置 `test/phase2.test.mjs`：Node 模拟 esp32c3 跑通 4 屏串行、重试、重连/驱逐；真实 `wrangler dev` + `wscat` 待有依赖环境）

**交付物**：`wrangler dev` 本地能跑；模拟网关能收到 job 并回 ack。
**DoD**：4 块屏入队 → 严格串行 → 每块 `refreshed` 后才发下一块 → 断线重连后 in-flight 重发不重复。

> 当前状态：W2-1~W2-8 代码与 Node 模拟测试完成（2026-12-16，`npm test` 28/28 通过）；`src/index.ts`、`src/env.ts`、`api/{devices,refresh,preview,http}.ts`、`do/gateway.ts`、`queue/dispatcher.ts`、`ws/protocol.ts`、`test/phase2.test.mjs` 已落地。`tsc --noEmit`、`wrangler dev` 与云端 D1 建表/secret 设置待有依赖环境执行。

### Phase 3 — 管理页

- [x] **W3-1** `public/index.html` + `app.js`：设备列表 / 增删改 / 触发刷新
- [x] **W3-2** Web Bluetooth 直连：`requestDevice` → 握手 → 收 `epd_config_t` → `INIT` → 显示 MTU/RLE
- [x] **W3-3** `src/ble/rle.ts`：`rleCompress` + `rleCompressMTU`（与 `html/js/rle.js` 逐字节等价）
- [x] **W3-4** 直推：`writeImage('bw')` / `writeImage('red')` / `REFRESH` + 流控
- [x] **W3-5** 预览 canvas（反解位平面 → RGBA）
- [x] **W3-6** 兼容性提示（Safari → 提示用 Bluefy）

**交付物**：浏览器里选屏 → 预览 → 一键推送到真机。
**DoD**：真机刷出正确三色画面；与固件自带 GUI 的渲染结果无差异。

> 当前状态：W3-1~W3-6 代码与 Node 单测完成（2026-12-16，`npm test` 40/40 通过）；新增 `src/ble/{rle,commands,session,compat}.ts`、`src/render/planes.ts`、`src/weather/{json,sample}.ts`、`src/api/weather.ts`、`scripts/build-public.mjs`、`public/{index.html,app.js,style.css}` 与生成产物 `public/js/`、`test/phase3.test.mjs`。单测用模拟固件验证了 RLE 逐字节等价、`WRITE_IMAGE` flags、流控与双平面还原；**尚未在浏览器 / 真机上执行 Web Bluetooth 直推**（需部署后在 Chrome/Edge 或 Bluefy 中实测，DoD 待验收）。

### Phase 4 — 端到端联调（依赖 esp32c3 固件）

- [ ] **W4-1** 与 esp32c3 联调 `/device/ws` 握手 + `hello`
- [ ] **W4-2** 单屏推送 → 核对三色 / 无错位 / 无花屏
- [ ] **W4-3** 双屏串行推送 → 验证队列（第二块在第一块 `refreshed` 之后才开始）
- [ ] **W4-4** 拔电重启 esp32c3 → 重连 → in-flight 重发
- [ ] **W4-5** 记录单屏端到端耗时（渲染 / WS / BLE / 刷新）

**DoD**：Cron 触发后 4 块屏依次刷新完毕，总耗时 < 2 分钟。

### Phase 5 — 收尾

- [x] **W5-1** 其余模板（calendar / dashboard / todo / agenda / timetable / datecard / poetry）逐张补版式
- [x] **W5-2** 监控：`observability` + 失败告警（可选 `ALERT_WEBHOOK_URL`；`wrangler tail` 手动看）
- [x] **W5-3** 文档：`worker/README.md`（部署步骤 / secret 设置 / D1 初始化）
- [x] **W5-4** 成本核对（见 §11 风险表的平台限额）

> 当前状态：W5-1~W5-4 完成（2026-12-17，`npm test` 58/58 通过；2026-12-19 模板字号优化后 61/61；新增全屏纯黑测试后 62/62）。新增 `src/render/templates/{layout,lunar,samples,types,calendar,dashboard,todo,agenda,timetable,datecard,poetry}.ts`（648×480 三色，右上角电量区留白；农历/节气/节日/周数纯计算与固件表对齐）、`src/alert.ts`（任务最终失败时可选 Webhook 告警）、`test/phase5.test.mjs`、`worker/README.md`；`build-public.mjs` 纳入新同构模块并重生成 `public/js/`；`charset-weather.txt` 扩展并重生成 `glyphs.ts`（CN16 711 字 + 原生 CN12/NUM12 小字）；`/api/preview` 与管理页模板下拉支持全部 8 个模板。其余模板当前使用 `samples.ts` 示例 VM（按 `now` 计算），真实数据源后续接入 `Gateway.renderJob`；`tsc --noEmit`、云端部署与真机视觉效果待环境验证。

---

## 11. 风险与依赖

| 风险 | 影响 | 应对 |
|---|---|---|
| **CPU 时间超 Free 额度**（10 ms/次） | 648×480 渲染 + 编码可能 10~40 ms | **上 Workers Paid（$5/月，30 s CPU）**；必要时用 Cache API 缓存渲染结果（W5-4 核对结论同此） |
| **Bundle 体积** | 中文字形表 + 图标撑大 | 子集化（只用到的字）；当前 8 模板 + CN16/CN12 各 711 字生成 JS 约 0.75 MB，Free 3 MiB / Paid 10 MiB 都够 |
| **中文缺字** | 城市名显示 □ | 预置 300+ 城市名 + 缺字兜底 + 管理页输入校验 |
| **彩云 `probability` 字段缺失** | 降水概率显示不了 | §4.4 四级降级链；最终隐藏该行 |
| **彩云 token 泄漏** | 被盗刷 | 只放 `wrangler secret`，**绝不进前端 / 不入库** |
| **电量显示归属** | 顶栏右上角 x≈576..642 需固件叠加 | §4.5：nRF52811 固件本地读取并绘制，Worker 渲染留白 |
| **esp32c3 未实现** | Phase 4 阻塞 | Phase 0~3 全部可独立完成（浏览器直推就能验证渲染） |
| **BLE 一次只能连一块屏** | 无法并行 | 本来就要串行（§8.1），队列设计已对齐 |
| **`wakeup_pin` 被误配** | 设备 System OFF 叫不醒 | Worker **永不发 `SET_CONFIG 0x90`**；管理页不提供该功能 |
| **DO 单实例吞吐** | 4 块屏无压力 | 若未来上百块，才需分片 DO |
| **iOS Safari 无 Web Bluetooth** | 手机端不可用 | 提示用 Bluefy；或走 esp32c3 路径 |
| **RLE 三端不一致** | 花屏 | `worker/src/ble/rle.ts` ↔ `html/js/rle.js` ↔ 固件 `rle_decompress_from` 加逐字节等价测试 |
| **PNG 预览需压缩** | Worker 无 zlib | 用 `CompressionStream('deflate')`（Workers 原生支持） |
| **`run_worker_first` 漏配** | `/device/ws` 404 | `wrangler.toml` 里显式列出；`wrangler dev` 验证 |

### 平台限额速查

| 项 | Free | Paid |
|---|---|---|
| CPU / 次 | 10 ms | 30 s |
| 请求 / 天 | 100 k | 无限（$0.30/百万） |
| Bundle | 3 MiB | 10 MiB |
| D1 读 / 天 | 5 M | 25 B |
| D1 写 / 天 | 100 k | 50 M |
| DO 请求 / 月 | 1 M | 无限 |
| Cron 粒度 | 1 min | 1 min |

> 4 块屏 × 每小时 1 次 × 24 h = **96 次/天** ⇒ 任何额度都绰绰有余。真正的瓶颈只有 **CPU 10 ms**。
>
> **W5-4 核对结论（2026-12-17）**：按 4 屏 × 每小时 1 次 = 96 次/天，再加管理页预览与手动刷新，请求量、D1 读写、DO 请求、Cron 粒度均远低于 Free 上限；
> 唯一风险为单次渲染/编码 CPU 可能超过 Free 的 10 ms 上限，生产建议开启 Workers Paid（$5/月、30 s CPU），或对重复渲染结果加 Cache API 缓存。
> 详细表格见 `worker/README.md`「成本核对」。

---

## 12. 进度总览

| 阶段 | 内容 | 状态 | 备注 |
|---|---|---|---|
| Phase 0 | 工程骨架 + 渲染原语 + 字形表生成 | 🟨 | 代码与 Node 单测完成；`tsc --noEmit` 待验证 |
| Phase 1 | weather 模板 5.83" + 彩云接入 + 本地预览 | 🟨 | 实现与单测完成；电量区留白；W1-6 待用户视觉确认 |
| Phase 2 | Worker 服务端（D1 / DO / Cron / WS） | 🟨 | 代码与 Node 模拟测试完成；`tsc`/`wrangler dev`/云端 D1 建表待环境 |
| Phase 3 | 管理页 + Web Bluetooth 直推 | 🟨 | 代码与 Node 模拟固件测试完成（累计 40/40）；真实浏览器 / 真机直推待验证 |
| Phase 4 | 端到端联调（依赖 esp32c3） | ⬜ | 真机 |
| Phase 5 | 其余模板 + 收尾 | 🟨 | 代码与 Node 单测完成（累计 58/58）；模板视觉/真实数据源/部署待验证 |

**总体进度：Phase 0~3 + Phase 5 代码已实现（Node 单测 58/58；GitHub Actions 部署工作流 `.github/workflows/worker-deploy.yml` 已配置；`tsc`/`wrangler dev`/云端部署与真机直推验证待环境），Phase 4 依赖 esp32c3 跳过**

---

## 13. 涉及文件清单

| 路径 | 作用 | 阶段 |
|---|---|---|
| `.github/workflows/worker-deploy.yml` | GitHub Actions：仅手动 `workflow_dispatch`，测试通过后经 `wrangler-action` 部署并同步 secrets | 部署 |
| `worker/wrangler.toml` | 绑定：D1 / DO / assets / cron | W0-1 |
| `worker/src/index.ts` | `fetch` 分流 + `scheduled` + 导出 `Gateway` | W2-2 / W2-6 |
| `worker/src/env.ts` | 绑定类型（`DB` / `GATEWAY` / `ASSETS` / secret） | W2 |
| `worker/src/api/http.ts` | JSON 响应 / 请求体工具 | W2-2 |
| `worker/src/api/devices.ts` | `/api/devices` CRUD + 校验 | W2-2 |
| `worker/src/api/refresh.ts` | `/api/refresh` 立即入队 | W2-2 |
| `worker/src/api/preview.ts` | `/api/preview` PNG 编码（支持全部 8 个模板；weather 示例取自 `src/weather/sample.ts`，其余用 `samples.ts`） | W2-2 / W5-1 |
| `worker/src/api/weather.ts` | `/api/weather`：按别名/城市返回 `WeatherVM` JSON（彩云失败回退示例） | W3 |
| `worker/src/ws/protocol.ts` | WS 消息类型 + 数据帧编解码 | W2-3 |
| `worker/src/do/gateway.ts` | Durable Object（WS + 渲染 + 队列宿主） | W2-4 |
| `worker/src/queue/dispatcher.ts` | 串行队列状态机 + 持久化 + 超时/重试 | W2-5 |
| `worker/schema.sql` | D1 建表（devices + 索引） | W2-1 |
| `worker/test/phase2.test.mjs` | Phase 2 单测 + Node 模拟 esp32c3 全流程 | W2-8 |
| `worker/src/render/canvas.ts` | `Bitmap` 位图原语 | W0-2 |
| `worker/src/render/glyphs.ts` | **生成产物**：CN16/NUM16（12pt）+ 原生 CN12/NUM12（9pt）点阵表 | W0-4 / W1-4 / W5 |
| `worker/src/render/ascii5x7.ts` | 手写 ASCII 5×7 点阵（缺字兜底 / num8） | W0-3 |
| `worker/test/phase0.test.mjs` | Phase 0 单测（位平面比对 + 字形生成器） | W0-5 |
| `worker/src/render/icons.ts` | 天气 / 箭头图标（`battery` 保留备用） | W1-2 |
| `worker/src/render/planes.ts` | 三色位平面 → RGBA（预览 canvas） | W3-5 |
| `worker/src/render/templates/weather.ts` | 5.83" 天气版式 | W1-3 |
| `worker/src/weather/caiyun.ts` | 彩云客户端 + 归一化 | W1-1 |
| `worker/src/weather/json.ts` | `WeatherVM` ↔ JSON（epoch ms，Worker 与浏览器共用） | W3 |
| `worker/src/weather/sample.ts` | 示例天气数据（无 token / 失败回退） | W1-5 / W3 |
| `worker/src/ble/rle.ts` | RLE 压缩 + 按码边界分块 + 解码校验（与 `html/js/rle.js` 等价） | W3-3 |
| `worker/src/ble/commands.ts` | BLE UUID / 命令 / `epd_config_t` / 通知解析 | W3-2 |
| `worker/src/ble/session.ts` | `EpdBleSession`：握手、双平面分块写入与流控、REFRESH | W3-2 / W3-4 |
| `worker/src/ble/compat.ts` | Web Bluetooth 兼容性提示（Safari / iOS → Bluefy） | W3-6 |
| `worker/public/index.html` | 管理页（模板下拉支持 8 个模板） | W3-1 / W5-1 |
| `worker/public/app.js` | 管理页逻辑 + Web Bluetooth 直推（模板下拉 8 项） | W3-2 / W3-4 / W5-1 |
| `worker/public/style.css` | 管理页样式 | W3-1 |
| `worker/public/js/**` | **生成产物**：`scripts/build-public.mjs` 由同构 TS 生成的浏览器 ESM | W3 |
| `worker/scripts/gen-glyphs.mjs` | 离线字形表生成（CN16/NUM16 + `--small` CN12/NUM12） | W0-4 / W1-4 / W5 |
| `worker/scripts/build-preview.mjs` | 生成双击可看的 `public/preview.html`（3 场景假数据） | W1-5 |
| `worker/scripts/build-public.mjs` | 生成 `public/js/` 浏览器同构模块（零依赖 `stripTypeScriptTypes`） | W3 |
| `worker/test/phase1.test.mjs` | 彩云归一化/降级/重试 + 天气版式/图标/字形覆盖 | W1 |
| `worker/test/phase3.test.mjs` | RLE 等价 / BLE 会话模拟固件 / 预览 / 天气 JSON / `/api/weather` / 兼容性 / 产物同步 | W3 |
| `worker/scripts/charset-weather.txt` | 中文字符集（城市名 + 8 模板固定文案/示例数据，W5 扩展） | W1-4 / W5-1 |
| `worker/src/render/templates/types.ts` | 其余模板 VM 类型 | W5-1 |
| `worker/src/render/templates/layout.ts` | 版式共用工具（顶栏/折行/标签/复选框/圆/富文本/时间分解） | W5-1 |
| `worker/src/render/templates/lunar.ts` | 农历/干支/生肖/二十四节气/节日/2026 放假表/ISO 周数（移植固件表） | W5-1 |
| `worker/src/render/templates/samples.ts` | 其余模板示例 VM（纯计算，无外部数据源时使用） | W5-1 |
| `worker/src/render/templates/{calendar,dashboard,todo,agenda,timetable,datecard,poetry}.ts` | 7 个模板版式（648×480 三色，电量区留白） | W5-1 |
| `worker/src/alert.ts` | 可选失败告警（`ALERT_WEBHOOK_URL`，job 最终失败时 POST） | W5-2 |
| `worker/test/phase5.test.mjs` | Phase 5 单测（农历/节气/节日/7 模板版式/电量区/无缺字/预览/告警/原生 12px 字形与粗体） | W5-1 / W5-2 |
| `worker/README.md` | 部署步骤 / secret / D1 初始化 / 模板 / 监控 / 成本核对 | W5-3 / W5-4 |

**只读参考**（不改）：

| 路径 | 用途 |
|---|---|
| `EPD-nRF5-selfuse/html/js/main.js` | BLE 命令时序 / 流控 / 分块 |
| `EPD-nRF5-selfuse/html/js/rle.js` | RLE 编码参考实现 |
| `EPD-nRF5-selfuse/html/js/dithering.js` | `processImageData` 三色打包参考 |
| `EPD-nRF5-selfuse/EPD/EPD_service.c` | 命令表 / RLE 解压 / display_mode 语义 |
| `EPD-nRF5-selfuse/EPD/UC81xx.c` | DTM1/DTM2 与 SetWindow 时机 |
| `EPD-nRF5-selfuse/main.c` | 广播名 / 广播超时 / 睡眠行为 |
| `refs/彩云API.md` | 彩云 v2.6 接口契约 |
| `refs/images/weather-42.png` | 版式原稿（4.2"） |

---

## 14. 约束与提交规范

- **不在本机 `npm install`、不 `wrangler deploy`、不编固件**；Worker 部署通过 GitHub Actions（`.github/workflows/worker-deploy.yml`），D1 建表 / secret 可在 GitHub Actions 或 Cloudflare 控制台 / 另一台机器执行。
- 本文件与其它 `PLAN*.md` 均**留在仓库外**，不提交 GitHub。
- **不改 `EPD-nRF5-selfuse/` 下任何固件代码**（用户已拍板）。
- **`public/js/` 是生成产物**：改动 `src/render/*`、`src/weather/{types,json}.ts`、`src/ble/*` 后运行 `npm run build:public`；不手改生成文件。
- 提交信息建议：`feat(worker): 8 模板渲染 + 多屏串行推送队列 + 管理页/Web Bluetooth 直推 + 部署工作流`
- 每次只推进一个 Phase，逐项勾选 §12 进度表。
