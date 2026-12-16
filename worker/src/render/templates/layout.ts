// 版式共用工具（同构：Worker 与浏览器预览共用；不依赖 DOM / Node）。
// 约定：所有模板顶栏右上角 x>=576, y<44 留白，由 nRF52811 固件本地绘制电量。

import { Bitmap, BLACK, RED, WHITE, type FontId, type Ink, type TextOpt } from '../canvas.ts';

export const SCREEN_WIDTH = 648;
export const SCREEN_HEIGHT = 480;
export const BATTERY_ZONE_X = 576;
export const BATTERY_ZONE_HEIGHT = 44;
export const TZ_OFFSET_MS = 8 * 3600 * 1000; // 中国标准时间（UTC+8，无夏令时）

export const WEEK_CHARS = ['日', '一', '二', '三', '四', '五', '六'] as const;
export const WEEK_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export interface LocalParts {
  year: number;
  month: number; // 1..12
  day: number;
  weekday: number; // 0=周日
  hour: number;
  minute: number;
}

export function localParts(date: Date): LocalParts {
  const safe = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date(0);
  const t = new Date(safe.getTime() + TZ_OFFSET_MS);
  return {
    year: t.getUTCFullYear(),
    month: t.getUTCMonth() + 1,
    day: t.getUTCDate(),
    weekday: t.getUTCDay(),
    hour: t.getUTCHours(),
    minute: t.getUTCMinutes(),
  };
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** glyphs.ts 的基础字高为 16px；传目标字号得到缩放系数。 */
export function fontSize(px: number): number {
  return px / 16;
}

export function weekdayFull(weekday: number): string {
  return `星期${WEEK_CHARS[((weekday % 7) + 7) % 7]}`;
}

export function weekdayShort(weekday: number): string {
  return WEEK_SHORT[((weekday % 7) + 7) % 7]!;
}

/** 与 Bitmap.text 的字宽规则一致（cn16 下 ASCII 走 NUM16 8×16）。 */
export function glyphWidth(cp: number, scale: number, font: FontId = 'cn16'): number {
  if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) return Math.max(1, Math.round(4 * scale));
  if (cp >= 0x20 && cp <= 0x7e) {
    if (font === 'cn16' || font === 'num16' || font === 'num8') return Math.max(1, Math.round(8 * scale));
  }
  return Math.max(1, Math.round(16 * scale));
}

function glyphGap(cp: number, scale: number): number {
  if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) return Math.max(0, Math.round(1 * scale));
  if (cp >= 0x20 && cp <= 0x7e) return Math.max(0, Math.round(1 * scale));
  return 0;
}

/** 单行文本宽度（不含末尾字距），与 Bitmap.text 返回值一致。 */
export function measureText(s: string, scale: number, font: FontId = 'cn16'): number {
  const chars = Array.from(s);
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    const cp = chars[i]!.codePointAt(0) ?? 0;
    total += glyphWidth(cp, scale, font);
    if (i < chars.length - 1) total += glyphGap(cp, scale);
  }
  return total;
}

export interface TextRun {
  text: string;
  ink?: Ink;
}

/** 多色富文本：同一行内分段绘制（如红色数字 + 黑色单位）。 */
export function drawRichText(
  bmp: Bitmap,
  runs: readonly TextRun[],
  x: number,
  y: number,
  opt: { scale?: number; align?: 'left' | 'center' | 'right'; font?: FontId } = {},
): number {
  const scale = opt.scale ?? 1;
  const font = opt.font ?? 'cn16';
  const valid = runs.filter((r) => r.text.length > 0);
  let total = 0;
  for (let i = 0; i < valid.length; i++) {
    const run = valid[i]!;
    total += measureText(run.text, scale, font);
    if (i < valid.length - 1) {
      const chars = Array.from(run.text);
      const last = chars[chars.length - 1]?.codePointAt(0) ?? 0;
      total += glyphGap(last, scale);
    }
  }
  let cursor = x;
  if (opt.align === 'center') cursor = x - Math.round(total / 2);
  else if (opt.align === 'right') cursor = x - total;
  for (let i = 0; i < valid.length; i++) {
    const run = valid[i]!;
    const w = bmp.text(run.text, cursor, y, { font, ink: run.ink ?? BLACK, scale });
    cursor += w;
    if (i < valid.length - 1) {
      const chars = Array.from(run.text);
      const last = chars[chars.length - 1]?.codePointAt(0) ?? 0;
      cursor += glyphGap(last, scale);
    }
  }
  return total;
}

/** 按像素宽度折行；超出 maxLines 的行被截断。 */
export function wrapLines(text: string, maxWidth: number, scale: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const para of String(text ?? '').split(/\r?\n/)) {
    if (lines.length >= maxLines) break;
    const chars = Array.from(para);
    if (chars.length === 0) {
      lines.push('');
      continue;
    }
    let line = '';
    let width = 0;
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]!;
      const cp = ch.codePointAt(0) ?? 0;
      const cw = glyphWidth(cp, scale);
      if (line && width + cw > maxWidth) {
        lines.push(line);
        line = '';
        width = 0;
        if (lines.length >= maxLines) break;
      }
      line += ch;
      width += cw + (i < chars.length - 1 ? glyphGap(cp, scale) : 0);
    }
    if (line && lines.length < maxLines) lines.push(line);
  }
  return lines.slice(0, maxLines);
}

