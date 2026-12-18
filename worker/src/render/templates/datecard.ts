// 日期卡模板（5.83" 648×480 三色）：顶部公历/农历/天气，中部超大日号，底部干支生肖/周数/节气倒计时。
// 同构渲染：只依赖 canvas / layout / weather 映射 / types。

import { Bitmap, BLACK, RED, WHITE } from '../canvas.ts';
import type { WeatherVM } from '../../weather/types.ts';
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  drawRichText,
  localParts,
  pad2,
  weekdayFull,
} from './layout.ts';
import { describeSkycon } from './weather.ts';
import type { DateCardVM } from './types.ts';

export const DATECARD_WIDTH = SCREEN_WIDTH;
export const DATECARD_HEIGHT = SCREEN_HEIGHT;

export interface DateCardRenderOptions {
  now?: Date;
}

/** 渲染 648×480 日期卡页。右上角电量区（x>=576, y<44）留白。 */
export function renderDateCard(
  vm: DateCardVM,
  weather?: WeatherVM | null,
  opt: DateCardRenderOptions = {},
): Bitmap {
  const bmp = new Bitmap(DATECARD_WIDTH, DATECARD_HEIGHT, WHITE);
  const now = opt.now ?? weather?.updatedAt ?? new Date();
  const p = localParts(now);

  // ── 顶部 ──────────────────────────────────────────────────────────
  drawRichText(
    bmp,
    [
      { text: String(p.year), ink: RED },
      { text: '年', ink: BLACK },
      { text: String(p.month), ink: RED },
      { text: '月', ink: BLACK },
      { text: pad2(p.day), ink: RED },
      { text: '日', ink: BLACK },
    ],
    20,
    4,
    { scale: 2 },
  );

  drawRichText(
    bmp,
    [
      { text: weekdayFull(p.weekday), ink: BLACK },
      { text: ` ${vm.lunarDate ?? ''}`, ink: BLACK },
    ],
    20,
    38,
    { scale: 1 },
  );

  if (weather) {
    const sky = describeSkycon(weather.skycon);
    drawRichText(
      bmp,
      [
        { text: `${Math.round(weather.temp)}℃`, ink: BLACK },
        { text: ` ${sky.text}`, ink: BLACK },
      ],
      564,
      38,
      { scale: 1, align: 'right' },
    );
  }

  bmp.hline(20, 628, 66, BLACK);
  bmp.hline(20, 628, 67, BLACK);

  // ── 中部超大日号 ──────────────────────────────────────────────────
  bmp.text(String(p.day), 324, 136, {
    font: 'num16',
    ink: BLACK,
    align: 'center',
    scale: 12,
  });

  bmp.hline(20, 628, 399, BLACK);
  bmp.hline(20, 628, 400, BLACK);

  // ── 底部左：干支生肖 / 周数 ────────────────────────────────────────
  drawRichText(
    bmp,
    [
      { text: vm.lunarYear ?? '', ink: BLACK },
      { text: vm.zodiac ?? '', ink: RED },
      { text: '年', ink: BLACK },
    ],
    20,
    412,
    { scale: 1 },
  );
  bmp.text(`${vm.weekOfYear ?? ''}周`, 20, 438, { font: 'cn16', ink: BLACK, scale: 1 });

  // ── 底部右：下一节气倒计时 ─────────────────────────────────────────
  if (vm.nextTerm && vm.nextTerm.name) {
    drawRichText(
      bmp,
      [
        { text: '离', ink: BLACK },
        { text: vm.nextTerm.name, ink: RED },
      ],
      628,
      412,
      { scale: 1, align: 'right' },
    );
    drawRichText(
      bmp,
      [
        { text: '还有', ink: BLACK },
        { text: String(vm.nextTerm.days), ink: BLACK },
        { text: '天', ink: BLACK },
      ],
      628,
      438,
      { scale: 1, align: 'right' },
    );
  }

  return bmp;
}
