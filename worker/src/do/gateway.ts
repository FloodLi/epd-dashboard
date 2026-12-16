// Durable Object Gateway：WebSocket 长连接（hibernation API）+ 渲染 + 多屏串行队列。
// 契约见 Doc/PLAN-Worker.md §7 / §8；内部 HTTP 路由仅由 Worker 绑定调用：
//   GET  /device/ws   升级 WebSocket（已由 Worker 校验 X-Gateway-Token）
//   POST /enqueue     入队（body: { devices: string[], reason?: string }）
//   GET  /status      队列 / 在线状态快照
//   POST /scan        让网关扫描附近设备（结果由 esp32c3 以 scan_result 回传）

import type { Env } from '../env.ts';
import { notifyFailure } from '../alert.ts';
import type { DeviceRow } from '../api/devices.ts';
import { isValidAlias } from '../api/devices.ts';
import { jsonResponse, readJsonObject } from '../api/http.ts';
import { renderTemplate, TEMPLATE_NAMES, type TemplateName } from '../render/templates/index.ts';
import { fetchWeather, WeatherError, CAIYUN_CACHE_TTL_SECONDS } from '../weather/caiyun.ts';
import type { DailyWeather, HourlyWeather, WeatherVM } from '../weather/types.ts';
import {
  OFFLINE_POLL_MS,
  QueueDispatcher,
  type ActiveJobState,
  type QueueJob,
  type QueueStorage,
} from '../queue/dispatcher.ts';
import {
  JOB_FRAME_TIMEOUT_MS,
  decodeClientMessage,
  encodeJobDataFrame,
  encodeServerMessage,
  generateJobId,
  type AckMessage,
  type HelloMessage,
  type JobMessage,
  type ServerMessage,
} from '../ws/protocol.ts';

export const PING_INTERVAL_MS = 30_000;
const WS_OPEN = 1;
const WEATHER_CACHE_URL_PREFIX = 'https://epd-dashboard.internal/weather/';
const LAST_WEATHER_KEY_PREFIX = 'lastWeather:';

export interface GatewayOptions {
  now?: () => number;
  fetchWeatherImpl?: typeof fetchWeather;
  createJobId?: () => string;
  timeouts?: Partial<Record<ActiveJobState, number>>;
  totalTimeoutMs?: number;
  maxRetries?: number;
  offlinePollMs?: number;
  pingIntervalMs?: number;
}

interface Planes {
  black: Uint8Array;
  red: Uint8Array;
}

interface StoredHello {
  fw: string;
  devices: string[];
  at: number;
}

interface SerializedWeatherVM {
  city: string;
  updatedAt: string;
  skycon: string;
  temp: number;
  apparent: number;
  humidityPct: number;
  windDirDeg: number;
  windSpeedMs: number;
  precipNowPct: number | null;
  todayMin: number;
  todayMax: number;
  hourly: { at: string; temp: number; precipPct: number | null }[];
  daily: { at: string; skycon: string; min: number; max: number }[];
  keypoint: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function serializeWeatherVM(vm: WeatherVM): SerializedWeatherVM {
  return {
    city: vm.city,
    updatedAt: vm.updatedAt.toISOString(),
    skycon: vm.skycon,
    temp: vm.temp,
    apparent: vm.apparent,
    humidityPct: vm.humidityPct,
    windDirDeg: vm.windDirDeg,
    windSpeedMs: vm.windSpeedMs,
    precipNowPct: vm.precipNowPct,
    todayMin: vm.todayMin,
    todayMax: vm.todayMax,
    hourly: vm.hourly.map((h) => ({ at: h.at.toISOString(), temp: h.temp, precipPct: h.precipPct })),
    daily: vm.daily.map((d) => ({ at: d.at.toISOString(), skycon: d.skycon, min: d.min, max: d.max })),
    keypoint: vm.keypoint,
  };
}

function deserializeWeatherVM(raw: unknown): WeatherVM | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Partial<SerializedWeatherVM>;
  const updatedAt = new Date(String(r.updatedAt ?? ''));
  if (!Number.isFinite(updatedAt.getTime())) return null;
  if (typeof r.temp !== 'number' || !Number.isFinite(r.temp)) return null;

  const num = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;

