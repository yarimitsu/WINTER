// db.js - IndexedDB. Everything the user makes (waypoints, tracks, log entries)
// lives only here until exported, so writes resolve when the transaction is
// complete (on disk), not when the request succeeds.
//
// Record ids are device_id + uuid, so backups from the tablet and the laptop can
// be merged with a plain put().

const DB = (() => {
  const NAME = 'winter';
  const VERSION = 1;
  const STORES = ['meta', 'waypoints', 'tracks', 'track_points', 'events', 'ops', 'ref_points', 'tags'];
  let h = null;

  function open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(NAME, VERSION);
      r.onupgradeneeded = () => {
        for (const s of STORES) {
          if (r.result.objectStoreNames.contains(s)) continue;
          const os = r.result.createObjectStore(s, { keyPath: 'id' });
          if (s === 'track_points') os.createIndex('track_id', 'track_id');
        }
      };
      r.onsuccess = () => { h = r.result; resolve(); };
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('the database is open in another tab of an older version; close other WINTER tabs'));
    });
  }

  function run(store, mode, fn) {
    return new Promise((resolve, reject) => {
      // 'strict': the write is flushed to disk before it counts as done, so a crash
      // or power loss right after cannot lose it. Writes here are small and few.
      const t = mode === 'readwrite' ? h.transaction(store, mode, { durability: 'strict' }) : h.transaction(store, mode);
      const q = fn(t.objectStore(store));
      t.oncomplete = () => resolve(q && 'result' in q ? q.result : undefined);
      t.onerror = t.onabort = () => reject(t.error || new Error('database write failed'));
    });
  }

  const put = (store, rec) => run(store, 'readwrite', (s) => { s.put(rec); }).then(() => rec);
  const putMany = (store, recs) => run(store, 'readwrite', (s) => { for (const r of recs) s.put(r); });
  const getAll = (store) => run(store, 'readonly', (s) => s.getAll());
  const get = (store, id) => run(store, 'readonly', (s) => s.get(id));
  const del = (store, id) => run(store, 'readwrite', (s) => { s.delete(id); });
  const clear = (store) => run(store, 'readwrite', (s) => { s.clear(); });
  const count = (store) => run(store, 'readonly', (s) => s.count());
  const pointsOf = (trackId) => run('track_points', 'readonly', (s) => s.index('track_id').getAll(trackId));
  function delPointsOf(trackId) {
    return run('track_points', 'readwrite', (s) => {
      s.index('track_id').openKeyCursor(IDBKeyRange.only(trackId)).onsuccess = (e) => {
        const c = e.target.result;
        if (c) { s.delete(c.primaryKey); c.continue(); }
      };
    });
  }

  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

  // One config row: device id (made once) and a human device name
  async function config() {
    let c = await get('meta', 'config');
    if (!c) { c = { id: 'config', device_id: uuid().slice(0, 8), device_label: '' }; await put('meta', c); }
    return c;
  }

  return { STORES, open, put, putMany, getAll, get, del, clear, count, pointsOf, delPointsOf, uuid, config };
})();
