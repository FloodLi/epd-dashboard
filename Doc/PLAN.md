# EPD-nRF5-selfuse 开发计划书

> 仓库：`FloodLi/EPD-nRF5-selfuse`（fork 自 `tsl0922/EPD-nRF5`）
> 开发分支：`dev`（默认分支，`main` 为 fork 上游镜像；当前 `dev` 与 `origin/main` 一致，fork 点 `06e5711 update ota script`）
> 开发环境：macOS + VS Code
> 打包方式：GitHub Actions
> 计划制定日期：2026-12-10
> 存放位置：本文件放在**仓库外**（`epd-dashboard/Doc/PLAN.md`），不提交到 GitHub

---

## 0. 目标

在 fork 项目基础上，为本人的 4 块墨水屏补齐驱动，并把固件编译 / 打包迁移到 GitHub Actions（不依赖 Windows）。四块屏：

| # | 尺寸 | 分辨率（面板原生） | 颜色 | 驱动 IC |
|---|---|---|---|---|
| P1 | 5.83" | 648 × 480 | 黑白红 | UC8179 |
| P2 | 3.98" | 552 × 768 | 黑白红黄 | JD79665 |
| P3 | 2.9" | 296 × 128 | 黑白红 | SSD1675A |
| P4 | 2.9" | 296 × 128 | 黑白 | SSD1608 |

---

## 1. 现状盘点（已核对，2026-12-10）

### 1.1 仓库/构建
- [x] `dev` 与 `origin/main` 一致；SDK 全部入库：`SDK/17.1.0_ddde560`（1624 个文件已跟踪）+ `SDK/12.3.0_d7731ad`。
- [x] 软设备：`SDK/17.1.0_ddde560/components/softdevice/s112/hex/s112_nrf52_7.3.0_softdevice.hex`（对应 OTA 里 `sd-req/sd-id = 0x126`）。
- [x] 链接脚本已存在：`SDK/17.1.0_ddde560/gcc_nrf52.ld`。
- [ ] **没有 ARM GCC 固件 Makefile**：根目录 `Makefile` 仅编译 Windows GUI 模拟器（`-lgdi32 -mwindows`，产物 `emulator.exe`）。固件目前只能靠 `Keil/*.uvprojx`（Windows-only）编译。
- [ ] `tools/bin/` 只有 Windows 版 `bdfconv.exe / mergehex.exe / nrfutil.exe`；`tools/*.bat` 为 Windows OTA 脚本。

### 1.2 现有 CI（`.github/workflows/`）
- [x] `build.yml`：`windows-latest` + MSYS2，`make` → 只产出 **emulator.exe**（不是固件）。
- [x] `static.yml`：`push` 到 **main** 且 `html/**` 变更时，把 `html/` 发布到 GitHub Pages。
  - ⚠️ 由于开发在 `dev`，html 改动不会触发 Pages 部署（见 Phase 6）。
- 决策：**不新增 workflow**，Phase 1 直接改造 `build.yml`：注释掉原 emulator build，改为 `ubuntu-latest` 上的 GCC 固件构建 + 打包。

### 1.3 驱动现状（`EPD/`）
- 已有 IC：`DRV_IC_UC8159/UC8176/UC8179`(0x10~0x12)、`DRV_IC_SSD1619/SSD1677`(0x20/0x21)、`DRV_IC_JD79668/JD79665`(0x30/0x31)。
- 已用型号 ID：`0x01 ~ 0x11`；**空闲从 `0x12` 起**（见 `EPD/EPD_driver.h` 的 `epd_model_id_t`，注释要求“Do not change the existing IDs!”）。
- 驱动文件：`EPD/UC81xx.c`（UC81xx 全族 + JD79668/79665 走同一文件）、`EPD/SSD16xx.c`（SSD16xx 族）。
- 注册方式：在对应 `.c` 里加一条 `const epd_model_t`，再在 `EPD/EPD_driver.c` 的 `epd_models[]` 数组里加 extern + 指针。

