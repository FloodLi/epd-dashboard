# 5.83" 三色 UC8179 (648×480 BWR) 显示问题 — 修复计划

> 仓库：`FloodLi/EPD-nRF5-selfuse`（fork 自 `tsl0922/EPD-nRF5`）
> 分支：`dev`
> 关联计划：[PLAN.md](./PLAN.md) 的 **Phase 2 — P1 5.83" UC8179 648×480**
> 硬件：nRF52811 + UC8179 5.83" 648×480 黑白红（BWR）三色墨水屏，型号 ID `0x10`（`epd_uc8179_583_bwr`）
> 计划创建日期：2026-12-14
> 存放位置：**仓库外**（`epd-dashboard/Doc/PLAN-UC8179-583-display-fix.md`），不提交到 GitHub
> 约束：**不在本机编译 / 不装依赖**（编译在 CI 或另一台 build 机器）；改代码 / 提交前先与用户确认

---

## 1. 问题现象（真机）

| 场景 | 结果 |
|---|---|
| **日历模式** | 只有屏幕上部约 **10 cm** 正常显示，下部整块**空白** |
| 时钟模式 | （同属分页渲染路径，大概率同样只显示上部，待确认） |
| **清屏**（`EPD_CMD_CLEAR`） | **正常**，整屏可清 |
| **图片显示**（`EPD_CMD_WRITE_IMAGE`） | **正常**，可控制**每一个像素** |

> 关键判断：清屏与图片都能覆盖全屏、控制每个像素 ⇒ 面板本身、物理方向、480 行全高寻址、两片 RAM（DTM1/DTM2）、整屏 DRF 刷新、坐标系统 **全部正常**。问题被**限定在"日历/时钟特有的那条写入路径"**。

---

## 2. 代码分析结论（已核对，2026-12-14）

### 2.1 渲染 / 刷新调用链

```
时钟秒定时器 main.c:clock_timer_timeout_handler (m_timestamp++)
  → ble_epd_on_timer(EPD_service.c:431)
    → 条件命中 → app_sched_event_put(epd_gui_update)
      → epd_gui_update (EPD_service.c:55)
          EPD_GPIO_Init / epd_init → UC81xx_Init
          DrawGUI(data, drv->write_image, epd)        // 分页渲染
          drv->refresh()  → UC81xx_Refresh            // 整屏 DRF
          drv->sleep() → delay(200) → EPD_GPIO_Uninit
```

### 2.2 DrawGUI 分页参数（648×480 三色）

- `ph = (__HEAP_SIZE - 512) / (width/8) = (8192-512)/81 = 94`  （GUI.c:427）
- `color==2`（三色）→ `GFX_begin_3c(..., 94)`（Adafruit_GFX.c:106）
  - `page_height = 94 / 2 = 47`
  - 缓冲：`malloc(81 × 94 = 7614)` 字节；黑平面 @0，彩色平面 @`buffer + 81×47 = 3807`
  - `total_pages = ceil(480/47) = 11`（前 10 页各 47 行 + 末页 10 行）
- 每页：`fillScreen(WHITE)` → `DrawCalendar/DrawClock` → `GFX_nextPage(callback=write_image)`，回调 y = 0,47,94,…,470

### 2.3 两条写入路径的**本质差异**（问题根源）

| | 清屏 / 图片（**正常**） | 日历 / 时钟（**异常**） |
|---|---|---|
| 入口 | `UC81xx_Clear` / `UC81xx_WriteRam` | `UC8176_WriteImage`（默认分支） |
| 窗口 | **一次**整屏 `PTL(0,0,648,480)` | **每页一次** `PTL` 局部窗口（共 11 段，y 非 8 对齐） |
| **0x91/0x92** | **从不使用** | **每页 `PTIN(0x91)` … `PTOUT(0x92)` 包裹**（全工程唯一发这两个命令的地方） |
| 数据写法 | `EPD_FillRAM`/`EPD_WriteData` **连续大块**（128B/≤255B） | `EPD_WriteByte` **逐字节**（每帧 2×81×480 ≈ 77,760 次单字节事务） |
| 刷新 | 整屏 DRF | 整屏 DRF |

> 全工程 grep 确认：`0x91/0x92(PTIN/PTOUT)` **只在** `UC8176_WriteImage` / `UC8159_WriteImage` 中出现；清屏与图片路径完全不碰它们。

### 2.4 根因排序（按可信度）

