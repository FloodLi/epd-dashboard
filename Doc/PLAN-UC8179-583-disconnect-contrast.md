# 5.83" 三色 UC8179 断开蓝牙后发灰 — 根因与修复（DSLP + 保持面板供电）

> 仓库：`FloodLi/EPD-nRF5-selfuse`（分支 `dev`，固件子目录 `EPD-nRF5-selfuse/`）
> 关联计划：[PLAN.md](./PLAN.md)（Phase 2 P1）、[PLAN-UC8179-583-display-fix.md](./PLAN-UC8179-583-display-fix.md)、[PLAN-Worker.md](./PLAN-Worker.md)
> 硬件：nRF52811 + UC8179 5.83" 648×480 黑白红（BWR，型号 ID `0x10`，`en_pin` 有效）
> 计划创建：2026-12-19
> 状态（2026-12-19 第二轮更新）：**方案 C（DSLP + 保持 EN 供电）真机仍会发灰**；已结合参考驱动 `linchbeta/inkboard epd_driver_uc8179.cpp` 改为**方案 D**：整屏 DTM1/DTM2 流式写入（不用 PTIN/PTL/PTOUT，修复黑度偏灰）+ 刷新后保持 PON（不 POF/DSLP）+ 断连不做任何面板动作（`EPD_GPIO_Uninit` 仍保持 EN 高与静态引脚电平）。已合入固件，待 CI 构建与真机验证
> 约束：**本机不编译固件、不装依赖**（构建在 CI 或另一台 build 机器）

---

## 1. 现象与已有证据

| # | 实测操作 | 结果 | 推论 |
|---|---|---|---|
| 1 | BLE 保持连接，直接拔掉屏幕 FPC 排线取屏 | 图像、对比度保持正常，不发灰 | 单纯切断面板供电不会使黑态变灰（注意：拔排线时屏幕已不带电但**也不再被驱动**，且此时 MCU 引脚悬空，IC 侧状态不变） |
| 2 | BLE 断开（排线仍接着） | 屏幕变暗、对比度明显下降（发灰） | 差异来自固件在断连路径上额外执行的命令/引脚动作 |
| 3 | 模板/位平面/蓝牙数据核对 | 位图仅 0/1/2 三色纯色、无灰阶/抖动，RLE 解码逐字节一致 | 排除渲染、模板、字重、RLE 与 BLE 数据问题 |
| 4 | 同光照对比同型号右侧屏幕 | 右侧断电后仍深黑；左侧黑字核心亮度显著偏高 | 问题不在环境光，也不能用“三色屏黑度上限”解释 |
| 5 | **全屏纯黑测试图**：BLE 连接时 / 断开 BLE 后 | 连接时整屏纯黑正常；断开后同一张图沿竖直分界线裂成两块，两侧黑度相差约 20~25 级（IMG_6979，分界线贯穿高度、**不在画面正中**） | 连接态面板/初始化/LUT/模板均正常；发灰只发生在断连动作之后 |
| 6 | **方案 A 真机验证（先断 EN 再释放引脚）** | **发灰/分块依旧，未解决**（用户反馈“方案 A 无效，仍发灰”） | 排除“在面板带电时拉低 RST 复位芯片”这一假设 |
| 7 | 拔排线（不改变 MCU 侧供电/信号，仅让面板离开系统） | 显示正常，保持深黑 | 只要 UC8179 仍由 VDD 供电并停在 DSLP，像素电荷就能保持 |
| 8 | **方案 C（保持 EN 供电 + DSLP）真机验证** | **仍变灰、黑色不够黑**（用户反馈） | 说明仅保供电不够：根因还包含刷新波形本身未把黑像素驱动到位（见 1.4） |
| 9 | 对照参考驱动 `linchbeta/inkboard epd_driver_uc8179.cpp` | 参考实现纯 DTM1/DTM2 顺序整屏写入、无 PTIN/PTL/PTOUT，刷新 PON→DRF→(POF/DSLP) | 本固件 GUI 每页 PTIN/PTL/PTOUT + 刷新前 PTL 使刷新按局部模式执行，波形驱动不足 → 黑灰；POF/DSLP 后弛豫更明显 |