### 1.4 4 块屏在现有代码中的支持度
- **P1 5.83" UC8179 648×480**：**已内置** `epd_uc8179_583_bwr`(id `0x10`，三色) / `epd_uc8179_583_bw`(id `0x11`，黑白)。→ 只需上机验证。
- **P2 3.98" JD79665 552×768**：JD79665 代码路径已在 `UC81xx.c`（800×480、648×480 两个型号）。→ 缺 552×768 型号 + 核对 GSST/TRES/0x62 LUT。
- **P3 2.9" SSD1675A 296×128 BWR**：SSD16xx 族模板在。→ 加型号 + 调 `DISP_CTRL1`/LUT/窗口。
- **P4 2.9" SSD1608 296×128 BW**：**无对应驱动**（老 SSD16xx，init/LUT 不同）。→ 需新增 IC 枚举 + 驱动分支，是唯一“真正写新驱动”的。

### 1.5 上位机（`html/`）
- [x] `html/js/main.js` 的 `canvasSizes` 已含 `2.9_128_296`、`3.98_768_552`、`5.83_648_480`。
- [ ] 驱动下拉框（`html/index.html` 的 `#epddriver`）**缺少 2.9" SSD1675A / SSD1608 选项**；已有的 5.83"/JD 选项可直接复用。

### 1.6 已有参考资料（`docs/`）
- `docs/datasheets/` 现有：`SSD1619A.pdf`、`SSD1683.pdf`（SSD16xx 族可参考）、`UC8151c.pdf`、`UC8176.pdf`、`UC8276.pdf`（UC81xx 族可参考）。
- `docs/OTP/`：`3c.txt`、`bw.txt`（OTP/LUT 参考）。
- **P4 SSD1608 参考实现**：用 `ZinggJM/GxEPD2` 的 `SSD1608/IL3820` 驱动（`GxEPD2_290` / `GxEPD2_290_T5` 等，含 init 序列、LUT、窗口字节寻址），据此移植到 `SSD16xx.c`。
- ⚠️ **缺**：SSD1675A、JD79665 的 datasheet（Phase 3/5 前需外部获取；SSD1619A/SSD1683 可作 SSD16xx 族对照，GxEPD2 可作 SSD1608 对照）。

---

## 2. 工作项拆分（按屏）

| 屏 | 型号 ID（新） | 需改文件 | 难度 | 说明 |
|---|---|---|---|---|
| P1 UC8179 648×480 | 复用 `0x10`/`0x11` | 无（验证即可） | S | 直接选“5.83寸(三色/黑白, UC8179)” |
| P4 SSD1608 296×128 BW | `0x12` | `EPD_driver.h`（新 IC `DRV_IC_SSD1608=0x22`）、`EPD/SSD16xx.c` 新分支、`EPD/EPD_driver.c`、`html` | L | 新 IC；参照 **GxEPD2 `SSD1608/IL3820`** 写 init/LUT/窗口；仓库无该手册 |
| P2 JD79665 552×768 | `0x13` | `EPD_driver.h`、`EPD/UC81xx.c`、`EPD/EPD_driver.c`、`html` | S–M | 新增型号；确认 552×768 的 GSST/TRES/LUT（`if (id==JD79665_750_BWRY)` 分支需覆盖新型号） |
| P3 SSD1675A 296×128 BWR | `0x14` | 同上（SSD16xx.c） | M | 先尝试复用 SSD16xx 默认分支；确认窗口字节寻址、`DISP_CTRL1=0x80`、LUT |

> 分辨率方向：面板原生 P2=552×768、P3/P4=296×128，而上位机画布给的是 768×552 / 128×296 —— 很可能是“旋转 90°”。每个屏都有一个“方向/分辨率确认”子任务，以实测为准确定 `epd_model_t` 的 width/height 与 SPI 扫描方向。

---

## 3. 阶段计划（含交付物 / 完成标准）

### Phase 0 — 工程基线与 GCC 构建链路　（先做，其它都依赖它）
> 本轮按"精简实现"落地：**只写构建脚本/配置，不在本机安装依赖、不在本机 build**。实际编译在**另一台 build 机器 / CI** 上执行。

