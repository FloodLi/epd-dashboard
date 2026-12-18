# nRF52811 蓝牙协议说明（EPD-nRF5-selfuse）

> 适用范围：`EPD-nRF5-selfuse` 仓库当前主线（nRF52811 + SoftDevice S112 v7.3.0 + SDK 17.1.0），
> 即 `Makefile.nRF52` / `-DS112` 这条构建路径。nRF51（S110）路径不在本文范围内。
>
> 本文所有结论均可在源码中定位，引用格式 `文件:行号` 相对于 `EPD-nRF5-selfuse/`。
> SDK 文件引用相对于 `EPD-nRF5-selfuse/SDK/17.1.0_ddde560/`。

---

## 0. 速查表（先给结论）

| 问题 | 结论 |
|---|---|
| 广播内容 | 广播包：完整设备名 `NRF_EPD_<MAC低两字节HEX>`；扫描响应：128-bit Service UUID |
| 广播间隔 | 1600 × 0.625 ms = **1000 ms**（即每秒 1 个广播包） |
| 单轮广播时长 | **120 秒**；超时后按配置进入「重新广播」或「System OFF」 |
| 是否支持配对/绑定 | **不支持**。收到配对请求直接回 `PAIRING_NOT_SUPP`，无 bonding、无白名单、全部特征 SEC_OPEN |
| 连接时交换什么 | MTU（目标 247）、首选连接参数（7.5–10 ms / SL 6 / 430 ms 超时）、PHY 请求（应答 AUTO）、通知订阅（订阅即刻收到 13 字节配置） |
| 定时休眠 | 有。**System OFF** 两种触发：`0x92 SYS_SLEEP` 命令；或广播 120 s 超时且 `display_mode==PICTURE` 且 `wakeup_pin!=0xFF` |
| 意外断开 | 不做主动重连（外设角色），但会立刻重新开始 120 s 快速广播，等待主机连回来 |
| 再次连接 vs 首次连接 | **完全一样**。无 bond、无系统属性缓存（CCCD 不保存），每次都要重新订阅、重新 `INIT` |
| 传完数据会自动断开吗 | **不会**。固件从不主动断开；由主机（浏览器）决定何时断 |
| 断开时做什么 | 屏驱动 `sleep()` → `nrf_delay_ms(200)` → `EPD_GPIO_Uninit()`（SPI 反初始化、引脚复位、EN 拉低、LED 灭）→ 重新广播 |
| 何时校准时间 | 只有主机发 `0x20 SET_TIME` 时。**连接本身不会自动对时**，`0x01 INIT` 只是把当前（可能错误的）时间报给主机 |
| 时间会丢吗 | 会。没有 RTC，`m_timestamp` 是 RAM 变量，任何复位/System OFF 唤醒后都回到硬编码初值 `1735689600` |

---

## 1. 广播（Advertising）

### 1.1 广播参数

| 参数 | 值 | 出处 |
|---|---|---|
| 广播类型 | 快速连接 + 可扫描的非定向广播（`ble_advertising_start(BLE_ADV_MODE_FAST)`） | `main.c:367-374` |
| 广播间隔 | `APP_ADV_INTERVAL = 1600`（单位 0.625 ms）→ **1000 ms** | `main.c:55`, `main.c:160`, `main.c:620` |
| 单轮广播时长 | `APP_ADV_TIMEOUT_IN_SECONDS = 120` → `ble_adv_fast_timeout = 12000`（单位 10 ms）→ **120 s** | `main.c:56`, `main.c:161`, `main.c:621` |
| 广播标志位 | `BLE_GAP_ADV_FLAGS_LE_ONLY_LIMITED_DISC_MODE` = `0x05`（LE Limited Discoverable + 不支持 BR/EDR） | `main.c:614` |

| 广播信道 | 37 / 38 / 39（2402 / 2426 / 2480 MHz），标准 BLE 轮转 | SoftDevice 行为 |
| 设备地址 | 芯片出厂 **public 地址**（`sd_ble_gap_addr_get`，未启用 privacy、未使用 random 地址） | `main.c:302-307` |

### 1.2 广播包里到底有什么

固件把数据分成**广播包（ADV_IND，≤31 字节）**和**扫描响应（SCAN_RSP，≤31 字节）**两段：

**广播包 `advdata`**（`main.c:612-614`）

```
Flags                : 0x05  (LE Limited Discoverable, BR/EDR Not Supported)
Complete Local Name  : "NRF_EPD_XXXX"
```

设备名在 `gap_params_init()` 中生成（`main.c:311`）：

```c
snprintf(device_name, 20, "%s_%02X%02X", DEVICE_NAME, addr.addr[1], addr.addr[0]);
```

`DEVICE_NAME` = `"NRF_EPD"`（`main.c:54`）。`addr.addr[1]` / `addr.addr[0]` 是蓝牙 MAC 的**低两个字节**
（小端数组的下标 0/1 即 MAC 的最后一字节和倒数第二字节）。

> 例：MAC = `C1:2A:3F:04:AB:CD` → 广播名 `NRF_EPD_CDAB`。
> 因此 **广播名唯一标识一台设备**，esp32c3 网关与 Worker 侧的设备寻址都用这个后缀（见 `esp32/AGENTS.md`）。

**扫描响应 `srdata`**（`main.c:616-617`）

```
Complete List of 128-bit Service UUIDs : 62750001-d828-918d-fb46-b6c11c675aec
```

即自定义 EPD 服务 UUID（`EPD/EPD_service.h:47-49` 的小端基址 `BLE_UUID_EPD_SVC_BASE` 经 `sd_ble_uuid_vs_add` 反推）。
主机（Web Bluetooth）的 `requestDevice({filters:[{services:[...]}]})` 就是靠它筛设备；
固件同时也声明了 `optionalServices` 之外的 DFU 服务 `0xFE59`，但**没有放进广播数据**，需主机主动发现。

注意：`include_appearance = false`（`main.c:613`），所以广播里没有 Appearance 字段；
Tx Power 字段也没有配置。实际长度：

