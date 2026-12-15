/* IndexedDB local — continua sendo a primeira parada de tudo (offline-first).
 * Banco "rastreador", store "s", keyPath "id".
 * Registro: { id, name, raw: ArrayBuffer|null, a: análise, ts: início unix (s),
 *             src: 'stick'|'ao vivo'|'stick+ao vivo', rev, synced, raw_path, cloudAt }
 * raw === null → atividade que veio da nuvem; o bruto é baixado sob demanda. */
const Store = (() => {
  const db = new Promise((res, rej) => {
    const r = indexedDB.open('rastreador', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('s', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const tx = async (mode, fn) => {
    const d = await db;
    return new Promise((res, rej) => {
      const t = d.transaction('s', mode), st = t.objectStore('s'); let out;
      const q = fn(st); if (q) q.onsuccess = () => { out = q.result; };
      t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  };
  const all = () => tx('readonly', s => s.getAll());
  const get = id => tx('readonly', s => s.get(id));
  const put = o => tx('readwrite', s => { s.put(o); });
  const del = id => tx('readwrite', s => { s.delete(id); });

  /* início (unix s) de um registro, inclusive dos antigos que não tinham "ts" */
  const ts = r => r.ts || (r.a && r.a.start) || parseInt(String(r.id).replace(/^live-/, ''), 10) || 0;
  const src = r => r.src || (String(r.id).startsWith('live-') ? 'ao vivo' : 'stick');
  const key = (t, mode) => t + '|' + mode;
  const keyOf = r => key(ts(r), r.a.mode);
  return { all, get, put, del, ts, src, key, keyOf };
})();
