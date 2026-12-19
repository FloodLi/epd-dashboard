# 5.83" 三色 UC8179 断开蓝牙后发灰 — 断电顺序修复计划（方案 A）

> 仓库：`FloodLi/EPD-nRF5-selfuse`（分支 `dev`，固件子目录 `EPD-nRF5-selfuse/`）
> 关联计划：[PLAN.md](./PLAN.md)（Phase 2 P1）、[PLAN-UC8179-583-display-fix.md](./PLAN-UC8179-583-display-fix.md)、[PLAN-Worker.md](./PLAN-Worker.md)
> 硬件：nRF52811 + UC8179 5.83" 648×480 黑白红（BWR，型号 ID `0x10`，`en_pin` 有效）
> 计划创建：2026-12-19
> 状态（2026-12-19）：**方案 A 已合入固件**（`EPD-nRF5-selfuse/EPD/EPD_driver.c` 的 `EPD_GPIO_Uninit()`）；待 CI 构建与真机验证（A-3~A-5）
> 约束：**本机不编译固件、不装依赖**（构建在 CI 或另一台 build 机器）

---

## 1. 现象与已有证据

| # | 实测操作 | 结果 | 推论 |
|---|---|---|---|
| 1 | BLE 保持连接，直接拔掉屏幕 FPC 排线取屏 | 图像、对比度保持正常，不发灰 | 单纯切断面板供电不会使黑态变灰；刷新完成时黑度本身足够 |
| 2 | BLE 断开（排线仍接着） | 屏幕变暗、对比度明显下降（发灰） | 差异来自固件在断连路径上额外执行的命令/引脚动作 |
| 3 | 模板/位平面/蓝牙数据核对 | 位图仅 0/1/2 三色纯色、无灰阶/抖动，RLE 解码逐字节一致 | 排除渲染、模板、字重、RLE 与 BLE 数据问题 |
| 4 | 同光照对比同型号右侧屏幕 | 右侧断电后仍深黑；左侧黑字核心亮度显著偏高 | 问题不在环境光，也不能用“三色屏黑度上限”解释 |
| 5 | **全屏纯黑测试图（Worker「测试全黑」）**：BLE 连接时 / 断开 BLE 后 | 连接时整屏纯黑正常、黑度足够；断开后同一张图沿竖直分界线裂成两块，两侧黑度相差约 20~25 级（IMG_6979，分界线沿面板某一源极列笔直贯穿，**不在画面正中**） | **面板/驱动电压/初始化/LUT/模板均正常**；发灰只发生在断连动作之后，且是面板内部某一分区先泄放——锁定为 `on_disconnect()` 的带电复位/断电时序问题 |

结论：**问题被限定在 BLE 断开（以及日历/时钟刷新结束）时执行的断电动作**，而不是屏幕本身或模板内容。

### 1.3 全黑隔离测试（2026-12-19，IMG_6979）

- 测试方法：管理页「手动刷屏」→「测试全黑」→ `solidPlanes(648, 480, 'black')`（`black` 平面全 `0x00`、`red` 平面全 `0xFF`，无任何文字/灰阶）经 `EpdBleSession.pushImage()` 完整走 `INIT → CLEAR → 写黑面 → 写红面 → REFRESH`。
- 结果：
  - **BLE 保持连接时**：整屏纯黑均匀、黑度足够 → 证明面板 FPL、UC8179 初始化/驱动电压/LUT、Worker 位平面与 BLE 写入链路都能把像素推到深黑，此前怀疑的“初始化电压不足/面板上限”可以排除。
  - **断开 BLE 后**：同一画面沿一条竖直直线分成两块，分界线贯穿整屏高度、位置固定在面板某一列（实测在面板有效宽度约 6 成处，不是图像正中，也不是光照渐变）；贴分界线两侧各取 100 px 测均值，亮度差约 20~25 级（例如上中部一侧约 59、另一侧约 83，受表面反光影响绝对值和肉眼方向会随角度变化，但阶跃边界始终存在）。照片（`/Users/john/Downloads/IMG_6979.jpg`，4032×3024）对比拉伸后分界线清晰可见。
  - 图像数据在断开前后未发生任何变化（断开只发生在 BLE 链路层，不会重写显存），因此两块的分界只能来自**面板内部源极驱动/公共电极分区在掉电时的电荷泄放不一致**。