- 广播包 = Flags（`1+1+1`=3 字节）+ 设备名（`1+1+12`=14 字节）= **17 字节**；
- 扫描响应 = UUID 列表（`1+1+16`=18 字节）= **18 字节**。

都在 31 字节上限内，余量充足。名字是 `NRF_EPD_` 前缀 8 字符 + 4 个十六进制字符。

### 1.3 什么时候广播

| 时机 | 代码 |
|---|---|
| 上电/复位后 | `main()` 末尾 `advertising_start()`（`main.c:728`） |
| 蓝牙断开后 | 由 `ble_advertising` 模块自动重启（`ble_advertising.c` 的 `on_disconnected` 以 `DIRECTED_HIGH_DUTY` 请求，未启用定向广播时 `adv_mode_next_avail_get` 回落到 `FAST`），`main.c:435-441` 的 `advertising_start()` 只在 `#if !defined(S112)` 分支才调用 |
| GPIO 唤醒后 | `gpiote_evt_handler()` → `advertising_start()`（`main.c:376-387`） |
| 广播超时且 `wakeup_pin == 0xFF` | `BLE_ADV_EVT_IDLE` 分支重新广播（`main.c:415-417`） |
| DFU 进入 bootloader 前 | 关闭「断开后广播」（`main.c:170-173`），避免抢占 bootloader |

### 1.4 120 秒广播超时之后（关键行为差异）

`on_adv_evt` 的 `BLE_ADV_EVT_IDLE` 分支（`main.c:404-422`）：

```c
if (m_epd.config.wakeup_pin != 0xFF) {
    if (m_epd.config.display_mode == MODE_PICTURE)
        sleep_mode_enter();                        // → System OFF
    else
        setup_wakeup_pin(m_epd.config.wakeup_pin); // 挂起 GPIO 电平检测，MCU 继续运行
} else {
    advertising_start();                           // 永久重复广播
}
```

三种结果：

| 场景 | 条件 | 结果 |
|---|---|---|
| A. 出厂/未配置 | `wakeup_pin == 0xFF`（`EPD_CFG_52811` 默认值，`EPD/EPD_service.c:27`） | **永远不休眠**，每 120 s 重开一轮广播，循环往复 |
| B. 相框模式 | `wakeup_pin != 0xFF` 且 `display_mode == MODE_PICTURE (0)` | **System OFF** 深度睡眠 |
| C. 日历/时钟模式 | `wakeup_pin != 0xFF` 且 `display_mode` 为 `MODE_CALENDAR (1)` / `MODE_CLOCK (2)` | 不睡。通过 GPIOTE 监听唤醒脚 **上升沿/高电平**（`GPIOTE_CONFIG_IN_SENSE_LOTOHI(false)`，`main.c:393`），MCU 保持运行继续走时钟 |

> 也就是说：**P1（日历屏）和 P4（时钟屏）默认不会因广播超时而休眠**，只有被显式配置了 `wakeup_pin`
> 并且切到图片模式才会。当前工作区计划的「P4 按键唤醒 + System OFF 省电」模式就是走场景 B。

---

## 2. 连接与「配对」

### 2.1 固件不支持配对 —— 这是设计而非缺陷

| 事件 | 固件响应 | 代码 |
|---|---|---|
| `BLE_GAP_EVT_SEC_PARAMS_REQUEST` | `sd_ble_gap_sec_params_reply(handle, BLE_GAP_SEC_STATUS_PAIRING_NOT_SUPP, NULL, NULL)` | `main.c:453-457` |
| `BLE_GATTS_EVT_SYS_ATTR_MISSING` | `sd_ble_gatts_sys_attr_set(handle, NULL, 0, 0)` —— 不保存任何系统属性 | `main.c:459-462` |
| 设备名可读性 | `BLE_GAP_CONN_SEC_MODE_SET_OPEN` | `main.c:301` |
| EPD 服务各特征 | `read_access / write_access / cccd_write_access` 全为 `SEC_OPEN` | `EPD/EPD_service.c:347-349`, `EPD_service.c:360` |
| DFU 服务特征 | 同为 `SEC_OPEN`（`ble_dfu_unbonded.c`） | SDK |
| 广播中的 bond 标志位 | **不含** `BLE_GAP_ADV_FLAG_BREDR_NOT_SUPPORTED` 之外的任何 bond 相关位，无 AddrType/IRK | `main.c:614` |

**结论**：设备是「开放式」的。任何 App（nRF Connect、Web Bluetooth、esp32c3）都能直接连接、
读写、订阅通知，不需要 PIN、不需要配对、不产生 bond。代价是**没有链路加密**——同频段的
攻击者可以嗅探到图像数据。数据本身（日历/时钟/公开图片）没有保密需求，因此可接受。

> 请注意：`sdk_config.h` 中 `NRF_DFU_BLE_BUTTONLESS_SUPPORTS_BONDS = 0` 也与这个无 bond 设计一致。
> 如果未来要给 P2 相册做加密，需要单独设计（当前 P2 走本地 NAS，不走公网，见 `AGENTS.md` §4.3）。

### 2.2 连接建立时交换的内容（按时间顺序）

```
① 主机发起 CONNECT_IND，选中连接间隔/延迟/超时（主机单方面决定，固件只能在之后协商）
② 固件 BLE_GAP_EVT_CONNECTED：记录 conn_handle，EPD_GPIO_Init()
③ GATT MTU 交换（固件主动发起，见 2.3）
④ PHY 更新请求（若主机发起）：固件应答 BLE_GAP_PHY_AUTO
⑤ 连接参数协商（5 秒后开始，见 2.4）
⑥ 主机发现服务 → 写 CCCD 打开通知 → 固件立即 notify 13 字节配置
⑦ 主机读 0x0003 特征得到固件版本 0x1a
⑧ 主机写 0x01 INIT → 固件 notify "mtu=.. rle=1" 与 "t=<ts>"
```

**② 连接即刻的动作**（`EPD/EPD_service.c:93-96`）