目标：让固件能在 build 机器与 GitHub Actions 上用 `arm-none-eabi-gcc` 编译出 `.hex`。
- [x] P0-1 新增 `Makefile.nRF52`（`nrf52811_xxaa`、SDK 17.1.0、`-DS112`、`gcc_nrf52.ld`、`nrfjprog` 烧录目标）。源文件集镜像 `Keil/EPD-nRF52.uvprojx`，并做了 GCC 替换：
  `arm_startup_nrf52811.s → gcc_startup_nrf52811.S`、`app_error_handler_keil.c → app_error_handler_gcc.c`、`SEGGER_RTT_Syscalls_KEIL.c → SEGGER_RTT_Syscalls_GCC.c`。产物 `_build/nrf52811_xxaa.hex/.bin/.out`。
- [x] P0-4 加 VS Code 任务与 IntelliSense：`.vscode/tasks.json`（build / clean / flash_softdevice / flash / erase）+ `.vscode/c_cpp_properties.json`（mirror Makefile 的 include/define；`.vscode/` 已被 `.gitignore` 忽略，仅本机便利，不入库）。
- [ ] P0-2 **在 build 机器装工具链**（本机不装）：见下方"依赖安装表"。
- [ ] P0-3 **在 build 机器跑通**：`make -f Makefile.nRF52` 生成 `_build/nrf52811_xxaa.hex`；`flash_softdevice` / `flash` 能烧录。（本机未验证，标记 unverified。）
- 交付：一条命令出固件并烧录；`_build/*.hex` 正常生成。
- DoD：build 机器 `make` 成功，nrf52811 空板能跑现有固件（任一屏能点亮/清屏）。

#### 依赖安装表（在 **build 机器** 上安装；本机不装）
| 依赖 | 用途 | macOS | Debian/Ubuntu (CI) | Windows |
|---|---|---|---|---|
| `arm-none-eabi-gcc`（含 binutils/newlib） | 编译/链接固件 | `brew install --cask gcc-arm-embedded` | `apt-get install gcc-arm-none-eabi libnewlib-arm-none-eabi`（或 `carlosperate/arm-none-eabi-gcc-action`） | `winget install Arm.GnuArmEmbeddedToolchain` |
| GNU `make` | 执行 `Makefile.nRF52` | 自带 / `brew install make` | `apt-get install make` | MSYS2 `pacman -S make` |
| Nordic **nRF Command Line Tools**（`nrfjprog`, `mergehex`） | 烧录 / 合并 hex | 官网 `.pkg`（需登录） | 官网 tarball / CI 用 `nrfutil` 替代 | 官网 `.exe` |
| SEGGER J-Link 驱动 | `nrfjprog` 与探针通信 | `brew install --cask segger-jlink` | `JLink_Linux` udev | J-Link 安装包 |
| **nrfutil 6.x（legacy）** | 生成 OTA `pkg`/`settings`（Phase 1 打包） | `pipx install nrfutil==6.1.7` | `pip install nrfutil==6.1.7` | 同左 |
| Python 3 + `intelhex`（可选） | 无 `mergehex` 时合并 hex 的替代方案 | 系统自带 + `pip install intelhex` | 同左 | 同左 |

> 说明：Phase 0 只需前两项即可 `make` 出 `.hex`；`nrfjprog`/`mergehex`/`nrfutil` 用于烧录与 Phase 1 的 OTA 打包。

### Phase 1 — GitHub Actions 固件构建与打包（改造现有 `build.yml`）
- [x] P1-1 **修改现有 `.github/workflows/build.yml`**（未新增 firmware.yml）：
  - 原 `windows-latest` + MSYS2 的 emulator build 已**整段注释保留**（job `emulator`，便于日后恢复）。
  - `build` job 改为 `ubuntu-latest`：用 `carlosperate/arm-none-eabi-gcc-action@v1` 固定 **GCC 9-2020-q2**（对齐上游 dx838/EPD-nRF5_v1.10，也是 SDK 17.1.0 的验证编译器）→ `make -f Makefile.nRF52`（产出 `.hex` + `.bin`）。
  - ⚠️ **不用 apt 的 `gcc-arm-none-eabi`**：ubuntu-latest 上是 GCC 13+，默认 `-fno-common`，链接这份老 SDK 会因 common 符号重复定义而失败。
