# nRF52811 固件：电量叠加 + 本地 GUI 裁剪 + 驱动/字体精简 — 实施计划

> 仓库：`FloodLi/EPD-nRF5-selfuse`（fork 自 `tsl0922/EPD-nRF5`）
> 分支：`dev`（`main` 只镜像上游）
> 关联计划：[PLAN.md](./PLAN.md)（Phase 2~5）、[PLAN-Worker.md](./PLAN-Worker.md) §4.5（电量区留白）、[PLAN-UC8179-583-display-fix.md](./PLAN-UC8179-583-display-fix.md)（PTIN/PTOUT 缺陷）、[PLAN-SSD1608-290-clock-partial.md](./PLAN-SSD1608-290-clock-partial.md)（P4 时钟布局，本计划依赖它的 `DrawClock290Landscape`）
> 硬件：nRF52811（192K Flash / 24K RAM）+ SoftDevice S112 v7.3.0（`sd-req = 0x126`）
> 计划创建日期：2026-12-17（2026-12-17 修订：明确 P1/P2/P3 只传图、P4 只时钟）
> 存放位置：**仓库外**（`epd-dashboard/Doc/PLAN-Firmware-battery-and-slim.md`），不提交 GitHub
> 约束：**不在本机编译 / 不装依赖**（编译在 CI 或另一台 build 机器）；改代码 / 提交前先与用户确认

---

## 1. 目标与使用矩阵

### 1.1 目标

| 项 | 目标 |
|---|---|
| **电量显示** | P1（UC8179 648×480 三色）刷新图片时，右上角电量由 **nRF52811 本地**读取电压并叠加，不依赖网关 |
| **叠加方式** | **流式改写**：在 `WRITE_IMAGE` 接收路径上就地替换保留区字节，**不新增任何控制器命令** |
| **不碰 PTIN/PTOUT** | 全程不调用 `0x91 / 0x92`，不引入第二个分页窗口 |
| **P1/P2/P3 无本地 GUI** | 只接受图片模式；清屏 / 刷新 / 休眠 / OTA 等基本操作全部保留 |
| **P4 只保留时钟** | 只保留 `MODE_CLOCK`，日历不进入 P4 |
| **精简** | 型号表只留 P1~P4；**删除整套日历 GUI、大屏时钟、三套字体** |
| **广播频率可配** | 蓝牙广播间隔与广播超时由 Worker 下发、持久化，用于按需在"连得快"与"省电"之间取舍 |
| **不改协议** | `epd_config_t` 13 字节布局、`display_mode_t` / `epd_model_id_t` 数值、**已有** BLE opcode 全部不变（只**追加**新 opcode） |

**验收判据**：`arm-none-eabi-size` 的 `text+data` 结束地址 < `0x29000` 且余量 ≥ 8 KB；上板后 P1 刷图右上角出现电压文本与电量条、其余区域逐像素一致；P4 时钟每分钟刷新正常；P1 推送日历/时钟模式时**不崩溃、不花屏**。

### 1.2 使用矩阵（本计划的前提，后续任何改动都以它为准）

| 屏 | 型号 ID | 驱动 IC | 分辨率 | 本地 GUI | 画面来源 | 生效模式 |
|---|---|---|---|---|---|---|
| P1 | `0x10`（三色）/ `0x11`（黑白同面板） | UC8179 | 648×480 | **无** | Worker 传图 | `MODE_PICTURE` |
| P2 | `0x13`（**待分配**） | JD79665 | 552×768 四色 | **无** | 本地 NAS 传图 | `MODE_PICTURE` |
| P3 | `0x14`（**待分配**） | SSD1675A | 296×128 三色 | **无** | Worker 传图（待定） | `MODE_PICTURE` |
| P4 | `0x12`（**待分配**） | SSD1608 | 296×128 黑白 | **仅时钟** | 固件自绘 | `MODE_CLOCK` |

> ⚠️ **ID 分配冲突必须留意**：`epd_model_id_t` 目前只到 `0x11`（`UC8179_583_BW = 0x11`）。`AGENTS.md` §1 里写的 "P4 `0x12` / P2 `0x13` / P3 `0x14`" 只是**计划**，代码里 `0x12` 尚不存在。三个新 ID 必须按 `PLAN.md` 的落地顺序**依次取最小值**，不能照抄本文表格 —— 谁先实现谁取 `0x12`。已有 `0x01~0x11` 一个都不能改。

由此推出三条硬结论：

1. **`MODE_CALENDAR` 在全工程失去唯一使用者** → 日历 GUI 可整体删除（§5）。
2. **大屏 `DrawClock` 失去使用者**（P1/P2/P3 不自绘，P4 走 296×128 专用布局）→ 可删除（§5.3）。
3. **只有 P4 会调用 `DrawGUI`** → 只需 黑白单平面 + `wqy9` 一套字体（§6）。

### 1.3 P3 的说明

P3 尺寸太小，不适合日历；最终展示内容未定，先按 **Worker 传图**推进（最灵活）。因此本计划**不为 P3 保留任何本地绘制代码**；将来若 P3 要自绘，从 git 历史恢复对应函数即可，代价远低于长期背着没用上的代码。

---

## 2. 精简收益总览

| 项 | 现状 | 精简后 | 预计节省 | 依据 |
|---|---|---|---|---|
| `GUI/fonts.c` | 9,821 B（4 套） | ~3,460 B（1 套） | **≈ 6.4 KB** | 源码数组长度实测（`fonts.c` 声明处 `[4315]`/`[4830]`/`[287]`/`[389]`） |
| 日历代码 + 数据表 | — | 0 | **≈ 2~3 KB（估）** | 13 个符号约 230 行代码 + 394 B 常量表（`festivals` 180 + `festivals_lunar` 132 + `holidays` 82） |
| newlib 时间格式化 | 链接 `mktime`/`strftime`/`atoi` | 全不链接 | **2~4 KB（估）** | 仅 `GetWeekOfYear` 使用，删后链接器可丢弃 |
| 驱动分支 | 17 型号 / 7 IC | 5 型号 / 4 IC | **0.5~2 KB（估）** | 12 个 `epd_model_t` 条目（每条约 16 B）+ `UC81xx_Init` 的三段 case |
| 电量叠加 | — | +396 B RAM / +~1 KB code | **-1 KB** | §3.5 |
| **净收益** | | | **≈ 10~14 KB（估）** | 必须用 CI 的 `size` + `.map` 实测核对 |

> 估算方法：`--gc-sections` 已在链接期丢弃**未被引用**的函数，所以"删代码"的收益只来自**仍被引用**的部分（`DrawCalendar` 被 `DrawGUI` 的 switch 引用，确实在链接产物里）。Phase A 必须先量基线，否则无法证明收益。
> **确定性差异**：字体（6.4 KB）与常量表（394 B）是**确定值**，`size` 后一定对得上；代码部分（日历 2~3 KB、newlib 2~4 KB、驱动 0.5~2 KB）是**估计**，可能整体偏低 —— 所以别拿估算当验收标准，用 A1/E7/D4 的实测差值。

---

## 3. 决策一：电量选方案 1，按"流式改写"实现

### 3.1 为什么是固件本地叠加

| 对比项 | 固件本地叠加（**本计划**） | 网关叠加 |
|---|---|---|
| 跨端协议 | 无变更 | 需新增"读电压"opcode + notify 字段 |
| Web Bluetooth 直推 | 自动覆盖 | 不覆盖（无网关），右上角仍空 |
| 渲染实现份数 | 1 份 | 2 份（网关 + 浏览器） |
| 职责边界 | 符合 `esp32/AGENTS.md`（网关只搬字节） | 违反该条 |

固件目前**没有任何电压出口**（`epd_config_t` 13 字节里没有电压字段，命令表里也没有"读电压"opcode），所以两种做法都必须改固件；网关叠加的额外代价不值得。

### 3.2 为什么是流式改写，不是"刷新前补画一块"

后者需要在 `REFRESH` 前再开一个局部窗口，即再次用 `PTIN(0x91)/PTOUT(0x92)` 包裹 —— 而 `PLAN-UC8179-583-display-fix.md` §2.4 已把这对命令列为"只显示上半屏"的**首要嫌疑**。在缺陷未定位前用它做新功能，等于把已知风险扩散到图片路径。

流式改写只改变**送进 DTM 的字节值**，命令序列、窗口设置、刷新流程与现在完全一致。

### 3.3 保留区（与 Worker 模板的契约）

Worker 侧所有模板统一留白（`worker/src/render/templates/layout.ts`：`BATTERY_ZONE_X = 576`、`BATTERY_ZONE_HEIGHT = 44`）：

```
x ∈ [576, 647]   y ∈ [0, 43]
```

> `PLAN-Worker.md` §4.5 写的是 `x≈576..642`，字节对齐后实际覆盖到 647。本计划以 **576..647 / 0..43** 为准，Phase G 同步更正。

### 3.4 位平面偏移映射

648 宽：每行 `(648+7)/8 = 81` 字节，每平面 `81 × 480 = 38,880` 字节。

```
col_start = 576 / 8 = 72          // 天然字节对齐，无需跨字节位掩码
col_end   = 647 / 8 = 80          // 含 640..647，共 9 字节
row       = 0..43
zone 大小 = 9 × 44 = 396 字节 / 平面
```

对平面内第 `i` 字节：`row = i / 81`，`col = i % 81`；若 `row < 44 && col >= 72`，改写为 `overlay[row * 9 + (col - 72)]`。

> **关键前提**：`576 / 8 = 72` 整除。若留白区起点不是 8 的倍数，就必须做"半字节保留 + 半字节替换"的位运算，既慢又易错。**后续任何模板调整都必须保持 x 起点是 8 的倍数。**

### 3.5 渲染来源与预算

新增两个函数，落在 `GUI/`（禁止出现 `nrf_*`）：

```c
/* GUI/GUI.h */
void GUI_RenderBatteryOverlay(uint8_t* black, int16_t w, int16_t h, uint16_t voltage);
uint8_t GUI_BatteryLevel(uint16_t voltage);   /* 把 static 的 batt_cal 暴露出来 */
```

实现要点：

- 内部用 `GFX_begin_3c(&gfx, w, h, h * 2)` 单页渲染（黑/红各 44 行），画 `"%d.%dV"`（`wqy9`）+ 20×10 电池框 + 填充条；
- 黑面拷回调用方缓冲，红面校验全白，`GFX_end()` 释放临时堆；
- 临时堆峰值 792 B，只在 `INIT` 时刻申请 —— 此时图片模式尚未申请 GUI 分页缓冲，8 KB 堆空闲。

| 项 | 大小 | 说明 |
|---|---|---|
| 黑面叠加缓冲 | **396 B（.bss 常驻）** | 静态数组，避免 malloc 生命周期问题 |
| 红面叠加缓冲 | **396 B（.rodata，flash）** | 全 `0xFF` 常量，不占 RAM |
| 代码 | 约 700~900 B（估） | 含逐字节改写循环与渲染函数 |
| 字体 | **0 新增** | 复用 `wqy9` |
| RAM 峰值 | 396 B 常驻 + 792 B 瞬时 | 远小于 8 KB 堆 |

### 3.6 触发条件与开关

```c
#define EPD_BATTERY_OVERLAY 1        /* 编译期总开关，排查时可置 0 */
static bool battery_overlay_enabled(const epd_model_t* epd) {
    return epd && epd->id == UC8179_583_BWR && epd->width == 648 && epd->height == 480;
}
```

- 只在 `INIT (0x01)` 渲染一次：此时刚连上，电压最新；
- 偏移计数器 `s_off_black / s_off_red` 在对应平面收到 `begin` 标志（flags bit1）时清零；
- 未启用时走原路径，零额外开销。

### 3.7 协议零变更

| bit | 含义 | 现状 |
|---|---|---|
| 0 | 平面（0=黑面 DTM1，1=红面 DTM2） | 使用 |
| 1 | 首块 | 使用 |
| 2 | RLE | 使用 |
| **3** | **保留** | **空闲**（将来"按帧关叠加"可用，本期不做） |