```c
static void on_connect(ble_epd_t* p_epd, ble_evt_t* p_ble_evt) {
    p_epd->conn_handle = p_ble_evt->evt.gap_evt.conn_handle;
    EPD_GPIO_Init();   // 给屏上电（ref-count 引用计数，见 EPD/EPD_driver.c）
}
```

注意 `EPD_GPIO_Init()` 会预先给墨水屏上电。这意味**只要连着蓝牙，屏就一直处于供电/可写状态**，
直到断开或进入睡眠。

### 2.3 MTU 协商

| 项 | 值 | 出处 |
|---|---|---|
| 固件声明最大 MTU | `NRF_SDH_BLE_GATT_MAX_MTU_SIZE = 247` | `SDK/17.1.0_ddde560/sdk_config.h:10083` |
| 主动发起交换 | `gatt_init()` 设 `att_mtu_periph_set(247)`；`nrf_ble_gatt.c` 在连接后自动调 `sd_ble_gattc_exchange_mtu_request` | `main.c:576-588` |
| 有效值 | `MIN(主机声明, 247)`，事件 `BLE_GATT_EVT_ATT_MTU_UPDATED` | `nrf_ble_gatt.c` |
| 单包最大载荷 | `max_data_len = att_mtu_effective - 3` → 244 字节 | `main.c:576-588` |
| 特征 max_len | 初始化时 `max_len = BLE_EPD_MAX_DATA_LEN = 247 - 3 = 244` | `EPD/EPD_service.h:56`, `EPD_service.c:341` |

Web Bluetooth 当前默认 MTU 为 247（Chrome），因此浏览器侧有效载荷 244 字节。
`0x01 INIT` 之后固件会把这个值以文本通知发出去：`"mtu=244 rle=1"`（`EPD/EPD_service.c:126-130`），
前端用它决定图像分块大小（`html/js/main.js` 中 `mtusize − 2`）。

### 2.4 连接参数协商

**首选参数**（`main.c:73-79`，通过 `sd_ble_gap_ppcp_set` 写入，`main.c:317-323`）：

| 参数 | 值 | 换算 |
|---|---|---|
| `min_conn_interval` | `MSEC_TO_UNITS(7.5, UNIT_1_25_MS)` | 7.5 ms |
| `max_conn_interval` | `MSEC_TO_UNITS(10, UNIT_1_25_MS)` | 10 ms |
| `slave_latency` | 6 | 最多跳过 6 个连接事件 |
| `conn_sup_timeout` | `MSEC_TO_UNITS(430, UNIT_10_MS)` | 430 ms |
| `NRF_SDH_BLE_GAP_EVENT_LENGTH` | 6（单位 1.25 ms）| 每连接事件预留 7.5 ms |

**协商节奏**（`main.c:355-364`，交给 `ble_conn_params` 模块）：

| 参数 | 值 | 说明 |
|---|---|---|
| `start_on_notify_cccd_handle` | `BLE_GATT_HANDLE_INVALID` | **连接后立即开始协商**，不等待 CCCD 订阅 |
| `first_conn_params_update_delay` | `TIMER_TICKS(5000)` | 首次 `sd_ble_gap_conn_param_update` 在连接后 5 s |
| `next_conn_params_update_delay` | `TIMER_TICKS(30000)` | 若被拒，每 30 s 重试 |
| `max_conn_params_update_count` | 3 | 重试 3 次 |
| `disconnect_on_fail` | `false` | —— 但下方的事件处理仍然会断开 |

**失败处理**（`main.c:336-338`）：

```c
case BLE_CONN_PARAMS_EVT_FAILED:
    sd_ble_gap_disconnect(m_conn_handle, BLE_HCI_CONN_INTERVAL_UNACCEPTABLE); // 0x3B
```

即：若 3 次协商都被主机拒绝，**固件会主动断开连接**，错误码 `0x3B`。

> 实践提示：iOS 对连接参数比较挑剔（常拒绝 7.5 ms 下限），一旦被拒三次，iOS 上会表现为「连上 90 秒左右自己断开」。
> Android / Chrome / esp32c3 一般接受。
> 另外 `ble_conn_params.c` 的 `is_conn_params_ok()` 对 `MAX_SLAVE_LATENCY_DEVIATION = 499`、
> `MAX_SUPERVISION_TIMEOUT_DEVIATION = 65535` 的容差极大，**实际只有连接间隔会被重新协商**，
> slave latency 与 supervisor timeout 基本沿用主机 CONNECT_IND 里的值。

### 2.5 通知订阅与「13 字节隐式契约」

`EPD/EPD_service.c:272-291`：主机写 CCCD 使能通知的那一刻，固件**立即**推送整个 `epd_config_t`（13 字节原始结构体）：

```c
if (ble_srv_is_notification_enabled(p_evt_write->data)) {
    p_epd->is_notification_enabled = true;
    ble_epd_string_send(p_epd, (uint8_t*)&p_epd->config, sizeof(epd_config_t));
}
```

字段顺序（`EPD/EPD_config.h:6-20`，即协议顺序）：

| 偏移 | 字段 | `EPD_CFG_52811` 默认值 |
|---|---|---|
| 0 | `mosi_pin` | 0x14 |
| 1 | `sclk_pin` | 0x13 |
| 2 | `cs_pin` | 0x06 |
| 3 | `dc_pin` | 0x05 |
| 4 | `rst_pin` | 0x04 |
| 5 | `busy_pin` | 0x03 |
| 6 | `bs_pin` | 0x02 |
| 7 | `model_id` | 0x02 |
| 8 | `wakeup_pin` | **0xFF**（未配置） |
| 9 | `led_pin` | 0x12 |
| 10 | `en_pin` | 0x07 |
| 11 | `display_mode` | ← 由 `ble_epd_init` 补 `MODE_CALENDAR`（`EPD_service.c:399`） |
| 12 | `week_start` | ← 由 `ble_epd_init` 补 `0`（`EPD_service.c:400`） |

