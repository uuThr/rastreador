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
  assert.ok(Math.abs(a2.vmax - a.vmax * 1.5) < 1e-6);
});

test('piques, saltos e chutes', () => {
  const fn = t => {
    if (t >= 10 && t < 15) return [4 * Math.sin(2 * Math.PI * 3 * t), 0, 1, 0, 0, 0];   // pique de 5 s
    if (t >= 25 && t < 28) return [4 * Math.sin(2 * Math.PI * 3 * t), 0, 1, 0, 0, 0];   // pique de 3 s
    if (t >= 40 && t < 40.3) return [0, 0, 0.1, 0, 0, 0];                               // queda livre 300 ms
    if (t >= 45 && t < 45.03) return [10, 0, 0, 1000, 0, 0];                            // chute
    return still();
  };
  const a = A.analyze(makeR4({ seconds: 60, fn }));
  assert.equal(a.sprints, 2);
  assert.ok(a.sprLong >= 4 && a.sprLong <= 6, 'mais longo ' + a.sprLong);
  assert.ok(a.recAvg >= 9 && a.recAvg <= 11, 'recuperação ' + a.recAvg);
  assert.equal(a.jumps, 1);
  assert.equal(a.kicks, 1);
  assert.equal(a.sp1, 2); assert.equal(a.sp2, 0);
  assert.equal(a.zones[4], a.zones.reduce((x, y) => x + y) - a.zones.slice(0, 4).reduce((x, y) => x + y));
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
  assert.equal(a.dist, a.gps.dist);
  assert.equal(a.gps.splits.length, 2);
  assert.ok(Math.abs(a.gps.splits[0] - 250) <= 1);
  assert.ok(Math.abs(a.gps.pace - 250) < 1);
  assert.ok(Math.abs(f - a.gps.dist / a.distRaw) < 1e-9);
  assert.equal(a.calibFactor, f);
  const re = A.keepGps(A.analyze(makeR4({ seconds: 600, mode: 1, fn: running })), a);
  assert.equal(re.dist, a.gps.dist);
  assert.equal(A.attachGps({ distRaw: 0 }, track.slice(0, 10)), null);
});
