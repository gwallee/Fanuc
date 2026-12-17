/* Where the program libraries are kept: one JSON string per library id, in
 * IndexedDB. localStorage holds about 5 million characters for the whole
 * site, which seven to ten robots' listings fill, and its failure was silent.
 *
 * Everything is read into memory once at startup, so get() stays synchronous
 * for the page; put/move/remove update the memory at once and write behind.
 *
 * Libraries an older build left in localStorage are carried over on open, and
 * their keys removed only after IndexedDB has committed them. A library found
 * in both places is merged (localStorage's copy of a program wins: only an
 * older build writes there, so it is the later one) — nothing is dropped.
 *
 * Without IndexedDB the store falls back to localStorage, as before. Either
 * way a write that fails is reported through onStatus, never swallowed. */
(function (global) {
  'use strict';

  var DB_NAME = 'fanuc-tp-studio', TABLE = 'libraries';

  function parse(s) {
    try {
      var d = JSON.parse(s);
      return d && typeof d === 'object' && !Array.isArray(d) ? d : null;
    } catch (e) { return null; }
  }

  /* Programs of both, the older build's copy winning. */
  function merge(kept, legacy) {
    var out = {};
    [parse(kept), parse(legacy)].forEach(function (lib) {
      if (lib) Object.keys(lib).forEach(function (n) { out[n] = lib[n]; });
    });
    return JSON.stringify(out);
  }

  /* opts: { prefix, db (its name, if not the programs'), indexedDB, localStorage, channel, timeout,
   *         onStatus(error|null) }. Resolves to the store, never rejects. */
  function open(opts) {
    var idb = opts.indexedDB, ls = opts.localStorage, channel = opts.channel;
    var onStatus = opts.onStatus || function () {};
    var db = null, opening = null, cache = {}, failed = {}, tail = Promise.resolve();

    function openDb() {
      if (!opening) opening = openOnce().then(function (d) { opening = null; return d; }, function (e) { opening = null; throw e; });
      return opening;
    }

    function openOnce() {
      return new Promise(function (resolve, reject) {
        var late = false;
        var timer = setTimeout(function () { late = true; reject(new Error('IndexedDB did not answer')); }, opts.timeout || 5000);
        var req = idb.open(opts.db || DB_NAME, 1);
        req.onupgradeneeded = function () { req.result.createObjectStore(TABLE); };
        req.onerror = function () { clearTimeout(timer); reject(req.error || new Error('IndexedDB would not open')); };
        req.onsuccess = function () {
          clearTimeout(timer);
          if (late) { req.result.close(); return; }
          // the browser can drop a connection; the next write opens a new one
          req.result.onclose = function () { db = null; };
          req.result.onversionchange = function () { req.result.close(); db = null; };
          db = req.result;
          resolve(db);
        };
      });
    }

    function readAll() {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(TABLE, 'readonly'), t = tx.objectStore(TABLE);
        var keys = t.getAllKeys(), vals = t.getAll();
        tx.oncomplete = function () {
          keys.result.forEach(function (k, i) { cache[k] = vals.result[i]; });
          resolve();
        };
        tx.onerror = tx.onabort = function () { reject(tx.error || new Error('IndexedDB read failed')); };
      });
    }

    /* One transaction for these ids, each written as the memory has it NOW (so
     * a write held up by a reopen can never put an older copy back) or removed
     * when the memory no longer has it. On an open connection the requests go
     * out in this same turn, so a reload right after still commits. */
    function transact(ids) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(TABLE, 'readwrite'), t = tx.objectStore(TABLE);
        tx.oncomplete = function () { resolve(); };
        tx.onabort = function () { reject(tx.error || new Error('IndexedDB write failed')); };
        ids.forEach(function (id) { if (cache[id] === undefined) t.delete(id); else t.put(cache[id], id); });
        if (tx.commit) tx.commit();
      });
    }

    function writeDb(ids) {
      if (!db) return openDb().then(function () { return transact(ids); });
      return transact(ids).catch(function (e) {
        if (!e || e.name !== 'InvalidStateError') throw e;   // only a dead connection is worth a second go
        return openDb().then(function () { return transact(ids); });
      });
    }

    function writeLocal(ids) {
      return new Promise(function (resolve) {
        ids.forEach(function (id) {
          if (cache[id] === undefined) ls.removeItem(opts.prefix + id); else ls.setItem(opts.prefix + id, cache[id]);
        });
        resolve();
      });
    }

    function write(ids) {
      var p = (store.mode === 'idb' ? writeDb : writeLocal)(ids).then(function () {
        var had = Object.keys(failed).length;
        ids.forEach(function (id) { delete failed[id]; });
        if (had && !Object.keys(failed).length) onStatus(null);
        if (channel) try { channel.postMessage(ids.map(function (id) { return [id, cache[id] === undefined ? null : cache[id]]; })); } catch (e) { /* the other tabs stay as they are */ }
      }, function (e) {
        ids.forEach(function (id) { failed[id] = true; });
        onStatus(e || new Error('write failed'));
      });
      tail = Promise.all([tail, p]);
      return p;
    }

    var store = {
      mode: 'idb',
      ids: function () { return Object.keys(cache); },
      get: function (id) { return cache[id] === undefined ? null : parse(cache[id]); },
      put: function (id, data) {
        var s = JSON.stringify(data);
        if (cache[id] === s && !failed[id]) return Promise.resolve();
        cache[id] = s;
        return write([id]);
      },
      move: function (id, next) {
        if (cache[id] === undefined || id === next) return Promise.resolve();
        cache[next] = cache[id];
        delete cache[id];
        return write([next, id]);
      },
      remove: function (id) {
        if (cache[id] === undefined) return Promise.resolve();
        delete cache[id];
        return write([id]);
      },
      flush: function () { return tail; }
    };

    function legacy() {
      var found = {};
      try {
        for (var i = 0; i < ls.length; i++) {
          var k = ls.key(i);
          if (k && k.indexOf(opts.prefix) === 0) found[k.slice(opts.prefix.length)] = ls.getItem(k);
        }
      } catch (e) { /* no localStorage: nothing to carry over */ }
      return found;
    }

    function carryOver() {
      var old = legacy();
      var ids = Object.keys(old).filter(function (id) { return parse(old[id]); });   // unreadable: left where it is
      if (!ids.length) return;
      ids.forEach(function (id) { cache[id] = merge(cache[id], old[id]); });
      return write(ids).then(function () {
        ids.forEach(function (id) {
          if (!failed[id]) try { ls.removeItem(opts.prefix + id); } catch (e) { /* carried over again next time, harmless */ }
        });
      });
    }

    if (channel) channel.onmessage = function (ev) {
      (ev.data || []).forEach(function (op) { if (op[1] === null) delete cache[op[0]]; else cache[op[0]] = op[1]; });
    };

    var opened;
    try { opened = idb ? openDb().then(readAll) : Promise.reject(new Error('this browser has no IndexedDB')); }
    catch (e) { opened = Promise.reject(e); }
    return opened.then(carryOver, function (e) {
      store.mode = 'local';
      store.fallback = e;
      cache = legacy();
    }).then(function () { return store; });
  }

  /* Which register / I-O values stand beside a library, and where they come
   * from. A connected robot speaks for its own library only: its values on
   * another robot's programs are plausible, wrong and silent. Otherwise the
   * backup folder just read (dirExtern), else the last values kept for this
   * library. live = the robot's own, the only ones that may be edited.
   * kind: 'registers' | 'posregs' | 'strregs' | 'io'. */
  function valuesFor(kind, library, robot, dirExtern, saved) {
    var out = { rows: null, live: false, source: null, at: null, error: null, loading: false };
    if (robot && robot.ip && robot.ip === library) {
      var got = kind === 'io' ? robot.ioState : robot[kind];
      if (got && !got.error) {
        out.rows = got;
        out.live = true;
        out.source = 'robot ' + robot.ip;
        out.at = (robot.readAt && robot.readAt[kind]) || null;
      }
      out.error = (kind === 'io' ? robot.rawIO && robot.rawIO.error : got && got.error) || (!out.rows && robot.error) || null;
      out.loading = kind === 'io' ? !!robot.ioLoading : !got && !out.error;
    }
    if (out.rows) return out;
    var dx = dirExtern && dirExtern.lib === library ? dirExtern : null, kept = saved && saved[kind];
    if (dx && dx[kind] && dx[kind].length) { out.rows = dx[kind]; out.source = dx.source; }
    else if (kept && kept.rows && kept.rows.length) { out.rows = kept.rows; out.source = kept.from; out.at = kept.at; }
    return out;
  }

  /* Where a program came from, short enough for a sidebar row. */
  function sourceOf(origin) {
    var o = origin || {}, dir;
    if (o.type === 'robot') return 'from ' + o.ip;
    if (o.type === 'dir') {
      dir = String(o.path || '').split(/[\\/]+/).filter(Boolean).slice(0, -1);
      while (dir.length > 1 && /^(MD|MC|MF|FR|RD|UD1|UT1|TEMP)$/i.test(dir[dir.length - 1])) dir.pop();   // a device folder names nothing
      return dir.length ? 'from ' + dir[dir.length - 1] : 'from a folder';
    }
    if (o.folder) return 'from ' + o.folder;
    if (o.type === 'new') return o.copyOf ? 'copy of ' + o.copyOf : 'new program';
    return 'imported file';
  }

  /* The programs whose source is not their library's own, name -> text; the
   * rest would only repeat what the library picker says. programs: name ->
   * {origin}. A robot's library is its own address; a backup's is wherever
   * most of it came from (it may have been renamed since); Local files has no
   * source of its own, so there it shows only once they are mixed. */
  function foreignSources(programs, kind, ip) {
    var src = {}, count = {}, own = null, out = {}, names = Object.keys(programs);
    names.forEach(function (n) {
      src[n] = sourceOf(programs[n].origin);
      count[src[n]] = (count[src[n]] || 0) + 1;
    });
    if (kind === 'robot') own = 'from ' + ip;
    else if (kind === 'backup' || Object.keys(count).length === 1) {
      own = Object.keys(count).sort(function (a, b) { return count[b] - count[a]; })[0];
    }
    names.forEach(function (n) {
      var plain = kind === 'local' && (src[n] === 'imported file' || src[n] === 'new program');
      if (src[n] !== own && !plain) out[n] = src[n];
    });
    return out;
  }

  var api = { open: open, merge: merge, valuesFor: valuesFor, foreignSources: foreignSources };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.LibStore = api;
})(typeof window !== 'undefined' ? window : globalThis);