> 注意：默认数组只给了 11 个数（`EPD/EPD_service.c:27`），后两个字节由 `memset(..., 0xFF)` + 兜底逻辑补上。
>
> 前端 `handleNotify` 以 `idx == 0`（订阅后第一条通知）判定它是配置结构体，后续通知才按文本解析。
> **这是隐式契约：改 `epd_config_t` 布局或字节数会同时破坏前端。** 新增字段必须加在末尾并让前端兼容。
> 详见 `EPD-nRF5-selfuse/AGENTS.md` §6「新增配置项」。

### 2.6 版本特征

`0x0003` 特征，1 字节，**只读**，值为 `APP_VERSION = 0x1a`（`EPD/EPD_service.h:45`, `EPD_service.c:354-360`）。
前端解码成 `1.10`（高半字节 / 低半字节）并显示。若读不到（旧固件无此特征），前端会提示升级。

---

## 3. 休眠

固件有**两层**语义完全不同的「休眠」：

| 命令/场景 | 对象 | MCU | 屏幕 IC | 唤醒方式 |
|---|---|---|---|---|
| `0x06 SLEEP` | **只睡屏幕** | 继续运行 | `DSLP 0xA5`（UC81xx） | 下次 `INIT` / `REFRESH` |
| `0x92 SYS_SLEEP` | **整机 System OFF** | 停止（电流 ~µA） | 依赖前序操作 | 仅 `wakeup_pin` 电平/复位 |
| 广播超时（场景 B） | 整机 System OFF | 同上 | 同上 | 同上 |

### 3.1 System OFF 的进入路径

两条路径最终都汇入 `sleep_mode_enter()`（`main.c:260-267`）：

```c
void sleep_mode_enter(void) {
    NRF_LOG_DEBUG("Entering deep sleep mode\n");
    NRF_LOG_FINAL_FLUSH();
    nrf_delay_ms(100);
    ble_epd_sleep_prepare(&m_epd);                    // LED 灭 + 配置唤醒脚 SENSE_HIGH
    nrf_pwr_mgmt_shutdown(NRF_PWR_MGMT_SHUTDOWN_GOTO_SYSOFF);
}
```

`ble_epd_sleep_prepare()`（`EPD/EPD_service.c:365-372`）：

```c
EPD_LED_OFF();
if (p_epd->config.wakeup_pin != 0xFF) {
    nrf_gpio_cfg_sense_input(p_epd->config.wakeup_pin, NRF_GPIO_PIN_NOPULL, NRF_GPIO_PIN_SENSE_HIGH);
}
```

`nrf_pwr_mgmt_shutdown(GOTO_SYSOFF)` 最终调 `sd_power_system_off()`，**此函数不返回**。

**触发方式汇总**：

1. **主机命令** `0x92 SYS_SLEEP`（`EPD/EPD_service.c:244-246`），随时可用，不受模式/配置限制。
2. **广播 120 s 超时 + `wakeup_pin != 0xFF` + `display_mode == MODE_PICTURE`**（`main.c:410-412`）。

> 注意路径 2 有**两个前置条件**。出厂默认 `wakeup_pin = 0xFF`，因此**新设备永远不会自动休眠**，
> 会无限循环广播。这是有意的：避免设备「睡死」后找不到。P1/P2/P3/P4 若要进入低功耗形态，
> 必须先通过 `0x00 SET_PINS`（带第 9 字节 `en_pin`）或 `0x90 SET_CONFIG` 写入非 `0xFF` 的 `wakeup_pin`。

### 3.2 休眠后如何唤醒

| 唤醒源 | 条件 | 结果 |
|---|---|---|
| `wakeup_pin` 高电平 | System OFF 下 GPIOTE `SENSE_HIGH` 检测 | 整机复位式唤醒（RAM 丢失）→ 从 `main()` 重新开始 |
| 外部复位/NFC | 硬件 | 同上 |
| 看门狗 | **不会**。System OFF 下 WDT 暂停 | —— |

唤醒后 `main()` 会重新初始化一切并开始广播；`m_timestamp` 回到 `1735689600`（`main.c:99`），
**时间必须由主机重新 `0x20 SET_TIME` 校准**（见第 6 节）。

> 这也是 `Doc/PLAN-Firmware-battery-and-slim.md` 中记录的已知限制：
> 「P4 每次被 wakeup_pin 唤醒后，时间是错的，必须重新 SET_TIME」。

### 3.3 看门狗

| 参数 | 值 | 出处 |
|---|---|---|
| 超时 | `WDT_CONFIG_RELOAD_VALUE = 60000` ms = **60 s** | `SDK/17.1.0_ddde560/sdk_config.h:5389` |
| 休眠行为 | `WDT_CONFIG_BEHAVIOUR = 0`（SLEEP/HALT 下暂停） | `sdk_config.h:5380` |
| 喂狗节奏 | `app_feed_wdt()` 基于 `timestamp()` 限流，**每 30「时间秒」喂一次** | `main.c:132-138` |
| 主动喂狗点 | RLE 解压循环每块一次（`EPD/EPD_service.c:227`）；GUI 整屏绘制完成后一次（`EPD_service.c:85`） | |

> 因为喂狗用的是 `m_timestamp`（软件计数）而不是真实时间，若 `m_timestamp` 长时间不递增，
> 看门狗不会饿死。反过来，长时间阻塞的图像传输由循环内的 `app_feed_wdt()` 兜底——
> **新增耗时 > 30 s 的阻塞路径时必须手动喂狗**。
>
> 复位原因若为 `NRF_POWER_RESETREAS_DOG_MASK`（被狗咬），`main()` 会强制 `MODE_CALENDAR` 并立即整屏重绘
> （`main.c:732-733`），作为渲染超时的自愈路径。

---

## 4. 意外断开

### 4.1 固件做了什么

**断开事件** `BLE_GAP_EVT_DISCONNECTED`（`main.c:435-441`）：

```c
m_conn_handle = BLE_CONN_HANDLE_INVALID;
#if !defined(S112)
advertising_start();
#endif
```

