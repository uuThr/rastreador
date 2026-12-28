const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../public/analysis.js');
const { makeR4, BLK_BYTES } = require('./r4.js');

const still = () => [0, 0, 1, 0, 0, 0];
// corrida: uma passada a cada 0,7 s com pico de 400 °/s no giro da canela
const STRIDE = 0.7, PEAK = 400;
const running = t => {
  const ph = (t % STRIDE) / STRIDE;
  const g = ph < 0.5 ? PEAK * Math.sin(Math.PI * ph / 0.5) : 0;
  return [1.6 * Math.sin(2 * Math.PI * t / (STRIDE / 2)), 0, 1, 0, g, 0];
};

test('formato: cabeçalho e tamanho', () => {
  const buf = makeR4({ seconds: 5, mode: 1, start: 123456, fn: still });
  assert.deepEqual(A.rawHeader(buf), { version: 4, mode: 1, rate: 45, bits: 12, start: 123456 });
  assert.equal(A.analyze(new ArrayBuffer(12)), null);
  const bad = new Uint8Array(buf.slice(0)); bad[0] = 88;
  assert.equal(A.analyze(bad.buffer), null);
  assert.equal(A.analyze(buf.slice(0, 12 + BLK_BYTES - 1)), null);
});

test('parado: 1 g, sem passadas, tudo na zona Parado', () => {
  const a = A.analyze(makeR4({ seconds: 30, fn: still }));
  assert.equal(a.mode, 0);
  assert.equal(a.strides, 0);
  assert.equal(a.dist, 0);
  assert.ok(Math.abs(a.maxa - 1) < 0.01, 'maxa ' + a.maxa);
  assert.equal(a.zones[0], a.dur);
  assert.equal(a.sprints, 0);
  assert.equal(a.jumps, 0);
  assert.equal(a.kicks, 0);
  assert.ok(Math.abs(a.hz - 45.45) < 1, 'hz ' + a.hz);
});

test('valores negativos de 12 bits decodificam certo', () => {
  const a = A.analyze(makeR4({ seconds: 3, fn: () => [-0.6, -0.8, 0, -100, 0, 0] }));
  assert.ok(Math.abs(a.maxa - 1) < 0.02, 'maxa ' + a.maxa);
  assert.equal(a.strides, 0);   // 100 °/s < limiar de 150
});

test('corrida: conta passadas, distância e calibração', () => {
  const secs = 60;
  const buf = makeR4({ seconds: secs, mode: 1, fn: running });
  const a = A.analyze(buf);
  const expected = Math.floor(secs / STRIDE);
  assert.ok(Math.abs(a.strides - expected) <= 2, 'passadas ' + a.strides + ' esperado ~' + expected);
  assert.equal(a.steps, a.strides * 2);
  const L = 0.5 + 0.0035 * PEAK;
  assert.ok(Math.abs(a.distRaw - a.strides * L) < a.strides * 0.05, 'distRaw ' + a.distRaw);
  assert.ok(a.cad > 150 && a.cad < 190, 'cadência ' + a.cad);
  const a2 = A.analyze(buf, 1.5);
  assert.ok(Math.abs(a2.dist - a.dist * 1.5) < 1e-6);
  assert.ok(Math.abs(a2.vmax - a.vmax * 1.5) < 0.1);
});

const fast = t => { const P = 0.45, ph = (t % P) / P; return [4 * Math.sin(2 * Math.PI * t / (P / 2)), 0, 1, 0, ph < 0.5 ? 900 * Math.sin(Math.PI * ph / 0.5) : 0, 0]; };

test('piques pela velocidade, saltos e chutes', () => {
  const fn = t => {
    if (t >= 10 && t < 16) return fast(t);                                              // pique de ~6 s
    if (t >= 25 && t < 29) return fast(t);                                              // pique de ~4 s
    if (t >= 40 && t < 40.3) return [0, 0, 0.1, 0, 0, 0];                               // queda livre 300 ms
    if (t >= 45 && t < 45.05) return [10, 0, 0, 0, 1500, 0];                            // chute parado (balanço da perna)
    return still();
  };
  const a = A.analyze(makeR4({ seconds: 60, fn }));
  assert.equal(a.sprints, 2, JSON.stringify(a.sprList));
  assert.ok(a.sprLong >= 4 && a.sprLong <= 7, 'mais longo ' + a.sprLong);
  assert.ok(a.recAvg >= 7 && a.recAvg <= 14, 'recuperação ' + a.recAvg);
  assert.equal(a.jumps, 1);
  assert.equal(a.kicks, 1);
  assert.equal(a.sp1, 2); assert.equal(a.sp2, 0);
  assert.ok(Math.abs(a.sprList[0].t - 10) <= 2 && Math.abs(a.sprList[1].t - 25) <= 2);
  assert.equal(a.ver, A.VER);
});

