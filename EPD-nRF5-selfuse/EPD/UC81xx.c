#include "EPD_driver.h"

bool UC81xx_ReadBusy(epd_model_t* epd) { return EPD_ReadBusy() == false; }

static void UC81xx_WaitBusy(uint16_t timeout) { EPD_WaitBusy(false, timeout); }

static void UC81xx_PowerOn(epd_model_t* epd) {
    EPD_WriteCmd(UC81xx_PON);
    UC81xx_WaitBusy(500);
}

static void UC81xx_PowerOff(epd_model_t* epd) {
    EPD_WriteCmd(UC81xx_POF);
    if (epd->color == COLOR_BWRY) EPD_WriteByte(0x00);
    UC81xx_WaitBusy(500);
}

// Read temperature from driver chip
int8_t UC81xx_ReadTemp(epd_model_t* epd) {
    EPD_WriteCmd(UC81xx_TSC);
    UC81xx_WaitBusy(100);
    return (int8_t)EPD_ReadByte();
}

// 逐块取反后写入（不经改写调用方缓冲），用于 UC8179 V2 初始化下的红面 DTM2。
static void UC81xx_WriteDataInvert(const uint8_t* data, uint16_t len) {
    uint8_t buf[64];
    uint16_t pos = 0;
    while (pos < len) {
        uint16_t n = len - pos;
        if (n > sizeof(buf)) n = sizeof(buf);
        for (uint16_t i = 0; i < n; i++) buf[i] = (uint8_t)~data[pos + i];
        EPD_WriteData(buf, (uint8_t)n);
        pos += n;
    }
}

static void UC81xx_SetWindow(epd_model_t* epd, uint16_t x, uint16_t y, uint16_t w, uint16_t h) {
    switch (epd->ic) {
        case DRV_IC_JD79668:
        case DRV_IC_JD79665:
            EPD_Write(0x83,  // partial window
                      x / 256, x % 256, (x + w - 1) / 256, (x + w - 1) % 256, y / 256, y % 256, (y + h - 1) / 256,
                      (y + h - 1) % 256, 0x01);
            break;
        default: {
            uint16_t xe = (x + w - 1) | 0x0007;  // byte boundary inclusive (last byte)
            uint16_t ye = y + h - 1;
            x &= 0xFFF8;           // byte boundary
            EPD_Write(UC81xx_PTL,  // partial window
                      x / 256, x % 256, xe / 256, xe % 256, y / 256, y % 256, ye / 256, ye % 256, 0x00);
        } break;
    }
}

void UC81xx_Refresh(epd_model_t* epd) {
    EPD_DEBUG("refresh begin");

    if (epd->ic == DRV_IC_UC8179) {
        // 与参考驱动（linchbeta/inkboard epd_driver_uc8179.cpp）一致：
        // PON → DRF → 等 BUSY；不在 DRF 前发 PTL(0x90)：PTL 属于 PTIN/PTOUT
        // 局部窗口上下文，在正常模式下发它会让刷新被当作局部刷新，黑度明显偏灰。
        // 刷新后不立即 POF：保持 PON（输出与 VCOM 激活）使画面最稳，且断连/重连
        // 不改面板状态；只有显式 SLEEP 命令才走 POF → DSLP 深睡。
        UC81xx_PowerOn(epd);
        EPD_WriteCmd(UC81xx_DRF);
        delay(100);
        UC81xx_WaitBusy(UINT16_MAX);
        EPD_DEBUG("refresh end");
        return;
    }

    UC81xx_SetWindow(epd, 0, 0, epd->width, epd->height);

    EPD_WriteCmd(UC81xx_DRF);
    if (epd->color == COLOR_BWRY) EPD_WriteByte(0x00);
    delay(100);
    UC81xx_WaitBusy(UINT16_MAX);

    EPD_DEBUG("refresh end");
}

