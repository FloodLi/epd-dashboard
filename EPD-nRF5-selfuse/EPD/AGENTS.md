# EPD/ — 屏幕驱动与 BLE 命令层

本目录是固件的硬件抽象层：把「一块墨水屏 + 一个 SPI/GPIO 组合」抽象成可在运行时切换的型号，
并把 BLE 收到的命令翻译成驱动 IC 的时序操作。

上层（`main.c`）只调用 `ble_epd_init()` / `ble_epd_on_timer()` / `ble_epd_sleep_prepare()`；
本目录内部的调用方向是单向的：

```
BLE 写特征 ──► EPD_service.c (命令分发)
                    │
                    ├─► EPD_driver.c  (GPIO / SPI / ADC / 电源引脚)
                    ├─► UC81xx.c      (UC8159 / UC8176 / UC8179 / JD79668 / JD79665)
                    └─► SSD16xx.c     (SSD1619 / SSD1677)
EPD_config.c ──► FDS flash（唯一持久化）
GUI 回调 ──► epd->drv->write_image()（分页流式写入）
```

全局约定与红线见仓库根 `AGENTS.md`；本文件只讲本目录的细节。

---

## 1. 文件职责

| 文件 | 职责 | 不要在这里做的事 |
|---|---|---|
| `EPD_config.h` | `epd_config_t` 结构（13 字节）、`EPD_CONFIG_SIZE` | — |
| `EPD_config.c` | FDS 读写/擦除/空判断（file `0x0000`, key `0x0001`） | 加业务逻辑 |
| `EPD_driver.h` | UC81xx/SSD16xx 命令码枚举、`epd_model_t`/`epd_driver_t`、GPIO/SPI 原语、型号 ID | 引入 GUI 头文件 |
| `EPD_driver.c` | pinMode/SPI/ADC 实现、引脚全局态、`epd_models[]` 型号表、`epd_init()` | 写具体 IC 时序 |
| `UC81xx.c` | UC8159/UC8176/UC8179 与 JD79668/JD79665 的初始化、清屏、写图、刷新、休眠 | 处理 BLE 协议 |
| `SSD16xx.c` | SSD1619/SSD1677 同上 | 处理 BLE 协议 |
| `EPD_service.c` | GATT 服务、命令分发、RLE 解压、调度 GUI 刷新、notify 回包 | 直接操作 GPIO 寄存器 |
| `EPD_service.h` | 命令 opcode 枚举、服务结构、`BLE_EPD_DEF` 宏 | — |

---

## 2. 驱动函数表契约（`epd_driver_t`）

```c
typedef struct epd_driver {
    void (*init)(epd_model_t*);                                  // 复位 + 寄存器配置 + 上电
    void (*clear)(epd_model_t*, bool refresh);                    // 填白（可选立即刷新）
    void (*write_image)(epd_model_t*, uint8_t* black, uint8_t* color,
                        uint16_t x, uint16_t y, uint16_t w, uint16_t h);  // 分页回调（完整一块）
    void (*write_ram)(epd_model_t*, bool begin, bool black, uint8_t* data, uint8_t len); // 流式写入
    void (*refresh)(epd_model_t*);                                // 触发刷新并等 BUSY
    void (*sleep)(epd_model_t*);                                  // PowerOff + DeepSleep
    int8_t (*read_temp)(epd_model_t*);                            // 驱动 IC 片内温度
    bool (*read_busy)(epd_model_t*);                              // 读 BUSY 电平；目前无人调用，留作调试
} epd_driver_t;
```

两条写屏路径，用途不同，**不要混用**：

- **`write_image`**：GUI 分页渲染的出口。一页调一次，内部自行 `SetWindow` 并逐字节推 DTM/RAM。
  帧高由 `__HEAP_SIZE` 决定，所以必然是多页。
- **`write_ram`**：相框模式的出口（BLE `0x30`）。**依赖「流式顺序」**：第一块 `begin=true`
  时才设置窗口与起始命令，后续块只 `EPD_WriteData` 连续续写。任何一次丢块/乱序都会让整屏错位，
  而且**不会报错**。

