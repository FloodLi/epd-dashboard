// 版式共用工具（同构：Worker 与浏览器预览共用；不依赖 DOM / Node）。
// 约定：所有模板顶栏右上角 x>=576, y<44 留白，由 nRF52811 固件本地绘制电量。

import { Bitmap, BLACK, RED, WHITE,                                     } from '../canvas.js';

export const SCREEN_WIDTH = 648;
export const SCREEN_HEIGHT = 480;
export const BATTERY_ZONE_X = 576;
export const BATTERY_ZONE_HEIGHT = 44;
export const TZ_OFFSET_MS = 8 * 3600 * 1000; // 中国标准时间（UTC+8，无夏令时）

export const WEEK_CHARS = ['日', '一', '二', '三', '四', '五', '六']         ;
export const WEEK_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']         ;

                             
               
                         
              
                          
               
                 
 

export function localParts(date      )             {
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

export function pad2(n        )         {
  return n < 10 ? `0${n}` : String(n);
}

export function weekdayFull(weekday        )         {
  return `星期${WEEK_CHARS[((weekday % 7) + 7) % 7]}`;
}

export function weekdayShort(weekday        )         {
  return WEEK_SHORT[((weekday % 7) + 7) % 7] ;
}

/** 各字体单元高度（像素，未缩放），与 canvas.ts 字形表一致。 */
export const FONT_HEIGHT                         = {
  cn16: 16,
  num16: 16,
  cn12: 14,
  num12: 14,
  num8: 8,
};

export function textHeight(font         = 'cn16', scale         = 1)         {
  return Math.round((FONT_HEIGHT[font] ?? 16) * scale);
}

/** 与 Bitmap.text 的字宽规则一致（cn16/cn12 下 ASCII 走 num16/num12，8px 宽）。 */
export function glyphWidth(cp        , scale        , font         = 'cn16')         {
  if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) return Math.max(1, Math.round(4 * scale));
  if (cp >= 0x20 && cp <= 0x7e) return Math.max(1, Math.round(8 * scale));
  const base = font === 'cn12' ? 12 : 16;
  return Math.max(1, Math.round(base * scale));
}

function glyphGap(cp        , scale        )         {
  if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) return Math.max(0, Math.round(1 * scale));
  if (cp >= 0x20 && cp <= 0x7e) return Math.max(0, Math.round(1 * scale));
  return 0;
}

/** 单行文本宽度（不含末尾字距），与 Bitmap.text 返回值一致。 */
export function measureText(s        , scale        , font         = 'cn16')         {
  const chars = Array.from(s);
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    const cp = chars[i] .codePointAt(0) ?? 0;
    total += glyphWidth(cp, scale, font);
    if (i < chars.length - 1) total += glyphGap(cp, scale);
  }
  return total;
}

                          
               
            
 