test('mergeRaw junta Stick + ao vivo sem duplicar blocos', () => {
  const full = makeR4({ seconds: 40, mode: 1, fn: running });
  const nB = (full.byteLength - 12) / BLK_BYTES;
  const head = full.slice(0, 12);
  const part = (from, to) => { const u = new Uint8Array(12 + (to - from) * BLK_BYTES); u.set(new Uint8Array(head)); u.set(new Uint8Array(full.slice(12 + from * BLK_BYTES, 12 + to * BLK_BYTES)), 12); return u.buffer; };
  const stick = part(0, Math.floor(nB * 0.6)), liveP = part(Math.floor(nB * 0.4), nB);
  const merged = A.mergeRaw([stick, liveP]);
  assert.equal(merged.byteLength, full.byteLength);
  assert.deepEqual(new Uint8Array(merged), new Uint8Array(full));
  assert.equal(A.analyze(merged).strides, A.analyze(full).strides);
});

test('GPS: anexa trajeto, parciais e devolve fator de calibração', () => {
  const a = A.analyze(makeR4({ seconds: 600, mode: 1, fn: running }));
  // 2,5 km em linha reta a 4 m/s, um ponto por segundo
  const track = []; const lat0 = -23.55, lon0 = -46.63, mPerDegLat = 111195;
  for (let i = 0; i <= 625; i++) track.push({ t: 1765800000 + i, lat: lat0 + 4 * i / mPerDegLat, lon: lon0, acc: 5 });
  const f = A.attachGps(a, track);
  assert.ok(Math.abs(a.gps.dist - 2500) < 5, 'dist ' + a.gps.dist);
  assert.equal(a.gps.splits.length, 2);
  assert.ok(Math.abs(a.gps.splits[0] - 250) <= 1);
  assert.ok(Math.abs(a.gps.pace - 250) < 1);
  assert.ok(Math.abs(f - a.gps.dist / a.distRaw) < 1e-9);
  assert.equal(a.calibFactor, f);
  const re = A.keepGps(A.analyze(makeR4({ seconds: 600, mode: 1, fn: running })), a);
  assert.equal(re.gps, a.gps);
  assert.equal(A.attachGps({ distRaw: 0 }, track.slice(0, 10)), null);
});

/* corrida em ritmo normal com balanços isolados no meio (um passe e um chute) */
const withTouches = t => {
  const base = running(t);
  const cyc = Math.floor(t / STRIDE), ph = (t % STRIDE) / STRIDE;
  const amp = cyc === 30 ? 1000 : cyc === 60 ? 1700 : 0;          // passe no ciclo 30, chute no 60
  if (amp && ph < 0.5) {
    base[4] = amp * Math.sin(Math.PI * ph / 0.5);
    if (ph > 0.2 && ph < 0.3) base[0] = cyc === 60 ? 9 : 4;          // impacto na bola
  }
  return base;
};

test('futebol: passes e chutes são balanços isolados com impacto', () => {
  const a = A.analyze(makeR4({ seconds: 60, fn: withTouches }));
  assert.equal(a.passes, 1, 'passes ' + a.passes);
  assert.equal(a.shots, 1, 'chutes ' + a.shots);
  assert.deepEqual(a.touches.map(x => x[1]), [0, 1]);
});

test('arrancada não vira passe: passadas fortes seguidas', () => {
  const fn = t => {
    if (t < 20) return running(t);
    return fast(t);                                                    // pique: passadas fortes e rápidas
  };
  const a = A.analyze(makeR4({ seconds: 30, fn }));
  assert.ok(a.passes + a.shots <= 1, 'toques falsos: ' + (a.passes + a.shots));
});