/** 绘制折行文本，返回实际绘制的行数。 */
export function drawWrappedText(
  bmp: Bitmap,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  opt: { scale?: number; ink?: Ink; maxLines?: number; lineHeight?: number },
): number {
  const scale = opt.scale ?? 1;
  const maxLines = opt.maxLines ?? 2;
  const lineHeight = opt.lineHeight ?? Math.round(18 * scale);
  const lines = wrapLines(text, maxWidth, scale, maxLines);
  for (let i = 0; i < lines.length; i++) {
    bmp.text(lines[i]!, x, y + i * lineHeight, {
      font: 'cn16',
      ink: opt.ink ?? BLACK,
      scale,
    });
  }
  return lines.length;
}

export function fillCircle(bmp: Bitmap, cx: number, cy: number, r: number, ink: Ink): void {
  const radius = Math.max(0, Math.round(r));
  for (let dy = -radius; dy <= radius; dy++) {
    const dx = Math.floor(Math.sqrt(Math.max(0, radius * radius - dy * dy)));
    bmp.hline(cx - dx, cx + dx, cy + dy, ink);
  }
}

export function dashedVLine(
  bmp: Bitmap,
  x: number,
  y0: number,
  y1: number,
  ink: Ink = BLACK,
  on: number = 2,
  off: number = 3,
): void {
  if (on <= 0 || off <= 0) {
    bmp.vline(x, y0, y1, ink);
    return;
  }
  const start = Math.min(y0, y1);
  const end = Math.max(y0, y1);
  const period = on + off;
  for (let y = start; y <= end; y++) {
    if ((y - start) % period < on) bmp.set(x, y, ink);
  }
}

export interface TagOpts {
  bg?: Ink;
  fg?: Ink;
  scale?: number;
  padX?: number;
  padY?: number;
}

/** 红色标签块（白字），返回整体宽度。 */
export function drawTag(bmp: Bitmap, text: string, x: number, y: number, opt: TagOpts = {}): number {
  const scale = opt.scale ?? 1;
  const padX = opt.padX ?? 6;
  const padY = opt.padY ?? 3;
  const textW = measureText(text, scale);
  const textH = 16 * scale;
  const w = Math.round(textW + padX * 2);
  const h = Math.round(textH + padY * 2);
  bmp.fillRect(x, y, w, h, opt.bg ?? RED);
  bmp.text(text, x + padX, y + padY, {
    font: 'cn16',
    ink: opt.fg ?? WHITE,
    scale,
  });
  return w;
}

/** 14×14 复选框；checked 时画对勾。 */
export function drawCheckbox(bmp: Bitmap, x: number, y: number, checked: boolean, size: number = 14, ink: Ink = BLACK): void {
  bmp.rect(x, y, size, size, ink);
  if (!checked) return;
  const x0 = x + Math.round(size * 0.18);
  const x1 = x + Math.round(size * 0.42);
  const x2 = x + Math.round(size * 0.82);
  const y0 = y + Math.round(size * 0.5);
  const y1 = y + Math.round(size * 0.74);
  const y2 = y + Math.round(size * 0.2);
  bmp.line(x0, y0, x1, y1, ink);
  bmp.line(x1, y1, x2, y2, ink);
  // 补一像素粗，避免 12px 小框对勾看不清
  bmp.line(x0, y0 + 1, x1, y1 + 1, ink);
  bmp.line(x1, y1 + 1, x2, y2 + 1, ink);
}

export interface HeaderOpts {
  left: string;
  right?: string;
  leftScale?: number;
  rightScale?: number;
  leftX?: number;
  topY?: number;
  lineY?: number;
  rightX?: number;
  line?: boolean;
}

/** 标准顶栏：左标题 + 右日期信息；右上电量区（x>=576, y<44）留白。 */
export function drawHeader(bmp: Bitmap, opt: HeaderOpts): void {
  const leftScale = opt.leftScale ?? 1.25;
  const rightScale = opt.rightScale ?? 0.75;
  bmp.text(opt.left, opt.leftX ?? 14, opt.topY ?? 10, {
    font: 'cn16',
    ink: BLACK,
    scale: leftScale,
  });
  if (opt.right) {
    bmp.text(opt.right, opt.rightX ?? 564, (opt.topY ?? 10) + 2, {
      font: 'cn16',
      ink: BLACK,
      align: 'right',
      scale: rightScale,
    });
  }
  if (opt.line !== false) {
    bmp.hline(12, 636, opt.lineY ?? 44, BLACK);
  }
}

/** 居中/左对齐的简单文本绘制辅助（用于模板正文）。 */
export function drawText(
  bmp: Bitmap,
  text: string,
  x: number,
  y: number,
  opt: TextOpt,
): number {
  return bmp.text(text, x, y, opt);
}
