// epd-dashboard 管理页（W3）：设备台账 CRUD / 触发刷新 / 队列状态 / 预览 / Web Bluetooth 直推。
// 同构渲染与 BLE 协议逻辑位于 src/render、src/ble，由 scripts/build-public.mjs 生成到 public/js/。

import { renderTemplate, WEATHER_WIDTH, WEATHER_HEIGHT } from './js/render/templates/index.js';
import { planesToRgba, solidPlanes } from './js/render/planes.js';
import { deserializeWeatherVM } from './js/weather/json.js';
import {
  EPD_CMD_CHAR_UUID,
  EPD_MODEL_ID_583_TRI,
  EPD_SERVICE_UUID,
  EPD_VER_CHAR_UUID,
  formatFirmwareVersion,
} from './js/ble/commands.js';
import { EpdBleSession } from './js/ble/session.js';
import { describeBluetoothSupport } from './js/ble/compat.js';

const $ = (id) => document.getElementById(id);

const state = {
  devices: [],
  editingAlias: null,
  status: null,
  preview: null,
  previewStale: false,
  ble: {
    supported: !!navigator.bluetooth,
    device: null,
    server: null,
    char: null,
    session: null,
    connected: false,
    name: '',
  },
  busy: { connecting: false, rendering: false, pushing: false, clearing: false },
};

// ── 通用 UI 工具 ──────────────────────────────────────────────────────

let toastTimer = null;
function showToast(message, kind = '') {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast${kind ? ` ${kind}` : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3600);
}

