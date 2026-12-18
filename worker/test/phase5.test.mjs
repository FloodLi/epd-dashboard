// Phase 5 单测：农历/节气/节日/周数计算、7 个新模板版式（尺寸/电量区留白/无缺字）、
// 模板注册与预览 API、可选失败告警。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  daysInMonth,
  festivalOn,
  ganzhiYear,
  holidayOf,
  lunarCellLabel,
  lunarDayName,
  lunarMonthDayLabel,
  lunarMonthName,
  nextSolarTerm,
  solarTermOn,
  solarToLunar,
  weekOfYear,
  zodiacOf,
} from '../src/render/templates/lunar.ts';
import { renderTemplate, TEMPLATE_NAMES } from '../src/render/templates/index.ts';
import {
  createSampleAgenda,
  createSampleCalendar,
  createSampleDashboard,
  createSampleDateCard,
  createSamplePoetry,
  createSampleTimetable,
  createSampleTodo,
} from '../src/render/templates/samples.ts';
import { measureText, textHeight } from '../src/render/templates/layout.ts';
import { createSampleWeather } from '../src/weather/sample.ts';
import { handlePreview, planesToPng } from '../src/api/preview.ts';
import { buildAlertText, notifyFailure } from '../src/alert.ts';
import { BLACK, RED, WHITE, Bitmap } from '../src/render/canvas.ts';
import {
  CN12,
  CN12_HEIGHT,
  CN12_WIDTH,
  NUM12,
  NUM12_HEIGHT,
  NUM12_WIDTH,
} from '../src/render/glyphs.ts';

const NOW = new Date('2026-10-09T10:15:00+00:00'); // UTC+8 = 2026-10-09 18:15
const DAY_NOW = new Date('2026-10-09T02:15:00+00:00'); // UTC+8 = 2026-10-09 10:15

function countInk(bmp, x, y, w, h, ink = null) {
  let n = 0;
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const c = bmp.get(xx, yy);
      if (ink === null ? c !== WHITE : c === ink) n++;
    }
  }
  return n;
}

function batteryZoneInk(bmp) {
  return countInk(bmp, 576, 0, 72, 44);
}

// ── 1. 农历 / 节气 / 节日 / 周数 ──────────────────────────────────────

test('农历转换：2026-10-09 为丙午年八月廿九，周数 41', () => {
  const l = solarToLunar(2026, 10, 9);
  assert.deepEqual(l, { year: 2026, month: 8, day: 29, isLeap: false });
  assert.equal(ganzhiYear(2026), '丙午');
  assert.equal(zodiacOf(2026), '马');
  assert.equal(lunarMonthName(8), '八月');
  assert.equal(lunarMonthName(6, true), '闰六月');
  assert.equal(lunarDayName(29), '廿九');
  assert.equal(lunarMonthDayLabel(l), '八月廿九');
  assert.equal(lunarCellLabel(l), '廿九');
  assert.equal(lunarCellLabel(solarToLunar(2026, 10, 10)), '九月');
  assert.equal(weekOfYear(2026, 10, 9), 41);
});

test('春节/闰月/范围边界：2026-02-17 春节，2025-01-29 正月初一，越界返回 null', () => {
  const cny = solarToLunar(2026, 2, 17);
  assert.deepEqual(cny, { year: 2026, month: 1, day: 1, isLeap: false });
  assert.equal(lunarMonthDayLabel(cny), '正月初一');
  const cny25 = solarToLunar(2025, 1, 29);
  assert.equal(cny25.month, 1);
  assert.equal(cny25.day, 1);
  assert.equal(solarToLunar(1990, 1, 1), null);
  assert.equal(solarToLunar(2026, 13, 1), null);
  assert.equal(solarToLunar(2026, 0, 1), null);
  assert.equal(daysInMonth(2026, 10), 31);
  assert.equal(daysInMonth(2026, 2), 28);
  assert.equal(daysInMonth(2024, 2), 29);
});

