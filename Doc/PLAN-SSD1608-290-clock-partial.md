# 2.9" SSD1608 (128×296 BW) 时钟屏 + 局部刷新 — 实施计划

> 仓库：`FloodLi/EPD-nRF5-selfuse`（fork 自 `tsl0922/EPD-nRF5`）
> 分支：`dev`（`main` 只镜像上游）
> 关联计划：[PLAN.md](./PLAN.md) 的 **Phase 3 — P4 2.9" SSD1608 296×128 BW**
> 参考项目：[jam422470459/EPD-nRF52-hema213](https://github.com/jam422470459/EPD-nRF52-hema213)（同上游 fork，2.13" 三色屏，nRF52811）
> 硬件：nRF52811（192K Flash / 24K RAM）+ SSD1608(IL3820) 2.9" 128×296 黑白墨水屏
> 计划创建日期：2026-12-14
> 存放位置：**仓库外**（`epd-dashboard/Doc/PLAN-SSD1608-290-clock-partial.md`），不提交到 GitHub
> 约束：**不在本机编译 / 不装依赖**（编译在 CI 或另一台 build 机器）；改代码 / 提交前先与用户确认

---

## 1. 目标（本计划的验收口径）

| 项 | 目标 |
|---|---|
| 面板 | 2.9" 128×296 黑白，SSD1608 / IL3820 控制器，4-wire SPI |
| 型号 ID | **`0x12`**（`epd_model_id_t` 追加，不改动已有 ID） |
| 驱动 IC | **新增 `DRV_IC_SSD1608 = 0x22`**，驱动代码落在 `EPD/SSD16xx.c`（不新建 .c，Makefile/Keil 无需改） |
| 主要用途 | **时钟**（`MODE_CLOCK`），**横屏 296×128** 显示 日期 / 时 / 分 / 农历 / 温度 |
| 屏幕方向 | **横屏**：控制器 RAM 仍是 128 列 × 296 行（原生），GUI 层用 `GFX_ROTATE_90` 把逻辑画布转成 296×128（见 §3.2） |
| **分钟变更** | **局刷一次**（partial refresh，目标 ≤ 500 ms，只刷分钟数字所在窗口） |
| **整 10 分钟**（minute % 10 == 0） | **全刷一次**（full refresh，消残影，目标 ≤ 2 s） |
| 其他 | 图片模式 / 清屏 / 日历模式 / OTA / 休眠唤醒不得回归 |

> 说明：10 分钟全刷周期由用户指定，目的是压制连续 9 次局刷累积的残影；周期常量做成宏，后续可调。

---

## 2. 参考实现分析

### 2.1 hema213（同代码库加窄屏的**工程做法**参考）

仓库 `jam422470459/EPD-nRF52-hema213` 与上游同源，屏为 2.13" 三色（SSD1619），`nrf52811`，可以逐条对照它"如何把一块新屏接进这套代码"：

| 做法 | 代码位置 | 对本计划的意义 |
|---|---|---|
| 面板几何用 `width=128, height=250`，但物理可视宽度只有 122 | `EPD/SSD1619.c:209-224` | 列地址用 `EPD_TOP = 8` 做 X 偏移，把画面**居中**在 128 字节宽的控制器 RAM 里（`_setPartialRamArea(x+EPD_TOP, ...)`） |
| **本机 2.9" 是 128 像素满宽** | — | **不需要** `EPD_TOP` 偏移；列地址就是 0..15 字节 |
| 刷新后立刻断电：`setWindow` + `Update(0x83)` | `SSD1619.c:119-135` | 说明 SSD16xx 族"刷新后重设窗口"是硬要求（本仓库已有 `// DO NOT REMOVE!` 注释） |
| `Wite_Ram` 在 `begin` 时**不**设窗口 | `SSD1619.c:180-190` | 与本仓库 `SSD16xx_WriteRam` 行为一致，BLE 流式写入依赖顺序 |
| 小屏用**硬编码**的 `DrawClock`（坐标写死 0/32/64/100/120/228） | hema213 `GUI/GUI.c` | 现成的先例：小屏不能复用按 `height/45` 缩放的通用时钟布局，**必须新写专用布局**（本机取横屏 296×128，见 §3.6） |
| `#define PAGE_HEIGHT ((__HEAP_SIZE / 50) - 8)` | hema213 `GUI/GUI.h` | 窄屏一页可容纳整屏，参考其"单页"思路（本机算下来 `ph=480 > 296`，见 §3.2） |
| **无局部刷新**（仍是 `timestamp % 60` 全刷） | hema213 `EPD/EPD_service.c` | 局刷能力必须自己实现，hema213 给不了 |

### 2.2 GxEPD2 `GxEPD2_290`（SSD1608/IL3820 的**协议参考**）

仓库 `docs/datasheets/` **没有** SSD1608/IL3820 手册，以 `ZinggJM/GxEPD2` 的 `src/epd/GxEPD2_290.cpp` 为准（`GxEPD2::GDEH029A1`，`hasPartialUpdate = true`）。

**时序常量**（`GxEPD2_290.h:29-32`）：

| 常量 | 值 | 用途 |
|---|---|---|
| `power_on_time` | 80 ms | `0x22 0xC0` + `0x20` 后等 BUSY |
| `power_off_time` | 100 ms | `0x22 0xC3` + `0x20` 后等 BUSY（同时清 `_using_partial_mode`） |
| `full_refresh_time` | 1600 ms | `_Update_Full` |
| `partial_refresh_time` | 420 ms | `_Update_Part` |

**初始化 / 刷新序列（要照抄的部分）**：

```
_InitDisplay()                       // 注意：只有 _hibernating 时才 _reset()
  0x01  (HEIGHT-1)%256, (HEIGHT-1)/256, 0x00      // 296-1 = 295 → 0x27,0x01,0x00
  0x0c  0xd7, 0xd6, 0x9d                          // softstart
  0x2c  0xa8                                      // VCOM（与 SSD1675/1683 不同！）
  0x3a  0x1a                                      // dummy line
  0x3b  0x08                                      // gate time
  _setPartialRamArea(0, 0, 128, 296)

_Init_Full() = _InitDisplay() + 0x32<full LUT> + _PowerOn()   // 之后 _using_partial_mode=false
_Init_Part() = _InitDisplay() + 0x32<part LUT> + _PowerOn()   // 之后 _using_partial_mode=true

_PowerOn()   0x22 0xc0 ; 0x20 ; waitBusy(80)
_PowerOff()  0x22 0xc3 ; 0x20 ; waitBusy(100) ; _using_partial_mode=false

_Update_Full()  0x22 0xc4 ; 0x20 ; waitBusy(1600) ; 0xff
_Update_Part()  0x22 0x04 ; 0x20 ; waitBusy(420)  ; 0xff

_setPartialRamArea(x,y,w,h)          // 与本仓库 SSD16xx_SetWindow 的 default 分支完全一致
  0x11 0x03
  0x44 x/8, (x+w-1)/8
  0x45 y%256, y/256, (y+h-1)%256, (y+h-1)/256
  0x4e x/8
  0x4f y%256, y/256

refresh(false)          → if(_using_partial_mode) _Init_Full(); _Update_Full();
refresh(true)           → refresh(0,0,W,H)
refresh(x,y,w,h)        → 首次必须全刷；裁剪后 x/w 对齐到 8；
                          if(!_using_partial_mode) _Init_Part();
                          _setPartialRamArea(x1,y1,w1,h1); _Update_Part();

hibernate() → _PowerOff(); 0x10 0x01
```

**两段 LUT（`0x32` 命令，29 字节数据）** —— 计划里逐字节抄下来，避免实现时再翻源码：

```
full: 0x50,0xAA,0x55,0xAA,0x11, 0x00 ×15, 0x00,0xFF,0xFF,0x1F, 0x00 ×9
part: 0x10,0x18,0x18,0x08,0x18,0x18,0x08, 0x00 ×13, 0x13,0x14,0x44,0x12, 0x00 ×6
```

**RAM 命令差异（关键）**：`0x24` = 新帧（RAM1），`0x26` = **上一帧**（RAM2）。SSD1608 的 `0x26` 语义与 SSD1675/1683 的"红色平面"不同 —— 本机 BW 屏写 `0x26` 是"写旧数据"，**不能照搬现有 `SSD16xx_WriteImage` 的双平面写法**（它无条件写 RAM1 + RAM2）。

### 2.3 与现有 `SSD16xx.c` 的差异清单

| 项 | 现有实现（SSD1619/SSD1677） | SSD1608/IL3820 需要 |
|---|---|---|
| 冷启动 | `EPD_Reset(true,10)` + `0x12`(SW_RESET) + waitBusy | 同（仅**冷**启动；热更新不能 SW_RESET，否则 RAM 内容失效） |
| 边框/温感 | `0x3C 0x01`、`0x18 0x80` | 厂商序列里没有；保留 `0x3C 0x01` 可接受，`0x18` 需实测 |
| 波形 | 依赖 OTP，`0x22 0xF7` 一条搞定 | **必须显式写 LUT（0x32）**，再用 `0xc4`/`0x04` |
| 刷新 | `DISP_CTRL1(0x21)` + `Update(0xF7)` | 无 `0x21`；`0x22 0xc4` / `0x22 0x04` + `0x20` |
| 上电/断电 | 无独立控制 | `0xc0` / `0xc3`，并且断电会清掉"局刷模式"标志 |
| 双平面 | 无条件写 RAM1 + RAM2 | BW 屏只写 RAM1（`0x24`） |
| 休眠 | `0x10 0x01` + delay(100) | 同，但**局刷期间不能休眠**（见 §3.4） |
| 温度 | `Update(0xB1)` + `0x1B` 读 | IL3820 无温感寄存器，需降级处理（见 §3.7） |

---

## 3. 关键设计决策

### 3.1 ID 与命名

- `epd_drv_ic_t` 追加 **`DRV_IC_SSD1608 = 0x22`**（`0x20/0x21` 已用，取 `0x22`）。
- `epd_model_id_t` 追加 **`SSD1608_290_BW = 0x12`**（`0x01~0x11` 已用）。
  - ⚠️ `PLAN.md` 第 128 行占位写作 `SSD1608_296_BW`，**本计划统一为 `SSD1608_290_BW`**（与 `UC8179_583_*` / `JD79665_583_*` 的"对角线英寸"命名一致），实现时同步修订 `PLAN.md`。
  - ⚠️ 该 ID 同时硬编码在 `html/index.html` 与现场设备 FDS 配置里，**只能追加、不可改/复用**。
- 型号常量：`const epd_model_t epd_ssd1608_290_bw = {SSD1608_290_BW, COLOR_BW, &epd_drv_ssd16xx, DRV_IC_SSD1608, 128, 296};`
- `epd_init()` 对未知 ID 会**静默回落到 `epd_models[0]`（UC8176 400×300）** —— 新 ID 忘了注册就会"刷成 4.2 寸的分页/尺寸"，是头号调试陷阱；注册后第一件事就是核对日志/表现。

### 3.2 方向：横屏 296×128（GUI 层旋转，驱动层不动）

**方向不在驱动里，只由两处决定**：

1. `epd_model_t` 的 `width / height`（面板原生 RAM 几何）；
2. 是否调用 `GFX_setRotation()` —— **全仓库 grep 结果为 0 次调用**，所以现在所有屏都跑 `GFX_ROTATE_0`。

`SSD1608` 的 controller RAM 是 **128 列 × 296 行**，`0x44` 的 X 寻址按 8 像素一字节，最多 16 字节（`x/8 ∈ [0,15]`）。**不能把 `width` 直接写成 296**：`SSD16xx_SetWindow(0,0,296,128)` 会下发 `0x44 0..36`，超出控制器列数，必然错乱。

⇒ 正确做法：

```c
/* EPD/SSD16xx.c —— 型号仍按原生 RAM 几何定义 */
const epd_model_t epd_ssd1608_290_bw = {SSD1608_290_BW, COLOR_BW, &epd_drv_ssd16xx, DRV_IC_SSD1608, 128, 296};

/* GUI/GUI.c —— DrawGUI 里按型号决定旋转 */
GFX_begin(&gfx, data->width, data->height, ph);
if (data->width == 128 && data->height == 296)      // SSD1608 2.9"
    GFX_setRotation(&gfx, GFX_ROTATE_90);           // 逻辑画布变成 296×128
```

- **两个尺寸要分清**：`GFX_begin(&gfx, data->width, data->height, ph)` 必须传**原生** 128×296（它据此算 `WIDTH/HEIGHT`、缓冲区行宽和 `total_pages`）；旋转只改 `_width/_height`。所以**不要**把 `data.width/height` 改成 296×128，布局代码里用 `gfx->_width/_height`（`DrawGUI` 里就是 `gfx->_width`）。
- `GFX_drawPixel` 已有 `GFX_ROTATE_90` 分支（`SWAP(x,y)` + `x = WIDTH - x - 1`），无需新增旋转算法。
- `GFX_setWindow` 也有旋转分支：传**逻辑**坐标，内部换成原生坐标并对齐 8 像素。因此 `GFX_begin` 里的 `GFX_setWindow(0,0,W,H)` 必须在 `GFX_setRotation` **之前**调用（此时 rotation 仍是 0），顺序不能反。
- 像素方向若与实体面板相反（画面侧躺），把 `GFX_ROTATE_90` 改成 `GFX_ROTATE_270` 即可，属 A3 上板确认项。

旋成横屏**不改变缓冲区的行宽**：`GFX_drawPixel` 在旋转后仍是"每行 `gfx->pw / 8` 字节、页沿原生 y 方向切分"。全屏时 `pw` 被 `GFX_setWindow` 换成原生宽 128 ⇒ 每行仍是 **16 字节**（不是 37），所以在 `DrawGUI` 里把 `ph` 上限压到原生高即可：

```
ph = min((__HEAP_SIZE - 512) / (data->width / 8), data->height)   // 现有公式算得 480
   = min(480, 296) = 296
total_pages = ceil(296 / 296) = 1
buffer = ceil(128/8) × 296 = 16 × 296 = 4736 B ≤ 8192 堆
```

⇒ **横屏同样是单页整屏**，`GFX_nextPage` 回调一次 `write_image(0, 0, 128, 296)`（`px/py/pw/ph` 已是原生坐标）。堆余 ~3.4 KB，比沿用 `ph=480`（malloc 7680 B，白占 3 KB）宽松得多。

> 结论（修订）：旋转**不会**让缓冲区按 37 B/行分配 —— `GFX_drawPixel` 的步进是 `gfx->pw/8`，而全屏时 `pw` 已被换成原生 128。真正的退化只有一处：若沿用现有 `ph = (__HEAP_SIZE-512)/(width/8)` 且 `width` 传原生 128，`ph` 会算成 480 > 296，多 malloc 约 2.9 KB 却用不到。按 §3.2 的 `min(..., data->height)` 钳一下即可。局部窗口（§3.5）则是另一套尺寸，见下。

### 3.3 局部刷新需要一个新的驱动入口

`epd_driver_t` 目前只有 `refresh(epd)`（全刷），没有任何"局部刷新"能力。方案：

```c
typedef struct epd_driver {
    ...
    void (*refresh)(epd_model_t* epd);
    /* 新增：局部刷新。为 NULL 表示该驱动不支持，调用方必须回落全刷 */
    void (*refresh_partial)(epd_model_t* epd, uint16_t x, uint16_t y, uint16_t w, uint16_t h);
    ...
} epd_driver_t;
```

- 现有各驱动的初始化都是**指定初始化器**（`.init = ...`），新增成员对它们零影响（自动为 `NULL`），无需逐个改。
- 调用侧统一：`if (epd->drv->refresh_partial) ... else epd->drv->refresh(epd);`
- `SSD16xx.c` 内按 `epd->ic == DRV_IC_SSD1608` 分派到 `SSD1608_*` 静态函数；**不要**改坏 SSD1619/SSD1677 的现有行为。

### 3.4 时钟模式必须"保温"（核心架构决策）

现状：`epd_gui_update()`（`EPD/EPD_service.c:58`）每次都是
`EPD_GPIO_Init → epd_init（reset+完整 init）→ 读温度/电压 → DrawGUI → refresh → sleep(0x10 0x01) → delay(200) → EPD_GPIO_Uninit`。
**这条路径不能用于每分钟局刷**，原因：

1. `epd_init()` 每次都 `EPD_Reset()` + `SW_RESET(0x12)`，控制器 RAM 与"局刷模式"全部丢失；
2. `sleep() = 0x10 0x01` 深睡后必须重新冷启动；
3. `_PowerOff`/深睡都会清掉 `_using_partial_mode`，下一次又得跑一遍 `_Init_Part`（虽然可行，但配合 SW_RESET 就废了）。

因此**时钟模式改为一条独立的长驻路径**：

```
进入时钟模式（SET_TIME mode=2 / force_update）
  EPD_GPIO_Init() 一次，保持不释放
  epd_init(SSD1608_290_BW)            // 冷启动：Reset + InitDisplay + full LUT + PowerOn
  DrawGUI(全屏) + write_image + refresh(full)   // 首次必须全刷（GxEPD2: _initial_refresh）
  保持 GPIO / SPI / 控制器上电状态，**不休眠**

每 ts%60==0，且 ts%600 != 0（分钟变更）
  DrawGUI(仅分钟窗口) → write_image(窗口) → refresh_partial(窗口)   // ~420 ms
  （不 Reset、不 SW_RESET、不 sleep）

每 ts%600==0（整 10 分钟）
  _Init_Full()（重新下发 0x01/0x0c/0x2c/0x3a/0x3b + full LUT + PowerOn）
  DrawGUI(全屏) → write_image(全屏) → refresh(full)                 // ~1600 ms

退出时钟模式 / 断连 / 切换图片模式
  sleep() + delay(200) + EPD_GPIO_Uninit()
```

可行性依据：`main.c` 中只有 `MODE_PICTURE` 会在 BLE 空闲时 `sleep_mode_enter()`，时钟/日历模式走 `setup_wakeup_pin()` 常驻（秒定时器每秒都在跑）⇒ 设备本来就醒着，"保持 EPD 外设初始化"不改变整机功耗模型。

**备选方案（若"保温"实测有问题）**：每分钟仍 `EPD_GPIO_Init/Uninit`，但跳过 `EPD_Reset` + `SW_RESET`，只做 `_InitDisplay + part LUT + PowerOn`。VDD 不掉时 RAM 内容保留。风险高于方案一，留作 Phase E 的回退。

### 3.5 局部窗口 = 分钟数字带（不是整屏）

横屏 296×128 下，分钟变化只影响右侧 MM 两位数字 ⇒ 局刷窗口取该矩形的字节对齐版本。

- 逻辑画布 296×128（旋转 90° 后），`Draw7Number` 的 `cS` 几何（`S2=5cS, S3=2cS, S4=7cS`，步进 `11cS+2`）：
  - 两位数字宽 `19·cS + 4`，一位数字高 `19·cS + 2`；
  - **横屏 `cS=4`**：单字 80×78，HH:MM 整行 `2×84 + 16 = 184`，居中后左右各留 56 —— 这是推荐的横屏字号；
  - `cS=5`（单字 99×97）整行 229，也可以放下，但上下留白只剩约 15 px，底部农历行要压缩。
- 局刷窗口（逻辑坐标）≈ `x=150, y=26, w=146, h=86`，即"冒号 + MM 两位"。**注意窗口要换算回原生坐标**再下发 `0x44/0x45`：旋转 90° 后逻辑 `(x,y,w,h)` → 原生 `(y', x', h, w)`，`x` 段必须再对齐到 8 像素。
- 缓冲区按窗口开，不必用满 7.6 KB：`ceil(86/8)=11 B × 146 = 1606 B`，堆压力极小。
- 前提：`GUI.c` 的绘制全部经 `GFX_drawPixel`（7 段数字也是），而 `GFX_drawPixel` 的裁剪链是
  `_width/_height → 减 px/py → 裁 pw/ph → 减 page_height → 裁 page_height`，
  所以只要把 `gfx->px/py/pw/ph` 设成"整屏逻辑坐标 + 窗口原点"，**同一套 Draw 代码即可只往窗口里写**。
  这需要一个新 API（`GFX_begin` 现在会把 `_width` 改成窗口宽度，不能直接用）：

```c
/* Adafruit_GFX.c */
void GFX_begin_window(Adafruit_GFX* gfx, int16_t W, int16_t H,
                      int16_t px, int16_t py, int16_t pw, int16_t ph);
/* 逻辑尺寸仍为整屏 W×H（坐标不变），buffer 只分配 ((pw+7)/8)*ph，
   显式设置 px/py/pw/ph，不调用 GFX_setWindow(0,0,W,H) */
```

`GUI.c` 侧把 `DrawGUI` 拆成带窗口参数的内部实现，对外保留 `DrawGUI(...)`，新增
`DrawGUIWindow(data, callback, cbdata, px, py, pw, ph)`。

### 3.6 需要专用横屏时钟布局（`DrawClock290Landscape`）

现有 `DrawClock`（`GUI/GUI.c:349`）是按大屏/单行时间假设写的，**横屏 296×128 直接用会算错**：

```
cS = height / 45 = 128 / 45 = 2          // 数字会缩到几乎看不清
padding = 40                             // 占掉 296 宽的 27%
GFX_setCursor(gfx, 138, 58)              // 硬编码坐标，128 高下会压到底部
time_y = (68 + (128 - 68)) / 2 - (20*2+4)/2 = 42   // 顶部信息与时间重叠
```

⇒ 新增 296×128 横屏布局（照 hema213 硬编码布局的做法，不要抽象成通用公式）：

| 区域 | 内容 | 坐标（逻辑 296×128） |
|---|---|---|
| 顶行 | 日期 `2026-12-14` / 温度 `25℃[xxxx]` / 电池 | `y≈5`，`padding=12` |
| 分隔线 | 横线 | `y≈24` |
| 主体 | `HH:MM`，`cS=4` | `y≈28`，整行宽 184，居中 |
| 底行 | 干支生肖 / 第几周 / 节气倒计时 | `y≈112`，`wqy9` |

- 判定入口：`data->width == 296 && data->height == 128`（旋转后）走新函数；**不要动 `large_layout()`**（`height>=400` 语义稳定）。
- `cS` 与坐标全部做成宏（`CLOCK290_CSCALE` / `CLOCK290_TOP` / `CLOCK290_TIME_Y` / `CLOCK290_BOTTOM_Y`），上板后好调。
- 参考渲染见 `render/clock290-final.html`（下方"提议 · 296×128 横屏"），可直接对照像素位置。

### 3.7 温度读取

`SSD16xx_ReadTemp` 走 `Update(0xB1)`（该序列依赖 OTP 温感）。IL3820 没有温感寄存器，GxEPD2 也**不读温度**。
决策：`DRV_IC_SSD1608` 分支**跳过温度读取**，`data.temperature` 用固定值（0 或上次缓存），UI 显示降级处理；待 §3.4 Phase E 上板确认后再定（可能改为读 nRF 内部温度传感器，属于独立优化）。

### 3.8 上位机耦合

- `html/index.html:29-43` 驱动下拉框**缺 2.9" 选项**，需追加：
  `<option value="12" data-color="blackWhiteColor" data-size="2.9_128_296">2.9寸 (黑白, SSD1608)</option>`
- `html/js/main.js:28` 的 `canvasSizes` **已有** `{ name: '2.9_128_296', width: 128, height: 296 }`，无需新增。
- `html/js/main.js:165` 当前对时钟模式弹窗警告"**目前使用全刷实现…不建议长期开启**" —— 局刷落地后**必须改写**为"分钟局刷 / 每 10 分钟全刷，可长期开启"。

---

## 4. 任务清单

> 状态图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞
> 所有编译/烧录在 **CI 或另一台 build 机器**执行；本机只改代码、不 build。

### Phase A — 取证与参考核对
- [ ] **A1** ⬜ 完整抄录 `GxEPD2_290` 的 init 序列、full/part LUT、`_setPartialRamArea`、`0xc0/0xc3/0xc4/0x04` 时序，落成本文件 §2.2 附录（已完成初稿）。
- [ ] **A2** ⬜ 确认面板接线：4-wire SPI（BS1/BS0 电平）、RST/BUSY/DC 引脚，BUSY 极性（SSD16xx 族为 `EPD_WaitBusy(true, ...)`，与 UC81xx 相反）。
- [ ] **A3** ⬜ 确认横屏方向：`epd_model_t` 保持原生 `width=128, height=296`，GUI 层用 `GFX_ROTATE_90` 得到 296×128；上板核对 `90` 与 `270` 哪个才是"正的"，以及 X 偏移是否需要（GxEPD2 无偏移，hema213 的 `EPD_TOP 8` 不适用）。
- [ ] **A4** ⬜ 冷启动后 `0x33 READ_LUT` 回读并 `NRF_LOG_HEXDUMP`（参考 hema213 `SSD1619_Dump_LUT`），记录 OTP LUT 内容备查。

### Phase B — 新增 IC 与型号（打通"能被选中"）
- [ ] **B1** ⬜ `EPD/EPD_driver.h`：`epd_drv_ic_t` 追加 `DRV_IC_SSD1608 = 0x22`。
- [ ] **B2** ⬜ `EPD/EPD_driver.h`：`epd_model_id_t` 追加 `SSD1608_290_BW = 0x12`（保持 "Do not change the existing IDs!" 注释语义）。
- [ ] **B3** ⬜ `EPD/SSD16xx.c`：新增 `const epd_model_t epd_ssd1608_290_bw = {SSD1608_290_BW, COLOR_BW, &epd_drv_ssd16xx, DRV_IC_SSD1608, 128, 296};`。
- [ ] **B4** ⬜ `EPD/EPD_driver.c`：`extern` + 加入 `epd_models[]`（防止静默回落到 `epd_models[0]`）。
- [ ] **B5** ⬜ `html/index.html`：追加 `value="12"` 选项；`setDriver()` 能正常下发 `0x12`。
- [ ] **B6** ⬜ CI 构建通过（`make -f Makefile.nRF52`），无新增源文件、无需改 Makefile/Keil。

### Phase C — 全刷通路（先把黑白画面刷对）
- [ ] **C1** ⬜ `SSD16xx_Init` 增加 `DRV_IC_SSD1608` 分支：`EPD_Reset(true,10)` + `SW_RESET(0x12)` + waitBusy(200) + `_InitDisplay()`（`0x01/0x0c/0x2c/0x3a/0x3b`）+ `setWindow(0,0,W,H)`；不加 `0x21`、不改 SSD1619/SSD1677 分支。
- [ ] **C2** ⬜ 新增 `SSD1608_InitFull()`：`_InitDisplay()` + `0x32` full LUT + `_PowerOn(0xc0)`；`SSD1608_InitPart()`：同序 + part LUT。
- [ ] **C3** ⬜ `SSD1608_Refresh()`：`0x22 0xc4` + `0x20` + `waitBusy(1600)` + `0xff`，末尾**重设窗口**（`// DO NOT REMOVE!`）。
- [ ] **C4** ⬜ `SSD1608_WriteImage()`：BW 只写 RAM1（`0x24`），窗口对齐到 8；**不要**沿用双平面写法（`0x26` 在 IL3820 上是"上一帧"）。
- [ ] **C5** ⬜ 上板：图片模式推送测试图（全黑/全白/棋盘/边框），确认 128×296 无错位、无镜像、无偏移。
- [ ] **C6** ⬜ 上板：清屏 `EPD_CMD_CLEAR` 正常；`sleep()` 后电流达标。

### Phase D — 局部刷新通路（驱动层）
- [ ] **D1** ⬜ `epd_driver_t` 追加 `refresh_partial(epd,x,y,w,h)`；确认所有既有驱动的指定初始化器仍编译通过（自动为 `NULL`）。
- [ ] **D2** ⬜ `SSD1608_RefreshPartial(x,y,w,h)`：**先按旋转把逻辑窗口换算成原生 128×296 坐标** → 裁剪 → `x/w` 对齐 8 → `if(!partial_mode) InitPart()` → `setWindow(...)` → `0x22 0x04` + `0x20` + `waitBusy(420)` + `0xff` → 重设窗口。
- [ ] **D3** ⬜ 维护 `_using_partial_mode` 状态（`_Init_Full` 清、`_Init_Part` 置、`_PowerOff`/`sleep` 清）；全刷前若处于局刷模式先 `_Init_Full()`。
- [ ] **D4** ⬜ `GFX_begin_window()` 实现（§3.5），`GFX_end`/`GFX_nextPage` 行为核对（单页时 `dest_ys = py`）。
- [ ] **D5** ⬜ `DrawGUIWindow()` 实现（复用 `DrawGUI` 的绘制主体，只换窗口与缓冲尺寸）。
- [ ] **D6** ⬜ `DrawClock290Landscape()` 实现（§3.6 横屏 296×128 布局，`cS=4`，坐标全宏化）。
- [ ] **D7** ⬜ 上板：连续 30 次局刷同一窗口，记录残影程度；确认第 10 次全刷后完全消失。
- [ ] **D8** ⬜ **旋转分页核对（防堆溢出）**：`DrawGUI` 的 `ph` 用 `data->width / 8`；旋转后必须是旋转后的宽 296（⇒ 37 B/行、`ph=207`），若仍按 128 算出 16 B/行会越界写 7.6 KB 之外。方案：`GFX_begin` 后按 `gfx->_width` 重算 `ph` 再分配，或让 `data.width/height` 在 `DrawGUI` 内先旋转。

### Phase E — 时钟调度（"分钟局刷 / 10 分钟全刷"）
- [ ] **E1** ⬜ 新增 `epd_model_t* epd_get_model(epd_model_id_t id)`（只查表不 init），避免每分钟 `epd_init()` 触发 Reset。
- [ ] **E2** ⬜ `EPD_service.c`：拆分出 `epd_clock_enter()`（GPIO 常驻 + 冷启动 + 首次全刷）与 `epd_clock_tick(timestamp, bool full)`。
- [ ] **E3** ⬜ `ble_epd_on_timer()`：`MODE_CLOCK` 分支改为
  `ts % 60 == 0` → 局刷；`ts % 600 == 0` → 全刷。事件里带 `full/partial` 标志（`epd_gui_update_event_t` 扩一字节，`SCHED_MAX_EVENT_DATA_SIZE` 随之更新）。
- [ ] **E4** ⬜ 退出路径：切换模式 / BLE 断开 / 进入图片模式 → `sleep()` + `delay(200)` + `EPD_GPIO_Uninit()`，状态复位（避免下次连接时句柄/引脚错乱，参照 `on_disconnect` 现有逻辑）。
- [ ] **E5** ⬜ 温度降级（§3.7）：`DRV_IC_SSD1608` 跳过 `read_temp`，UI 不出现乱码/负值。
- [ ] **E6** ⬜ `static.yml`/构建无关；确认 `SCHED_QUEUE_SIZE 10` 在"每秒定时 + 分钟事件"下不溢出（`app_sched_event_put` 返回值**必须**检查，现有代码未检查）。
- [ ] **E7** ⬜ 上板：连续运行 2 小时，观察每分钟是否只刷一次、整 10 分是否全刷、无看门狗复位（`== RESET REASON ==` 不应出现 DOG）。

### Phase F — 上位机与文档
- [ ] **F1** ⬜ `html/js/main.js:165`：改写时钟模式警告文案（局刷已可用）。
- [ ] **F2** ⬜ `docs/devices.md` / `README` 补 2.9" SSD1608 条目（引脚、分辨率、局刷能力）。
- [ ] **F3** ⬜ `EPD/AGENTS.md` / `GUI/AGENTS.md` 补"局刷入口 `refresh_partial`"与"时钟保温路径"两条约定。

### Phase G — 回归（DoD）
- [ ] **G1** ⬜ 时钟模式（横屏）：整屏无错位，年月日/星期/农历/温度/节气齐全；文字方向正确（不是倒的/侧躺）。
- [ ] **G2** ⬜ 局刷：分钟变化清晰，10 分钟内残影可接受，第 10 分钟全刷后干净。
- [ ] **G3** ⬜ 回归：图片模式、清屏、日历模式、OTA、休眠唤醒、BLE 重连均正常。
- [ ] **G4** ⬜ 其他屏未受影响：4.2"、5.83"、7.5" 至少各刷一次（`refresh_partial == NULL` 回落全刷、rotation 仍为 0）。
- [ ] **G5** ⬜ `_build/*.map` 复核：横屏全屏缓冲 `37×207 = 7659 B` / 局刷窗口 ~1.6 KB + 栈 2048 B，24K RAM 不溢出。

---

## 5. 进度跟踪

| 任务 | 内容 | 状态 | 备注 / 结论 |
|---|---|---|---|
| A1 | 抄录 GxEPD2_290 参考 | ⬜ | §2.2 已成型 |
| A2 | 接线/BS/BUSY 极性确认 | ⬜ | SSD16xx BUSY 为高=忙 |
| A3 | 方向/分辨率确认 | ⬜ | 原生 128×296，GUI 旋转成横屏 296×128 |
| A4 | OTP LUT 回读留档 | ⬜ | 可选 |
| B1 | `DRV_IC_SSD1608=0x22` | ⬜ | |
| B2 | `SSD1608_290_BW=0x12` | ⬜ | 追加，不改旧 ID |
| B3 | 型号常量 | ⬜ | |
| B4 | `epd_models[]` 注册 | ⬜ | 防回落陷阱 |
| B5 | html 驱动选项 | ⬜ | `value="12"` |
| B6 | CI 构建通过 | ⬜ | 不改 Makefile |
| C1 | Init 分支 | ⬜ | 不影响 SSD1619/1677 |
| C2 | InitFull / InitPart | ⬜ | LUT 0x32 |
| C3 | 全刷 `0xc4` | ⬜ | 1600 ms |
| C4 | 写 RAM1 | ⬜ | 不写 `0x26` |
| C5 | 上板画面验证 | ⬜ | |
| C6 | 清屏/休眠 | ⬜ | |
| D1 | `refresh_partial` 入口 | ⬜ | NULL=不支持 |
| D2 | 局刷 `0x04` | ⬜ | 420 ms |
| D3 | `_using_partial_mode` | ⬜ | |
| D4 | `GFX_begin_window` | ⬜ | |
| D5 | `DrawGUIWindow` | ⬜ | |
| D6 | `DrawClock290Landscape` | ⬜ | 横屏 296×128 专用布局 |
| D7 | 残影实验 | ⬜ | 30 次局刷 |
| D8 | 旋转分页核对 | ⬜ | 防 `ph` 按 128 算导致堆溢出 |
| E1 | `epd_get_model` | ⬜ | 不 reset |
| E2 | `epd_clock_enter/tick` | ⬜ | 保温 |
| E3 | `%60 / %600` 调度 | ⬜ | 事件带 full 标志 |
| E4 | 退出清理 | ⬜ | 模式切换/断连 |
| E5 | 温度降级 | ⬜ | IL3820 无温感 |
| E6 | 调度队列检查 | ⬜ | 检查返回值 |
| E7 | 2 小时长跑 | ⬜ | 无 DOG |
| F1 | 主线提示文案 | ⬜ | `main.js:165` |
| F2 | 文档 | ⬜ | |
| F3 | AGENTS.md 约定 | ⬜ | |
| G1 | 时钟整屏回归 | ⬜ | |
| G2 | 局刷/残影回归 | ⬜ | |
| G3 | 其他模式回归 | ⬜ | |
| G4 | 其他屏回归 | ⬜ | NULL 回落 |
| G5 | 内存复核 | ⬜ | |

**总体进度：0 / 39 任务完成**

---

## 6. 验证方法速查

- **是否真的在局刷**：串口/RTT 打点（局刷 `420 ms` 级耗时 vs 全刷 `1600 ms`），或用示波器看 BUSY 低电平持续时间；肉眼可见"只有分钟数字闪一下"。
- **10 分钟全刷**：分钟为 `00/10/20/30/40/50` 时整屏闪一次（全刷有黑/白翻转），其余分钟仅局部闪动。
- **残影**：局刷 9 次后看旧数字残留灰度；第 10 次全刷后应完全干净。
- **是否回落错屏**：若显示成 400×300 的分页残影或布局错乱，先检查 `epd_models[]` 是否漏注册（`epd_init` 静默回落）。
- **是否被 OTA/断连打断**：`== RESET REASON: %d ==` 日志中 DOG 位应为 0。
- **内存**：`_build/*.map` 看 `.bss`/heap 使用；横屏单页缓冲 `37×207 = 7659 B`，堆仅剩约 530 B，任何新增静态大数组都要复查。
- **方向**：文字若侧躺 90° 说明 `rotation` 与实体面板不匹配（`90` ↔ `270` 互换）；若上下颠倒说明 `GFX_drawPixel` 的 `x = WIDTH - x - 1` 与面板扫描方向相反。

---

## 7. 涉及文件清单

| 文件 | 作用 | 改动 |
|---|---|---|
| `EPD/EPD_driver.h` | IC 枚举、型号枚举、`epd_driver_t` | **改**：`DRV_IC_SSD1608=0x22`、`SSD1608_290_BW=0x12`、`refresh_partial` 成员 |
| `EPD/SSD16xx.c` | SSD16xx 族驱动 | **改**：新增 SSD1608 分支（init/initFull/initPart/refresh/refreshPartial/writeImage 分派）、型号常量 |
| `EPD/EPD_driver.c` | 型号表、SPI 原语 | **改**：`extern` + `epd_models[]` 注册；可选 `epd_get_model()` |
| `EPD/EPD_service.c` | 调度与 GUI 刷新入口 | **改**：时钟保温路径、`%60/%600` 拆分、退出清理 |
| `EPD/EPD_service.h` | 事件结构、版本号 | **改**：事件加 `full` 标志；视情况 bump `APP_VERSION` |
| `GUI/Adafruit_GFX.c/.h` | 分页与裁剪 | **改**：新增 `GFX_begin_window()` |
| `GUI/GUI.c/.h` | 布局 | **改**：`GFX_ROTATE_90` 分支、`DrawGUIWindow()`、`DrawClock290Landscape()`；不动 `large_layout` 语义 |
| `html/index.html` | 驱动下拉框 | **改**：`<option value="12">` |
| `html/js/main.js` | 上位机逻辑 | **改**：时钟提示文案（`canvasSizes` 已有条目，不改） |
| `docs/devices.md`、`README.md` | 文档 | **改**：新增 2.9" 条目 |
| `Makefile.nRF52` | 构建 | **不改**（SSD1608 复用 `EPD/SSD16xx.c`） |

---

## 8. 约束与提交规范（必须遵守）

- **不在本机编译、不装依赖**：改完由 CI（GitHub Actions `build.yml`，`workflow_dispatch` 触发）或另一台 build 机器 `make -f Makefile.nRF52` 出 hex。
- **`build.yml` 的 `workflow_dispatch` 触发是用户特意设置的，不要加回 push 触发**；emulator 构建段保持注释状态。
- **改代码 / 提交前先与用户确认**；每次只推进一个 Phase，逐项勾选本文件进度。
- 本文件与 `PLAN.md` 均**留在仓库外**，不提交 GitHub；`.vscode/` 不提交。
- 硬件相关结论（LUT/时序/极性）必须**上板实测**后再标 ✅，不能只凭参考实现推断。
- 建议提交信息：
  - `feat(epd): 新增 SSD1608 2.9" 128x296 驱动与型号 0x12`
  - `feat(epd): 支持局部刷新，时钟模式分钟局刷 + 每 10 分钟全刷`
  - `feat(html): 支持 2.9 寸 SSD1608(0x12) 并更新时钟模式提示`
