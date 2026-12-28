/* Rastreador — tela ao vivo, sincronização com o Stick, histórico e detalhe. */
const { VER, BLK_N, BLK_B, ZONES, zoneOf, gpsStats, buildRaw, mergeRaw, analyze, attachGps, keepGps } = Analysis;
const ICON = {
  bt:   '<path d="M12.5 2v7.6L8.7 5.8 7.3 7.2 12.1 12l-4.8 4.8 1.4 1.4 3.8-3.8V22h1l5.7-5.7-4.3-4.3 4.3-4.3L13.5 2h-1zm2 4.4 1.9 1.9-1.9 1.9V6.4zm0 7.4 1.9 1.9-1.9 1.9v-3.8z"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
};
const $ = id => document.getElementById(id);
const dec = new TextDecoder();
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ================== estado ================== */
let mode = +localStorage.getItem('mode') || 0;
let live = { state: -1, el: 0, steps: 0, cad: 0, inten: 0, maxa: 0, spr: 0, bat: 255 };
let liveDist = 0, lastSteps = 0, liveHist = [];   // liveHist: [s, metros] pra velocidade atual
let gps = [], gpsWatch = null, wakeLock = null;
let sync = null;          // estado da sincronização com o Stick
let calib = +localStorage.getItem('calib') || 1.0;
let liveBlk = null;       // blocos brutos recebidos ao vivo (corrida)
// calibração antiga (sem data) entra com data mínima: sobe pra nuvem se lá não houver nada, mas não sobrescreve
if (localStorage.getItem('calib') && !localStorage.getItem('calibAt')) localStorage.setItem('calibAt', '1');
let weight = +localStorage.getItem('weight') || 0;   // kg, pra estimar calorias
function setWeight(v, fromCloud) {
  weight = v > 0 ? v : 0; localStorage.setItem('weight', String(weight));
  if (!fromCloud) { localStorage.setItem('calibAt', String(Date.now())); Cloud.kick(); }   // calibAt = data do perfil
  const inp = $('kgIn');
  if (inp && document.activeElement !== inp) inp.value = weight || '';
  const id = $('det').dataset.id; if (id) Store.get(id).then(s => s && showDetail(s));
}
function renderBody() {
  const box = $('body'); if (!box) return;
  box.innerHTML = '<div class="acct-row"><span class="lbl" style="margin:0">Seu peso (pras calorias)</span>' +
    '<span><input id="kgIn" type="number" inputmode="decimal" min="20" max="300" step="0.1" placeholder="kg" value="' + (weight || '') + '" style="width:80px;text-align:right"> kg</span></div>';
  $('kgIn').onchange = () => { const v = parseFloat($('kgIn').value.replace(',', '.')); setWeight(v >= 20 && v <= 300 ? v : 0); };
}
function setCalib(v, fromCloud) {
  calib = v; localStorage.setItem('calib', calib.toFixed(3));
  if (!fromCloud) { localStorage.setItem('calibAt', String(Date.now())); Cloud.kick(); }
}

/* ================== util ================== */
const fmtT = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0') : m + ':' + String(r).padStart(2, '0'); };
const fmtPace = sPerKm => (!isFinite(sPerKm) || sPerKm <= 0 || sPerKm > 1800) ? "-'--\"" : Math.floor(sPerKm / 60) + "'" + String(Math.round(sPerKm % 60)).padStart(2, '0') + '"';
const km = m => ((m || 0) / 1000).toFixed(2).replace('.', ',');
const kmh = v => (isFinite(v) ? v : 0).toFixed(1).replace('.', ',');           // já em km/h
const paceOf = kmhV => kmhV > 0.5 ? 3600 / kmhV : NaN;                        // s/km
const mmss = s => Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');
const strideLen = a => (1.0 + 1.6 * Math.max(0, Math.min(1, (a - 0.12) / (1.2 - 0.12))));

/* ================== Bluetooth ================== */
async function connect() {
  try {
    await BLE.connect({ onPacket: onPkt, onDisconnect: onDisc });
    await BLE.send('T' + Math.floor(Date.now() / 1000));
    await BLE.send('M' + mode);
    setConn(true);
  } catch (e) { $('hint').textContent = 'Não conectou: ' + (e.message || e); }
}
const send = s => BLE.send(s);
function onDisc() { setConn(false); if (sync) { syncMsg('Conexão caiu. Conecte e sincronize de novo — nada foi apagado.'); syncBar(null); sync = null; } }
function setConn(on) {
  $('conn').className = 'conn' + (on ? ' on' : '');
  $('conn').lastChild.textContent = on ? 'Stick conectado' : 'desconectado';
  if (!on) { live.state = -1; document.body.classList.remove('rec'); stopGps(); }
  render();
}

