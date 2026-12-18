// 浏览器 Web Bluetooth 直连 nRF52811 的协议会话（与 DOM / Web Bluetooth API 解耦，可在 Node 单测）。
// 时序与 html/js/main.js 对齐：
//   startNotifications → 首条通知收 epd_config_t → write(INIT, [model_id]) → notify "mtu=244 rle=1"
//   → writeImage(black, 'bw') → writeImage(red, 'red') → write(REFRESH)
// 流控：默认每个 WRITE_IMAGE 分块都用 writeValueWithResponse（interleavedCount=0，逐块确认）；
//       可配置 interleavedCount=N>0 时每 N 个无响应写插 1 个带响应写。
// 推送：每次 pushImage 先 INIT（硬件复位驱动）并清 RAM（CLEAR 只填白不刷屏，避免沿用旧残帧），再写双平面 + REFRESH。

import {
  EPD_DEFAULT_MTU,
  EPD_INTERLEAVED_COUNT,
  EPD_MODEL_ID_583_TRI,
  EpdCmd,
  parseEpdConfig,
  parseNotifyText,
  writeImageFlags,
  type EpdConfig,
} from './commands.ts';
import { rleCompressMTU } from './rle.ts';

export interface BleWriteChar {
  writeValueWithResponse(data: Uint8Array): Promise<unknown>;
  writeValueWithoutResponse(data: Uint8Array): Promise<unknown>;
}

export interface PlanesInput {
  black: Uint8Array;
  red: Uint8Array;
}

export interface WriteProgress {
  step: 'bw' | 'red';
  /** 当前块序号（从 1 开始）。 */
  chunkIndex: number;
  totalChunks: number;
  chunkBytes: number;
  useRle: boolean;
  elapsedMs: number;
}

export type EpdNotification =
  | { kind: 'config'; config: EpdConfig }
  | { kind: 'mtu'; mtu: number; rle: boolean }
  | { kind: 'time'; ts: number }
  | { kind: 'text'; text: string };

export interface PushImageOptions {
  /** 推送前重新 INIT（硬件复位驱动并重新 PON），默认 true；对齐固件自带上位机 sendimg() 每次先 INIT。 */
  reinit?: boolean;
  /**
   * 推送前清空两块显存，避免上次未写满的残帧被沿用：
   *  'ram'（默认）只把 DTM1/DTM2 全填白、不刷屏（无闪烁，随后整帧覆盖）；
   *  'flash' 清 RAM 并白屏全刷一次（可去掉较重残影，多花约 2~3 s）；
   *  false 不清。
   */
  clear?: false | 'ram' | 'flash';
  /** reinit 时使用的型号 ID；省略则用 lastModelId（默认 0x10 三色）。 */
  modelId?: number;
}

export interface EpdBleSessionOptions {
  char: BleWriteChar;
  interleavedCount?: number;
  now?: () => number;
  onProgress?: (progress: WriteProgress) => void;
}

export class EpdBleSession {
  readonly char: BleWriteChar;
  readonly interleavedCount: number;
  config: EpdConfig | null = null;
  /** 固件上报的 max_data_len（默认契约值 244），分块大小 = mtu - 2。 */
  mtu: number = EPD_DEFAULT_MTU;
  rleSupport = false;
  firmwareTime: number | null = null;
  /** 上一次 init() 使用的型号 ID（pushImage 重新 INIT 时复用）。 */
  lastModelId: number = EPD_MODEL_ID_583_TRI;

