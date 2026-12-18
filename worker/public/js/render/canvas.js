// 墨水屏位图原语（同构：Worker 与浏览器共用，禁止 import 任何 Cloudflare / Node 专有 API）。
// 颜色是枚举而不是 RGB：WHITE / BLACK / RED，toPlanes() 直接输出两个 1bpp 位平面。

import {
  CN12,
  CN12_ASCENT,
  CN12_HEIGHT,
  CN12_WIDTH,
  CN16,
  CN16_ASCENT,
  CN16_HEIGHT,
  CN16_WIDTH,
  NUM12,
  NUM12_ASCENT,
  NUM12_HEIGHT,
  NUM12_WIDTH,
  NUM16,
  NUM16_ASCENT,
  NUM16_HEIGHT,
  NUM16_WIDTH,
} from './glyphs.js';
import {
  ASCII5X7,
  NUM8_ASCENT,
  NUM8_HEIGHT,
  NUM8_WIDTH,
} from './ascii5x7.js';

export const WHITE = 0;
export const BLACK = 1;
export const RED = 2;

                            
                                                                  

                          
               
           
                                      
                                                 
                 
                                                             
                 
 

                         
                    
                  
 

                    
             
                
                 
                 
                      
                                     
 

const FONTS                           = {
  cn16: {
    id: 'cn16',
    width: CN16_WIDTH,
    height: CN16_HEIGHT,
    ascent: CN16_ASCENT,
    bytesPerRow: CN16_WIDTH / 8,
    glyphs: CN16,
  },
  num16: {
    id: 'num16',
    width: NUM16_WIDTH,
    height: NUM16_HEIGHT,
    ascent: NUM16_ASCENT,
    bytesPerRow: Math.ceil(NUM16_WIDTH / 8),
    glyphs: NUM16,
  },
  cn12: {
    id: 'cn12',
    width: CN12_WIDTH,
    height: CN12_HEIGHT,
    ascent: CN12_ASCENT,
    bytesPerRow: Math.ceil(CN12_WIDTH / 8),
    glyphs: CN12,
  },
  num12: {
    id: 'num12',
    width: NUM12_WIDTH,
    height: NUM12_HEIGHT,
    ascent: NUM12_ASCENT,
    bytesPerRow: Math.ceil(NUM12_WIDTH / 8),
    glyphs: NUM12,
  },
  num8: {
    id: 'num8',
    width: NUM8_WIDTH,
    height: NUM8_HEIGHT,
    ascent: NUM8_ASCENT,
    bytesPerRow: 1,
    glyphs: ASCII5X7,
  },
};

const warnedMissing = new Set        ();

function warnMissing(font        , cp        )       {
  const key = `${font}:${cp}`;
  if (warnedMissing.has(key)) return;
  warnedMissing.add(key);
  console.warn(`[render] 缺字 U+${cp.toString(16).toUpperCase().padStart(4, '0')}（${font}），以 □ 兜底`);
}

export class Bitmap {
           width        ;
           height        ;
                   pixels            ;