结论（最终）：两个问题同源——**刷新没有按整屏波形把像素驱动到饱和**。原因有三：
1. GUI（日历/时钟）每页用 `PTIN(0x91) → PTL(0x90) 局部窗口 → DTM1/DTM2 → PTOUT(0x92)` 写入，`UC81xx_Refresh()` 又在 DRF 前发 `PTL(0x90)`。`PTL` 属于 PTIN/PTOUT 局部上下文，正常模式下发它会按局部/受限窗口刷新，OTP 全屏 LUT 未完整作用，黑像素只被驱动到“灰”而不是饱和黑。
2. 刷新尾部随后 `sleep()`（POF → DSLP）把源/栅/VCOM 释放为浮空，未充分翻转的像素继续弛豫，所以断连/刷新结束后比刚刷完更灰。
3. 断电（拉低 EN）会直接使输出级崩溃（IMG_6979 的前期结论仍成立），但保持 EN 供电只是必要条件，不是充分条件。

### 1.4 参考驱动对照（`linchbeta/inkboard` `firmware/src/epd_driver_uc8179.cpp`）

- 初始化：`PWR(0x01)=07 07 3F 3F` → `PSR(0x00)=0x0F`（BWR，OTP LUT，KWR 模式）→ `TRES(0x61)` → `0x15=00` → `CDI(0x50)=0x77`（或其等价极性，配红面取反）→ `TCON(0x60)=0x22`；**不设窗口**。
- 整屏写图：直接 `DTM1(0x10)` 全屏黑面 → `DTM2(0x13)` 全屏彩面，**没有 `0x91/0x90/0x92`**；参考代码注释明确 `PTIN` 只用于局部区域更新，整屏写不要包裹。
- 刷新：`PON(0x04)` → 等 BUSY → `DRF(0x12)` → delay(100) → 等 BUSY →（参考做 `POF`，本固件改为保持 PON）。
- 休眠：`POF(0x02)` → `DSLP(0x07 0xA5)`，参考只在 `epdSleep()` 里做。
- 驱动电压/时序与本固件 V2 初始化一致（`PWR 07 07 3F 3F`、`PSR 0x0F`、`TCON 0x22`），差异只在写入/刷新方式。

### 1.1 断连/刷新尾部实际执行的代码

`EPD/EPD_service.c`：

```c
static void on_disconnect(ble_epd_t* p_epd, ble_evt_t* p_ble_evt) {
    p_epd->conn_handle = BLE_CONN_HANDLE_INVALID;
    if (p_epd->epd) {
        p_epd->epd->drv->sleep(p_epd->epd);   // POF(0x02) → delay(100) → DSLP(0x07, 0xA5)
        nrf_delay_ms(200);
    }
    EPD_GPIO_Uninit();
}
```

`epd_gui_update()`（日历零点 / 时钟每分钟刷新）末尾同样先 `sleep()` 再 `EPD_GPIO_Uninit()`。

### 1.2 数据手册依据（UC8179c，C0.6）

- `DSLP(0x07, 0xA5)`：进入深睡，数字/IO/DCDC 仅约 0.5 µA（典型：0.3 + 0.1 + 0.1 µA；最大约 1.1 µA）。**只有 `RST_N` 下降才退出深睡**，因此断连后必须保持 RST 高电平。
- `POF(0x02)`：让源极/栅极/VCOM/边框输出释放为浮空，寄存器与 SRAM 在 VDD 保持时不丢。
- 深睡时控制线（CS/DC/SCLK/MOSI/BS）建议接 0V，避免悬空漏电或误动作。

### 1.3 两次失败尝试与诊断

- **原始逻辑**：EN 仍为高时拉低 RST → 发灰。假设为“带电复位使芯片退出 DSLP”。
- **方案 A**：先拉低 EN 断电 → 仍发灰。说明断电本身才是主因，而非复位顺序。
- **结论**：应让 UC8179 在断连后**留在 DSLP 且 VDD 不变**（等效拔排线但保留供电），而不是断电。

---

## 2. 目标与约束

- **目标**：BLE 断开、日历/时钟刷新结束后，画面保持与刷新时相同的黑度/对比度，不出现发灰或竖直分块。
- **保持 BLE 协议、型号 ID、模板、`sleep()` 调用点不变**；不改其它驱动 IC 的断电逻辑。
- 功耗增量可控：UC8179 DSLP 典型约 0.5 µA（最大约 1.1 µA），nRF52811 休眠策略不变（picture 模式广告超时进 System OFF 时 `PIN_CNF` 为 retained 寄存器，引脚状态保持）。

---