test('piques: metros e velocidade de cada um; descanso e tempos', () => {
  // futebol: 20 s parado, 6 s de pique rápido, 20 s parado
  const fn = t => {
    if (t >= 20 && t < 26) return fast(t);
    return still();
  };
  const a = A.analyze(makeR4({ seconds: 46, fn }));
  assert.equal(a.sprints, 1);
  const s0 = a.sprList[0];
  assert.ok(s0.t >= 19 && s0.t <= 23 && s0.dur >= 4 && s0.dur <= 7, JSON.stringify(s0));
  const L = 0.5 + 0.0035 * 900;   // 3,65 m por passada, uma a cada 0,45 s → ~8 m/s
  assert.ok(s0.dist > 25 && s0.dist < 55, 'metros ' + s0.dist);
  assert.ok(s0.vmax > 6 && s0.vmax < 10, 'vmax ' + s0.vmax);
  assert.ok(Math.abs(s0.vavg - s0.dist / s0.dur) < 0.01);
  assert.ok(a.restS >= 38, 'descanso ' + a.restS);
  assert.ok(a.vmax > 20, 'km/h máx ' + a.vmax);
  assert.ok(a.hsDist > 20, 'alta velocidade ' + a.hsDist);
  assert.ok(L > 0);
});

test('mesma regra nos dois modos; GPS fica só como referência', () => {
  const fn = t => (t >= 60 && t < 70) ? fast(t) : running(t);           // corrida a ~2,7 m/s com 10 s rápidos
  const fut = A.analyze(makeR4({ seconds: 120, mode: 0, start: 1765800000, fn }));
  const run = A.analyze(makeR4({ seconds: 120, mode: 1, start: 1765800000, fn }));
  for (const k of ['sprints', 'sprDist', 'vmax', 'vavg', 'hsDist', 'accels', 'restS', 'moveS', 'dist']) assert.deepEqual(run[k], fut[k], k);
  assert.equal(run.sprints, 1, JSON.stringify(run.sprList));
  assert.ok(Math.abs(run.sprList[0].t - 60) <= 1);
  assert.ok(run.moveS >= 115, 'em movimento ' + run.moveS);
  const dist0 = run.dist, v0 = run.vavg;
  const track = []; for (let i = 0; i <= 120; i++) track.push({ t: 1765800000 + i, lat: -23.55 + 3 * i / 111195, lon: -46.63, acc: 5 });
  const f = A.attachGps(run, track);
  assert.ok(Math.abs(run.gps.dist - 360) < 2, 'gps ' + run.gps.dist);
  assert.equal(run.dist, dist0);                    // distância continua sendo a do sensor
  assert.equal(run.vavg, v0);
  assert.ok(f > 0.5 && f < 2);                      // mas serve pra calibrar a passada
  const kept = A.keepGps(A.analyze(makeR4({ seconds: 120, mode: 1, start: 1765800000, fn })), run);
  assert.equal(kept.gps, run.gps); assert.equal(kept.dist, dist0);
});

test('parciais por km pela distância do sensor', () => {
  const a = A.analyze(makeR4({ seconds: 900, mode: 1, fn: running }));
  assert.equal(a.splits.length, Math.floor(a.dist / 1000));
  assert.ok(a.splits.every(x => Math.abs(x - 1000 / (a.dist / a.dur)) < 15), a.splits.join(','));
});

const { gait } = require('./gait.js');

test('passadas: um por ciclo do pé, em qualquer posição do Stick (sem contagem dupla)', () => {
  for (const [nome, o] of [['normal', {}], ['invertido', { axis: [0, -1, 0] }], ['inclinado', { axis: [1, 1, 0.3] }],
                           ['rápido', { T: 0.6, swing: 800 }], ['lento', { T: 0.9, swing: 350 }]]) {
    const T = o.T || 0.75, a = A.analyze(makeR4({ seconds: 120, mode: 1, fn: gait(o) }));
    const esperado = Math.floor(120 / T);
    assert.ok(Math.abs(a.strides - esperado) <= 2, nome + ': ' + a.strides + ' passadas, esperado ' + esperado);
    assert.ok(Math.abs(a.cad - 120 / T) <= 6, nome + ': cadência ' + a.cad);
  }
});

test('zonas por velocidade (faixas STATSports) e pace médio = duração ÷ distância', () => {
  const a = A.analyze(makeR4({ seconds: 120, mode: 1, fn: gait() }));
  assert.equal(A.ZONES.map(z => z.max).join(','), '7,14,19.8,25,999');
  assert.equal(a.zones.reduce((x, y) => x + y), a.dur);
  const kmhMedio = a.vavg, zonaMaisComum = a.zones.indexOf(Math.max(...a.zones));
  assert.equal(zonaMaisComum, A.zoneOf(kmhMedio), 'zona ' + zonaMaisComum + ' a ' + kmhMedio.toFixed(1) + ' km/h');
  assert.ok(Math.abs(a.vavg - a.dist / a.dur * 3.6) < 1e-9);
  assert.equal(a.zones[4], 0);   // trote não vira sprint
});