> **行为变更须知**：P1 推任意图片（含 `html/index.html` 上传工具）时，右上角 72×44 会被电量覆盖。这是"始终显示电量"的必然结果，Phase G 写入用户提示。

### 3.8 边界与异常

| 场景 | 处理 |
|---|---|
| 电压读取返回 0（ADC 失败） | 跳过叠加，原样透传 |
| 非 648×480 / 非三色型号 | 叠加关闭 |
| 只收到部分平面 | 计数器按 `begin` 重置，不影响后续帧 |
| RLE / 非 RLE | 统一先解压到同一个 255 B 局部缓冲，**再**改写（现有 `rle_out` 已是 255 B） |
| 帧比 81×480 短 | 超出部分不写，计数器照常递增 |

---

## 4. 决策二：P1/P2/P3 不再本地绘制，只留 P4 时钟

### 4.1 模式矩阵与兼容策略

`display_mode_t` 的数值写进 FDS，属于协议：**`MODE_PICTURE=0` / `MODE_CALENDAR=1` / `MODE_CLOCK=2` 一律不改数值**。改动只在"谁还实现它"：

| 值 | 保留 | 行为 |
|---|---|---|
| `0` `MODE_PICTURE` | ✅ 全部屏 | 接收 `WRITE_IMAGE` + `REFRESH` |
| `1` `MODE_CALENDAR` | ❌ 仅留编号 | **不再实现**；收到即纠正为 `MODE_PICTURE` |
| `2` `MODE_CLOCK` | ✅ 仅 P4 | 每分钟自绘（296×128 专用布局） |

### 4.2 启动不再无条件重绘（**行为变更**）

现状（`main.c:732-737`）：每次上电都 `ble_epd_on_timer(..., force_update = true)` →

```
epd_gui_update → EPD_GPIO_Init → epd_init（reset）→ DrawGUI → refresh → sleep
```

对 `MODE_PICTURE`，`DrawGUI` 的 switch 没有分支，于是**每上电一次就把屏幕刷成白底**。P1 改成 Worker 传图后，这是纯粹的破坏（上游定时的下一次推送要等到下一个 Cron 周期）。

改为：

```c
/* main.c 启动 */
if (m_epd.config.display_mode == MODE_CLOCK) {
    ble_epd_on_timer(&m_epd, m_resetreas & NRF_POWER_RESETREAS_DOG_MASK ? 0 : m_timestamp, true);
}
/* MODE_PICTURE：什么都不做，保留屏上既有画面 */
```

同理 `ble_epd_on_timer()` 里 `force_update` 分支也要加 `MODE_CLOCK` 前置判断，否则 `SET_TIME` 等命令仍会触发一次白屏。

**再加一道防线（必须做）**：在 `DrawGUI()` 开头直接返回，而不是指望每个调用点都判断对：

```c
void DrawGUI(gui_data_t* data, buffer_callback callback, void* callback_data) {
    if (data->mode != MODE_CLOCK) return;   /* P1~P3 只传图，本地不自绘 */
    ...
}
```

理由：`epd_gui_update()` 是唯一的调用者，但它被 `ble_epd_on_timer(..., force_update=true)` 在**三处**触发（`main.c` 启动两个分支 + `SET_TIME`）。只要有一处漏判，P1 上电/对时就闪一次白屏。放在 `DrawGUI` 里，漏改调用点也不会丢画面。

> ⚠️ 这条改变用户能直接感知的启动行为（上电不再闪一次全刷），Phase C 完成后需上板确认，不是"顺手改"。
> ⚠️ 副作用：`P4` 之外的屏**永远不会**调用 `epd_gui_update` 了，`epd->drv->read_temp(epd)` 也随之只在 P4 触发。若某驱动把 `read_temp` 实现成 NULL（结构体是**指定初始化器**，没写的成员默认 0），`epd_gui_update` 里那句无条件调用会**空指针跳飞**。Phase C 顺带补一句 `if (epd->drv->read_temp) data.temperature = epd->drv->read_temp(epd); else data.temperature = 25;`。

### 4.3 `SET_TIME`（0x20）的 mode 参数

`EPD_CMD_SET_TIME` 的 `p_data[6]` 是 mode，当前代码写死 `MODE_CALENDAR`（`EPD_service.c:201`）。改为：

```c
/* EPD_service.c —— 新增一个纯判断，SET_TIME / 启动纠正 / 定时器三处共用 */
static bool epd_supports_clock(uint8_t model_id) {
    /* P4 落地上板后，这里换成实际型号常量；当前代码里还没有 SSD1608 的型号 ID */
    return model_id == EPD_MODEL_SSD1608_290; // TODO: 名字随 PLAN.md Phase 3 定
}

case EPD_CMD_SET_TIME: {
    ...
    display_mode_t mode = length > 6 ? (display_mode_t)p_data[6] : p_epd->config.display_mode;
    if (mode == MODE_CALENDAR) mode = MODE_PICTURE;                                 /* 已不实现 */
    if (mode == MODE_CLOCK && !epd_supports_clock(p_epd->config.model_id)) mode = MODE_PICTURE;
    epd_update_display_mode(p_epd, mode);
    ble_epd_on_timer(p_epd, timestamp, true);
}
```

⚠️ **不要用 `p_epd->epd->id` 判断**：`SET_TIME` 可以早于 `INIT` 到达（网页"同步时间"按钮就是先连上再点），那时 `p_epd->epd` 是 `NULL`。用 `p_epd->config.model_id`（FDS 里的持久值）才安全。

旧客户端/老网页下发 `mode=1` 时静默降级为图片模式，**不报错、不重启**。

### 4.4 旧配置兼容

已经出厂或已配置过的设备，FDS 里可能存着 `display_mode = 1` 或已删除的 `model_id`：

1. **启动纠正**：`epd_config_read()` 之后加一次纠正，位置必须在 `if (epd_config_empty(...)) { ... }` **整块之后**（不是"附近"）——因为空白配置走的是另一条分支，纠正放在 `if` 里面会漏掉已配置设备：

   ```c
   epd_config_init(&p_epd->config);
   epd_config_read(&p_epd->config);
   if (epd_config_empty(&p_epd->config)) { ...写默认值...; epd_config_write(...); }

   /* ↓ 新增：无条件纠正（只改内存，不写 flash，避免每次上电擦一页） */
   if (p_epd->config.display_mode == MODE_CALENDAR) {
       p_epd->config.display_mode = MODE_PICTURE;   /* P4 若默认时钟，这里改 MODE_CLOCK */
   }
   ```

   更准确地说：P4 的"时钟"是**显式**下发的（`SET_TIME` 带 mode=2），不应由启动纠偏"猜"出来。所以**统一纠正为 `MODE_PICTURE`**，P4 上电后由用户/Worker 再切时钟 —— 这样逻辑是单向可预测的。

2. **未知 `model_id` 不再静默回落**。现状 `epd_init()`（`EPD_driver.c:322`）找不到时 `epd = epd_models[0]`（= `UC8176_420_BW`，400×300），屏会被按错误分辨率初始化 → 花屏，日志无痕迹。改为返回 `NULL` + `NRF_LOG_ERROR("unknown model_id %d", id)`，并补齐**四处**判空：

   | 位置 | 现状 | 改法 |
   |---|---|---|
   | `EPD_CMD_INIT`（`EPD_service.c:155`） | 直接 `p_epd->epd->id` | `if (p_epd->epd == NULL) { NRF_LOG_ERROR(...); break; }` |
   | `epd_gui_update`（`EPD_service.c:63`） | 直接 `epd->color` / `epd->drv->read_temp` | 判空后直接 `return`（记得 `EPD_GPIO_Uninit()`） |
   | `EPD_CMD_WRITE_IMAGE` 等用 `p_epd->epd` 的分支 | 有的已判、有的没判 | 逐个过一遍，统一 `if (p_epd->epd)` |
   | `on_disconnect`（`EPD_service.c:104`） | 已判 | 不用改 |

   > ⚠️ `epd_init()` 里**先 `init` 再返回**；改 NULL 时不能只 `return NULL`，还要保证调用方不会继续用 `p_epd->epd`。`EPD_CMD_INIT` 返回后 `epd_send_mtu()` / `epd_send_time()` 仍可照常发 —— 它们不依赖 `epd`。

> 这条是**安全默认值**：宁可不刷，也不要按错的尺寸刷一屏乱码。
> 注意 `EPD_CMD_WRITE_IMAGE` 会写 RAM 而不检查分辨率 —— 传了一张 648×480 之后设备被判成 400×300，写进去的是错位数据但不崩，屏上只是花，不容易被发现。所以"未知型号返回 NULL"要**先于**"删型号表"落地（Phase C 在 Phase D 之前）。

### 4.5 调度器与 WDT

- `ble_epd_on_timer()` 只在 `MODE_CLOCK && timestamp % 60 == 0` 时入队，图片模式不再因为 `force_update` 产生调度事件；
- `MODE_CALENDAR` 的 `timestamp % 86400 == 0` 分支删除；
- 队列压力下降（原来每秒都可能入队），`SCHED_QUEUE_SIZE` 不需要调整。

---

## 5. 决策三：删除整套日历 GUI 与相关数据

### 5.1 `GUI/GUI.c` 删除清单

| 符号 | 行 | 唯一使用者 | 处理 |
|---|---|---|---|
| `festivals[]`（15 项 × 12 B） | 24-28 | `GetFestival` | 删 |
| `festivals_lunar[]`（11 项 × 12 B） | 30-33 | `GetFestival` | 删 |
| `holidays[]`（41 × 2 B） | 37-41 | `GetHoliday` | 删 |
| `HOLIDAY_YEAR` | 36 | 同上 | 删 |
| `GetHoliday` | 43-51 | `DrawMonthDays` | 删 |
| `GetFestival` | 53-111 | `DrawMonthDays` | 删 |
| `DrawTimeSyncTip` | 113-133 | `DrawGUI` | 删（触发条件本来就是 2025-01，早已失效） |
| `GetWeekOfYear` | 161-172 | `DrawDateHeader`/`DrawClock` | **删 → 同时摘掉 `mktime`/`strftime`/`atoi`** |
| `DrawDateHeader` | 174-203 | `DrawCalendar` | 删 |
| `DrawWeekHeader` | 205-220 | `DrawCalendar` | 删 |
| `DrawMonthDays` | 222-299 | `DrawCalendar` | 删 |
| `DrawCalendar` | 301-306 | `DrawGUI` | 删 |
| `DrawClock`（大屏版） | 349-416 | `DrawGUI` | 删（P4 由 `DrawClock290Landscape` 接替） |
| `large_layout()` | 16 | 上表 5 处（200/206/208/231/302/350） | 删（删除后**无任何使用者**） |

> `large_layout(data)` 宏在 `DrawDateHeader`(200)、`DrawWeekHeader`(206/208)、`DrawMonthDays`(231)、`DrawCalendar`(302)、`DrawClock`(350) 六处使用。这六处全部在本节删除，因此宏本身也随之变成死代码。
> ⚠️ `PLAN-SSD1608-290-clock-partial.md` §3.6 写的是"**不要动 `large_layout()`**（`height>=400` 语义稳定）" —— 那句话的约束是**不要改变它的语义**，而不是"必须保留"。只要 `DrawClock290Landscape` 不调用它（该文 §3.6 的设计确实不用），整段删除与 SSD1608 计划不冲突。Phase E 落地时在 SSD1608 计划里同步注明一句。

| 保留 | 理由 |
|---|---|
| `batt_cal` → `GUI_BatteryLevel` | 电量叠加 + P4 时钟都要用 |
| `DrawBattery` | P4 时钟 + 电量叠加 |
| `Draw7Number` / `DrawTime` | P4 时钟的 HH:MM 七段数字 |
| `DrawGUI`（收敛后） | 只剩 `MODE_CLOCK` 一个分支 |
| `Lunar.h` 的农历/节气/干支 API | P4 时钟底部一行需要 |