`epd_init(id)` 会顺带调用 `drv->init()`（即一次真实复位+上电），所以 BLE 的 `0x01 INIT`
不只是切换型号，它会立刻动硬件。

---

## 3. 型号表与 ID 不变式

`epd_models[]`（`EPD_driver.c`）线性查表，**找不到时静默回退 `epd_models[0]`（UC8176 400x300 黑白）**
—— 这是最容易误判「驱动明明不对却能显示」的原因，调试新屏先确认 `epd->id` 是否真被选中。

| ID | 常量 | IC | 尺寸 | 颜色 |
|---|---|---|---|---|
| `0x01` | `UC8176_420_BW` | UC8176 | 400×300 | BW |
| `0x02` | `SSD1619_420_BWR` | SSD1619 | 400×300 | BWR |
| `0x03` | `UC8176_420_BWR` | UC8176 | 400×300 | BWR |
| `0x04` | `SSD1619_420_BW` | SSD1619 | 400×300 | BW |
| `0x05` | `JD79668_420_BWRY` | JD79668 | 400×300 | BWRY |
| `0x06` | `UC8179_750_BW` | UC8179 | 800×480 | BW |
| `0x07` | `UC8179_750_BWR` | UC8179 | 800×480 | BWR |
| `0x08` | `UC8159_750_LOW_BW` | UC8159 | 640×384 | BW |
| `0x09` | `UC8159_750_LOW_BWR` | UC8159 | 640×384 | BWR |
| `0x0a` | `SSD1677_750_HD_BW` | SSD1677 | 880×528 | BW |
| `0x0b` | `SSD1677_750_HD_BWR` | SSD1677 | 880×528 | BWR |
| `0x0c` | `JD79665_750_BWRY` | JD79665 | 800×480 | BWRY |
| `0x0d` | `JD79665_583_BWRY` | JD79665 | 648×480 | BWRY |
| `0x0e` | `UC8159_583_LOW_BWR` | UC8159 | 600×448 | BWR |
| `0x0f` | `UC8159_583_LOW_BW` | UC8159 | 600×448 | BW |
| `0x10` | `UC8179_583_BWR` | UC8179 | 648×480 | BWR |
| `0x11` | `UC8179_583_BW` | UC8179 | 648×480 | BW |

> 这些数字同时硬编码在 `html/index.html` 的 `<option value="0e">` 与已出厂设备的 FDS 配置里。
> **只能追加新 ID，不能改值、不能复用**。

新增一块屏的完整步骤见根 `AGENTS.md` §6。

---

## 4. GPIO / SPI 层要点

- **引脚全局态**：`EPD_MOSI_PIN` 等是 `static uint32_t`，由 `EPD_GPIO_Load(&config)` 从配置加载。
  默认值（5/8/9/10/11/12/13）只是占位，真正生效的是 `ble_epd_init()` 里的 `EPD_GPIO_Load`。
- **引用计数**：`EPD_GPIO_Init/Uninit` 用 `m_driver_refs` 计数，`Init`/`Uninit` **必须成对**。
  多调一次 `Init` 会让计数漂移，最终导致「断开连接后 GPIO 没真正释放、漏电」。
- **LED 低电平点亮**：`EPD_LED_ON()` 写 LOW。`EPD_WaitBusy()` 会拿 LED 当忙指示闪烁，
  结束后按调用前的电平恢复。别在忙等期间假设 LED 状态。
- **`EPD_SPI_Read` 会切换 MOSI 方向**：SPI 外设的 MISO 复用 MOSI 引脚，读写前用
  `nrf_spi_pins_set()` 重绑引脚方向。任何新的读操作都要走 `EPD_SPI_Read`，不要自己 `nrf_drv_spi_transfer`。
- **SPI 参数**：`NRF_DRV_SPI_DEFAULT_CONFIG` → 4 MHz / mode 0 / MSB first。墨水屏手册一般都能吃，
  但如果某块屏时序异常，先查这里。