void UC81xx_Init(epd_model_t* epd) {
    EPD_Reset(true, 50);

    if (epd->ic == DRV_IC_UC8179) {
        // 官方 V2 初始化（Waveshare 5.83" e-Paper (B) V2 / inkboard UC8179）：
        // PWR=07 07 3F 3F (VGH/VGL=±20V, VDH/VDL=±15V) → PON/等 BUSY →
        // PSR (BWR 0x0F / BW 0x1F) → TRES → 0x15 DUSPI=00 → CDI → TCON=22。
        // 不在 Init 里发 PTL(0x90)/PTIN/PTOUT：整屏写显存直接 DTM1/DTM2 顺序流式写入，
        // 参考驱动对 5.83" 就是这样做的（PTIN/PTOUT 分页写入会让局部模式/窗口残留，
        // 导致刷新黑度不足发灰）。Init 不设置窗口；PON 在 Refresh 前再次确认。
        // CDI 首字节含 DDX[1:0] 数据极性：V2 官方值 DDX=01 时红面 DTM2 高有效
        // （0=无红、1=红；Waveshare 官方 Display 对红面数据取反、Clear 写 0x00）。
        // 本固件/BLE 协议的红面缓冲沿用旧语义（0=红、1=无红），故在写入 DTM2 的
        // 所有路径（WriteImage / WriteRam / Clear）对 UC8179 BWR 做按位取反。
        // BW（KW 模式）用 0x21（DDX=01），数据 1=白 保持原样（同 Waveshare 黑白 V2）。
        EPD_Write(UC81xx_PWR, 0x07, 0x07, 0x3F, 0x3F);
        UC81xx_PowerOn(epd);
        EPD_Write(UC81xx_PSR, epd->color == COLOR_BWR ? 0x0F : 0x1F);
        EPD_Write(UC81xx_TRES, epd->width >> 8, epd->width & 0xff, epd->height >> 8, epd->height & 0xff);
        EPD_Write(UC81xx_DUSPI, 0x00);
        EPD_Write(UC81xx_CDI, epd->color == COLOR_BWR ? 0x11 : 0x21, 0x07);
        EPD_Write(UC81xx_TCON, 0x22);
        return;
    }

    switch (epd->ic) {
        case DRV_IC_UC8159:
            EPD_Write(UC81xx_PWR, 0x37, 0x00);
            EPD_Write(UC81xx_PSR, 0xCF, 0x08);
            EPD_Write(UC81xx_PLL, 0x3A);
            EPD_Write(UC81xx_VDCS, 0x28);
            EPD_Write(UC81xx_BTST, 0xc7, 0xcc, 0x15);
            EPD_Write(UC81xx_CDI, 0x77);
            EPD_Write(UC81xx_TCON, 0x22);
            EPD_Write(0x65, 0x00);  // FLASH CONTROL
            EPD_Write(0xe5, 0x03);  // FLASH MODE
            EPD_Write(UC81xx_TRES, epd->width >> 8, epd->width & 0xff, epd->height >> 8, epd->height & 0xff);
            break;
        case DRV_IC_JD79668:
            EPD_Write(0x4D, 0x78);
            EPD_Write(UC81xx_PSR, 0x0F, 0x29);
            EPD_Write(UC81xx_BTST, 0x0D, 0x12, 0x24, 0x25, 0x12, 0x29, 0x10);
            EPD_Write(UC81xx_PLL, 0x08);
            EPD_Write(UC81xx_CDI, 0x37);
            EPD_Write(UC81xx_TRES, epd->width / 256, epd->width % 256, epd->height / 256, epd->height % 256);
            EPD_Write(0xAE, 0xCF);
            EPD_Write(0xB0, 0x13);
            EPD_Write(0xBD, 0x07);
            EPD_Write(0xBE, 0xFE);
            EPD_Write(0xE9, 0x01);
            break;
        case DRV_IC_JD79665:
            EPD_Write(0x4D, 0x78);
            EPD_Write(UC81xx_PSR, 0x2F, 0x29);
            EPD_Write(UC81xx_BTST, 0x0F, 0x8B, 0x93, 0xA1);
            EPD_Write(UC81xx_TSE, 0x00);
            EPD_Write(UC81xx_CDI, 0x37);
            EPD_Write(UC81xx_TCON, 0x02, 0x02);
            EPD_Write(UC81xx_TRES, epd->width / 256, epd->width % 256, epd->height / 256, epd->height % 256);
            EPD_Write(0x62, 0x98, 0x98, 0x98, 0x75, 0xCA, 0xB2, 0x98, 0x7E);
            if (epd->id == JD79665_750_BWRY)
                EPD_Write(UC81xx_GSST, 0x00, 0x00, 0x00, 0x00);
            else
                EPD_Write(UC81xx_GSST, 0x00, 0x10, 0x00, 0x00);
            EPD_Write(0xE7, 0x1C);
            EPD_Write(UC81xx_PWS, 0x00);
            EPD_Write(0xE9, 0x01);
            EPD_Write(UC81xx_PLL, 0x08);
            break;
        default:
            EPD_Write(UC81xx_PSR, epd->color == COLOR_BWR ? 0x0F : 0x1F);
            EPD_Write(UC81xx_CDI, epd->color == COLOR_BWR ? 0x77 : 0x97);
            break;
    }
    UC81xx_PowerOn(epd);
    UC81xx_SetWindow(epd, 0, 0, epd->width, epd->height);
}