### 5.2 `GUI/Lunar.c` 连带删除（已逐个 grep 核实，见"依据"列）

| 符号 | 行 | 依据（引用点） | 结论 |
|---|---|---|---|
| `transformTimeStruct()` | 427 | 仅 `GUI.c:67`（`GetFestival` 的除夕判断） | 删 |
| `get_last_day()` | 414 | 仅 `transformTimeStruct`（Lunar.c:436） | 删 |
| `map[]`（12 B） | 409 | 仅 `get_last_day` | 删 |
| `get_first_day_week()` | 424 | 仅 `GUI.c:224`（`DrawMonthDays`） | 删 |
| `thisMonthMaxDays()` | 443 | 仅 `GUI.c:226`（`DrawMonthDays`） | 删 |
| `day_of_week_get()` | 361 | `transformTime`（Lunar.c:401）+ `get_first_day_week` + `get_last_day` | **保留**（`transformTime` 在用） |
| `MonthDayMax[]`（12 B） | 228 | `GetJieQiStr`（Lunar.c:316）+ `thisMonthMaxDays` | **保留**（`GetJieQiStr` 在用） |
| `lunar_month_days[]` / `solar_1_1[]` | 22 / 49 | `LUNAR_SolarToLunar` | 保留 |
| `YearMonthBit[]` / `days[]` | 158 / 215 | `GetJieQi` | 保留 |
| `SEC_PER_YR[]` | 335 | `transformTime` | 保留 |

> ⚠️ 上表里有两项**容易误删**：`day_of_week_get`（名字像日历专用，实则 `transformTime` 靠它算 `tm_wday`）和 `MonthDayMax`（名字像日历专用，实则 `GetJieQiStr` 的"翻月"分支靠它算当月天数）。删错任何一个，P4 时钟会整屏无输出或节气显示 `0xFF`。
> 同时要把 `Lunar.h:45-49` 的四处声明删掉，否则会得到"声明了但未定义"的链接错误。

> **删除顺序**：`get_first_day_week` → `thisMonthMaxDays` → `transformTimeStruct` → `get_last_day` → `map[]`。**先把 `GUI.c` 的调用点删掉**，再删 `Lunar.c`，否则中间态编不过。

### 5.3 大屏 `DrawClock` 的处理顺序（与 SSD1608 计划耦合）

`DrawClock290Landscape` 由 `PLAN-SSD1608-290-clock-partial.md` 的 Phase D6 提供。因此：

- 若 SSD1608 计划尚未完成 → 本计划只删日历，**暂留** `DrawClock`；
- 若已完成 → 同一次提交里删 `DrawClock`，避免屏上出现"两个时钟实现"。

**不要先删 `DrawClock` 再等新布局** —— 那会让 P4 在中间态无法显示时钟。

### 5.4 `GUI.h` 收敛

```c
typedef struct {
    display_mode_t mode;
    uint16_t color;        /* 仅剩 COLOR_BW 会走 GUI */
    uint16_t width;
    uint16_t height;
    uint32_t timestamp;
    uint8_t week_start;    /* 日历专用：字段保留但 GUI 不再读，见下 */
    int8_t temperature;    /* P4 顶部一行 */
    uint16_t voltage;
    char ssid[20];         /* P4 顶部一行显示 SSID 后 4 位 */
} gui_data_t;
```

- `week_start`：**保留字段但不再被读取**（`epd_config_t.week_start` 是协议字段，`SET_WEEK_START 0x21` 继续接受并持久化，只是不再影响渲染）。将来若 P4 时钟不需要星期起始日，可以整体删；本期不动协议。
- `DrawGUI` 里 `if (data->week_start > 6) ...`、`GFX_begin_4c` 分支（`color == 3`）可删 —— 只剩 P4 黑白。

### 5.5 模拟器同步

`emulator.c`（Windows only，`Makefile` 编译）有 `MODE_CALENDAR` 默认值与切换逻辑（`emulator.c:20/138/179/245-248`）。改动后必须同步：

- 默认模式改 `MODE_CLOCK`；
- 去掉"日历/时钟"切换，只保留时钟 + 图片占位；
- 该文件不在 CI 里，**Phase E 完成后需在 Windows 上 `make && ./emulator.exe` 复核**，本机无法验证。

---

## 6. 决策四：字体只留 `wqy9` 一套

### 6.1 现状与删除

| 数组 | 字节 | 使用者 | 处理 |
|---|---|---|---|
| `u8g2_font_wqy9_t_lunar` | 4,315 | 日历 + 时钟 + 电量（全部） | **保留**（白名单收缩） |
| `u8g2_font_wqy12_t_lunar` | 4,830 | 只在 `large_layout` 分支（日历）与 `DrawClock` 大屏版 | **删** |
| `u8g2_font_helvB18_tn` | 389 | 仅 `DrawDateHeader` / `DrawMonthDays` / `DrawClock` 大屏版 | **删** |
| `u8g2_font_helvB14_tn` | 287 | 仅 `DrawMonthDays` 紧凑版 | **删** |

> `Draw7Number` 是几何绘制的七段数字，**不依赖任何字体**，所以 P4 的 HH:MM 不受影响。

### 6.2 白名单收缩（`tools/font.txt`）

现状：**132 个唯一字符 = 131 汉字 + 1 非汉字**（`-`）；`fonts.c` 里 wqy9 实际是 **228 字形 = 97 ASCII（`32-128`）+ 131 汉字**。

P4 时钟按 `PLAN-SSD1608` §3.6 的底部两行需要（脚本从 `Lunar.c` 的 8 张字符串表 + `GUI.c` 字面量倒推，已执行）：

- 农历表：`Lunar_MonthString`(78) / `Lunar_MonthLeapString`(3) / `Lunar_DateString`(186) / `Lunar_DayString`(27)
- 节气表：`JieQiStr[24][7]`(120)
- 干支/生肖：`Lunar_StemStrig`(30) / `Lunar_BranchStrig`(36) / `Lunar_ZodiacString`(36)
- 字面量：`年 月 日 星期 周 离 还 有 天 ℃`
- ASCII：`32-128` 全保留（数字、`%`、`.`、`-`、`:` 都要）

计算结果：

| 项 | 值 |
|---|---|
| 需要的汉字 | **86** |
| 现有汉字 | 131 |
| 可删汉字 | **45** |
| 需要但缺失 | **0**（现有集合是超集，不会缺字） |

可删的 45 个字（`font.txt` 全部是节日名与「休/班」标记）：

```
万 中 亲 人 休 儿 元 党 军 动 劳 国 圣 夕 夜 头 女 妇 安 宵 师 平 庆 建
恩 情 愚 感 抬 教 旦 树 植 母 父 班 童 端 节 衣 诞 重 阳 除 青
```

保留的 86 个字（供 Phase F 核对）：

```
一丁七三丑丙乙九二五亥兔八六冬分初十午卯周四壬处夏大天子寅寒小己巳
年庚廿惊戊戌日明星春暑月有期未正水清满牛狗猪猴甲申癸白离秋种立羊腊至
芒虎蛇蛰谷辛辰还酉闰降雨雪霜露马鸡鼠龙
```

wqy9 预计从 **228 → 183 字形**（97 ASCII + 86 汉字），`≈ 4,315 × 183/228 ≈ 3,460 B`，**省约 850 B**。

> ⚠️ 这三组字表是我用脚本从**当前源码**倒推的，不是猜的。但 **`DrawClock290Landscape` 还没写**（SSD1608 计划 Phase D6 未开始），它的实际字面量可能与上表不同。**Phase F1 必须在 P4 布局定稿后重跑一次提取**，与上面的清单 diff 后再改 `font.txt`。少一个字，屏上就是一个方块；多留一个字，只多几十字节。
> 保守做法：如果 P4 布局还没定，**先做 F3（删三套字体，省 5,506 B），把 F4（白名单收缩）推到布局定稿之后**。F3 的收益是 F4 的 6 倍，且不依赖任何布局细节。

### 6.3 重生成流程（**只能在 build 机器 / Windows 上做**）

`tools/build_fonts.py` 调用 `tools/bin/bdfconv.exe`，本机（macOS）没有该工具，也禁止装依赖：

1. 改 `tools/build_fonts.py`：`FONTS` 只留 `wqy9` 一项；`EXTRA_FONTS` 清空（或整段删除）；
2. 改 `tools/font.txt` 白名单；
3. 在 Windows / wine 环境跑 `python build_fonts.py`，产出新的 `GUI/fonts.c` + `fonts.h`；
4. 提交**生成物**（`fonts.c` 本来就是入库的生成物，禁止手改）。

> 如果暂时无法在 build 机器上跑 bdfconv，可先只做"删 wqy12/helvB14/helvB18"（这三项只改 `build_fonts.py` 的列表并重跑，不需要动白名单），把白名单收缩拆成独立提交。**两件事不要混在一个提交里**，否则"字没了"很难定位。

---

## 7. 决策五：驱动与型号裁剪

### 7.1 保留清单

| 屏 | 型号 ID | 驱动 IC | 状态 |
|---|---|---|---|
| P1 | `0x10`（三色）、`0x11`（黑白，同面板备用） | `DRV_IC_UC8179`（`0x12`） | 已存在 |
| P2 | 待分配 | `DRV_IC_JD79665`（`0x31`） | 待加（`PLAN.md` Phase 4） |
| P3 | 待分配 | SSD16xx 默认分支 | 待加（`PLAN.md` Phase 5） |
| P4 | 待分配 | `DRV_IC_SSD1608`（`0x22`，待加） | 待加（`PLAN.md` Phase 3） |

> ⚠️ `DRV_IC_SSD1608` **当前不存在**（`EPD_driver.h` 只有 `UC8159/UC8176/UC8179/SSD1619/SSD1677/JD79668/JD79665` 七个）。按 `PLAN-SSD1608` 的定义新增为 `0x22`，且**不得复用** `DRV_IC_SSD1677 = 0x21`。

### 7.2 删除清单

型号常量与 `epd_models[]` 条目（从 **17 项删到 5 项**：`0x10`、`0x11` + 三个待加）：

- `UC8176_420_BW/BWR`（0x01/0x03）、`UC8159_750_LOW_BW/BWR`（0x08/0x09）、`UC8159_583_LOW_BW/BWR`（0x0e/0x0f）、`UC8179_750_BW/BWR`（0x06/0x07）
- `SSD1619_420_BW/BWR`（0x02/0x04）、`SSD1677_750_HD_BW/BWR`（0x0a/0x0b）
- `JD79668_420_BWRY`（0x05）、`JD79665_750_BWRY`（0x0c）、`JD79665_583_BWRY`（0x0d）

随之可删的驱动分支：

- `UC81xx_Init` 的 `case DRV_IC_UC8159:` / `case DRV_IC_UC8176:` / `case DRV_IC_JD79668:`
- `UC81xx_WriteRam` / `UC81xx_WriteImage` / `UC81xx_Clear` / `UC81xx_Refresh` 里只服务上述 IC 的 `case`
- `SSD16xx_SetWindow` 的 `case DRV_IC_SSD1677:`
- `EPD_driver.h` 的 `epd_drv_ic_t` 数值**全部保留**，只删引用（见 §16）

### 7.3 `read_temp` 的去向

`epd_driver_t.read_temp` 目前被 `epd_gui_update` 无条件调用（写进 `gui_data_t.temperature`）。P4 的 SSD1608/IL3820 **没有温感寄存器**（`PLAN-SSD1608` §3.7 已确认），P1/P2/P3 又不再自绘 → 这个函数表项在所有保留屏上都没有使用者。

两个选项（Phase D 里二选一，先做事、后清理）：

- **推荐**：保留 `read_temp` 指针，P4 的实现返回固定值或读 nRF 内部温度传感器；
- **省 flash**：从 `epd_driver_t` 删除该成员（指定初始化器不受影响），`gui_data_t.temperature` 由 nRF 内部传感器填充或不显示。

先按推荐做（不改结构体），把"删指针"留给 P4 上板后再判断。

### 7.4 风险

