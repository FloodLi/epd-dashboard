// Phase 2 单测：WS 协议编解码、D1 设备 CRUD、PNG 预览、DO 串行队列状态机、
// 超时重试、断线重连/DO 驱逐重发、Worker 路由与 scheduled()。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

import {
  JOB_HEADER_BYTES,
  WS_DATA_MAGIC,
  decodeClientMessage,
  decodeJobDataFrame,
  encodeClientMessage,
  encodeJobDataFrame,
  encodeServerMessage,
  generateJobId,
} from '../src/ws/protocol.ts';
import { handleDevices } from '../src/api/devices.ts';
import { handlePreview, planesToPng } from '../src/api/preview.ts';
import { handleRefresh } from '../src/api/refresh.ts';
import { QueueDispatcher, JOB_TIMEOUTS } from '../src/queue/dispatcher.ts';
import { Gateway } from '../src/do/gateway.ts';
import workerDefault, { scheduled } from '../src/index.ts';

// ── Node 下的 WebSocketPair / 假 socket 与 DO 上下文 ──────────────────

class FakeSocket {
  constructor() {
    this.readyState = 1;
    this.sent = [];
    this.attachment = null;
    this.closed = false;
    this.closeCode = null;
    this.closeReason = '';
  }

  send(data) {
    if (this.readyState !== 1) throw new Error('socket is closed');
    if (typeof data === 'string') this.sent.push(data);
    else this.sent.push(new Uint8Array(data));
  }

  close(code = 1000, reason = '') {
    this.closed = true;
    this.readyState = 3;
    this.closeCode = code;
    this.closeReason = reason;
  }

  serializeAttachment(value) {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment() {
    return this.attachment === null || this.attachment === undefined
      ? null
      : structuredClone(this.attachment);
  }
}

class FakeWebSocketPair {
  constructor() {
    this[0] = new FakeSocket();
    this[1] = new FakeSocket();
  }
}

globalThis.WebSocketPair = FakeWebSocketPair;

function createDOContext(sharedStore = null, sharedSockets = null) {
  const store = sharedStore ?? new Map();
  const sockets = sharedSockets ?? [];
  let alarmAt = null;
  const ctx = {
    storage: {
      async get(key) {
        const v = store.get(key);
        return v === undefined ? undefined : structuredClone(v);
      },
      async put(key, value) {
        store.set(key, structuredClone(value));
      },
      async delete(key) {
        store.delete(key);
      },
      async setAlarm(t) {
        alarmAt = t;
      },
      async getAlarm() {
        return alarmAt;
      },
      async deleteAlarm() {
        alarmAt = null;
      },
    },
    blockConcurrencyWhile(fn) {
      return Promise.resolve().then(fn);
    },
    acceptWebSocket(ws) {
      sockets.push(ws);
    },
    getWebSockets() {
      return sockets.filter((s) => s.readyState === 1);
    },
  };
  ctx.sockets = sockets;
  return { ctx, store, sockets, getAlarm: () => alarmAt };
}

// ── D1 mock（node:sqlite 适配 Workers D1 接口，直接执行 schema.sql）───

class D1Statement {
  constructor(db, sql, params) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new D1Statement(this.db, this.sql, params);
  }

  async first(col) {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (row === undefined) return null;
    return col ? row[col] : row;
  }

  async all() {
    const results = this.db.prepare(this.sql).all(...this.params);
    return { results, success: true, meta: {} };
  }

  async run() {
    const info = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
    };
  }
}

function createD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  return {
    db,
    d1: {
      prepare(sql) {
        return new D1Statement(db, sql, []);
      },
      async exec(sql) {
        db.exec(sql);
      },
    },
  };
}