S112 构建下**这里不调用** `advertising_start()`——重启广播由 `ble_advertising` 模块的
`on_disconnected()` 自动完成：它以 `BLE_ADV_MODE_DIRECTED_HIGH_DUTY` 发起请求，
若定向广播未启用（本固件确实未启用），`adv_mode_next_avail_get()` 回落到 `BLE_ADV_MODE_FAST`，
即**重新开始 120 秒快速广播**。

**服务层清理** `EPD/EPD_service.c:103-111`：

```c
static void on_disconnect(ble_epd_t* p_epd, ble_evt_t* p_ble_evt) {
    p_epd->conn_handle = BLE_CONN_HANDLE_INVALID;
    if (p_epd->epd) {
        p_epd->epd->drv->sleep(p_epd->epd);   // 屏 IC 进 DSLP
        nrf_delay_ms(200);
    }
    EPD_GPIO_Uninit();                        // 释放 SPI / 引脚 / 断电
}
```

### 4.2 断开的触发源（固件侧）

| 场景 | 行为 | 代码 |
|---|---|---|
| 主机主动断 | 正常断开 | —— |
| 链路丢失 / 主机离开 | 由主机侧 supervision timeout（本固件首选 430 ms，实际值以 CONNECT_IND 为准）触发 | 链路层 |
| 连接参数协商 3 次失败 | 固件 `sd_ble_gap_disconnect(..., 0x3B)` | `main.c:336-338` |
| GATT 客户端超时 | `BLE_GATTC_EVT_TIMEOUT` → 断开（`0x13` Remote User Terminated） | `main.c:464-468` |
| GATT 服务端超时 | `BLE_GATTS_EVT_TIMEOUT` → 断开（`0x13`） | `main.c:470-474` |
| 进入 DFU bootloader | 先关广播后断开 | `main.c:170-179` |
| 收到 `0x91 SYS_RESET` / `0x99 CFG_ERASE` | 直接复位，等效断开 | `EPD/EPD_service.c:248-260` |
| 收到 `0x92 SYS_SLEEP` | System OFF，等效断开 | `EPD/EPD_service.c:244-246` |

### 4.3 会自动重连吗

**不会。** 外设角色没有「主动发起连接」的能力，`PERIPHERAL_LINK_COUNT = 1`、`CENTRAL_LINK_COUNT = 0`。
固件能做的只有「重新广播等待主机连回来」。

实际重连由主机侧实现：

- **Web 上位机**：`html/js/main.js` 注册了 `gattserverdisconnected` 监听，只更新 UI（连接按钮变回「连接」），
  **不自动重连**。用户需手动再点一次「连接」。
- **esp32c3 网关**（计划中）：需自行实现指数退避重连 + 重连后重新握手（见 `esp32/AGENTS.md`、`AGENTS.md` §7「实现注意」）。

### 4.4 「再次连接」和「首次连接」一样吗

**完全一样。** 逐项对比：

| 状态 | 是否跨连接保留 | 原因 |
|---|---|---|
| Bond / 密钥 | ❌ 从不产生 | 不支持配对（§2.1） |
| CCCD 订阅状态 | ❌ 不保存 | `BLE_GATTS_EVT_SYS_ATTR_MISSING` 时 `sys_attr_set(NULL, 0, 0)`（`main.c:459-462`）→ 每次都触发，说明每次都是「无系统属性」的裸连接 |
| MTU | ❌ 重新协商 | 每次连接都发起交换 |
| 连接参数 | ❌ 重新协商 | 初始值取 CONNECT_IND，5 s 后重新申请 |
| `is_notification_enabled` | ❌ | 只在 CCCD 写入时置 true（`EPD/EPD_service.c:275-285`） |
| **`m_timestamp` 时间** | ✅ 保留 | 只要 MCU 没复位，1 s 定时器一直在跑（`main.c:222-228`） |
| **FDS 配置**（`epd_config_t`） | ✅ 保留 | 掉电保存在 flash（`EPD/EPD_config.c`） |
| **屏幕当前显示内容** | ✅ 保留 | 墨水屏断电保持图像 |
| **`p_epd->epd` 驱动指针** | ✅ 保留 | 指向静态 `epd_models[]` 元素 |

**实践结论**：每次重连后主机**必须**重新 `startNotifications()`（否则收不到 `mtu=` / `t=` 通知）
并重新写 `0x01 INIT`。Web 前端 `connect()` 正是这么做的（`html/js/main.js:455-464`）：
`startNotifications()` → `write(EpdCmd.INIT)`。

> 有一处细节值得注意：`on_disconnect` 会调用 `drv->sleep()`，但**不会**清空 `p_epd->epd`。
> 因此重连后若主机跳过 `INIT` 直接 `WRITE_IMAGE`，固件会往一块已睡着的屏写 RAM——
> 不会崩，但必须补一次 `INIT`（内部会做硬件 reset + 上电）或 `REFRESH` 才能正常显示。

---

## 5. Web 上位机传完数据后会不会断开

### 5.1 数据流

`sendimg()` 的完整序列（`html/js/main.js`）：

```
0x01 INIT            → 固件 notify "mtu=.. rle=1" + "t=<ts>"
0x30 WRITE_IMAGE ×N  → 每块 ≤ (mtu−2) 字节，RLE 压缩，以完整编码单元结尾
0x05 REFRESH         → 整屏刷新
（结束，不断开）
```

**固件在整个过程中从不主动断开。** 传完图像后连接保持，直到：

| 断开方式 | 触发方 |
|---|---|
| 用户点「断开」 | 前端 `disconnect()` → `bleDevice.gatt.disconnect()`（`html/js/main.js:346-356`） |
| 关闭/刷新网页 | 浏览器释放 GATT，触发 `gattserverdisconnected` |
| 走远超时 | 链路 supervision timeout |
| 主机发起重连 | `preConnect()` 检测到已连接会先 `gatt.disconnect()` |
| 进入 DFU / 系统复位 / 休眠 | 固件侧（§4.2） |