void UC81xx_Clear(epd_model_t* epd, bool refresh) {
    uint32_t wb = (epd->width + 7) / 8;
    switch (epd->ic) {
        case DRV_IC_UC8159:
            EPD_WriteCmd(UC81xx_DTM1);
            for (uint32_t j = 0; j < epd->height; j++) {
                for (uint32_t i = 0; i < wb; i++) {
                    for (uint8_t k = 0; k < 4; k++) {
                        EPD_WriteByte(0x33);
                    }
                }
            }
            break;
        case DRV_IC_JD79668:
        case DRV_IC_JD79665:
            wb = (epd->width + 3) / 4;  // 2bpp
            EPD_WriteCmd(UC81xx_DTM1);
            for (uint16_t i = 0; i < epd->height; i++) {
                for (uint16_t j = 0; j < wb; j++) {
                    EPD_WriteByte(0x55);
                }
            }
            break;
        default:
            EPD_FillRAM(UC81xx_DTM1, 0xFF, wb * epd->height);
            if (epd->ic == DRV_IC_UC8179 && epd->color == COLOR_BWR)
                EPD_FillRAM(UC81xx_DTM2, 0x00, wb * epd->height);  // DDX=01：红面 0x00 = 白
            else
                EPD_FillRAM(UC81xx_DTM2, 0xFF, wb * epd->height);
            break;
    }
    if (refresh) UC81xx_Refresh(epd);
}

void UC8176_WriteImage(epd_model_t* epd, uint8_t* black, uint8_t* color, uint16_t x, uint16_t y, uint16_t w,
                       uint16_t h) {
    uint16_t wb = (w + 7) / 8;  // width bytes, bitmaps are padded
    x -= x % 8;                 // byte boundary
    w = wb * 8;                 // byte boundary
    if (x + w > epd->width || y + h > epd->height) return;

    EPD_WriteCmd(UC81xx_PTIN);  // partial in
    UC81xx_SetWindow(epd, x, y, w, h);
    if (epd->color == COLOR_BWR) {
        EPD_WriteCmd(UC81xx_DTM1);
        for (uint16_t i = 0; i < h; i++) {
            for (uint16_t j = 0; j < w / 8; j++) EPD_WriteByte(black ? black[j + i * wb] : 0xFF);
        }
    }
    EPD_WriteCmd(UC81xx_DTM2);
    bool invert_red = (epd->ic == DRV_IC_UC8179 && epd->color == COLOR_BWR);
    for (uint16_t i = 0; i < h; i++) {
        for (uint16_t j = 0; j < w / 8; j++) {
            if (epd->color == COLOR_BWR) {
                uint8_t v = color ? color[j + i * wb] : 0xFF;
                EPD_WriteByte(invert_red ? (uint8_t)~v : v);
            } else {
                EPD_WriteByte(black[j + i * wb]);
            }
        }
    }
    EPD_WriteCmd(UC81xx_PTOUT);  // partial out
}