| 风险 | 影响 | 应对 |
|---|---|---|
| 删掉某 IC 后 P2~P4 实现发现需要复用 | 返工 | 只删**明确不需要**的；JD79665 与 SSD16xx 家族保留 |
| 未知 `model_id` 从"静默回落"变"返回 NULL" | 老设备刷不出图 | §4.4 的两处判空必须先于型号表删除落地 |
| 前端下拉框与型号表不同步 | 选不到/选错屏 | 同一 Phase 内一起改 |
| 电量叠加改变"推图即原样显示"语义 | 诊断图被部分覆盖 | 保留 `EPD_BATTERY_OVERLAY` 编译开关 + 用户提示 |

---

## 8. 决策六：蓝牙广播间隔可由 Worker 下发（省电）

### 8.1 现状与问题

广播参数目前**全部写死在编译期**（`main.c:54-56`）：

```c
#define APP_ADV_INTERVAL          1600   /* 0.625 ms 单位 → 1 s */
#define APP_ADV_TIMEOUT_IN_SECONDS 120   /* 广播 120 s 后停止 */
```

`advertising_init()`（`main.c:606`）把它写进 `ble_advertising_init_t.config`，之后没有任何运行期路径能改它。后果：

- **想连得快** → 只能改代码重烧。1 s 间隔意味着最坏情况要等 1 s 才被扫到，esp32c3 重连体验差；
- **想省电** → 同样只能改代码。而 `120 s` 超时之后（`BLE_ADV_EVT_IDLE`，`main.c:408`）设备直接 `sleep_mode_enter()` 进 System OFF，广播耗电窗口是固定的 120 s；
- 两块屏的用途天差地别（P1 每天被 Worker 推几次图，P4 一分钟自绘一次），却只能用同一套广播参数。

`display_mode` 已经证明"把这类运行策略放进 FDS、由 BLE 下发"是可行的，广播参数照同一套做法即可。

### 8.2 结论：新增 `0x22 SET_ADV`，参数存 FDS 的独立记录

**不要往 `epd_config_t` 里加字段**。原因不是省地方，而是**崩溃性兼容问题**：

- `epd_config_t` 是 13 字节，开启通知时**整段作为二进制通知推送**（`EPD_service.c:281`）；Worker 侧 `EPD_CONFIG_SIZE = 13` 是写死的常量（`worker/src/ble/commands.ts:9`），`parseEpdConfig()` 用 `bytes.length < 13` 做校验 —— 变成 15 字节后会**照样通过校验**（15 > 13），只是多出的两字节被忽略。也就是说**追加字段不会立刻报错，但没有任何一端会发现版本不一致**，这种"静默成功"比直接失败更难查；
- 更硬的理由是 FDS：`epd_config_read()` 按 `flash_record.p_header->length_words * 4` 读回来，记录长度一变，**已出厂设备的配置会读成垃圾**（`EPD_config.c:55-59`），而那台设备不在手上、也没法重刷。

所以新增**独立的 FDS 记录**（`CONFIG_FILE_ID = 0x0000` 下新 key，现用 `CONFIG_REC_KEY = 0x0001`，新记录用 `CONFIG_ADV_REC_KEY = 0x0002`），结构体：

```c
/* EPD/EPD_config.h */
typedef struct {
    uint16_t adv_interval;   /* 0.625 ms 单位；0 = 未设置，回落到编译期默认 */
    uint16_t adv_timeout;    /* 10 ms 单位；0xFFFF = 永久广播；0 = 未设置 */
} epd_adv_cfg_t;
```

两个 16 位字段刚好装进一个 32 位字，FDS 对齐不吃亏；`0` 当"未设置"，所以出厂设备不需要迁移逻辑。

### 8.3 取值范围（必须夹紧）

| 参数 | 合法范围 | 依据 |
|---|---|---|
| `adv_interval` | **0x0020 ~ 0x4000**（20 ms ~ 10.24 s） | `BLE_GAP_ADV_INTERVAL_MIN/MAX`（`ble_gap.h:300-301`） |
| `adv_timeout` | 0 ~ 0xFFFF，其中 **0xFFFF = 永久广播** | 非零时是实际时长；**0 在 SDK 里表示"永久"**（`BLE_GAP_ADV_TIMEOUT_GENERAL_UNLIMITED`），与本计划的"未设置"语义冲突 |

> ⚠️ **`0` 的二义性是这里唯一的坑**：注意 `ble_adv_modes_config_t.ble_adv_fast_timeout` 的单位是 **10 ms**（`ble_advertising.h:128`），而当前代码写的是 `APP_ADV_TIMEOUT_IN_SECONDS * 100` —— 正好是换算成 10 ms 单位，别被变量名骗了。固件收到 `adv_timeout == 0` 时必须**回落到编译期默认**（120 s），**不能**直接传给 SDK，否则广播变成永不停止、电池一夜耗光。需要"永久广播"就显式发 `0xFFFF`。

### 8.4 写入路径（`main.c` 与 `EPD_service.c` 的分工）

`m_advertising` 是 `main.c` 的静态实例（`main.c:90`），`EPD_service.c` 拿不到。用现有的回调机制解耦，**不要**把 `ble_advertising_t*` 塞进 `ble_epd_t`（会让 service 层反向依赖广播模块）：

```c
/* main.h */
typedef void (*ble_epd_adv_cfg_handler_t)(const epd_adv_cfg_t* cfg);
void ble_epd_set_adv_cfg_handler(ble_epd_adv_cfg_handler_t handler);

/* main.c —— 实现 */
static void adv_cfg_apply(const epd_adv_cfg_t* cfg) {
    ble_adv_modes_config_t conf;
    advertising_config_get(&conf);                      /* 复用已有函数，含 timeout 单位换算 */
    if (cfg->adv_interval >= BLE_GAP_ADV_INTERVAL_MIN &&
        cfg->adv_interval <= BLE_GAP_ADV_INTERVAL_MAX) {
        conf.ble_adv_fast_interval = cfg->adv_interval;
    }
    if (cfg->adv_timeout != 0) {                        /* 0 = 未设置，保留默认 120 s */
        conf.ble_adv_fast_timeout = cfg->adv_timeout;
    }
    ble_advertising_modes_config_set(&m_advertising, &conf);   /* SDK 17.1.0 有；12.3.0 没有 */
}
```

**生效时机**（这一点必须写进 UI 提示，否则用户以为没生效）：

`ble_advertising_modes_config_set()` 只改 `m_advertising.adv_modes_config` 这个结构体，**不会**重启正在进行的广播。SDK 在下一次 `set_adv_mode_fast()` 时（即下一次 `ble_advertising_start(BLE_ADV_MODE_FAST)`）才把新值写进 `adv_params.interval`。所以：

- **连接态下发** → 断开重连后才生效（SDK 的 `on_disconnected` 会自动重启广播，正好用上新值）；
- **广播态下发** → 当前这一轮仍用旧值，`BLE_ADV_EVT_IDLE` 超时后若 `advertising_start()` 被再次调用才生效；
- 想"立刻生效"就得 `sd_ble_gap_adv_stop(m_advertising.adv_handle)` + `ble_advertising_start(...)`。**本期不做**（`adv_handle` 是 SDK 内部成员，直接操作有踩空风险；且 BLE 广播重启期间会断连）。

> ⚠️ **SDK 版本门槛**：`ble_advertising_modes_config_set()` 在 **17.1.0 存在**（`ble_advertising.c:753`），**12.3.0 没有**。仓库里两个 SDK 都在（`SDK/12.3.0_d7731ad`、`SDK/17.1.0_ddde560`）。当前 `Makefile.nRF52` 指向哪个必须先确认；若是 12.3.0，这条功能要降级为"只在 `advertising_init()` 里读 FDS 一次"（改了要复位才生效），或者只对 17.1.0 编译。

### 8.5 命令格式

```c
EPD_CMD_SET_ADV = 0x22,   /* 新增，追加在 SET_WEEK_START = 0x21 之后 */
```

| 字节 | 含义 |
|---|---|
| `p_data[0]` | `0x22` |
| `p_data[1..2]` | `adv_interval`，**小端**（0.625 ms 单位） |
| `p_data[3..4]` | `adv_timeout`，**小端**（10 ms 单位，`0xFFFF` = 永久） |

- `length == 3` → 只改间隔，超时保持原值；
- `length == 5` → 两个都改；
- 缺字节按"未设置"处理，不报错（与现有命令风格一致：出错就静默 `return`）。

为什么用**小端两字节**而不是单字节：`0x4000` 装不进一字节，而 10.24 s 是常用的省电档位。

### 8.6 下发侧（Worker）

| 层 | 改动 |
|---|---|
| `worker/src/ble/commands.ts` | 加 `SET_ADV: 0x22`；新增 `encodeSetAdv(intervalMs, timeoutSec)`（把毫秒/秒换算成 0.625 ms / 10 ms 单位并夹紧） |
| `worker/src/ble/session.ts` | 加 `setAdv(intervalMs, timeoutSec)`；**顺带补 `sleep()`**（现有 `init/writeImage/pushImage/clear` 里没有，见 §11 G8） |
| WS 协议（`worker/src/ws/protocol.ts`） | `ServerMessage` 加 `{ t: 'set_adv', dev, interval, timeout }`；esp32c3 收到后转成 `0x22` 写入对应屏 |
| D1（`worker/schema.sql`） | `devices` 表加 `adv_interval INTEGER` / `adv_timeout INTEGER`（可空 = 用固件默认）；Cron 推送前若与上次下发值不同才发 `0x22`（避免每次刷图都多一条命令） |

> ⚠️ **上行/下行都要加，且必须两端同步**：WS 协议是 Worker ⇄ esp32c3 的公共契约（`worker/src/ws/protocol.ts` 顶部的注释写明"双端共享契约"）。只改 Worker 不改 esp32c3，`set_adv` 会被当成未知类型丢弃；只改 esp32c3 不改 Worker，消息根本不会发出来。**esp32c3 目前是空目录**，所以这条要么等网关立项一起做，要么先只做"Web Bluetooth 直推"路径（`worker/src/ble/session.ts` + `html/`）。

### 8.7 与"省电"的真实关系（别高估）

| 阶段 | 是否受本功能影响 |
|---|---|
| 广播中（**120 s 窗口**） | ✅ 间隔从 1 s 提到 2 s / 5 s，窗口内平均电流大约减半/降到 1/5 |
| 广播超时后（System OFF） | ❌ 不受影响，此时电流本就是 µA 级 |
| 连接态 | ❌ 由连接参数（7.5~10 ms）决定，与广播间隔无关 |
| 刷屏 | ❌ 墨水屏刷新是绝对大头 |

所以**真正的省电杠杆是 `adv_timeout`**（120 s → 30 s 直接砍掉 3/4 的广播窗口），`adv_interval` 是次要的。反过来说：如果 esp32c3 要靠扫描发现设备，`adv_timeout` 调太短会导致网关扫不到 —— **两个参数是"省电 vs 可发现性"的对偶，不该单独调**。建议的档位：

| 场景 | `adv_interval` | `adv_timeout` |
|---|---|---|
| 调试 / 首次配对 | 160（100 ms） | 0xFFFF（永久） |
| 日常（P1，日更） | 1600（1 s） | 120 s（当前默认，不变） |
| 省电（P4，分钟自绘） | 3200（2 s） | 300（30 s） |

> ⚠️ 这张表是**建议**，不是结论 —— 实际省多少要用电流表在广播态测，Phase J 里明确要求上板实测而不是推算。

### 8.8 兼容与降级

| 情况 | 行为 |
|---|---|
| 旧固件收到 `0x22` | `default: break;` 静默忽略，**不崩溃**（现有 `epd_service_on_write` 的 default 分支） |
| 新固件收到从未设置过的 FDS | `adv_interval = 0` → 用编译期 `APP_ADV_INTERVAL`；`adv_timeout = 0` → 用 `APP_ADV_TIMEOUT_IN_SECONDS` |
| `CFG_ERASE (0x99)` | 必须**同时删掉新 FDS 记录**，否则"恢复出厂"后广播参数还留着，与用户预期不符 |
| 值越界（如 `adv_interval = 0xFFFF`） | 夹紧到 `BLE_GAP_ADV_INTERVAL_MAX`，并 `NRF_LOG_WARNING` |