async function createDevice(env, overrides = {}) {
  const body = {
    alias: 'p1',
    name: '客厅大屏',
    adv_name: 'NRF_EPD_A001',
    location_name: '北京',
    ...overrides,
  };
  const res = await handleDevices(
    new Request('https://example.com/api/devices', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
  );
  const json = await res.json();
  return { res, json };
}

function jsonReq(url, method, body) {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function sentJobBundles(socket) {
  const bundles = [];
  for (let i = 0; i < socket.sent.length; i++) {
    const item = socket.sent[i];
    if (typeof item !== 'string') continue;
    let msg;
    try {
      msg = JSON.parse(item);
    } catch {
      continue;
    }
    if (msg.t !== 'job') continue;
    const blackRaw = socket.sent[i + 1];
    const redRaw = socket.sent[i + 2];
    const black = blackRaw instanceof Uint8Array ? decodeJobDataFrame(blackRaw) : null;
    const red = redRaw instanceof Uint8Array ? decodeJobDataFrame(redRaw) : null;
    bundles.push({ msg, black, red });
    i += 2;
  }
  return bundles;
}

function sentControlMessages(socket) {
  return socket.sent
    .filter((m) => typeof m === 'string')
    .map((m) => JSON.parse(m));
}

async function connectGateway(gw, ctx, hello = {}) {
  const res = await gw.fetch(
    new Request('https://do.internal/device/ws', { headers: { Upgrade: 'websocket' } }),
  );
  assert.equal(res.status, 101);
  const server = ctx.sockets[ctx.sockets.length - 1];
  await gw.webSocketMessage(
    server,
    JSON.stringify({ t: 'hello', fw: 'sim-esp32-1.0', devices: [], ...hello }),
  );
  return server;
}

async function sendAck(gw, socket, payload) {
  await gw.webSocketMessage(socket, JSON.stringify({ t: 'ack', ...payload }));
}

async function enqueueViaDO(gw, devices) {
  const res = await gw.fetch(
    jsonReq('https://do.internal/enqueue', 'POST', { devices, reason: 'test' }),
  );
  return { res, json: await res.json() };
}

async function statusViaDO(gw) {
  const res = await gw.fetch(new Request('https://do.internal/status'));
  return res.json();
}

// ── 1. WS 协议 ────────────────────────────────────────────────────────

test('WS 协议：数据帧魔数/jobId/平面/载荷编解码与校验', () => {
  const id = 'A1B2C3D4';
  const data = new Uint8Array([1, 2, 3, 250]);
  const bFrame = encodeJobDataFrame(id, 'B', data);
  assert.equal(bFrame.byteLength, JOB_HEADER_BYTES + data.byteLength);
  assert.equal(bFrame[0], WS_DATA_MAGIC);
  assert.equal(String.fromCharCode(...bFrame.slice(1, 9)), id);
  assert.equal(bFrame[9], 0x42); // 'B'
  assert.deepEqual([...bFrame.slice(10)], [...data]);

  const decodedB = decodeJobDataFrame(bFrame);
  assert.equal(decodedB.jobId, id);
  assert.equal(decodedB.plane, 'B');
  assert.deepEqual([...decodedB.data], [...data]);

  // 短 id 左对齐补 \0
  const shortFrame = encodeJobDataFrame('JOB1', 'R', new Uint8Array([9]));
  assert.deepEqual([...shortFrame.slice(1, 9)], [0x4a, 0x4f, 0x42, 0x31, 0, 0, 0, 0]);
  assert.equal(shortFrame[9], 0x52);
  const decodedR = decodeJobDataFrame(shortFrame);
  assert.equal(decodedR.jobId, 'JOB1');
  assert.equal(decodedR.plane, 'R');

  assert.throws(() => encodeJobDataFrame('TOO_LONG_JOB_ID', 'B', data), RangeError);
  assert.throws(() => encodeJobDataFrame('中文', 'B', data), RangeError);
  assert.throws(() => encodeJobDataFrame('OK', 'X', data), RangeError);
  assert.throws(() => decodeJobDataFrame(new Uint8Array([0x00, 1, 2, 3, 4, 5, 6, 7, 8, 0x42])), /魔数/);
  assert.throws(() => decodeJobDataFrame(bFrame.slice(0, 5)), /过短/);
  const badPlane = bFrame.slice();
  badPlane[9] = 0x58;
  assert.throws(() => decodeJobDataFrame(badPlane), /平面/);
});

test('WS 协议：控制消息编解码与非法输入容错', () => {
  const hello = decodeClientMessage(
    encodeClientMessage({ t: 'hello', fw: '1.0.0', devices: ['NRF_EPD_ABCD', 7] }),
  );
  assert.deepEqual(hello, { t: 'hello', fw: '1.0.0', devices: ['NRF_EPD_ABCD'] });

  const ack = decodeClientMessage(
    encodeClientMessage({
      t: 'ack',
      id: 'JOB1',
      dev: 'NRF_EPD_ABCD',
      stage: 'written',
      plane: 'B',
      ok: true,
    }),
  );
  assert.deepEqual(ack, {
    t: 'ack',
    id: 'JOB1',
    dev: 'NRF_EPD_ABCD',
    stage: 'written',
    plane: 'B',
    ok: true,
  });

  const scan = decodeClientMessage(
    JSON.stringify({
      t: 'scan_result',
      devices: [{ adv: 'NRF_EPD_ABCD', rssi: -52, mac: 'AA:BB:CC:DD:AB:CD' }, { adv: '' }, null],
    }),
  );
  assert.deepEqual(scan, {
    t: 'scan_result',
    devices: [{ adv: 'NRF_EPD_ABCD', rssi: -52, mac: 'AA:BB:CC:DD:AB:CD' }],
  });

  assert.deepEqual(decodeClientMessage('{"t":"pong","ts":1765000000}'), {
    t: 'pong',
    ts: 1765000000,
  });

  assert.equal(decodeClientMessage('not json'), null);
  assert.equal(decodeClientMessage('null'), null);
  assert.equal(decodeClientMessage(JSON.stringify({ t: 'ack', id: 'x', stage: 'bogus' })), null);
  assert.equal(decodeClientMessage(JSON.stringify({ t: 'unknown' })), null);
  // ArrayBuffer 输入
  const bytes = new TextEncoder().encode('{"t":"pong"}');
  assert.deepEqual(decodeClientMessage(bytes.buffer), { t: 'pong' });

  assert.deepEqual(JSON.parse(encodeServerMessage({ t: 'ping', ts: 123 })), {
    t: 'ping',
    ts: 123,
  });
  assert.match(generateJobId(), /^[0-9A-F]{8}$/);
});

// ── 2. 设备 CRUD（D1）───────────────────────────────────────────────

test('设备 CRUD：校验 alias / adv_name 唯一 / 默认值 / 更新与删除', async () => {
  const { d1 } = createD1();
  const env = { DB: d1 };

  const badAlias = await createDevice(env, { alias: 'Bad Alias' });
  assert.equal(badAlias.res.status, 400);

  const badAdv = await createDevice(env, { alias: 'p1', adv_name: 'NRF_EPD_ZZZZ' });
  assert.equal(badAdv.res.status, 400);

  const created = await createDevice(env, {
    alias: 'p1',
    name: ' 客厅大屏 ',
    adv_name: 'nrf_epd_abcd',
    location_name: '北京',
    location_lon: 116.4,
    location_lat: 39.9,
  });
  assert.equal(created.res.status, 201);
  assert.equal(created.json.device.alias, 'p1');
  assert.equal(created.json.device.name, '客厅大屏');
  assert.equal(created.json.device.adv_name, 'NRF_EPD_ABCD');
  assert.equal(created.json.device.model_id, 16);
  assert.equal(created.json.device.width, 648);
  assert.equal(created.json.device.height, 480);
  assert.equal(created.json.device.color, 2);
  assert.equal(created.json.device.template, 'weather');
  assert.equal(created.json.device.enabled, 1);
  assert.ok(created.json.device.created_at > 0);

  const dupAlias = await createDevice(env, { alias: 'p1', adv_name: 'NRF_EPD_1111' });
  assert.equal(dupAlias.res.status, 409);

  const dupAdv = await createDevice(env, { alias: 'p2', adv_name: 'NRF_EPD_ABCD' });
  assert.equal(dupAdv.res.status, 409);

  // 无 adv_name 允许先建档，但入队时会被跳过
  const noAdv = await createDevice(env, { alias: 'p2', name: '卧室', adv_name: null });
  assert.equal(noAdv.res.status, 201);
  assert.equal(noAdv.json.device.adv_name, null);

  // model_id 17（黑白）默认 color=1
  const bw = await createDevice(env, {
    alias: 'p0',
    name: '黑白屏',
    adv_name: 'NRF_EPD_1234',
    model_id: 17,
    sort_order: -1,
  });
  assert.equal(bw.res.status, 201);
  assert.equal(bw.json.device.color, 1);

  const badModel = await createDevice(env, { alias: 'p3', model_id: 99 });
  assert.equal(badModel.res.status, 400);

  const listRes = await handleDevices(new Request('https://x/api/devices'), env);
  const list = await listRes.json();
  assert.equal(listRes.status, 200);
  assert.deepEqual(
    list.devices.map((d) => d.alias),
    ['p0', 'p1', 'p2'],
  );

  // PATCH：修改 name/adv_name/经纬度；adv_name 冲突返回 409
  const patchConflict = await handleDevices(
    jsonReq('https://x/api/devices/p2', 'PATCH', { adv_name: 'NRF_EPD_1234' }),
    env,
  );
  assert.equal(patchConflict.status, 409);

  const patchOk = await handleDevices(
    jsonReq('https://x/api/devices/p2', 'PATCH', {
      name: '卧室小屏',
      adv_name: 'NRF_EPD_7777',
      enabled: false,
      location_name: '上海',
      location_lon: 121.47,
      location_lat: 31.23,
    }),
    env,
  );
  assert.equal(patchOk.status, 200);
  const patched = (await patchOk.json()).device;
  assert.equal(patched.name, '卧室小屏');
  assert.equal(patched.adv_name, 'NRF_EPD_7777');
  assert.equal(patched.enabled, 0);
  assert.equal(patched.location_name, '上海');
  assert.equal(patched.location_lon, 121.47);

  const patchEmpty = await handleDevices(jsonReq('https://x/api/devices/p1', 'PATCH', {}), env);
  assert.equal(patchEmpty.status, 400);

  const patchMissing = await handleDevices(
    jsonReq('https://x/api/devices/nope', 'PATCH', { name: 'x' }),
    env,
  );
  assert.equal(patchMissing.status, 404);

  // 单条 GET + query alias
  const singleRes = await handleDevices(new Request('https://x/api/devices/p1'), env);
  assert.equal(singleRes.status, 200);
  assert.equal((await singleRes.json()).device.alias, 'p1');

  // DELETE
  const delRes = await handleDevices(
    new Request('https://x/api/devices/p0', { method: 'DELETE' }),
    env,
  );
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).alias, 'p0');

  const delAgain = await handleDevices(
    new Request('https://x/api/devices/p0', { method: 'DELETE' }),
    env,
  );
  assert.equal(delAgain.status, 404);

  const putRes = await handleDevices(
    new Request('https://x/api/devices', { method: 'PUT' }),
    env,
  );
  assert.equal(putRes.status, 405);
});