function onPkt(v) {
  const k = String.fromCharCode(v.getUint8(0));
  if (k === 'S') {
    const p = { state: v.getUint8(1), mode: v.getUint8(2), el: v.getUint16(3, true), steps: v.getUint16(5, true),
      cad: v.getUint16(7, true), inten: v.getUint16(9, true) / 1000, maxa: v.getUint16(11, true) / 100,
      spr: v.getUint16(13, true), bat: v.getUint8(15), full: v.byteLength > 16 ? v.getUint8(16) & 1 : 0 };
    if (p.state === 1 && live.state !== 1) { liveDist = 0; lastSteps = p.steps; gps = []; liveHist = [];
      liveBlk = { start: Math.floor(Date.now() / 1000) - p.el, mode: p.mode, blocks: new Map(), parts: new Map() };
      if (p.mode === 1) startGps(); keepAwake(true); }
    if (p.state !== 1 && live.state === 1) { stopGps(); keepAwake(false); saveGpsTrack(); saveLive(); }
    if (p.state === 1) { liveDist += Math.max(0, p.steps - lastSteps) * strideLen(p.inten) * calib; lastSteps = p.steps;
      liveHist.push([p.el, liveDist]); while (liveHist.length > 8) liveHist.shift(); }
    if (p.mode !== mode && p.state !== 1) { mode = p.mode; localStorage.setItem('mode', mode); }
    live = p;
    render();
  } else if (k === 'R') onLiveBlk(v);
  else if (sync) onSyncPkt(k, v);
}

/* ================== bruto ao vivo (corrida) ================== */
function onLiveBlk(v) {
  if (!liveBlk) return;
  const idx = v.getUint16(1, true), part = v.getUint8(3), last = v.getUint8(4);
  const data = new Uint8Array(v.buffer.slice(v.byteOffset + 5, v.byteOffset + v.byteLength));
  let ps = liveBlk.parts.get(idx);
  if (!ps) { ps = []; liveBlk.parts.set(idx, ps); }
  ps[part] = data;
  if (last) {
    const n = part + 1; let ok = true, len = 0;
    for (let i = 0; i < n; i++) { if (!ps[i]) { ok = false; break; } len += ps[i].length; }
    if (ok && len === BLK_B) {
      const b = new Uint8Array(BLK_B); let o = 0;
      for (let i = 0; i < n; i++) { b.set(ps[i], o); o += ps[i].length; }
      liveBlk.blocks.set(idx, b);
    }
    liveBlk.parts.delete(idx);
  }
}
function findTrack(a) {
  const tracks = JSON.parse(localStorage.getItem('gpsTracks') || '[]');
  return tracks.find(t => t.length && t[t.length - 1].t > a.start && t[0].t < a.start + a.dur + 60);
}
/* GPS: guarda o trajeto como referência e calibra a passada; a atividade é refeita com a calibração nova */
function applyGps(a, track, raw) {
  const f = attachGps(a, track);
  if (f == null) return a;
  setCalib(calib * 0.6 + f * 0.4);
  const b = analyze(raw, calib);
  if (!b) return a;
  if (a.live) b.live = true;
  return keepGps(b, a);
}
async function saveLive() {
  const L = liveBlk; liveBlk = null;
  if (!L || L.mode !== 1 || L.blocks.size < 10) return;
  const raw = buildRaw(1, L.start, L.blocks);
  let a = analyze(raw, calib); if (!a) return;
  a.live = true;
  const tr = findTrack(a);
  if (tr) a = applyGps(a, tr, raw);
  await Store.put({ id: 'live-' + L.start, name: 'ao vivo', raw, a, ts: L.start, src: 'ao vivo', rev: 1, synced: false });
  refreshList(); Cloud.kick();
}

