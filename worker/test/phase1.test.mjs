// Phase 1 单测：彩云归一化/降级链/重试、天气版式、图标、字形覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  WeatherError,
  buildWeatherUrl,
  fetchWeather,
  normalizeProbabilityPct,
  normalizeWeather,
} from '../src/weather/caiyun.ts';
import {
  WEATHER_HEIGHT,
  WEATHER_WIDTH,
  beaufortLevel,
  describeSkycon,
  describeWind,
  renderWeather,
  windDirectionLabel,
} from '../src/render/templates/weather.ts';
import { TEMPLATE_NAMES, renderTemplate } from '../src/render/templates/index.ts';
import { BLACK, RED, WHITE } from '../src/render/canvas.ts';
import { ICON_ART, drawIcon, iconBitmap } from '../src/render/icons.ts';
import { CN16, NUM16 } from '../src/render/glyphs.ts';
import { Bitmap } from '../src/render/canvas.ts';

const NOW = new Date('2026-10-09T10:15:00+08:00');

function rawPayload(overrides = {}) {
  const baseMs = new Date('2026-10-09T10:00:00+08:00').getTime();
  const hours = Array.from({ length: 24 }, (_, i) => ({
    datetime: new Date(baseMs + i * 3600_000).toISOString(),
    value: 20 - Math.min(i, 8) + Math.max(0, i - 10),
  }));
  const dates = ['2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13'];
  const base = {
    status: 'ok',
    api_version: 'v2.6',
    result: {
      realtime: {
        temperature: 20,
        apparent_temperature: 17,
        humidity: 0.29,
        skycon: 'CLEAR_NIGHT',
        wind: { speed: 2.2, direction: 225 },
        precipitation: { local: { intensity: 0 } },
      },
      minutely: { probability: [0.42, 0, 0, 0] },
      hourly: {
        temperature: hours,
        precipitation: hours.map((_, i) => ({
          datetime: hours[i].datetime,
          value: 0,
          probability: i < 2 ? 0.25 : 0,
        })),
      },
      daily: {
        temperature: dates.map((date, i) => ({ date, min: 14 + i, max: 26 + i })),
        skycon: dates.map((date, i) => ({
          date,
          value: i === 0 ? 'CLEAR_NIGHT' : i === 1 ? 'CLEAR_DAY' : 'CLOUDY',
        })),
      },
      forecast_keypoint: '未来两小时不会下雨，放心出门吧',
    },
  };
  return {
    ...base,
    result: { ...base.result, ...(overrides.result ?? {}) },
    ...(overrides.status !== undefined ? { status: overrides.status } : {}),
    ...(overrides.error !== undefined ? { error: overrides.error } : {}),
  };
}

function vmWith(overrides = {}) {
  const raw = rawPayload();
  const vm = normalizeWeather(raw, '北京', NOW);
  return { ...vm, ...overrides };
}

function countInk(bmp, x, y, w, h) {
  let n = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      if (bmp.get(xx, yy) !== WHITE) n++;
    }
  }
  return n;
}

test('normalizeProbabilityPct 兼容 0~1 与 0~100', () => {
  assert.equal(normalizeProbabilityPct(0), 0);
  assert.equal(normalizeProbabilityPct(0.42), 42);
  assert.equal(normalizeProbabilityPct(1), 100);
  assert.equal(normalizeProbabilityPct(65), 65);
  assert.equal(normalizeProbabilityPct(130), 100);
  assert.equal(normalizeProbabilityPct(undefined), null);
});

test('normalizeWeather 归一化字段、截断 hourly 18 条 / daily 4 条', () => {
  const vm = normalizeWeather(rawPayload(), '北京', NOW);
  assert.equal(vm.city, '北京');
  assert.equal(vm.updatedAt.toISOString(), NOW.toISOString());
  assert.equal(vm.skycon, 'CLEAR_NIGHT');
  assert.equal(vm.temp, 20);
  assert.equal(vm.apparent, 17);
  assert.equal(vm.humidityPct, 29);
  assert.equal(vm.windDirDeg, 225);
  assert.equal(vm.windSpeedMs, 2.2);
  assert.equal(vm.precipNowPct, 42); // 优先 minutely.probability[0]
  assert.equal(vm.todayMin, 14);
  assert.equal(vm.todayMax, 26);
  assert.equal(vm.hourly.length, 18);
  assert.equal(vm.hourly[0].precipPct, 25);
  assert.equal(vm.daily.length, 4);
  assert.equal(vm.daily[0].skycon, 'CLEAR_NIGHT');
  assert.equal(vm.daily[3].skycon, 'CLOUDY');
  assert.equal(vm.keypoint, '未来两小时不会下雨，放心出门吧');
});