  constructor(width        , height        , fill      = WHITE) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new RangeError(`Bitmap 尺寸非法: ${width}x${height}`);
    }
    this.width = width;
    this.height = height;
    this.pixels = new Uint8Array(width * height);
    if (fill !== WHITE) this.pixels.fill(fill);
  }

  fill(ink     )       {
    this.pixels.fill(ink);
  }

  set(x        , y        , ink     )       {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.pixels[y * this.width + x] = ink;
  }

  get(x        , y        )      {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return WHITE;
    return this.pixels[y * this.width + x]       ;
  }

  /** 水平线，x0..x1 均为闭区间。 */
  hline(x0        , x1        , y        , ink     )       {
    if (y < 0 || y >= this.height) return;
    let a = Math.min(x0, x1);
    let b = Math.max(x0, x1);
    if (b < 0 || a >= this.width) return;
    a = Math.max(0, a);
    b = Math.min(this.width - 1, b);
    const row = y * this.width;
    this.pixels.fill(ink, row + a, row + b + 1);
  }

  /** 垂直线，y0..y1 均为闭区间。 */
  vline(x        , y0        , y1        , ink     )       {
    if (x < 0 || x >= this.width) return;
    let a = Math.min(y0, y1);
    let b = Math.max(y0, y1);
    if (b < 0 || a >= this.height) return;
    a = Math.max(0, a);
    b = Math.min(this.height - 1, b);
    for (let y = a; y <= b; y++) this.pixels[y * this.width + x] = ink;
  }

  /** 1px 描边矩形。 */
  rect(x        , y        , w        , h        , ink     )       {
    if (w <= 0 || h <= 0) return;
    const x1 = x + w - 1;
    const y1 = y + h - 1;
    this.hline(x, x1, y, ink);
    if (h > 1) this.hline(x, x1, y1, ink);
    if (h > 2) {
      this.vline(x, y + 1, y1 - 1, ink);
      if (w > 1) this.vline(x1, y + 1, y1 - 1, ink);
    }
  }

  fillRect(x        , y        , w        , h        , ink     )       {
    if (w <= 0 || h <= 0) return;
    let x0 = Math.max(0, x);
    let x1 = Math.min(this.width, x + w);
    let y0 = Math.max(0, y);
    let y1 = Math.min(this.height, y + h);
    if (x0 >= x1 || y0 >= y1) return;
    for (let yy = y0; yy < y1; yy++) {
      const row = yy * this.width;
      this.pixels.fill(ink, row + x0, row + x1);
    }
  }

  line(x0        , y0        , x1        , y1        , ink     )       {
    let x = x0;
    let y = y0;
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      this.set(x, y, ink);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y += sy;
      }
    }
  }

  dashedHLine(
    x0        ,
    x1        ,
    y        ,
    ink     ,
    on         = 2,
    off         = 3,
  )       {
    if (on <= 0 || off <= 0) {
      this.hline(x0, x1, y, ink);
      return;
    }
    if (y < 0 || y >= this.height) return;
    const start = Math.min(x0, x1);
    const end = Math.max(x0, x1);
    const period = on + off;
    for (let x = start; x <= end; x++) {
      if ((x - start) % period < on) this.set(x, y, ink);
    }
  }

  /**
   * 把 src 的非白像素贴到 (x, y)。给定 ink 时统一改色；省略 ink 时保留 src 各像素颜色。
   * scale 为最近邻整数放大。
   */
  drawBitmap(src        , x        , y        , ink      , scale         = 1)       {
    const s = Math.max(1, Math.round(scale));
    for (let sy = 0; sy < src.height; sy++) {
      for (let sx = 0; sx < src.width; sx++) {
        const c = src.get(sx, sy);
        if (c === WHITE) continue;
        const outInk = ink === undefined ? c : ink;
        this.fillRect(x + sx * s, y + sy * s, s, s, outInk);
      }
    }
  }

  /** 绘制文本，返回绘制宽度（像素）。y 为字形行顶部。 */
  text(s        , x        , y        , opt         )         {
    const spec = FONTS[opt.font];
    if (!spec) return 0;
    const scale = opt.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) return 0;

                    
                                                       
                 
                        
                  
                        
                        
                  
                  
                        
                        
                        
     

    const chars = Array.from(s);
    const parts         = [];
    let totalWidth = 0;

    const pushSpacing = (width        , gap        , isLast         )       => {
      totalWidth += width + (isLast ? 0 : gap);
    };

    for (let i = 0; i < chars.length; i++) {
      const isLast = i === chars.length - 1;
      const cp = chars[i].codePointAt(0) ?? 0;

      if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) {
        const drawWidth = Math.max(1, Math.round((spec.id === 'num8' ? 4 : 4) * scale));
        const gap = Math.max(0, Math.round(1 * scale));
        parts.push({ kind: 'space', cp, drawWidth, gap, topOffset: 0 });
        pushSpacing(drawWidth, gap, isLast);
        continue;
      }

      // 1) 中文主字体遇到 ASCII 时优先用同字号的数字字体（num16/num12，8px 宽），避免每个数字占 16px 宽格
      const asciiSpec = spec.id === 'cn16' ? FONTS.num16 : spec.id === 'cn12' ? FONTS.num12 : null;
      let useSpec = false;
      if (asciiSpec && cp >= 0x20 && cp <= 0x7e && asciiSpec.glyphs[cp]) {
        useSpec = false;
      } else if (spec.glyphs[cp]) {
        useSpec = true;
      }

      if (asciiSpec && cp >= 0x20 && cp <= 0x7e && asciiSpec.glyphs[cp]) {
        const drawWidth = Math.max(1, Math.round(asciiSpec.width * scale));
        const gap = Math.max(0, Math.round(1 * scale));
        parts.push({
          kind: 'glyph',
          cp,
          drawWidth,
          gap,
          topOffset: 0,
          data: asciiSpec.glyphs[cp],
          gw: asciiSpec.width,
          gh: asciiSpec.height,
          rowBytes: asciiSpec.bytesPerRow,
        });
        pushSpacing(drawWidth, gap, isLast);
        continue;
      }

      if (useSpec) {
        const drawWidth = Math.max(1, Math.round(spec.width * scale));
        const spacing = spec.id === 'num16' || spec.id === 'num12' ? 1 : 0;
        const gap = Math.max(0, Math.round(spacing * scale));
        parts.push({
          kind: 'glyph',
          cp,
          drawWidth,
          gap,
          topOffset: 0,
          data: spec.glyphs[cp],
          gw: spec.width,
          gh: spec.height,
          rowBytes: spec.bytesPerRow,
        });
        pushSpacing(drawWidth, gap, isLast);
        continue;
      }

      // 2) 任意字体缺字时回退到手写 ASCII 5×7（按基线对齐）
      if (spec.id !== 'num8' && ASCII5X7[cp]) {
        const drawWidth = Math.max(1, Math.round(NUM8_WIDTH * scale));
        const gap = Math.max(0, Math.round(1 * scale));
        const topOffset = Math.round((spec.ascent - NUM8_ASCENT) * scale);
        parts.push({
          kind: 'fallback',
          cp,
          drawWidth,
          gap,
          topOffset,
          data: ASCII5X7[cp],
          gw: NUM8_WIDTH,
          gh: NUM8_HEIGHT,
          rowBytes: 1,
        });
        pushSpacing(drawWidth, gap, isLast);
        continue;
      }

      // 3) 仍缺字：画 □ 并告警
      warnMissing(spec.id, cp);
      const drawWidth = Math.max(1, Math.round(spec.width * scale));
      const gap = spec.id === 'num16' ? Math.max(0, Math.round(scale)) : 0;
      parts.push({
        kind: 'missing',
        cp,
        drawWidth,
        gap,
        topOffset: 0,
        missingW: spec.width,
        missingH: spec.height,
      });
      pushSpacing(drawWidth, gap, isLast);
    }

    let cursor = x;
    if (opt.align === 'center') cursor = x - Math.round(totalWidth / 2);
    else if (opt.align === 'right') cursor = x - totalWidth;

    const bold = !!opt.bold;
    for (const p of parts) {
      if (p.kind === 'glyph' || p.kind === 'fallback') {
        this.paintGlyph(p.data , p.gw , p.gh , p.rowBytes , cursor, y + p.topOffset, scale, opt.ink, bold);
      } else if (p.kind === 'missing') {
        this.paintMissingBox(cursor, y, p.missingW , p.missingH , scale, opt.ink);
      }
      cursor += p.drawWidth + p.gap;
    }

    return totalWidth;
  }

          paintGlyph(
    data            ,
    gw        ,
    gh        ,
    rowBytes        ,
    left        ,
    top        ,
    scale        ,
    ink     ,
    bold          = false,
  )       {
    const dstW = Math.max(1, Math.round(gw * scale));
    const dstH = Math.max(1, Math.round(gh * scale));
    // 伪粗体：横向 +1px（竖画增厚），纵向 +scale px（1× 横画 1→2px；2× 横画 4→6px），避免细笔画发灰。
    const boldX = bold ? 1 : 0;
    const boldY = bold ? Math.max(1, Math.round(scale)) : 0;
    for (let oy = 0; oy < dstH; oy++) {
      // 缩小采样时按源像素覆盖区间取 OR，避免 16→14 / 16→12 把 1px 细线整行丢掉
      const sy0 = Math.floor((oy * gh) / dstH);
      const sy1 = Math.max(sy0 + 1, Math.floor(((oy + 1) * gh) / dstH));
      for (let ox = 0; ox < dstW; ox++) {
        const sx0 = Math.floor((ox * gw) / dstW);
        const sx1 = Math.max(sx0 + 1, Math.floor(((ox + 1) * gw) / dstW));
        let on = false;
        for (let sy = sy0; sy < sy1 && !on; sy++) {
          const rowBase = sy * rowBytes;
          for (let sx = sx0; sx < sx1; sx++) {
            const byte = data[rowBase + (sx >> 3)];
            if (byte & (1 << (7 - (sx & 7)))) {
              on = true;
              break;
            }
          }
        }
        if (on) {
          for (let by = 0; by <= boldY; by++) {
            for (let bx = 0; bx <= boldX; bx++) {
              this.set(left + ox + bx, top + oy + by, ink);
            }
          }
        }
      }
    }
  }

          paintMissingBox(left        , top        , w        , h        , scale        , ink     )       {
    const dstW = Math.max(1, Math.round(w * scale));
    const dstH = Math.max(1, Math.round(h * scale));
    const border = Math.max(1, Math.round(scale));
    for (let oy = 0; oy < dstH; oy++) {
      for (let ox = 0; ox < dstW; ox++) {
        if (ox < border || oy < border || ox >= dstW - border || oy >= dstH - border) {
          this.set(left + ox, top + oy, ink);
        }
      }
    }
  }

  /**
   * 输出两个 1bpp 位平面（每行按字节对齐，MSB 在左，末字节未用位为 0）。
   * 与 dithering.js processImageData(..., 'threeColor') 对纯白/纯黑/纯红 RGBA 的结果逐字节一致：
   *   WHITE -> black bit=1, red bit=1
   *   BLACK -> black bit=0, red bit=1
   *   RED   -> black bit=0, red bit=0（黑面按参考实现走亮度阈值，纯红亮度 76 < 140）
   */
  toPlanes()         {
    const byteWidth = Math.ceil(this.width / 8);
    const black = new Uint8Array(byteWidth * this.height);
    const red = new Uint8Array(byteWidth * this.height);
    for (let y = 0; y < this.height; y++) {
      const row = y * this.width;
      const outRow = y * byteWidth;
      for (let x = 0; x < this.width; x++) {
        const ink = this.pixels[row + x];
        const mask = 1 << (7 - (x & 7));
        const idx = outRow + (x >> 3);
        if (ink === WHITE) {
          black[idx] |= mask;
          red[idx] |= mask;
        } else if (ink === BLACK) {
          red[idx] |= mask;
        }
        // RED: black=0, red=0，保持初始 0
      }
    }
    return { black, red };
  }
}