- [x] P1-2 产物：`_build/nrf52811_xxaa.hex/.bin`；合并包 `dist/nrf52811_xxaa-full.hex`（softdevice+bootloader+app+settings）。
- [x] P1-3 OTA 打包：`pip install "nrfutil==6.1.7"`（legacy 6.x 是唯一还带 `pkg generate`/`settings generate` 的线；需 Python<3.11，故 CI 用 `setup-python 3.10`），复刻 `tools/make-ota-nrf52.bat` → `*-ota.zip`。
  - `mergehex` 为 Windows-only → 自写 **`tools/merge_hex.py`**（纯 Python 无依赖，按地址合并、校验 checksum、重叠报错）替代之，已用真实 hex 验证（BL+SD 合并通过）。
  - 打包逻辑封装进 **`tools/ci_package.sh`**（入参 `<app.hex> [out_dir]`，FW_VER 默认 `0x1a` 与 bat 一致，密钥默认 `tools/priv.pem`）。
- [x] P1-4 `actions/upload-artifact@v7` 分两个 artifact 上传（`nrf52811-firmware` = hex/bin；`nrf52811-packages` = ota.zip/full.hex/settings.hex）；打 `v*` tag 时 `softprops/action-gh-release@v2` 附到 Release。
- [x] P1-5 触发器：push 到 `dev`/`main`、`v*` tag、`workflow_dispatch`。
- ⚠️ **待 CI 首次运行验证**（本机不 build）：重点看 `nrfutil==6.1.7` 在 ubuntu+py3.10 的依赖（`pc_ble_driver_py` 用 manylinux wheel、`protobuf<4`）是否装上；若失败回退方案见风险表。
- 交付：push 到 `dev` 自动出可下载的 `.hex` 与 OTA `.zip`。
- DoD：CI 绿灯，下载产物能烧录并 OTA 升级成功。

### Phase 2 — P1 5.83" UC8179 648×480（验证既有支持）
> ⚠️ 真机已验证：**日历/时钟模式只显示上部约 10 cm、下部空白**，而清屏与图片模式正常。
> 修复任务与进度跟踪见独立文档 **[PLAN-UC8179-583-display-fix.md](./PLAN-UC8179-583-display-fix.md)**（同目录、仓库外）。
> 2026-12-19 固件已更新（待 CI 构建 + 上机验证）：① `UC8179` 按官方 V2 补齐初始化（PWR/TRES/0x15/CDI 2B/TCON）；② 断连断电采用方案 A（`EPD_GPIO_Uninit()` 先断 EN），见 [PLAN-UC8179-583-disconnect-contrast.md](./PLAN-UC8179-583-disconnect-contrast.md)。
- [ ] P2-1 上机验证 id `0x10`/`0x11` 全刷、三色/黑白显示、休眠、温度读取。
- [ ] P2-2 记录 pin 映射与板卡信息到 `docs/devices.md`。
- [ ] P2-3 修复日历/时钟分页渲染只显示上半屏的问题（详见上述修复计划文档）。
- DoD：日历/图片模式正常显示，无花屏。