static void UC8159_SendPixel(uint8_t black_data, uint8_t color_data) {
    uint8_t data;
    for (uint8_t j = 0; j < 8; j++) {
        if ((color_data & 0x80) == 0x00)
            data = 0x04;  // red
        else if ((black_data & 0x80) == 0x00)
            data = 0x00;  // black
        else
            data = 0x03;  // white
        data = (data << 4) & 0xFF;
        black_data = (black_data << 1) & 0xFF;
        color_data = (color_data << 1) & 0xFF;
        j++;
        if ((color_data & 0x80) == 0x00)
            data |= 0x04;  // red
        else if ((black_data & 0x80) == 0x00)
            data |= 0x00;  // black
        else
            data |= 0x03;  // white
        black_data = (black_data << 1) & 0xFF;
        color_data = (color_data << 1) & 0xFF;
        EPD_WriteByte(data);
    }
}

void UC8159_WriteImage(epd_model_t* epd, uint8_t* black, uint8_t* color, uint16_t x, uint16_t y, uint16_t w,
                       uint16_t h) {
    uint16_t wb = (w + 7) / 8;  // width bytes, bitmaps are padded
    x -= x % 8;                 // byte boundary
    w = wb * 8;                 // byte boundary
    if (x + w > epd->width || y + h > epd->height) return;

    EPD_WriteCmd(UC81xx_PTIN);  // partial in
    UC81xx_SetWindow(epd, x, y, w, h);
    EPD_WriteCmd(UC81xx_DTM1);
    for (uint16_t i = 0; i < h; i++) {
        for (uint16_t j = 0; j < w / 8; j++) {
            uint8_t black_data = 0xFF;
            uint8_t color_data = 0xFF;
            if (black) black_data = black[j + i * wb];
            if (color) color_data = color[j + i * wb];
            UC8159_SendPixel(black_data, color_data);
        }
    }
    EPD_WriteCmd(UC81xx_PTOUT);  // partial out
}

void JD79668_WriteImage(epd_model_t* epd, uint8_t* black, uint8_t* color, uint16_t x, uint16_t y, uint16_t w,
                        uint16_t h) {
    uint16_t wb = (w + 3) / 4;  // width bytes, bitmaps are padded
    x -= x % 4;                 // byte boundary
    w = wb * 4;                 // byte boundary
    if (x + w > epd->width || y + h > epd->height) return;

    UC81xx_SetWindow(epd, x, y, w, h);
    EPD_WriteCmd(UC81xx_DTM1);
    for (uint16_t i = 0; i < h; i++) {
        for (uint16_t j = 0; j < wb; j++) {
            // black buffer contains the packed 2bpp data
            // If black is NULL, write 0x55 (White: 01 01 01 01)
            EPD_WriteByte(black ? black[j + i * wb] : 0x55);
        }
    }
}

void UC81xx_WriteImage(epd_model_t* epd, uint8_t* black, uint8_t* color, uint16_t x, uint16_t y, uint16_t w,
                       uint16_t h) {
    switch (epd->ic) {
        case DRV_IC_UC8159:
            UC8159_WriteImage(epd, black, color, x, y, w, h);
            break;
        case DRV_IC_JD79668:
        case DRV_IC_JD79665:
            JD79668_WriteImage(epd, black, color, x, y, w, h);
            break;
        default:
            UC8176_WriteImage(epd, black, color, x, y, w, h);
            break;
    }
}

void UC81xx_WriteRam(epd_model_t* epd, bool begin, bool black, uint8_t* data, uint8_t len) {
    switch (epd->ic) {
        case DRV_IC_UC8159:
        case DRV_IC_JD79665:
        case DRV_IC_JD79668:
            if (begin) EPD_WriteCmd(UC81xx_DTM1);
            EPD_WriteData(data, len);
            break;
        default:
            if (begin) {
                // UC8179 整屏写显存不发 PTL(0x90)（PTL 只在 PTIN/PTOUT 局部上下文里用）；
                // 其它 UC81xx 维持旧行为。
                if (black && epd->ic != DRV_IC_UC8179) UC81xx_SetWindow(epd, 0, 0, epd->width, epd->height);
                if (epd->color == COLOR_BWR)
                    EPD_WriteCmd(black ? UC81xx_DTM1 : UC81xx_DTM2);
                else
                    EPD_WriteCmd(UC81xx_DTM2);
            }
            if (epd->ic == DRV_IC_UC8179 && epd->color == COLOR_BWR && !black)
                UC81xx_WriteDataInvert(data, len);  // DDX=01：红面数据取反
            else
                EPD_WriteData(data, len);
            break;
    }
}