test('节气与倒计时：2026-10-23 霜降，10-09 距霜降 14 天', () => {
  assert.equal(solarTermOn(2026, 10, 23), '霜降');
  assert.equal(solarTermOn(2026, 10, 8), '寒露');
  assert.equal(solarTermOn(2026, 10, 9), null);
  assert.deepEqual(nextSolarTerm(2026, 10, 9), { name: '霜降', days: 14 });
  assert.deepEqual(nextSolarTerm(2026, 10, 23), { name: '立冬', days: 15 });
  assert.equal(nextSolarTerm(1990, 1, 1), null);
});

test('节日优先级：农历节日 > 公历节日 > 节气；2026 放假调休表', () => {
  assert.equal(festivalOn(2026, 10, 1), '国庆节');
  assert.equal(festivalOn(2026, 10, 18), '重阳节');
  assert.equal(festivalOn(2026, 2, 17), '春节');
  assert.equal(festivalOn(2026, 4, 5), '清明节');
  assert.equal(festivalOn(2026, 10, 23), '霜降');
  assert.equal(festivalOn(2026, 10, 9), null);
  assert.equal(holidayOf(2026, 10, 1), 'rest');
  assert.equal(holidayOf(2026, 10, 10), 'work');
  assert.equal(holidayOf(2026, 10, 9), null);
  assert.equal(holidayOf(2025, 10, 1), null);
});

// ── 2. 模板渲染契约：648×480、三色、电量区留白、无缺字 ────────────────

test('全部 8 个模板均可渲染：648×480、位平面长度 81×480、右上电量区留白且无缺字', () => {
  const weather = createSampleWeather('北京', DAY_NOW);
  const warns = [];
  const oldWarn = console.warn;
  console.warn = (...args) => warns.push(args.join(' '));
  try {
    for (const template of TEMPLATE_NAMES) {
      const bmp = renderTemplate({ template, weather, now: DAY_NOW });
      assert.equal(bmp.width, 648, `${template} 宽`);
      assert.equal(bmp.height, 480, `${template} 高`);
      const planes = bmp.toPlanes();
      assert.equal(planes.black.length, 81 * 480, `${template} 黑面长度`);
      assert.equal(planes.red.length, 81 * 480, `${template} 红面长度`);
      assert.equal(batteryZoneInk(bmp), 0, `${template} 右上角电量区应留白`);
      assert.ok(countInk(bmp, 0, 0, 648, 480) > 3000, `${template} 应有内容`);
      let hasRed = false;
      for (let y = 0; y < 480 && !hasRed; y++) {
        for (let x = 0; x < 648; x++) {
          if (bmp.get(x, y) === RED) {
            hasRed = true;
            break;
          }
        }
      }
      assert.ok(hasRed, `${template} 应使用红色`);
      // 白底为主
      assert.ok(countInk(bmp, 0, 0, 648, 480, WHITE) > 648 * 480 * 0.6, `${template} 应白底为主`);
    }
  } finally {
    console.warn = oldWarn;
  }
  assert.deepEqual(warns, [], `渲染出现缺字告警: ${warns.slice(0, 3).join('; ')}`);
});

test('renderTemplate 支持显式传入模板 VM（data 覆盖示例数据）', () => {
  const weather = createSampleWeather('北京', DAY_NOW);
  const cal = createSampleCalendar(DAY_NOW);
  cal.month = 2;
  const bmp = renderTemplate({ template: 'calendar', weather, now: DAY_NOW, data: cal });
  assert.equal(bmp.width, 648);
  assert.equal(batteryZoneInk(bmp), 0);

  const empty = renderTemplate({
    template: 'todo',
    weather,
    now: DAY_NOW,
    data: { groups: [] },
  });
  assert.ok(countInk(empty, 250, 210, 150, 30) > 50, '空待办应显示提示');
  const emptyAgenda = renderTemplate({
    template: 'agenda',
    weather,
    now: DAY_NOW,
    data: { days: [] },
  });
  assert.equal(batteryZoneInk(emptyAgenda), 0);
  const emptyTimetable = renderTemplate({
    template: 'timetable',
    weather,
    now: DAY_NOW,
    data: { days: ['周一'], periods: [], todayIndex: 0 },
  });
  assert.equal(emptyTimetable.width, 648);
});