- 含义：当前断连动作在面板仍带电时先拉低 `RST`，使 UC8179 在 `DSLP` 后被硬件复位、源极/门极输出回到默认态；随后才切断 `EN`、电源轨跌落，各分区通过驱动管泄放残余电荷的速度不同（靠复位驱动输出更强的一侧泄放更快、黑粒子回退更明显），最终形成“一半深/一半浅”的竖直分界。这比“均匀发灰”更进一步指向带电复位，而不是单纯的 `POF/DSLP` 波形。
- 推论：只要让断连等效“拔排线”（面板不再带电时执行任何复位/控制线动作），两块应当恢复一致深黑；方案 A 正对应这一动作。若 A 之后仍出现分界，则可再排查 EN 断电后是否被周边电路拉回（ESD/上拉）以及 `sleep()` 中 `POF` 的残余驱动，再启用方案 B。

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

`epd_gui_update()`（日历零点 / 时钟每分钟刷新）末尾同样：

```c
    epd->drv->refresh(epd);
    epd->drv->sleep(epd);
    nrf_delay_ms(200);  // for sleep
    EPD_GPIO_Uninit();
```

`EPD/EPD_driver.c` 当前 `EPD_GPIO_Uninit()`（问题所在）：

```c
void EPD_GPIO_Uninit(void) {
    if (--m_driver_refs > 0) return;

    EPD_LED_OFF();

    nrf_drv_spi_uninit(&spi);

    digitalWrite(EPD_DC_PIN, LOW);
    digitalWrite(EPD_CS_PIN, LOW);
    digitalWrite(EPD_RST_PIN, LOW);          // ← EN 此时仍为 HIGH（面板仍带电）！
    if (EPD_EN_PIN != 0xFF) digitalWrite(EPD_EN_PIN, LOW);

    // reset pin state
    pinMode(EPD_MOSI_PIN, DEFAULT);
    pinMode(EPD_SCLK_PIN, DEFAULT);
    pinMode(EPD_CS_PIN, DEFAULT);
    pinMode(EPD_DC_PIN, DEFAULT);
    pinMode(EPD_RST_PIN, DEFAULT);
    pinMode(EPD_BUSY_PIN, DEFAULT);
    pinMode(EPD_BS_PIN, DEFAULT);
    pinMode(EPD_EN_PIN, DEFAULT);           // ← EN 变高阻，板上上拉可能把面板重新抬回上电状态
    pinMode(EPD_LED_PIN, DEFAULT);
}
```

### 1.2 机理分析（按嫌疑排序）

1. **【主因，已有 IMG_6979 全黑测试坐实】面板仍带电时先拉低 RST，随后才断 EN**：`sleep()` 已发 DSLP 让 UC8179 进入深休眠，但紧接着 `digitalWrite(RST, LOW)` 在 EN 仍为 HIGH（面板供电正常）时给出硬件复位，等于把芯片从深休眠唤醒/复位；随后 EN 才拉低，电源轨跌落期间芯片处于复位/控制线被拉低状态，像素电极电荷经阵列泄放。全屏纯黑连接时均匀深黑、断开后沿面板某列竖直裂成两种黑度，正是“复位后各驱动分区放电路径/速率不同”的典型表现；拔排线实验没有任何复位/命令，像素电极浮空保持深黑，正好形成对照。
2. **【次因】EN 最后被 `pinMode(DEFAULT)` 释放为高阻**：若底板 EN 有上拉电阻，面板在断电后可能被重新上电或停在半上电区，进一步加速电荷泄放（也增加微小漏电）。
3. **【次因】`sleep()`（POF）在未完整配置波形寄存器的初始化下可能带残余脉冲**：标准驱动也普遍用 POF，因此排第二；仅当方案 A 仍不足时才考虑方案 B（断连不调用 `sleep()`）。

---

## 2. 目标与约束

- **目标**：BLE 断开后屏幕保持与断开前相同的黑度/对比度；日历、时钟模式在刷新结束后的自动断电同样不降低对比度。
- **不增加耗电**：面板仍完全断电（EN 输出低，不保持供电/不进入面板待机），nRF52811 保持现有休眠策略；目标待机电流不高于现状。
- **最小改动**：只调整 `EPD_GPIO_Uninit()` 的内部断电顺序（并保留 `EN` 强低），不改 `UC81xx.c`、不改初始化寄存器、不改 BLE 协议、不改型号 ID、不改 `sleep()` 调用点。

---

## 3. 方案 A（最小改动，推荐先试）

### 3.1 新的 `EPD_GPIO_Uninit()` 顺序

