// 日程总览模板（5.83" 648×480 三色）：左列日期/天气，右列留言/日程/待办。
// 同构渲染：只依赖 canvas / layout / weather 映射 / types。

import { Bitmap, BLACK, RED, WHITE,          } from '../canvas.js';
import { drawIcon } from '../icons.js';
                                                        
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  dashedVLine,
  drawCheckbox,
  drawHeader,
  drawRichText,
  drawTag,
  drawWrappedText,
  localParts,
  measureText,
  weekdayFull,
} from './layout.js';
import { describeSkycon, describeWind } from './weather.js';
                                              

export const DASHBOARD_WIDTH = SCREEN_WIDTH;
export const DASHBOARD_HEIGHT = SCREEN_HEIGHT;

                                         
             
 

const LEFT_X = 12;
const DIVIDER_X = 356;
const RIGHT_X = 372;
const RIGHT_EDGE = 636;
const RIGHT_W = RIGHT_EDGE - RIGHT_X;

function clip(text        , maxWidth        , scale        )         {
  if (measureText(text, scale) <= maxWidth) return text;
  const chars = Array.from(text);
  let out = '';
  for (const ch of chars) {
    if (measureText(`${out}${ch}…`, scale) > maxWidth) break;
    out += ch;
  }
  return out ? `${out}…` : '';
}

function drawSectionHead(
  bmp        ,
  y        ,
  tag        ,
  extra        ,
)         {
  const tagW = drawTag(bmp, tag, RIGHT_X, y, { scale: 0.875, padX: 6, padY: 3 });
  const extraX = RIGHT_X + tagW + 8;
  const extraScale = 0.75;
  bmp.text(extra, extraX, y + 4, { font: 'cn16', ink: BLACK, scale: extraScale });
  const lineStart = Math.min(RIGHT_EDGE - 12, extraX + measureText(extra, extraScale) + 10);
  // 顶行（y<44）在右上电量区前收住，避免侵入 x>=576 的留白区
  const lineEnd = y + 12 < 44 ? Math.min(RIGHT_EDGE, 558) : RIGHT_EDGE;
  if (lineStart < lineEnd) {
    bmp.dashedHLine(lineStart, lineEnd, y + 12, BLACK, 2, 3);
  }
  return y + 24;
}