test('月历：2026-10 网格定位正确，今天（9 日）红底圆，周末/休/班标记齐全', () => {
  const vm = createSampleCalendar(DAY_NOW);
  assert.equal(vm.year, 2026);
  assert.equal(vm.month, 10);
  assert.equal(vm.lunarDate, '八月廿九');
  assert.equal(vm.weekOfYear, 41);
  const day9 = vm.cells.find((c) => c.day === 9);
  assert.equal(day9.isToday, true);
  assert.equal(day9.lunar, '廿九');
  const day1 = vm.cells.find((c) => c.day === 1);
  assert.equal(day1.isRest, true);
  assert.equal(day1.festival, '国庆节');
  const day10 = vm.cells.find((c) => c.day === 10);
  assert.equal(day10.isWork, true);

  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'calendar', weather, now: DAY_NOW, data: vm });
  // 2026-10-01 周四 → 首格偏移 4；9 日 slot=12 → row=1 col=5
  const cellX = 12 + 5 * 89;
  const rowH = Math.floor((476 - 88) / 5);
  const cellY = 88 + 1 * rowH;
  const redPixels = countInk(bmp, cellX, cellY, 88, rowH, RED);
  assert.ok(redPixels > 800, `今天红圆应有足够红像素，实际 ${redPixels}`);
  // 星期条为浅底：白底黑字（工作日）/红字（周末），2px 底边线；不再大面积铺黑
  assert.ok(countInk(bmp, 12, 48, 623, 32, WHITE) > 14000, '星期条应为浅底');
  assert.ok(countInk(bmp, 12, 48, 623, 32, BLACK) > 800, '工作日星期字应为黑字');
  assert.ok(countInk(bmp, 12, 48, 623, 32, RED) > 300, '周末星期字/底线应为红色');
  assert.ok(countInk(bmp, 12 + 4 * 89, 88, 88, rowH) > 20, '1 日单元格应有内容');
  assert.ok(countInk(bmp, 12 + 6 * 89, 88, 88, rowH) > 20, '10 日（班）应有内容');

  // 二月（4 行）与 6 行月份也不崩、电量区留白
  for (const month of [2, 3, 8]) {
    const data = createSampleCalendar(new Date(Date.UTC(2026, month - 1, 10, 2)));
    const b = renderTemplate({
      template: 'calendar',
      weather,
      now: new Date(Date.UTC(2026, month - 1, 10, 2)),
      data,
    });
    assert.equal(b.height, 480);
    assert.equal(batteryZoneInk(b), 0);
  }
});

test('总览：左列日期/天气、右列留言/日程/待办分区渲染', () => {
  const weather = createSampleWeather('北京', DAY_NOW);
  const vm = createSampleDashboard(DAY_NOW);
  assert.equal(vm.lunarDate, '八月廿九');
  const bmp = renderTemplate({ template: 'dashboard', weather, now: DAY_NOW, data: vm });
  // 中间竖向虚线分隔
  assert.ok(countInk(bmp, 356, 20, 2, 440) > 100, '应有左右分栏竖虚线');
  // 左侧大号日期数字
  assert.ok(countInk(bmp, 100, 42, 160, 68, BLACK) > 200, '应绘制大日号');
  // 右列三个红标签
  assert.ok(countInk(bmp, 372, 0, 70, 480, RED) > 100, '右列应有红色标签');
  // 无天气时也能渲染
  const noWeather = renderTemplate({
    template: 'dashboard',
    weather,
    now: DAY_NOW,
    data: { schedule: [], todos: [] },
  });
  assert.equal(noWeather.height, 480);
});

test('待办：分组标签、进度与完成态删除线；完成 2/7', () => {
  const vm = createSampleTodo(DAY_NOW);
  const total = vm.groups.reduce((n, g) => n + g.items.length, 0);
  const done = vm.groups.reduce((n, g) => n + g.items.filter((i) => i.done).length, 0);
  assert.equal(total, 7);
  assert.equal(done, 2);
  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'todo', weather, now: DAY_NOW, data: vm });
  // 第三个红标签在 y ≈ 56 + (28+3*26+8) + (28+2*26+8) = 204
  assert.ok(countInk(bmp, 14, 190, 70, 40, RED) > 80, '第三组应有红标签');
  assert.ok(countInk(bmp, 14, 44, 622, 2, BLACK) > 400, '顶栏应有分隔线');
});

