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
