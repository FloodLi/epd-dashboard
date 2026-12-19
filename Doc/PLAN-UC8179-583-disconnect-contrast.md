# 5.83" 三色 UC8179 断开蓝牙后发灰 — 根因与修复（DSLP + 保持面板供电）

> 仓库：`FloodLi/EPD-nRF5-selfuse`（分支 `dev`，固件子目录 `EPD-nRF5-selfuse/`）
> 关联计划：[PLAN.md](./PLAN.md)（Phase 2 P1）、[PLAN-UC8179-583-display-fix.md](./PLAN-UC8179-583-display-fix.md)、[PLAN-Worker.md](./PLAN-Worker.md)
> 硬件：nRF52811 + UC8179 5.83" 648×480 黑白红（BWR，型号 ID `0x10`，`en_pin` 有效）
> 计划创建：2026-12-19
> 状态（2026-12-19 更新）：**方案 A（仅调整断电顺序）经真机验证无效**；已改为**方案 C：断连/刷新尾部保持 EN 供电 + 芯片 DSLP + 引脚静态空闲电平**，已合入 `EPD-nRF5-selfuse/EPD/EPD_driver.c`，待 CI 构建与真机验证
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

结论：发灰的根因不是复位时序，而是**断连/刷新结束时把 EN 拉低、切断了 UC8179 的 VDD**。芯片在 `sleep()` 已发 `POF` + `DSLP`，其输出级（源极/栅极/VCOM/边框）被释放为浮空高阻，靠这一浮空态维持像素电荷；一旦 VDD 掉电，输出级与 DCDC 崩溃，浮空高阻不再成立，像素电荷经驱动管泄放，画面变灰或沿面板分块（IMG_6979）。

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

## 3. 最终方案 C（已合入 `EPD/EPD_driver.c`）

### 3.1 改动点

1. 记录当前生效型号：新增 `static epd_model_t* m_active_model`；`EPD_GPIO_Load()` 按 `cfg->model_id` 查表（新增 `epd_find_model()`）设置，`epd_init()` 也同步设置。
2. 新增判定：

```c
static bool EPD_KeepPanelPower(void) {
    return m_active_model != NULL && m_active_model->ic == DRV_IC_UC8179 && EPD_EN_PIN != 0xFF;
}
```

3. `EPD_GPIO_Uninit()`：先 `EPD_LED_OFF()`、`nrf_drv_spi_uninit(&spi)`；若 `EPD_KeepPanelPower()` 为真，**不切断 EN**，而是把引脚固定在静态空闲电平后返回：

```c
if (EPD_KeepPanelPower()) {
    // UC8179：保持面板供电（芯片已在 sleep() 中进入 DSLP，输出已释放为浮空）。
    // 引脚静态空闲电平：RST 高（拉低会退出 DSLP 并复位）、BS 低（4 线 SPI）、
    // CS 高（未选中）、DC/SCLK/MOSI 低；EN 保持强高。
    pinMode(EPD_EN_PIN, OUTPUT);   digitalWrite(EPD_EN_PIN, HIGH);
    pinMode(EPD_RST_PIN, OUTPUT);  digitalWrite(EPD_RST_PIN, HIGH);
    pinMode(EPD_CS_PIN, OUTPUT);   digitalWrite(EPD_CS_PIN, HIGH);
    pinMode(EPD_DC_PIN, OUTPUT);   digitalWrite(EPD_DC_PIN, LOW);
    pinMode(EPD_MOSI_PIN, OUTPUT); digitalWrite(EPD_MOSI_PIN, LOW);
    pinMode(EPD_SCLK_PIN, OUTPUT); digitalWrite(EPD_SCLK_PIN, LOW);
    if (EPD_BS_PIN != 0xFF) { pinMode(EPD_BS_PIN, OUTPUT); digitalWrite(EPD_BS_PIN, LOW); }
    pinMode(EPD_BUSY_PIN, DEFAULT);
    if (EPD_LED_PIN != 0xFF) pinMode(EPD_LED_PIN, DEFAULT);
    return;
}
```

4. 其它驱动（UC8159/UC8176/JD79665/JD79668/SSD16xx 等）以及无 EN 的板子：仍沿用方案 A / 原逻辑（有 EN 先断电再释放引脚，EN 保持输出低；无 EN 先拉低 DC/CS/RST 再 `DEFAULT`）。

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
| C-2 | 方案 C：UC8179 断连保持 EN 高 + DSLP + 引脚静态空闲电平 | ✅ | 2026-12-19 已合入 `EPD_driver.c`（`EPD_KeepPanelPower`/`epd_find_model`/`m_active_model`） |
| C-3 | 通过 GitHub Actions 手动触发固件构建，产出 `*-full.hex` / `*-ota.zip` | ⬜ | 本机不 build |
| C-4 | 烧录/OTA 到 P1 真机，按 §4.1 验证（A1~A4） | ⬜ | |
| C-5 | 回归测试（清屏、全黑、红白、重载配置、OTA、颜色回归 A6） | ⬜ | |

---

## 6. 风险、回滚与待确认

- **风险**：保持 EN 供电后，若面板或转接板在 EN 为高时有其它漏电路径，待机电流可能高于 DSLP 典型值；需 A4 实测。若实测电流不可接受，可再评估硬件上 EN 与 VDD 分离/低功耗开关（软件无法兼顾“保持画面”与“完全断电”）。
- **回滚**：回退 `EPD_driver.c` 中 `EPD_KeepPanelPower()` 分支与 `m_active_model` 相关改动即可恢复方案 A；不改协议、型号 ID、模板与 Worker 代码。
- **待办**：C-3~C-5 需用户 commit/push 后经 GitHub Actions 手动触发固件构建并烧录真机验证。