### 5.2 断开时固件执行的完整动作（顺序）

```
1. BLE_GAP_EVT_DISCONNECTED
      └── main.c:435-441        m_conn_handle = INVALID
2. ble_advertising on_disconnected
      └── 重新以 FAST 模式广播（120 s），清空 peer_address
3. EPD_service on_disconnect
      ├── p_epd->conn_handle = INVALID
      ├── drv->sleep(epd)        屏 IC：PowerOff → delay(100) → DSLP 0xA5
      │                          （SSD16xx 走 SLEEP_MODE + deep sleep）
      ├── nrf_delay_ms(200)      等待屏完成掉电序列
      └── EPD_GPIO_Uninit()      SPI 反初始化；DC/CS/RST 拉低；EN 拉低（屏断电）；
                                 LED 灭；所有引脚恢复 DEFAULT
4. 120 s 后回到 §1.4 的三分支（重新广播 / System OFF / 挂唤醒脚）
```

`EPD_GPIO_Uninit()` 是**引用计数**的（`EPD/EPD_driver.c` 的 `m_driver_refs`）：
只有当引用计数归零时才会真正释放 SPI 与引脚。`epd_gui_update()` 内部的 `Init/Uninit`
与连接保持的引用互不干扰。

### 5.3 断开后的设备状态

- 屏幕：**图像保持**（墨水屏双稳态），IC 进入 deep sleep，功耗 ~µA 级。
- MCU：若未被休眠，继续跑 1 s 定时器，按 `display_mode` 定时重绘
  （`MODE_CALENDAR` 零点、`MODE_CLOCK` 每分钟，`EPD/EPD_service.c:431-438`）。
- 广播：120 s 窗口内可再次连接；窗口关闭后按 §1.4 分支处理。

---

## 6. 时间校准

### 6.1 固件没有 RTC，也没有 NTP

| 事实 | 代码 |
|---|---|
| `m_timestamp` 是普通 RAM 变量，初值**硬编码** `1735689600`（2025-01-01 00:00:00 UTC） | `main.c:99` |
| 每秒由 `app_timer` 自增 1 | `main.c:222-228` |
| `set_timestamp()` 仅重置计数并重启定时器，**不写任何硬件 RTC** | `main.c:125-130` |
| 复位 = 时间归零 | `m_timestamp` 无 `retained`/FDS 保存 |
| System OFF 唤醒 = 时间归零 | 同上 |

芯片有 RTC 外设，但本固件用 `app_timer2`（RTC1）只做**相对计时**，不维护日历。

### 6.2 唯一的时间来源：`0x20 SET_TIME`

`EPD/EPD_service.c:192-203`：

```c
uint32_t timestamp = (p_data[1] << 24) | (p_data[2] << 16) | (p_data[3] << 8) | p_data[4];  // 大端 unix
timestamp += (length > 5 ? (int8_t)p_data[5] : 8) * 60 * 60;                                 // 时区，默认 +8
set_timestamp(timestamp);
epd_update_display_mode(p_epd, length > 6 ? (display_mode_t)p_data[6] : MODE_CALENDAR);
ble_epd_on_timer(p_epd, timestamp, true);   // 立即整屏重绘
```

载荷格式：

| 偏移 | 长度 | 含义 |
|---|---|---|
| 0 | 1 | `0x20` |
| 1–4 | 4 | Unix 时间戳（秒），**大端** |
| 5 | 1（可选） | 时区，`int8`，单位**小时**（`+8` = 东八区）。缺省 `+8` |
| 6 | 1（可选） | `display_mode`：0=PICTURE, 1=CALENDAR, 2=CLOCK。缺省 `MODE_CALENDAR` |

**时区处理是「折叠进时间戳」**：固件把 `ts + tz*3600` 直接存成「本地墙钟的 unix 表示」，
渲染层 `GUI/Lunar.c` 的 `transformTime()` 不做任何时区换算，直接把数值当作 UTC 拆年月日。
所以显示的是本地时间——但这也意味着**修改时区会整体平移时间**，不区分夏令时。

写完时间后固件会立即触发一次整屏重绘（`force_update = true`）。

### 6.3 每次蓝牙连接会自动对时吗

**不会。** 这一点最容易被误解，逐条澄清：

| 动作 | 是否设置时间 |
|---|---|
| 蓝牙连接建立 | ❌ |
| 订阅通知（CCCD 写入） | ❌ 只推送 13 字节**配置**，不含时间 |
| 写 `0x01 INIT` | ❌ 只**上报**当前时间 `"t=<ts>"`（`EPD_service.c:120-124`），**不设置** |
| 读 `0x0003` 版本 | ❌ |
| Web 前端 `connect()` | ❌ 只 `startNotifications` + `INIT`，不调 `syncTime` |
| 用户点「同步时间」按钮 | ✅ `syncTime()` → `0x20 SET_TIME` |
| esp32c3 网关连接后 | 需网关**主动**发 `0x20`（`esp32/AGENTS.md`、`Doc/PLAN-Worker.md` 中已规定） |

也就是说：**「对时」是一个必须由主机显式执行的动作**，固件只被动接受。
Web 前端的 `syncTime(mode)`（`html/js/main.js:163`）就是从浏览器取本地时间构造载荷：

```js
[ts>>24, ts>>16, ts>>8, ts, -(new Date().getTimezoneOffset()/60), mode]
```

### 6.4 时钟精度

| 项 | 值 | 影响 |
|---|---|---|
| LFCLK 源 | `NRF_SDH_CLOCK_LF_SRC = 0`（**内部 RC**，非外部 32.768 kHz 晶振） | `sdk_config.h:10555` |
| 校准间隔 | `RC_CTIV = 16` → 16 × 0.25 s = **4 s** | `sdk_config.h:10560` |
| 温漂校准 | `RC_TEMP_CTIV = 2` → 温度变化 0.5 °C 时每 **8 s** 强制校准一次 | `sdk_config.h:10568` |
| 声明精度 | `NRF_SDH_CLOCK_LF_ACCURACY = 1`（500 ppm） | `sdk_config.h:10587` |
| SDK 要求 | nRF52 上 RC 源必须至少每 8 s 校准一次才能保证 ±500 ppm | `nrf_sdm.h:241-265` |

