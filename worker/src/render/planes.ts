// 三色位平面 → RGBA（预览 canvas 用；与 api/preview.ts 的 PNG 配色一致）。
// 位序：MSB 在左，byteWidth = ceil(width / 8)。
//   black=1, red=1 → 白；black=0, red=1 → 黑；其余 → 红。

export const EPD_PALETTE = {
  white: [255, 255, 255] as const,
  black: [24, 24, 24] as const,
  red: [195, 48, 48] as const,
};

export function planesToRgba(
  black: Uint8Array,
  red: Uint8Array,
  width: number,
  height: number,
): Uint8ClampedArray {
  const byteWidth = Math.ceil(width / 8);
  if (black.length < byteWidth * height || red.length < byteWidth * height) {
    throw new RangeError('位平面长度不足');
  }
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * byteWidth;
    for (let x = 0; x < width; x++) {
      const idx = row + (x >> 3);
      const mask = 1 << (7 - (x & 7));
      const b = (black[idx]! & mask) !== 0;
      const r = (red[idx]! & mask) !== 0;
      const color = b && r ? EPD_PALETTE.white : !b && r ? EPD_PALETTE.black : EPD_PALETTE.red;
      const o = (y * width + x) * 4;
      out[o] = color[0];
      out[o + 1] = color[1];
      out[o + 2] = color[2];
      out[o + 3] = 255;
    }
  }
  return out;
}
