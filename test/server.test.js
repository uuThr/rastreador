const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server.js');

test('servidor: config.js, site e supabase-js', async () => {
  const app = createApp({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon-123', SUPABASE_SERVICE_ROLE_KEY: 'NAO-PODE-VAZAR' });
  const srv = app.listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const cfg = await fetch(base + '/config.js');
    assert.equal(cfg.status, 200);
    assert.match(cfg.headers.get('content-type'), /javascript/);
    assert.equal(cfg.headers.get('cache-control'), 'no-store');
    const body = await cfg.text();
    const win = {}; new Function('window', body)(win);
    assert.deepEqual(win.RASTREADOR_CONFIG, { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'anon-123' });
    assert.ok(!body.includes('NAO-PODE-VAZAR'));

    const idx = await fetch(base + '/');
    assert.equal(idx.status, 200);
    assert.match(await idx.text(), /<script src="app.js"><\/script>/);
    for (const f of ['app.js', 'analysis.js', 'cloud.js', 'store.js', 'ble.js', 'share.js', 'style.css', 'vendor/supabase.js']) {
      const r = await fetch(base + '/' + f); assert.equal(r.status, 200, f);
    }
    assert.equal((await fetch(base + '/healthz')).status, 200);
    assert.equal((await fetch(base + '/server.js')).status, 404);
  } finally { srv.close(); }
});

test('link de leitura: texto e json pela função do Supabase, sem trajeto do GPS', async () => {
  const A = require('../public/analysis.js');
  const TOK = 'a'.repeat(32), calls = [];
  const speed = Array(1083).fill(2.2);
  const metrics = A.derive({ ver: A.VER, mode: 1, start: 1, dur: 1083, dist: 2380, distRaw: 3365, steps: 2800, strides: 1400, cad: 161, maxa: 13.9, load: 724,
    series: speed.map(() => 0.5), speed, sv: [1, 2, 3, 4] });
  const rows = [
    { started_at: '2026-12-28T12:44:07Z', mode: 1, duration_s: 1083, distance_m: 2380, metrics, gps_dist: 1950, source: 'stick+ao vivo', weight_kg: 72.5, tz: 'America/Sao_Paulo' },
    { started_at: '2026-12-20T22:00:00Z', mode: 0, duration_s: 3600, distance_m: 5100, metrics: { dist: 5100, dur: 3600, passes: 14, shots: 3, sprints: 9 }, gps_dist: null, source: 'stick', weight_kg: 72.5, tz: 'America/Sao_Paulo' },
  ];
  const fakeFetch = async (url, opt) => {
    calls.push({ url, opt });
    const tok = JSON.parse(opt.body).p_token;
    return { ok: true, status: 200, json: async () => (tok === TOK ? rows : []) };
  };
  const app = createApp({ SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_ANON_KEY: 'anon-123', SUPABASE_SERVICE_ROLE_KEY: 'NAO-PODE' }, { fetch: fakeFetch });
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port;
  try {
    const r = await fetch(base + '/s/' + TOK);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/plain/);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const t = await r.text();
    assert.match(t, /28\/12\/2026.*09:44.*CORRIDA/);           // hora no fuso de quem gerou
    assert.match(t, /Distância: 2,38 km \(GPS do celular: 1,95 km\)/);
    assert.match(t, /Calorias \(estimado\): \d+ kcal/);
    assert.match(t, /FUTEBOL/); assert.match(t, /Passes \(estimado\): 14/);
    assert.match(t, /Linha do tempo/); assert.match(t, /atividade inteira: 18:03, média 7,9 km\/h/);
    assert.match(t, /Velocidade média a cada 10 s \(km\/h, do início ao fim\): 7,9 7,9/);
    assert.equal(calls[0].url, 'https://x.supabase.co/rest/v1/rpc/shared_activities');
    assert.equal(calls[0].opt.headers.apikey, 'anon-123');      // só a chave anon
    assert.ok(!JSON.stringify(calls).includes('NAO-PODE'));

    const j = await (await fetch(base + '/s/' + TOK + '.json')).json();
    assert.equal(j.atividades.length, 2);
    assert.equal(j.atividades[0].distancia_gps_celular_m, 1950);
    assert.equal(j.atividades[0].velocidade_a_cada_5s_kmh.length, 217);
    assert.equal(j.atividades[0].linha_do_tempo[0].tipo, 'atividade inteira');
    assert.ok(!/"pts"|"lat"|"lon"|"sv"|"speed"|"series"/.test(JSON.stringify(j)));

    assert.equal((await fetch(base + '/s/' + 'b'.repeat(32))).status, 404);   // chave errada ou revogada
    assert.equal((await fetch(base + '/s/curta')).status, 404);              // nem consulta o banco
    assert.equal(calls.length, 3);
  } finally { srv.close(); }
});