按 500 ppm 计，**每天最大漂移约 43 秒**，每月约 22 分钟。实际通常好于标称值，但对「分钟级」时钟显示
（`MODE_CLOCK` 每分钟重绘）来说，**长期离网运行会明显走偏**。

> **建议**：esp32c3 网关每次连接（或每次唤醒）都应无条件发一次 `0x20 SET_TIME`，
> 把对时做成「连接握手的一部分」，而不是可选项。这也是 `Doc/PLAN-Worker.md` 中网关协议的既定做法。
>
> 若未来需要更高精度，可选方案：换外部 32.768 kHz 晶振（`NRF_CLOCK_LF_SRC_XTAL`，精度可达 ±20 ppm），
> 或在网关侧定期校时（当前低成本方案）。

### 6.5 定时刷新与时间的关系

`ble_epd_on_timer()`（`EPD/EPD_service.c:431-438`）：

```c
if (force_update
    || (display_mode == MODE_CALENDAR && timestamp % 86400 == 0)
    || (display_mode == MODE_CLOCK    && timestamp % 60 == 0))
```

注意 `timestamp` 是**已经折叠了时区的本地墙钟值**，所以：
- `% 86400 == 0` 对应**本地**零点；
- `% 60 == 0` 对应本地时间的整分钟。

由于 `m_timestamp` 每秒只自增 1（不做补偿），上述判断是「恰好命中」，不做跨秒检测。
如果 `set_timestamp()` 恰好在某一秒中间调用，整分钟重绘会持续对齐到这一秒——**精度依赖初始对时时刻**。

---

## 7. 附录：完整命令表

命令走命令特征 `62750002-…`，首字节为 opcode。命令特征同时支持
`write` 与 `write_wo_resp`（`EPD/EPD_service.c:345-346`），Web Bluetooth 默认用 `writeValueWithResponse`。

| Opcode | 名称 | 载荷 | 长度下限 | 行为 | 会持久化？ |
|---|---|---|---|---|---|
| `0x00` | SET_PINS | mosi,sclk,cs,dc,rst,busy,bs[,en] | 8 | 写引脚配置 → FDS → 重载 GPIO | ✅ |
| `0x01` | INIT | `[model_id]` | 0 | `epd_init()`（硬件 reset + 上电）；notify `mtu=<n> rle=1` 与 `t=<ts>`；model 变化则持久化 | ✅（若 model 变） |
| `0x02` | CLEAR | `[refresh]` | 0 | 切 PICTURE 模式；`drv->init()` + `drv->clear()` | ✅（模式） |
| `0x03` | SEND_COMMAND | `cmd` | 2 | 直通驱动 IC（调试用） | ❌ |
| `0x04` | SEND_DATA | `data...` | 1 | 直通驱动 IC（调试用） | ❌ |
| `0x05` | REFRESH | — | 0 | 切 PICTURE 模式 + `drv->refresh()` | ✅（模式） |
| `0x06` | SLEEP | — | 0 | **仅屏 IC** 进 deep sleep，MCU 不休眠 | ❌ |
| `0x20` | SET_TIME | `ts(4B BE)[,tz(1B int8)][,mode]` | 5 | 设置时间 + 可选切模式 + **立即重绘** | ✅（模式） |
| `0x21` | SET_WEEK_START | `0..6` | 2 | 周起始日，值 < 7 才接受 | ✅ |
| `0x30` | WRITE_IMAGE | `flags, data...` | 3 | 写图像 RAM，见 §7.1 | ❌ |
| `0x90` | SET_CONFIG | 原始 `epd_config_t`（≤13 B） | 2 | 整包覆盖配置 | ✅ |
| `0x91` | SYS_RESET | — | 0 | `nrf_pwr_mgmt_shutdown(RESET)` | —— |
| `0x92` | SYS_SLEEP | — | 0 | **System OFF**，不返回 | —— |
| `0x99` | CFG_ERASE | — | 0 | 擦 FDS 记录 → delay 100 ms → 复位 | —— |

> 所有命令的入参长度校验都是 `if (length < n) return;` 风格。**新增 opcode 必须避开上表已用值**，
> 并在 `enum EPD_CMDS`（`EPD/EPD_service.h:63-81`）里登记。

### 7.1 WRITE_IMAGE 的 flags

`EPD/EPD_service.c:213-236`：

| bit | 含义 |
|---|---|
| 0 | `0` = 黑白面（black/white plane），`1` = 彩色面（red/yellow plane） |
| 1 | `1` = 本块是第一块（触发窗口设置） |
| 2 | `1` = 本块数据是 RLE 压缩的 |

前端构造（`html/js/main.js`）：

```js
flags = (bw ? 0x00 : 0x01) | (i === 0 ? 0x02 : 0) | (useRle ? 0x04 : 0)
```

### 7.2 RLE 编解码契约（三处必须一致）

`EPD/EPD_service.c:34-56` 的 `rle_decompress_from()`：

- `control & 0x80` → **重复段**：长度 `(control & 0x7F) + 3`，后跟 **1 字节**重复值
  （即长度范围 3..130）；
- 否则 → **字面量段**：长度 `control + 1`，后跟该数量字节（即长度范围 1..128）。

重要约束：

1. 固件逐块解压到 **255 字节栈缓冲**（`uint8_t rle_out[UINT8_MAX]`）再 `write_ram`；
   放不下时提前 `break`，等下一轮循环继续（`src_pos` 保留进度）。
2. 每个 BLE 块**必须以完整的编码单元结尾**，否则半截单元会被丢弃。
3. 实现方：固件 `EPD_service.c` ↔ 前端 `html/js/rle.js` ↔ esp32c3 网关。**任一侧改动必须同步其余两侧。**

