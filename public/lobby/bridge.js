/* ==========================================================================
   CPC bridge: real-time messaging, local fallback store and UI helpers shared by
   the TV screen (index.html) and the phone app (join.html).

   Transport
     1. Server-Sent Events through the event server (GET /cpc/events, POST /cpc/send).
        Works across devices on the venue network.
     2. Fallback: BroadcastChannel (same browser only – used for demos with no server).

   Messages
     phone -> TV   join {seat, token, id, name} · ready {seat, id} · leave {seat, id} · hello {}
     TV -> phone   ack {seat, id, ok, reason} · state {phase, seats, count, live, board} · results {seat:{...}} · reset {}
     server -> all sensors {link, r1:{speed,cadence}, r2:{...}} · board-cleared {}
   Scoring: energy in kJ over the sprint (the race display integrates power over time).
   ========================================================================== */
var CPC = (function () {
  var listeners = [], mode = 'pending', queue = [], bc = null, es = null;

  function deliver(m) { if (!m || !m.type) return; listeners.forEach(function (fn) { try { fn(m.type, m.data || {}); } catch (e) { console.error(e); } }); }
  function useBC() {
    if (mode === 'sse' || mode === 'bc') return;
    mode = 'bc';
    try { bc = new BroadcastChannel('cpc-v1'); bc.onmessage = function (e) { deliver(e.data); }; } catch (e) { bc = null; }
    flush();
  }
  function flush() { var q = queue; queue = []; q.forEach(function (m) { post(m); }); }
  function post(m) {
    if (mode === 'sse') fetch('/cpc/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m), keepalive: true }).catch(function () {});
    else if (mode === 'bc' && bc) bc.postMessage(m);
    else queue.push(m);
  }
  if (/^https?:$/.test(location.protocol) && 'EventSource' in window) {
    es = new EventSource('/cpc/events');
    es.onopen = function () { if (mode === 'pending') { mode = 'sse'; flush(); } };
    es.onmessage = function (e) { try { deliver(JSON.parse(e.data)); } catch (err) { /* ignore */ } };
    es.onerror = function () { if (mode === 'pending') { es.close(); useBC(); } };
    setTimeout(function () { if (mode === 'pending') { es.close(); useBC(); } }, 2500);
  } else useBC();

  function send(type, data) { post({ type: type, data: data || {}, t: Date.now() }); }
  function on(fn) { listeners.push(fn); }

  /* ---- storage (never throws) ---- */
  function read(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  /* ---- identity (phone) ---- */
  function uid() { var a = crypto.getRandomValues(new Uint32Array(2)); return Array.from(a, function (n) { return n.toString(36); }).join(''); }
  /* sfx: test deployments give each bike its own identity so one browser can register two riders */
  function meKey(sfx) { return 'cpc-me' + (sfx ? '-' + sfx : ''); }
  function me(sfx) { var m = read(meKey(sfx), null); if (!m) { m = { id: uid(), name: '' }; write(meKey(sfx), m); } return m; }
  function setName(n, sfx) { var m = me(sfx); m.name = n; write(meKey(sfx), m); return m; }

  /* ---- leaderboard: best ride per participant. The server keeps the real one;
          this local copy is only the fallback when no server is reachable (demos). ---- */
  function board() { return read('cpc-board', []).sort(function (a, b) { return b.energy - a.energy; }); }
  function record(id, name, energy, avg, peak) {
    var b = read('cpc-board', []), row = null;
    b.forEach(function (r) { if (r.id === id) row = r; });
    var best = !row || energy > row.energy;
    if (!row) { row = { id: id, name: name, energy: energy, avg: avg, peak: peak, races: 0 }; b.push(row); }
    row.name = name; row.races = (row.races || 0) + 1;
    if (best) { row.energy = energy; row.avg = avg; row.peak = peak; row.at = Date.now(); }
    write('cpc-board', b);
    return { best: best };
  }
  function rankOf(id) { var b = board(); for (var i = 0; i < b.length; i++) if (b[i].id === id) return i + 1; return 0; }

  /* ---- personal history (phone) ---- */
  function history() { return read('cpc-history', []); }
  function addHistory(s) { var h = history(); h.unshift(s); write('cpc-history', h.slice(0, 50)); }

  /* ---- sample rows: shown only until the first real result ---- */
  var SAMPLE = [['Aarav Shah', 19.8], ['Diya Patel', 18.4], ['Kabir Mehta', 17.0], ['Ishita Desai', 16.0], ['Vihaan Joshi', 14.8],
    ['Anaya Trivedi', 13.6], ['Reyansh Parmar', 12.6], ['Saanvi Rana', 11.6], ['Arjun Vyas', 10.5], ['Myra Bhatt', 9.5]]
    .map(function (r, i) { return { id: 's' + i, name: r[0], energy: r[1] }; });

  /* ---- monogram avatar ---- */
  var GRADS = ['linear-gradient(145deg,#3a47b0,#1a2468)', 'linear-gradient(145deg,#2aa3b0,#1a6098)', 'linear-gradient(145deg,#f08a1e,#c94c25)',
    'linear-gradient(145deg,#2f6fb0,#232c78)', 'linear-gradient(145deg,#24a0a9,#1f6e7a)', 'linear-gradient(145deg,#5161c9,#2c3796)'];
  function hash(s) { var h = 7; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  function initials(n) { var p = String(n || '?').trim().split(/\s+/); return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase(); }
  function esc(t) { return String(t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mono(name, cls) { return '<span class="mono' + (cls ? ' ' + cls : '') + '" style="--mg:' + GRADS[hash(String(name)) % GRADS.length] + '" aria-hidden="true">' + esc(initials(name)) + '</span>'; }

  /* ---- UI helpers ---- */
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  /* count a number from its current value to `to` (dp = decimals) */
  function tween(el, to, dur, dp) {
    if (!el) return;
    dp = dp || 0;
    var from = el.dataset.v === undefined ? to : +el.dataset.v, f = function (x) { return x.toFixed(dp); };
    el.dataset.v = to;
    if (from === to || reduce) { el.textContent = f(to); return; }
    var t0 = performance.now(); dur = dur || 450;
    cancelAnimationFrame(el._raf);
    (function step(t) {
      var k = Math.min((t - t0) / dur, 1);
      el.textContent = f(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) el._raf = requestAnimationFrame(step);
    })(t0);
  }
  /* keyed list update with FLIP: rows slide to their new position */
  function flip(list, items, o) {
    var scale = o.scale ? o.scale() : 1, old = {};
    Array.prototype.forEach.call(list.children, function (el) { old[el.dataset.key] = { el: el, top: el.getBoundingClientRect().top }; });
    var keep = {}, els = items.map(function (it, i) {
      var k = String(o.key(it)), rec = old[k], el = rec ? rec.el : document.createElement(o.tag || 'li');
      if (!rec) { el.dataset.key = k; el.innerHTML = o.html(it, i); el._new = true; }
      el.className = o.cls(it, i);
      o.update(el, it, i);
      keep[k] = 1; return el;
    });
    Object.keys(old).forEach(function (k) { if (!keep[k]) old[k].el.remove(); });
    els.forEach(function (el) { list.appendChild(el); });
    if (reduce) return;
    els.forEach(function (el) {
      var rec = old[el.dataset.key];
      if (el._new) { el._new = false; el.animate([{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'none' }], { duration: 500, easing: 'cubic-bezier(.2,.8,.2,1)' }); return; }
      var dy = (rec.top - el.getBoundingClientRect().top) / scale;
      if (Math.abs(dy) > 1) el.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: 650, easing: 'cubic-bezier(.2,.8,.2,1)' });
    });
  }
  var ARROW = { up: '<svg viewBox="0 0 10 10"><path d="M5 1 9.5 8h-9z"/></svg>', down: '<svg viewBox="0 0 10 10"><path d="M5 9 .5 2h9z"/></svg>' };
  function delta(d) { return d ? '<span class="delta ' + (d > 0 ? 'up' : 'down') + '">' + ARROW[d > 0 ? 'up' : 'down'] + Math.abs(d) + '</span>' : ''; }

  return { send: send, on: on, mode: function () { return mode; }, me: me, setName: setName, board: board, record: record, rankOf: rankOf,
    history: history, addHistory: addHistory, SAMPLE: SAMPLE, mono: mono, esc: esc, read: read, write: write, tween: tween, flip: flip, delta: delta };
})();