/** 渲染 648×480 总览页。右上角电量区（x>=576, y<44）留白。 */
export function renderDashboard(
  vm             ,
  weather                   ,
  opt                         = {},
)         {
  const bmp = new Bitmap(DASHBOARD_WIDTH, DASHBOARD_HEIGHT, WHITE);
  const now = opt.now ?? weather?.updatedAt ?? new Date();
  const p = localParts(now);

  // ── 左列 ──────────────────────────────────────────────────────────
  drawHeader(bmp, {
    left: `${p.year}年${p.month}月 ${weekdayFull(p.weekday)}`,
    leftScale: 0.875,
    leftX: LEFT_X,
    topY: 8,
    line: false,
  });

  const centerX = 178;
  bmp.text(String(p.day), centerX, 42, {
    font: 'num16',
    ink: BLACK,
    align: 'center',
    scale: 4,
  });

  // 农历日期（由调用方通过 weather / now 无法直接得到，vm 可带，缺省由外部补充）
  bmp.text(vm.lunarDate ?? '', centerX, 114, {
    font: 'cn16',
    ink: BLACK,
    align: 'center',
    scale: 0.875,
  });

  bmp.dashedHLine(LEFT_X, 344, 140, BLACK, 2, 3);

  if (weather) {
    const sky = describeSkycon(weather.skycon);
    drawIcon(bmp, sky.icon, 42, 154, { scale: 2 });
    const tempText = String(Math.round(weather.temp));
    const tempW = bmp.text(tempText, 122, 150, {
      font: 'num16',
      ink: BLACK,
      scale: 3,
    });
    bmp.text('℃', Math.min(300, 122 + tempW + 6), 148, {
      font: 'cn16',
      ink: BLACK,
      scale: 0.875,
    });
    drawRichText(
      bmp,
      [
        { text: sky.text, ink: BLACK },
        { text: `  ${Math.round(weather.todayMin)}~${Math.round(weather.todayMax)}℃`, ink: BLACK },
      ],
      104,
      212,
      { scale: 0.875 },
    );
    bmp.text(`体感${Math.round(weather.apparent)}℃  湿度${Math.round(weather.humidityPct)}%`, 48, 236, {
      font: 'cn16',
      ink: BLACK,
      scale: 0.75,
    });
    bmp.text(describeWind(weather.windDirDeg, weather.windSpeedMs), 48, 258, {
      font: 'cn16',
      ink: BLACK,
      scale: 0.75,
    });

    bmp.dashedHLine(LEFT_X, 344, 282, BLACK, 2, 3);

    const upcoming = [
      { label: '明天', day: weather.daily?.[1] },
      { label: '后天', day: weather.daily?.[2] },
    ];
    for (let i = 0; i < upcoming.length; i++) {
      const item = upcoming[i] ;
      if (!item.day) continue;
      const rowY = 296 + i * 46;
      bmp.text(item.label, LEFT_X + 2, rowY, { font: 'cn16', ink: BLACK, scale: 0.875 });
      const skyN = describeSkycon(item.day.skycon);
      drawIcon(bmp, skyN.icon, 84, rowY - 4, { scale: 1 });
      bmp.text(`${Math.round(item.day.min)}~${Math.round(item.day.max)}℃`, 138, rowY, {
        font: 'cn16',
        ink: BLACK,
        scale: 0.875,
      });
    }
  }

  // ── 右列 ──────────────────────────────────────────────────────────
  dashedVLine(bmp, DIVIDER_X, 10, 470, BLACK, 2, 4);

  let y = 8;

  // 留言
  const note = vm.note;
  if (note) {
    y = drawSectionHead(bmp, y, '留言', `${note.author} · ${note.when}`);
    // 正文起始 y 至少 44，确保首行不侵入右上电量区（y<44）
    const noteY = Math.max(y, 44);
    const lines = drawWrappedText(bmp, note.text, RIGHT_X, noteY, RIGHT_W, {
      scale: 1,
      maxLines: 2,
      lineHeight: 22,
    });
    y = noteY + lines * 22 + 8;
  }

  // 日程
  const schedule = Array.isArray(vm.schedule) ? vm.schedule : [];
  if (schedule.length > 0) {
    y = drawSectionHead(bmp, y, '日程', `${schedule.length} 项`);
    for (const item of schedule) {
      if (y + 24 > DASHBOARD_HEIGHT - 4) break;
      const timeLabel = item.allDay ? '全天' : item.time ?? '';
      if (timeLabel) {
        bmp.text(timeLabel, RIGHT_X, y, {
          font: 'cn16',
          ink: item.allDay ? RED : BLACK,
          scale: 0.875,
        });
      }
      const title = item.title ?? '';
      const titleX = RIGHT_X + 54;
      const locW = item.location ? measureText(` @${item.location}`, 0.875) : 0;
      const maxTitleW = Math.max(40, RIGHT_EDGE - titleX - locW);
      const clipped = clip(title, maxTitleW, 0.875);
      drawRichText(
        bmp,
        [
          { text: clipped, ink: BLACK },
          ...(item.location ? [{ text: ` @${item.location}`, ink: BLACK }] : []),
        ],
        titleX,
        y,
        { scale: 0.875 },
      );
      y += 26;
    }
    y += 6;
  }

  // 待办
  const todos = Array.isArray(vm.todos) ? vm.todos : [];
  if (todos.length > 0) {
    const undone = todos.filter((t) => !t.done).length;
    y = drawSectionHead(bmp, y, '待办', `还有 ${undone} 项`);
    for (const todo of todos) {
      if (y + 24 > DASHBOARD_HEIGHT - 6) break;
      drawCheckbox(bmp, RIGHT_X + 2, y + 2, !!todo.done, 14, BLACK);
      const runs = []                                ;
      if (todo.tag) runs.push({ text: `${todo.tag} `, ink: RED });
      const tagW = todo.tag ? measureText(`${todo.tag} `, 0.875) : 0;
      runs.push({ text: clip(todo.text ?? '', Math.max(40, RIGHT_W - 24 - tagW), 0.875), ink: BLACK });
      const textW = drawRichText(bmp, runs, RIGHT_X + 24, y, { scale: 0.875 });
      if (todo.done) {
        bmp.hline(RIGHT_X + 24, RIGHT_X + 24 + textW, y + 9, BLACK);
      }
      y += 26;
    }
  }

  // 防止未使用导入告警（保留扩展位）
  return bmp;
}