test('日程：按日分组，今天红字+全天红标签，明天次之', () => {
  const vm = createSampleAgenda(DAY_NOW);
  assert.equal(vm.days.length, 3);
  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'agenda', weather, now: DAY_NOW, data: vm });
  // 今天标签为红色（顶部区域左侧）
  assert.ok(countInk(bmp, 14, 52, 260, 26, RED) > 30, '今天分组标题应为红字');
  // 全天红标签
  assert.ok(countInk(bmp, 14, 80, 60, 24, RED) > 60, '全天应有红标签');
  // 明天分组非红字（红像素仅可能来自其他元素，此区域无红）
  assert.equal(countInk(bmp, 14, 134, 120, 20, RED), 0, '明天分组标题应为黑字');
});

test('课程表：今日列红底表头、当前课红底白字、休课红字', () => {
  const vm = createSampleTimetable(DAY_NOW);
  assert.equal(vm.todayIndex, 4); // 2026-10-09 周五
  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'timetable', weather, now: DAY_NOW, data: vm });

  const colW = Math.floor((636 - 88) / 5);
  const rowH = Math.floor((476 - 92) / vm.periods.length);
  // 周五表头红底（x 起点 88+4*109=524）
  assert.ok(countInk(bmp, 524, 50, colW - 4, 30, RED) > 500, '今日表头应红底');
  // 高亮当前课：周五 第 3 节（index 2）
  const cellX = 88 + 4 * colW + 2;
  const cellY = 92 + 2 * rowH + 2;
  assert.equal(bmp.get(cellX + 4, cellY + 4), RED, '当前课应红底');
  // 白字存在于高亮块中
  assert.ok(countInk(bmp, cellX, cellY, colW - 4, rowH - 4, WHITE) > 20, '当前课应白字');
  // 第 4 节周一处为红字「休」
  const restX = 88;
  const restY = 92 + 3 * rowH;
  assert.ok(countInk(bmp, restX, restY, colW, rowH, RED) > 20, '休课应红字');
});

test('日期卡：顶部日期/天气、超大日号、底部干支与节气倒计时', () => {
  const vm = createSampleDateCard(DAY_NOW);
  assert.equal(vm.lunarYear, '丙午');
  assert.equal(vm.zodiac, '马');
  assert.equal(vm.lunarDate, '八月廿九');
  assert.equal(vm.weekOfYear, 41);
  assert.deepEqual(vm.nextTerm, { name: '霜降', days: 14 });

  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'datecard', weather, now: DAY_NOW, data: vm });
  // 超大日号（scale 12 → 96×192）
  assert.ok(countInk(bmp, 270, 130, 110, 200, BLACK) > 2000, '应有超大日号');
  // 底部左右文字存在
  assert.ok(countInk(bmp, 20, 408, 120, 22) > 30, '左下干支生肖');
  assert.ok(countInk(bmp, 500, 408, 128, 22) > 30, '右下节气倒计时');
  assert.ok(countInk(bmp, 500, 408, 128, 22, RED) > 10, '节气名应为红色');

  // 双位数日期（如 25 日）不越界，无 nextTerm 也不崩
  const two = renderTemplate({
    template: 'datecard',
    weather,
    now: new Date('2026-10-25T02:00:00+00:00'),
    data: { ...vm, nextTerm: undefined },
  });
  assert.equal(two.height, 480);
  assert.equal(batteryZoneInk(two), 0);
});