  private readonly now: () => number;
  private readonly onProgress?: (progress: WriteProgress) => void;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: EpdBleSessionOptions) {
    this.char = options.char;
    const rawCount = options.interleavedCount ?? EPD_INTERLEAVED_COUNT;
    // 0 = 每个分块都带响应；非法值回落到 0（可靠优先）
    this.interleavedCount = Number.isFinite(rawCount) ? Math.max(0, Math.floor(rawCount)) : 0;
    this.now = options.now ?? (() => Date.now());
    this.onProgress = options.onProgress;
  }

  /** 当前 BLE 数据分块大小（写入 WRITE_IMAGE 时每个 chunk 的字节上限）。 */
  get chunkSize(): number {
    return this.mtu - 2;
  }

  /**
   * 处理一条来自命令特征的通知：首条为 epd_config_t，之后为 UTF-8 文本。
   * 返回解析结果供界面更新（MTU / RLE / 时间等）。
   */
  onNotification(bytes: Uint8Array): EpdNotification {
    const text = new TextDecoder().decode(bytes);
    const parsed = parseNotifyText(text);
    const isTextProtocol = parsed !== null && (parsed.kind === 'mtu' || parsed.kind === 'time');

    // 开启通知后的首条通知是 13 字节二进制 epd_config_t；仅在不是 mtu=/t= 文本时按配置解析
    if (this.config === null && !isTextProtocol) {
      const config = parseEpdConfig(bytes);
      if (config) {
        this.config = config;
        return { kind: 'config', config };
      }
    }

    if (parsed && parsed.kind === 'mtu') {
      this.mtu = parsed.mtu;
      this.rleSupport = parsed.rle;
      return parsed;
    }
    if (parsed && parsed.kind === 'time') {
      this.firmwareTime = parsed.ts;
      return parsed;
    }
    return { kind: 'text', text: parsed?.kind === 'text' ? parsed.text : text };
  }

  /** 串行写入一条命令（保持与参考实现一致的 Promise 链，失败不阻断后续写）。 */
  write(cmd: number, data?: Uint8Array | number[] | null, withResponse: boolean = true): Promise<void> {
    const extra = data ? data.length : 0;
    const payload = new Uint8Array(extra + 1);
    payload[0] = cmd & 0xff;
    if (data) payload.set(data, 1);

    const run = this.chain.then(async () => {
      if (withResponse) await this.char.writeValueWithResponse(payload);
      else await this.char.writeValueWithoutResponse(payload);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** 发送 INIT（带型号 ID，默认 0x10 三色 5.83"）。 */
  init(modelId: number = EPD_MODEL_ID_583_TRI): Promise<void> {
    this.lastModelId = modelId & 0xff;
    return this.write(EpdCmd.INIT, [modelId & 0xff], true);
  }

  /**
   * 发送一个位平面（black 用 'bw'，red 用 'red'）。
   * RLE 支持且压缩后总长更小时才走 RLE；每块以完整 RLE 码结束。
   */
  async writeImage(data: Uint8Array, step: 'bw' | 'red'): Promise<void> {
    const chunkSize = this.chunkSize;
    if (!Number.isInteger(chunkSize) || chunkSize < 3) {
      throw new RangeError(`MTU 非法: ${this.mtu}`);
    }
    const startedAt = this.now();

    const rleChunks = this.rleSupport ? rleCompressMTU(data, chunkSize) : null;
    const rleLength = rleChunks ? rleChunks.reduce((sum, chunk) => sum + chunk.length, 0) : data.length;
    const useRle = rleChunks !== null && rleLength < data.length;
    const totalChunks = useRle ? rleChunks.length : Math.ceil(data.length / chunkSize);

    let noReplyCount = this.interleavedCount;
    for (let i = 0; i < totalChunks; i++) {
      let chunk: Uint8Array;
      if (useRle) {
        chunk = rleChunks[i]!;
      } else {
        const offset = i * chunkSize;
        chunk = data.slice(offset, offset + chunkSize);
      }

      const payload = new Uint8Array(chunk.length + 1);
      payload[0] = writeImageFlags(step, i === 0, useRle);
      payload.set(chunk, 1);

      if (noReplyCount > 0) {
        await this.write(EpdCmd.WRITE_IMAGE, payload, false);
        noReplyCount--;
      } else {
        await this.write(EpdCmd.WRITE_IMAGE, payload, true);
        noReplyCount = this.interleavedCount;
      }

      this.onProgress?.({
        step,
        chunkIndex: i + 1,
        totalChunks,
        chunkBytes: chunk.length,
        useRle,
        elapsedMs: this.now() - startedAt,
      });
    }
  }

  /**
   * 推送一帧：重新 INIT（默认）→ 清显存（默认只清 RAM 不刷屏）→ 黑面 → 红面 → REFRESH（顺序不可反）。
   * 固件按 `WRITE_IMAGE` 流式写 DTM1/DTM2，每次推送必须完整覆盖两片 38880 B；
   * 旧内容由整帧覆盖 + REFRESH 全屏波形清除，清 RAM 只是保证起点干净、丢块时不会露出旧帧。
   */
  async pushImage(planes: PlanesInput, options: PushImageOptions = {}): Promise<void> {
    const reinit = options.reinit !== false;
    const clearMode = options.clear === undefined ? 'ram' : options.clear;
    if (reinit) await this.init(options.modelId ?? this.lastModelId);
    if (clearMode) await this.clear(clearMode === 'flash');
    await this.writeImage(planes.black, 'bw');
    await this.writeImage(planes.red, 'red');
    await this.write(EpdCmd.REFRESH, null, true);
  }

  /**
   * 清屏/清显存（固件会顺带把 display_mode 置为 MODE_PICTURE）。
   * refresh=true（默认）填白后立即全刷；refresh=false 只把 DTM1/DTM2 填 0xFF 不刷屏。
   */
  clear(refresh: boolean = true): Promise<void> {
    return this.write(EpdCmd.CLEAR, [refresh ? 1 : 0], true);
  }
}
