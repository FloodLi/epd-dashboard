// 月历模板（5.83" 648×480 三色）：顶栏年月 + 农历/干支/生肖/周数，星期条，月网格。
// 同构渲染：只依赖 canvas / layout / types，不依赖 DOM / Node API。

import { Bitmap, BLACK, RED, WHITE,          } from '../canvas.js';
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  drawRichText,
  fillCircle,
  measureText,
  textHeight,
} from './layout.js';
import { daysInMonth } from './lunar.js';
                                                             

export const CALENDAR_WIDTH = SCREEN_WIDTH;
export const CALENDAR_HEIGHT = SCREEN_HEIGHT;

                                        
             
 

const MARGIN_X = 12;
const DAY_CELL_W = 89; // 7 * 89 = 623，右缘 12+623=635
const WEEKDAY_Y = 48;
const WEEKDAY_H = 32;
const GRID_TOP = 88;
const GRID_BOTTOM = 476;
const WEEK_CHARS = ['日', '一', '二', '三', '四', '五', '六']         ;

function drawCell(
  bmp        ,
  x        ,
  y        ,
  w        ,
  h        ,
  cell                ,
  weekday        ,
)       {
  const isRedDay = weekday === 0 || weekday === 6 || !!cell.isRest || !!cell.festival;
  const dayText = String(cell.day);
  const dayScale = 2; // 32px 高，整数放大保持笔画锐利
  const subText = cell.festival ?? cell.lunar ?? '';
  const dayH = textHeight('num16', dayScale);
  const subH = textHeight('cn12', 1); // 原生 12px 小字（9pt 点阵）
  const blockH = dayH + 6 + subH;
  const dayTop = y + Math.max(1, Math.round((h - blockH) / 2) - 1);
  const subTop = dayTop + dayH + 6;
  const cx = x + Math.round(w / 2);

  if (cell.isToday) {
    const r = Math.min(28, Math.round(w / 2) - 8, Math.round(h / 2) - 4);
    fillCircle(bmp, cx, dayTop + Math.round(blockH / 2), r, RED);
  }

  const dayInk      = cell.isToday ? WHITE : isRedDay ? RED : BLACK;
  bmp.text(dayText, cx, dayTop, {
    font: 'num16',
    ink: dayInk,
    align: 'center',
    scale: dayScale,
  });

  if (subText) {
    const subInk      = cell.isToday ? WHITE : cell.festival ? RED : BLACK;
    bmp.text(subText, cx, subTop, {
      font: 'cn12',
      ink: subInk,
      align: 'center',
      scale: 1,
    });
  }

  // 左上「休」/ 右上「班」小标（原生 12px，不再用 10px 分数缩放）
  if (cell.isRest) {
    bmp.text('休', x + 2, y + 2, { font: 'cn12', ink: RED, scale: 1 });
  } else if (cell.isWork) {
    const label = '班';
    const tw = measureText(label, 1, 'cn12');
    bmp.text(label, x + w - tw - 2, y + 2, { font: 'cn12', ink: BLACK, scale: 1 });
  }
}

/** 渲染 648×480 月历页。右上角电量区（x>=576, y<44）留白。 */
export function renderCalendar(vm            , _opt                        = {})         {
  const bmp = new Bitmap(CALENDAR_WIDTH, CALENDAR_HEIGHT, WHITE);
  const year = Number.isFinite(vm.year) ? vm.year : 2026;
  const month = Number.isFinite(vm.month) ? vm.month : 1;

  // ── 顶栏（y 4..42，右上角电量区留白）────────────────────────────────
  drawRichText(
    bmp,
    [
      { text: String(year), ink: RED },
      { text: '年', ink: BLACK },
      { text: String(month), ink: RED },
      { text: '月', ink: BLACK },
    ],
    14,
    4,
    { scale: 2, bold: true },
  );

  const titleText = `${year}年${month}月`;
  const infoX = Math.min(220, 14 + measureText(titleText, 2) + 14);

  drawRichText(
    bmp,
    [
      { text: `${vm.lunarYear ?? ''}年 `, ink: BLACK },
      { text: `[${vm.zodiac ?? ''}]`, ink: RED },
    ],
    infoX,
    5,
    { font: 'cn12', scale: 1 },
  );
  drawRichText(
    bmp,
    [
      { text: `${vm.lunarDate ?? ''} `, ink: BLACK },
      { text: `[${vm.weekOfYear ?? ''}周]`, ink: RED },
    ],
    infoX,
    23,
    { font: 'cn12', scale: 1 },
  );

  // ── 星期条（y 48..80）：浅底黑/红字 + 2px 底边线，避免细白线压在黑底上发虚 ──────────
  for (let i = 0; i < 7; i++) {
    const x = MARGIN_X + i * DAY_CELL_W;
    const weekend = i === 0 || i === 6;
    const barInk = weekend ? RED : BLACK;
    bmp.text(WEEK_CHARS[i] , x + Math.round((DAY_CELL_W - 1) / 2), WEEKDAY_Y + 7, {
      font: 'cn16',
      ink: barInk,
      align: 'center',
      scale: 1,
      bold: true,
    });
    const lineY = WEEKDAY_Y + WEEKDAY_H - 2;
    bmp.hline(x, x + DAY_CELL_W - 2, lineY, barInk);
    bmp.hline(x, x + DAY_CELL_W - 2, lineY + 1, barInk);
  }

  // ── 月网格 ────────────────────────────────────────────────────────
  const totalDays = Math.min(31, Math.max(0, vm.cells?.length ?? 0)) || daysInMonth(year, month);
  if (totalDays <= 0) return bmp;
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const weeks = Math.max(1, Math.ceil((firstWeekday + totalDays) / 7));
  const rowH = Math.floor((GRID_BOTTOM - GRID_TOP) / weeks);

  const cells = vm.cells ?? [];
  for (let idx = 0; idx < cells.length; idx++) {
    const cell = cells[idx] ;
    const day = Number.isFinite(cell.day) ? cell.day : idx + 1;
    if (day < 1 || day > totalDays) continue;
    const slot = firstWeekday + day - 1;
    const row = Math.floor(slot / 7);
    const col = slot % 7;
    if (row >= weeks) continue;
    drawCell(
      bmp,
      MARGIN_X + col * DAY_CELL_W,
      GRID_TOP + row * rowH,
      DAY_CELL_W - 1,
      rowH,
      cell,
      col,
    );
  }

  return bmp;
}