// ── 3. PNG 预览 ──────────────────────────────────────────────────────

function parsePng(bytes) {
  const buf = Buffer.from(bytes);
  assert.deepEqual([...buf.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.slice(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    offset += 12 + len;
  }
  return { width, height, colorType, raw: inflateSync(Buffer.concat(idat)) };
}

test('/api/preview：默认模板输出 648×480 三色 PNG，HEAD/未知模板/方法校验', async () => {
  const { d1 } = createD1();
  const env = { DB: d1 };

  const res = await handlePreview(new Request('https://x/api/preview?city=北京'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  const png = parsePng(new Uint8Array(await res.arrayBuffer()));
  assert.equal(png.width, 648);
  assert.equal(png.height, 480);
  assert.equal(png.colorType, 2);
  assert.equal(png.raw.length, 480 * (648 * 3 + 1));

  const head = await handlePreview(
    new Request('https://x/api/preview', { method: 'HEAD' }),
    env,
  );
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), 'image/png');

  const unknown = await handlePreview(
    new Request('https://x/api/preview?template=calendar'),
    env,
  );
  assert.equal(unknown.status, 400);

  const wrongMethod = await handlePreview(
    new Request('https://x/api/preview', { method: 'POST' }),
    env,
  );
  assert.equal(wrongMethod.status, 405);

  // 小尺寸 planesToPng：红/黑/白像素颜色正确
  // 像素 0：black=1, red=0（红）；像素 1：black=0, red=1（黑）
  const black = new Uint8Array([0b10000000]);
  const red = new Uint8Array([0b01000000]);
  const small = parsePng(await planesToPng(black, red, 2, 1));
  assert.deepEqual([...small.raw.slice(1, 7)], [195, 48, 48, 24, 24, 24]);
});

// ── 4. 队列状态机（纯逻辑）──────────────────────────────────────────

test('QueueDispatcher：阶段迁移、幂等忽略、重试上限与总超时', async () => {
  const storage = new Map();
  const store = {
    async get(k) {
      const v = storage.get(k);
      return v === undefined ? undefined : structuredClone(v);
    },
    async put(k, v) {
      storage.set(k, structuredClone(v));
    },
  };
  const d = new QueueDispatcher(store);
  await d.init(1000);
  const job = {
    id: 'JOB00001',
    alias: 'p1',
    advName: 'NRF_EPD_A001',
    modelId: 16,
    width: 648,
    height: 480,
    color: 2,
    template: 'weather',
    city: '北京',
    lon: null,
    lat: null,
    state: 'PENDING',
    retries: 0,
    createdAt: 1000,
    startedAt: null,
    stateAt: 1000,
  };
  await d.enqueue(job, 1000);
  // 同别名去重，保留最新
  await d.enqueue({ ...job, id: 'JOB00002' }, 1001);
  assert.equal(d.pendingCount, 1);
  const cur = await d.takeNext(1002);
  assert.equal(cur.id, 'JOB00002');
  assert.equal(cur.state, 'SENT');

  // wrong id / wrong dev ignored
  assert.equal((await d.recordAck({ id: 'OTHER', stage: 'connected' }, 1003)).kind, 'ignored');
  assert.equal(
    (await d.recordAck({ id: 'JOB00002', dev: 'NRF_EPD_BBBB', stage: 'connected' }, 1003)).kind,
    'ignored',
  );

  let out = await d.recordAck({ id: 'JOB00002', dev: 'NRF_EPD_A001', stage: 'connected' }, 1100);
  assert.equal(out.kind, 'progress');
  assert.equal(out.state, 'WRITING_B');
  // 回退/重复 stage 忽略
  assert.equal(
    (await d.recordAck({ id: 'JOB00002', dev: 'NRF_EPD_A001', stage: 'connected' }, 1101)).kind,
    'ignored',
  );
  out = await d.recordAck(
    { id: 'JOB00002', dev: 'NRF_EPD_A001', stage: 'written', plane: 'B' },
    1200,
  );
  assert.equal(out.state, 'WRITING_R');
  out = await d.recordAck(
    { id: 'JOB00002', dev: 'NRF_EPD_A001', stage: 'written', plane: 'R' },
    1300,
  );
  assert.equal(out.state, 'REFRESHING');
  out = await d.recordAck({ id: 'JOB00002', dev: 'NRF_EPD_A001', stage: 'refreshed' }, 1400);
  assert.equal(out.kind, 'success');
  assert.equal(d.current, null);

  // 离线暂停超时
  await d.enqueue({ ...job, id: 'JOB00003' }, 2000);
  await d.takeNext(2000);
  const off = await d.checkTimeout(2000 + 20_000, false);
  assert.equal(off.kind, 'offline');
  assert.equal(d.current.id, 'JOB00003');

  // SENT 15s 超时重试 2 次后失败
  let timeout = await d.checkTimeout(2000 + JOB_TIMEOUTS.SENT + 1, true);
  assert.equal(timeout.kind, 'retry');
  assert.equal(d.current.retries, 1);
  assert.equal(d.current.id, 'JOB00003'); // 重试保持 jobId 不变
  timeout = await d.checkTimeout(2000 + 2 * JOB_TIMEOUTS.SENT + 2, true);
  assert.equal(timeout.kind, 'retry');
  assert.equal(d.current.retries, 2);
  timeout = await d.checkTimeout(2000 + 3 * JOB_TIMEOUTS.SENT + 3, true);
  assert.equal(timeout.kind, 'failed');
  assert.equal(d.current, null);
  assert.match(d.lastError.message, /SENT/);

  // ack ok=false 走同样重试路径
  await d.enqueue({ ...job, id: 'JOB00004' }, 5000);
  await d.takeNext(5000);
  const failAck = await d.recordAck(
    { id: 'JOB00004', dev: 'NRF_EPD_A001', stage: 'connected', ok: false, err: 'GATT timeout' },
    5010,
  );
  assert.equal(failAck.kind, 'retry');
  assert.equal(failAck.message, 'GATT timeout');

  // DO 恢复：init 把 current 重置为 SENT
  const d2 = new QueueDispatcher(store);
  const init = await d2.init(6000);
  assert.equal(init.recovered, true);
  assert.equal(d2.current.id, 'JOB00004');
  assert.equal(d2.current.state, 'SENT');

  // 总超时直接失败、不重试
  const d3 = new QueueDispatcher(store, { maxRetries: 2 });
  await d3.init(7000);
  await d3.recordAck(
    { id: 'JOB00004', dev: 'NRF_EPD_A001', stage: 'connected' },
    7010,
  );
  const totalFail = await d3.checkTimeout(7000 + 150_001, true);
  assert.equal(totalFail.kind, 'failed');
  assert.equal(d3.current, null);
  assert.match(d3.lastError.message, /总超时/);
});

// ── 5. Gateway 集成：4 屏严格串行 + 模拟 esp32c3 ─────────────────────

test('Gateway：4 块屏入队严格串行，refreshed 后才发下一块', async () => {
  const { d1 } = createD1();
  const env = { DB: d1 };
  for (let i = 1; i <= 4; i++) {
    const r = await createDevice(env, {
      alias: `p${i}`,
      name: `屏${i}`,
      adv_name: `NRF_EPD_A00${i}`,
      location_name: '北京',
      sort_order: i,
    });
    assert.equal(r.res.status, 201);
  }

  const clock = { t: 1_700_000_000_000 };
  const { ctx } = createDOContext();
  const gw = new Gateway(ctx, env, { now: () => clock.t });
  const server = await connectGateway(gw, ctx, {
    devices: ['NRF_EPD_A001', 'NRF_EPD_A002', 'NRF_EPD_A003', 'NRF_EPD_A004'],
  });

  const enq = await enqueueViaDO(gw, ['p1', 'p2', 'p3', 'p4']);
  assert.equal(enq.res.status, 200);
  assert.equal(enq.json.enqueued, 4);
  assert.equal(enq.json.status.current.alias, 'p1');
  assert.equal(enq.json.status.pendingCount, 3);

  let bundles = sentJobBundles(server);
  assert.equal(bundles.length, 1, '未 ack 前只能发送一块屏');
  const first = bundles[0];
  assert.equal(first.msg.dev, 'NRF_EPD_A001');
  assert.equal(first.msg.modelId, 16);
  assert.equal(first.msg.w, 648);
  assert.equal(first.msg.h, 480);
  assert.equal(first.msg.color, 2);
  assert.deepEqual(first.msg.planes, ['B', 'R']);
  assert.equal(first.msg.timeoutMs, 90_000);
  assert.match(first.msg.id, /^[0-9A-F]{8}$/);
  assert.equal(first.black.jobId, first.msg.id);
  assert.equal(first.black.plane, 'B');
  assert.equal(first.red.jobId, first.msg.id);
  assert.equal(first.red.plane, 'R');
  assert.equal(first.black.data.length, 81 * 480);
  assert.equal(first.red.data.length, 81 * 480);

  const ids = [];
  const expectedDevs = ['NRF_EPD_A001', 'NRF_EPD_A002', 'NRF_EPD_A003', 'NRF_EPD_A004'];

  for (let index = 0; index < 4; index++) {
    bundles = sentJobBundles(server);
    assert.equal(bundles.length, index + 1, `第 ${index + 1} 块屏才应开始`);
    const job = bundles[index].msg;
    assert.equal(job.dev, expectedDevs[index]);
    assert.ok(!ids.includes(job.id), '每块屏应为新 jobId');
    ids.push(job.id);

    await sendAck(gw, server, {
      id: job.id,
      dev: job.dev,
      stage: 'connected',
    });
    let st = await statusViaDO(gw);
    assert.equal(st.current?.state, 'WRITING_B');
    assert.equal(sentJobBundles(server).length, index + 1);

    await sendAck(gw, server, {
      id: job.id,
      dev: job.dev,
      stage: 'written',
      plane: 'B',
    });
    st = await statusViaDO(gw);
    assert.equal(st.current?.state, 'WRITING_R');
    assert.equal(sentJobBundles(server).length, index + 1);

    await sendAck(gw, server, {
      id: job.id,
      dev: job.dev,
      stage: 'written',
      plane: 'R',
    });
    st = await statusViaDO(gw);
    assert.equal(st.current?.state, 'REFRESHING');
    assert.equal(sentJobBundles(server).length, index + 1, '只写数据不刷新不能放行下一块');

    await sendAck(gw, server, {
      id: job.id,
      dev: job.dev,
      stage: 'refreshed',
    });
    st = await statusViaDO(gw);
    if (index < 3) {
      assert.equal(st.current?.alias, `p${index + 2}`);
      assert.equal(st.pendingCount, 3 - index - 1);
    } else {
      assert.equal(st.current, null);
      assert.equal(st.pendingCount, 0);
    }
  }

  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 4);
  assert.deepEqual(
    bundles.map((b) => b.msg.dev),
    expectedDevs,
  );
  // 任何时刻不会同时出现两个未完成的 job 帧组（jobId 串行）
  const finalStatus = await statusViaDO(gw);
  assert.equal(finalStatus.online, true);
  assert.equal(finalStatus.current, null);
  assert.equal(finalStatus.pendingCount, 0);
});

test('Gateway：超时重试 2 次后跳过并继续下一块，重试保持 jobId 不变', async () => {
  const { d1 } = createD1();
  const env = { DB: d1 };
  await createDevice(env, { alias: 'p1', adv_name: 'NRF_EPD_B001', sort_order: 1 });
  await createDevice(env, { alias: 'p2', adv_name: 'NRF_EPD_B002', sort_order: 2 });

  const clock = { t: 1_700_000_000_000 };
  const { ctx } = createDOContext();
  const gw = new Gateway(ctx, env, { now: () => clock.t });
  const server = await connectGateway(gw, ctx);
  await enqueueViaDO(gw, ['p1', 'p2']);

  let bundles = sentJobBundles(server);
  assert.equal(bundles.length, 1);
  const jobId = bundles[0].msg.id;

  // 第一次 SENT 超时 → retry #1，重发同一 jobId
  clock.t += JOB_TIMEOUTS.SENT + 1;
  await gw.alarm();
  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 2);
  assert.equal(bundles[1].msg.id, jobId);
  let st = await statusViaDO(gw);
  assert.equal(st.current?.alias, 'p1');
  assert.equal(st.current?.state, 'SENT');
  assert.equal(st.current?.retries, 1);
  assert.equal(st.pendingCount, 1);

  // 第二次超时 → retry #2
  clock.t += JOB_TIMEOUTS.SENT + 1;
  await gw.alarm();
  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 3);
  assert.equal(bundles[2].msg.id, jobId);
  st = await statusViaDO(gw);
  assert.equal(st.current?.retries, 2);

  // 第三次超时 → FAILED，不阻塞下一块
  clock.t += JOB_TIMEOUTS.SENT + 1;
  await gw.alarm();
  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 4);
  assert.equal(bundles[3].msg.dev, 'NRF_EPD_B002');
  assert.notEqual(bundles[3].msg.id, jobId);
  st = await statusViaDO(gw);
  assert.equal(st.current?.alias, 'p2');
  assert.equal(st.current?.state, 'SENT');
  assert.equal(st.pendingCount, 0);
  assert.equal(st.lastError.alias, 'p1');
  assert.match(st.lastError.message, /超时/);

  // 当前 p2 收到失败 ack → 重试且 jobId 不变，然后正常刷新完成
  const p2Id = bundles[3].msg.id;
  await sendAck(gw, server, {
    id: p2Id,
    dev: 'NRF_EPD_B002',
    stage: 'connected',
    ok: false,
    err: 'GATT timeout',
  });
  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 5);
  assert.equal(bundles[4].msg.id, p2Id);
  st = await statusViaDO(gw);
  assert.equal(st.current?.retries, 1);

  await sendAck(gw, server, { id: p2Id, dev: 'NRF_EPD_B002', stage: 'refreshed' });
  st = await statusViaDO(gw);
  assert.equal(st.current, null);
  assert.equal(st.pendingCount, 0);
});

