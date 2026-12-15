// 浏览器 Web Bluetooth 直连 nRF52811 的协议会话（与 DOM / Web Bluetooth API 解耦，可在 Node 单测）。
// 时序与 html/js/main.js 对齐：
//   startNotifications → 首条通知收 epd_config_t → write(INIT, [model_id]) → notify "mtu=244 rle=1"
//   → writeImage(black, 'bw') → writeImage(red, 'red') → write(REFRESH)
// 流控：每连续 interleavedCount（50）个 writeValueWithoutResponse 插一个 writeValueWithResponse。

import {
  EPD_DEFAULT_MTU,
  EPD_INTERLEAVED_COUNT,
  EPD_MODEL_ID_583_TRI,
  EpdCmd,
  parseEpdConfig,
  parseNotifyText,
  writeImageFlags,
                 
} from './commands.js';
import { rleCompressMTU } from './rle.js';

                               
                                                             
                                                                
 

                              
                    
                  
 

                                
                     
                       
                     
                      
                     
                  
                    
 

                             
                                         
                                              
                                
                                   

                                       
                     
                            
                     
                                                 
 

export class EpdBleSession {
           char              ;
           interleavedCount        ;
  config                   = null;
  /** 固件上报的 max_data_len（默认契约值 244），分块大小 = mtu - 2。 */
  mtu         = EPD_DEFAULT_MTU;
  rleSupport = false;
  firmwareTime                = null;

                   now              ;
                   onProgress                                    ;
          chain                   = Promise.resolve();

  constructor(options                      ) {
    this.char = options.char;
    this.interleavedCount = Math.max(1, Math.floor(options.interleavedCount ?? EPD_INTERLEAVED_COUNT));
    this.now = options.now ?? (() => Date.now());
    this.onProgress = options.onProgress;
  }

  /** 当前 BLE 数据分块大小（写入 WRITE_IMAGE 时每个 chunk 的字节上限）。 */
  get chunkSize()         {
    return this.mtu - 2;
  }

  /**
   * 处理一条来自命令特征的通知：首条为 epd_config_t，之后为 UTF-8 文本。
   * 返回解析结果供界面更新（MTU / RLE / 时间等）。
   */
  onNotification(bytes            )                  {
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
  write(cmd        , data                               , withResponse          = true)                {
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
  init(modelId         = EPD_MODEL_ID_583_TRI)                {
    return this.write(EpdCmd.INIT, [modelId & 0xff], true);
  }

  /**
   * 发送一个位平面（black 用 'bw'，red 用 'red'）。
   * RLE 支持且压缩后总长更小时才走 RLE；每块以完整 RLE 码结束。
   */
  async writeImage(data            , step              )                {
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
      let chunk            ;
      if (useRle) {
        chunk = rleChunks[i] ;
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

  /** 先黑面 → 再红面 → 最后 REFRESH（顺序不可反）。 */
  async pushImage(planes             )                {
    await this.writeImage(planes.black, 'bw');
    await this.writeImage(planes.red, 'red');
    await this.write(EpdCmd.REFRESH, null, true);
  }

  /** 清屏（固件会顺带把 display_mode 置为 MODE_PICTURE）。 */
  clear()                {
    return this.write(EpdCmd.CLEAR, null, true);
  }
}