void UC81xx_Sleep(epd_model_t* epd) {
    UC81xx_PowerOff(epd);
    delay(100);
    EPD_Write(UC81xx_DSLP, 0xA5);
}

// Declare driver and models
static const epd_driver_t epd_drv_uc81xx = {
    .init = UC81xx_Init,
    .clear = UC81xx_Clear,
    .write_image = UC81xx_WriteImage,
    .write_ram = UC81xx_WriteRam,
    .refresh = UC81xx_Refresh,
    .sleep = UC81xx_Sleep,
    .read_temp = UC81xx_ReadTemp,
    .read_busy = UC81xx_ReadBusy,
};

// UC8176 400x300 Black/White
const epd_model_t epd_uc8176_420_bw = {UC8176_420_BW, COLOR_BW, &epd_drv_uc81xx, DRV_IC_UC8176, 400, 300};
// UC8176 400x300 Black/White/Red
const epd_model_t epd_uc8176_420_bwr = {UC8176_420_BWR, COLOR_BWR, &epd_drv_uc81xx, DRV_IC_UC8176, 400, 300};
// UC8159 600x448 Black/White
const epd_model_t epd_uc8159_583_bw = {UC8159_583_LOW_BW, COLOR_BW, &epd_drv_uc81xx, DRV_IC_UC8159, 600, 448};
// UC8159 600x448 Black/White/Red
const epd_model_t epd_uc8159_583_bwr = {UC8159_583_LOW_BWR, COLOR_BWR, &epd_drv_uc81xx, DRV_IC_UC8159, 600, 448};
// UC8159 640x384 Black/White
const epd_model_t epd_uc8159_750_bw = {UC8159_750_LOW_BW, COLOR_BW, &epd_drv_uc81xx, DRV_IC_UC8159, 640, 384};
// UC8159 640x384 Black/White/Red
const epd_model_t epd_uc8159_750_bwr = {UC8159_750_LOW_BWR, COLOR_BWR, &epd_drv_uc81xx, DRV_IC_UC8159, 640, 384};
// UC8179 648x480 Black/White
const epd_model_t epd_uc8179_583_bw = {UC8179_583_BW, COLOR_BW, &epd_drv_uc81xx, DRV_IC_UC8179, 648, 480};
// UC8179 648x480 Black/White/Red
const epd_model_t epd_uc8179_583_bwr = {UC8179_583_BWR, COLOR_BWR, &epd_drv_uc81xx, DRV_IC_UC8179, 648, 480};
// UC8179 800x480 Black/White
const epd_model_t epd_uc8179_750_bw = {UC8179_750_BW, COLOR_BW, &epd_drv_uc81xx, DRV_IC_UC8179, 800, 480};
// UC8179 800x480 Black/White/Red
const epd_model_t epd_uc8179_750_bwr = {UC8179_750_BWR, COLOR_BWR, &epd_drv_uc81xx, DRV_IC_UC8179, 800, 480};
// JD79668 400x300 Black/White/Red/Yellow
const epd_model_t epd_jd79668_420_bwry = {JD79668_420_BWRY, COLOR_BWRY, &epd_drv_uc81xx, DRV_IC_JD79668, 400, 300};
// JD79665 800x480 Black/White/Red/Yellow
const epd_model_t epd_jd79665_750_bwry = {JD79665_750_BWRY, COLOR_BWRY, &epd_drv_uc81xx, DRV_IC_JD79665, 800, 480};
// JD79665 648x480 Black/White/Red/Yellow
const epd_model_t epd_jd79665_583_bwry = {JD79665_583_BWRY, COLOR_BWRY, &epd_drv_uc81xx, DRV_IC_JD79665, 648, 480};