---

## 9. 决策七：夜间静默窗口（可配置休眠时段）

### 9.1 需求

Worker 端可配置一个时段（如 `23:00 ~ 06:00`），此时段内：**不广播、不刷新屏幕**。时段结束后自动恢复。

### 9.2 先分清三块屏在夜里的真实状态（否则会做无用功）

这一点必须先摆出来，因为三者现状**完全不同**：

| 设备状态 | 走的分支 | 夜里的实际行为 | 加静默窗口的收益 |
|---|---|---|---|
| **P1**（`MODE_PICTURE` 且 `wakeup_pin != 0xFF`） | `main.c:412` → `sleep_mode_enter()` | 广播 120 s 后进 **System OFF**，**本来就不广播、不刷新** | **≈ 0** |
| **P4**（`MODE_CLOCK` 且 `wakeup_pin != 0xFF`） | `main.c:414` → `setup_wakeup_pin()` | 广播已停，但**主循环醒着**，RTC 每秒走，**每分钟全刷一次** | **大**：一夜省掉 420 次刷新 |
| **未配置**（`wakeup_pin == 0xFF`，即出厂默认 `EPD_CFG_52811` 的第 9 字节） | `main.c:416` → `advertising_start()` | **无限重启广播**，永不睡觉 | **大**：广播是持续耗电 |

> ⚠️ **结论先说**：这个功能对 **P1 没有意义**（它已经睡了）；真正的收益在 **P4 的每分钟刷屏** 和 **未配置设备的无限广播**。如果按"P1 夜里也要静默"去设计，会发现唯一能做的动作是"别进 System OFF"，那是**反向耗电**。

### 9.3 硬约束：System OFF 之后无法定时自醒

`sleep_mode_enter()`（`main.c:260-267`）调 `nrf_pwr_mgmt_shutdown(NRF_PWR_MGMT_SHUTDOWN_GOTO_SYSOFF)`，注释写明 *"This function will not return"*。System OFF 状态下：

- RTC 停、`m_timestamp` 冻结、定时器全部失效；
- 只能被 **GPIO `wakeup_pin`** 或复位唤醒（`setup_wakeup_pin` 用的是 `GPIOTE_CONFIG_IN_SENSE_LOTOHI`，**仅上升沿**）。

所以「23:00 进休眠 → 06:00 自己醒来」这种实现**在当前硬件上不存在**，除非外部加 RTC 或定时中断源。

**因此本决策的实现方式是：窗口内保持 System ON，只关掉"刷新"与"广播"两个动作。** 不要试图用 `sleep_mode_enter()` 实现静默窗口。

### 9.4 数据结构与命令

沿用 §8.2 的结论：**不动 `epd_config_t`**，新增独立 FDS 记录 `CONFIG_QUIET_REC_KEY = 0x0003`：

```c
/* EPD/EPD_config.h */
typedef struct {
    uint16_t start_min;   /* 本地时间 0..1439（00:00 起的分钟数）；0xFFFF = 未设置 */
    uint16_t end_min;     /* 同上；start_min == end_min 也表示关闭 */
    uint8_t  flags;       /* bit0: 1 = 窗口内连 force_update 也拦（默认 0 = 只拦周期刷新） */
    uint8_t  reserved;
} epd_quiet_cfg_t;
```

新命令 `EPD_CMD_SET_QUIET = 0x23`（追加在 `0x22` 之后）：

| 字节 | 含义 |
|---|---|
| `p_data[0]` | `0x23` |
| `p_data[1..2]` | `start_min`，**小端**（0..1439） |
| `p_data[3..4]` | `end_min`，**小端** |
| `p_data[5]` | `flags`（可选，缺省 `0`） |

- `start_min == end_min` 或 `start_min == 0xFFFF` → **关闭窗口**；
- 超出 `0..1439` → 夹紧并 `NRF_LOG_WARNING`；
- 支持跨零点（`23:00 → 06:00` 即 `start_min > end_min`）。

判定函数必须是**纯逻辑、可单测**的（放 `EPD_config.c`，不放 `main.c`）：

```c
bool epd_in_quiet_window(uint32_t ts, const epd_quiet_cfg_t* q) {
    if (q->start_min == 0xFFFF || q->start_min == q->end_min) return false;
    uint32_t min_of_day = (ts % 86400) / 60;
    if (q->start_min < q->end_min)
        return min_of_day >= q->start_min && min_of_day < q->end_min;
    return min_of_day >= q->start_min || min_of_day < q->end_min;  /* 跨零点 */
}
```

### 9.5 生效点（只有三处，不要扩散）

| 位置 | 改法 |
|---|---|
| `ble_epd_on_timer()`（`EPD_service.c:431`） | 窗口内**跳过周期性刷新**（`MODE_CLOCK` 的 `% 60` 分支）。`force_update` 按 `flags bit0` 决定是否也拦 |
| `clock_timer_timeout_handler()`（`main.c:222`） | 每秒判定一次窗口状态；检测到**窗口结束的下降沿**时补发一次 `force_update`，让 P4 立刻回到正常画面 |
| `on_adv_evt()` 的 `BLE_ADV_EVT_IDLE` → `wakeup_pin == 0xFF` 分支（`main.c:416`） | 窗口内**不调用 `advertising_start()`**，改为把状态记进 `m_adv_deferred = true`；窗口结束时补一次 `advertising_start()` |

**`MODE_PICTURE` 分支（`main.c:412`）保持原样** —— 它进 System OFF 本来就是静默，不需要也不能改。

### 9.6 时间基准与两个必须知道的坑

`m_timestamp` 存的是**本地时间**：`SET_TIME` 把 UTC 时间戳加上 `timezone`（默认 +8 h，`EPD_service.c:199`）后写入。所以 `timestamp % 86400` 直接就是"本地零点起的秒数"，窗口无需再做时区换算。已核对初值 `1735689600 % 86400 == 0`（恰为 2025-01-01 本地零点）。

> ⚠️ **坑一：复位后时间丢失。** `m_timestamp` 初值是硬编码的 `1735689600`（`main.c:99`），每次从 System OFF 唤醒 / 复位都会回到这个值。也就是说 **P4 每次被 `wakeup_pin` 唤醒后，时间是错的**，必须重新 `SET_TIME` 才准。窗口功能依赖正确时间，所以"连上就校时"是**前置条件**，不是可选项。

> ⚠️ **坑二：`Worker` 目前从不发 `SET_TIME`。** `worker/src/ble/commands.ts:26` 只定义了 `SET_TIME: 0x20` 常量，`worker/src/ble/session.ts` 里**没有任何调用点**（只有 `init/writeImage/pushImage/clear`）。网页端 `html/js/main.js:163 syncTime()` 是手动按钮。**不补这条链路，静默窗口的边界会随复位漂移。**

> ⚠️ **坑三：LFCLK 用的是 RC 振荡器**（`sdk_config.h`：`NRF_SDH_CLOCK_LF_SRC 0`，`RC_CTIV 16`，`RC_TEMP_CTIV 2`），不是晶振。校准间隔内漂移可达数十 ppm，长期不校时后窗口边界会偏移到分钟级。建议 Worker 每次连上都发一次 `SET_TIME`（成本 6 字节），而不是只在窗口前发。

### 9.7 Worker 侧

| 层 | 改动 |
|---|---|
| D1 `worker/schema.sql` | `devices` 加 `quiet_start INTEGER` / `quiet_end INTEGER`（分钟数，可空 = 不启用） |
| `worker/src/ble/commands.ts` | 加 `SET_QUIET: 0x23` + `encodeSetQuiet(startMin, endMin)`；**补 `encodeSetTime()`**（当前缺失） |
| `worker/src/ble/session.ts` | 加 `setQuiet()` 与 `syncTime()` |
| WS 协议 `worker/src/ws/protocol.ts` | `ServerMessage` 加 `{ t: 'set_quiet', dev, start, end }`（需与 esp32c3 同步，`esp32/` 仍为空） |
| `scheduled`（Cron） | 窗口内**直接跳过推送**，不渲染、不入队。这是纯 Worker 侧改动，**零固件风险**，可先于固件落地 |

> 两层做的是不同的事：Worker 侧省的是"渲染 + WS + BLE 一整条链路"；固件侧省的是"P4 自己每分钟的刷新"。**只做 Worker 侧挡不住 P4 的自刷**。

### 9.8 与省电的真实关系

| 场景 | 静默窗口的收益 |
|---|---|
| P1（图片模式，System OFF） | ≈ 0，本来就不耗 |
| P4（时钟模式，每分钟全刷） | **省 420 次/夜**，是最大头。若 `PLAN-SSD1608` 的局刷落地，单次耗电下降但次数不变，收益仍成立 |
| 未配置（`wakeup_pin == 0xFF`） | 停止无限广播，收益显著 |
| 窗口本身的开销 | 保持 System ON 的 idle 电流（µA 级，RTC + RC），**远小于**每分钟刷屏或持续广播 |

> 与 §8 的关系：`adv_timeout` 决定"一轮广播多久"，静默窗口决定"哪些时段根本不广播"。两者叠加，不要指望任一单独达到目标。

### 9.9 兼容与降级

| 情况 | 行为 |
|---|---|
| 旧固件收到 `0x23` | `default: break;` 静默忽略，不崩溃 |
| 从未设置过 | `start_min == 0xFFFF` → 窗口永远关闭，行为与现在**完全一致** |
| `CFG_ERASE (0x99)` | 必须**同时删掉 `CONFIG_QUIET_REC_KEY`**（与 §8.8 同一条要求） |
| 窗口内收到 `WRITE_IMAGE` / `REFRESH` | **照常执行**（用户显式操作优先），除非 `flags bit0 = 1` |
| 时间未同步（复位后） | 窗口按错误时间判定。降级策略：`m_timestamp == 1735689600` 时视为"时间未同步"，窗口不生效 |

---

## 10. 可选：GFX 彩色 GUI 通路（低优先级）

只剩 P4（黑白）会调用 `DrawGUI`，于是 `GUI/Adafruit_GFX.c` 里这些路径全部失去使用者：

| 符号 | 用途 | 预估收益 |
|---|---|---|
| `GFX_begin_3c` | 三色分页 | ~100 B |
| `GFX_begin_4c` | 四色分页 | ~100 B |
| `color4()` + `drawPixel`/`fillScreen` 的 2bpp 分支 | 4 色像素打包 | ~300-500 B |

**本期不做**：收益小，而 `GFX_begin_4c` 的哨兵判断（`gfx->color == gfx->buffer`）是文档里明确警告过"改这个判断会静默画错"的地方，风险/收益不划算。列在 Phase H，等 P4 稳定后再评估。

---

## 11. 任务清单

> 状态图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞
> 所有编译/烧录在 **CI 或另一台 build 机器**执行；本机只改代码、不 build。

### Phase A — 基线取证（不做这一步，后面的"省了多少"全是猜）

- [ ] **A1** ⬜ CI 构建当前固件，记录 `arm-none-eabi-size` 的 `text / data / bss`，以及 `text+data` 结束地址。
- [ ] **A2** ⬜ 从 `_build/*.map` 提取 `mktime` / `strftime` / `atoi` / `DrawCalendar` / `DrawClock` / `epd_models` / 四个字体数组的实际占用字节。
- [ ] **A3** ⬜ 上板确认 P1 当前图片模式刷图正常（作为叠加功能的回归基线）。
- [ ] **A4** ⬜ 记录当前 `epd_init()` 对未知 ID 的实际表现（用已删除的 ID 试一次），确认"静默回落"的现象，作为 §4.4 的对照。

### Phase B — 电量叠加（P1 核心）