  const hourly: HourlyWeather[] = [];
  if (Array.isArray(r.hourly)) {
    for (const item of r.hourly) {
      if (!item || typeof item !== 'object') continue;
      const at = new Date(String((item as { at?: unknown }).at ?? ''));
      const temp = (item as { temp?: unknown }).temp;
      if (!Number.isFinite(at.getTime()) || typeof temp !== 'number' || !Number.isFinite(temp)) continue;
      const p = (item as { precipPct?: unknown }).precipPct;
      hourly.push({
        at,
        temp,
        precipPct: typeof p === 'number' && Number.isFinite(p) ? p : null,
      });
    }
  }

  const daily: DailyWeather[] = [];
  if (Array.isArray(r.daily)) {
    for (const item of r.daily) {
      if (!item || typeof item !== 'object') continue;
      const at = new Date(String((item as { at?: unknown }).at ?? ''));
      const min = (item as { min?: unknown }).min;
      const max = (item as { max?: unknown }).max;
      if (!Number.isFinite(at.getTime()) || typeof min !== 'number' || typeof max !== 'number') continue;
      const skycon = (item as { skycon?: unknown }).skycon;
      daily.push({ at, skycon: typeof skycon === 'string' ? skycon : 'UNKNOWN', min, max });
    }
  }

  return {
    city: typeof r.city === 'string' ? r.city : '',
    updatedAt,
    skycon: typeof r.skycon === 'string' ? r.skycon : 'UNKNOWN',
    temp: r.temp,
    apparent: num(r.apparent, r.temp),
    humidityPct: num(r.humidityPct, 0),
    windDirDeg: num(r.windDirDeg, 0),
    windSpeedMs: num(r.windSpeedMs, 0),
    precipNowPct: typeof r.precipNowPct === 'number' && Number.isFinite(r.precipNowPct) ? r.precipNowPct : null,
    todayMin: num(r.todayMin, r.temp),
    todayMax: num(r.todayMax, r.temp),
    hourly,
    daily,
    keypoint: typeof r.keypoint === 'string' ? r.keypoint : '',
  };
}

/** 彩云不可用且无历史缓存时的占位版式数据（模板自动显示「暂无数据」，不刷英文报错）。 */
export function createPlaceholderWeather(city: string, now: Date): WeatherVM {
  return {
    city: city || '未知',
    updatedAt: now,
    skycon: 'UNKNOWN',
    temp: 0,
    apparent: 0,
    humidityPct: 0,
    windDirDeg: 0,
    windSpeedMs: 0,
    precipNowPct: null,
    todayMin: 0,
    todayMax: 0,
    hourly: [],
    daily: [],
    keypoint: '',
  };
}

/** 升级响应：Cloudflare Workers 支持 status 101 + webSocket；Node 单测环境降级为普通对象。 */
function upgradeResponse(client: WebSocket): Response {
  try {
    return new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit);
  } catch {
    return { status: 101, webSocket: client } as unknown as Response;
  }
}

export class Gateway {
  private ctx: DurableObjectState;
  private env: Env;
  private dispatcher: QueueDispatcher;
  private now: () => number;
  private weatherFetch: typeof fetchWeather;
  private createJobId: () => string;
  private offlinePollMs: number;
  private pingIntervalMs: number;
  private ready: Promise<void>;
  private lock: Promise<unknown> = Promise.resolve();
  private renderedJobId: string | null = null;
  private renderedPlanes: Planes | null = null;
  private lastSentJobId: string | null = null;
  private lastPingAt = 0;
  private lastPongAt: number | null = null;

  constructor(ctx: DurableObjectState, env: Env, options: GatewayOptions = {}) {
    this.ctx = ctx;
    this.env = env;
    this.now = options.now ?? (() => Date.now());
    this.weatherFetch = options.fetchWeatherImpl ?? fetchWeather;
    this.createJobId = options.createJobId ?? generateJobId;
    this.offlinePollMs = options.offlinePollMs ?? OFFLINE_POLL_MS;
    this.pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
    this.lastPingAt = this.now();
    this.dispatcher = new QueueDispatcher(ctx.storage as unknown as QueueStorage, {
      timeouts: options.timeouts,
      totalTimeoutMs: options.totalTimeoutMs,
      maxRetries: options.maxRetries,
    });

    const runInit = async (): Promise<void> => {
      const { recovered } = await this.dispatcher.init(this.now());
      if (recovered) {
        // DO 被驱逐后恢复：尽快用 alarm 把 current 重发（jobId 不变）
        try {
          await this.ctx.storage.setAlarm(this.now());
        } catch {
          // ignore
        }
      } else {
        await this.scheduleAlarm();
      }
    };
    this.ready =
      typeof ctx.blockConcurrencyWhile === 'function'
        ? ctx.blockConcurrencyWhile(runInit)
        : runInit();
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.lock.then(fn, fn);
    this.lock = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // ── HTTP 入口（DO fetch）────────────────────────────────────────────

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === '/device/ws') {
      const upgrade = (req.headers.get('Upgrade') ?? '').toLowerCase();
      if (upgrade !== 'websocket') {
        return jsonResponse({ ok: false, error: 'expected websocket upgrade' }, 426);
      }
      await this.ready;
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
      this.ctx.acceptWebSocket(server);
      try {
        server.serializeAttachment?.({});
      } catch {
        // ignore
      }
      return upgradeResponse(client);
    }