1. **【首要嫌疑】逐页 `PTIN(0x91)/PTOUT(0x92)` 的局部进出模式在 UC8179 上不可靠。**
   每帧连续 11 次"进入局部→设窗口→写→退出局部"，中间夹 PTL 窗口切换，控制器很可能只把前若干页真正提交进 image RAM，后续页丢失 ⇒ 只显示上部。
   对照参考实现 **GxEPD2 `GxEPD2_583_T8`**：分页时**只发 `PTL(0x90)` 定窗口 + 写 DTMx，不做 0x91/0x92 包裹**，全部写完再整屏 DRF —— 与本工程清屏/图片的做法一致。
2. **【次要】Y 方向窗口未按 8 对齐 + 末页仅 10 行。**
   `UC81xx_SetWindow` 只对 X 做 `&0xFFF8`；各页 y = 47/94/…/470 均非 8 的倍数，`ye = y+h-1` 原样下发。多段小窗口 + 未对齐，可能加剧错位。
3. **【次要】缺少 GxEPD2 式三色 partial 初始化。**
   `UC81xx_Init` 的三色 default 分支只发 `PSR=0x0F` + `CDI=0x77`，**无 TRES(0x61)、无 VCOM_DC(0x82)、无 partial LUT(0x20~0x25)、无 partial CDI(0x39)、无初始写屏**。整屏刷新够用，分页局部写入未必够。

### 2.5 已排除的原因（避免走弯路）

- **看门狗复位**：本工程用 legacy `nrf_drv_wdt`，经 `SDK/.../legacy/apply_old_config.h` 由 `WDT_CONFIG_*` 覆盖 NRFX 默认值 ⇒ 实际 **behaviour 0（SLEEP/HALT 暂停）、reload = 60000 ms（60 s）**，**不是** 2000 ms。一次渲染 ~2.5 s ≪ 60 s，**不会**中途被 WDT 复位。（上板可用启动日志 `== RESET REASON: %d ==`（main.c:698）复核：正常刷新不应出现 DOG。）
- **GUI 布局问题**：大屏布局 `DrawMonthDays` 圆圈可铺到 y≈453，本就该占满 480 行；下半不是"没画"。
- **堆内存不足**：三色缓冲 `81×94 = 7614 B`，8192 堆可容纳，且已能画出上半 ⇒ 分配成功。
- **PTL 第 9 参数 0x00 vs 0x01**：GxEPD2 583_T8 同样发 0x00，非差异点。
- **无法改用"整屏缓冲一次写"来绕过**：648×480 三色整幅需 2×81×480 = 38,880 B ≫ 8 KB 堆 ⇒ **必须保留分页**，只能在分页写入路径上修。

---

## 3. 修复任务清单（Tasks）

> 状态图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞
> 所有编译/烧录在 **CI 或另一台 build 机器**执行；本机只改代码、不 build。

### Phase A — 复现与取证（先建立可信基线）
- [ ] **A1** ⬜ 上板复现：日历模式确认"只显示上部约 10 cm、下部空白"可稳定重现；记录屏幕型号/引脚/固件版本。
- [ ] **A2** ⬜ 抓启动日志 `== RESET REASON: %d ==`，确认正常图形刷新过程中**无 DOG 复位**（排除 WDT 假设）。
- [ ] **A3** ⬜ 对比实验：同一块屏用**图片模式**推一张**上半黑 / 下半黑 / 全黑**的图，确认图片路径能覆盖下半 ⇒ 再次确认问题只在 GUI 分页路径。
- [ ] **A4** ⬜ 记录一次完整 GUI 刷新耗时（秒表/日志），作为后续回归对照。

### Phase B — 最小修复：去掉逐页 PTIN/PTOUT（首要尝试）
- [ ] **B1** ⬜ 修改 `EPD/UC81xx.c` 的 `UC8176_WriteImage`：**删除 `EPD_WriteCmd(UC81xx_PTIN)` 与 `EPD_WriteCmd(UC81xx_PTOUT)`**，保留"每页 `PTL` 定窗口 + 写 DTM1/DTM2"，全部页写完由 `UC81xx_Refresh` 整屏 DRF。
  - 预期：下部恢复正常 ⇒ 证实 0x91/0x92 分页是根因。
- [ ] **B2** ⬜ CI / build 机器编译出 hex，烧录上板验证日历模式整屏显示。
- [ ] **B3** ⬜ 验证时钟模式同步恢复（同一分页路径）。