### Phase 3 — P4 2.9" SSD1608 296×128 BW（新驱动，优先做）
> 详细任务、参考实现分析与进度跟踪见独立文档 **[PLAN-SSD1608-290-clock-partial.md](./PLAN-SSD1608-290-clock-partial.md)**（同目录、仓库外）。
> 该文档同时覆盖 **时钟主用途 + 局部刷新**（分钟变更局刷一次、每 10 分钟全刷一次）。
- [ ] P3-1 取 **GxEPD2 `SSD1608/IL3820`** 参考实现（`GxEPD2_290`/`GxEPD2_290_T5`），梳理 init 序列、LUT、窗口字节寻址、刷新与休眠差异。
- [ ] P3-2 新增 `DRV_IC_SSD1608 = 0x22` 枚举与 `SSD16xx.c` 新分支；加型号 `SSD1608_290_BW = 0x12`，并在 `EPD_driver.c` 注册。
- [ ] P3-3 确认 296×128 的方向/分辨率与 SPI 扫描方向。
- [ ] P3-4 上机验证黑白显示、刷新完整、休眠。
- [ ] P3-5 `epd_driver_t` 新增 `refresh_partial` 入口 + SSD1608 局刷（`0x22 0x04`，420 ms）+ `GFX_begin_window`。
- [ ] P3-6 时钟调度：秒定时器 `%60` 局刷、`%600` 全刷；时钟模式 GPIO/控制器保温不复位。
- [ ] P3-7 横屏 296×128 专用 `DrawClock290Landscape` 布局（GUI 层 `GFX_ROTATE_90`）；html 驱动选项 `value="12"`。
- DoD：黑白正常、刷新完整；时钟模式每分钟局刷、整 10 分钟全刷，残影可控。

### Phase 4 — P2 3.98" JD79665 552×768（新增型号）
- [ ] P4-1 找 datasheet（waveshare/GxEPD2/厂商），确认 resolution、扫描方向、GSST、LUT（0x62）、TRES。
- [ ] P4-2 在 `epd_model_id_t` 加 `JD79665_398_BWRY = 0x13`；`UC81xx.c` 加型号；`EPD_driver.c` 注册。
- [ ] P4-3 处理 `UC81xx_Init` 里 `if (epd->id == JD79665_750_BWRY)` 的 GSST 分支，覆盖新型号（新 resolution 的 GSST 值可能不同）。
- [ ] P4-4 上机验证四色显示。
- DoD：黑白红黄正常、无错位/反色。

### Phase 5 — P3 2.9" SSD1675A 296×128 BWR（新增型号）
- [ ] P5-1 取 datasheet，确认窗口字节寻址、`DISP_CTRL1`、LUT/update sequence。
- [ ] P5-2 加 `SSD1675A_296_BWR = 0x14` 型号（优先复用 `SSD16xx.c` 默认分支，按需加 IC 枚举 `0x23`）。
- [ ] P5-3 上机验证三色与刷新。
- DoD：三色正确，局部/全刷稳定。

### Phase 6 — 收尾
- [ ] P6-1 `html/index.html` 补 2.9" SSD1608 / SSD1675A 驱动选项（复用 `2.9_128_296` 画布）。
- [ ] P6-2 `docs/devices.md` 补 4 块屏的板卡/引脚/驱动说明；`README` 更新支持列表。
- [ ] P6-3 处理 Pages：`static.yml` 目前只在 `main`+`html/**` 触发；决定改为 `dev` 触发或在收尾时合并到 `main` 发布。
- [ ] P6-4 整理 OTA 发版流程写入文档。

---

## 4. 风险与依赖

