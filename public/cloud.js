/* Nuvem (Supabase): login por e-mail e senha e cópia de tudo que está no IndexedDB.
 * Ordem de cada sincronização: apagamentos pendentes → envio do que é novo → baixa o que só existe na nuvem.
 * Sem configuração (ex.: GitHub Pages) ou sem internet, o site continua 100% local. */
const Cloud = (() => {
  const cfg = window.RASTREADOR_CONFIG || {};
  const enabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey && window.supabase && window.supabase.createClient);
  const sb = enabled ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'rastreador-auth' },
  }) : null;

  let user = null;
  const st = { busy: false, error: '', pending: 0, lastOk: 0 };
  const subs = [];
  let calibHooks = { get: () => 1, set: () => {} }, weightHooks = { get: () => 0, set: () => {} };
  const emit = () => subs.forEach(f => { try { f({ enabled, user, ...st }); } catch (_) {} });

  /* ---------- fila de apagamentos (localStorage, sobrevive a recarregar a página) ---------- */
  const OPS = 'cloudOps';
  const ops = () => { try { return JSON.parse(localStorage.getItem(OPS) || '[]'); } catch (_) { return []; } };
  const setOps = l => localStorage.setItem(OPS, JSON.stringify(l));

  const baseName = r => String(r.id).startsWith('live-') ? 'live'
    : (String(r.name || 'run').replace(/\.(r4|r3|bin)$/i, '').replace(/[^A-Za-z0-9_-]/g, '') || 'run');
  const rawPath = (uid, r) => uid + '/' + Store.ts(r) + '-' + baseName(r) + '.r4';
  const iso = t => new Date(t * 1000).toISOString();

  /* agenda apagar na nuvem (o registro local já foi apagado por quem chamou) */
  function queueDelete(r) {
    if (!enabled || !user) return;
    const l = ops();
    l.push({ uid: user.id, ts: Store.ts(r), mode: r.a.mode, path: r.raw_path || rawPath(user.id, r) });
    setOps(l); kick();
  }
  async function deleteRemote(o) {
    if (o.path) {
      const { error } = await sb.storage.from('raw').remove([o.path]);
      if (error) throw error;
    }
    const { error } = await sb.from('sessions').delete().eq('user_id', o.uid).eq('started_at', iso(o.ts)).eq('mode', o.mode);
    if (error) throw error;
  }
  async function drainOps() {
    let l = ops();
    while (l.length) {
      const o = l[0];
      if (o.uid === user.id) await deleteRemote(o);   // de outra conta: descarta
      l = ops(); l.shift(); setOps(l);
    }
  }

  /* ---------- envio ---------- */
  async function pushOne(r) {
    const uid = user.id;
    const mine = r.raw_path && r.raw_path.startsWith(uid + '/');   // reaproveita o caminho que já existe
    const path = r.raw ? (mine ? r.raw_path : rawPath(uid, r)) : (r.raw_path || null);
    if (r.raw) {
      const { error } = await sb.storage.from('raw').upload(path, new Blob([r.raw], { type: 'application/octet-stream' }),
        { upsert: true, contentType: 'application/octet-stream' });
      if (error) throw error;
    }
    const { gps, ...metrics } = r.a;
    const row = {
      user_id: uid, mode: r.a.mode, started_at: iso(Store.ts(r)), duration_s: Math.round(r.a.dur || 0),
      distance_m: isFinite(r.a.dist) ? r.a.dist : null, metrics, gps: gps || null, raw_path: path, source: Store.src(r),
    };
    const { data, error } = await sb.from('sessions').upsert(row, { onConflict: 'user_id,started_at,mode' }).select('updated_at').single();
    if (error) throw error;
    // o registro pode ter mudado (reprocessado) ou sumido (apagado/juntado) enquanto subia
    const cur = await Store.get(r.id);
    if (!cur) { await deleteRemote({ uid, ts: Store.ts(r), mode: r.a.mode, path }); return; }
    if ((cur.rev || 0) !== (r.rev || 0)) return;
    cur.synced = true; cur.raw_path = path; cur.cloudAt = data && data.updated_at; cur.ts = Store.ts(cur);
    await Store.put(cur);
  }
  async function pushAll() {
    const l = (await Store.all()).filter(r => !r.synced && r.a);
    for (const r of l) await pushOne(r);
  }

  /* ---------- baixa ---------- */
  async function fetchRows() {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('sessions')
        .select('mode,started_at,duration_s,distance_m,metrics,gps,raw_path,source,updated_at')
        .order('started_at', { ascending: false }).range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }
  async function pull() {
    const rows = await fetchRows();
    const local = await Store.all();
    const byKey = new Map(local.filter(r => r.a).map(r => [Store.keyOf(r), r]));
    const gone = new Set(ops().map(o => Store.key(o.ts, o.mode)));
    const remote = new Set();
    let changed = false, again = false;
    for (const row of rows) {
      const t = Math.round(Date.parse(row.started_at) / 1000), k = Store.key(t, row.mode);
      remote.add(k);
      if (gone.has(k)) continue;
      const a = { ...(row.metrics || {}) };
      if (row.gps) a.gps = row.gps;
      const r = byKey.get(k);
      if (!r) {
        await Store.put({ id: 'cloud-' + t + '-' + row.mode, name: (row.raw_path || '').split('/').pop().replace(/^\d+-/, '') || 'nuvem',
          raw: null, a, ts: t, src: row.source, rev: 0, synced: true, raw_path: row.raw_path, cloudAt: row.updated_at });
        changed = true;
      } else if (r.synced && row.updated_at && r.cloudAt && Date.parse(row.updated_at) > Date.parse(r.cloudAt)) {
        r.a = a; r.cloudAt = row.updated_at; r.raw_path = row.raw_path || r.raw_path;   // reprocessado em outro aparelho
        await Store.put(r); changed = true;
      }
    }
    for (const r of local) {
      if (!r.a || !r.synced || remote.has(Store.keyOf(r))) continue;
      if (!r.raw) await Store.del(r.id);                       // apagado na nuvem por outro aparelho
      else { r.synced = false; await Store.put(r); again = true; }  // temos o bruto: manda de novo
      changed = true;
    }
    return { changed, again };
  }

  /* ---------- fator de calibração da passada ---------- */
  async function syncProfile() {
    // weight_kg vem da migração 2 — se ela ainda não rodou, sincroniza só a calibração
    let hasW = true, { data, error } = await sb.from('profile').select('calib,weight_kg,updated_at').maybeSingle();
    if (error && /weight_kg/.test(error.message || '')) { hasW = false; ({ data, error } = await sb.from('profile').select('calib,updated_at').maybeSingle()); }
    if (error) throw error;
    const localAt = +localStorage.getItem('calibAt') || 0, remoteAt = data ? Date.parse(data.updated_at) : 0;
    if (data && remoteAt > localAt && data.calib > 0) {
      calibHooks.set(data.calib); if (hasW && data.weight_kg > 0) weightHooks.set(data.weight_kg);
      localStorage.setItem('calibAt', String(remoteAt));
    } else if (localAt > remoteAt) {
      const row = { user_id: user.id, calib: calibHooks.get(), updated_at: new Date(localAt).toISOString() };
      if (hasW) row.weight_kg = weightHooks.get() || null;
      const { error: e2 } = await sb.from('profile').upsert(row);
      if (e2) throw e2;
    }
  }

  /* ---------- laço de sincronização (uma por vez) ---------- */
  let running = null, rerun = false, onData = () => {};
  async function countPending() {
    const l = await Store.all();
    st.pending = (user ? l.filter(r => r.a && !r.synced).length : 0) + (user ? ops().length : 0);
  }
  function kick() {
    if (!enabled) return Promise.resolve();
    if (running) { rerun = true; return running; }
    running = (async () => {
      do {
        rerun = false;
        if (!user || !navigator.onLine) break;
        st.busy = true; emit();
        try {
          await drainOps();
          await pushAll();
          const p = await pull();
          await syncProfile();
          if (p.again) rerun = true;
          st.error = ''; st.lastOk = Date.now();
        } catch (e) {
          st.error = (e && (e.message || e.error_description)) || String(e);
          rerun = false;
        }
      } while (rerun);
      st.busy = false; await countPending(); emit();
      onData();
      running = null;
    })();
    return running;
  }

  /* ---------- login por e-mail e senha ---------- */
  async function signIn(email, password) {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }
  /* devolve true se já entrou; false se o Supabase pediu confirmação por e-mail */
  async function signUp(email, password) {
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) throw error;
    if (data && data.user && Array.isArray(data.user.identities) && !data.user.identities.length) {
      throw new Error('User already registered');
    }
    return !!(data && data.session);
  }
  async function signOut() { await sb.auth.signOut(); }

  async function fetchRaw(r) {
    if (!enabled || !user) throw new Error('Entre na sua conta pra baixar o bruto da nuvem.');
    if (!r.raw_path) throw new Error('Essa atividade não tem bruto salvo.');
    const { data, error } = await sb.storage.from('raw').download(r.raw_path);
    if (error) throw error;
    return data.arrayBuffer();
  }

  /* ---------- link de leitura (chave aleatória no perfil) ---------- */
  async function getShare() {
    if (!enabled || !user) return null;
    const { data, error } = await sb.from('profile').select('share_token').maybeSingle();
    if (error) throw error;
    return data && data.share_token || null;
  }
  async function setShare(on) {
    if (!enabled || !user) throw new Error('Entre na sua conta primeiro.');
    let tok = null;
    if (on) {
      const b = crypto.getRandomValues(new Uint8Array(24));
      tok = btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');   // 32 caracteres
    }
    let tz = null; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) {}
    const { error } = await sb.from('profile').upsert({ user_id: user.id, share_token: tok, share_tz: tz });
    if (error) throw error;
    return tok;
  }

  function init(opts) {
    onData = opts.onData || onData;
    if (opts.calib) calibHooks = opts.calib;
    if (opts.weight) weightHooks = opts.weight;
    if (!enabled) { emit(); return; }
    sb.auth.onAuthStateChange((ev, session) => {
      const nu = session ? session.user : null;
      const changed = (nu && nu.id) !== (user && user.id);
      user = nu;
      if (changed) { countPending().then(emit); if (user) setTimeout(kick, 0); } else emit();
    });
    addEventListener('online', () => kick());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
    setInterval(() => { if (user && (st.pending || st.error)) kick(); }, 60000);
  }

  return {
    enabled, init, kick, queueDelete, signIn, signUp, signOut, fetchRaw, getShare, setShare,
    get user() { return user; }, get state() { return { enabled, user, ...st }; },
    subscribe(f) { subs.push(f); f({ enabled, user, ...st }); },
    refreshCount: () => countPending().then(emit),
  };
})();