test('calorias: proporcional ao peso, cresce com a velocidade e com arrancadas', () => {
  const A = require('../public/analysis.js');
  const run = { speed: Array(1200).fill(152 / 60) };              // 20 min a ~9,1 km/h
  const k75 = A.kcal(run, 75), k60 = A.kcal(run, 60);
  assert.ok(k75 > 220 && k75 < 290, 'corrida 20 min 75 kg: ' + k75);
  assert.ok(Math.abs(k60 / k75 - 0.8) < 0.01);
  assert.ok(A.kcal({ speed: Array(1200).fill(3.5) }, 75) > k75);  // mais rápido gasta mais
  const steady = { speed: Array(600).fill(3) }, burst = { speed: Array.from({ length: 600 }, (_, i) => i % 20 < 10 ? 1.5 : 4.5) };
  assert.ok(A.kcal(burst, 75) > A.kcal(steady, 75));              // mesma média, com arrancadas
  assert.equal(A.kcal(run, 0), null);                             // sem peso, sem número
  assert.equal(A.kcal({}, 75), null);
});

test('piques pelo esforço: 6 tiros de ~30 s de amador contam; corrida constante não', () => {
  const A = require('../public/analysis.js');
  const mk = speed => A.derive({ mode: 1, dur: speed.length, dist: speed.reduce((x, v) => x + v, 0), series: speed.map(v => v > 0.3 ? 0.5 : 0.05), speed });
  // 6 min trotando a ~10 km/h, depois 6 tiros (25–30 s a 15–17 km/h) com 90 s andando entre eles
  const sp = Array(360).fill(2.8);
  [28, 30, 25, 27, 30, 26].forEach((d, k) => {
    for (let i = 0; i < 5; i++) sp.push(1.3 + (i + 1) * 0.55);                // arrancada de amador: ~5 s até o topo
    for (let i = 0; i < d; i++) sp.push(4.2 + 0.4 * Math.sin(i / 3) + k * 0.05);
    for (let i = 0; i < 90; i++) sp.push(1.3);
  });
  const a = mk(sp);
  assert.equal(a.sprints, 6, 'tiros: ' + JSON.stringify(a.sprList.map(s => s.dur)));
  a.sprList.forEach(s => assert.ok(s.dur >= 24 && s.dur <= 34, 'duração ' + s.dur));
  assert.equal(a.accels, 6, 'acelerações ' + a.accels);                        // uma por tiro
  assert.equal(mk(Array(1200).fill(3.6)).sprints, 0);                         // 13 km/h constante: sem pique
  assert.equal(mk(Array(1200).fill(2.5).map((v, i) => v + 0.3 * Math.sin(i / 7))).sprints, 0);  // trote oscilando
  // futebol: arrancadas curtas (4 s) saindo do trote contam
  const f = []; for (let k = 0; k < 10; k++) { for (let i = 0; i < 50; i++) f.push(2.2); for (let i = 0; i < 4; i++) f.push(4.6); }
  assert.equal(mk(f).sprints, 10);
});

test('acelerações passada a passada: arrancada saindo do trote conta; passada errada e trote não', () => {
  const A = require('../public/analysis.js');
  const st = []; let t = 0;
  const run = (n, per, L) => { for (let i = 0; i < n; i++) { t += per; st.push([t, L]); } };
  run(80, 0.75, 1.65);                                   // trote ~8 km/h
  for (let k = 0; k < 6; k++) {
    run(2, 0.65, 2.1); run(30, 0.6, 2.3);                // arrancada: 2 passadas até ~13 km/h, mantém
    run(120, 0.75, 1.65);                                // volta pro trote
  }
  run(3, 0.75, 1.65); t += 0.25; st.push([t, 1.65]); run(60, 0.75, 1.65);   // passada detectada errada (período curto)
  const sv = A.strideSpeeds(st, 1);
  const a = A.derive({ mode: 1, dur: Math.ceil(t), dist: 1, series: [], speed: [], sv });
  assert.equal(a.accels, 6, JSON.stringify(a.accList));
  const steady = []; t = 0; for (let i = 0; i < 1500; i++) { t += 0.7 + 0.1 * (i % 2); steady.push([t, 1.6 + 0.15 * Math.sin(i)]); }
  assert.equal(A.derive({ mode: 1, dur: Math.ceil(t), dist: 1, series: [], speed: [], sv: A.strideSpeeds(steady, 1) }).accels, 0);
});