test('古诗词：红标题、作者行、居中正文与右下红印章', () => {
  const vm = createSamplePoetry(DAY_NOW);
  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'poetry', weather, now: DAY_NOW, data: vm });
  assert.ok(countInk(bmp, 240, 62, 170, 36, RED) > 100, '标题应为红色');
  assert.ok(countInk(bmp, 604, 250, 34, 220, RED) > 200, '应有红印章');
  // 四行正文
  const bodyInk = countInk(bmp, 120, 150, 430, 310, BLACK);
  assert.ok(bodyInk > 1500, '正文应有较多黑字');

  // 长句自动缩放，空行过滤，极短诗也不崩
  const long = renderTemplate({
    template: 'poetry',
    weather,
    now: DAY_NOW,
    data: {
      title: '回乡偶书',
      dynasty: '唐',
      author: '贺知章',
      lines: ['少小离家老大回乡音无改鬓毛衰儿童相见不相识'],
      seal: '贺知章',
    },
  });
  assert.equal(long.height, 480);
  assert.equal(batteryZoneInk(long), 0);
  const empty = renderTemplate({
    template: 'poetry',
    weather,
    now: DAY_NOW,
    data: { title: '', dynasty: '', author: '', lines: [] },
  });
  assert.equal(empty.width, 648);
});

// ── 3. 预览 API / 管理页 / 工具 ──────────────────────────────────────

function parsePngHeader(bytes) {
  const buf = Buffer.from(bytes);
  assert.deepEqual([...buf.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test('/api/preview 支持全部模板参数并输出 648×480 PNG，非法模板返回 400', async () => {
  const env = {};
  for (const template of TEMPLATE_NAMES) {
    const res = await handlePreview(
      new Request(`https://x/api/preview?template=${template}&city=%E5%8C%97%E4%BA%AC`),
      env,
    );
    assert.equal(res.status, 200, template);
    assert.equal(res.headers.get('content-type'), 'image/png');
    const png = parsePngHeader(new Uint8Array(await res.arrayBuffer()));
    assert.equal(png.width, 648, template);
    assert.equal(png.height, 480, template);
  }
  const bad = await handlePreview(new Request('https://x/api/preview?template=nope'), env);
  assert.equal(bad.status, 400);
});

test('管理页模板下拉包含全部模板（设备表单与直推预览）', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const template of TEMPLATE_NAMES) {
    const count = (html.match(new RegExp(`option value="${template}"`, 'g')) ?? []).length;
    assert.equal(count, 2, `index.html 应在两个下拉中各列出 ${template}（实际 ${count}）`);
  }
});

test('measureText 与 Bitmap.text 返回宽度一致（中文/ASCII/空格）', () => {
  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'weather', weather, now: DAY_NOW });
  for (const [s, scale] of [
    ['2026年10月 星期五', 0.875],
    ['abc 123', 1],
    ['八月廿九', 0.75],
  ]) {
    const w = measureText(s, scale);
    const drawn = bmp.text(s, 0, 400, { font: 'cn16', ink: BLACK, scale });
    assert.equal(w, drawn, s);
  }
  assert.equal(measureText('中', 1), 16);
  assert.equal(measureText('A', 1), 8);
});