/** 多色富文本：同一行内分段绘制（如红色数字 + 黑色单位）。 */
export function drawRichText(
  bmp        ,
  runs                    ,
  x        ,
  y        ,
  opt                                                                                         = {},
)         {
  const scale = opt.scale ?? 1;
  const font = opt.font ?? 'cn16';
  const valid = runs.filter((r) => r.text.length > 0);
  let total = 0;
  for (let i = 0; i < valid.length; i++) {
    const run = valid[i] ;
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
    const run = valid[i] ;
    const w = bmp.text(run.text, cursor, y, { font, ink: run.ink ?? BLACK, scale, bold: opt.bold });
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
export function wrapLines(
  text        ,
  maxWidth        ,
  scale        ,
  maxLines        ,
  font         = 'cn16',
)           {
  const lines           = [];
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
      const ch = chars[i] ;
      const cp = ch.codePointAt(0) ?? 0;
      const cw = glyphWidth(cp, scale, font);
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
  bmp        ,
  text        ,
  x        ,
  y        ,
  maxWidth        ,
  opt                                                                                      ,
)         {
  const scale = opt.scale ?? 1;
  const font = opt.font ?? 'cn16';
  const maxLines = opt.maxLines ?? 2;
  const lineHeight = opt.lineHeight ?? Math.round(textHeight(font, scale) * 1.4);
  const lines = wrapLines(text, maxWidth, scale, maxLines, font);
  for (let i = 0; i < lines.length; i++) {
    bmp.text(lines[i] , x, y + i * lineHeight, {
      font,
      ink: opt.ink ?? BLACK,
      scale,
    });
  }
  return lines.length;
}

export function fillCircle(bmp        , cx        , cy        , r        , ink     )       {
  const radius = Math.max(0, Math.round(r));
  for (let dy = -radius; dy <= radius; dy++) {
    const dx = Math.floor(Math.sqrt(Math.max(0, radius * radius - dy * dy)));
    bmp.hline(cx - dx, cx + dx, cy + dy, ink);
  }
}

export function dashedVLine(
  bmp        ,
  x        ,
  y0        ,
  y1        ,
  ink      = BLACK,
  on         = 2,
  off         = 3,
)       {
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

                          
           
           
                 
                
                
                
                 
 

/** 红色标签块（白字），返回整体宽度。默认原生 16px 粗体白字，清晰度高。 */
export function drawTag(bmp        , text        , x        , y        , opt          = {})         {
  const scale = opt.scale ?? 1;
  const font = opt.font ?? 'cn16';
  const padX = opt.padX ?? 6;
  const padY = opt.padY ?? 3;
  const textW = measureText(text, scale, font);
  const textH = textHeight(font, scale);
  const w = Math.round(textW + padX * 2);
  const h = Math.round(textH + padY * 2);
  bmp.fillRect(x, y, w, h, opt.bg ?? RED);
  bmp.text(text, x + padX, y + padY, {
    font,
    ink: opt.fg ?? WHITE,
    scale,
    bold: opt.bold,
  });
  return w;
}

/** 复选框（默认 16×16）；2px 边框 + 2px 对勾，墨水屏上更醒目。 */
export function drawCheckbox(bmp        , x        , y        , checked         , size         = 16, ink      = BLACK)       {
  // 2px 粗边框（小尺寸也保持 2px，避免三色屏上细框发虚）
  const b = size >= 12 ? 2 : 1;
  bmp.fillRect(x, y, size, b, ink);
  bmp.fillRect(x, y + size - b, size, b, ink);
  bmp.fillRect(x, y, b, size, ink);
  bmp.fillRect(x + size - b, y, b, size, ink);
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

                             
               
                 
                    
                     
                     
                      
                 
                
                 
                  
                 
 

/** 标准顶栏：左标题（16px 粗体）+ 右日期（原生 12px）；右上电量区（x>=576, y<44）留白。 */
export function drawHeader(bmp        , opt            )       {
  const leftFont = opt.leftFont ?? 'cn16';
  const rightFont = opt.rightFont ?? 'cn12';
  const leftScale = opt.leftScale ?? 1;
  const rightScale = opt.rightScale ?? 1;
  const topY = opt.topY ?? 10;
  bmp.text(opt.left, opt.leftX ?? 14, topY, {
    font: leftFont,
    ink: BLACK,
    scale: leftScale,
    bold: leftFont === 'cn16' && leftScale === 1,
  });
  if (opt.right) {
    bmp.text(opt.right, opt.rightX ?? 564, topY + 2, {
      font: rightFont,
      ink: BLACK,
      align: 'right',
      scale: rightScale,
    });
  }
  if (opt.line !== false) {
    const ly = opt.lineY ?? 44;
    // 顶栏分隔线 2px，提升三色屏上的结构对比度
    bmp.hline(12, 636, ly, BLACK);
    bmp.hline(12, 636, ly + 1, BLACK);
  }
}

/** 居中/左对齐的简单文本绘制辅助（用于模板正文）。 */
export function drawText(
  bmp        ,
  text        ,
  x        ,
  y        ,
  opt         ,
)         {
  return bmp.text(text, x, y, opt);
}