function fmtTime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ` +
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function log(message, kind = '') {
  const el = $('ble-log');
  const line = document.createElement('div');
  line.className = `log-line${kind ? ` ${kind}` : ''}`;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const text = document.createElement('span');
  text.textContent = message;
  line.append(time, text);
  el.appendChild(line);
  while (el.childNodes.length > 60) el.removeChild(el.firstChild);
  el.scrollTop = el.scrollHeight;
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || (data && data.ok === false)) {
    throw new Error((data && data.error) || `HTTP ${res.status}`);
  }
  return data ?? {};
}

// ── 设备台账 ──────────────────────────────────────────────────────────

const MODEL_LABELS = {
  16: '0x10 · 5.83" 三色',
  17: '0x11 · 5.83" 黑白',
};

function cell(text, className = '') {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

function renderDeviceTable() {
  const tbody = $('device-tbody');
  tbody.textContent = '';
  $('devices-empty').hidden = state.devices.length > 0;

  for (const d of state.devices) {
    const tr = document.createElement('tr');

    tr.appendChild(cell(d.alias, 'mono'));
    tr.appendChild(cell(d.name));
    tr.appendChild(cell(d.adv_name || '—', 'mono'));
    tr.appendChild(cell(d.mac || '—', 'mono'));
    tr.appendChild(cell(MODEL_LABELS[d.model_id] || `0x${Number(d.model_id).toString(16)}`));
    tr.appendChild(cell(d.template));

    const loc = d.location_name || '—';
    const coord = typeof d.location_lon === 'number' && typeof d.location_lat === 'number'
      ? ` (${d.location_lon}, ${d.location_lat})`
      : '';
    tr.appendChild(cell(`${loc}${coord}`));

    const stateTd = document.createElement('td');
    const tag = document.createElement('span');
    tag.className = `tag ${d.enabled ? 'ok' : 'off'}`;
    tag.textContent = d.enabled ? '启用' : '停用';
    stateTd.appendChild(tag);
    tr.appendChild(stateTd);

    tr.appendChild(cell(String(d.sort_order ?? 0)));

    const actionsTd = document.createElement('td');
    actionsTd.className = 'actions-cell';

    const btnRefresh = document.createElement('button');
    btnRefresh.type = 'button';
    btnRefresh.className = 'small';
    btnRefresh.textContent = '刷新';
    btnRefresh.addEventListener('click', () => refreshDevice(d.alias));
    actionsTd.appendChild(btnRefresh);

    const btnEdit = document.createElement('button');
    btnEdit.type = 'button';
    btnEdit.className = 'small';
    btnEdit.textContent = '编辑';
    btnEdit.addEventListener('click', () => openEditor(d));
    actionsTd.appendChild(btnEdit);

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'small danger';
    btnDel.textContent = '删除';
    btnDel.addEventListener('click', () => deleteDevice(d));
    actionsTd.appendChild(btnDel);

    tr.appendChild(actionsTd);
    tbody.appendChild(tr);
  }
}

function populateSourceSelect() {
  const select = $('ble-source');
  const current = select.value;
  select.textContent = '';
  const sample = document.createElement('option');
  sample.value = '';
  sample.textContent = '临时示例（北京）';
  select.appendChild(sample);
  for (const d of state.devices) {
    const opt = document.createElement('option');
    opt.value = d.alias;
    opt.textContent = `${d.alias} · ${d.name}${d.adv_name ? `（${d.adv_name}）` : '（未绑定广播名）'}`;
    select.appendChild(opt);
  }
  select.value = [...select.options].some((o) => o.value === current) ? current : '';
}

async function loadDevices() {
  try {
    const data = await api('/api/devices');
    state.devices = Array.isArray(data.devices) ? data.devices : [];
    renderDeviceTable();
    populateSourceSelect();
  } catch (err) {
    showToast(`加载设备失败: ${err.message}`, 'error');
  }
}

function openEditor(device = null) {
  state.editingAlias = device ? device.alias : null;
  $('editor-card').hidden = false;
  $('editor-title').textContent = device ? `编辑设备：${device.alias}` : '添加设备';
  $('form-error').hidden = true;
  $('form-error').textContent = '';

  const aliasInput = $('f-alias');
  aliasInput.value = device ? device.alias : '';
  aliasInput.readOnly = !!device;
  $('f-name').value = device ? device.name : '';
  $('f-adv-name').value = device && device.adv_name ? device.adv_name : '';
  $('f-mac').value = device && device.mac ? device.mac : '';
  $('f-model-id').value = String(device ? device.model_id : 16);
  $('f-template').value = device ? device.template : 'weather';
  $('f-location-name').value = device && device.location_name ? device.location_name : '';
  $('f-location-lon').value = device && typeof device.location_lon === 'number' ? String(device.location_lon) : '';
  $('f-location-lat').value = device && typeof device.location_lat === 'number' ? String(device.location_lat) : '';
  $('f-sort-order').value = String(device ? device.sort_order : 0);
  $('f-enabled').checked = device ? !!device.enabled : true;

  $('editor-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  aliasInput.focus();
}

function closeEditor() {
  state.editingAlias = null;
  $('editor-card').hidden = true;
}

function formError(message) {
  const el = $('form-error');
  el.textContent = message;
  el.hidden = false;
}

function optionalNumber(raw) {
  const text = raw.trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : NaN;
}

async function submitDeviceForm(event) {
  event.preventDefault();
  const editing = state.editingAlias;
  const alias = $('f-alias').value.trim();
  const name = $('f-name').value.trim();
  if (!/^[a-z0-9_-]{1,32}$/.test(alias)) {
    formError('alias 必须匹配 ^[a-z0-9_-]{1,32}$');
    return;
  }
  if (!name) {
    formError('显示名称不能为空');
    return;
  }

  const advNameRaw = $('f-adv-name').value.trim();
  const advName = advNameRaw ? advNameRaw.toUpperCase() : null;
  if (advName !== null && !/^NRF_EPD_[0-9A-F]{4}$/.test(advName)) {
    formError('广播名必须形如 NRF_EPD_ABCD（4 位十六进制）');
    return;
  }
  const macRaw = $('f-mac').value.trim();
  const mac = macRaw ? macRaw.toUpperCase() : null;
  if (mac !== null && !/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
    formError('MAC 格式应为 AA:BB:CC:DD:EE:FF');
    return;
  }

  const lon = optionalNumber($('f-location-lon').value);
  const lat = optionalNumber($('f-location-lat').value);
  if (Number.isNaN(lon) || (lon !== null && (lon < -180 || lon > 180))) {
    formError('经度必须是 -180~180 的数字或留空');
    return;
  }
  if (Number.isNaN(lat) || (lat !== null && (lat < -90 || lat > 90))) {
    formError('纬度必须是 -90~90 的数字或留空');
    return;
  }
  const sortOrder = Number($('f-sort-order').value || 0);
  if (!Number.isInteger(sortOrder)) {
    formError('排序必须是整数');
    return;
  }

  const payload = {
    name,
    adv_name: advName,
    mac,
    model_id: Number($('f-model-id').value),
    template: $('f-template').value,
    location_name: $('f-location-name').value.trim() || null,
    location_lon: lon,
    location_lat: lat,
    sort_order: sortOrder,
    enabled: $('f-enabled').checked ? 1 : 0,
  };
  if (!editing) payload.alias = alias;

  const btn = $('btn-save');
  btn.disabled = true;
  try {
    if (editing) {
      await api(`/api/devices/${encodeURIComponent(editing)}`, { method: 'PATCH', body: payload });
      showToast(`已更新设备 ${editing}`, 'ok');
    } else {
      await api('/api/devices', { method: 'POST', body: payload });
      showToast(`已添加设备 ${alias}`, 'ok');
    }
    closeEditor();
    await loadDevices();
    await loadStatus();
  } catch (err) {
    formError(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function deleteDevice(device) {
  if (!confirm(`确认删除设备「${device.alias} · ${device.name}」？此操作不可撤销。`)) return;
  try {
    await api(`/api/devices/${encodeURIComponent(device.alias)}`, { method: 'DELETE' });
    if (state.editingAlias === device.alias) closeEditor();
    showToast(`已删除设备 ${device.alias}`, 'ok');
    await loadDevices();
  } catch (err) {
    showToast(`删除失败: ${err.message}`, 'error');
  }
}

async function refreshDevice(alias) {
  try {
    const data = await api('/api/refresh', { method: 'POST', body: { alias } });
    showToast(`已入队 ${alias}（当前待发 ${data.enqueued ?? 0}）`, 'ok');
    await loadStatus();
  } catch (err) {
    showToast(`刷新失败: ${err.message}`, 'error');
  }
}

async function refreshAll() {
  if (!confirm('确认刷新全部已启用设备？（队列将串行逐块推送）')) return;
  try {
    const data = await api('/api/refresh', { method: 'POST', body: {} });
    showToast(`已入队 ${data.enqueued ?? 0} 块设备`, 'ok');
    await loadStatus();
  } catch (err) {
    showToast(`刷新失败: ${err.message}`, 'error');
  }
}

// ── 队列 / 网关状态 ───────────────────────────────────────────────────

function itemHtml(label, value) {
  const wrap = document.createElement('span');
  wrap.className = 'item';
  const l = document.createElement('span');
  l.className = 'label';
  l.textContent = label;
  const v = document.createElement('span');
  v.textContent = value;
  wrap.append(l, v);
  return wrap;
}

function renderStatus() {
  const st = state.status;
  const pill = $('gw-pill');
  const clock = $('clock-pill');
  const summary = $('queue-summary');
  const pendingBox = $('queue-pending');
  summary.textContent = '';
  pendingBox.textContent = '';

  if (!st) {
    pill.textContent = '网关状态未知';
    pill.className = 'pill';
    clock.textContent = '—';
    return;
  }

  pill.textContent = st.online ? '网关在线' : '网关离线';
  pill.className = `pill ${st.online ? 'ok' : 'warn'}`;
  clock.textContent = fmtTime(st.now);

  const gw = st.gateway || {};
  summary.appendChild(itemHtml('网关', st.online ? (gw.fw ? `在线 · fw ${gw.fw}` : '在线') : '离线（待发队列保留）'));
  if (st.current) {
    summary.appendChild(itemHtml('当前', `${st.current.alias} · ${st.current.state} · 重试 ${st.current.retries}`));
  } else {
    summary.appendChild(itemHtml('当前', '空闲'));
  }
  summary.appendChild(itemHtml('待发', `${st.pendingCount ?? 0} 块`));
  if (st.lastScan && Array.isArray(st.lastScan.devices)) {
    summary.appendChild(itemHtml('最近扫描', `${st.lastScan.devices.length} 台设备`));
  }
  if (st.lastError) {
    summary.appendChild(itemHtml('上次错误', `${st.lastError.alias}：${st.lastError.message}（${fmtTime(st.lastError.at)}）`));
  }

  const pending = Array.isArray(st.pending) ? st.pending : [];
  if (pending.length > 0) {
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const label of ['排队序号', '别名', '广播名', '模板', '入队时间']) {
      const th = document.createElement('th');
      th.textContent = label;
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    pending.forEach((job, i) => {
      const tr = document.createElement('tr');
      tr.appendChild(cell(String(i + 1)));
      tr.appendChild(cell(job.alias, 'mono'));
      tr.appendChild(cell(job.advName, 'mono'));
      tr.appendChild(cell(job.template));
      tr.appendChild(cell(fmtTime(job.createdAt)));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    pendingBox.appendChild(table);
  }
}

async function loadStatus() {
  try {
    state.status = await api('/api/status');
  } catch {
    state.status = null;
  }
  renderStatus();
}

// ── 预览（同构渲染） ──────────────────────────────────────────────────

function drawPreview(planes) {
  const canvas = $('ble-canvas');
  const ctx = canvas.getContext('2d');
  const width = state.preview.width;
  const height = state.preview.height;
  const rgba = planesToRgba(planes.black, planes.red, width, height);
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
}

async function renderPreview() {
  if (state.busy.rendering) return;
  state.busy.rendering = true;
  updateBleButtons();
  try {
    const alias = $('ble-source').value;
    const template = $('ble-template').value;
    const query = alias
      ? `/api/weather?alias=${encodeURIComponent(alias)}`
      : '/api/weather?city=%E5%8C%97%E4%BA%AC';
    const data = await api(query);
    const weather = deserializeWeatherVM(data.weather);
    const bmp = renderTemplate({ template, weather, now: new Date() });
    const planes = bmp.toPlanes();

    state.preview = { planes, width: bmp.width, height: bmp.height, template, alias: alias || null };
    state.previewStale = false;
    drawPreview(planes);

    const origin = data.source === 'caiyun' ? '彩云实况' : '示例数据';
    const expectW = template === 'weather' ? WEATHER_WIDTH : bmp.width;
    const expectH = template === 'weather' ? WEATHER_HEIGHT : bmp.height;
    $('preview-caption').textContent =
      `${weather.city} · 更新于 ${fmtTime(weather.updatedAt.getTime())} · ${origin} · ` +
      `${bmp.width}×${bmp.height}（黑面 ${planes.black.length} B / 红面 ${planes.red.length} B）` +
      (bmp.width === expectW && bmp.height === expectH ? '' : ' · 尺寸与模板常量不一致');
  } catch (err) {
    log(`预览生成失败: ${err.message}`, 'error');
    showToast(`预览生成失败: ${err.message}`, 'error');
  } finally {
    state.busy.rendering = false;
    updateBleButtons();
  }
}

// ── Web Bluetooth 直连（W3-2 / W3-4 / W3-6） ──────────────────────────

function sessionStateText() {
  const ble = state.ble;
  if (!ble.connected || !ble.session) return '未连接';
  const s = ble.session;
  const cfg = s.config ? `型号 0x${s.config.modelId.toString(16).toUpperCase()}` : '型号未知';
  return `${ble.name} · ${cfg} · MTU ${s.mtu} · RLE ${s.rleSupport ? '开' : '关'}`;
}

function updateBleState() {
  const el = $('ble-conn-state');
  el.textContent = sessionStateText();
  el.className = `conn-state${state.ble.connected ? ' connected' : ''}`;
}

function updateBleButtons() {
  const ble = state.ble;
  const busy = state.busy;
  const busyBle = busy.pushing || busy.clearing;
  $('btn-render').disabled = busy.rendering || busyBle;
  $('btn-ble-connect').disabled = !ble.supported || busy.connecting || busyBle || ble.connected;
  $('btn-ble-disconnect').disabled = !ble.connected || busyBle;
  $('btn-ble-clear').disabled = !ble.connected || !ble.session || busyBle || busy.connecting;
  $('btn-ble-black').disabled = !ble.connected || !ble.session || busyBle || busy.connecting;
  $('btn-ble-push').disabled =
    !ble.connected || !ble.session || !state.preview || state.previewStale || busyBle || busy.connecting;
}

function decodeDataView(value) {
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

function handleNotification(bytes) {
  const session = state.ble.session;
  if (!session) return;
  const result = session.onNotification(bytes);
  if (result.kind === 'config') {
    const cfg = result.config;
    log(`收到配置：型号 0x${cfg.modelId.toString(16).toUpperCase().padStart(2, '0')}，wakeup_pin 0x${cfg.wakeupPin.toString(16).toUpperCase().padStart(2, '0')}`);
  } else if (result.kind === 'mtu') {
    log(`固件能力：mtu=${result.mtu}，rle=${result.rle ? 1 : 0}`);
  } else if (result.kind === 'time') {
    log(`固件时间戳：${result.ts}`);
  } else if (result.text) {
    log(`通知：${result.text}`);
  }
  updateBleState();
}

function handleBleDisconnected() {
  const wasConnected = state.ble.connected;
  state.ble.device = null;
  state.ble.server = null;
  state.ble.char = null;
  state.ble.session = null;
  state.ble.connected = false;
  state.ble.name = '';
  if (wasConnected) log('蓝牙连接已断开', 'warn');
  $('push-progress').textContent = '';
  updateBleState();
  updateBleButtons();
}

async function connectBle() {
  if (!navigator.bluetooth || state.busy.connecting || state.ble.connected) return;
  state.busy.connecting = true;
  updateBleButtons();
  let device = null;
  try {
    device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [EPD_SERVICE_UUID] }],
    });
    const name = device.name || '(未命名设备)';
    log(`正在连接 ${name}…`);
    device.addEventListener('gattserverdisconnected', handleBleDisconnected);

    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(EPD_SERVICE_UUID);

    // 固件版本特征（读失败不阻塞后续流程）
    try {
      const verChar = await service.getCharacteristic(EPD_VER_CHAR_UUID);
      const version = formatFirmwareVersion(decodeDataView(await verChar.readValue()));
      if (version) log(`固件版本：${version}`);
    } catch {
      log('未能读取固件版本（继续）', 'warn');
    }

    const char = await service.getCharacteristic(EPD_CMD_CHAR_UUID);
    const session = new EpdBleSession({
      char,
      onProgress: (p) => {
        const label = p.step === 'bw' ? '黑面' : '红面';
        $('push-progress').textContent =
          `${label} ${p.chunkIndex}/${p.totalChunks}（${p.useRle ? 'RLE' : '原始'}） ` +
          `块 ${p.chunkBytes} B · ${(p.elapsedMs / 1000).toFixed(1)} s`;
      },
    });

    state.ble.device = device;
    state.ble.server = server;
    state.ble.char = char;
    state.ble.session = session;
    state.ble.name = name;
    state.ble.connected = true;

    char.addEventListener('characteristicvaluechanged', (event) => {
      handleNotification(decodeDataView(event.target.value));
    });

    await char.startNotifications();
    updateBleState();
    updateBleButtons();
    log('已开启通知，发送 INIT…');

    // INIT 触发固件上报 mtu=244 rle=1 与 t=<ts>
    await session.init(EPD_MODEL_ID_583_TRI);
    log(`INIT 已发送（型号 0x${EPD_MODEL_ID_583_TRI.toString(16).toUpperCase()}）`);
  } catch (err) {
    log(`连接失败：${err && err.message ? err.message : err}`, 'error');
    if (device && device.gatt && device.gatt.connected) {
      try {
        device.gatt.disconnect();
      } catch {
        // ignore
      }
    }
    handleBleDisconnected();
  } finally {
    state.busy.connecting = false;
    updateBleButtons();
  }
}

async function disconnectBle() {
  const device = state.ble.device;
  if (device && device.gatt && device.gatt.connected) {
    try {
      device.gatt.disconnect();
    } catch {
      // ignore
    }
  }
  handleBleDisconnected();
}

async function pushPlanes(planes, { width, height, label = '画面' }) {
  const ble = state.ble;
  if (!ble.connected || !ble.session) {
    showToast('请先连接屏幕', 'error');
    return;
  }
  if (state.busy.pushing || state.busy.clearing) return;
  if (planes.black.length !== Math.ceil(width / 8) * height || planes.red.length !== Math.ceil(width / 8) * height) {
    showToast('位平面尺寸异常，已取消推送', 'error');
    return;
  }
  if (!ble.session.config) {
    log('尚未收到固件配置通知，按默认 MTU 244 继续', 'warn');
  }

  const session = ble.session;
  state.busy.pushing = true;
  updateBleButtons();
  $('push-progress').textContent = '重置驱动并清显存…';
  const t0 = performance.now();
  const flow = session.interleavedCount === 0 ? '逐块确认' : `每 ${session.interleavedCount} 块确认`;
  log(`开始推送${label} ${width}×${height}：MTU ${session.mtu}，RLE ${session.rleSupport ? '开' : '关'}，${flow}`);
  try {
    await session.pushImage(planes);
    const seconds = ((performance.now() - t0) / 1000).toFixed(1);
    $('push-progress').textContent = `推送完成，耗时 ${seconds} s；等待屏幕全刷（约 2~3 s）…`;
    log(`数据与 REFRESH 已发送完成，耗时 ${seconds} s；屏幕刷新完成前请不要操作。`, 'ok');
    setTimeout(() => {
      if (state.ble.connected) {
        $('push-progress').textContent = `完成（${seconds} s）。屏幕应已刷新。`;
        log('屏幕刷新等待结束。');
      }
    }, 3000);
  } catch (err) {
    log(`推送失败：${err && err.message ? err.message : err}`, 'error');
    $('push-progress').textContent = '推送失败';
    showToast(`推送失败: ${err && err.message ? err.message : err}`, 'error');
  } finally {
    state.busy.pushing = false;
    updateBleButtons();
  }
}

async function pushToScreen() {
  const ble = state.ble;
  const preview = state.preview;
  if (!ble.connected || !ble.session) {
    showToast('请先连接屏幕', 'error');
    return;
  }
  if (!preview) {
    showToast('请先生成预览', 'error');
    return;
  }
  const sourceDevice = preview.alias ? state.devices.find((d) => d.alias === preview.alias) : null;
  if (sourceDevice && sourceDevice.model_id !== EPD_MODEL_ID_583_TRI) {
    log(`提示：设备台账型号为 0x${Number(sourceDevice.model_id).toString(16).toUpperCase()}，直推仍按 0x10 三色协议发送`, 'warn');
  }
  await pushPlanes(preview.planes, { width: preview.width, height: preview.height });
}

/** 隔离测试：推送全屏纯黑图（648×480，无任何文字/灰阶），用于判断“黑不够黑”来自面板/驱动还是内容。 */
async function pushBlackTest() {
  const ble = state.ble;
  if (!ble.connected || !ble.session) {
    showToast('请先连接屏幕', 'error');
    return;
  }
  if (state.busy.pushing || state.busy.clearing) return;
  if (!window.confirm('确认推送全屏纯黑测试图？用于隔离判断黑度不足来自面板/驱动还是内容；测试后需重新生成预览并推送正常画面。')) return;

  const width = 648;
  const height = 480;
  const planes = solidPlanes(width, height, 'black');
  state.preview = { planes, width, height, template: 'test-black', alias: null };
  state.previewStale = false;
  drawPreview(planes);
  $('preview-caption').textContent =
    `全屏纯黑测试图 ${width}×${height}（黑面 ${planes.black.length} B / 红面 ${planes.red.length} B）· 测试后请重新生成预览`;
  await pushPlanes(planes, { width, height, label: '全屏纯黑测试图 ' });
}

async function clearScreen() {
  const ble = state.ble;
  if (!ble.connected || !ble.session) {
    showToast('请先连接屏幕', 'error');
    return;
  }
  if (state.busy.pushing || state.busy.clearing) return;
  if (!window.confirm('确认清空屏幕？将清显存并全刷为白色。')) return;

  const session = ble.session;
  state.busy.clearing = true;
  updateBleButtons();
  $('push-progress').textContent = '清屏中（清显存并全刷白）…';
  log('发送清屏指令（CLEAR → 全刷白）…');
  const t0 = performance.now();
  try {
    // CLEAR 带 refresh=1：固件 init + 两片显存填 0xFF + DRF 全屏刷新为白色
    await session.clear(true);
    const seconds = ((performance.now() - t0) / 1000).toFixed(1);
    $('push-progress').textContent = `清屏指令已发送（${seconds} s）；等待屏幕刷白（约 2~3 s）…`;
    log(`清屏完成，耗时 ${seconds} s；屏幕刷新完成前请不要操作。`, 'ok');
    setTimeout(() => {
      if (state.ble.connected) {
        $('push-progress').textContent = `清屏完成（${seconds} s）。屏幕应已全白。`;
        log('清屏等待结束。');
      }
    }, 3000);
  } catch (err) {
    log(`清屏失败：${err && err.message ? err.message : err}`, 'error');
    $('push-progress').textContent = '清屏失败';
    showToast(`清屏失败: ${err && err.message ? err.message : err}`, 'error');
  } finally {
    state.busy.clearing = false;
    updateBleButtons();
  }
}

// ── 初始化 ────────────────────────────────────────────────────────────

function initBluetoothUi() {
  const support = describeBluetoothSupport(navigator.userAgent, !!navigator.bluetooth);
  state.ble.supported = support.supported;
  const notice = $('ble-compat');
  if (!support.supported) {
    notice.textContent = support.message;
    notice.hidden = false;
  } else {
    notice.hidden = true;
  }
  updateBleState();
  updateBleButtons();
}

function markPreviewStale(reason) {
  if (!state.preview) return;
  state.previewStale = true;
  $('preview-caption').textContent = `${reason}，点击「生成预览」刷新画面后再推送`;
  updateBleButtons();
}

function bindEvents() {
  $('btn-reload-devices').addEventListener('click', loadDevices);
  $('btn-refresh-all').addEventListener('click', refreshAll);
  $('btn-add').addEventListener('click', () => openEditor(null));
  $('btn-cancel-edit').addEventListener('click', closeEditor);
  $('device-form').addEventListener('submit', submitDeviceForm);
  $('btn-status').addEventListener('click', loadStatus);

  $('btn-render').addEventListener('click', renderPreview);
  $('btn-ble-connect').addEventListener('click', connectBle);
  $('btn-ble-disconnect').addEventListener('click', disconnectBle);
  $('btn-ble-clear').addEventListener('click', clearScreen);
  $('btn-ble-black').addEventListener('click', pushBlackTest);
  $('btn-ble-push').addEventListener('click', pushToScreen);
  $('ble-source').addEventListener('change', () => markPreviewStale('数据源已变化'));
  $('ble-template').addEventListener('change', () => markPreviewStale('模板已变化'));
  $('btn-clear-log').addEventListener('click', () => {
    $('ble-log').textContent = '';
  });
}

async function init() {
  bindEvents();
  initBluetoothUi();
  await Promise.all([loadDevices(), loadStatus()]);
  await renderPreview();
  setInterval(() => {
    if (!document.hidden) loadStatus();
  }, 5000);
}

init();
