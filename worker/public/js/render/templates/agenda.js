// 日程列表模板（5.83" 648×480 三色）：按日分组，今天红字，全天红标签。
// 同构渲染：只依赖 canvas / layout / types。

import { Bitmap, BLACK, RED, WHITE } from '../canvas.js';
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  drawHeader,
  drawRichText,
  drawTag,
  localParts,
  measureText,
  weekdayShort,
} from './layout.js';
                                           

export const AGENDA_WIDTH = SCREEN_WIDTH;
export const AGENDA_HEIGHT = SCREEN_HEIGHT;

                                      
             
 

const MARGIN_X = 14;
const TIME_X = MARGIN_X;
const TITLE_X = 96;
const RIGHT_EDGE = 636;
const CONTENT_TOP = 56;
const CONTENT_BOTTOM = 472;

function dayNumberUTC(year        , month        , day        )         {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function clip(text        , maxWidth        , scale        )         {
  if (measureText(text, scale) <= maxWidth) return text;
  let out = '';
  for (const ch of Array.from(text)) {
    if (measureText(`${out}${ch}…`, scale) > maxWidth) break;
    out += ch;
  }
  return out ? `${out}…` : '';
}

/** 渲染 648×480 日程列表页。右上角电量区（x>=576, y<44）留白。 */
export function renderAgenda(vm          , opt                      = {})         {
  const bmp = new Bitmap(AGENDA_WIDTH, AGENDA_HEIGHT, WHITE);
  const now = opt.now ?? new Date();
  const today = localParts(now);
  const todayNum = dayNumberUTC(today.year, today.month, today.day);
  const days = Array.isArray(vm.days) ? vm.days : [];
  const totalItems = days.reduce((n, d) => n + (d.items?.length ?? 0), 0);

  // ── 顶栏 ──────────────────────────────────────────────────────────
  bmp.text('日程', MARGIN_X, 10, { font: 'cn16', ink: BLACK, scale: 1.125 });
  bmp.text(`接下来 ${totalItems} 项`, 66, 14, { font: 'cn16', ink: BLACK, scale: 0.75 });
  drawHeader(bmp, {
    left: '',
    right: `${today.month}月${today.day}日 ${weekdayShort(today.weekday)}`,
    rightScale: 0.875,
    leftX: MARGIN_X,
    topY: 10,
  });

  if (days.length === 0 || totalItems === 0) {
    bmp.text('暂无日程', 324, 220, {
      font: 'cn16',
      ink: BLACK,
      align: 'center',
      scale: 1,
    });
    return bmp;
  }

  let y = CONTENT_TOP;
  outer: for (const group of days) {
    if (y + 50 > CONTENT_BOTTOM) break;
    const dp = localParts(group.date);
    const diff = dayNumberUTC(dp.year, dp.month, dp.day) - todayNum;
    const prefix = diff === 0 ? '今天 ' : diff === 1 ? '明天 ' : '';
    const label = `${prefix}${dp.month}月${dp.day}日 ${weekdayShort(dp.weekday)}`;
    const ink = diff === 0 ? RED : BLACK;
    const labelW = bmp.text(label, MARGIN_X, y, { font: 'cn16', ink, scale: 1 });
    const lineX = Math.min(RIGHT_EDGE - 20, MARGIN_X + labelW + 12);
    if (lineX < RIGHT_EDGE) {
      bmp.dashedHLine(lineX, RIGHT_EDGE, y + 10, BLACK, 2, 3);
    }
    y += 26;

    for (const item of group.items ?? []) {
      if (y + 24 > CONTENT_BOTTOM) break outer;
      if (item.allDay) {
        drawTag(bmp, '全天', TIME_X, y - 1, { scale: 0.75, padX: 5, padY: 2 });
      } else if (item.time) {
        bmp.text(item.time, TIME_X, y, { font: 'cn16', ink: BLACK, scale: 0.875 });
      }
      const locW = item.location ? measureText(`  @${item.location}`, 0.875) : 0;
      const titleMax = Math.max(40, RIGHT_EDGE - TITLE_X - locW);
      const title = clip(item.title ?? '', titleMax, 0.875);
      drawRichText(
        bmp,
        [
          { text: title, ink: BLACK },
          ...(item.location ? [{ text: `  @${item.location}`, ink: BLACK }] : []),
        ],
        TITLE_X,
        y,
        { scale: 0.875 },
      );
      y += 26;
    }
    y += 6;
  }

  return bmp;
}