- [ ] **B1** ⬜ `GUI/GUI.c`：`static batt_cal()` → `GUI_BatteryLevel()` 并在 `GUI.h` 声明；原调用点改名，行为不变。
- [ ] **B2** ⬜ `GUI/GUI.c`：新增 `GUI_RenderBatteryOverlay(black, w, h, voltage)`，`GFX_begin_3c(w, h, h*2)` 单页渲染 → 拷黑面 → `GFX_end()`。
- [ ] **B3** ⬜ `EPD/EPD_service.c`：`s_batt_black[396]`（.bss）、`s_batt_red[396]`（const 全 `0xFF`）、`s_off_black/s_off_red`、`battery_overlay_enabled()`。
- [ ] **B4** ⬜ `EPD_CMD_INIT`：满足条件时调用 `GUI_RenderBatteryOverlay()` 并置位 "overlay ready"；电压为 0 时不置位。
- [ ] **B5** ⬜ `EPD_CMD_WRITE_IMAGE`：统一"解压/拷贝到单一 255 B 缓冲 → 逐字节改写 → `write_ram`"；`begin` 时重置对应平面计数器；未启用走原路径。
- [ ] **B6** ⬜ CI 编译，确认无 warning、RAM +396 B、flash 增量与 §3.5 估算相符。
- [ ] **B7** ⬜ 上板：P1 刷 `weather` / `calendar` / `todo` 三个模板，右上角出现 `3.xV` + 电量条；其余区域逐像素一致。
- [ ] **B8** ⬜ 上板：Web Bluetooth 直推一张图（`html/index.html`），叠加同样生效、无错位。
- [ ] **B9** ⬜ 上板：人为改 ADC 返回值，确认电量条比例随 `GUI_BatteryLevel()` 变化。

### Phase C — 模式与启动行为

- [ ] **C1** ⬜ `EPD_service.c:399`：`if (display_mode == 0xFF) display_mode = MODE_CALENDAR;` → `= MODE_PICTURE`。

  > ⚠️ **不要动 `EPD_CFG_52811` 数组**。它只有 11 个值（`mosi/sclk/cs/dc/rst/busy/bs/model_id/wakeup/led/en`），`display_mode` 与 `week_start` **不在数组里** —— `memcpy(sizeof(cfg))` 之后这两字节仍是 `memset` 的 `0xFF`，然后靠下面两行 `if (== 0xFF)` 补默认值。亚洲常见的误读是"数组里的 `0x02` 是 display_mode"，实际那是 `en_pin`。

- [ ] **C2** ⬜ `EPD_service.c`：新增 `epd_supports_clock(model_id)`，`SET_TIME` 的 mode 按 §4.3 校验/纠正（用 `p_epd->config.model_id`，**不是** `p_epd->epd->id`）。
- [ ] **C3** ⬜ `EPD_service.c`：`epd_config_empty` 分支**之后**无条件把 `MODE_CALENDAR` 纠正为 `MODE_PICTURE`，不落盘（§4.4）。
- [ ] **C4** ⬜ `main.c:731-737`：启动只在 `MODE_CLOCK` 时排重绘；DOG 复位分支不再 `= MODE_CALENDAR`。
- [ ] **C5** ⬜ `ble_epd_on_timer()`：删 `% 86400` 分支；`force_update` 也要求 `MODE_CLOCK`。
- [ ] **C6** ⬜ `DrawGUI()` 开头加 `if (data->mode != MODE_CLOCK) return;` 兜底（§4.2）。
- [ ] **C7** ⬜ `epd_gui_update()`：`epd->drv->read_temp` 判空后调用（指定初始化器可能为 NULL）。
- [ ] **C8** ⬜ `epd_init()`：未知 ID 返回 `NULL` + `NRF_LOG_ERROR`；补齐 `EPD_CMD_INIT` / `epd_gui_update` / `WRITE_IMAGE` 等判空（§4.4 表格四处）。
- [ ] **C9** ⬜ `main.c:411`（`BLE_ADV_EVT_IDLE`）：确认 P4 走 `setup_wakeup_pin`、P1~P3 走 `sleep_mode_enter` 的现有分支在 `display_mode` 纠正后仍然成立（P4 若尚未切到时钟，会误入 `sleep_mode_enter`）。
- [ ] **C10** ⬜ CI 构建 + 上板：P1 连续上电 3 次，屏上画面**不再被刷白**；P4 上电仍正常出时钟。

### Phase D — 型号表与驱动分支裁剪

- [ ] **D1** ⬜ 删除 §7.2 的 12 个型号常量与 `epd_models[]` 对应条目（保留 `0x10/0x11`）。
- [ ] **D2** ⬜ 删除仅服务上述型号的驱动 `case`（`UC81xx` / `SSD16xx`）。
- [ ] **D3** ⬜ `epd_drv_ic_t` 全部枚举定义保留，只删引用。
- [ ] **D4** ⬜ CI 构建 + `size` 对比 A1。
- [ ] **D5** ⬜ 上板回归：P1 图片 / 清屏 / 刷新 / 休眠 / 唤醒全部正常。
- [ ] **D6** ⬜ 用已删除的型号 ID 发 `INIT`，确认日志报 `unknown model_id` 且不刷乱屏。

### Phase E — 日历 GUI 与 Lunar 裁剪

- [ ] **E1** ⬜ 删 §5.1 表格里的 13 个符号 + `large_layout` 宏（**先删 `GUI.c` 的调用点）**。
- [ ] **E2** ⬜ 删 `GetWeekOfYear` 后确认 `mktime` / `strftime` / `atoi` 从 map 里消失（A2 的对照）。
- [ ] **E3** ⬜ 删 §5.2 的 Lunar 辅助（按"删除顺序"：`get_first_day_week` → `thisMonthMaxDays` → `transformTimeStruct` → `get_last_day` → `map[]`），同步删 `Lunar.h:45-49` 的四处声明。**`day_of_week_get` 与 `MonthDayMax` 必须保留**。
- [ ] **E4** ⬜ `DrawGUI` 收敛：只留 `MODE_CLOCK`，删 `week_start` 校验与 `GFX_begin_4c` 分支。
- [ ] **E5** ⬜ `DrawClock`（大屏版）：**仅当** `PLAN-SSD1608` 的 `DrawClock290Landscape` 已落地时才删（§5.3）。
- [ ] **E6** ⬜ `emulator.c` 同步（去日历分支），在 Windows 上 `make && ./emulator.exe` 复核。
- [ ] **E7** ⬜ CI 构建 + `size` 对比 A1，把实际节省写入 §12。

### Phase F — 字体裁剪（分两次提交）

- [ ] **F1** ⬜ 写一次性脚本（`python3 -I`，只读不执行源码），从 `GUI/GUI.c` 的 `GFX_printf` 字面量 + `GUI/Lunar.c` 的 8 张字符串表提取实际用字，输出候选清单。**必须在 `DrawClock290Landscape` 定稿后跑**。
- [ ] **F2** ⬜ 与 §6.2 的 45 字删除清单 diff，人工确认（**只删不加**）。若出现"需要但缺失"的字，说明 P4 布局引了新字 → 回到 F1。
- [ ] **F3** ⬜ **提交 1（不依赖布局，可先做）**：`tools/build_fonts.py` 删 `wqy12` 与两套 `helv` → build 机器重跑 → 提交 `fonts.c/h`。省 5,506 B。
- [ ] **F4** ⬜ **提交 2（依赖布局，后做）**：`tools/font.txt` 收缩到 86 汉字 → 重跑 → 提交 `fonts.c/h`。省约 850 B。
- [ ] **F5** ⬜ 上板：P4 时钟的农历、节气、干支、生肖、星期、`℃` 全部正常显示，无 `□`。

> ⚠️ F3 之前先确认 `GUI.c` 里已没有 `u8g2_font_wqy12_t_lunar` / `u8g2_font_helvB14_tn` / `u8g2_font_helvB18_tn` 的引用 —— 这些引用点在 §5.1 的删除范围内（`DrawDateHeader`/`DrawWeekHeader`/`DrawMonthDays`/`DrawClock`）。**顺序是 E → F3**，反过来会编译报"未定义引用"。
> 现状引用点（`GUI.c` 行号）：helvB18 = 177/179/265/352/354/356，wqy12 = 178/180/206/269/353/355/357/389，helvB14 = 265。E 完成后应全部为 0。

### Phase G — 上位机与文档同步

- [ ] **G1** ⬜ `html/index.html`：删除"日历模式"按钮（`syncTime(1)`）；"时钟模式"提示改写为"仅 2.9\" SSD1608 支持"。
- [ ] **G2** ⬜ `html/index.html` / `README` 提示：P1 推图时右上角会被电量覆盖。
- [ ] **G3** ⬜ `worker/src/render/templates/layout.ts`：注释明确 `x ∈ [576,647]`、`y ∈ [0,43]`，并写明"起点必须是 8 的倍数"。
- [ ] **G4** ⬜ `Doc/PLAN-Worker.md` §4.5 更正（576..647），注明由固件叠加。
- [ ] **G5** ⬜ `EPD-nRF5-selfuse/AGENTS.md`：补"使用矩阵"与"P1/P2/P3 无本地 GUI、P4 仅时钟"两条；补"未知 model_id 返回 NULL"。
- [ ] **G6** ⬜ `README.md`：屏幕支持状态表 + 状态说明同步。
- [ ] **G7** ⬜ `worker/AGENTS.md`：电量区由固件流式改写、P1 推图必带留白。
- [ ] **G8** ⬜ **（发现的问题，需用户决定）** `worker/src/ble/session.ts` 只实现了 `init()` / `writeImage()` / `pushImage()` / `clear()`，**没有 `sleep()` 包装**。用户明确要求"保留休眠，方便 worker 端操作"，固件侧 `EPD_CMD_SLEEP = 0x06` 一直是通的（`html/index.html` 可用），但 Worker 的 Web Bluetooth 会话用不上。若要在 Worker 侧也支持休眠，需加一个 `sleep()` 方法（`this.write(EpdCmd.SLEEP)`）。**这是 Worker 侧改动，不属于固件计划范围**，此处仅登记。

### Phase J — 广播间隔可配（§8）

- [ ] **J1** ⬜ **确认 SDK 版本**：`Makefile.nRF52` / Keil 工程实际指向 `SDK/17.1.0_ddde560` 还是 `12.3.0_d7731ad`。17.1.0 才有 `ble_advertising_modes_config_set()`；若是 12.3.0，本 Phase 降级为"只在 `advertising_init()` 读一次 FDS"（**改完要复位才生效**），或明确只支持 17.1.0。
- [ ] **J2** ⬜ `EPD/EPD_config.h`：新增 `epd_adv_cfg_t { uint16_t adv_interval; uint16_t adv_timeout; }` + `CONFIG_ADV_REC_KEY = 0x0002` 的读写接口（`epd_adv_config_read/write/clear`）。**不动 `epd_config_t`**（§8.2）。
- [ ] **J3** ⬜ `EPD/EPD_config.c`：实现新的 FDS 记录读写；`epd_config_clear()` 里**同时**删掉 `CONFIG_ADV_REC_KEY`（`CFG_ERASE 0x99` 要连广播参数一起恢复出厂）。
- [ ] **J4** ⬜ `EPD/EPD_service.h`：新增 `EPD_CMD_SET_ADV = 0x22`（追加在 `0x21` 之后，不改任何已有值）。
- [ ] **J5** ⬜ `EPD/EPD_service.c`：实现 `0x22` 的解析（小端两字节 × 2）、越界夹紧到 `BLE_GAP_ADV_INTERVAL_MIN/MAX`、`adv_timeout == 0` **回落到编译期默认而不传给 SDK**（§8.3 的 `0` 二义性坑）。
- [ ] **J6** ⬜ `main.h` / `main.c`：加 `ble_epd_set_adv_cfg_handler()` 回调 + `adv_cfg_apply()`；`advertising_init()` 之后读 FDS 并应用一次。
- [ ] **J7** ⬜ `html/`（Web Bluetooth 直推）：管理页加两个输入框（间隔 ms / 超时 s）+ 一个按钮，写明"断开重连后生效"。
- [ ] **J8** ⬜ CI 构建 + 上板：发 `0x22` 改间隔为 2000 ms，用手机 nRF Connect 观察广播间隔确实变化；拔电重启后**仍保持**（证明 FDS 落地）。
- [ ] **J9** ⬜ 上板：发 `adv_timeout = 0`，确认**广播仍在 120 s 后停止**（即固件回落默认值，没有变成永久广播）。
- [ ] **J10** ⬜ 上板：`CFG_ERASE 0x99` 之后确认广播参数回到编译期默认。
- [ ] **J11** ⬜ （依赖网关）Worker ⇄ esp32c3：`worker/src/ws/protocol.ts` 加 `{ t: 'set_adv' }`，`worker/src/ble/commands.ts` 加 `SET_ADV: 0x22` + `encodeSetAdv()`，`worker/src/ble/session.ts` 加 `setAdv()`；D1 `devices` 加 `adv_interval`/`adv_timeout` 列。**esp32c3 空目录，需与网关计划一起落地**。
- [ ] **J12** ⬜ 上板实测：用电流表测广播态平均电流（间隔 1 s vs 2 s vs 5 s，超时 120 s vs 30 s），把实测值写入 §8.7 替换"建议"。

