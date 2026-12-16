// 课程表模板（5.83" 648×480 三色）：左侧节次时间 + 星期列网格，今日列红底、当前课红底。
// 同构渲染：只依赖 canvas / layout / types。

import { Bitmap, BLACK, RED, WHITE } from '../canvas.js';
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  dashedVLine,
  drawHeader,
  localParts,
  measureText,
  weekdayShort,
} from './layout.js';
                                              

export const TIMETABLE_WIDTH = SCREEN_WIDTH;
export const TIMETABLE_HEIGHT = SCREEN_HEIGHT;

                                         
             
 

const TIME_X = 14;
const GRID_X0 = 88;
const GRID_X1 = 636;
const HEADER_Y = 50;
const HEADER_H = 30;
const GRID_TOP = 92;
const GRID_BOTTOM = 476;
const DEFAULT_DAYS = ['周一', '周二', '周三', '周四', '周五'];

function fitSubject(text        , maxWidth        )         {
  if (measureText(text, 1) <= maxWidth) return 1;
  if (measureText(text, 0.875) <= maxWidth) return 0.875;
  return 0.75;
}

/** 渲染 648×480 课程表页。右上角电量区（x>=576, y<44）留白。 */
export function renderTimetable(vm             , opt                         = {})         {
  const bmp = new Bitmap(TIMETABLE_WIDTH, TIMETABLE_HEIGHT, WHITE);
  const p = localParts(opt.now ?? new Date());
  const days = vm.days && vm.days.length > 0 ? vm.days : DEFAULT_DAYS;
  const colCount = days.length;
  const colW = Math.floor((GRID_X1 - GRID_X0) / colCount);
  const todayIndex =
    typeof vm.todayIndex === 'number' && vm.todayIndex >= 0 && vm.todayIndex < colCount
      ? Math.floor(vm.todayIndex)
      : -1;

  // ── 顶栏：课程表 + 今天周X ─────────────────────────────────────────
  bmp.text('课程表', TIME_X, 10, { font: 'cn16', ink: BLACK, scale: 1.125 });
  const todayLabel = todayIndex >= 0 ? `今天 ${days[todayIndex]}` : `今天 ${weekdayShort(p.weekday)}`;
  bmp.text(todayLabel, 78, 14, { font: 'cn16', ink: BLACK, scale: 0.875 });
  drawHeader(bmp, {
    left: '',
    right: `${p.month}月${p.day}日 ${weekdayShort(p.weekday)}`,
    rightScale: 0.875,
    leftX: TIME_X,
    topY: 10,
  });

  // ── 星期表头 ──────────────────────────────────────────────────────
  for (let i = 0; i < colCount; i++) {
    const colX = GRID_X0 + i * colW;
    const cx = colX + Math.round(colW / 2);
    const isToday = i === todayIndex;
    if (isToday) {
      bmp.fillRect(colX + 2, HEADER_Y, colW - 4, HEADER_H, RED);
    }
    bmp.text(days[i] ?? '', cx, HEADER_Y + 7, {
      font: 'cn16',
      ink: isToday ? WHITE : BLACK,
      align: 'center',
      scale: 1,
    });
  }
  bmp.hline(GRID_X0, GRID_X1, HEADER_Y + HEADER_H + 4, BLACK);

  // 时间列与网格之间的点线分隔
  dashedVLine(bmp, GRID_X0 - 8, GRID_TOP - 2, GRID_BOTTOM - 2, BLACK, 2, 3);

  const periods = Array.isArray(vm.periods) ? vm.periods : [];
  if (periods.length === 0) {
    bmp.text('暂无课程', 324, 240, {
      font: 'cn16',
      ink: BLACK,
      align: 'center',
      scale: 1,
    });
    return bmp;
  }
  const rowH = Math.max(24, Math.floor((GRID_BOTTOM - GRID_TOP) / periods.length));
  const highlight = vm.highlight && typeof vm.highlight === 'object' ? vm.highlight : null;

  for (let r = 0; r < periods.length; r++) {
    const period = periods[r] ;
    const rowY = GRID_TOP + r * rowH;
    const timeScale = 0.75;
    bmp.text(period.time ?? '', TIME_X, rowY + Math.round((rowH - 12) / 2), {
      font: 'cn16',
      ink: BLACK,
      scale: timeScale,
    });

    for (let c = 0; c < colCount; c++) {
      const subject = period.subjects?.[c] ?? null;
      const isRest = !!period.rest?.[c];
      const colX = GRID_X0 + c * colW;
      const cellX = colX + 2;
      const cellW = colW - 4;
      const cellY = rowY + 2;
      const cellH = rowH - 4;
      const isHighlight =
        !!highlight && highlight.day === c && highlight.period === r && !!subject && !isRest;

      if (isHighlight) {
        bmp.fillRect(cellX, cellY, cellW, cellH, RED);
      }

      if (isRest) {
        bmp.text('休', colX + Math.round(colW / 2), rowY + Math.round((rowH - 16) / 2), {
          font: 'cn16',
          ink: RED,
          align: 'center',
          scale: 1,
        });
      } else if (subject) {
        const scale = fitSubject(subject, cellW - 4);
        const textH = Math.round(16 * scale);
        bmp.text(subject, colX + Math.round(colW / 2), rowY + Math.round((rowH - textH) / 2), {
          font: 'cn16',
          ink: isHighlight ? WHITE : BLACK,
          align: 'center',
          scale,
        });
      }
    }

    if (r < periods.length - 1) {
      bmp.dashedHLine(GRID_X0, GRID_X1, rowY + rowH, BLACK, 2, 3);
    }
  }

  // 列间分隔线（虚线，避免与内容抢视觉）
  for (let i = 1; i < colCount; i++) {
    dashedVLine(bmp, GRID_X0 + i * colW, GRID_TOP, GRID_BOTTOM, BLACK, 1, 5);
  }

  return bmp;
}
