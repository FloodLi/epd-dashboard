// EPD-nRF5-selfuse BLE 命令 / UUID / 通知解析（固件契约见 EPD-nRF5-selfuse/AGENTS.md §5.2）。
// 纯函数，浏览器与 Node 单测共用；不依赖 DOM / Web Bluetooth 类型。

export const EPD_SERVICE_UUID = '62750001-d828-918d-fb46-b6c11c675aec';
export const EPD_CMD_CHAR_UUID = '62750002-d828-918d-fb46-b6c11c675aec';
export const EPD_VER_CHAR_UUID = '62750003-d828-918d-fb46-b6c11c675aec';

/** sizeof(epd_config_t) = 13 字节，开启通知后固件立即上报。 */
export const EPD_CONFIG_SIZE = 13;

export const EPD_MODEL_ID_583_TRI = 0x10; // 648×480 黑白红 UC8179
export const EPD_MODEL_ID_583_BW = 0x11; // 648×480 黑白 UC8179

/** 固件上报的 max_data_len（notify "mtu=244 rle=1"）；BLE 分块 = mtu - 2 = 242。 */
export const EPD_DEFAULT_MTU = 244;
/**
 * WRITE_IMAGE 流控：每 N 个 writeValueWithoutResponse 插 1 个 writeValueWithResponse。
 * 默认 0 = 每个分块都用带响应写（逐块确认），避免 50 块连发把 SoftDevice 写命令队列打满而静默丢包；
 * 如需加速可调成 2~4，不建议再回到 50。
 */
export const EPD_INTERLEAVED_COUNT = 0;

export const EpdCmd = {
  SET_PINS: 0x00,
  INIT: 0x01,
  CLEAR: 0x02,
  SEND_CMD: 0x03,
  SEND_DATA: 0x04,
  REFRESH: 0x05,
  SLEEP: 0x06,
  SET_TIME: 0x20,
  WRITE_IMAGE: 0x30,
  // 0x90 SET_CONFIG 会把固件配置（含 wakeup_pin）整段覆盖，可能导致设备 System OFF。
  // 页面与 Worker 永不下发此命令，常量只用于说明保留。
  CFG_ERASE: 0x99,
} as const;

export interface EpdConfig {
  mosiPin: number;
  sclkPin: number;
  csPin: number;
  dcPin: number;
  rstPin: number;
  busyPin: number;
  bsPin: number;
  modelId: number;
  wakeupPin: number;
  ledPin: number;
  enPin: number;
  displayMode: number;
  weekStart: number;
}

/** 解析首条通知里的 epd_config_t（13 字节，字段顺序见 EPD/EPD_config.h）。 */
export function parseEpdConfig(bytes: Uint8Array): EpdConfig | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < EPD_CONFIG_SIZE) return null;
  return {
    mosiPin: bytes[0]!,
    sclkPin: bytes[1]!,
    csPin: bytes[2]!,
    dcPin: bytes[3]!,
    rstPin: bytes[4]!,
    busyPin: bytes[5]!,
    bsPin: bytes[6]!,
    modelId: bytes[7]!,
    wakeupPin: bytes[8]!,
    ledPin: bytes[9]!,
    enPin: bytes[10]!,
    displayMode: bytes[11]!,
    weekStart: bytes[12]!,
  };
}

export type EpdNotify =
  | { kind: 'mtu'; mtu: number; rle: boolean }
  | { kind: 'time'; ts: number }
  | { kind: 'text'; text: string };

/** 解析固件文本通知：`mtu=244 rle=1` / `t=1765000000` / 其它文本。 */
export function parseNotifyText(raw: string): EpdNotify | null {
  const text = raw.replace(/\0+$/g, '').trim();
  if (!text) return null;
  if (text.startsWith('mtu=') && text.length > 4) {
    const mtu = parseInt(text.slice(4), 10);
    if (Number.isFinite(mtu) && mtu > 0) {
      return { kind: 'mtu', mtu, rle: text.includes('rle=1') };
    }
  }
  if (text.startsWith('t=') && text.length > 2) {
    const ts = parseInt(text.slice(2), 10);
    if (Number.isFinite(ts)) return { kind: 'time', ts };
  }
  return { kind: 'text', text };
}

/** WRITE_IMAGE 的 flags 字节：bit0 0=黑面/1=红面，bit1 首块，bit2 RLE。 */
export function writeImageFlags(step: 'bw' | 'red', first: boolean, rle: boolean): number {
  return (step === 'bw' ? 0x00 : 0x01) | (first ? 0x02 : 0x00) | (rle ? 0x04 : 0x00);
}

/** 固件版本特征解码：1 字节 = 高 4 位.低 4 位（如 0x1a → "1.10"），多字节按文本。 */
export function formatFirmwareVersion(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length === 0) return null;
  if (bytes.length === 1) return `${bytes[0]! >> 4}.${bytes[0]! & 0x0f}`;
  try {
    return new TextDecoder().decode(bytes).replace(/\0+$/g, '').trim() || null;
  } catch {
    return null;
  }
}