1. `if (--m_driver_refs > 0) return;`
2. `EPD_LED_OFF();`
3. **若配置了 EN（`EPD_EN_PIN != 0xFF`）：先将 EN 拉低断电**。此时 RST 保持高电平（无效态）、DC/CS/SPI 保持空闲，不在面板带电时产生复位脉冲——等效于“拔排线”。
4. `nrf_delay_ms(2);`（1~5 ms 均可）等待面板电源轨与电荷泵跌落。
5. `nrf_drv_spi_uninit(&spi);`
6. **不再主动拉低 RST/CS/DC**；除 EN 外其余引脚 `pinMode(..., DEFAULT)` 恢复默认高阻（MOSI/SCLK/CS/DC/RST/BUSY/BS/LED）。
7. **EN 保持输出低电平**（`pinMode(EN, OUTPUT); digitalWrite(EN, LOW);`），不释放成高阻，防止板载上拉使面板回弹上电。
8. 若板子没有 EN 引脚（`EPD_EN_PIN == 0xFF`）：保持原逻辑不变（没有可控电源开关时不做顺序调整，避免控制线悬空带来的不确定性）。

### 3.2 已合入代码（`EPD/EPD_driver.c`，2026-12-19）

```c
void EPD_GPIO_Uninit(void) {
    if (--m_driver_refs > 0) return;

    EPD_LED_OFF();

    if (EPD_EN_PIN != 0xFF) {
        // 方案 A：先拉低 EN 断电（RST 保持高、控制线不动作），等效“拔排线”；
        // 避免在面板仍带电时拉低 RST 将 UC8179 从 DSLP 复位唤醒，导致电荷泄放发灰。
        pinMode(EPD_EN_PIN, OUTPUT);
        digitalWrite(EPD_EN_PIN, LOW);
        nrf_delay_ms(2);  // 等面板电源轨/电荷泵跌落
    }

    nrf_drv_spi_uninit(&spi);

    if (EPD_EN_PIN == 0xFF) {
        // 无 EN 控制脚：保持原行为
        digitalWrite(EPD_DC_PIN, LOW);
        digitalWrite(EPD_CS_PIN, LOW);
        digitalWrite(EPD_RST_PIN, LOW);
    }

    // 控制线恢复默认高阻；有 EN 时不再主动拉低 RST/CS/DC
    pinMode(EPD_MOSI_PIN, DEFAULT);
    pinMode(EPD_SCLK_PIN, DEFAULT);
    pinMode(EPD_CS_PIN, DEFAULT);
    pinMode(EPD_DC_PIN, DEFAULT);
    pinMode(EPD_RST_PIN, DEFAULT);
    pinMode(EPD_BUSY_PIN, DEFAULT);
    if (EPD_BS_PIN != 0xFF) pinMode(EPD_BS_PIN, DEFAULT);
    if (EPD_LED_PIN != 0xFF) pinMode(EPD_LED_PIN, DEFAULT);

    if (EPD_EN_PIN != 0xFF) {
        // EN 保持强低，防止板载上拉把面板重新抬电
        pinMode(EPD_EN_PIN, OUTPUT);
        digitalWrite(EPD_EN_PIN, LOW);
    }
}
```

> 说明：相较 §3.2 初稿，合入时补了两处安全处理：EN 首次下拉前显式 `pinMode(EN, OUTPUT)`；`BS`/`LED` 仅在非 `0xFF` 时 `pinMode(..., DEFAULT)`（避免 0xFF 被当作非法引脚下标写寄存器）。无 EN 分支不再对 `0xFF` 调用 `pinMode`。`sleep()` 仍保留在 `on_disconnect()` / `epd_gui_update()` 中，本方案只改 `EPD_GPIO_Uninit()`；重连时 `on_connect()` → `EPD_GPIO_Init()` 会把 EN 重新拉高，`INIT`/刷新流程不变。

### 3.3 调用点影响核对

| 调用点 | 位置 | 方案 A 下行为 |
|---|---|---|
| `on_disconnect()` 断连 | `EPD_service.c:103-111` | `sleep()` → 新 Uninit（先断 EN，再释放引脚，EN 保持低） |
| `epd_gui_update()` 末尾 | `EPD_service.c:58-86` | 刷新+`sleep()` → 新 Uninit；解决日历/时钟刷新后同样变灰 |
| 配置擦除/重载流程 | `EPD_service.c:151-153` | `Uninit`（先断 EN）→ `EPD_GPIO_Load` → `EPD_GPIO_Init`（重新拉高 EN 并初始化 SPI）；不影响重载配置 |
| `nrf_drv_spi_uninit` 之后 | `EPD_driver.h` / 旧逻辑 | 新增 `nrf_delay_ms(2)` 只在断电后等待，不影响 SPI 事务 |

### 3.4 功耗分析