### Phase C — 稳健性：窗口对齐 & 末页处理（若 B 后仍有余留问题）
- [ ] **C1** ⬜ 将页高对齐到 8 的倍数（如把 `page_height` 调成 48 或把 `GFX_begin_3c` 的折半逻辑改为按 8 对齐），使各页 y 为 8 的倍数，消除 Y 未对齐因素。
- [ ] **C2** ⬜ 校验末页（10 行）窗口与数据长度：`h`/`ye` 计算、字节数 `w/8*h` 是否与实际下发的数据量一致，避免尾部越界/欠写。
- [ ] **C3** ⬜ 复核 `UC81xx_SetWindow` 的 `xe=(x+w-1)|0x0007`：全宽时 x=0,w=648 ⇒ xe=647 正确；确认分页时窗口不越出 648×480。

### Phase D — 可选：补齐三色 partial 初始化 / 性能（如需）
- [ ] **D1** ⬜ 参照 GxEPD2 `GxEPD2_583_T8`，评估是否需补 `TRES(0x61)`、`VCOM_DC(0x82)`、partial LUT（0x20~0x25）、partial 用 `CDI(0x39)` 等；仅在 B/C 不足时启用。
- [ ] **D2** ⬜ 性能优化：将 `UC8176_WriteImage` 的**逐字节 `EPD_WriteByte`** 改为按行/块 `EPD_WriteData`（把当前页 81×h 数据用整行 `EPD_WriteData(buf, 81)` 或分块发送），把 ~77,760 次单字节事务降为 ~960 次，显著缩短渲染时间。
  - 注意：需临时行缓冲（81 B/行）或直接以 `black/color` 平面按行跨度发送；**不要**新增超过堆余量的整帧缓冲。

### Phase E — 回归验证（DoD）
- [ ] **E1** ⬜ 日历模式：整屏无空白、无错位、无花屏（月视图 5/6 行、含当天红圈、农历、节日标记都正常）。
- [ ] **E2** ⬜ 时钟模式：整屏正常，时间/日期/农历/温度/SSID/节气齐全。
- [ ] **E3** ⬜ 三色正确（黑白红分明，无红黑反色）。
- [ ] **E4** ⬜ 清屏、图片、休眠/唤醒、OTA 升级均无回归。
- [ ] **E5** ⬜ 内存占用复核：`_build/*.map` 看静态/堆占用，确认无溢出（24K RAM 限制）。

---

## 4. 进度跟踪

| 任务 | 内容 | 状态 | 备注 / 结论 |
|---|---|---|---|
| A1 | 上板复现日历"只显示上部" | ⬜ | |
| A2 | 启动日志确认无 DOG 复位 | ⬜ | 预期通过 |
| A3 | 图片模式验证下半可显示 | ⬜ | 预期通过 |
| A4 | 记录单次渲染耗时 | ⬜ | |
| B1 | GUI 分页去 PTIN/PTOUT，改整屏流式写入（无 PTL/PTIN/PTOUT） | ✅ | 2026-12-19 第二轮：见 `EPD_service.c` 两遍渲染 + `UC81xx_Refresh` 去 PTL；待上机验证黑度 |
| B2 | 编译烧录验证日历 | ⬜ | |
| B3 | 验证时钟 | ⬜ | |
| C1 | 页高按 8 对齐 | ⬜ | 视 B 结果 |
| C2 | 末页窗口/数据长度校验 | ⬜ | |
| C3 | SetWindow 边界复核 | ⬜ | |
| D1 | 补三色 partial init（可选） | ⬜ | 视 B/C 结果 |
| D2 | 逐字节改块发送（提速） | ⬜ | 性能优化 |
| E1 | 日历整屏回归 | ⬜ | |
| E2 | 时钟整屏回归 | ⬜ | |
| E3 | 三色正确性 | ⬜ | |
| E4 | 清屏/图片/休眠/OTA 回归 | ⬜ | |
| E5 | 内存占用复核 | ⬜ | |

**追加（2026-12-19，固件已改、待 CI 构建 + 上机验证）**：
- `UC81xx_Init()` 新增 `DRV_IC_UC8179` 独立分支，按官方 V2（Waveshare 5.83" e-Paper (B) V2）初始化：
  `PWR=07 07 3F 3F` → `PON`/等 BUSY → `PSR`（BWR `0F` / BW `1F`）→ `TRES` → `0x15=00` → `CDI` → `TCON=22`；并在 `EPD_driver.h` 增加 `UC81xx_DUSPI = 0x15`。此前 UC8179 走 default 只发 `PSR` 与单字节 `CDI=77`，缺驱动电压/分辨率/时序配置。