- **电源/模式脚**：`BS`（DCDC 使能）拉低；`EN`（屏供电）拉高；`0xFF` 表示该脚不存在。
  - `EPD_GPIO_Init()`：配置为 `OUTPUT` 并拉高。
  - `EPD_GPIO_Uninit()` 断电策略（2026-12-19 方案 D，`EPD_KeepPanelPower()`）：
    - **UC8179 且有 EN**：**不切断 EN**（保持强高、面板 VDD 不掉电）。刷新后保持 PON 不 POF/DSLP，
      引脚固定在静态空闲电平避免漏电：`EN=HIGH`、`RST=HIGH`（拉低会复位）、`CS=HIGH`（未选中）、
      `DC=低`、`MOSI=低`、`SCLK=低`、`BS=低`（非 0xFF 时）、`BUSY/LED=DEFAULT`。
      实测拉低 EN 断电、POF/DSLP、或局部模式刷新都会导致黑度偏灰/断连后发灰（IMG_6979/IMG_6980）。
    - **其它驱动**（UC8159/UC8176/JD79665/JD79668/SSD16xx 等）或 UC8179 无 EN：有 EN 时先拉低 EN 断电、
      `nrf_delay_ms(2)` 后 `nrf_drv_spi_uninit()`，再释放控制线 `DEFAULT`，`EN` 保持 `OUTPUT` 低；无 EN 时维持
      旧顺序（先拉低 DC/CS/RST 再 `DEFAULT`）。
  - 断连/GUI 刷新尾部的休眠策略见 `EPD/EPD_service.c`：`on_disconnect()` 与 `epd_gui_update()` 对
    `DRV_IC_UC8179` **不调用 `sleep()`**（断连对面板零动作）；显式 `EPD_CMD_SLEEP(0x06)` 仍 `POF → DSLP`。
  - 当前生效型号由 `EPD_GPIO_Load()` / `epd_init()` 写入 `m_active_model`，供 `EPD_GPIO_Uninit()` 判定。
  - `pinMode(..., DEFAULT)` 对 `0xFF` 是非法引脚：`EPD_GPIO_Uninit()` 已对 `EN`/`BS`/`LED` 做 `!= 0xFF` 保护，
    新配置也不要把 `0xFF` 留给这些脚。

- **电压采集**：`EPD_ReadVoltage()` 用 SAADC 内部 VDD 通道，返回 `raw * 3600 / 1024`（10bit 满量程
  映射到 3.6V），单位 mV。换芯片时注意 SAADC（S112）与旧 ADC（nRF51）两条 `#if defined(S112)` 分支。

---

## 5. UC81xx vs SSD16xx 的关键差异

| 项 | UC81xx (`UC81xx.c`) | SSD16xx (`SSD16xx.c`) |
|---|---|---|
| BUSY 极性 | **低电平 = 忙** → `EPD_WaitBusy(false, ..)` | **高电平 = 忙** → `EPD_WaitBusy(true, ..)` |
| 复位 | `EPD_Reset(true, 50)` | `EPD_Reset(true, 10)` + `SW_RESET` 软复位 |
| 窗口命令 | `PTL(0x90)` / JD 系用 `0x83` | `RAM_XPOS/YPS` + `XCOUNT/YCOUNT`，先设 `ENTRY_MODE=0x03` |
| 刷新触发 | `DRF(0x12)`（BWRY 还要补 `0x00`） | `DISP_CTRL2(seq)` + `MASTER_ACTIVATE(0x20)` |
| 刷新后处理 | 无需重设窗口 | **必须重设窗口**（代码里标了 `DO NOT REMOVE!`） |
| 像素位深 | 1bpp（UC8176）/ 4bpp nibble（UC8159）/ 2bpp（JD79xxx） | 1bpp |
| 温度读取 | `TSC(0x40)` 后直接读一字节 | `Update(0xB1)` + `TSENSOR_READ(0x1B)` |
| 休眠 | `POF` → `DSLP(0x07) 0xA5` | `SLEEP_MODE(0x10) 0x01` |

UC8159 的 4bpp 打包在 `UC8159_SendPixel()`：每字节两个像素，`0x04`=红 `0x00`=黑 `0x03`=白。
前端 `convertUC8159()` 做的是同一件事 —— **两边必须同步改**，否则 UC8159 系列图会花。