/* ================== GPS (modo corrida) ================== */
function startGps() {
  if (!navigator.geolocation || gpsWatch !== null) return;
  gpsWatch = navigator.geolocation.watchPosition(p => {
    gps.push({ t: p.timestamp / 1000, lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy });
  }, () => {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function stopGps() { if (gpsWatch !== null) { navigator.geolocation.clearWatch(gpsWatch); gpsWatch = null; } }
function saveGpsTrack() {
  if (!gps.length) return;
  const tracks = JSON.parse(localStorage.getItem('gpsTracks') || '[]');
  tracks.push(gps); while (tracks.length > 10) tracks.shift();
  localStorage.setItem('gpsTracks', JSON.stringify(tracks));
}
async function keepAwake(on) {
  try { if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); else if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch (_) {}
}

/* ================== tela ao vivo ================== */
function render() {
  const connected = BLE.connected, rec = live.state === 1;
  const m = rec ? live.mode : mode;
  document.body.className = (rec ? 'rec ' : '') + 'm' + m;
  document.querySelectorAll('.modes button').forEach(b => b.classList.toggle('sel', +b.dataset.m === mode));
  $('bat').textContent = connected && live.bat !== 255 ? '🔋 ' + live.bat + '%' : '';
  $('ico').innerHTML = !connected ? ICON.bt : rec ? ICON.stop : ICON.play;
  $('hint').textContent = !connected ? 'Toque pra conectar no Stick' : rec ? 'Segure pra parar' : 'Toque pra começar a gravar';
  $('t1').textContent = fmtT(rec ? live.el : 0);

  if (m === 1) { // corrida
    const g = gpsStats(gps);
    const avgKmh = rec && g.dist > 50 && live.el ? g.dist / live.el * 3.6 : NaN;
    $('t2').textContent = rec ? fmtPace(paceOf(avgKmh)) : "-'--\"";
    $('l2').textContent = 'Pace médio';
    $('t3').textContent = km(rec ? g.dist : 0);
    $('l3').textContent = 'quilômetros';
    let curKmh = NaN;
    if (g.pts.length > 2) {
      const last = g.pts[g.pts.length - 1];
      let j = g.pts.length - 1; while (j > 0 && last.t - g.pts[j].t < 15) j--;
      const dd = g.cum[g.cum.length - 1] - g.cum[j], dt = last.t - g.pts[j].t;
      if (dd > 10 && dt > 0) curKmh = dd / dt * 3.6;
    }
    $('cword').style.display = rec ? 'none' : '';
    $('cnum').style.display = rec ? '' : 'none';
    $('cnum').textContent = fmtPace(paceOf(curKmh));
    $('clbl').textContent = rec ? 'Pace atual · ' + (isFinite(curKmh) ? kmh(curKmh) : '–') + ' km/h' : '';
    $('csub').textContent = rec ? 'média ' + (isFinite(avgKmh) ? kmh(avgKmh) : '–') + ' km/h · ' + live.cad + ' passos/min' +
      (live.full ? ' · memória do Stick cheia, salvando só no celular' : '') : (connected ? 'Corrida' : '');
  } else { // futebol
    $('t2').textContent = rec ? live.spr : 0;
    $('l2').textContent = 'Piques';
    $('t3').textContent = rec ? km(liveDist) : '0,00';
    $('l3').textContent = 'km estimados';
    $('cnum').style.display = 'none';
    $('cword').style.display = '';
    let curKmh = 0;
    if (liveHist.length > 1) { const a = liveHist[0], b = liveHist[liveHist.length - 1]; if (b[0] > a[0]) curKmh = (b[1] - a[1]) / (b[0] - a[0]) * 3.6; }
    const z = ZONES[zoneOf(curKmh)];
    $('cword').textContent = rec ? z.n : (connected ? 'Pronto' : 'Rastreador');
    $('clbl').textContent = rec ? kmh(curKmh) + ' km/h agora' : '';
    $('csub').textContent = rec ? live.cad + ' passos/min · intensidade ' + live.inten.toFixed(2) + 'g' : (connected ? 'Futebol' : '');
  }
}

/* botão principal: toque conecta/começa, segurar para parar */
(() => {
  const btn = $('main'), ring = btn.querySelector('.ring circle');
  let timer = null, t0 = 0, raf = null;
  const reset = () => { clearTimeout(timer); cancelAnimationFrame(raf); timer = null; ring.style.strokeDashoffset = 452; };
  btn.addEventListener('pointerdown', () => {
    if (live.state !== 1) return;
    t0 = performance.now();
    const step = () => { const p = Math.min(1, (performance.now() - t0) / 1200); ring.style.strokeDashoffset = 452 * (1 - p); if (p < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    timer = setTimeout(() => { reset(); send('P'); if (navigator.vibrate) navigator.vibrate(80); }, 1200);
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(e => btn.addEventListener(e, () => { if (timer) reset(); }));
  btn.addEventListener('click', () => {
    if (!BLE.connected) connect();
    else if (live.state !== 1) send('R');
  });
})();

document.querySelectorAll('.modes button').forEach(b => b.addEventListener('click', () => {
  mode = +b.dataset.m; localStorage.setItem('mode', mode); send('M' + mode); render();
}));

/* ================== sincronização com o Stick ================== */
function syncMsg(t) { $('syncMsg').textContent = t; }
function syncBar(p) { $('syncBar').style.display = p == null ? 'none' : 'block'; $('syncBar').firstChild.style.width = (p || 0) * 100 + '%'; }

$('syncBtn').addEventListener('click', async () => {
  if (!BLE.connected) { await connect(); if (!BLE.connected) return; }
  if (live.state === 1) { syncMsg('Pare a gravação antes de sincronizar.'); return; }
  sync = { phase: 'list', files: [], queue: [], cur: null };
  syncMsg('Procurando gravações no Stick…'); syncBar(0);
  send('L');
});

function onSyncPkt(k, v) {
  if (k === 'F') {
    const size = v.getUint32(1, true), name = dec.decode(new Uint8Array(v.buffer, v.byteOffset + 5, v.byteLength - 5));
    sync.files.push({ name, size });
  } else if (k === 'E') {
    const free = v.getUint32(1, true);
    sync.queue = sync.files.filter(f => f.name.endsWith('.r4') && f.size > 12);
    const old = sync.files.length - sync.queue.length;
    if (!sync.queue.length) { syncMsg('Nada novo pra sincronizar.' + (old ? ' (' + old + ' arquivo(s) de teste antigos ignorados)' : '') + ' Livre: ' + free + ' KB'); syncBar(null); sync = null; return; }
    nextFile();
  } else if (k === 'B') {
    const off = v.getUint32(1, true), n = v.byteLength - 5;
    const c = sync.cur; if (!c) return;
    if (off === c.got) { c.buf.set(new Uint8Array(v.buffer, v.byteOffset + 5, n), off); c.got += n; }
    const done = sync.doneBytes + c.got, tot = sync.totalBytes;
    syncBar(done / tot);
    syncMsg('Recebendo ' + c.name + ' · ' + Math.round(c.got / 1024) + '/' + Math.round(c.size / 1024) + ' KB');
  } else if (k === 'Z') {
    const c = sync.cur; if (!c) return;
    if (c.got < c.size) { if (++c.retries > 5) { syncMsg('Falha ao receber ' + c.name + '. Tente de novo.'); sync = null; return; } send('G' + c.name + ',' + c.got); return; }
    finishFile(c).catch(e => { syncMsg('Erro ao salvar ' + c.name + ' — mantido no Stick. (' + (e.message || e) + ')'); syncBar(null); sync = null; });
  } else if (k === 'K') {
    sync.doneBytes += sync.cur.size; sync.cur = null; nextFile();
  } else if (k === 'N') {
    syncMsg('O Stick não achou o arquivo.'); sync.cur = null; nextFile();
  }
}
function nextFile() {
  if (sync.totalBytes == null) { sync.totalBytes = sync.queue.reduce((a, f) => a + f.size, 0); sync.doneBytes = 0; }
  const f = sync.queue.shift();
  if (!f) { syncMsg('Tudo sincronizado ✓'); syncBar(null); sync = null; refreshList(); Cloud.kick(); return; }
  sync.cur = { ...f, buf: new Uint8Array(f.size), got: 0, retries: 0 };
  send('G' + f.name + ',0');
}
async function finishFile(c) {
  syncMsg('Processando ' + c.name + '…');
  let raw = c.buf.buffer;
  const st0 = new DataView(raw).getUint32(8, true);
  // junta com o que chegou ao vivo (corrida longa que encheu a memória)
  const lives = (await Store.all()).filter(x => String(x.id).startsWith('live-') && x.raw && Math.abs(x.a.start - st0) < 90);
  if (lives.length) raw = mergeRaw([raw, ...lives.map(L => L.raw)]);
  let a = analyze(raw, calib);
  if (!a) { syncMsg('Arquivo ' + c.name + ' vazio ou inválido — mantido no Stick.'); sync.cur = null; nextFile(); return; }
  // anexa GPS gravado no celular, se o horário bater
  if (a.mode === 1 && a.start) { const tr = findTrack(a); if (tr) a = applyGps(a, tr, raw); }
  const ts = a.start || (Date.now() / 1000 | 0);
  await Store.put({ id: ts + '-' + c.name, name: c.name, raw, a, ts, src: lives.length ? 'stick+ao vivo' : 'stick', rev: 1, synced: false });
  for (const L of lives) { await Store.del(L.id); Cloud.queueDelete(L); }   // a versão "ao vivo" some daqui e da nuvem
  send('D' + c.name); // só apaga do Stick depois de salvo no IndexedDB
}

/* ================== conta / nuvem ================== */
let acctEmail = localStorage.getItem('acctEmail') || '', acctMsg = '';
const authErr = e => {
  const m = (e && e.message) || String(e);
  if (/invalid login credentials/i.test(m)) return 'E-mail ou senha errados.';
  if (/email not confirmed/i.test(m)) return 'Falta confirmar o e-mail: abra o link que o Supabase mandou e depois toque em Entrar.';
  if (/already registered|already been registered/i.test(m)) return 'Esse e-mail já tem conta — toque em Entrar.';
  if (/password should be at least/i.test(m)) return 'A senha precisa ter pelo menos 6 caracteres.';
  if (/failed to fetch|network/i.test(m)) return 'Sem internet agora. Tente de novo.';
  return m;
};
function renderAcct(s) {
  const box = $('acct');
  if (!s.enabled) { box.style.display = 'none'; return; }
  box.style.display = '';
  if (s.user) {
    const st = s.busy ? 'sincronizando…' : s.error ? 'sem conexão com a nuvem — tento de novo depois' : s.pending ? s.pending + ' pendente(s) pra nuvem' : 'tudo salvo na nuvem ✓';
    box.innerHTML = '<div class="acct-row"><span>☁︎ ' + esc(s.user.email || '') + '</span><button class="link" id="outBtn">Sair</button></div>' +
      '<div class="msg">' + esc(st) + '</div><div id="shareBox" class="share-link"></div>';
    $('outBtn').onclick = async () => { if (confirm('Sair da conta? As atividades continuam salvas neste celular.')) await Cloud.signOut(); };
    renderShareLink();
    return;
  }
  box.innerHTML = '<div class="lbl" style="margin:0 0 8px">Entre pra guardar tudo na nuvem</div>' +
    '<div class="acct-col"><input id="emailIn" type="email" inputmode="email" autocomplete="username" autocapitalize="off" placeholder="seu e-mail" value="' + esc(acctEmail) + '">' +
    '<input id="passIn" type="password" autocomplete="current-password" placeholder="senha (mín. 6)"></div>' +
    '<div class="acct-row" style="margin-top:8px"><button class="btn small" id="inBtn" style="flex:1">Entrar</button>' +
    '<button class="btn small ghost" id="upBtn" style="flex:1">Criar conta</button></div>' +
    '<div class="msg">' + esc(acctMsg) + '</div>';
  const say = t => { acctMsg = t; const m = box.querySelector('.msg'); if (m) m.textContent = t; };
  const go = async (fn, busy) => {
    const email = $('emailIn').value.trim(), pass = $('passIn').value;
    if (!/^\S+@\S+\.\S+$/.test(email)) return say('E-mail inválido.');
    if (pass.length < 6) return say('A senha precisa ter pelo menos 6 caracteres.');
    acctEmail = email; localStorage.setItem('acctEmail', email);
    say(busy);
    try { say((await fn(email, pass)) || ''); }
    catch (e) { say(authErr(e)); }
  };
  $('inBtn').onclick = () => go(Cloud.signIn, 'Entrando…');
  $('upBtn').onclick = () => go(async (e, p) => (await Cloud.signUp(e, p)) ? '' :
    'Conta criada. Confirme pelo link que chegou no e-mail e depois toque em Entrar.', 'Criando conta…');
  $('passIn').addEventListener('keydown', ev => { if (ev.key === 'Enter') $('inBtn').click(); });
}

/* link de leitura: endereço com chave aleatória pra mandar pra quem (ou pra qual chat) acompanha o treino */
let shareTok, shareMsg = '';
async function renderShareLink(reload) {
  const box = $('shareBox'); if (!box) return;
  if (shareTok === undefined || reload) {
    try { shareTok = await Cloud.getShare(); shareMsg = ''; }
    catch (e) { shareTok = undefined; box.innerHTML = '<div class="msg">' + (/share_token/.test(e.message || '') ? 'Link de leitura: falta rodar a migração 20261228000000_share_link.sql no Supabase.' : 'Não deu pra ver o link de leitura agora.') + '</div>'; return; }
    if (!$('shareBox')) return;
  }
  const url = shareTok ? location.origin + '/s/' + shareTok : '';
  $('shareBox').innerHTML = shareTok
    ? '<div class="lbl" style="margin:10px 0 6px">Link de leitura (todas as atividades, sem o trajeto do GPS)</div>' +
      '<input id="shareUrl" readonly value="' + esc(url) + '">' +
      '<div class="acct-row" style="margin-top:8px"><button class="btn small" id="shCopy" style="flex:1">Copiar</button>' +
      '<button class="btn small ghost" id="shOff" style="flex:1">Revogar</button></div><div class="msg">' + esc(shareMsg) + '</div>'
    : '<button class="btn small ghost" id="shOn" style="margin-top:10px;width:100%">Gerar link de leitura</button><div class="msg">' + esc(shareMsg) + '</div>';
  const run = async (on, done) => {
    try { shareTok = await Cloud.setShare(on); shareMsg = done; } catch (e) { shareMsg = 'Não deu: ' + (e.message || e); }
    renderShareLink();
  };
  if ($('shOn')) $('shOn').onclick = () => run(true, 'Link criado. Quem tiver o link só consegue ler.');
  if ($('shOff')) $('shOff').onclick = () => { if (confirm('Revogar o link? Quem tiver ele perde o acesso na hora.')) run(false, 'Link revogado.'); };
  if ($('shCopy')) $('shCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(url); shareMsg = 'Copiado ✓'; }
    catch (_) { $('shareUrl').select(); shareMsg = 'Selecionei o link — toque em Copiar no menu.'; }
    const m = $('shareBox').querySelector('.msg'); if (m) m.textContent = shareMsg;
  };
}

/* ================== histórico + detalhe ================== */
async function refreshList() {
  const all = (await Store.all()).filter(s => s.a).sort((x, y) => Store.ts(y) - Store.ts(x));
  const logged = !!Cloud.user;
  $('list').innerHTML = all.length ? '' : '<div class="empty">Nenhuma atividade salva ainda.</div>';
  all.forEach(s => {
    const a = s.a, d = a.start ? new Date(a.start * 1000) : null;
    const cl = !s.raw ? ' · ☁︎ só na nuvem' : logged ? (s.synced ? ' · ☁︎' : ' · ↑') : '';
    const el = document.createElement('div'); el.className = 'sess';
    el.innerHTML = '<div class="t"><span class="tag" style="background:' + (a.mode ? 'var(--run)' : 'var(--fut)') + '"></span>' + (a.mode ? 'Corrida' : 'Futebol') + '</div>' +
      '<div class="k">' + km(a.dist) + '<span style="font-size:13px;color:var(--dim)"> km</span></div>' +
      '<div class="d">' + (d ? d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: 'short' }) + ' · ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + ' · ' : '') + fmtT(a.dur) + cl + '</div>';
    el.onclick = () => { showDetail(s); $('pager').scrollTo({ left: $('pager').clientWidth * 2, behavior: 'smooth' }); };
    $('list').appendChild(el);
  });
  const cur = $('det').dataset.id && all.find(s => s.id === $('det').dataset.id);
  if (cur) { if ($('det').dataset.sig !== sigOf(cur)) showDetail(cur); }   // só redesenha se mudou
  else if (all.length) showDetail(all[0]);
  else { $('det').dataset.id = ''; $('det').innerHTML = '<div class="empty">Nenhuma atividade ainda.<br>Grave um treino ou jogo e sincronize o Stick.</div>'; }
}

const sigOf = s => [s.id, s.rev || 0, s.cloudAt || '', s.raw ? 1 : 0, (s.a && s.a.ver) || 1].join('|');
function sprintTable(a) {
  const L = a.sprList || [];
  if (!L.length) return '<div class="sec">Piques</div><div class="lbl" style="margin:0">Nenhum pique nesta atividade.</div>';
  let h = '<div class="sec">Piques</div><div class="sprints"><span>#</span><span>início</span><span>tempo</span><span>metros</span><span>km/h máx.</span><span>até o topo</span>';
  L.forEach((p, i) => { h += '<b>' + (i + 1) + '</b><span>' + mmss(p.t) + '</span><span>' + p.dur + ' s</span><span>' + Math.round(p.dist) + ' m</span><span>' +
    kmh(p.vmax * 3.6) + '</span><span>' + (p.ramp != null ? String(p.ramp).replace('.', ',') + ' s' : '–') + '</span>'; });
  return h + '</div>';
}
function showDetail(s) {
  const a = s.a, d = a.start ? new Date(a.start * 1000) : null;
  $('det').dataset.id = s.id; $('det').dataset.sig = sigOf(s);
  const z = a.zones || [0, 0, 0, 0, 0], tot = z.reduce((x, y) => x + y, 0) || 1;
  const run = a.mode === 1, old = (a.ver || 1) < VER, v = x => x == null ? '–' : x;
  let h = '<h2>' + (run ? 'Corrida' : 'Futebol') + '</h2>' +
    '<div class="lbl" style="margin-top:-12px;margin-bottom:22px">' + (d ? d.toLocaleString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', hour: '2-digit', minute: '2-digit' }) : 'sem data') + '</div>' +
    (old ? '<div class="msg" style="margin:-10px 0 18px">Análise antiga — toque em “Reprocessar do bruto” pra ver as métricas novas.</div>' : '') +
    '<div class="hero"><div class="num">' + km(a.dist) + '</div><div class="lbl">Quilômetros' +
    (a.gps ? ' · GPS do celular: ' + km(a.gps.dist) + ' km' : '') + '</div></div><div class="grid">';
  const cell = (n, l) => { h += '<div><div class="num">' + n + '</div><div class="lbl">' + l + '</div></div>'; };
  // mesmas medidas, do mesmo sensor, no futebol e na corrida
  cell(fmtT(a.dur), 'Duração');
  cell(a.moveS != null ? fmtT(a.moveS) : '–', 'Em movimento');
  cell(kmh(a.vavg), 'km/h médio');
  cell(kmh(a.vmax), 'km/h máximo');
  cell(fmtPace(a.dist > 0 ? a.dur / (a.dist / 1000) : NaN), 'Pace médio');           // duração ÷ distância
  cell(fmtPace(paceOf(a.vmove)), 'Pace em movimento');
  cell(v(a.sprints), 'Piques');
  cell(a.sprDist != null ? Math.round(a.sprDist) + ' m' : '–', 'Metros em pique');
  cell(a.sprLong ? a.sprLong + ' s' : '–', 'Pique mais longo');
  cell(a.recAvg ? Math.round(a.recAvg) + ' s' : '–', 'Descanso entre piques');
  cell(a.hsDist != null ? Math.round(a.hsDist) + ' m' : '–', 'Acima de 19,8 km/h');
  cell(v(a.accels), 'Acelerações');
  cell(a.restS != null ? fmtT(a.restS) : '–', 'Tempo parado');
  cell(a.walkS != null ? fmtT(a.walkS) : '–', 'Caminhando');
  cell(a.mpm != null ? Math.round(a.mpm) : '–', 'Metros por minuto');
  cell(a.cad, 'Passos/min');
  cell(a.dist && a.strides ? (a.dist / a.strides).toFixed(2).replace('.', ',') + ' m' : '–', 'Passada');
  cell(a.steps.toLocaleString('pt-BR'), 'Passos');
  const kc = Analysis.kcal(a, weight);
  cell(kc != null ? kc.toLocaleString('pt-BR') : '<button class="link" id="kgBtn">informar peso</button>', 'Calorias (estimado)');
  cell(a.load.toFixed(0), 'Carga');
  cell(a.maxa.toFixed(1).replace('.', ',') + 'g', 'Maior impacto');
  if (!run) {   // só faz sentido no futebol
    cell(v(a.passes), 'Passes*');
    cell(v(a.shots != null ? a.shots : a.kicks), 'Chutes*');
    cell(a.dirs, 'Mudanças de direção');
    cell(a.jumps, 'Saltos');
  }
  h += '</div>';
  if (a.splits && a.splits.length) {
    const mx = Math.max(...a.splits);
    h += '<div class="sec">Parciais por km</div><div class="splits">';
    a.splits.forEach((s, i) => { h += '<span>' + (i + 1) + ' km</span><div class="b" style="width:' + (s / mx * 100) + '%"></div><span>' + fmtPace(s) + '</span>'; });
    h += '</div>';
  }
  h += sprintTable(a);
  if (a.speed && a.speed.length) h += '<div class="sec">Velocidade ao longo do tempo</div><canvas id="chv"></canvas>';
  h += '<div class="sec">Zonas de velocidade</div><div class="zones">' + z.map((v, i) => '<div style="flex:' + v + ';background:' + ZONES[i].c + '"></div>').join('') + '</div><div class="zlist">';
  const zr = i => (i ? kmh(ZONES[i - 1].max).replace(',0', '') : '0') + (ZONES[i].max < 99 ? '–' + kmh(ZONES[i].max).replace(',0', '') : '+') + ' km/h';
  z.forEach((v, i) => { h += '<span><span class="tag" style="background:' + ZONES[i].c + '"></span>' + ZONES[i].n + ' <span style="color:var(--dim);font-weight:600">' + zr(i) + '</span></span><span>' + fmtT(v) + ' · ' + Math.round(v / tot * 100) + '%</span>'; });
  h += '</div>';
  {
    const f = a.fatigue;
    h += '<div class="sec">1ª metade × 2ª metade</div><div class="grid"><div><div class="num">' + a.sp1 + ' → ' + a.sp2 + '</div><div class="lbl">Piques</div></div>' +
      '<div><div class="num">' + (Math.round(f) > 0 ? '+' : '') + (Math.round(f) || 0) + '%</div><div class="lbl">Intensidade</div></div></div>';
  }
  h += '<div class="note">Distância, velocidade e piques vêm sempre do sensor no tornozelo, igual no futebol e na corrida, pra dar pra comparar. ' +
    'Pique: arrancada de pelo menos 3 s acima de 12 km/h e bem mais rápida (1,4×) que o seu ritmo dos 30 s anteriores. Zonas pelas faixas de velocidade da STATSports. O GPS do celular (na corrida) fica como referência e calibra a passada' +
    (calib !== 1 ? ' (fator atual: ' + calib.toFixed(2).replace('.', ',') + ')' : '') + '.' +
    ' Calorias estimadas pela velocidade e pelo peso (sem batimento cardíaco): use pra comparar atividades.' +
    (run ? '' : ' *Passes e chutes são estimados pelo balanço da perna e pelo impacto — ainda precisam ser calibrados com jogos reais.') +
    ' Origem: ' + esc(Store.src(s)) + (s.raw ? '' : ' · bruto só na nuvem') + '.</div>';
  h += '<button class="btn del" id="shareBtn">Compartilhar imagem</button>';
  h += '<button class="btn ghost del" id="reBtn">Reprocessar do bruto</button><div class="msg" id="reMsg"></div>';
  h += '<button class="btn ghost del" id="rawBtn">Baixar o bruto (.r4)</button>';
  h += '<button class="btn ghost del" id="delBtn">Excluir atividade</button>';
  $('det').innerHTML = h;
  if ($('chv')) drawSeries($('chv'), (a.speed || []).map(x => x * 3.6), { max: Math.max(15, (a.vmax || 0) * 1.05) });
  if ($('kgBtn')) $('kgBtn').onclick = () => {
    const v = parseFloat((prompt('Seu peso em kg (usado só pra estimar as calorias):', '') || '').replace(',', '.'));
    if (v >= 20 && v <= 300) setWeight(v);
  };
  $('shareBtn').onclick = () => ShareCard.open(s, weight);
  $('reBtn').onclick = () => reprocess(s);
  $('rawBtn').onclick = () => downloadRaw(s);
  $('delBtn').onclick = async () => {
    if (!confirm('Excluir esta atividade?' + (Cloud.user ? ' Ela some também da nuvem.' : ''))) return;
    await Store.del(s.id); Cloud.queueDelete(s);
    $('det').dataset.id = ''; refreshList();
  };
}

/* salva/compartilha o arquivo bruto (pra conferir o algoritmo com gravações reais) */
async function downloadRaw(s) {
  const msg = t => { if ($('reMsg')) $('reMsg').textContent = t; };
  try {
    const raw = s.raw || await Cloud.fetchRaw(s);
    const d = new Date(Store.ts(s) * 1000), pad = x => String(x).padStart(2, '0');
    const name = (s.a.mode ? 'corrida' : 'futebol') + '-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.r4';
    const file = new File([raw], name, { type: 'application/octet-stream' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return; }
    const url = URL.createObjectURL(file), el = document.createElement('a');
    el.href = url; el.download = name; document.body.appendChild(el); el.click(); el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) { if (e && e.name !== 'AbortError') msg('Não deu pra baixar: ' + (e.message || e)); }
}

/* roda analyze() de novo a partir do bruto (baixa da nuvem se precisar) */
async function reprocess(s, quiet) {
  const msg = t => { if (!quiet && $('reMsg')) $('reMsg').textContent = t; };
  try {
    let raw = s.raw;
    if (!raw) { msg('Baixando o bruto da nuvem…'); raw = await Cloud.fetchRaw(s); }
    msg('Reprocessando…');
    const a = analyze(raw, calib);
    if (!a) { msg('Bruto inválido — nada mudou.'); return; }
    keepGps(a, s.a);
    if (s.a.live) a.live = true;
    const cur = (await Store.get(s.id)) || s;
    const r = { ...cur, raw, a, ts: Store.ts(cur), src: Store.src(cur), rev: (cur.rev || 0) + 1, synced: false };
    await Store.put(r);
    if (quiet) return r;
    await refreshList();
    showDetail(r); msg('Reprocessado ✓');
    Cloud.kick();
  } catch (e) { msg('Não deu: ' + (e.message || e)); }
}

/* atividades analisadas com a versão antiga e com bruto no celular: refaz sozinho, uma vez */
let upgrading = false;
async function upgradeOld() {
  if (upgrading) return; upgrading = true;
  try {
    const all = await Store.all();
    // da versão 4 em diante a passada não mudou: refaz com a MESMA calibração que a atividade já tinha
    // (a distância não muda). Com o bruto no celular, refaz tudo (ganha a velocidade passada a passada);
    // sem ele (só na nuvem), refaz o que sai da velocidade por segundo.
    const v4 = all.filter(r => r.a && r.a.ver >= 4 && r.a.ver < VER && r.a.speed);
    for (const r of v4) {
      const own = r.a.distRaw > 0 && r.a.dist > 0 ? r.a.dist / r.a.distRaw : calib;
      let a = r.raw ? analyze(r.raw, own) : null;
      if (a) { keepGps(a, r.a); if (r.a.live) a.live = true; }
      else { a = Analysis.derive({ ...r.a }); a.ver = VER; }
      await Store.put({ ...r, a, ts: Store.ts(r), src: Store.src(r), rev: (r.rev || 0) + 1, synced: false });
    }
    const old = (await Store.all()).filter(r => r.a && r.raw && (r.a.ver || 1) < VER);
    // a contagem de passadas mudou na versão 4: o fator antigo da passada não vale mais.
    // Recalcula pelo GPS das corridas que temos (mediana), ou volta pra 1,0.
    if (localStorage.getItem('calibVer') !== '4') {
      const fs = all.filter(r => r.raw && r.a && r.a.gps && r.a.gps.dist > 500).map(r => {
        const b = analyze(r.raw, 1); return b && b.distRaw > 200 ? r.a.gps.dist / b.distRaw : null;
      }).filter(f => f > 0.5 && f < 2).sort((x, y) => x - y);
      setCalib(fs.length ? fs[fs.length >> 1] : 1.0);
      localStorage.setItem('calibVer', '4');
    }
    for (const r of old) await reprocess(r, true);
    if (old.length || v4.length) { await refreshList(); Cloud.kick(); }
  } finally { upgrading = false; }
}

function drawSeries(c, ser, opt) {
  if (!ser.length) return;
  opt = opt || {};
  const max = opt.max || 30, color = opt.color || (m => ZONES[zoneOf(m)].c);   // série em km/h
  const dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext('2d'); g.scale(dpr, dpr);
  const bins = Math.min(90, ser.length), per = ser.length / bins, bw = w / bins;
  for (let i = 0; i < bins; i++) {
    const sl = ser.slice(Math.floor(i * per), Math.floor((i + 1) * per));
    const m = sl.reduce((a, b) => a + b, 0) / (sl.length || 1);
    const bh = Math.max(2, Math.min(1, m / max) * (h - 4));
    g.fillStyle = color(m);
    g.beginPath(); g.roundRect ? g.roundRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh, 2) : g.rect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh); g.fill();
  }
}

/* ================== paginação ================== */
const pager = $('pager'), dots = document.querySelectorAll('.dots span');
pager.addEventListener('scroll', () => { const i = Math.round(pager.scrollLeft / pager.clientWidth); dots.forEach((d, j) => d.classList.toggle('on', i === j)); });
addEventListener('load', () => { pager.scrollLeft = pager.clientWidth; });
setInterval(() => { if (live.state === 1 && live.mode === 1) render(); }, 1000);

Cloud.init({
  onData: () => refreshList().then(upgradeOld),
  calib: { get: () => calib, set: v => { setCalib(v, true); } },
  weight: { get: () => weight, set: v => { setWeight(v, true); } },
});
let lastUid;
Cloud.subscribe(s => {
  const uid = s.user ? s.user.id : null;
  // deslogado: não redesenha à toa (apagaria o que está sendo digitado)
  if (uid !== lastUid) { shareTok = undefined; shareMsg = ''; }
  if (s.user || uid !== lastUid) renderAcct(s);
  if (uid !== lastUid) { lastUid = uid; refreshList(); }
});
renderBody(); render(); refreshList().then(upgradeOld);