## 3. 最终方案 D（已合入，2026-12-19 第二轮）

在方案 C 基础上再改三处（详见 `PLAN-UC8179-583-display-fix.md` 第二轮追加）：

1. **整屏流式写显存（修复黑度）**：
   - `UC81xx_Init()` UC8179 分支不再发 `PTL(0x90)` 设窗口。
   - `UC81xx_Refresh()` UC8179 分支：`PON → DRF → delay(100) → wait BUSY`，**不发 PTL、不发 POF**；不再 `SetWindow`。
   - `UC81xx_WriteRam()` 对 UC8179 首块不发 `SetWindow`，只发 DTM1/DTM2 命令。
   - GUI（日历/时钟）在 `epd_gui_update()` 对 UC8179 改为两遍整屏渲染流式写入：第一遍 `DrawGUI` 只写黑面到 DTM1，三色第二遍只写彩面到 DTM2（`epd_gui_plane_write()` 按 ≤64 B 块调 `write_ram`，全程无 PTIN/PTL/PTOUT）。
2. **刷新后保持 PON**：不立即 POF/DSLP，输出与 VCOM 持续激活；`epd_gui_update()` 对 UC8179 不调用 `sleep()`。
3. **断连对面板零动作**：`on_disconnect()` 对 UC8179 跳过 `sleep()`（不发 POF/DSLP、不改控制线），仅 `EPD_GPIO_Uninit()` 保持 EN 高与 RST/CS 高等静态空闲电平；BLE 连接/断开/重连不再改变显示。

显式 `SLEEP(0x06)` 仍执行 `POF → DSLP`（此时用户主动要求休眠）。若上机确认 POF/DSLP 不再发灰，可在 Refresh 尾部加回 POF 降低待机功耗。

### 3.1 早期方案 C 记录（已被方案 D 取代）

- 新增判定：

```c
static bool EPD_KeepPanelPower(void) {
    return m_active_model != NULL && m_active_model->ic == DRV_IC_UC8179 && EPD_EN_PIN != 0xFF;
}
```

- `EPD_GPIO_Uninit()` 不切断 EN，引脚固定静态空闲电平：`EN=高、RST=高、CS=高、DC/MOSI/SCLK/BS=低、BUSY/LED=DEFAULT`。
- 其它驱动仍沿用方案 A（有 EN 先断电再释放引脚、EN 保持输出低）；无 EN 维持原逻辑。
- 真机验证：仅此改动仍发灰（见 §1 表第 8 行），需叠加方案 D 的整屏写入/保持 PON。

### 3.2 调用点影响核对

| 调用点 | 位置 | 方案 C 下行为 |
|---|---|---|
| `on_disconnect()` 断连 | `EPD_service.c` | `sleep()`（DSLP）→ 方案 C：保持 EN 高、RST 高、CS 高、其余低，画面保持 |
| `epd_gui_update()` 末尾 | `EPD_service.c` | 刷新 + `sleep()` → 方案 C；日历/时钟刷新后同样保持 |
| 配置擦除/重载流程 | `EPD_service.c` | `Uninit`（保持供电）→ `EPD_GPIO_Load` → `EPD_GPIO_Init`（重新配置 SPI，EN/RST 仍高）；不影响重载配置 |
| 重连/再次刷新 | `on_connect()` / `EPD_GPIO_Init()` | SPI 重新初始化（`nrfx_spi_init` 会重配 MOSI/SCK/CS 方向与电平），RST 已高，后续 `INIT` 正常 |

> 固件 SDK 核对：`nrf_drv_spi_init` → `nrfx_spi_init` 会调用 `nrf_gpio_cfg_output(mosi)`、SCK 复用、SS 引脚置高，因此方案 C 中保持的 CS 高/MOSI 低/SCK 低与重新初始化兼容。

### 3.3 功耗分析

- 面板：VDD 保持（EN 高），UC8179 处于 DSLP，典型约 0.5 µA、最大约 1.1 µA（不含面板本体漏电；该增量相对 nRF52811 休眠电流很小）。
- MCU：EN/RST/CS/DC/MOSI/SCLK 为推挽输出固定电平，无开关；SPI 已反初始化；LED 熄灭。
- 与方案 A 相比唯一代价就是这约 0.5–1.1 µA 的 DSLP 静态电流，换来画面不发灰。

---

## 4. 验证计划（烧录后真机 / 照片对照）

