/* Análise do bruto .r4 — sem DOM, roda no navegador e no Node (testes).
 * Formato: cabeçalho "RUN4" + <BBBBI (versão, modo, taxa, bits, início unix)
 * e blocos de 409 bytes: uint32 ms + 45 amostras × 9 bytes (6 valores de 12 bits). */
(function (root) {
  'use strict';
  const BLK_N = 45, BLK_B = 4 + 45 * 9, HDR = 12;
  const VER = 7;                       // versão da análise: registros antigos são reprocessados
  const SWING_ON = 120, SWING_OFF = 40, STRIDE_MIN_S = 0.4;   // balanço: entra > 120 °/s, sai < 40 °/s
  // toque na bola (tornozelo): balanço ≥ 700 °/s, ≥ 1,5× as passadas recentes e impacto ≥ 3 g
  const TOUCH_GYRO = 700, TOUCH_REL = 1.5, TOUCH_G = 3;
  const SHOT_GYRO = 1300, SHOT_G = 8;  // acima disso é chute; abaixo, passe
  /* pique (futebol e corrida), pelo esforço e não por um número de profissional:
   * arranca quando passa de 12 km/h E fica ≥ 1,4× mais rápido que o normal dos 30 s anteriores;
   * segue enquanto ficar acima de ~10 km/h e de 1,2× aquele normal; vale se durar ≥ 3 s. */
  const PIQ_MIN = 12 / 3.6, PIQ_REL = 1.4, PIQ_KEEP = 1.2, PIQ_MIN_S = 3, PIQ_BASE_S = 30;
  const SPRINT_V = PIQ_MIN;
  const HSR = 5.5;                     // alta velocidade: ≥ 19,8 km/h
  const REST_I = 0.12, WALK_V = 7 / 3.6;   // parado: quase sem movimento; caminhada: < 7 km/h
  // zonas por velocidade (km/h), nas faixas usadas pela STATSports
  const ZONES = [
    { n: 'Caminhada',        max: 7,    c: '#7aa2ff' },
    { n: 'Trote',            max: 14,   c: '#39d0ff' },
    { n: 'Corrida',          max: 19.8, c: '#b8f23a' },
    { n: 'Alta intensidade', max: 25,   c: '#ffb02e' },
    { n: 'Sprint',           max: 999,  c: '#ff5a4e' },
  ];
  const zoneOf = kmh => ZONES.findIndex(z => kmh < z.max);   // recebe km/h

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
    const [ux, uy, uz] = swingAxis(G, n);   // eixo em que a canela balança pra frente
    const dur = Math.max(1, Math.ceil(T[n - 1] || 0));
    const sec = Array.from({ length: dur }, () => ({ si: 0, sn: 0, amax: 0, strides: 0, dist: 0 }));
    let gx = 0, gy = 0, gz = 1;               // gravidade (passa-baixa)
    let load = 0, maxa = 0, strides = 0, distRaw = 0;
    let lastPk = -1, pk = 0, pkT = 0, pkMag = 0, above = false; const pkHist = [], st = [];  // passadas pelo giro da canela; st: [t, comprimento]
    let ff = 0, jumps = 0, jRef = -9; const swings = [];   // todo balanço da perna: [t, pico °/s, maior |a|]
    const yawBuf = []; let dirs = 0, dRef = -9;
    for (let i = 0; i < n; i++) {
      const ax = A[i * 3], ay = A[i * 3 + 1], az = A[i * 3 + 2];
      const wx = G[i * 3], wy = G[i * 3 + 1], wz = G[i * 3 + 2];
      const mag = Math.hypot(ax, ay, az), wm = Math.hypot(wx, wy, wz), t = T[i];
      const s = sec[Math.min(dur - 1, Math.floor(t))];
      s.si += Math.abs(mag - 1); s.sn++; if (mag > s.amax) s.amax = mag; if (mag > maxa) maxa = mag;
      if (i) load += Math.hypot(ax - A[i * 3 - 3], ay - A[i * 3 - 2], az - A[i * 3 - 1]);
      gx = gx * 0.98 + ax * 0.02; gy = gy * 0.98 + ay * 0.02; gz = gz * 0.98 + az * 0.02;
      // passada: um pico do balanço pra frente por ciclo daquele pé (giro no eixo do balanço, com sinal).
      // Os picos de giro pra trás (saída do pé e fim do balanço) não contam — eram eles que dobravam a contagem.
      const pr = wx * ux + wy * uy + wz * uz;
      if (pr > SWING_ON) { if (!above) { above = true; pk = 0; pkMag = 0; } if (pr > pk) { pk = pr; pkT = t; } if (mag > pkMag) pkMag = mag; }
      else if (above && pr < SWING_OFF) {
        above = false;
        while (pkHist.length && pkT - pkHist[0][0] > 4) pkHist.shift();   // referência: só os últimos 4 s
        const ref = median(pkHist.map(h => h[1]));
        swings.push([pkT, pk, pkMag]);
        if (pkT - lastPk > STRIDE_MIN_S && pk > 0.5 * ref) {
          pkHist.push([pkT, pk]); if (pkHist.length > 7) pkHist.shift();
          lastPk = pkT; strides++;
          const L = Math.max(0.8, Math.min(4.5, 0.5 + 0.0035 * pk));
          distRaw += L; const sp = sec[Math.min(dur - 1, Math.floor(pkT))]; sp.strides++; sp.dist += L; st.push([pkT, L]);
        }
      }
      // salto: queda livre (|a|<0,4 g) por 170 ms ou mais
      if (mag < 0.4) ff++; else { if (ff >= 8 && t - jRef > 0.5) { jumps++; jRef = t; } ff = 0; }
      // giro em torno da vertical (mudança de direção)
      const gn = Math.hypot(gx, gy, gz) || 1, yr = (wx * gx + wy * gy + wz * gz) / gn;
      yawBuf.push(yr * (i ? T[i] - T[i - 1] : 0.022)); if (yawBuf.length > 23) yawBuf.shift();
      if (t - dRef > 1) { const y = yawBuf.reduce((x, z) => x + z, 0); if (Math.abs(y) > 60 && s.sn && s.si / s.sn > 0.3) { dirs++; dRef = t; } }
    }
    // toque na bola: balanço bem mais forte que os anteriores, com impacto, e isolado
    // (as passadas seguintes não continuam fortes — senão é só uma arrancada)
    let shots = 0, passes = 0, tRef = -9; const touchList = [];
    for (let k = 0; k < swings.length; k++) {
      const [t, p, m] = swings[k];
      const ref = median(swings.slice(Math.max(0, k - 7), k).filter(w => t - w[0] <= 4).map(w => w[1]));   // só os últimos 4 s
      if (p < TOUCH_GYRO || (ref && p < TOUCH_REL * ref) || m < TOUCH_G || t - tRef <= 0.5) continue;
      let isolated = true;
      for (let q = k + 1; q < swings.length && swings[q][0] - t <= 1.5; q++) if (swings[q][1] >= 0.7 * p) { isolated = false; break; }
      if (!isolated) continue;
      const shot = p >= SHOT_GYRO || m >= SHOT_G;
      if (shot) shots++; else passes++;
      tRef = t; touchList.push([Math.round(t), shot ? 1 : 0]);
    }
    sec.forEach(s => s.am = s.sn ? s.si / s.sn : 0);
    const half = Math.floor(sec.length / 2);
    const avg = arr => arr.length ? arr.reduce((x, s) => x + s.am, 0) / arr.length : 0;
    const i1 = avg(sec.slice(0, half)), i2 = avg(sec.slice(half));
    const spdRaw = smooth3(sec.map(s => s.dist * calib));
    const mov = sec.filter((s, i) => spdRaw[i] >= 1.0);                 // segundos em movimento (≥ 3,6 km/h)
    const a = {
      ver: VER, mode, start, dur, samples: n, hz: n / dur, steps: strides * 2, strides, dist: distRaw * calib, distRaw,
      maxa, load: load / 100,
      cad: mov.length ? Math.round(mov.reduce((x, s) => x + s.strides, 0) * 2 / (mov.length / 60)) : 0,
      dirs, jumps, shots, passes, kicks: shots, touches: touchList,
      fatigue: i1 ? (i2 - i1) / i1 * 100 : 0,
      series: sec.map(s => +s.am.toFixed(2)),
      speed: spdRaw.map(v => +v.toFixed(2)),   // m/s por segundo (passadas)
      // velocidade de cada passada, sem suavizar (pra acelerações): [t·10, v·100, t·10, v·100, …]
      sv: strideSpeeds(st, calib),
    };
    return derive(a);
  }

  /* direção principal do giro (onde a canela mais gira = balanço da perna), com o sinal escolhido
   * pra que o balanço pra frente (o maior pico) seja positivo. Funciona com o Stick em qualquer posição. */
  function swingAxis(G, n) {
    if (n < 45) return [0, 1, 0];
    let c00 = 0, c01 = 0, c02 = 0, c11 = 0, c12 = 0, c22 = 0;
    for (let i = 0; i < n; i++) {
      const x = G[i * 3], y = G[i * 3 + 1], z = G[i * 3 + 2];
      c00 += x * x; c01 += x * y; c02 += x * z; c11 += y * y; c12 += y * z; c22 += z * z;
    }
    if (c00 + c11 + c22 < 1e-6) return [0, 1, 0];
    let v = [c00 >= c11 && c00 >= c22 ? 1 : 0.1, c11 > c00 && c11 >= c22 ? 1 : 0.1, c22 > c00 && c22 > c11 ? 1 : 0.1];
    for (let k = 0; k < 40; k++) {
      const w = [c00 * v[0] + c01 * v[1] + c02 * v[2], c01 * v[0] + c11 * v[1] + c12 * v[2], c02 * v[0] + c12 * v[1] + c22 * v[2]];
      const m = Math.hypot(...w) || 1; v = w.map(x => x / m);
    }
    const p = new Float32Array(n);
    for (let i = 0; i < n; i++) p[i] = G[i * 3] * v[0] + G[i * 3 + 1] * v[1] + G[i * 3 + 2] * v[2];
    p.sort();
    const hi = p[Math.min(n - 1, Math.floor(n * 0.995))], lo = -p[Math.floor(n * 0.005)];
    return lo > hi ? v.map(x => -x) : v;
  }

  const smooth3 = v => v.map((x, i) => {
    let s = 0, k = 0;
    for (let j = i - 1; j <= i + 1; j++) if (j >= 0 && j < v.length) { s += v[j]; k++; }
    return s / k;
  });
  const median = arr => { if (!arr.length) return 0; const b = arr.slice().sort((x, y) => x - y); return b[b.length >> 1]; };

  /* trechos [início, fim) em que cond(i) vale por pelo menos minLen segundos */
  function segments(n, cond, minLen) {
    const out = []; let s0 = -1;
    for (let i = 0; i <= n; i++) {
      if (i < n && cond(i)) { if (s0 < 0) s0 = i; }
      else if (s0 >= 0) { if (i - s0 >= minLen) out.push([s0, i]); s0 = -1; }
    }
    return out;
  }

  /* velocidade passada a passada: comprimento ÷ tempo desde a passada anterior do mesmo pé.
   * Depois de uma pausa (> 2 s) a passada não tem velocidade definida e entra como 0. */
  function strideSpeeds(st, calib) {
    const out = [];
    for (let k = 0; k < st.length; k++) {
      const dt = k ? st[k][0] - st[k - 1][0] : 0;
      const v = dt > 0.4 && dt < 2 ? st[k][1] * calib / dt : 0;
      out.push(Math.round(st[k][0] * 10), Math.round(v * 100));
    }
    return out;
  }
  /* desempacota sv e suaviza em 2 passadas (cada passada sozinha é ruidosa) */
  function unpackSv(sv) {
    const t = [], v = [];
    for (let i = 0; i + 1 < sv.length; i += 2) { t.push(sv[i] / 10); v.push(sv[i + 1] / 100); }
    return { t, v: v.map((x, k) => k && v[k - 1] && x ? (x + v[k - 1]) / 2 : x) };
  }
  /* aceleração = arrancada: em até ACC_WIN s ganha ≥ ACC_GAIN m/s e fica ≥ ACC_REL× mais rápido,
   * chegando a ≥ ACC_MINV, e as 2 passadas seguintes continuam rápidas (não é uma passada errada).
   * Calibrado num treino real de 6 tiros saindo do trote: a arrancada leva ~2 passadas (1,5 s)
   * de 8 pra 12–13 km/h; o trote em si varia ±1 km/h entre passadas. Uma por arrancada (espera 6 s). */
  const ACC_GAIN = 1.0, ACC_REL = 1.3, ACC_WIN = 2, ACC_MINV = 2.8, ACC_GAP = 6;
  function strideAccels(S) {
    const out = []; let last = -99;
    for (let k = 1; k + 2 < S.t.length; k++) {
      if (S.v[k] < ACC_MINV || S.t[k] - last <= ACC_GAP) continue;
      let lo = Infinity;
      for (let j = k - 1; j >= 0 && S.t[k] - S.t[j] <= ACC_WIN; j--) lo = Math.min(lo, S.v[j]);
      if (lo === Infinity) lo = 0;                       // saiu do parado (passada anterior longe)
      if (S.v[k] - lo >= ACC_GAIN && S.v[k] >= ACC_REL * lo && Math.min(S.v[k + 1], S.v[k + 2]) >= lo + 0.7 * ACC_GAIN) {
        out.push(+S.t[k].toFixed(1)); last = S.t[k];
      }
    }
    return out;
  }

  /* tudo que sai das séries por segundo (intensidade e velocidade). Roda de novo quando chega o GPS. */
  function derive(a) {
    const ser = a.series || [], spd = a.speed || [], n = Math.min(ser.length, spd.length) || ser.length;
    const sp = i => spd[i] || 0;
    // piques: mesma regra nos dois modos, pela velocidade do sensor
    const base = i => {                                   // velocidade "normal" antes de i (mediana)
      const w = []; for (let j = Math.max(0, i - PIQ_BASE_S); j < i - 4; j++) w.push(sp(j));
      return w.length >= 5 ? w.sort((x, y) => x - y)[w.length >> 1] : null;   // sem histórico ainda: não decide
    };
    const segs = [];
    for (let i = 0; i < n; i++) {
      const b0 = base(i);
      if (b0 == null || sp(i) < Math.max(PIQ_MIN, PIQ_REL * b0)) continue;
      const keep = Math.max(PIQ_MIN * 0.85, PIQ_KEEP * b0);
      let e = i; while (e < n && sp(e) >= keep) e++;
      if (e - i >= PIQ_MIN_S) segs.push([i, e]);
      i = e;
    }
    const list = segs.map(([s0, e]) => {
      let d = 0, vm = 0; for (let i = s0; i < e; i++) { d += sp(i); vm = Math.max(vm, sp(i)); }
      return { t: s0, dur: e - s0, dist: +d.toFixed(1), vavg: +(d / (e - s0)).toFixed(2), vmax: +vm.toFixed(2) };
    });
    if (a.sv && a.sv.length) {
      // tempo até o topo, passada a passada: da última passada no ritmo de antes (mediana de 3–10 s antes)
      // até chegar a 95% da velocidade de cruzeiro do pique (mediana das passadas dentro dele)
      const S = unpackSv(a.sv);
      list.forEach(p => {
        const s0 = p.t, e = p.t + p.dur, pre = [], ins = [];
        S.t.forEach((t, j) => { if (t >= s0 - 10 && t < s0 - 3) pre.push(S.v[j]); if (t >= s0 && t < e) ins.push(S.v[j]); });
        if (!ins.length) return;
        const base = pre.length ? median(pre) : 0, cruise = median(ins);
        let st = -1;
        for (let j = 0; j < S.t.length && S.t[j] < s0 + 2; j++) if (S.t[j] >= s0 - 8 && S.v[j] <= base + 0.5) st = j;
        if (st < 0) return;
        const hit = S.t.findIndex((t, j) => j > st && S.v[j] >= 0.95 * cruise);
        if (hit >= 0) p.ramp = +(S.t[hit] - S.t[st]).toFixed(1);
      });
    }
    a.sprList = list;
    a.sprints = list.length;
    a.sprLong = list.reduce((x, s) => Math.max(x, s.dur), 0);
    a.sprAvg = list.length ? list.reduce((x, s) => x + s.dur, 0) / list.length : 0;
    a.sprDist = list.reduce((x, s) => x + s.dist, 0);
    const gaps = []; for (let i = 1; i < list.length; i++) gaps.push(list[i].t - (list[i - 1].t + list[i - 1].dur));
    a.recAvg = gaps.length ? gaps.reduce((x, y) => x + y, 0) / gaps.length : 0;
    const half = Math.floor((a.dur || n) / 2);
    a.sp1 = list.filter(s => s.t + s.dur <= half).length; a.sp2 = list.length - a.sp1;
    // tempos
    a.restS = ser.filter(v => v < REST_I).length;                                // parado
    a.walkS = ser.filter((v, i) => v >= REST_I && sp(i) < WALK_V).length;        // andando, abaixo de 7 km/h
    a.moveS = spd.filter(v => v >= 1.0).length;                                  // em movimento (≥ 3,6 km/h)
    // zonas por velocidade: segundos em cada faixa
    a.zones = ZONES.map(() => 0);
    for (let i = 0; i < n; i++) a.zones[zoneOf(sp(i) * 3.6)]++;
    // velocidades
    a.vmax = Math.max(0, ...spd) * 3.6;
    const dSum = spd.reduce((x, v) => x + v, 0);
    a.vavg = a.dur ? (a.dist || dSum) / a.dur * 3.6 : 0;
    a.vmove = a.moveS ? (a.dist || dSum) / a.moveS * 3.6 : 0;
    a.hsDist = spd.reduce((x, v) => x + (v >= HSR ? v : 0), 0);                  // m acima de 19,8 km/h
    a.mpm = a.dur ? (a.dist || dSum) / (a.dur / 60) : 0;                         // metros por minuto
    // acelerações: passada a passada quando há (análise nova); senão pela velocidade por segundo.
    if (a.sv && a.sv.length) { a.accList = strideAccels(unpackSv(a.sv)); a.accels = a.accList.length; }
    else a.accels = accelsPerSecond();
    function accelsPerSecond() {
    // ganho ≥ 2 m/s (7,2 km/h) em até 5 s — amador leva uns 4–5 s pra chegar no topo,
    // e a velocidade já vem suavizada em 3 s. Uma por arrancada (espera 6 s pra contar outra).
    let acc = 0, aRef = -99;
    for (let i = 1; i < spd.length; i++) {
      let lo = Infinity; for (let j = Math.max(0, i - 5); j < i; j++) lo = Math.min(lo, sp(j));
      if (sp(i) - lo >= 2 && i - aRef > 6) { acc++; aRef = i; }
    }
    return acc;
    }
    // parciais por km, pela distância do sensor
    const splits = []; let cum = 0, k = 1, last = 0;
    for (let i = 0; i < spd.length; i++) { cum += sp(i); if (cum >= k * 1000) { splits.push(i + 1 - last); last = i + 1; k++; } }
    a.splits = splits;
    return a;
  }

  /* anexa o trajeto GPS (pontos {t, lat, lon, acc}) à análise, só como referência:
   * distância e velocidade continuam vindo do sensor, pra comparar sempre a mesma coisa.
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
    return f;
  }

  /* reaplica o GPS já salvo (a.gps) a uma análise nova feita do bruto */
  function keepGps(a, oldA) {
    if (!oldA || !oldA.gps) return a;
    a.gps = oldA.gps;
    if (a.gps.dist && a.distRaw > 200) a.calibFactor = a.gps.dist / a.distRaw;   // refeito com a contagem atual
    else if (oldA.calibFactor) a.calibFactor = oldA.calibFactor;
    return a;
  }

  /* Calorias estimadas (kcal) a partir da velocidade de cada segundo e do peso.
   * Base: equações do ACSM (andando: VO2 = 0,1·v + 3,5; correndo: 0,2·v + 3,5, em ml/kg/min com v em m/min;
   * parado ≈ 1,3 MET), 1 L de O2 ≈ 5 kcal. Mais o custo extra das arrancadas pelo modelo de
   * "inclinação equivalente" de di Prampero (acelerar custa como subir uma rampa) — pesa no futebol. */
  const WALK_RUN = 2.1;                                  // m/s (~7,5 km/h): troca de andar pra correr
  function ecPrampero(es) { return (155.4 * es ** 5 - 30.4 * es ** 4 - 43.3 * es ** 3 + 46.3 * es ** 2 + 19.5 * es + 3.6) * Math.sqrt(es * es + 1); }
  function kcal(a, kg) {
    const sp = a && a.speed;
    if (!(kg > 0) || !sp || !sp.length) return null;
    let tot = 0;
    for (let i = 0; i < sp.length; i++) {
      const v = sp[i] || 0, vm = v * 60;
      const vo2 = v < 0.3 ? 4.5 : v < WALK_RUN ? 0.1 * vm + 3.5 : 0.2 * vm + 3.5;
      tot += vo2 * kg / 1000 * 5 / 60;                   // kcal neste segundo
      const acc = i ? v - (sp[i - 1] || 0) : 0;
      if (acc > 0.1 && v > 0.5) tot += (ecPrampero(Math.min(acc, 6) / 9.81) - 3.6) * v * kg / 4184;
    }
    return Math.round(tot);
  }

  const api = { strideSpeeds, unpackSv, kcal, VER, SPRINT_V, HSR, derive, BLK_N, BLK_B, HDR, ZONES, zoneOf, hav, gpsStats, buildRaw, mergeRaw, rawHeader, analyze, attachGps, keepGps };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Analysis = api;
})(typeof self !== 'undefined' ? self : this);
