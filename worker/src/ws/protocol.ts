// Worker ⇄ esp32c3 WebSocket 协议（双端共享契约，见 Doc/PLAN-Worker.md §7）。
// 控制帧：Text/JSON；数据帧：Server→Client Binary（0xA1 魔数 + 8 字节 jobId + 1 字节平面 + 平面字节）。
// 零依赖：只用 TextEncoder/TextDecoder/JSON。

export const WS_DATA_MAGIC = 0xA1;
export const JOB_ID_BYTES = 8;
export const JOB_HEADER_BYTES = 1 + JOB_ID_BYTES + 1;
export const JOB_FRAME_TIMEOUT_MS = 90_000;

export type JobPlane = 'B' | 'R';
export type AckStage = 'connected' | 'written' | 'refreshed';

export interface HelloMessage {
  t: 'hello';
  fw?: string;
  devices?: string[];
}

export interface AckMessage {
  t: 'ack';
  id: string;
  dev?: string;
  stage: AckStage;
  plane?: JobPlane;
  ok?: boolean;
  err?: string;
}

export interface PongMessage {
  t: 'pong';
  ts?: number;
}

export interface ScanDevice {
  adv: string;
  rssi?: number;
  mac?: string;
}

export interface ScanResultMessage {
  t: 'scan_result';
  devices: ScanDevice[];
}

export type ClientMessage = HelloMessage | AckMessage | PongMessage | ScanResultMessage;

export interface JobMessage {
  t: 'job';
  id: string;
  dev: string;
  modelId: number;
  w: number;
  h: number;
  color: number;
  planes: ['B', 'R'];
  timeoutMs: number;
}

export interface PingMessage {
  t: 'ping';
  ts: number;
}

export interface ScanMessage {
  t: 'scan';
  durationMs: number;
}

export type ServerMessage = JobMessage | PingMessage | ScanMessage;

export interface JobDataFrame {
  jobId: string;
  plane: JobPlane;
  data: Uint8Array;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** 生成 8 字节 ASCII jobId（由 crypto.randomUUID() 派生，重发保持不变）。 */
export function generateJobId(): string {
  const uuid = crypto.randomUUID().replace(/-/g, '');
  return uuid.slice(0, JOB_ID_BYTES).toUpperCase();
}

function asObject(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function asFiniteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function parseJobIdBytes(jobId: string): Uint8Array {
  if (typeof jobId !== 'string' || jobId.length === 0) {
    throw new RangeError('jobId 不能为空');
  }
  if (jobId.length > JOB_ID_BYTES) {
    throw new RangeError(`jobId 超长（最多 ${JOB_ID_BYTES} 字节）: ${jobId}`);
  }
  const out = new Uint8Array(JOB_ID_BYTES);
  for (let i = 0; i < jobId.length; i++) {
    const code = jobId.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      throw new RangeError('jobId 必须是 ASCII 可打印字符');
    }
    out[i] = code;
  }
  return out;
}

/** 编码二进制数据帧：魔数 + jobId(8B 左对齐补 0) + 平面 ('B'/'R') + 平面原始字节。 */
export function encodeJobDataFrame(jobId: string, plane: JobPlane, data: Uint8Array): Uint8Array {
  if (plane !== 'B' && plane !== 'R') {
    throw new RangeError('plane 必须是 B 或 R');
  }
  const idBytes = parseJobIdBytes(jobId);
  const out = new Uint8Array(JOB_HEADER_BYTES + data.byteLength);
  out[0] = WS_DATA_MAGIC;
  out.set(idBytes, 1);
  out[9] = plane === 'B' ? 0x42 : 0x52;
  out.set(data, JOB_HEADER_BYTES);
  return out;
}

/** 解码二进制数据帧；格式非法时抛出 Error。 */
export function decodeJobDataFrame(buffer: ArrayBuffer | Uint8Array): JobDataFrame {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < JOB_HEADER_BYTES) {
    throw new RangeError(`数据帧过短: ${bytes.byteLength}`);
  }
  if (bytes[0] !== WS_DATA_MAGIC) {
    throw new RangeError(`数据帧魔数错误: 0x${bytes[0]!.toString(16)}`);
  }
  let end = 1;
  while (end < 1 + JOB_ID_BYTES && bytes[end] !== 0) end++;
  let jobId = '';
  for (let i = 1; i < end; i++) jobId += String.fromCharCode(bytes[i]!);
  if (!jobId) throw new RangeError('数据帧缺少 jobId');
  const planeCode = bytes[9];
  if (planeCode !== 0x42 && planeCode !== 0x52) {
    throw new RangeError(`数据帧平面非法: 0x${planeCode!.toString(16)}`);
  }
  const plane: JobPlane = planeCode === 0x42 ? 'B' : 'R';
  return { jobId, plane, data: bytes.slice(JOB_HEADER_BYTES) };
}

export function encodeServerMessage(msg: ServerMessage): string {
  return JSON.stringify(msg);
}

export function encodeClientMessage(msg: ClientMessage): string {
  return JSON.stringify(msg);
}

/** 解码并校验 Client → Server 控制消息；非法输入返回 null（由调用方忽略并告警）。 */
export function decodeClientMessage(input: string | ArrayBuffer | Uint8Array): ClientMessage | null {
  let text: string;
  if (typeof input === 'string') {
    text = input;
  } else {
    try {
      text = textDecoder.decode(input instanceof Uint8Array ? input : new Uint8Array(input));
    } catch {
      return null;
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const obj = asObject(parsed);
  if (!obj) return null;
  const t = asString(obj.t);

  if (t === 'hello') {
    const fw = asString(obj.fw);
    let devices: string[] = [];
    if (Array.isArray(obj.devices)) {
      devices = obj.devices.filter((d): d is string => typeof d === 'string' && d.length > 0);
    }
    const msg: HelloMessage = { t: 'hello', devices };
    if (fw !== null) msg.fw = fw;
    return msg;
  }

  if (t === 'ack') {
    const id = asString(obj.id);
    const stage = asString(obj.stage);
    if (!id || (stage !== 'connected' && stage !== 'written' && stage !== 'refreshed')) {
      return null;
    }
    const msg: AckMessage = { t: 'ack', id, stage };
    const dev = asString(obj.dev);
    if (dev) msg.dev = dev;
    if (obj.plane === 'B' || obj.plane === 'R') msg.plane = obj.plane;
    if (typeof obj.ok === 'boolean') msg.ok = obj.ok;
    const err = asString(obj.err);
    if (err !== null) msg.err = err;
    return msg;
  }

  if (t === 'pong') {
    const msg: PongMessage = { t: 'pong' };
    const ts = asFiniteNumber(obj.ts);
    if (ts !== null) msg.ts = ts;
    return msg;
  }

  if (t === 'scan_result') {
    const list = Array.isArray(obj.devices) ? obj.devices : [];
    const devices: ScanDevice[] = [];
    for (const item of list) {
      const d = asObject(item);
      if (!d) continue;
      const adv = asString(d.adv);
      if (!adv) continue;
      const entry: ScanDevice = { adv };
      const rssi = asFiniteNumber(d.rssi);
      if (rssi !== null) entry.rssi = rssi;
      const mac = asString(d.mac);
      if (mac !== null) entry.mac = mac;
      devices.push(entry);
    }
    return { t: 'scan_result', devices };
  }

  return null;
}

/** 供测试/调试：编码任意字符串为 UTF-8 字节（不用于二进制帧）。 */
export function utf8Bytes(s: string): Uint8Array {
  return textEncoder.encode(s);
}