test('Gateway：断线重连重发 in-flight（jobId 不变），DO 驱逐后恢复重发', async () => {
  const { d1 } = createD1();
  const env = { DB: d1 };
  await createDevice(env, { alias: 'p1', adv_name: 'NRF_EPD_C001', sort_order: 1 });
  await createDevice(env, { alias: 'p2', adv_name: 'NRF_EPD_C002', sort_order: 2 });

  const clock = { t: 1_700_000_000_000 };
  const { ctx, store, sockets } = createDOContext();
  const gw = new Gateway(ctx, env, { now: () => clock.t });
  const server1 = await connectGateway(gw, ctx);
  await enqueueViaDO(gw, ['p1', 'p2']);

  let bundles = sentJobBundles(server1);
  assert.equal(bundles.length, 1);
  const job1Id = bundles[0].msg.id;
  await sendAck(gw, server1, { id: job1Id, dev: 'NRF_EPD_C001', stage: 'connected' });

  // 断线
  await gw.webSocketClose(server1, 1006, 'gone', false);
  await gw.alarm();
  let st = await statusViaDO(gw);
  assert.equal(st.online, false);
  assert.equal(st.current?.alias, 'p1');
  assert.equal(st.current?.state, 'WRITING_B');
  assert.equal(st.pendingCount, 1);

  // 离线超过阶段超时也不失败（暂停计时）
  clock.t += 60_000;
  await gw.alarm();
  st = await statusViaDO(gw);
  assert.equal(st.current?.alias, 'p1');
  assert.equal(st.lastError, null);

  // 重连 + hello → 重发当前 p1（jobId 不变），不重发已发过的其它帧
  const server2 = await connectGateway(gw, ctx, { fw: 'sim-reconnect' });
  bundles = sentJobBundles(server2);
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].msg.id, job1Id);
  assert.equal(bundles[0].msg.dev, 'NRF_EPD_C001');
  assert.equal(bundles[0].black.jobId, job1Id);

  // p1 完成 → p2 发送
  await sendAck(gw, server2, { id: job1Id, dev: 'NRF_EPD_C001', stage: 'refreshed' });
  bundles = sentJobBundles(server2);
  assert.equal(bundles.length, 2);
  const job2Id = bundles[1].msg.id;
  assert.notEqual(job2Id, job1Id);
  assert.equal(bundles[1].msg.dev, 'NRF_EPD_C002');
  await sendAck(gw, server2, { id: job2Id, dev: 'NRF_EPD_C002', stage: 'connected' });

  // 模拟 DO 被驱逐：新 Gateway 实例共享持久化 storage 与 hibernation socket
  const ctx2 = createDOContext(store, sockets);
  const gw2 = new Gateway(ctx2.ctx, env, { now: () => clock.t });
  await gw2.fetch(new Request('https://do.internal/status')); // 等待 ready
  st = await statusViaDO(gw2);
  assert.equal(st.current?.alias, 'p2');
  assert.equal(st.current?.state, 'SENT', '恢复后 current 重置为 SENT 等待重发');

  await gw2.alarm();
  bundles = sentJobBundles(server2);
  assert.equal(bundles.length, 3);
  assert.equal(bundles[2].msg.id, job2Id, '驱逐恢复重发保持 jobId 不变');
  assert.equal(bundles[2].msg.dev, 'NRF_EPD_C002');

  await sendAck(gw2, server2, { id: job2Id, dev: 'NRF_EPD_C002', stage: 'refreshed' });
  st = await statusViaDO(gw2);
  assert.equal(st.current, null);
  assert.equal(st.pendingCount, 0);
});