test('可选失败告警：未配置返回 false；配置后 POST JSON 文本', async () => {
  const alert = { alias: 'p1', message: '总超时', at: 1_765_000_000_000, template: 'calendar', jobId: 'ABCD1234' };
  assert.equal(notifyFailure({}, alert), false);
  assert.ok(buildAlertText(alert).includes('p1'));
  assert.ok(buildAlertText(alert).includes('总超时'));

  const calls = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response('ok', { status: 200 });
  };
  try {
    const ok = notifyFailure({ ALERT_WEBHOOK_URL: 'https://hooks.example/notify' }, alert);
    assert.equal(ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://hooks.example/notify');
    assert.equal(calls[0].init.method, 'POST');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.msgtype, 'text');
    assert.equal(body.alias, 'p1');
    assert.ok(body.text.content.includes('总超时'));
  } finally {
    globalThis.fetch = oldFetch;
  }
  // 同步抛错也被吞掉，不阻断主流程
  globalThis.fetch = () => {
    throw new Error('boom');
  };
  try {
    assert.equal(notifyFailure({ ALERT_WEBHOOK_URL: 'https://hooks.example/notify' }, alert), false);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test('planesToPng 在模板输出上仍可用（抽查 calendar）', async () => {
  const weather = createSampleWeather('北京', DAY_NOW);
  const bmp = renderTemplate({ template: 'calendar', weather, now: DAY_NOW });
  const planes = bmp.toPlanes();
  const png = await planesToPng(planes.black, planes.red, bmp.width, bmp.height);
  const header = parsePngHeader(png);
  assert.equal(header.width, 648);
  assert.equal(header.height, 480);
});


// ── 4. 字形与字号策略（原生 12px 小字 + 整数缩放 + 伪粗体）──────────────

test('原生 12px 小字表 CN12/NUM12：12×14 / 8×14 点阵，模板文案完整', () => {
  assert.equal(CN12_WIDTH, 12);
  assert.equal(CN12_HEIGHT, 14);
  assert.equal(NUM12_WIDTH, 8);
  assert.equal(NUM12_HEIGHT, 14);
  assert.ok(Object.keys(CN12).length >= 700, `CN12 仅 ${Object.keys(CN12).length} 字`);
  assert.ok(Object.keys(NUM12).length >= 70, `NUM12 仅 ${Object.keys(NUM12).length} 字`);
  for (const ch of '待办完成日程留言课程表古诗词回乡偶书节气休班全天') {
    const glyph = CN12[ch.codePointAt(0)];
    assert.ok(glyph instanceof Uint8Array, `CN12 缺少 ${ch}`);
    assert.equal(glyph.length, 14 * 2, `${ch} 应为 12×14 点阵`);
  }
  for (const ch of '0123456789:%/.') {
    const glyph = NUM12[ch.codePointAt(0)];
    assert.ok(glyph instanceof Uint8Array, `NUM12 缺少 ${ch}`);
    assert.equal(glyph.length, 14, `${ch} 应为 8×14 点阵`);
  }
  assert.equal(textHeight('cn12'), 14);
  assert.equal(textHeight('cn16'), 16);
});

test('字号与笔画：cn12 提供原生小字宽，bold 增厚笔画且不改变排版宽度', () => {
  const smallW = measureText('完成 2/7', 1, 'cn12');
  const bigW = measureText('完成 2/7', 1, 'cn16');
  assert.ok(smallW > 0 && smallW < bigW, `cn12 应比 cn16 窄: ${smallW} vs ${bigW}`);

  const plain = new Bitmap(64, 24);
  const bold = new Bitmap(64, 24);
  const plainW = plain.text('待办', 2, 2, { font: 'cn16', ink: BLACK, scale: 1 });
  const boldW = bold.text('待办', 2, 2, { font: 'cn16', ink: BLACK, scale: 1, bold: true });
  assert.equal(plainW, boldW, 'bold 不应改变排版宽度');
  assert.ok(plainW > 0, 'cn16 文本宽度应大于 0');
  assert.ok(countInk(bold, 0, 0, 64, 24, BLACK) > countInk(plain, 0, 0, 64, 24, BLACK), 'bold 应增加墨水覆盖');

  // 2× 标题同样启用伪粗体：不改变排版宽度，墨量明显增加（横画 2px→4px、竖画 4px→5px）
  const plain2 = new Bitmap(48, 40);
  const bold2 = new Bitmap(48, 40);
  const plain2W = plain2.text('年', 2, 2, { font: 'cn16', ink: BLACK, scale: 2 });
  const bold2W = bold2.text('年', 2, 2, { font: 'cn16', ink: BLACK, scale: 2, bold: true });
  assert.equal(plain2W, bold2W, '2× bold 不应改变排版宽度');
  assert.ok(
    countInk(bold2, 0, 0, 48, 40, BLACK) > countInk(plain2, 0, 0, 48, 40, BLACK) * 1.3,
    '2× bold 应明显增加墨量',
  );

  // 小字直接用 cn12 原生绘制，不依赖小数缩放
  const bmp = new Bitmap(120, 24);
  const w = bmp.text('12月19日', 2, 2, { font: 'cn12', ink: BLACK, scale: 1 });
  assert.equal(w, measureText('12月19日', 1, 'cn12'));
  assert.ok(countInk(bmp, 0, 0, 120, 24, BLACK) > 20);
});