- 面板：EN 输出低 → 电源完全切断，比现状（EN 最后变高阻、可能被上拉微导通）功耗持平或更低。
- MCU：EN 推挽输出低，静态电流可忽略；LED 已 `EPD_LED_OFF()`；SPI 已 `nrf_drv_spi_uninit()`；未增加保持供电或定时唤醒。
- 时间：新增 2 ms 延时远小于原有 `nrf_delay_ms(200)`，不影响功耗与体验。

---

## 4. 验证计划（烧录后真机 / 照片对照）

### 4.1 必做用例

- **A1 断连前后对比度**：BLE 连接 → 推送「测试全黑」或同一张月历/天气 → 记录屏幕黑度（同机位拍照）→ 断开 BLE（或关闭 esp32c3）→ 再拍同一位置。通过标准：断连后不再出现 IMG_6979 的竖直分界/两块黑度差，黑度与断开前一致。
- **A2 日历/时钟自动断电**：设为 `MODE_CALENDAR` / `MODE_CLOCK`，等待一次刷新完成后的自动 `sleep + Uninit`（或强制触发），确认画面不发灰。
- **A3 重连恢复**：断开后重新连接 → `EPD_GPIO_Init` 拉高 EN → `INIT` + 推送/刷新正常，无花屏、无残余旧帧。
- **A4 功耗不增加**：测量 nRF52811 休眠电流（面板连接、EN 低），与修改前基线对比，应相等或略低；确认 EN 实测为低电平（不被上拉回弹）。
- **A5 回归**：清屏（白）、全屏纯黑测试图（Worker 管理页「测试全黑」）、全屏红/白、`CFG_ERASE`/引脚重载、OTA/DFU 升级流程正常。

### 4.2 失败后的备选（方案 B，暂不实施）

若 A1 后仍出现竖直分界/发灰（说明 `sleep()` 的 POF/DSLP 残余脉冲或 EN 断电后的回流是原因），再改为：`on_disconnect()` / `epd_gui_update()` 去掉 `drv->sleep()`，直接按新顺序拉低 EN 断电（等效拔排线，且省去 200 ms 延时，功耗更低）。方案 B 需另行确认后再改。

---

## 5. 任务清单与进度

> 图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞

| 任务 | 内容 | 状态 | 备注 |
|---|---|---|---|
| P-1 | 记录现象、拔排线对照实验与照片/亮度分析 | ✅ | 2026-12-19 完成；锁定断连断电顺序问题 |
| P-2 | 全屏纯黑隔离测试（Worker「测试全黑」，IMG_6979） | ✅ | 2026-12-19 完成：连接态全黑正常；断开后竖直分界两块（差 20~25 级），锁定带电复位泄放 |
| A-1 | 编写并评审方案 A 计划文档（本文件） | ✅ | 2026-12-19 |
| A-2 | 修改 `EPD-nRF5-selfuse/EPD/EPD_driver.c` 的 `EPD_GPIO_Uninit()` | ✅ | 2026-12-19 已合入：先断 EN（延时 2ms）→ 不拉低 RST/CS/DC → 控制线 DEFAULT → EN 保持输出低；无 EN 保持原逻辑；同步 `EPD/AGENTS.md` |
| A-3 | 通过 GitHub Actions 手动触发固件构建，产出 `*-full.hex` / `*-ota.zip` | ⬜ | 需在 CI 或另一台 build 机器编译，本机不 build |
| A-4 | 烧录/OTA 到 P1 真机，按 §4.1 拍照对比与测功耗 | ⬜ | A1~A4 |
| A-5 | 回归测试（清屏、测试全黑、红白、重载配置、OTA） | ⬜ | A5 |
| B-1 | （可选，仅当 A 不足）断连不调用 `sleep()`，直接按新顺序断电 | ⬜ | 需再次确认 |

---

## 6. 风险、回滚与待确认

- **风险**：EN 先断后控制线悬空，若模块 RST/CS 无上拉可能浮空，但此时 EN 已低、面板无电，控制器无效；重连时 `EPD_GPIO_Init()` 会重新配置所有引脚并把 RST 拉高，不影响后续初始化。为控制风险，无 EN 的板子保持原行为。
- **回滚**：仅回退 `EPD_GPIO_Uninit()` 一个函数即可恢复现状；不改协议、型号 ID、模板与 Worker 代码。
- **待办**：A-3~A-5 需用户 commit/push 后通过 GitHub Actions 手动触发固件构建，并烧录 P1 真机验证；若 A1 仍出现分界/发灰，再评估方案 B（需另行确认）。