test('Gateway：网关离线时 pending 不丢、同别名去重留最新；上线后推完', async () => {
  const { d1 } = createD1();
  const env = { DB: d1 };
  await createDevice(env, { alias: 'p1', adv_name: 'NRF_EPD_D001', sort_order: 1 });
  await createDevice(env, { alias: 'p2', adv_name: 'NRF_EPD_D002', sort_order: 2 });
  // 无 adv_name 的设备入队应被跳过并记录 lastError
  await createDevice(env, { alias: 'p3', adv_name: null, sort_order: 3 });

  const clock = { t: 1_700_000_000_000 };
  const { ctx } = createDOContext();
  const gw = new Gateway(ctx, env, { now: () => clock.t });

  const first = await enqueueViaDO(gw, ['p1', 'p2', 'p3']);
  assert.equal(first.json.enqueued, 2);
  assert.equal(first.json.skipped, 1);
  assert.equal(first.json.status.online, false);
  assert.equal(first.json.status.current, null);
  assert.equal(first.json.status.pendingCount, 2);
  assert.equal(first.json.status.lastError.alias, 'p3');
  const p1OldId = first.json.status.pending.find((j) => j.alias === 'p1').id;
  const p2Id = first.json.status.pending.find((j) => j.alias === 'p2').id;

  // 离线 alarm 不丢队列
  clock.t += 30_001;
  await gw.alarm();
  let st = await statusViaDO(gw);
  assert.equal(st.pendingCount, 2);
  assert.equal(st.current, null);

  // 再次入队 p1 → 替换旧 pending，保留最新
  const second = await enqueueViaDO(gw, ['p1']);
  assert.equal(second.json.deduplicated, 1);
  assert.equal(second.json.status.pendingCount, 2);
  const p1NewId = second.json.status.pending.find((j) => j.alias === 'p1').id;
  assert.notEqual(p1NewId, p1OldId);

  // 网关上线 → 按顺序推送 p2、p1（最新）
  const server = await connectGateway(gw, ctx);
  let bundles = sentJobBundles(server);
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].msg.dev, 'NRF_EPD_D002');
  assert.equal(bundles[0].msg.id, p2Id);

  await sendAck(gw, server, { id: p2Id, dev: 'NRF_EPD_D002', stage: 'refreshed' });
  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 2);
  assert.equal(bundles[1].msg.dev, 'NRF_EPD_D001');
  assert.equal(bundles[1].msg.id, p1NewId);

  await sendAck(gw, server, { id: p1NewId, dev: 'NRF_EPD_D001', stage: 'refreshed' });
  st = await statusViaDO(gw);
  assert.equal(st.current, null);
  assert.equal(st.pendingCount, 0);
});