- **颜色反相修复（同批，IMG_6980 全红问题）**：V2 的 `CDI(0x50)` 首字节含 DDX[1:0] 数据极性，BWR 用 `0x11` 时 DDX=01 → 红面 DTM2 **高有效**（0=无红、1=红）；而本固件/BLE 协议的红面缓冲沿用旧语义（0=红、1=无红；Worker `planesToRgba` 白 `black=1,red=1`、黑 `black=0,red=1`、红 `black=0,red=0`），导致红面整体取反（白→红、红→白、黑不变；清屏 DTM2 填 `0xFF` 变全红，全黑测试红面 `0xFF` 也变全红）。
  修复：保持官方 CDI（BWR `0x11 0x07`；BW 改用 KW 模式 `0x21 0x07`，数据 1=白），在写入红面 DTM2 的所有路径对 UC8179 BWR 做按位取反——
  - `UC81xx_Clear()`：DTM2 填 `0x00`（其余 IC/模式仍 `0xFF`）；
  - `UC8176_WriteImage()`：BWR 红面字节取反（NULL 仍按 `0xFF` → 取反为 `0x00`）；
  - `UC81xx_WriteRam()`：UC8179 BWR 且 `!black` 时用新增 `UC81xx_WriteDataInvert()` 分块取反后写出。
  黑面、BW 模式及其它 IC（UC8159/UC8176/JD79665/JD79668 等）路径不变。参考：Waveshare 官方 V2 `EPD_5in83b_V2.c` 对红面 `~ryimage` 发送、Clear 向 DTM2 写 `0x00`。
- 同批按 `PLAN-UC8179-583-disconnect-contrast.md` 方案 C 修改 `EPD_GPIO_Uninit()`：UC8179 断连/刷新尾部**保持 EN 供电**（DSLP + 引脚静态空闲电平），替代已证实无效的方案 A。
- 两项均不改型号 ID、BLE 协议与模板；上机后回归 §3 Phase E（整屏日历/时钟、三色、清屏、图片、休眠、OTA）。

**追加（2026-12-19 第二轮，对照参考驱动 linchbeta/inkboard `epd_driver_uc8179.cpp`，待 CI 构建 + 真机验证）**：
- 现象：红面极性修好后仍“黑字偏灰、不够黑”；断连后进一步变灰。
- 对照结论（与参考驱动的差异）：
  1. 参考驱动整屏写显存是**纯 DTM1(0x10) / DTM2(0x13) 顺序流式写入**，全程不发 `PTIN(0x91)/PTL(0x90)/PTOUT(0x92)`，刷新也不在 DRF 前发 `PTL`；本固件 GUI（日历/时钟）走 `UC8176_WriteImage`，每页 `PTIN → PTL 局部窗口 → DTM1/DTM2 → PTOUT`，且 `UC81xx_Refresh` 在 DRF 前又发一次 `PTL(0x90)`。`PTL` 属于 PTIN/PTOUT 局部窗口上下文，在正常模式下发它会让刷新按局部模式/受限窗口执行，波形驱动不足 → 黑度偏灰；之后 POF/DSLP 输出浮空，未充分翻转的像素继续弛豫 → 断连后更灰。
  2. 参考驱动刷新时序为 `PON → DRF → delay → wait BUSY`（其后可 POF；本固件为进一步保证断连无影响，刷新后保持 PON 不 POF）。