test('降水概率降级链：minutely → hourly → intensity → null', () => {
  // 2) 没有 minutely，走 hourly.precipitation[0].probability
  const p2 = rawPayload();
  delete p2.result.minutely;
  p2.result.hourly.precipitation[0].probability = 0.31;
  const vm2 = normalizeWeather(p2, '北京', NOW);
  assert.equal(vm2.precipNowPct, 31);

  // 3) 只有 realtime.precipitation.local.intensity
  const p3 = rawPayload();
  delete p3.result.minutely;
  p3.result.hourly.precipitation = p3.result.hourly.temperature.map((t) => ({ datetime: t.datetime, value: 0 }));
  p3.result.realtime.precipitation = { local: { intensity: 0.08 } };
  const vm3 = normalizeWeather(p3, '北京', NOW);
  assert.equal(vm3.precipNowPct, 100);
  assert.equal(vm3.hourly[0].precipPct, null);

  p3.result.realtime.precipitation = { local: { intensity: 0 } };
  assert.equal(normalizeWeather(p3, '北京', NOW).precipNowPct, 0);

  // 4) 全部缺失 → null
  delete p3.result.realtime.precipitation;
  const vm4 = normalizeWeather(p3, '北京', NOW);
  assert.equal(vm4.precipNowPct, null);
  assert.ok(vm4.hourly.every((h) => h.precipPct === null));
});

test('normalizeWeather 对非 ok 响应抛 WeatherError 且不泄露 token', () => {
  const token = 'SECRET_TOKEN_123';
  const payload = rawPayload({ status: 'failed', error: 'token is invalid' });
  assert.throws(
    () => normalizeWeather(payload, '北京', NOW),
    (err) => {
      assert.ok(err instanceof WeatherError);
      assert.equal(err.code, 'API_ERROR');
      assert.ok(!err.message.includes(token));
      return true;
    },
  );
  const url = buildWeatherUrl(token, 116.4, 39.9);
  assert.ok(url.includes('lang=zh_CN'));
  assert.ok(url.includes('unit=metric'));
  assert.ok(url.includes('dailysteps=4'));
  assert.ok(url.includes('hourlysteps=24'));
  assert.ok(url.includes('/116.4,39.9/weather')); // 经度在前、纬度在后
  assert.throws(() => buildWeatherUrl('', 116.4, 39.9), WeatherError);
});

