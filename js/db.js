// db.js - IndexedDB. Everything the user makes (waypoints, tracks, log entries)
// is written here first, so writes resolve when the transaction is complete
// (on disk), not when the request succeeds.
//
// Record ids are device_id + uuid, so records from different devices never collide.
// Waypoints, tracks and log entries carry `modified`: when backups are merged, the
// newer copy of a record wins. Deleting one of these marks it `deleted` rather than
// erasing it, so a merge cannot bring it back and nothing is destroyed by a slip.

const DB = (() => {
  const NAME = 'winter';
  const VERSION = 3;             // 2: track points indexed by device and time; 3: samples
  const STORES = ['meta', 'waypoints', 'tracks', 'track_points', 'events', 'ops', 'ref_points', 'tags', 'samples'];
  const EDITABLE = new Set(['waypoints', 'tracks', 'events', 'ops', 'samples']);
  let h = null, opening = null;
  const listeners = [];
  const changed = (store) => { for (const fn of listeners) fn(store); };

  function open() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const r = indexedDB.open(NAME, VERSION);
      r.onupgradeneeded = () => {
        for (const s of STORES) {
          const os = r.result.objectStoreNames.contains(s) ? r.transaction.objectStore(s) : r.result.createObjectStore(s, { keyPath: 'id' });
          if (s !== 'track_points') continue;
          if (!os.indexNames.contains('track_id')) os.createIndex('track_id', 'track_id');
          if (!os.indexNames.contains('device_ts')) os.createIndex('device_ts', ['device_id', 'ts']);
        }
      };
      r.onsuccess = () => {
        h = r.result;
        h.onclose = () => { h = null; };            // the browser dropped the connection: the next call reopens it
        h.onversionchange = () => { h.close(); h = null; };
        resolve();
      };
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('the database is open in another tab of an older version; close other WINTER tabs'));
    }).finally(() => { opening = null; });
    return opening;
  }

  function once(store, mode, fn) {
    return new Promise((resolve, reject) => {
      // 'strict': the write is flushed to disk before it counts as done, so a crash
      // or power loss right after cannot lose it. Writes here are small and few.
      const t = mode === 'readwrite' ? h.transaction(store, mode, { durability: 'strict' }) : h.transaction(store, mode);
      const q = fn(t.objectStore(store));
      t.oncomplete = () => resolve(q && 'result' in q ? q.result : undefined);
      t.onerror = t.onabort = () => reject(t.error || new Error('database write failed'));
    });
  }
  async function run(store, mode, fn) {
    if (!h) await open();
    try { return await once(store, mode, fn); } catch (err) {
      if (err.name !== 'InvalidStateError') throw err;     // a closed connection: nothing was written yet, so try again
      h = null;
      await open();
      return once(store, mode, fn);
    }
  }

  async function put(store, rec) {
    // Always later than the copy being changed, even if that was made on a device with a fast clock
    if (EDITABLE.has(store)) rec.modified = Math.max(Date.now(), (rec.modified || 0) + 1);
    await run(store, 'readwrite', (s) => { s.put(rec); });
    changed(store);
    return rec;
  }
  const putMany = (store, recs) => run(store, 'readwrite', (s) => { for (const r of recs) s.put(r); }).then(() => changed(store));
  const getAll = (store) => run(store, 'readonly', (s) => s.getAll());
  const getLive = (store) => getAll(store).then((recs) => recs.filter((r) => !r.deleted));
  const get = (store, id) => run(store, 'readonly', (s) => s.get(id));
  const del = (store, id) => run(store, 'readwrite', (s) => { s.delete(id); });
  const markDeleted = (store, rec) => { const { n, km, first, last, pts, ...r } = rec; return put(store, { ...r, deleted: Date.now() }); };   // without the track list's own sums
  const clear = (store) => run(store, 'readwrite', (s) => { s.clear(); });
  const pointsOf = (trackId) => run('track_points', 'readonly', (s) => s.index('track_id').getAll(trackId));

  // Recorded points by device and time, so that one day can be read without the rest (there can
  // be a million after a few surveys). Points of an imported GPX have no device and are not here.
  const span = (device, from, to) => IDBKeyRange.bound([device, from], [device, to], false, true);
  const byTime = (fn) => run('track_points', 'readonly', (s) => fn(s.index('device_ts')));
  const firstPoint = (device, from = 0, to = Infinity) => byTime((i) => i.get(span(device, from, to)));
  const lastPointAt = (device) => byTime((i) => i.openKeyCursor(span(device, 0, Infinity), 'prev')).then((c) => (c ? c.key[1] : null));
  const countPoints = (device, from = 0, to = Infinity) => byTime((i) => i.count(span(device, from, to)));
  async function pointDevices() {
    const out = [];
    for (let p = await byTime((i) => i.get(IDBKeyRange.lowerBound(['']))); p; p = await byTime((i) => i.get(IDBKeyRange.lowerBound([p.device_id, []])))) out.push(p.device_id);
    return out;
  }
  async function pointsBetween(from = 0, to = Infinity, devices = null) {
    const lists = [];
    for (const d of devices || await pointDevices()) lists.push(await byTime((i) => i.getAll(span(d, from, to))));
    return lists.flat();
  }

  // Records from another device's backup: add the new ones; replace one already here
  // only with a later edit of it
  async function merge(store, recs) {
    const n = { added: 0, updated: 0 };
    await run(store, 'readwrite', (s) => {
      n.added = n.updated = 0;
      for (const r of recs) {
        const g = s.get(r.id);
        g.onsuccess = () => {
          const old = g.result;
          if (!old) { s.put(r); n.added++; } else if (EDITABLE.has(store) && (r.modified || 0) > (old.modified || 0)) { s.put(r); n.updated++; }
        };
      }
    });
    if (n.added || n.updated) changed(store);
    return n;
  }

  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

  // One config row: device id (made once) and a human device name
  async function config() {
    let c = await get('meta', 'config');
    if (!c) { c = { id: 'config', device_id: uuid().slice(0, 8), device_label: '' }; await put('meta', c); }
    return c;
  }

  return { STORES, open, put, putMany, getAll, getLive, get, del, markDeleted, clear, pointsOf, firstPoint, lastPointAt, countPoints, pointDevices, pointsBetween, merge, uuid, config,
    onChange: (fn) => listeners.push(fn), _close: () => h && h.close() };
})();
