// 古诗词模板（5.83" 648×480 三色）：标题（红）+ 朝代作者 + 居中诗文 + 右下红印章。
// 同构渲染：只依赖 canvas / layout / types。

import { Bitmap, BLACK, RED, WHITE } from '../canvas.js';
import {
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
  drawHeader,
  localParts,
  weekdayShort,
} from './layout.js';
                                           

export const POETRY_WIDTH = SCREEN_WIDTH;
export const POETRY_HEIGHT = SCREEN_HEIGHT;

                                      
             
 

const BODY_TOP = 148;
const BODY_BOTTOM = 462;

/** 渲染 648×480 古诗词页。右上角电量区（x>=576, y<44）留白。 */
export function renderPoetry(vm          , opt                      = {})         {
  const bmp = new Bitmap(POETRY_WIDTH, POETRY_HEIGHT, WHITE);
  const p = localParts(opt.now ?? new Date());

  // ── 顶栏 ──────────────────────────────────────────────────────────
  drawHeader(bmp, {
    left: '古诗词',
    right: `${p.month}月${p.day}日 ${weekdayShort(p.weekday)}`,
    leftX: 14,
    topY: 10,
  });

  // ── 标题与作者 ────────────────────────────────────────────────────
  const title = (vm.title ?? '').trim();
  bmp.text(title, 324, 64, {
    font: 'cn16',
    ink: RED,
    align: 'center',
    scale: 2,
  });

  const metaParts = [vm.dynasty, vm.author].filter((s) => s && s.trim().length > 0);
  if (metaParts.length > 0) {
    bmp.text(`— ${metaParts.join(' · ')} —`, 324, 108, {
      font: 'cn16',
      ink: BLACK,
      align: 'center',
      scale: 1,
    });
  }

  // ── 正文（按最长句与可用高度自适应缩放）─────────────────────────────
  const lines = (vm.lines ?? []).map((l) => String(l ?? '').trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return bmp;

  const maxChars = Math.max(...lines.map((l) => Array.from(l).length), 1);
  // 只用整数倍缩放（1×16px / 2×32px / 3×48px），避免任意小数缩放产生粗细不均的笔画
  const widthFit = Math.floor(560 / (maxChars * 16));
  const heightFit = Math.floor((BODY_BOTTOM - BODY_TOP) / (lines.length * 16 * 1.4));
  const scale = Math.max(1, Math.min(3, widthFit, heightFit));
  const lineH = Math.round(16 * scale * 1.4);
  const textH = Math.round(16 * scale);
  const blockH = (lines.length - 1) * lineH + textH;
  const startY = BODY_TOP + Math.max(0, Math.round((BODY_BOTTOM - BODY_TOP - blockH) / 2));

  for (let i = 0; i < lines.length; i++) {
    bmp.text(lines[i] , 324, startY + i * lineH, {
      font: 'cn16',
      ink: BLACK,
      align: 'center',
      scale,
    });
  }

  // ── 印章（右下红色竖排）────────────────────────────────────────────
  const seal = (vm.seal ?? vm.author ?? '').trim();
  if (seal) {
    const chars = Array.from(seal);
    const padY = 5;
    const cellH = 20;
    const w = 30;
    const h = chars.length * cellH + padY * 2;
    const x = POETRY_WIDTH - 14 - w;
    const lastLineBottom = startY + (lines.length - 1) * lineH + textH;
    const y = Math.max(BODY_TOP, Math.min(BODY_BOTTOM - h, lastLineBottom - h + 4));
    bmp.fillRect(x, y, w, h, RED);
    for (let i = 0; i < chars.length; i++) {
      bmp.text(chars[i] , x + Math.round(w / 2), y + padY + i * cellH + 2, {
        font: 'cn16',
        ink: WHITE,
        align: 'center',
        scale: 1,
      });
    }
  }

  return bmp;
}
