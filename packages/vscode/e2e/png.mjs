// Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced) for screenshot comparison. No dependencies.
import zlib from 'node:zlib';

export function decodePng(buf) {
  let p = 8, w = 0, h = 0, ct = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error('unsupported PNG');
      ct = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0;
  if (!bpp) throw new Error(`unsupported color type ${ct}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * bpp, out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      cur[i] = v & 255;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      out[o] = cur[x * bpp]; out[o + 1] = cur[x * bpp + 1]; out[o + 2] = cur[x * bpp + 2]; out[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    [prev, cur] = [cur, prev];
  }
  return { width: w, height: h, data: out };
}

/** Count differing pixels between two PNG buffers. */
export function diffPng(a, b, { crop = false, maxW = Infinity, maxH = Infinity } = {}) {
  const A = decodePng(a), B = decodePng(b);
  const sameSize = A.width === B.width && A.height === B.height;
  if (!sameSize && !crop) return { sameSize, a: [A.width, A.height], b: [B.width, B.height] };
  const w = Math.min(A.width, B.width, maxW), h = Math.min(A.height, B.height, maxH);
  // the most common color of `a`: the editor's background
  const counts = new Map();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * A.width + x) * 4, c = (A.data[i] << 16) | (A.data[i + 1] << 8) | A.data[i + 2];
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let bg = 0, most = -1;
  for (const [c, n] of counts) if (n > most) { bg = c; most = n; }
  let diff = 0, maxDelta = 0, backgroundDiffering = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * A.width + x) * 4, j = (y * B.width + x) * 4;
    const d = Math.max(Math.abs(A.data[i] - B.data[j]), Math.abs(A.data[i + 1] - B.data[j + 1]), Math.abs(A.data[i + 2] - B.data[j + 2]));
    if (d) {
      diff++; if (d > maxDelta) maxDelta = d;
      if (((A.data[i] << 16) | (A.data[i + 1] << 8) | A.data[i + 2]) === bg) backgroundDiffering++;
    }
  }
  return { sameSize, compared: [w, h], pixels: w * h, differing: diff, maxDelta, background: `#${bg.toString(16).padStart(6, '0')}`, backgroundPixels: most, backgroundDiffering };
}
