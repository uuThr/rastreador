/* Card da atividade pra postar (Instagram): desenha num canvas e abre uma prévia com
 * formato (Story 9:16 / Feed 4:5), fundo (escuro / transparente) e botão de compartilhar. */
const ShareCard = (() => {
  const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", Roboto, sans-serif';
  const ACC = ['#b8f23a', '#39d0ff'];
  const SIZES = { story: [1080, 1920], feed: [1080, 1350] };

  const fmtT = s => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0') : m + ':' + String(r).padStart(2, '0'); };
  const fmtPace = sPerKm => (!isFinite(sPerKm) || sPerKm <= 0 || sPerKm > 1800) ? "-'--\"" : Math.floor(sPerKm / 60) + "'" + String(Math.round(sPerKm % 60)).padStart(2, '0') + '"';
  const dec = (v, n) => (isFinite(v) ? v : 0).toFixed(n).replace('.', ',');

  /* texto com espaçamento entre letras (letterSpacing não existe em todo navegador) */
  function spaced(g, txt, x, y, sp, align) {
    const w = [...txt].reduce((t, c) => t + g.measureText(c).width + sp, -sp);
    let cx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    const a0 = g.textAlign; g.textAlign = 'left';
    for (const c of txt) { g.fillText(c, cx, y); cx += g.measureText(c).width + sp; }
    g.textAlign = a0;
    return w;
  }

  /* números que entram no card, iguais aos do detalhe */
  function stats(a) {
    const pace = a.dist > 0 ? a.dur / (a.dist / 1000) : NaN;
    if (a.mode === 1) return [
      [fmtPace(pace), 'pace médio'], [fmtT(a.dur), 'tempo'], [dec(a.vavg, 1), 'km/h médio'],
      [String(a.cad || 0), 'passos/min'], [dec(a.vmax, 1), 'km/h máx.'], [String(a.sprints || 0), 'piques'],
    ];
    return [
      [fmtT(a.dur), 'tempo'], [String(a.sprints || 0), 'piques'], [dec(a.vmax, 1), 'km/h máx.'],
      [a.passes != null ? String(a.passes) : '–', 'passes'], [a.shots != null ? String(a.shots) : '–', 'chutes'],
      [a.sprDist != null ? Math.round(a.sprDist) + ' m' : '–', 'em pique'],
    ];
  }

  /* trajeto do GPS ajustado dentro da caixa (x, y, w, h); devolve false se não houver */
  function drawRoute(g, pts, x, y, w, h, col) {
    if (!pts || pts.length < 2) return false;
    const lat0 = pts.reduce((t, p) => t + p[0], 0) / pts.length, k = Math.cos(lat0 * Math.PI / 180);
    const P = pts.map(p => [p[1] * k, -p[0]]);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    P.forEach(([px, py]) => { x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); });
    const sw = x1 - x0 || 1e-9, sh = y1 - y0 || 1e-9, sc = Math.min(w / sw, h / sh);
    const ox = x + (w - sw * sc) / 2, oy = y + (h - sh * sc) / 2;
    const Q = P.map(([px, py]) => [ox + (px - x0) * sc, oy + (py - y0) * sc]);
    const path = () => { g.beginPath(); Q.forEach(([qx, qy], i) => i ? g.lineTo(qx, qy) : g.moveTo(qx, qy)); };
    g.lineJoin = g.lineCap = 'round';
    g.save(); g.shadowColor = col; g.shadowBlur = 40; g.strokeStyle = col; g.globalAlpha = 0.55; g.lineWidth = 22; path(); g.stroke(); g.restore();
    g.strokeStyle = col; g.lineWidth = 13; path(); g.stroke();
    const dot = (q, fill, r) => { g.beginPath(); g.arc(q[0], q[1], r, 0, 7); g.fillStyle = fill; g.fill(); g.lineWidth = 6; g.strokeStyle = '#0b0c0e'; g.stroke(); };
    dot(Q[0], '#ffffff', 18); dot(Q[Q.length - 1], col, 18);
    return true;
  }

  /* sem GPS: barras da velocidade ao longo do tempo, coloridas pelas zonas */
  function drawSpeed(g, spd, x, y, w, h) {
    const Z = Analysis.ZONES, zoneOf = Analysis.zoneOf;
    if (!spd || !spd.length) return;
    const kmh = spd.map(v => v * 3.6);
    const bins = Math.min(60, kmh.length), per = kmh.length / bins, bw = w / bins;
    const avg = Array.from({ length: bins }, (_, i) => { const sl = kmh.slice(Math.floor(i * per), Math.floor((i + 1) * per)); return sl.reduce((t, v) => t + v, 0) / (sl.length || 1); });
    const mx = Math.max(10, ...avg);
    for (let i = 0; i < bins; i++) {
      const m = avg[i], bh = Math.max(8, m / mx * h);
      g.fillStyle = Z[zoneOf(m)].c;
      g.beginPath(); (g.roundRect ? g.roundRect(x + i * bw + 3, y + h - bh, Math.max(2, bw - 6), bh, 6) : g.rect(x + i * bw + 3, y + h - bh, Math.max(2, bw - 6), bh)); g.fill();
    }
  }

  function render(s, opt) {
    const a = s.a, [W, H] = SIZES[opt.format] || SIZES.story, story = opt.format !== 'feed';
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), col = ACC[a.mode === 1 ? 1 : 0], M = 90;
    const dim = opt.transparent ? 'rgba(255,255,255,.85)' : 'rgba(244,245,247,.5)';
    // fundo
    if (!opt.transparent) {
      g.fillStyle = '#0b0c0e'; g.fillRect(0, 0, W, H);
      const rg = g.createRadialGradient(W * 0.85, H * 0.12, 0, W * 0.85, H * 0.12, W * 1.1);
      rg.addColorStop(0, col + '40'); rg.addColorStop(0.45, col + '10'); rg.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = rg; g.fillRect(0, 0, W, H);
    } else { g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 18; }
    g.textBaseline = 'alphabetic';
    // cabeçalho
    const L = story ? { head: 170, box: [270, 760], km: 1270, r1: 1420, r2: 1610, foot: 1820 }
                    : { head: 140, box: [200, 470], km: 860, r1: 990, r2: 1150, foot: 1280 };
    g.fillStyle = col; g.font = '800 46px ' + FONT;
    spaced(g, a.mode === 1 ? 'CORRIDA' : 'FUTEBOL', M, L.head, 10);
    const d = a.start ? new Date(a.start * 1000) : new Date((s.ts || 0) * 1000);
    g.fillStyle = dim; g.font = '600 36px ' + FONT; g.textAlign = 'right';
    g.fillText(d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }).replace('.', ''), W - M, L.head);
    g.textAlign = 'left';
    // trajeto ou gráfico de velocidade
    const [by, bh] = L.box;
    const pts = a.gps && a.gps.pts;
    if (!drawRoute(g, pts, M + 30, by + 30, W - 2 * M - 60, bh - 60, col)) {
      g.fillStyle = dim; g.font = '700 30px ' + FONT; spaced(g, 'VELOCIDADE AO LONGO ' + (a.mode === 1 ? 'DA CORRIDA' : 'DO JOGO'), M, by + bh * 0.12, 5);
      drawSpeed(g, a.speed, M, by + bh * 0.18, W - 2 * M, bh * 0.8);
    }
    g.shadowBlur = opt.transparent ? 18 : 0;
    // distância grande
    g.fillStyle = '#ffffff'; g.font = '900 ' + (story ? 300 : 250) + 'px ' + FONT;
    const kmTxt = dec((a.dist || 0) / 1000, 2), kw = g.measureText(kmTxt).width;
    g.fillText(kmTxt, M - 8, L.km);
    g.fillStyle = dim; g.font = '800 ' + (story ? 84 : 72) + 'px ' + FONT; g.fillText('km', M + kw + 14, L.km);
    // duas linhas de números
    const st = stats(a), cw = (W - 2 * M) / 3;
    st.forEach(([v, l], i) => {
      const x = M + (i % 3) * cw, y = i < 3 ? L.r1 : L.r2;
      g.fillStyle = '#ffffff'; g.font = '800 ' + (story ? 84 : 74) + 'px ' + FONT; g.fillText(v, x, y);
      g.fillStyle = dim; g.font = '600 ' + (story ? 34 : 30) + 'px ' + FONT; g.fillText(l, x, y + (story ? 50 : 44));
    });
    // rodapé
    g.fillStyle = col; g.beginPath(); g.arc(M + 9, L.foot - 11, 9, 0, 7); g.fill();
    g.fillStyle = dim; g.font = '800 30px ' + FONT; spaced(g, 'RASTREADOR', M + 32, L.foot, 8);
    return c;
  }

  const fileName = s => {
    const d = new Date((s.ts || (s.a && s.a.start) || Date.now() / 1000) * 1000), p = x => String(x).padStart(2, '0');
    return 'rastreador-' + (s.a.mode === 1 ? 'corrida' : 'futebol') + '-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.png';
  };

  /* prévia em tela cheia com as opções e o botão de compartilhar */
  function open(s) {
    const opt = { format: 'story', transparent: false };
    const box = document.createElement('div'); box.className = 'share-ov';
    box.innerHTML = '<div class="share-top"><div class="share-seg" data-k="format"><button data-v="story">Story</button><button data-v="feed">Feed</button></div>' +
      '<div class="share-seg" data-k="transparent"><button data-v="0">Fundo escuro</button><button data-v="1">Transparente</button></div></div>' +
      '<div class="share-img"><img alt="card da atividade"></div>' +
      '<div class="share-hint">Se o botão não abrir o Instagram, segure a imagem e toque em “Salvar imagem”. O transparente é pra colocar por cima de uma foto no Story.</div>' +
      '<div class="share-bot"><button class="btn ghost" data-a="close">Fechar</button><button class="btn" data-a="share">Compartilhar</button></div>';
    document.body.appendChild(box);
    const img = box.querySelector('img');
    let canvas;
    const draw = () => {
      canvas = render(s, opt); img.src = canvas.toDataURL('image/png');
      box.querySelector('.share-img').classList.toggle('checker', opt.transparent);
      box.querySelectorAll('.share-seg').forEach(seg => seg.querySelectorAll('button').forEach(b => {
        const v = seg.dataset.k === 'format' ? opt.format : (opt.transparent ? '1' : '0');
        b.classList.toggle('on', b.dataset.v === v);
      }));
    };
    box.querySelectorAll('.share-seg button').forEach(b => b.onclick = () => {
      const k = b.parentNode.dataset.k; opt[k] = k === 'format' ? b.dataset.v : b.dataset.v === '1'; draw();
    });
    box.querySelector('[data-a="close"]').onclick = () => box.remove();
    box.querySelector('[data-a="share"]').onclick = () => canvas.toBlob(async blob => {
      const file = new File([blob], fileName(s), { type: 'image/png' });
      try {
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
      } catch (e) { if (e && e.name === 'AbortError') return; }
      const url = URL.createObjectURL(file), el = document.createElement('a');
      el.href = url; el.download = file.name; document.body.appendChild(el); el.click(); el.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    }, 'image/png');
    draw();
  }

  return { open, render };
})();