### 7.3 自定义 UUID

| 项 | 值 |
|---|---|
| 服务 | `62750001-d828-918d-fb46-b6c11c675aec` |
| 命令特征（notify/write/write_wo_resp） | `62750002-d828-918d-fb46-b6c11c675aec` |
| 版本特征（read） | `62750003-d828-918d-fb46-b6c11c675aec` |
| DFU 服务（不进广播） | `0xFE59`（Nordic DFU） |
| DFU 无绑定按钮特征 | `8EC90003-F315-4F60-9FB8-838830DAEA50`（write + indicate，SEC_OPEN） |

> 改服务 UUID 会让已发布网页搜不到新设备、已出厂设备在旧网页上失联。**视作协议红线。**

---

## 8. 时序图：一次完整的「连接 → 传图 → 断开」

```
主机                                         nRF52811
 │                                              │
 ├──── CONNECT_IND ────────────────────────────▶│  LED 熄灭前仍广播
 │◀─── CONNECTION COMPLETE ─────────────────────┤  main.c:430  → EPD_GPIO_Init()
 │                                              │
 │◀─── ATT_MTU_REQUEST ─────────────────────────┤  nrf_ble_gatt：请求 247
 ├──── ATT_MTU_RESPONSE ────────────────────────▶│  max_data_len = MTU-3
 │                                              │
 │        （约 5 s 后）                          │
 │◀─── L2CAP CONN_PARAM_UPDATE_REQ ─────────────┤  7.5–10 ms / SL6 / 430 ms
 ├──── 接受 ────────────────────────────────────▶│  （被拒×3 → 0x3B 断开）
 │                                              │
 ├──── 发现服务 / 写 CCCD ──────────────────────▶│
 │◀─── NOTIFY: 13B epd_config_t ────────────────┤  EPD_service.c:281
 ├──── READ 0x0003 ────────────────────────────▶│
 │◀─── 0x1a ────────────────────────────────────┤
 ├──── WRITE 0x01 INIT ────────────────────────▶│  epd_init()：硬件 reset + 上电
 │◀─── NOTIFY: "mtu=244 rle=1" ─────────────────┤
 │◀─── NOTIFY: "t=1735689600" ──────────────────┤
 │                                              │
 ├──── WRITE 0x20 SET_TIME ────────────────────▶│  set_timestamp() → 立即整屏重绘
 │                                              │
 ├──── WRITE 0x30 WRITE_IMAGE ×N ──────────────▶│  RLE 解压 → write_ram（每块 app_feed_wdt）
 ├──── WRITE 0x05 REFRESH ─────────────────────▶│  DRF + 等待 BUSY
 │                                              │
 ├──── （用户点断开 / 关闭网页）                  │
 │◀────────────  DISCONNECT  ───────────────────┤
 │                                              │  1) drv->sleep()  → DSLP 0xA5
 │                                              │  2) delay 200 ms
 │                                              │  3) EPD_GPIO_Uninit()：SPI 释放、EN 拉低
 │                                              │  4) 重新 FAST 广播（120 s）
 │                                              │  5) 120 s 后 → 重新广播 / System OFF
```

---

## 9. 已知限制与建议

| # | 限制 | 影响 | 建议 |
|---|---|---|---|
| 1 | 无配对/加密 | 图像可被嗅探 | 公开内容可接受；P2 相册走本地网络（已定） |
| 2 | 无 bond，CCCD 每次重置 | 每次连接都得重新订阅 + INIT | 网关把「订阅 + INIT + SET_TIME」封成固定握手 |
| 3 | 时间靠主机显式设置 | 复位/唤醒后时间错误 | 网关每次连上无条件发 `SET_TIME` |
| 4 | 内部 RC，500 ppm | 每天最多漂移 ~43 s | 网关定期校时；必要时换外部 32.768 kHz 晶振 |
| 5 | 出厂 `wakeup_pin = 0xFF` | 新设备永不休眠，一直广播 | 部署时显式下发 `wakeup_pin`（P4 时钟模式必需） |
| 6 | 连接参数被拒 3 次会主动断开 | iOS 上可能连 90 s 后掉线 | 针对 iOS 放宽 `MIN_CONN_INTERVAL` 到 15 ms |
| 7 | 广播名只取 MAC 低 2 字节 | 理论上 65536 台内可能重名 | 当前 <10 台规模无影响；网关侧仍以 MAC 精确认设备 |
| 8 | 断开后屏 IC 已睡 | 重连后跳过 INIT 会导致写 RAM 无效 | 协议层强制「连上先 INIT」 |
| 9 | `epd_config_t` 13 字节隐式契约 | 改结构破坏前端 | 新字段只加末尾，前端兼容 |

---

## 10. 参考

- `EPD-nRF5-selfuse/main.c` —— 广播、GAP、连接参数、休眠、看门狗、DFU
- `EPD-nRF5-selfuse/EPD/EPD_service.c` —— GATT 服务、命令解析、RLE、通知语义
- `EPD-nRF5-selfuse/EPD/EPD_config.h` —— 配置结构体布局（协议的一部分）
- `EPD-nRF5-selfuse/html/js/main.js` —— 上位机命令封装、分块与连接流程
- `EPD-nRF5-selfuse/AGENTS.md` §5.2 / §5.3 / §5.6 —— 命令表、RLE 契约、配置持久化
- `SDK/17.1.0_ddde560/components/ble/ble_advertising/ble_advertising.c` —— 断开后广播重启逻辑
- `SDK/17.1.0_ddde560/components/ble/common/ble_conn_params.c` —— 参数协商与容差
- `SDK/17.1.0_ddde560/components/ble/nrf_ble_gatt/nrf_ble_gatt.c` —— MTU 交换
- `SDK/17.1.0_ddde560/components/softdevice/s112/headers/nrf_sdm.h:241-265` —— RC 校准要求
- 相关计划：`Doc/PLAN.md`、`Doc/PLAN-Worker.md`、`Doc/PLAN-Firmware-battery-and-slim.md`
