// 待办模板（5.83" 648×480 三色）：按分组红标签 + 进度 + 复选框清单。
// 同构渲染：只依赖 canvas / layout / types。

import { Bitmap, BLACK, WHITE } from '../canvas.ts';
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  drawCheckbox,
  drawHeader,
  drawTag,
  localParts,
  weekdayShort,
} from './layout.ts';
import type { TodoVM } from './types.ts';

export const TODO_WIDTH = SCREEN_WIDTH;
export const TODO_HEIGHT = SCREEN_HEIGHT;

export interface TodoRenderOptions {
  now?: Date;
}

const MARGIN_X = 14;
const RIGHT_EDGE = 636;
const CONTENT_TOP = 56;
const CONTENT_BOTTOM = 472;

/** 渲染 648×480 待办页。右上角电量区（x>=576, y<44）留白。 */
export function renderTodo(vm: TodoVM, opt: TodoRenderOptions = {}): Bitmap {
  const bmp = new Bitmap(TODO_WIDTH, TODO_HEIGHT, WHITE);
  const p = localParts(opt.now ?? new Date());
  const groups = Array.isArray(vm.groups) ? vm.groups : [];

  let total = 0;
  let done = 0;
  for (const g of groups) {
    for (const item of g.items ?? []) {
      total++;
      if (item.done) done++;
    }
  }

  // ── 顶栏 ──────────────────────────────────────────────────────────
  bmp.text('待办', MARGIN_X, 10, { font: 'cn16', ink: BLACK, scale: 1.125 });
  bmp.text(`完成 ${done}/${total}`, 68, 14, { font: 'cn16', ink: BLACK, scale: 0.75 });
  drawHeader(bmp, {
    left: '',
    right: `${p.month}月${p.day}日 ${weekdayShort(p.weekday)}`,
    rightScale: 0.875,
    leftX: MARGIN_X,
    topY: 10,
  });

  let y = CONTENT_TOP;
  if (groups.length === 0) {
    bmp.text('暂无待办', 324, 220, {
      font: 'cn16',
      ink: BLACK,
      align: 'center',
      scale: 1,
    });
    return bmp;
  }

  outer: for (const group of groups) {
    if (y + 70 > CONTENT_BOTTOM) break;
    const tagText = group.name ?? '';
    const tagW = drawTag(bmp, tagText, MARGIN_X, y, { scale: 1, padX: 6, padY: 3 });
    const items = group.items ?? [];
    const groupDone = items.filter((i) => i.done).length;
    const progress = `${groupDone}/${items.length}`;
    const progressX = MARGIN_X + tagW + 12;
    const progressW = bmp.text(progress, progressX, y + 4, {
      font: 'cn16',
      ink: BLACK,
      scale: 0.875,
    });
    const lineX = Math.min(RIGHT_EDGE - 20, progressX + progressW + 10);
    if (lineX < RIGHT_EDGE) {
      bmp.dashedHLine(lineX, RIGHT_EDGE, y + 12, BLACK, 2, 3);
    }
    y += 28;

    for (const item of items) {
      if (y + 24 > CONTENT_BOTTOM) break outer;
      drawCheckbox(bmp, MARGIN_X + 4, y + 4, !!item.done, 14, BLACK);
      const textX = MARGIN_X + 30;
      const text = item.text ?? '';
      const textW = bmp.text(text, textX, y, { font: 'cn16', ink: BLACK, scale: 0.875 });
      if (item.done) {
        // 删除线贯穿整行文字
        bmp.hline(textX - 2, Math.min(RIGHT_EDGE, textX + textW + 2), y + 9, BLACK);
      }
      y += 26;
    }
    y += 8;
  }

  return bmp;
}