### Phase K — 夜间静默窗口（§9）

> ⚠️ **K0 之前不要动固件**：本 Phase 的收益分布与直觉相反（P1 无收益，见 §9.2），先确认目标设备再动手。

- [ ] **K1** ⬜ **先做（零固件风险）**：`worker/schema.sql` 加 `quiet_start`/`quiet_end` 列；`scheduled` 在窗口内跳过渲染与入队。这一步不依赖固件，可独立上线。
- [ ] **K2** ⬜ `worker/src/ble/commands.ts`：补 `encodeSetTime(ts, tzOffset, mode)`（**当前完全缺失**，而它是窗口正确性的前置条件，见 §9.6 坑二）。
- [ ] **K3** ⬜ `worker/src/ble/session.ts`：加 `syncTime()`，并在 `init()` 成功后**自动发一次** `SET_TIME`（每次连上都校时，抵消复位丢时间与 RC 漂移）。
- [ ] **K4** ⬜ `EPD/EPD_config.h`：新增 `epd_quiet_cfg_t { start_min, end_min, flags, reserved }` + `CONFIG_QUIET_REC_KEY = 0x0003`；新增 `epd_in_quiet_window()` 声明。**不动 `epd_config_t`**。
- [ ] **K5** ⬜ `EPD/EPD_config.c`：实现 `epd_in_quiet_window()`（纯逻辑，覆盖跨零点、关闭态、未同步态）；读写接口照 §8 的 FDS 模式；`epd_config_clear()` 里**同时**删掉 `CONFIG_QUIET_REC_KEY`。
- [ ] **K6** ⬜ `EPD/EPD_service.h`：新增 `EPD_CMD_SET_QUIET = 0x23`（追加在 `0x22` 之后，不改任何已有值）。
- [ ] **K7** ⬜ `EPD/EPD_service.c`：实现 `0x23` 解析（小端 × 2 + flags）、越界夹紧、`start_min == end_min` 视为关闭。
- [ ] **K8** ⬜ `EPD/EPD_service.c` `ble_epd_on_timer()`：窗口内跳过 `MODE_CLOCK` 的 `% 60` 周期刷新；`force_update` 按 `flags bit0` 决定是否也拦。**`MODE_PICTURE` 分支不动**（§9.5）。
- [ ] **K9** ⬜ `main.c` `clock_timer_timeout_handler()`：每秒判定窗口，检测到**窗口结束的下降沿**时补一次 `force_update`，并补一次 `advertising_start()`（若曾经推迟）。
- [ ] **K10** ⬜ `main.c:416`（`wakeup_pin == 0xFF` 的 `BLE_ADV_EVT_IDLE` 分支）：窗口内不 `advertising_start()`，置 `m_adv_deferred`，窗口结束再补。**这是本 Phase 唯一真正省广播电的改动**（§9.2 第三行）。
- [ ] **K11** ⬜ `main.h` / `main.c`：启动时读 FDS 应用窗口；`SET_QUIET` 下发后经回调刷新运行期状态（沿用 §8.4 的回调模式，不把广播模块塞进 service 层）。
- [ ] **K12** ⬜ `html/`（Web Bluetooth 直推）：两个时间输入框（开始/结束）+ 一个开关，提示"需要先校时"。
- [ ] **K13** ⬜ 上板：P4 设 `23:00~06:00`，确认窗口内**不再每分钟刷新**、窗口结束立刻补一帧；`size` / 电量实测记入 §12。
- [ ] **K14** ⬜ 上板：未配置设备（`wakeup_pin == 0xFF`）设窗口后确认窗口内**不再无限重启广播**。
- [ ] **K15** ⬜ 上板：发 `SET_QUIET` 后 `CFG_ERASE 0x99`，确认窗口配置被清除、行为回到默认。
- [ ] **K16** ⬜ （依赖网关）`worker/src/ws/protocol.ts` 加 `{ t: 'set_quiet' }`；与 esp32c3 同步落地。

### 保留命令验收（不新增任务，并入 Phase D5 / I5 执行）

改完之后，以下命令必须**在 P1 上仍然可用**，且都能从 Worker / 网页触发：

| 命令 | opcode | 现状 | 改动后要求 |
|---|---|---|---|
| `INIT` | `0x01` | 可用（`session.init()`） | 可用；**新增**未知型号返回 `NULL` 时不崩溃、只回日志 |
| `CLEAR` | `0x02` | 可用（`session.clear()`，顺带置 `MODE_PICTURE`） | 可用；仍置 `MODE_PICTURE` |
| `REFRESH` | `0x05` | 可用（`pushImage` 末尾发） | 可用 |
| `SLEEP` | `0x06` | 固件可用，**Worker 无包装** | 固件侧不变；Worker 侧见 G8 |
| `WRITE_IMAGE` | `0x30` | 可用 | 可用 + 电量叠加 |
| `SET_TIME` | `0x20` | 固件可用，**Worker 未调用** | 仍可用；mode 校验见 §4.3 |
| `SET_ADV` | `0x22` | **不存在**（新增） | 旧固件静默忽略，不崩溃（§8.8） |
| `SET_QUIET` | `0x23` | **不存在**（新增） | 旧固件静默忽略，不崩溃（§9.9） |

> ⚠️ 这张表是"精简不能误伤"的底线。任何 Phase 完成后跑一遍上表命令，任一项失效就是回归。

### Phase H — 可选（本期不做）

- [ ] **H1** ⬜ 评估删除 `GFX_begin_3c` / `GFX_begin_4c` / `color4()` 及 2bpp 分支（§10）。
- [ ] **H2** ⬜ `flags bit3` 作为"按帧关叠加"的开关。
- [ ] **H3** ⬜ 从 `epd_driver_t` 删除 `read_temp`（§7.3）。

### Phase I — 回归（DoD）

- [ ] **I1** ⬜ P1 三色刷图：颜色、文字、折线、图标全部正确。
- [ ] **I2** ⬜ P1 电量叠加：位置正确、不越界、不与其它元素重叠。
- [ ] **I3** ⬜ P1 上电不刷白；断电保持画面。
- [ ] **I4** ⬜ P4 时钟：年月日 / 星期 / 农历 / 干支 / 节气齐全，每分钟刷新，无缺字。
- [ ] **I5** ⬜ 清屏 / 刷新 / 休眠 / 唤醒 / 断连重连 / OTA 全部正常。
- [ ] **I6** ⬜ `size` 复核：`text+data` < `0x29000` 且余量 ≥ 8 KB，余量记入 §12。

---

## 12. 进度跟踪

| ID | 任务 | 状态 | 备注 |
|---|---|---|---|
| A1 | size 基线 | ⬜ | |
| A2 | map 占用盘点 | ⬜ | 含 newlib 三项 |
| A3 | P1 图片基线 | ⬜ | |
| A4 | 未知 ID 现状取证 | ⬜ | |
| B1 | `GUI_BatteryLevel` | ⬜ | |
| B2 | `GUI_RenderBatteryOverlay` | ⬜ | |
| B3 | 静态缓冲与计数器 | ⬜ | |
| B4 | INIT 时渲染 | ⬜ | |
| B5 | WRITE_IMAGE 流式改写 | ⬜ | **核心** |
| B6 | 编译 + size 核对 | ⬜ | |
| B7 | 多模板上板 | ⬜ | |
| B8 | 直推上板 | ⬜ | |
| B9 | 低电压比例 | ⬜ | |
| C1 | 默认模式改 PICTURE | ⬜ | 只改 399 行，不动 `EPD_CFG_52811` |
| C2 | SET_TIME mode 校验 | ⬜ | 用 `config.model_id` |
| C3 | 旧配置纠正 | ⬜ | 在 `empty` 分支之后 |
| C4 | 启动不重绘 | ⬜ | **行为变更** |
| C5 | 定时器分支 | ⬜ | |
| C6 | DrawGUI 兜底 return | ⬜ | 防漏判 |
| C7 | `read_temp` 判空 | ⬜ | 防空指针 |
| C8 | 未知 ID 返回 NULL | ⬜ | 四处判空 |
| C9 | `ADV_EVT_IDLE` 分支复核 | ⬜ | P4 唤醒脚 |
| C10 | 上电不刷白 | ⬜ | |
| D1 | 删型号常量 | ⬜ | 17 → 5 |
| D2 | 删驱动分支 | ⬜ | |
| D3 | 保留枚举数值 | ⬜ | |
| D4 | size 对比 | ⬜ | |
| D5 | P1 基本操作回归 | ⬜ | |
| D6 | 错误 ID 不花屏 | ⬜ | |
| E1 | 删日历 GUI + `large_layout` | ⬜ | 先删调用点 |
| E2 | 摘掉 newlib 时间 | ⬜ | |
| E3 | 删 Lunar 辅助 | ⬜ | |
| E4 | DrawGUI 收敛 | ⬜ | |
| E5 | 删大屏 DrawClock | ⬜ | 依赖 SSD1608 |
| E6 | 模拟器同步 | ⬜ | Windows |
| E7 | size 对比 | ⬜ | |
| F1 | 提取实际用字 | ⬜ | |
| F2 | 与清单 diff | ⬜ | 只删不加 |
| F3 | 删三套字体 | ⬜ | 提交 1 |
| F4 | 白名单收缩 | ⬜ | 提交 2 |
| F5 | 无缺字 | ⬜ | |
| G1 | 网页删日历按钮 | ⬜ | |
| G2 | 覆盖提示 | ⬜ | |
| G3 | layout.ts 注释 | ⬜ | |
| G4 | PLAN-Worker 更正 | ⬜ | |
| G5 | 固件 AGENTS | ⬜ | |
| G6 | README | ⬜ | |
| G7 | worker AGENTS | ⬜ | |
| G8 | Worker `sleep()` 包装 | ⬜ | **待用户决定**，非固件范围 |
| J1 | 确认 SDK 版本 | ⬜ | 12.3.0 不支持 modes_config_set |
| J2 | `epd_adv_cfg_t` + 读写接口 | ⬜ | 不动 `epd_config_t` |
| J3 | FDS 独立记录 + CFG_ERASE | ⬜ | 恢复出厂要清掉 |
| J4 | `EPD_CMD_SET_ADV = 0x22` | ⬜ | 追加，不改旧值 |
| J5 | `0x22` 解析 + 夹紧 + 0 回落 | ⬜ | **`0` 二义性坑** |
| J6 | 回调 + startup 应用 | ⬜ | 不反向依赖广播模块 |
| J7 | 网页输入框 | ⬜ | 注明"重连生效" |
| J8 | 间隔改动 + 持久化 | ⬜ | nRF Connect 观察 |
| J9 | `timeout=0` 回落默认 | ⬜ | 防一夜耗光 |
| J10 | `CFG_ERASE` 复位 | ⬜ | |
| J11 | Worker/WS/D1 下发链 | ⬜ | 依赖 esp32c3 |
| J12 | 广播态电流实测 | ⬜ | 替换 §8.7 建议值 |
| K1 | Worker 侧 Cron 跳过 | ⬜ | **零固件风险，可先做** |
| K2 | `encodeSetTime()` | ⬜ | **当前完全缺失** |
| K3 | 连接后自动校时 | ⬜ | 抵消复位丢时间 |
| K4 | `epd_quiet_cfg_t` | ⬜ | 独立 FDS 记录 |
| K5 | `epd_in_quiet_window()` | ⬜ | 含跨零点 |
| K6 | `EPD_CMD_SET_QUIET = 0x23` | ⬜ | 追加，不改旧值 |
| K7 | `0x23` 解析 + 夹紧 | ⬜ | |
| K8 | 定时器拦周期刷新 | ⬜ | P4 主要收益 |
| K9 | 窗口结束补刷新 | ⬜ | 下降沿 |
| K10 | 窗口内不重启广播 | ⬜ | **唯一省广播电的改动** |
| K11 | 启动应用 + 回调 | ⬜ | |
| K12 | 网页时间输入 | ⬜ | |
| K13 | P4 静默实测 | ⬜ | |
| K14 | 无限广播停止 | ⬜ | |
| K15 | `CFG_ERASE` 清窗口 | ⬜ | |
| K16 | WS `set_quiet` | ⬜ | 依赖 esp32c3 |
| I1 | 三色刷图 | ⬜ | |
| I2 | 叠加位置 | ⬜ | |
| I3 | 上电保持 | ⬜ | |
| I4 | P4 时钟 | ⬜ | |
| I5 | 基本操作 | ⬜ | |
| I6 | 余量复核 | ⬜ | |