test('fetchWeather 失败重试 1 次后成功；连续失败抛 WeatherError 且错误不含 token', async () => {
  const token = 'SUPER_SECRET_TOKEN';
  let calls = 0;
  const okResponse = () =>
    new Response(JSON.stringify(rawPayload()), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  const fetchOkSecond = async (url, init) => {
    calls++;
    assert.ok(init?.signal, '请求应带超时 signal');
    assert.ok(String(url).includes(token));
    if (calls === 1) throw new Error('network down');
    return okResponse();
  };

  const vm = await fetchWeather({
    token,
    lon: 116.4,
    lat: 39.9,
    city: '北京',
    now: NOW,
    fetchImpl: fetchOkSecond,
  });
  assert.equal(calls, 2);
  assert.equal(vm.city, '北京');
  assert.equal(vm.temp, 20);

  let failCalls = 0;
  const fetchAlwaysFail = async () => {
    failCalls++;
    return new Response(JSON.stringify({ status: 'failed', error: 'token is invalid' }), { status: 500 });
  };
  await assert.rejects(
    () =>
      fetchWeather({
        token,
        lon: 116.4,
        lat: 39.9,
        city: '北京',
        now: NOW,
        fetchImpl: fetchAlwaysFail,
      }),
    (err) => {
      assert.ok(err instanceof WeatherError);
      assert.equal(err.code, 'HTTP_500');
      assert.ok(!err.message.includes(token));
      return true;
    },
  );
  assert.equal(failCalls, 2);
});

test('天空状况映射、风向八方位、蒲福风级', () => {
  assert.deepEqual(describeSkycon('CLEAR_DAY'), { text: '晴', icon: 'sun' });
  assert.deepEqual(describeSkycon('CLEAR_NIGHT'), { text: '晴', icon: 'moon' });
  assert.deepEqual(describeSkycon('PARTLY_CLOUDY_NIGHT'), { text: '多云', icon: 'cloudMoon' });
  assert.deepEqual(describeSkycon('STORM_RAIN'), { text: '暴雨', icon: 'thunder' });
  assert.deepEqual(describeSkycon('HAZE'), { text: '霾', icon: 'fog' });
  assert.deepEqual(describeSkycon('WIND'), { text: '大风', icon: 'wind' });
  assert.deepEqual(describeSkycon('SOMETHING_ELSE'), { text: '—', icon: 'cloud' });

  assert.equal(windDirectionLabel(0), '北');
  assert.equal(windDirectionLabel(45), '东北');
  assert.equal(windDirectionLabel(90), '东');
  assert.equal(windDirectionLabel(180), '南');
  assert.equal(windDirectionLabel(225), '西南');
  assert.equal(windDirectionLabel(315), '西北');
  assert.equal(windDirectionLabel(720), '北');

  assert.equal(beaufortLevel(0), 0);
  assert.equal(beaufortLevel(0.3), 1);
  assert.equal(beaufortLevel(1.6), 2);
  assert.equal(beaufortLevel(2.2), 2);
  assert.equal(beaufortLevel(3.4), 3);
  assert.equal(beaufortLevel(5.5), 4);
  assert.equal(beaufortLevel(8.0), 5);
  assert.equal(beaufortLevel(32.7), 12);
  assert.equal(describeWind(225, 2.2), '西南风 2级');
});

test('图标表完整且可绘制（含红色月牙、风、电池、箭头）', () => {
  const names = Object.keys(ICON_ART).sort();
  assert.ok(names.length >= 10);
  for (const [name, rows] of Object.entries(ICON_ART)) {
    assert.ok(rows.length > 0, name);
    const width = rows[0].length;
    assert.ok(rows.every((r) => r.length === width), name);
    const bmp = iconBitmap(name);
    assert.equal(bmp.width, width);
    assert.equal(bmp.height, rows.length);
    assert.ok(countInk(bmp, 0, 0, width, rows.length) > 0, name);
  }
  assert.equal(iconBitmap('moon').width, 28);
  assert.equal(iconBitmap('battery').height, 14);

  const target = new Bitmap(64, 32, WHITE);
  drawIcon(target, 'moon', 0, 0);
  let hasRed = false;
  for (let y = 0; y < 32; y++) {
    for (let x = 0; x < 64; x++) if (target.get(x, y) === RED) hasRed = true;
  }
  assert.ok(hasRed, '月牙应有红色填充');
});

test('天气模板固定文本与数字字形完整（无缺字告警）', () => {
  const fixedChars = '更新于月日星期一二三四五六天晴多云阴雨雪雾霾浮尘沙尘大风级体感湿度降水概率气温现在时暂无数据周未—℃';
  for (const ch of fixedChars) {
    assert.ok(CN16[ch.codePointAt(0)] instanceof Uint8Array, `缺少字形: ${ch}`);
  }
  for (const ch of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ.,:;%+-~()/') {
    assert.ok(NUM16[ch.codePointAt(0)] instanceof Uint8Array, `缺少 NUM16 字形: ${ch}`);
  }

  const vm = vmWith();
  const warns = [];
  const oldWarn = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    renderWeather(vm, { now: NOW });
    renderWeather(vmWith({ city: '上海', skycon: 'LIGHT_RAIN', precipNowPct: 65 }), { now: NOW });
    renderWeather(vm, { now: NOW });
  } finally {
    console.warn = oldWarn;
  }
  assert.deepEqual(warns, []);
});

