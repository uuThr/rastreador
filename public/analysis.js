/* Análise do bruto .r4 — sem DOM, roda no navegador e no Node (testes).
 * Formato: cabeçalho "RUN4" + <BBBBI (versão, modo, taxa, bits, início unix)
 * e blocos de 409 bytes: uint32 ms + 45 amostras × 9 bytes (6 valores de 12 bits). */
(function (root) {
  'use strict';
  const BLK_N = 45, BLK_B = 4 + 45 * 9, HDR = 12;
  const ZONES = [
    { n: 'Parado',     max: 0.12, c: '#5b616b' },
    { n: 'Caminhando', max: 0.30, c: '#7aa2ff' },
    { n: 'Trote',      max: 0.60, c: '#39d0ff' },
    { n: 'Corrida',    max: 1.00, c: '#b8f23a' },
    { n: 'Pique',      max: 99,   c: '#ff5a4e' },
  ];
  const zoneOf = a => ZONES.findIndex(z => a < z.max);

  function hav(a, b) {
    const R = 6371000, r = Math.PI / 180;
    const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function gpsStats(pts) {
    const g = pts.filter(p => p.acc < 30);
    let d = 0; const cum = [0];
    for (let i = 1; i < g.length; i++) { d += hav(g[i - 1], g[i]); cum.push(d); }
    return { pts: g, dist: d, cum };
  }

  /* monta um .r4 a partir de blocos (Map índice → Uint8Array de 409 bytes) */
  function buildRaw(mode, start, blocks) {
    const idxs = [...blocks.keys()].sort((a, b) => a - b);
    const out = new Uint8Array(HDR + idxs.length * BLK_B);
    out.set([82, 85, 78, 52, 4, mode, 45, 12]);
    new DataView(out.buffer).setUint32(8, start, true);
    idxs.forEach((k, i) => out.set(blocks.get(k), HDR + i * BLK_B));
    return out.buffer;
  }

  /* junta vários .r4 da mesma atividade (Stick + ao vivo), sem repetir blocos.
   * O primeiro buffer define modo e início. */
  function mergeRaw(bufs) {
    const first = new DataView(bufs[0]);
    const m = new Map();
    for (const buf of bufs) {
      const n = Math.floor((buf.byteLength - HDR) / BLK_B), d = new DataView(buf);
      for (let i = 0; i < n; i++) {
        const k = Math.round(d.getUint32(HDR + i * BLK_B, true) / (BLK_N * 22));
        if (!m.has(k)) m.set(k, new Uint8Array(buf.slice(HDR + i * BLK_B, HDR + (i + 1) * BLK_B)));
      }
    }
    return buildRaw(first.getUint8(5), first.getUint32(8, true), m);
  }

  function rawHeader(buf) {
    if (!buf || buf.byteLength < HDR) return null;
    const dv = new DataView(buf);
    if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'RUN4') return null;
    return { version: dv.getUint8(4), mode: dv.getUint8(5), rate: dv.getUint8(6), bits: dv.getUint8(7), start: dv.getUint32(8, true) };
  }

  function analyze(buf, calib) {
    if (!(calib > 0)) calib = 1;
    const dv = new DataView(buf);
    if (buf.byteLength < HDR + BLK_B || !rawHeader(buf)) return null;
    const mode = dv.getUint8(5), start = dv.getUint32(8, true);
    const nB = Math.floor((buf.byteLength - HDR) / BLK_B);
    const u8 = new Uint8Array(buf);
    const sx = x => x & 0x800 ? x - 4096 : x;
    const N = nB * BLK_N, T = new Float64Array(N), A = new Float32Array(N * 3), G = new Float32Array(N * 3);
    let n = 0;
    for (let b = 0; b < nB; b++) {
      const o = HDR + b * BLK_B, tb = dv.getUint32(o, true);
      const tn = b + 1 < nB ? dv.getUint32(o + BLK_B, true) : tb + BLK_N * 22;
      const dt = (tn - tb) > 0 && (tn - tb) < BLK_N * 40 ? (tn - tb) / BLK_N : 22;
      for (let j = 0; j < BLK_N; j++) {
        const p = o + 4 + j * 9, v = [];
        for (let q = 0; q < 9; q += 3) { v.push(sx(u8[p + q] | ((u8[p + q + 1] & 15) << 8))); v.push(sx((u8[p + q + 1] >> 4) | (u8[p + q + 2] << 4))); }
        T[n] = (tb + j * dt) / 1000;
        A[n * 3] = v[0] / 128; A[n * 3 + 1] = v[1] / 128; A[n * 3 + 2] = v[2] / 128;
        G[n * 3] = v[3]; G[n * 3 + 1] = v[4]; G[n * 3 + 2] = v[5];
        n++;
      }
    }
    const dur = Math.max(1, Math.ceil(T[n - 1] || 0));
    const sec = Array.from({ length: dur }, () => ({ si: 0, sn: 0, amax: 0, strides: 0, dist: 0 }));
    let gx = 0, gy = 0, gz = 1;               // gravidade (passa-baixa)
    let load = 0, maxa = 0, strides = 0, distRaw = 0;
    let lastPk = -1, pk = 0, pkT = 0, above = false; const pkHist = [];  // passadas pelo giro da canela
    let ff = 0, jumps = 0, jRef = -9, kicks = 0, kRef = -9;
    const yawBuf = []; let dirs = 0, dRef = -9;
    for (let i = 0; i < n; i++) {
      const ax = A[i * 3], ay = A[i * 3 + 1], az = A[i * 3 + 2];
      const wx = G[i * 3], wy = G[i * 3 + 1], wz = G[i * 3 + 2];
      const mag = Math.hypot(ax, ay, az), wm = Math.hypot(wx, wy, wz), t = T[i];
      const s = sec[Math.min(dur - 1, Math.floor(t))];
      s.si += Math.abs(mag - 1); s.sn++; if (mag > s.amax) s.amax = mag; if (mag > maxa) maxa = mag;
      if (i) load += Math.hypot(ax - A[i * 3 - 3], ay - A[i * 3 - 2], az - A[i * 3 - 1]);
      gx = gx * 0.98 + ax * 0.02; gy = gy * 0.98 + ay * 0.02; gz = gz * 0.98 + az * 0.02;
      // passada: pico do giro > 150 °/s, ≥ 0,38 s entre picos, pico ≥ 55% da mediana recente
      if (wm > 150) { if (!above) { above = true; pk = 0; } if (wm > pk) { pk = wm; pkT = t; } }
      else if (above) {
        above = false;
        const ref = pkHist.length ? pkHist.slice().sort((x, y) => x - y)[pkHist.length >> 1] : 0;
        if (pkT - lastPk > 0.38 && pk > 0.55 * ref) {
          pkHist.push(pk); if (pkHist.length > 7) pkHist.shift();
          lastPk = pkT; strides++;
          const L = Math.max(0.8, Math.min(4.5, 0.5 + 0.0035 * pk));
          distRaw += L; const sp = sec[Math.min(dur - 1, Math.floor(pkT))]; sp.strides++; sp.dist += L;
        }
      }
      // salto: queda livre (|a|<0,4 g) por 170 ms ou mais
      if (mag < 0.4) ff++; else { if (ff >= 8 && t - jRef > 0.5) { jumps++; jRef = t; } ff = 0; }
      // chute/impacto forte
      if (mag > 6 && wm > 800 && t - kRef > 0.5) { kicks++; kRef = t; }
      // giro em torno da vertical (mudança de direção)
      const gn = Math.hypot(gx, gy, gz) || 1, yr = (wx * gx + wy * gy + wz * gz) / gn;
      yawBuf.push(yr * (i ? T[i] - T[i - 1] : 0.022)); if (yawBuf.length > 23) yawBuf.shift();
      if (t - dRef > 1) { const y = yawBuf.reduce((x, z) => x + z, 0); if (Math.abs(y) > 60 && s.sn && s.si / s.sn > 0.3) { dirs++; dRef = t; } }
    }
    sec.forEach(s => s.am = s.sn ? s.si / s.sn : 0);
    const zt = ZONES.map(() => 0);
    sec.forEach(s => zt[zoneOf(s.am)]++);
    const v = sec.map(s => s.dist * calib);
    let vmax = 0; for (let i = 2; i < v.length; i++) vmax = Math.max(vmax, (v[i] + v[i - 1] + v[i - 2]) / 3);
    const spr = []; let run = 0;
    sec.forEach((s, i) => { if (s.am >= 1.0) run++; else { if (run >= 2) spr.push({ end: i, len: run }); run = 0; } });
    if (run >= 2) spr.push({ end: sec.length, len: run });
    const gaps = []; for (let i = 1; i < spr.length; i++) gaps.push((spr[i].end - spr[i].len) - spr[i - 1].end);
    const half = Math.floor(sec.length / 2);
    const avg = arr => arr.length ? arr.reduce((x, s) => x + s.am, 0) / arr.length : 0;
    const i1 = avg(sec.slice(0, half)), i2 = avg(sec.slice(half));
    const sp1 = spr.filter(s => s.end <= half).length, sp2 = spr.length - sp1;
    const mov = sec.filter(s => s.am >= 0.3);
    return {
      mode, start, dur, samples: n, hz: n / dur, steps: strides * 2, strides, dist: distRaw * calib, distRaw,
      vmax: vmax * 3.6, maxa, load: load / 100,
      cad: mov.length ? Math.round(mov.reduce((x, s) => x + s.strides, 0) * 2 / (mov.length / 60)) : 0,
      zones: zt, sprints: spr.length, sprLong: spr.reduce((x, s) => Math.max(x, s.len), 0),
      sprAvg: spr.length ? spr.reduce((x, s) => x + s.len, 0) / spr.length : 0,
      recAvg: gaps.length ? gaps.reduce((x, y) => x + y, 0) / gaps.length : 0,
      dirs, jumps, kicks, fatigue: i1 ? (i2 - i1) / i1 * 100 : 0, sp1, sp2,
      series: sec.map(s => +s.am.toFixed(2)),
    };
  }

  /* anexa o trajeto GPS (pontos {t, lat, lon, acc}) à análise.
   * Devolve o fator GPS/estimativa da passada (ou null) — quem chama decide se recalibra. */
  function attachGps(a, track) {
    const g = gpsStats(track);
    if (g.dist < 100) return null;
    a.gps = { dist: g.dist, pts: g.pts.map(p => [+p.lat.toFixed(6), +p.lon.toFixed(6), Math.round(p.t)]) };
    const splits = []; let k = 1;
    for (let i = 1; i < g.pts.length; i++) {
      if (g.cum[i] >= k * 1000) {
        const prevT = splits.length ? splits[splits.length - 1].t : g.pts[0].t;
        splits.push({ km: k, sec: g.pts[i].t - prevT, t: g.pts[i].t }); k++;
      }
    }
    a.gps.splits = splits.map(s => s.sec);
    a.gps.pace = (g.pts[g.pts.length - 1].t - g.pts[0].t) / (g.dist / 1000);
    let f = null;
    if (a.distRaw > 200) {
      f = g.dist / a.distRaw;
      a.calibFactor = f;
      if (!(f > 0.5 && f < 2)) f = null;
    }
    a.dist = g.dist;
    return f;
  }

  /* reaplica o GPS já salvo (a.gps) a uma análise nova feita do bruto */
  function keepGps(a, oldA) {
    if (!oldA || !oldA.gps) return a;
    a.gps = oldA.gps;
    a.dist = oldA.gps.dist;
    if (oldA.calibFactor) a.calibFactor = oldA.calibFactor;
    return a;
  }

  const api = { BLK_N, BLK_B, HDR, ZONES, zoneOf, hav, gpsStats, buildRaw, mergeRaw, rawHeader, analyze, attachGps, keepGps };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Analysis = api;
})(typeof self !== 'undefined' ? self : this);