- 本轮修改：
  - `EPD/UC81xx.c`：
    - `UC81xx_Init()` 的 UC8179 分支去掉末尾 `UC81xx_SetWindow()`（不再发 PTL）；注册仍为 Waveshare V2 官方值（`PWR 07 07 3F 3F`、`PON`、`PSR 0F/1F`、`TRES`、`0x15=00`、`CDI 11 07 (BWR) / 21 07 (BW)`、`TCON 22`），红面取反语义保留。
    - `UC81xx_Refresh()` 增加 UC8179 分支：`PON → DRF → delay(100) → wait BUSY(UINT16_MAX)`，**不发 PTL、不发 POF**（保持 PON 输出/VCOM 激活）；其它 IC 仍走原 `SetWindow → DRF` 逻辑。
    - `UC81xx_WriteRam()` 去掉对 UC8179 的 `SetWindow`（首块只发 DTM1/DTM2 命令）；其它 UC81xx 维持原行为。红面 `UC81xx_WriteDataInvert()` 保留。
    - `UC81xx_PowerOn/PowerOff` 等待 BUSY 超时 200 → 500（与参考一致，实际 BUSY 释放即退出，不增加正常耗时）。
  - `EPD/EPD_service.c`：
    - 新增 `gui_plane_t` + `epd_gui_plane_write()`：GUI 分页回调改为**整屏连续流式写**（每块 ≤64 B 调 `write_ram`，`begin` 只在首块为真），无 PTIN/PTL/PTOUT/窗口命令。
    - `epd_gui_update()` 对 UC8179 改为两遍渲染：第一遍 `DrawGUI` 把黑面整屏写入 DTM1；三色时第二遍 `DrawGUI` 把彩面整屏写入 DTM2（全屏两平面 77,760 B 超出 nRF52811 RAM，只能重绘换连续写入）；之后 `refresh`。UC8179 不调用 `sleep()`（保持 PON），其它 IC 不变。
    - `on_disconnect()`：UC8179 跳过 `sleep()`（不发 POF/DSLP、不改控制线），只保留 `EPD_GPIO_Uninit()` 的静态空闲电平与 EN 保持高；断连/重连不再改变面板状态。其它 IC 仍 `sleep()`。
- 代价/说明：UC8179 刷新后保持 PON（非 POF/DSLP）待机电流高于 DSLP（约 0.5 µA）；CLOCK 模式每分钟刷新、日历零点刷新时 GUI 渲染需两遍（时间约翻倍，WDT 60 s 足够）。显式 `SLEEP(0x06)` 仍执行 `POF → DSLP`。若后续验证 POF/DSLP 不再发灰，可再把 POF 加回 Refresh 尾部以降低待机功耗。

**总体进度：B1 已以“GUI 走整屏流式写入（无 PTIN/PTL/PTOUT）”方式完成，其余 16 项待上机验证**

---

## 5. 验证方法速查

- **判断是否修好**：日历模式下屏幕**下半部分**出现完整月份内容（不是空白），且上半不变形。
- **取日志**：串口/RTT 看 `== RESET REASON: %d ==`（0 = 正常上电/引脚复位；DOG 位会被 main.c 特判强制进 MODE_CALENDAR）。
- **对照实验**：图片模式推"下半黑"，若图片能显示下半而日历不能 ⇒ 差异确在 GUI 分页路径。
- **耗时**：日志加时间戳或秒表测一次完整 `epd_gui_update`。

---

## 6. 涉及文件清单

| 文件 | 作用 | 可能改动 |
|---|---|---|
| `EPD/UC81xx.c` | UC8179 驱动；`UC8176_WriteImage` 分页写、`UC81xx_Init`、`UC81xx_Refresh`、`UC81xx_SetWindow` | **主要**（B/C/D1） |
| `GUI/Adafruit_GFX.c` | `GFX_begin_3c`（page_height 折半）、`GFX_nextPage`、`GFX_drawPixel` | 可能（C1 对齐） |
| `GUI/GUI.c` | `DrawGUI` 分页循环、`DrawCalendar`/`DrawClock` 布局 | 一般不改（确认布局非因） |
| `EPD/EPD_service.c` | `epd_gui_update` 调度、`ble_epd_on_timer` | 一般不改 |
| `EPD/EPD_driver.c/.h` | SPI 原语 `EPD_WriteByte/WriteData/FillRAM`、`EPD_WaitBusy`、`EPD_Write` 宏 | 可能（D2 块发送） |
| `main.c` | 定时器、`app_feed_wdt`、`main()` 复位原因与 WDT 初始化 | 只读（A2 取证） |

参考实现：`ZinggJM/GxEPD2` 的 `GxEPD2_583_T8`（waveshare 5.83" 三色 UC8179）init/LUT/写屏与"分页不包裹 0x91/0x92"的做法。

---

## 7. 约束与提交规范（必须遵守）

- **不在本机编译、不装依赖**：改完代码由 CI（GitHub Actions）或另一台 build 机器 `make -f Makefile.nRF52` 出 hex。
- **改代码 / 提交前先与用户确认**；每次只做一个 Phase，逐项勾选本文件进度。
- 本文件与 `PLAN.md` 均**留在仓库外**，不提交 GitHub。
- 提交信息建议：`fix(epd): UC8179 5.83" 三色分页写入去除 PTIN/PTOUT，修复日历只显示上半屏`。
