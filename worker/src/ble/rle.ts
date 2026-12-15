// EPD 固件 RLE 压缩 / 分块（与 EPD-nRF5-selfuse/html/js/rle.js 逐字节等价）。
// 契约：word/worker/src/ble/rle.ts ↔ html/js/rle.js ↔ 固件 EPD/EPD_service.c:rle_decompress_from。
// 重复段：control = 0x80 | (len - 3)，len 3..130，后跟 1 字节填充值；
// 字面量段：control = len - 1，len 1..maxLiteralSize，后跟 len 字节原文。

export function rleCompress(data: Uint8Array, maxLiteralSize: number = 128): Uint8Array {
  const input = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayLike<number>);
  const result: number[] = [];
  let i = 0;

  while (i < input.length) {
    let runLen = 1;
    // 最多统计 130 个连续相同字节
    while (i + runLen < input.length && runLen < 130 && input[i + runLen] === input[i]) {
      runLen++;
    }

    if (runLen >= 3) {
      result.push(0x80 | (runLen - 3));
      result.push(input[i]!);
      i += runLen;
    } else {
      const literalStart = i;
      let literalLen = 0;
      while (i < input.length && literalLen < maxLiteralSize) {
        // 后面将出现长重复段（>=3）时结束当前字面量段
        if (i + 2 < input.length && input[i] === input[i + 1] && input[i] === input[i + 2]) {
          break;
        }
        literalLen++;
        i++;
      }
      if (literalLen === 0) {
        // 理论上不会走到；保持与参考实现一致的单字节兜底
        result.push(0x00);
        result.push(input[i++]!);
      } else {
        result.push(literalLen - 1);
        for (let j = literalStart; j < literalStart + literalLen; j++) {
          result.push(input[j]!);
        }
      }
    }
  }

  return new Uint8Array(result);
}

/**
 * 先整段压缩，再按完整 RLE 码边界切块：每块自身都是合法的完整 RLE 流，
 * 尽量填满 maxChunkSize，且绝不从编码单元中间截断。
 */
export function rleCompressMTU(data: Uint8Array, maxChunkSize: number): Uint8Array[] {
  // 单个字面量码 = 1 control + literalLen <= maxChunkSize
  const maxLit = Math.min(maxChunkSize - 1, 128);
  const input = rleCompress(data, maxLit);
  const chunks: Uint8Array[] = [];
  let i = 0;
  let start = 0;

  while (i < input.length) {
    const control = input[i]!;
    const codeLen = (control & 0x80) !== 0 ? 2 : control + 2;
    if (i - start + codeLen > maxChunkSize && i > start) {
      chunks.push(input.slice(start, i));
      start = i;
    }
    i += codeLen;
  }

  if (i > start) chunks.push(input.slice(start, i));
  return chunks;
}

/**
 * 解码一段完整 RLE 流（或单个按码边界切出的块）。
 * 编码不完整时抛 RangeError。
 */
export function rleDecompress(src: Uint8Array): Uint8Array {
  const out: number[] = [];
  let pos = 0;
  while (pos < src.length) {
    const control = src[pos++]!;
    if ((control & 0x80) !== 0) {
      const count = (control & 0x7f) + 3;
      if (pos >= src.length) throw new RangeError('RLE 重复段缺少填充字节');
      const value = src[pos++]!;
      for (let i = 0; i < count; i++) out.push(value);
    } else {
      const count = control + 1;
      if (pos + count > src.length) throw new RangeError('RLE 字面量段被截断');
      for (let i = 0; i < count; i++) out.push(src[pos++]!);
    }
  }
  return new Uint8Array(out);
}