**UC8179 初始化与写入（`DRV_IC_UC8179`，`UC81xx_Init()` 独立分支，2026-12-19；对照 `linchbeta/inkboard epd_driver_uc8179.cpp`）**：
按官方 V2 时序（Waveshare 5.83" e-Paper (B) V2）—— `PWR(0x01)=07 07 3F 3F` → `PON(0x04)` + 等 BUSY →
`PSR(0x00)`（BWR `0x0F` / BW `0x1F`）→ `TRES(0x61)`（按 `width/height` 大端）→
`DUSPI(0x15)=0x00` → `CDI(0x50)`（BWR `11 07` / BW `21 07`，**2 字节**）→ `TCON(0x60)=0x22`。
**不发 `PTL(0x90)`/`PTIN(0x91)`/`PTOUT(0x92)`**：`PTL` 只在 PTIN/PTOUT 局部窗口上下文里用，正常模式下发它会让
刷新按局部/受限窗口执行，黑像素驱动不足（黑字偏灰，尤其接 POF/DSLP 后更灰）。
- 整屏写显存：`UC81xx_WriteRam()` 首块只发 `DTM1(0x10)`/`DTM2(0x13)` 命令，随后连续 `EPD_WriteData`。
- 刷新：`UC81xx_Refresh()` 对 UC8179 走 `PON → DRF(0x12) → delay(100) → wait BUSY`，**不发 PTL、不发 POF**（保持 PON 输出/VCOM 激活）。
- GUI（日历/时钟）分页渲染：`EPD_service.c` 的 `epd_gui_update()` 对 UC8179 用 `epd_gui_plane_write()` 两遍
  `DrawGUI`：第一遍整屏黑面流式写 DTM1，三色第二遍整屏彩面流式写 DTM2（77,760 B 放不进 nRF52811 RAM，只能重绘）。
  不要退回“每页 PTIN/PTL/PTOUT + `UC8176_WriteImage`”旧路径。
- 休眠：仅显式 `SLEEP` 走 `POF(0x02) → delay(100) → DSLP(0x07 0xA5)`。

**UC8179 红面极性（关键，防止清屏/全红变白/全红）**：V2 的 `CDI` 首字节 DDX[1:0]=01 时，BWR 的
DTM2 高有效（`0=无红、1=红`）；而本固件/BLE 协议红面缓冲沿用旧语义（`0=红、1=无红`，Worker
`planesToRgba`：白 `black=1,red=1`、黑 `black=0,red=1`、红 `black=0,red=0`，`GFX_drawPixel` 同理）。
因此对 `DRV_IC_UC8179 && COLOR_BWR` 在写 DTM2 的所有路径按位取反：
`UC81xx_Clear()` 填 `0x00`；`UC8176_WriteImage()` 红面字节 `~v`（NULL 先按 `0xFF`）；
`UC81xx_WriteRam(!black)` 用 `UC81xx_WriteDataInvert()` 分块取反。黑面、BW（KW 模式 `CDI=21 07`，1=白）
及其它 IC 路径不动。不要直接改回 `CDI=0x77`（PSR 仍 0x0F）或去掉取反，否则会重现 IMG_6980 全红。

---

## 6. `EPD_service.c` 命令层要点

- **每个 case 先校验长度**（`if (length < n) return;`），BLE 来的包长度不可信。
- `0x30 WRITE_IMAGE` 的 `flags`：`bit0` 0=黑白面/1=彩色面，`bit1` 1=首块，`bit2` 1=本块为 RLE。
  `black = (flags & 0x01) == 0` —— 注意语义是「bit0 为 0 才是黑白面」。
- **RLE 解压**：`rle_decompress_from()` 输出到 255 字节栈缓冲（`UINT8_MAX`），**满了就 break**，
  剩余数据留到下一次循环（`src_pos` 前进，不丢数据）。`write_ram` 的 `len` 是 `uint8_t`，
  所以单次最多 255 字节 —— 缓冲大小不是随意设的，别改大。