### 4.1 必做用例

- **A1 断连前后对比度**：BLE 连接 → 推送「测试全黑」或同一张月历 → 同机位拍照 → 断开 BLE → 再拍。通过标准：无 IMG_6979 的竖直分界/两块黑度差，黑度与断开前一致。
- **A2 日历/时钟自动断电**：`MODE_CALENDAR` / `MODE_CLOCK` 刷新结束后保持不发灰。
- **A3 重连恢复**：断开后重连 → `INIT` + 推送/刷新正常，无花屏、无残余旧帧。
- **A4 功耗**：测量断连后休眠电流，确认相对旧基线增加约 µA 级（DSLP），无异常漏电。
- **A5 回归**：清屏（白）、全屏纯黑、全屏红/白、`CFG_ERASE`/引脚重载、OTA/DFU 升级流程正常。
- **A6 颜色回归（本次同时修复）**：清屏显示白色、全黑测试显示黑色、日历白底黑字红点缀（见 `PLAN-UC8179-583-display-fix.md` 的 CDI 极性修复）。

---

## 5. 任务清单与进度

> 图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞

| 任务 | 内容 | 状态 | 备注 |
|---|---|---|---|
| P-1 | 记录现象、拔排线对照实验与照片/亮度分析 | ✅ | 2026-12-19；锁定断连动作问题 |
| P-2 | 全屏纯黑隔离测试（IMG_6979） | ✅ | 连接态正常；断开后竖直分块 |
| A-1 | 方案 A：仅调整 `EPD_GPIO_Uninit()` 断电顺序 | ✅ | 已合入并真机验证：**无效**，发灰依旧 |
| C-1 | 根因重新定位：VDD 掉电导致输出级崩溃 | ✅ | 数据手册 + 拔排线对照 + 方案 A 排除复位假设 |
| C-2 | 方案 C：UC8179 断连保持 EN 高 + DSLP + 引脚静态空闲电平 | ✅ | 已合入 `EPD_driver.c`；真机验证：**仍发灰/黑度不足**（仅保供电不够） |
| D-1 | 对照 inkboard 参考驱动：整屏 DTM1/DTM2 流式写入，去 PTIN/PTL/PTOUT | ✅ | 2026-12-19 第二轮：`EPD_service.c` 两遍渲染 + `UC81xx_WriteRam/Init/Refresh` 去 PTL |
| D-2 | 刷新后保持 PON，不 POF/DSLP；断连/GUI 更新不再调 `sleep()` | ✅ | 断连对面板零动作；显式 SLEEP 仍 POF→DSLP |
| D-3 | 通过 GitHub Actions 手动触发固件构建，产出 `*-full.hex` / `*-ota.zip` | ⬜ | 本机不 build |
| D-4 | 烧录/OTA 到 P1 真机验证：黑字够黑、断连不发灰、红色正确、清屏白/全黑黑、重连与日历/时钟刷新正常 | ⬜ | 重点：日历/时钟走两遍渲染新路径，测耗时与是否掉帧 |
| D-5 | 回归：配置擦除/重载、OTA、其它驱动（未改动路径）不受影响 | ⬜ | |

---

## 6. 风险、回滚与待确认

- **功耗**：方案 D 刷新后保持 PON（输出/VCOM/升压激活），待机电流高于 POF/DSLP（DSLP 典型约 0.5 µA，最大约 1.1 µA）；P1 为常供电信息屏，先优先画面稳定。若后续验证 POF/DSLP 不再发灰，可在 Refresh 尾部加回 POF 并在断连时进入 DSLP。
- **渲染时间**：UC8179 GUI 两遍渲染（黑面/彩面各一遍）使日历/时钟刷新时间约翻倍；WDT 60 s 足够，但 CLOCK 模式每分钟刷新需实测是否影响 BLE 交互。
- **风险**：保持 EN 供电时若转接板有其它漏电路径，待机电流可能更高，需实测；显式 `SLEEP(0x06)` 仍是低功耗路径。
- **回滚**：回退 `EPD_service.c` 的 `gui_plane_t/epd_gui_plane_write` 与 `sleep()` 条件、`UC81xx.c` 的 Refresh/WriteRam/Init 分支即可恢复上一版；不改协议、型号 ID、模板与 Worker。
- **待办**：D-3~D-5 需用户 commit/push 后经 GitHub Actions 手动触发固件构建并烧录真机验证。