// ── 6. Worker 路由 / scheduled / 鉴权 / scan ─────────────────────────

function createWorkerEnv(gw, overrides = {}) {
  const { d1 } = createD1();
  const env = {
    DB: d1,
    CAIYUN_TOKEN: 'test-caiyun-token',
    GATEWAY_WS_TOKEN: 'ws-secret-token',
    ASSETS: {
      async fetch(req) {
        return new Response(`asset:${new URL(req.url).pathname}`, { status: 200 });
      },
    },
    GATEWAY: {
      idFromName(name) {
        return name;
      },
      get(id) {
        assert.equal(id, 'main');
        return {
          async fetch(input, init) {
            if (typeof input === 'string') return gw.fetch(new Request(input, init));
            return gw.fetch(input);
          },
        };
      },
    },
    ...overrides,
  };
  return env;
}

test('Worker 路由：/device/ws 鉴权、/api/status、/api/refresh、/api/scan、未知 API 与静态资源', async () => {
  const clock = { t: 1_700_000_000_000 };
  const { ctx } = createDOContext();
  const { d1 } = createD1();
  const bootstrapEnv = { DB: d1 };
  await createDevice(bootstrapEnv, { alias: 'p1', adv_name: 'NRF_EPD_E001' });

  const gw = new Gateway(ctx, bootstrapEnv, { now: () => clock.t });
  const env = createWorkerEnv(gw, { DB: d1 });

  // /device/ws：缺 Upgrade → 426；token 错/缺失 → 403
  const noUpgrade = await workerDefault.fetch(
    new Request('https://example.com/device/ws', { headers: { 'X-Gateway-Token': 'ws-secret-token' } }),
    env,
    {},
  );
  assert.equal(noUpgrade.status, 426);

  const noToken = await workerDefault.fetch(
    new Request('https://example.com/device/ws', { headers: { Upgrade: 'websocket' } }),
    env,
    {},
  );
  assert.equal(noToken.status, 403);

  const badToken = await workerDefault.fetch(
    new Request('https://example.com/device/ws', {
      headers: { Upgrade: 'websocket', 'X-Gateway-Token': 'wrong' },
    }),
    env,
    {},
  );
  assert.equal(badToken.status, 403);

  // 正确 token → 进入 DO WebSocket 升级
  const okWs = await workerDefault.fetch(
    new Request('https://example.com/device/ws', {
      headers: { Upgrade: 'websocket', 'X-Gateway-Token': 'ws-secret-token' },
    }),
    env,
    {},
  );
  assert.equal(okWs.status, 101);
  const server = ctx.sockets[ctx.sockets.length - 1];
  await gw.webSocketMessage(server, JSON.stringify({ t: 'hello', fw: 'sim', devices: [] }));

  const statusRes = await workerDefault.fetch(
    new Request('https://example.com/api/status'),
    env,
    {},
  );
  assert.equal(statusRes.status, 200);
  const status = await statusRes.json();
  assert.equal(status.online, true);
  assert.equal(status.gateway.fw, 'sim');

  // /api/refresh 指定别名立即入队并发送
  const refreshRes = await workerDefault.fetch(
    jsonReq('https://example.com/api/refresh', 'POST', { alias: 'p1' }),
    env,
    {},
  );
  assert.equal(refreshRes.status, 200);
  const refreshJson = await refreshRes.json();
  assert.equal(refreshJson.ok, true);
  assert.equal(refreshJson.enqueued, 1);
  let bundles = sentJobBundles(server);
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].msg.dev, 'NRF_EPD_E001');
  const jobId = bundles[0].msg.id;
  await sendAck(gw, server, { id: jobId, dev: 'NRF_EPD_E001', stage: 'refreshed' });

  // /api/refresh 非法 alias → 400
  const badRefresh = await handleRefresh(
    jsonReq('https://example.com/api/refresh', 'POST', { alias: 'BAD ALIAS' }),
    env,
  );
  assert.equal(badRefresh.status, 400);

  // /api/scan：POST 下发 scan；scan_result 写入 status；GET 读取 lastScan
  const scanRes = await workerDefault.fetch(
    jsonReq('https://example.com/api/scan', 'POST', { durationMs: 5000 }),
    env,
    {},
  );
  assert.equal(scanRes.status, 200);
  const scanJson = await scanRes.json();
  assert.equal(scanJson.ok, true);
  const scanCtrl = sentControlMessages(server).find((m) => m.t === 'scan');
  assert.deepEqual(scanCtrl, { t: 'scan', durationMs: 5000 });

  await gw.webSocketMessage(
    server,
    JSON.stringify({
      t: 'scan_result',
      devices: [{ adv: 'NRF_EPD_E001', rssi: -48, mac: 'AA:BB:CC:DD:E0:01' }],
    }),
  );
  const scanGet = await workerDefault.fetch(
    new Request('https://example.com/api/scan'),
    env,
    {},
  );
  const scanGetJson = await scanGet.json();
  assert.equal(scanGetJson.lastScan.devices[0].adv, 'NRF_EPD_E001');
  assert.equal(scanGetJson.lastScan.devices[0].mac, 'AA:BB:CC:DD:E0:01');

  // 离线扫描 → 503
  await gw.webSocketClose(server, 1000, 'bye', true);
  const scanOffline = await workerDefault.fetch(
    jsonReq('https://example.com/api/scan', 'POST', { durationMs: 1000 }),
    env,
    {},
  );
  assert.equal(scanOffline.status, 503);

  // 未知 API → 404 JSON；页面路径 → ASSETS
  const notFoundApi = await workerDefault.fetch(
    new Request('https://example.com/api/nope'),
    env,
    {},
  );
  assert.equal(notFoundApi.status, 404);
  assert.equal((await notFoundApi.json()).ok, false);

  const page = await workerDefault.fetch(new Request('https://example.com/index.html'), env, {});
  assert.equal(page.status, 200);
  assert.equal(await page.text(), 'asset:/index.html');
});

