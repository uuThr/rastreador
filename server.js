// Servidor do Rastreador: só entrega o site estático (public/) e um /config.js
// com a URL e a chave ANON do Supabase vindas das variáveis do Railway.
// Nunca coloque a chave service_role aqui: tudo que sai deste arquivo vai pro navegador.
const path = require('path');
const express = require('express');

function createApp(env = process.env) {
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