| 风险 | 影响 | 应对 |
|---|---|---|
| 缺 SSD1675A / JD79665(552×768) 数据手册 | P2/P3 驱动写不对 | SSD1608 直接用 GxEPD2 `SSD1608/IL3820` 移植；其余从 waveshareteam/e-Paper、GxEPD2、厂商 PDF 补齐；`docs/datasheets/` 已有 SSD1619A/SSD1683/UC8151c/UC8176/UC8276 作对照 |
| `mergehex` 是 Windows exe | CI（linux）打包受阻 | 已用自写 `tools/merge_hex.py`（纯 Python）替代，真实 hex 已验证 |
| ubuntu 自带 GCC 13 编 SDK17 失败（`-fno-common` common 符号重复） | 固件编译不通过 | 已改用 `carlosperate/arm-none-eabi-gcc-action@v1` 固定 **GCC 9-2020-q2**（对齐上游 dx838 项目） |
| `nrfutil 6.1.7` 在 linux/py3.10 装依赖可能失败 | OTA 打包步骤挂掉 | CI 首次跑验证；失败回退：① `nrfutil pkg` 的签名/打包改用 `nrfutil nrf5sdk-tools`（新版 standalone）；② 或把 OTA 打包单独留到 Windows 机器 |
| 192K ROM / 24K RAM 余量 | 加 4 个驱动后可能超限 | 每个 Phase 后看 `.map` 占用；必要时裁剪 GUI/字体 |
| 分辨率方向（画布 vs 面板） | 显示旋转 90° | 每屏先做“方向确认”，再定 width/height；2.9" SSD1608 采用原生 128×296 + GUI `GFX_ROTATE_90` → 横屏 296×128，**不能**把 width 写成 296（超控制器列数） |
| `dev` 与 Pages 分支不一致 | 网页改动不发布 | Phase 6 统一发布分支策略 |
| 局刷依赖控制器 RAM 保持 + 不复位 | 若按分钟走现有 `epd_gui_update`（Reset+`SW_RESET`+sleep）局刷必失效 | 时钟模式改为 GPIO/SPI/控制器保温长驻路径；见 [PLAN-SSD1608-290-clock-partial.md](./PLAN-SSD1608-290-clock-partial.md) §3.4 |
| 局刷残影累积 | 分钟数字变灰/重影 | 每 10 分钟强制全刷（用户指定）；必要时缩短为 5 分钟 |
| IL3820 无温感寄存器 | 时钟页温度显示异常 | SSD1608 分支跳过 `read_temp`，UI 降级；后续可改读 nRF 内部温感 |
| 旋转后分页缓冲按旧宽计算 | `ph` 按 128 算成 480，实际 37 B/行会越界写堆 | `GFX_begin` 后按 `gfx->_width` 重算 `ph`；见 SSD1608 计划 D8 |

---

## 5. 分支与提交规范
- 主开发分支：`dev`。每个 Phase 开 `feat/phaseN-xxx` 分支，PR 合并回 `dev`。
- 提交信息：`feat(epd): 支持 SSD1608 296x128 ...` / `ci: 改造 build.yml 为固件构建`。
- 每完成一个 Phase，在本文档第 6 节勾选进度并提交。

---

## 6. 进度总览

图例：⬜ 未开始　🟨 进行中　✅ 完成　⛔ 阻塞

| 阶段 | 内容 | 状态 | 备注 |
|---|---|---|---|
| Phase 0 | 工程基线 + GCC 构建链路（脚本已就绪，未本机编译） | 🟨 | 首个任务，解锁后续；待 build 机器验证 |
| Phase 1 | GitHub Actions 固件构建/打包（已改 build.yml） | 🟨 | 脚本就绪，待 CI 首次运行验证 |
| Phase 2 | P1 5.83" UC8179 验证 | ⬜ | 代码已支持，仅验证 |
| Phase 3 | P4 2.9" SSD1608 BW | ⬜ | 型号 `0x12`，新 IC，GxEPD2 参考；含时钟局刷 → [PLAN-SSD1608-290-clock-partial.md](./PLAN-SSD1608-290-clock-partial.md) |
| Phase 4 | P2 3.98" JD79665 552×768 | ⬜ | 型号 `0x13` |
| Phase 5 | P3 2.9" SSD1675A BWR | ⬜ | 型号 `0x14` |
| Phase 6 | 上位机/文档/发布收尾 | ⬜ | — |

**总体进度：1 / 7 阶段（Phase 0+1 脚本/配置就绪，待 build 机器与 CI 首次验证）**

---

## 7. 里程碑
- M1：Phase 0+1 完成 —— CI 自动产出可烧录固件与 OTA 包。
- M2：Phase 2+3 完成 —— 5.83" 与 2.9" SSD1608 可用。
- M3：Phase 4+5 完成 —— 4 块屏全部支持。
- M4：Phase 6 完成 —— 上位机/文档/发版闭环。