- 解压循环里每次迭代都 `app_feed_wdt()`：整屏传输可能几十秒，不喂狗会被 WDT 复位。
- **notify 隐式契约**：客户端写 CCCD 打开通知时，固件**立刻回发 13 字节 `epd_config_t` 原始结构**
  （`on_write` 里 `ble_epd_string_send(&config, sizeof(epd_config_t))`）。前端 `handleNotify(idx==0)`
  按固定偏移解析：`[0..6]` 引脚、`[7]` 型号、`[10]` en 脚。**改结构体字段顺序 = 改协议**。
- `0x20 SET_TIME`：4 字节大端时间戳 + 可选 `int8 tz`（缺省 +8）+ 可选 `mode`。写入后
  `set_timestamp()` 会重启 1s 计时器并强制重绘。
- `0x01 INIT`：`epd_init()` 后回 `mtu=<n> rle=1` 与 `t=<ts>` 两条文本 notify；前端据此开启 RLE。
- `0x99 CFG_ERASE`：擦配置 → `nrf_delay_ms(100)`（注释写 "required"）→ `NVIC_SystemReset()`。
  这个 100ms 不要删，FDS 删除是异步的。
- **刷新调度**：`ble_epd_on_timer()` 只负责 `app_sched_event_put`，真正的刷屏在 `epd_gui_update()`
  （scheduler 上下文，可阻塞）。日历零点刷、时钟每分钟刷；`MODE_PICTURE` 不参与定时刷新。

---

## 7. 配置持久化（`EPD_config.c`）

- 13 字节，字段顺序即协议顺序：`mosi, sclk, cs, dc, rst, busy, bs, model_id, wakeup_pin,
  led_pin, en_pin, display_mode, week_start`。
- 全 `0xFF` 视为空 → 按 `NRF_FICR->INFO.PART` 选 `EPD_CFG_52810` / `EPD_CFG_52811` 写入默认值，
  再补 `display_mode=MODE_CALENDAR`、`week_start=0`。
- `epd_config_read()` 用 `MIN(sizeof(epd_config_t), record_len)` 拷贝：**老固件留下的短记录不会崩，
  但新字段是 `0xFF`**，新字段必须自己容错。
- 写失败若为 `FDS_ERR_NO_SPACE_IN_FLASH`，通过 scheduler 异步触发 `fds_gc()`；不要在中断里直接调。
- FDS 是异步的：`epd_config_write()` 返回成功 ≠ 已落盘。写完立刻断电有丢配置的风险。

---

## 8. 修改后怎么验证

| 改动 | 最低验证 |
|---|---|
| 加新型号 | 查表命中：临时 `EPD_DEBUG("%d", epd->id)`；`docs/devices.md` 对引脚 |
| 改初始化时序 | 真机 + 逻辑分析仪/RTT 看 BUSY；`EPD_DEBUG("busy timeout!")` 是否出现 |
| 改 RLE | 与 `html/js/rle.js` 对照跑一遍已知图；前端 `debug=true` 看 `⇑` 字节流 |
| 改配置结构 | 老设备（旧 FDS 记录）升级后不丢配置、前端能解析 |
| 任何改动 | `make -f Makefile.nRF52` 看 size，应用结束地址 < `0x29000` |

`EPD_WaitBusy()` 超时会**打印一行 debug 后继续**，不会报错上抛 —— 屏花/白屏时先看这条日志。

---

## 9. 禁则

1. 不要改已有型号 ID（协议），不要在中途复用删除的 ID。
2. 不要把 `EPD_WriteData` 的 `len` 改成 `uint16_t` 之外的花样去「顺手支持大包」—— SPI 传输是阻塞的，
   大包会把 BLE 连接间隔撑爆。
3. 不要在 `EPD_config.c` 里加与屏幕无关的业务配置（那是 FDS 的一个 record，语义要单一）。
4. 不要在 `UC81xx.c` / `SSD16xx.c` 里发 BLE notify。
5. 不要把 LUT 表从 `docs/README.md` 抄错 —— 抄错了不会报错，只会颜色发灰/刷新变慢。
