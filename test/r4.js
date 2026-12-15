// Gera arquivos .r4 sintéticos com o mesmo empacotamento do firmware (12 bits, 9 bytes/amostra).
const PERIOD = 22, BLK = 45, BLK_BYTES = 4 + BLK * 9;

function s12(v) {
  v = Math.trunc(v);
  if (v > 2047) v = 2047; else if (v < -2047) v = -2047;
  return v & 0xFFF;
}
function pack(ax, ay, az, gx, gy, gz) {
  const a0 = s12(ax * 128), a1 = s12(ay * 128), a2 = s12(az * 128);
  const g0 = s12(gx), g1 = s12(gy), g2 = s12(gz);
  return [a0 & 0xFF, (a0 >> 8) | ((a1 & 0xF) << 4), a1 >> 4,
          a2 & 0xFF, (a2 >> 8) | ((g0 & 0xF) << 4), g0 >> 4,
          g1 & 0xFF, (g1 >> 8) | ((g2 & 0xF) << 4), g2 >> 4];
}

/* fn(t em s) → [ax, ay, az (g), gx, gy, gz (°/s)]; devolve ArrayBuffer .r4 */
function makeR4({ seconds, mode = 0, start = 1765800000, fn, period = PERIOD }) {
  const n = Math.ceil(seconds * 1000 / period / BLK) * BLK;
  const nB = n / BLK;
  const out = new Uint8Array(12 + nB * BLK_BYTES);
  out.set([82, 85, 78, 52, 4, mode, Math.round(1000 / period), 12]);
  new DataView(out.buffer).setUint32(8, start, true);
  for (let b = 0; b < nB; b++) {
    const o = 12 + b * BLK_BYTES;
    new DataView(out.buffer).setUint32(o, b * BLK * period, true);
    for (let j = 0; j < BLK; j++) {
      const t = (b * BLK + j) * period / 1000;
      out.set(pack(...fn(t)), o + 4 + j * 9);
    }
  }
  return out.buffer;
}

module.exports = { makeR4, pack, BLK, BLK_BYTES, PERIOD };
