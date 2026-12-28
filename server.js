// Servidor do Rastreador: só entrega o site estático (public/) e um /config.js
// com a URL e a chave ANON do Supabase vindas das variáveis do Railway.
// Nunca coloque a chave service_role aqui: tudo que sai deste arquivo vai pro navegador.
// /s/<chave> é o link de leitura: lê pela função shared_activities() do Supabase, com a chave ANON.
const path = require('path');
const express = require('express');
const report = require('./lib/report.js');

function createApp(env = process.env, deps = {}) {
  const fetchFn = deps.fetch || fetch;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });

  app.get('/config.js', (req, res) => {
    const cfg = {
      supabaseUrl: (env.SUPABASE_URL || '').trim(),
      supabaseAnonKey: (env.SUPABASE_ANON_KEY || '').trim(),
    };
    res.type('application/javascript');
    res.set('Cache-Control', 'no-store');
    res.send('window.RASTREADOR_CONFIG = ' + JSON.stringify(cfg) + ';\n');
  });

  app.get('/vendor/supabase.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(require.resolve('@supabase/supabase-js/dist/umd/supabase.js'));
  });

  app.get('/healthz', (req, res) => res.type('text').send('ok'));

  app.get('/s/:token', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const m = /^([A-Za-z0-9_-]{32,64})(\.json)?$/.exec(req.params.token || '');
    const url = (env.SUPABASE_URL || '').trim().replace(/\/+$/, ''), key = (env.SUPABASE_ANON_KEY || '').trim();
    if (!m) return res.status(404).type('text').send('Link inválido.\n');
    if (!url || !key) return res.status(503).type('text').send('Nuvem não configurada.\n');
    let rows;
    try {
      const r = await fetchFn(url + '/rest/v1/rpc/shared_activities', {
        method: 'POST',
        headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_token: m[1] }),
      });
      if (!r.ok) throw new Error('supabase ' + r.status);
      rows = await r.json();
    } catch (e) {
      console.error('link de leitura:', e.message);
      return res.status(502).type('text').send('Não deu pra ler as atividades agora. Tente de novo.\n');
    }
    // chave errada/revogada e conta sem atividades respondem igual: não revela se a chave existe
    if (!Array.isArray(rows) || !rows.length) return res.status(404).type('text').send('Link inválido, revogado ou sem atividades na nuvem.\n');
    if (m[2]) return res.json({ atividades: rows.map(report.activity), peso_kg: rows[0].weight_kg || null });
    res.type('text/plain; charset=utf-8').send(report.text(rows));
  });

  app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders(res, file) {
      // HTML/JS/CSS sem cache longo: cada deploy aparece na hora no Bluefy.
      res.set('Cache-Control', 'no-cache');
    },
  }));

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log('rastreador ouvindo na porta ' + port));
}

module.exports = { createApp };