**总体进度：0 / 83 任务完成**（Phase H 三项不含在表内；表内 83 行 = A~K 全部任务）

---

## 13. 验证方法速查

- **叠加是否生效**：刷任意模板，右上角出现 `3.xV` + 电量框；把 `EPD_BATTERY_OVERLAY` 置 0 重编恢复空白 → 证明范围可控。
- **是否真没碰 PTIN/PTOUT**：`grep -n "PTIN\|PTOUT" EPD/*.c` **不得**命中 `EPD_service.c`。
- **逐像素一致性**：同一张图在"叠加开/关"下推送，除保留区 9×44 字节外两平面哈希应相同。
- **偏移正确性**：故意把叠加画成红底黑字，若出现在保留区以外，说明 `row/col` 换算错（应为 `row=i/81`、`col=i%81`）。
- **计数错位**：连续推两帧，第二帧电量跑偏 → `begin` 时没重置计数器。
- **启动不重绘**：P1 断电再上电，屏上旧画面应保留（不闪白）。
- **旧配置兼容**：把设备 `display_mode` 写成 `1` 后启动，应正常出图（且日志无异常）。
- **未知型号**：发 `INIT` 带 `0x01`，应看到 `unknown model_id 1`，屏不动。
- **newlib 是否真被摘掉**：`arm-none-eabi-nm -S _build/*.out | grep -E "mktime|strftime|atoi"` 应为空。
- **字体是否真变小**：`nm -S | grep u8g2_font` 只剩 `wqy9` 一项。
- **flash**：`size` 的 `text+data` 结束地址 < `0x29000`。
- **广播间隔是否真变了**：改完用 nRF Connect 看广告上报间隔；拔电重启再看一次（不变 = FDS 没落地）。
- **`adv_timeout=0` 没变永久**：发 `0x22` 且超时字段为 0，等 3 分钟，设备应已停广播/进 System OFF。若还在广播 → 直接把 0 传给了 SDK，电池会被耗光（§8.3）。
- **出厂复位连广播参数一起清**：`0x99 CFG_ERASE` 后重连，广播间隔应回到 1 s。
- **静默窗口判定对不对**（纯逻辑，可先在 PC 上验证）：`23:00~06:00` 下，`02:00` / `23:30` 应为 true，`06:00` / `12:00` / `22:59` 应为 false；`start == end` 恒为 false。
- **窗口内真的没刷屏**：P4 设窗口，跨窗口边界守一夜，次日看日志里 `% 60` 刷新次数应为 0；窗口结束那 1 秒内应恰好有一次刷新。
- **时间没同步时窗口不生效**：断电重启后（`m_timestamp` 回到 `1735689600`）不校时，确认窗口**未**被误判生效（§9.9 降级策略）。
- **复位后时间确实丢了**：P4 断电重启，用 `nRF Connect` 读 `t=` 通知，应仍是 `1735689600` 而不是当前时间 —— 这是 §9.6 坑一的直接证据，也是 K2/K3 必须有理由。

---

## 14. 涉及文件清单

| 文件 | 作用 | 改动 |
|---|---|---|
| `GUI/GUI.h` | GUI 接口与 `gui_data_t` | **改**：新增电量叠加 API；`DrawGUI` 只服务时钟 |
| `GUI/GUI.c` | 排版与绘制 | **改**：删日历全套 + 大屏时钟；`batt_cal` 公开；新增叠加渲染 |
| `GUI/Lunar.c` / `Lunar.h` | 农历换算 | **改**：删日历专用辅助（保留 `transformTime` 与节气/干支表） |
| `GUI/fonts.c` / `fonts.h` | 字体点阵（**生成物**） | **改**：重生成，只留 `wqy9` |
| `GUI/Adafruit_GFX.c` | GFX 核心 | **不改**（Phase H 才评估） |
| `EPD/EPD_service.c` | 命令分发与调度 | **改**：叠加缓冲/计数、INIT 渲染、WRITE_IMAGE 改写、模式纠正、定时器 |
| `EPD/EPD_driver.c` | 型号表 | **改**：删 12 个条目；`epd_init` 未知 ID 返回 NULL |
| `EPD/EPD_driver.h` | 枚举与结构 | **改**：删型号常量声明；**不动** `epd_drv_ic_t` 数值 |
| `EPD/UC81xx.c` | UC81xx 驱动 | **改**：删 UC8159 / UC8176 / JD79668 / 750 分支 |
| `EPD/SSD16xx.c` | SSD16xx 驱动 | **改**：删 SSD1677 / SSD1619 分支（若确认不需要） |
| `EPD/EPD_config.h` | 13 字节配置 | **不改结构体**（notify 契约）；**追加** `epd_adv_cfg_t` / `epd_quiet_cfg_t` 与读写接口 |
| `EPD/EPD_config.c` | FDS 读写 | **改**：新增 `CONFIG_ADV_REC_KEY` / `CONFIG_QUIET_REC_KEY` 两条记录 + `epd_in_quiet_window()`；`clear` 一并删 |
| `EPD/EPD_service.h` | 命令枚举 | **改**：追加 `EPD_CMD_SET_ADV = 0x22`、`EPD_CMD_SET_QUIET = 0x23`（不改旧值） |
| `main.c` / `main.h` | 启动、广播与调度 | **改**：启动只在时钟模式重绘；DOG 分支；`adv_cfg_apply()` 与回调注册；窗口结束补刷新/补广播 |
| `emulator.c` | Windows 模拟器 | **改**：去日历分支 |
| `tools/font.txt` / `tools/build_fonts.py` | 字体生成 | **改**：白名单与字体列表 |
| `html/index.html` / `html/js/main.js` | Web Bluetooth 前端 | **改**：删日历模式按钮、改时钟提示 |
| `worker/src/render/templates/layout.ts` | 电量区常量 | **改**：注释明确 576..647 |
| `worker/src/ble/commands.ts` / `session.ts` | Web Bluetooth 直推 | **改**：加 `SET_ADV`/`SET_QUIET` + `encodeSetAdv()`/`encodeSetQuiet()` + `setAdv()`/`setQuiet()`；**补 `encodeSetTime()`/`syncTime()`**（当前缺失）；顺带补 `sleep()` |
| `worker/src/ws/protocol.ts` | Worker ⇄ esp32c3 契约 | **改（依赖网关）**：`ServerMessage` 加 `{ t: 'set_adv' }` / `{ t: 'set_quiet' }` |
| `worker/schema.sql` | D1 建表 | **改**：`devices` 加 `adv_interval` / `adv_timeout` / `quiet_start` / `quiet_end` 可空列 |
| `Makefile.nRF52` / `Keil/*.uvprojx` | 构建 | **不改**（不新增 .c 文件） |

---

## 15. 约束与提交规范（必须遵守）

- **不在本机编译、不装依赖**：由 CI（`.github/workflows/build.yml`，`workflow_dispatch`）或另一台 build 机器出 hex。
- **`build.yml` 保持 `workflow_dispatch` 手动触发**，不要加回 push 触发。
- **改代码 / 提交前先与用户确认**；每次只推进一个 Phase，逐项勾选 §12。
- 本文件与 `PLAN*.md` 均**留在仓库外**，不提交 GitHub。
- 硬件相关结论（ADC、字节偏移、刷新时序、上电保持）必须**上板实测**后再标 ✅。
- 建议提交信息（一次一个主题）：
  - `feat(gui): 新增电量叠加渲染与电量等级接口`
  - `feat(epd): 图片模式流式叠加电量，不改控制器命令序列`
  - `feat(epd): 图片模式上电不再重绘，仅时钟模式自绘`
  - `chore(epd): 型号表裁剪至 P1~P4，未知型号返回 NULL`
  - `chore(gui): 移除日历排版与本地时钟（P1~P3 改为传图）`
  - `chore(fonts): 只保留 wqy9 字体并按实际用字收缩白名单`
  - `feat(epd): 新增 0x22 SET_ADV，广播间隔/超时可由上位机下发`
  - `feat(epd): 新增 0x23 SET_QUIET，夜间静默窗口内不刷新不广播`
  - `feat(worker): 连接后自动校时，Cron 在静默窗口内跳过推送`

---

## 16. 本计划明确不做的事

1. **不改任何已有数值**：`epd_model_id_t`（0x01~0x11）、`epd_drv_ic_t`、`display_mode_t`（0/1/2）、**已有** BLE opcode、`epd_config_t` 布局与字段顺序。新增只允许**追加**（如 `0x22 SET_ADV`）与**独立 FDS 记录**（§8.2）。
2. **不碰 `PTIN(0x91)/PTOUT(0x92)`**：见 §3.2。
3. **不把模板渲染下沉到固件**：`charset-weather.txt` 去重后 713 字（632 个非 ASCII），12px 约 15 KB、16px 约 20 KB，而应用区只剩 64 KB 且两套中文字模已占 9.8 KB —— 放不下，也会破坏 Worker 端"改模板即生效"。
4. **不拆分成 4 份固件**：字体省不掉（改造成本反而更高），代价是 4 套 OTA 版本管理与 4 次全型号回归。维持单固件运行时选型。
5. **不做 P1~P3 的局部刷新**：它们只传整幅图，不需要局刷。
6. **不删 `epd_config_t.week_start`**：属于 13 字节协议；只是 GUI 不再读它。
7. **不新增 `.c` 文件**：SSD1608 复用 `EPD/SSD16xx.c`，避免 `Makefile.nRF52` 与 Keil 工程分叉。
8. **不动 GFX 的彩色通路**（本期）：见 §10 / Phase H。
9. **不把广播参数塞进 `epd_config_t`**：那会改 13 字节 notify 契约与 FDS 记录长度，已出厂设备的配置会读成垃圾（§8.2）。
10. **不为了「立刻生效」去直接 `sd_ble_gap_adv_stop()`**：本期靠「断开重连」自然生效，直接停广播有踩 SDK 内部状态与断连的风险（§8.4）。
11. **不用 `sleep_mode_enter()` 实现静默窗口**：System OFF 后无法定时自醒（RTC 停、只能 GPIO 上升沿或复位唤醒），窗口必须靠「保持 System ON + 关掉刷新/广播两个动作」实现（§9.3）。
12. **不为 P1 做夜间静默**：P1 广播超时后本就进 System OFF，加窗口只会让它保持 System ON，**反向耗电**（§9.2）。