    if (url.pathname === '/enqueue') {
      if (req.method !== 'POST') {
        return jsonResponse({ ok: false, error: 'method not allowed' }, 405, { allow: 'POST' });
      }
      return this.run(async () => {
        await this.ready;
        return this.handleEnqueue(req);
      });
    }

    if (url.pathname === '/status') {
      return this.run(async () => {
        await this.ready;
        return jsonResponse(await this.buildStatus());
      });
    }

    if (url.pathname === '/scan') {
      if (req.method !== 'POST') {
        return jsonResponse({ ok: false, error: 'method not allowed' }, 405, { allow: 'POST' });
      }
      return this.run(async () => {
        await this.ready;
        return this.handleScan(req);
      });
    }

    return jsonResponse({ ok: false, error: 'not found' }, 404);
  }

  // ── 内部 HTTP 处理 ─────────────────────────────────────────────────

  private async handleEnqueue(req: Request): Promise<Response> {
    const body = await readJsonObject(req);
    if (!body.ok) return jsonResponse({ ok: false, error: body.error }, 400);
    const rawDevices = body.value.devices;
    const aliases = Array.isArray(rawDevices)
      ? rawDevices.filter((d): d is string => typeof d === 'string')
      : [];
    const now = this.now();
    let enqueued = 0;
    let skipped = 0;
    let deduplicated = 0;

    for (const alias of aliases) {
      if (!isValidAlias(alias)) {
        skipped++;
        continue;
      }
      let row: DeviceRow | null = null;
      try {
        row =
          (await this.env.DB.prepare('SELECT * FROM devices WHERE alias = ? AND enabled = 1')
            .bind(alias)
            .first<DeviceRow>()) ?? null;
      } catch (err) {
        await this.dispatcher.recordError(alias, `读取设备失败: ${errorMessage(err)}`, now);
        skipped++;
        continue;
      }
      if (!row) {
        await this.dispatcher.recordError(alias, '设备不存在或未启用', now);
        skipped++;
        continue;
      }
      const advName = typeof row.adv_name === 'string' ? row.adv_name.trim() : '';
      if (!advName) {
        await this.dispatcher.recordError(alias, '缺少广播名 adv_name', now);
        skipped++;
        continue;
      }
      const template: TemplateName = (TEMPLATE_NAMES as readonly string[]).includes(row.template)
        ? (row.template as TemplateName)
        : 'weather';
      const job: QueueJob = {
        id: this.createJobId(),
        alias: row.alias,
        advName,
        modelId: row.model_id,
        width: row.width,
        height: row.height,
        color: row.color,
        template,
        city: row.location_name ?? '',
        lon:
          typeof row.location_lon === 'number' && Number.isFinite(row.location_lon)
            ? row.location_lon
            : null,
        lat:
          typeof row.location_lat === 'number' && Number.isFinite(row.location_lat)
            ? row.location_lat
            : null,
        state: 'PENDING',
        retries: 0,
        createdAt: now,
        startedAt: null,
        stateAt: now,
      };
      const { replaced } = await this.dispatcher.enqueue(job, now);
      enqueued++;
      if (replaced) deduplicated++;
    }

    await this.dispatchInternal();
    const status = await this.buildStatus();
    return jsonResponse({ ok: true, enqueued, skipped, deduplicated, status });
  }

  private async handleScan(req: Request): Promise<Response> {
    const body = await readJsonObject(req);
    if (!body.ok) return jsonResponse({ ok: false, error: body.error }, 400);
    const rawDuration = body.value.durationMs;
    const durationMs =
      typeof rawDuration === 'number' && Number.isFinite(rawDuration)
        ? Math.max(1000, Math.min(60_000, Math.round(rawDuration)))
        : 10_000;
    const socket = this.getOnlineSocket();
    if (!socket) return jsonResponse({ ok: false, error: '网关离线' }, 503);
    try {
      socket.send(encodeServerMessage({ t: 'scan', durationMs }));
    } catch (err) {
      return jsonResponse({ ok: false, error: `发送扫描指令失败: ${errorMessage(err)}` }, 502);
    }
    return jsonResponse({ ok: true, sent: true, durationMs });
  }

  // ── 队列调度 ───────────────────────────────────────────────────────

  private async dispatchInternal(): Promise<void> {
    if (this.dispatcher.current) {
      await this.scheduleAlarm();
      return;
    }
    const socket = this.getOnlineSocket();
    if (!socket) {
      await this.scheduleAlarm();
      return;
    }
    const next = await this.dispatcher.takeNext(this.now());
    if (!next) {
      await this.scheduleAlarm();
      return;
    }
    await this.sendJob(next);
    await this.scheduleAlarm();
  }

  private async sendJob(job: QueueJob): Promise<void> {
    if (!this.getOnlineSocket()) {
      await this.scheduleAlarm();
      return;
    }

    let planes: Planes | null = this.renderedJobId === job.id ? this.renderedPlanes : null;
    if (!planes) {
      try {
        planes = await this.renderJob(job, this.now());
        this.renderedJobId = job.id;
        this.renderedPlanes = planes;
      } catch (err) {
        this.renderedJobId = null;
        this.renderedPlanes = null;
        this.lastSentJobId = null;
        const outcome = await this.dispatcher.failCurrent(errorMessage(err), this.now());
        if (outcome.kind === 'retry') {
          await this.sendJob(outcome.job);
        } else if (outcome.kind === 'failed') {
          this.alertFailure(job, errorMessage(err));
          await this.dispatchInternal();
        }
        return;
      }
    }

    const socket = this.getOnlineSocket();
    if (!socket) {
      this.lastSentJobId = null;
      await this.scheduleAlarm();
      return;
    }

    const msg: JobMessage = {
      t: 'job',
      id: job.id,
      dev: job.advName,
      modelId: job.modelId,
      w: job.width,
      h: job.height,
      color: job.color,
      planes: ['B', 'R'],
      timeoutMs: JOB_FRAME_TIMEOUT_MS,
    };
    try {
      socket.send(encodeServerMessage(msg));
      const blackFrame = encodeJobDataFrame(job.id, 'B', planes.black);
      const redFrame = encodeJobDataFrame(job.id, 'R', planes.red);
      socket.send(blackFrame.buffer as ArrayBuffer);
      socket.send(redFrame.buffer as ArrayBuffer);
      this.lastSentJobId = job.id;
    } catch (err) {
      // 发送中途连接断开：保持 current 为 SENT，等待重连后重发同一 jobId
      this.lastSentJobId = null;
      console.warn('send job failed:', errorMessage(err));
    }
  }

  private async renderJob(job: QueueJob, now: number): Promise<Planes> {
    const nowDate = new Date(now);
    const vm = await this.weatherForJob(job, nowDate);
    const template: TemplateName = (TEMPLATE_NAMES as readonly string[]).includes(job.template)
      ? job.template
      : 'weather';
    const bmp = renderTemplate({ template, weather: vm, now: nowDate });
    return bmp.toPlanes();
  }

  // ── 天气数据（Cache API 10 分钟 + DO storage 上次成功 + 占位）───────

  private weatherCacheKey(lon: number, lat: number): string {
    return `${WEATHER_CACHE_URL_PREFIX}${lon},${lat}`;
  }

  private lastWeatherKey(lon: number, lat: number): string {
    return `${LAST_WEATHER_KEY_PREFIX}${lon},${lat}`;
  }

  private async readWeatherCacheApi(lon: number, lat: number, city: string): Promise<WeatherVM | null> {
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    if (!cache || typeof cache.match !== 'function') return null;
    try {
      const res = await cache.match(new Request(this.weatherCacheKey(lon, lat)));
      if (!res) return null;
      const raw: unknown = await res.json();
      const vm = deserializeWeatherVM(raw);
      if (!vm) return null;
      return { ...vm, city: city || vm.city };
    } catch {
      return null;
    }
  }

  private async writeWeatherCache(lon: number, lat: number, vm: WeatherVM): Promise<void> {
    const serialized = serializeWeatherVM(vm);
    try {
      await this.ctx.storage.put(this.lastWeatherKey(lon, lat), serialized);
    } catch {
      // ignore storage failures
    }
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    if (!cache || typeof cache.put !== 'function') return;
    try {
      await cache.put(
        this.weatherCacheKey(lon, lat),
        new Response(JSON.stringify(serialized), {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': `max-age=${CAIYUN_CACHE_TTL_SECONDS}`,
          },
        }),
      );
    } catch {
      // ignore cache failures
    }
  }

  private async weatherForJob(job: QueueJob, nowDate: Date): Promise<WeatherVM> {
    if (job.lon === null || job.lat === null || !Number.isFinite(job.lon) || !Number.isFinite(job.lat)) {
      return createPlaceholderWeather(job.city, nowDate);
    }
    const lon = job.lon;
    const lat = job.lat;
    const cached = await this.readWeatherCacheApi(lon, lat, job.city);
    if (cached) return cached;

    try {
      const token = this.env.CAIYUN_TOKEN ?? '';
      if (!token) throw new WeatherError('BAD_TOKEN', 'CAIYUN_TOKEN 未配置');
      const vm = await this.weatherFetch({ token, lon, lat, city: job.city, now: nowDate });
      await this.writeWeatherCache(lon, lat, vm);
      return vm;
    } catch {
      try {
        const raw = await this.ctx.storage.get<SerializedWeatherVM>(this.lastWeatherKey(lon, lat));
        const last = raw ? deserializeWeatherVM(raw) : null;
        if (last) return { ...last, city: job.city || last.city };
      } catch {
        // ignore
      }
      return createPlaceholderWeather(job.city, nowDate);
    }
  }

  // ── WebSocket 处理器（hibernation API）─────────────────────────────

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return; // 网关只发 Text/JSON 控制帧
    const msg = decodeClientMessage(message);
    if (!msg) return;
    await this.run(async () => {
      await this.ready;
      if (msg.t === 'hello') {
        await this.handleHello(ws, msg);
      } else if (msg.t === 'ack') {
        await this.handleAck(msg);
      } else if (msg.t === 'pong') {
        this.lastPongAt = this.now();
      } else if (msg.t === 'scan_result') {
        await this.ctx.storage.put('lastScan', {
          devices: msg.devices,
          at: this.now(),
        });
      }
    });
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, reason || 'closed');
    } catch {
      // ignore
    }
    await this.run(async () => {
      await this.ready;
      await this.scheduleAlarm();
    });
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {
      // ignore
    }
    console.warn('gateway ws error:', errorMessage(error));
    await this.run(async () => {
      await this.ready;
      await this.scheduleAlarm();
    });
  }

  private getAttachment(ws: WebSocket): { hello?: StoredHello } | null {
    try {
      const att = ws.deserializeAttachment?.();
      return att && typeof att === 'object' ? (att as { hello?: StoredHello }) : null;
    } catch {
      return null;
    }
  }

  private getOnlineSocket(): WebSocket | null {
    let sockets: WebSocket[] = [];
    try {
      sockets = this.ctx.getWebSockets();
    } catch {
      sockets = [];
    }
    for (let i = sockets.length - 1; i >= 0; i--) {
      const ws = sockets[i]!;
      if (typeof ws.readyState === 'number' && ws.readyState !== WS_OPEN) continue;
      const att = this.getAttachment(ws);
      if (att?.hello) return ws;
    }
    return null;
  }

  private async handleHello(ws: WebSocket, msg: HelloMessage): Promise<void> {
    const now = this.now();
    const hello: StoredHello = {
      fw: msg.fw ?? '',
      devices: Array.isArray(msg.devices) ? msg.devices : [],
      at: now,
    };
    // 只保留最新网关连接
    for (const other of this.ctx.getWebSockets()) {
      if (other !== ws) {
        try {
          other.close(1000, 'replaced');
        } catch {
          // ignore
        }
      }
    }
    try {
      ws.serializeAttachment?.({ hello });
    } catch {
      // ignore
    }
    try {
      await this.ctx.storage.put('gateway', hello);
    } catch {
      // ignore
    }
    this.lastPingAt = now;

    const cur = await this.dispatcher.prepareResend(now);
    if (cur) {
      this.lastSentJobId = null;
      await this.sendJob(cur);
    } else if (!this.dispatcher.current) {
      await this.dispatchInternal();
    }
    await this.scheduleAlarm();
  }

  private async handleAck(msg: AckMessage): Promise<void> {
    const outcome = await this.dispatcher.recordAck(msg, this.now());
    if (outcome.kind === 'ignored') return;
    if (outcome.kind === 'progress') {
      await this.scheduleAlarm();
      return;
    }
    if (outcome.kind === 'success') {
      this.renderedJobId = null;
      this.renderedPlanes = null;
      this.lastSentJobId = null;
      await this.dispatchInternal();
      return;
    }
    if (outcome.kind === 'retry') {
      this.lastSentJobId = null;
      await this.sendJob(outcome.job);
      await this.scheduleAlarm();
      return;
    }
    if (outcome.kind === 'failed') {
      this.renderedJobId = null;
      this.renderedPlanes = null;
      this.lastSentJobId = null;
      this.alertFailure(outcome.job, outcome.message);
      await this.dispatchInternal();
    }
  }

  // ── alarm / 心跳 / 超时 ────────────────────────────────────────────

  async alarm(): Promise<void> {
    await this.run(async () => {
      await this.ready;
      const now = this.now();
      const socket = this.getOnlineSocket();
      const online = !!socket;

      if (socket && now - this.lastPingAt >= this.pingIntervalMs) {
        this.lastPingAt = now;
        try {
          socket.send(encodeServerMessage({ t: 'ping', ts: Math.floor(now / 1000) }));
        } catch {
          // ignore
        }
      }

      const cur = this.dispatcher.current;
      if (cur) {
        if (online && cur.state === 'SENT' && this.lastSentJobId !== cur.id) {
          // DO 恢复后（或发送中断后）重发当前 job
          await this.sendJob(cur);
        } else {
          const outcome = await this.dispatcher.checkTimeout(now, online);
          if (outcome.kind === 'retry') {
            this.lastSentJobId = null;
            await this.sendJob(outcome.job);
          } else if (outcome.kind === 'failed') {
            this.renderedJobId = null;
            this.renderedPlanes = null;
            this.lastSentJobId = null;
            this.alertFailure(outcome.job, outcome.message);
            await this.dispatchInternal();
          }
        }
      } else if (online) {
        await this.dispatchInternal();
      }

      await this.scheduleAlarm();
    });
  }

  private async scheduleAlarm(): Promise<void> {
    const now = this.now();
    const online = !!this.getOnlineSocket();
    let next = this.dispatcher.nextDeadline(now, online, this.offlinePollMs);
    if (online) {
      const pingAt = this.lastPingAt + this.pingIntervalMs;
      next = next === null ? pingAt : Math.min(next, pingAt);
    }
    if (next === null) return;
    try {
      await this.ctx.storage.setAlarm(Math.floor(next));
    } catch {
      // ignore
    }
  }

  /** 失败告警（可选；未配置 ALERT_WEBHOOK_URL 时静默跳过）。 */
  private alertFailure(job: QueueJob | undefined, message: string): void {
    if (!job) return;
    notifyFailure(this.env, {
      alias: job.alias,
      message,
      at: this.now(),
      template: job.template,
      jobId: job.id,
    });
  }

  // ── 状态快照 ───────────────────────────────────────────────────────

  private async buildStatus(): Promise<Record<string, unknown>> {
    const now = this.now();
    const online = !!this.getOnlineSocket();
    const state = this.dispatcher.getState();

    let storedHello: StoredHello | null = null;
    let lastScan: unknown = null;
    try {
      storedHello = (await this.ctx.storage.get<StoredHello>('gateway')) ?? null;
    } catch {
      storedHello = null;
    }
    try {
      lastScan = (await this.ctx.storage.get('lastScan')) ?? null;
    } catch {
      lastScan = null;
    }

    const summary = (job: QueueJob | null): Record<string, unknown> | null =>
      job
        ? {
            id: job.id,
            alias: job.alias,
            advName: job.advName,
            template: job.template,
            state: job.state,
            retries: job.retries,
            createdAt: job.createdAt,
            startedAt: job.startedAt,
            stateAt: job.stateAt,
          }
        : null;

    const gateway = storedHello
      ? { ...storedHello, online, lastPongAt: this.lastPongAt }
      : this.lastPongAt !== null
        ? { online, lastPongAt: this.lastPongAt }
        : null;

    return {
      ok: true,
      online,
      gateway,
      current: summary(state.current),
      pending: state.pending.map((j) => summary(j)),
      pendingCount: state.pending.length,
      lastError: state.lastError,
      lastScan,
      now,
    };
  }
}

export type { ServerMessage };