test('renderWeather 输出 648×480 与正确位平面长度，右上角电量区始终留白', () => {
  const vm = vmWith();
  const bmp = renderWeather(vm, { now: NOW });
  assert.equal(bmp.width, WEATHER_WIDTH);
  assert.equal(bmp.height, WEATHER_HEIGHT);
  const planes = bmp.toPlanes();
  assert.equal(planes.black.length, Math.ceil(648 / 8) * 480);
  assert.equal(planes.red.length, Math.ceil(648 / 8) * 480);

  // 星期文本止于 x=576；x 576..647、y 0..43 为右上角电量区，Worker 渲染时留白
  assert.equal(countInk(bmp, 576, 0, 72, 44), 0, '右上角电量区应留白');
  assert.equal(bmp.get(614, 12), WHITE);
  assert.ok(countInk(bmp, 528, 10, 48, 18) > 0, '星期文本仍应绘制在 528 起');

  // 即使旧调用方仍传 voltageNote，也必须忽略并保持留白（电量由 nRF52811 固件本地绘制）
  const legacy = renderWeather(vm, { voltageNote: '4.0V', now: NOW });
  assert.deepEqual(legacy.toPlanes(), planes);
});

test('降水概率缺失：隐藏降水文案与降水柱；为空 hourly 不崩且画暂无数据', () => {
  const hourly = vmWith().hourly.map((h) => ({ ...h, precipPct: 100 }));
  const withPrecip = vmWith({ precipNowPct: 100, hourly });
  const bmpWith = renderWeather(withPrecip, { now: NOW });
  assert.ok(countInk(bmpWith, 300, 230, 80, 18) > 0, '应有降水概率文案');
  // 第 2 个整点柱：x = round(40 + 1/17*580) ≈ 74；高度 110 → y 300..409
  assert.equal(bmpWith.get(74, 400), RED);

  const bmpNoCurrent = renderWeather(vmWith({ precipNowPct: null, hourly }), { now: NOW });
  assert.equal(countInk(bmpNoCurrent, 300, 230, 80, 18), 0, '不应绘制降水文案');
  assert.equal(bmpNoCurrent.get(74, 400), WHITE, 'precipNowPct=null 时不画柱');

  const bmpEmptyHourly = renderWeather(vmWith({ hourly: [], daily: [vmWith().daily[0]] }), {
    now: NOW,
  });
  assert.deepEqual(bmpEmptyHourly.toPlanes().black.length, 81 * 480);
  assert.ok(countInk(bmpEmptyHourly, 280, 330, 160, 26) > 0, '应画暂无数据占位');
});

test('W1-4 字符集预置 300+ 城市名，preview.html 可本地打开', () => {
  const text = readFileSync(new URL('../scripts/charset-weather.txt', import.meta.url), 'utf8');
  const cityTokens = text
    .split(/\s+/)
    .filter((t) => /[\u4e00-\u9fff]/.test(t));
  assert.ok(cityTokens.length >= 300, `城市/中文词条仅 ${cityTokens.length} 条`);
  assert.ok(CN16[0x5317] && CN16[0x4eac], '应已生成北京字形');

  const preview = readFileSync(new URL('../public/preview.html', import.meta.url), 'utf8');
  assert.ok(preview.includes(`width="${WEATHER_WIDTH}"`));
  assert.ok(preview.includes(`height="${WEATHER_HEIGHT}"`));
  assert.ok(preview.includes('PREVIEWS'));
  assert.ok(preview.includes('"standard"'));
  assert.ok(preview.includes('"rain"'));
  assert.ok(preview.includes('"degrade"'));
});

test('模板注册表含全部 8 个模板，renderTemplate 可渲染 weather', () => {
  assert.deepEqual([...TEMPLATE_NAMES], [
    'weather',
    'calendar',
    'dashboard',
    'todo',
    'agenda',
    'timetable',
    'datecard',
    'poetry',
  ]);
  const vm = vmWith();
  const bmp = renderTemplate({
    template: 'weather',
    weather: vm,
    now: NOW,
  });
  assert.equal(bmp.width, WEATHER_WIDTH);
  assert.equal(bmp.height, WEATHER_HEIGHT);
});