test('scheduled()：只枚举 enabled 设备入队，离线时保留 pending', async () => {
  const clock = { t: 1_700_000_000_000 };
  const { ctx } = createDOContext();
  const { d1 } = createD1();
  const bootstrapEnv = { DB: d1 };
  await createDevice(bootstrapEnv, { alias: 'p1', adv_name: 'NRF_EPD_F001', sort_order: 1 });
  await createDevice(bootstrapEnv, { alias: 'p2', adv_name: 'NRF_EPD_F002', sort_order: 2 });
  await createDevice(bootstrapEnv, {
    alias: 'p3',
    adv_name: 'NRF_EPD_F003',
    enabled: 0,
    sort_order: 3,
  });

  const gw = new Gateway(ctx, bootstrapEnv, { now: () => clock.t });
  const env = createWorkerEnv(gw, { DB: d1 });

  await scheduled({ cron: '5 * * * *' }, env, {});
  let st = await statusViaDO(gw);
  assert.equal(st.current, null);
  assert.equal(st.pendingCount, 2);
  assert.deepEqual(
    st.pending.map((j) => j.alias),
    ['p1', 'p2'],
  );

  // 上线后由 hello 触发推完
  const server = await connectGateway(gw, ctx);
  let bundles = sentJobBundles(server);
  assert.equal(bundles.length, 1);
  assert.equal(bundles[0].msg.dev, 'NRF_EPD_F001');
  const id1 = bundles[0].msg.id;
  await sendAck(gw, server, { id: id1, dev: 'NRF_EPD_F001', stage: 'refreshed' });
  bundles = sentJobBundles(server);
  assert.equal(bundles.length, 2);
  assert.equal(bundles[1].msg.dev, 'NRF_EPD_F002');
  await sendAck(gw, server, { id: bundles[1].msg.id, dev: 'NRF_EPD_F002', stage: 'refreshed' });
  st = await statusViaDO(gw);
  assert.equal(st.current, null);
  assert.equal(st.pendingCount, 0);
});
