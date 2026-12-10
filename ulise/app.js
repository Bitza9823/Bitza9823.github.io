// Ulise · aplicația de pe telefon. Analiza vine de la scanner (data.json, la câteva minute), prețurile la secundă
// direct de la Binance. Nu cumpără și nu vinde nimic: tu cumperi și vinzi în Binance, Ulise doar analizează și anunță.
const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
const DATA_URL = LOCAL ? './_local/data.json' : 'https://raw.githubusercontent.com/Bitza9823/Bitza9823.github.io/ulise-data/data.json';
const BN = 'https://data-api.binance.vision';
const WS_URLS = ['wss://data-stream.binance.vision/stream', 'wss://stream.binance.com:9443/stream'];
const APP_URL = 'https://bitza9823.github.io/ulise/';
const NTFY = 'https://ntfy.sh/';
const QC = { C: 'USDC', E: 'EUR', T: 'USDT' };
const ALIAS = { aur: 'PAXG', gold: 'PAXG', xau: 'PAXG' };
const MIN = 60e3, HOUR = 60 * MIN;
const MENU_SVG = '<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M2 5h16M2 10h16M2 15h16" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>';

/* ---------- memorie (pe telefon) ---------- */
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem('ulise.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('ulise.' + k, JSON.stringify(v)); } catch { /* memorie plină */ } },
};
const S = { pos: LS.get('pos', []), trk: LS.get('trk', {}), cfg: { tg: 5, tr: 3, min: 0.9, ...LS.get('cfg', {}) }, code: LS.get('code', ''), v: LS.get('v', 0) };
const cm = /[#&]cod=([a-z0-9_-]{6,64})/i.exec(location.hash);
if (cm) { S.code = cm[1]; LS.set('code', S.code); history.replaceState(null, '', location.pathname); }
let D = LS.get('data', null);
if (D?.v !== 2) D = null;
const save = () => { LS.set('pos', S.pos); LS.set('trk', S.trk); LS.set('cfg', S.cfg); LS.set('code', S.code); LS.set('v', S.v); };

/* ---------- unelte ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : '#');
const nf = (x) => (Number.isFinite(x) ? new Intl.NumberFormat('ro-RO', { maximumSignificantDigits: 6 }).format(x) : '—');
const pc = (x, d = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(d).replace('.', ',') + '%' : '—');
const pc0 = (x) => Math.round(x * 100) + '%';
const when = (t) => new Intl.DateTimeFormat('ro-RO', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(t);
const K = () => `${S.cfg.tg}_${S.cfg.tr}`;
const coin = (b) => D?.c.find((c) => c.b === b);
const tpick = (b) => D?.team?.picks?.find((p) => p.b === b);
const px = (s, d) => live.get(s)?.c ?? d;
// „1.234,5” sau „1234.5” → 1234,5; arătăm numărul înțeles sub câmp, ca să se vadă orice greșeală
function parsePrice(s) {
  s = String(s).trim().replace(/\s/g, '');
  const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
  s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  const x = +s;
  return x > 0 ? x : NaN;
}
const quotesOf = (b) => (coin(b)?.q || D?.uni.find((x) => x[0] === b)?.[1] || 'T').split('').map((x) => QC[x]).filter(Boolean);
function toast(title, body, ms = 6000) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<b>${esc(title)}</b>${esc(body)}`;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), ms);
}

/* ---------- notificări + sincronizarea cu serverul (prin ntfy) ---------- */
function push(title, message, priority = 4) {
  if (!S.code) return;
  fetch(NTFY, { method: 'POST', body: JSON.stringify({ topic: S.code, title, message, priority, click: APP_URL }) }).catch(() => {});
}
let postT;
function postState() {
  S.v = Date.now();
  save();
  if (!S.code) return;
  clearTimeout(postT);
  postT = setTimeout(() => fetch(`${NTFY}${S.code}-stare`, { method: 'POST', body: JSON.stringify({ v: S.v, pos: S.pos.slice(0, 30).map(({ id, b, s, p, t, n }) => ({ id, b, s, p, t, n })), cfg: S.cfg }) }).catch(() => {}), 600);
}
// starea cea mai nouă câștigă: ce ai salvat pe alt telefon nu se pierde
async function pullState() {
  if (!S.code) return;
  try {
    const t = await (await fetch(`${NTFY}${S.code}-stare/json?poll=1&since=12h`, { cache: 'no-store' })).text();
    let best = null;
    for (const line of t.split('\n')) {
      try { const m = JSON.parse(line); if (m.event !== 'message') continue; const s = JSON.parse(m.message); if (s?.v && Array.isArray(s.pos) && (!best || s.v > best.v)) best = s; } catch { /* alt mesaj */ }
    }
    if (best && best.v > S.v) { S.pos = best.pos; S.cfg = { ...S.cfg, ...best.cfg }; S.v = best.v; save(); }
  } catch { /* fără internet */ }
}

/* ---------- SELL: vârful și scăderea de la vârf, la fiecare secundă ---------- */
const trk = (p) => (S.trk[p.id] ||= { pk: p.p, last: p.t, f: {} });
function stepPos(p, h, l, t, fresh) {
  const w = trk(p), c = S.cfg;
  if (!w.f.trail && l <= w.pk * (1 - c.tr / 100)) { w.f.trail = t; if (fresh) fire(p, 'trail', l); }
  w.pk = Math.max(w.pk, h);
  if (!w.f.tg && w.pk >= p.p * (1 + c.tg / 100)) { w.f.tg = t; if (fresh) fire(p, 'tg', w.pk); }
  w.last = Math.max(w.last, t);
  dirty = true;
}
function fire(p, type, at) {
  const c = S.cfg, w = trk(p), rel = (x) => pc(x / p.p - 1);
  const [title, msg] = type === 'trail' ? [`🔴 SELL ${p.b}`, `A scăzut ${c.tr}% de la vârf: vârful ${nf(w.pk)} (${rel(w.pk)}), acum ${nf(at)} (${rel(at)}).`]
    : type === 'tg' ? [`✅ ${p.b} a atins +${c.tg}%`, `${nf(p.p)} → ${nf(at)}. Urmăresc vârful: SELL când scade ${c.tr}% de la el.`]
      : [`⚠️ Atenție la ${p.b}`, `E posibil să scadă: ${at}.`];
  toast(title, msg, type === 'trail' ? 20000 : 8000);
  push(title, msg, type === 'trail' ? 5 : 4);
  (p.n ||= {})[type] = Date.now();
  postState();
}
function checkWarn() {
  for (const p of S.pos) {
    const c = coin(p.b), w = trk(p);
    if (c?.r?.length && !w.f.trail && Date.now() - (p.n?.warn || 0) >= 6 * HOUR) fire(p, 'warn', c.r.join('; '));
  }
}
// cât timp aplicația a stat închisă: reluăm lumânările ca să nu pierdem vârful sau scăderea
async function catchUp() {
  const now = Date.now();
  for (const p of S.pos) {
    const w = trk(p), gap = now - w.last;
    if (gap < MIN) continue;
    const [iv, ms] = gap <= 16 * HOUR ? ['1m', MIN] : gap <= 80 * HOUR ? ['5m', 5 * MIN] : ['1h', HOUR];
    try {
      const a = await (await fetch(`${BN}/api/v3/klines?symbol=${p.s}&interval=${iv}&startTime=${Math.floor(w.last)}&limit=1000`)).json();
      for (const k of a) { if (k[0] + ms > now) break; stepPos(p, +k[2], +k[3], k[0] + ms, k[0] >= now - 3 * HOUR); }
    } catch { /* încercăm la următoarea reîmprospătare */ }
  }
}
function mergeServer() {
  for (const p of S.pos) {
    const s = D?.pos?.[p.id];
    if (!s) continue;
    const w = trk(p);
    w.pk = Math.max(w.pk, s.pk);
    for (const k of ['trail', 'tg']) if (s.f?.[k] && !w.f[k]) w.f[k] = s.f[k];
  }
}

/* ---------- prețuri la secundă ---------- */
const live = new Map();
let ws = null, wsI = 0, subs = new Set(), lastMsg = 0, lastRest = 0, restOk = 0, retry = 0, msgId = 1, focusSym = null, dirty = true;
function wanted() {
  const w = new Set();
  for (const c of shown()) w.add(c.s.toLowerCase() + '@miniTicker');
  for (const p of S.pos) { w.add(p.s.toLowerCase() + '@miniTicker'); w.add(p.s.toLowerCase() + '@kline_1s'); }
  if (focusSym) w.add(focusSym.toLowerCase() + '@miniTicker');
  return w;
}
function connect() {
  if (document.hidden || ws) return;
  const s = (ws = new WebSocket(WS_URLS[wsI % WS_URLS.length]));
  subs = new Set();
  s.onopen = () => { retry = 0; sync(); };
  s.onmessage = (e) => { lastMsg = Date.now(); try { const m = JSON.parse(e.data); if (m.stream) onMsg(m.stream, m.data); } catch { /* mesaj stricat */ } };
  s.onclose = () => { if (ws === s) ws = null; if (document.hidden) return; wsI++; setTimeout(connect, Math.min(15000, 1000 * 2 ** retry++)); };
  s.onerror = () => s.close();
}
function sync() {
  if (!ws || ws.readyState !== 1) return;
  const w = wanted(), add = [...w].filter((x) => !subs.has(x)), del = [...subs].filter((x) => !w.has(x));
  if (add.length) ws.send(JSON.stringify({ method: 'SUBSCRIBE', params: add, id: msgId++ }));
  if (del.length) ws.send(JSON.stringify({ method: 'UNSUBSCRIBE', params: del, id: msgId++ }));
  subs = w;
}
function onMsg(stream, d) {
  if (stream.endsWith('@miniTicker')) live.set(d.s, { c: +d.c, o: +d.o });
  else if (d.k) {
    const k = d.k;
    for (const p of S.pos) if (p.s === d.s) stepPos(p, +k.h, +k.l, d.E || Date.now(), true);
    live.set(d.s, { ...live.get(d.s), c: +k.c });
  }
  dirty = true;
}
// fără websocket (rețea care îl blochează): prețurile prin cereri obișnuite, la 5 secunde
async function restPrices() {
  const syms = [...new Set([...wanted()].map((x) => x.split('@')[0].toUpperCase()))];
  if (!syms.length) return;
  try {
    const a = await (await fetch(`${BN}/api/v3/ticker/24hr?type=MINI&symbols=${encodeURIComponent(JSON.stringify(syms))}`)).json();
    const now = Date.now();
    for (const x of a) {
      const c = +x.lastPrice;
      live.set(x.symbol, { c, o: +x.openPrice });
      for (const p of S.pos) if (p.s === x.symbol) stepPos(p, c, c, now, true);
    }
    restOk = now; dirty = true;
  } catch { /* fără internet */ }
}

/* ---------- ecranul principal: BUY în stânga, SELL în dreapta ---------- */
function buyList() { const k = K(); return D ? D.c.filter((c) => Number.isFinite(c.P?.[k])).sort((a, b) => !!tpick(b.b) - !!tpick(a.b) || b.P[k] - a.P[k] || (b.R?.[k] || 0) - (a.R?.[k] || 0)) : []; }
// BUY arată doar ce merită urmărit: recomandările Echipei + primele 5 după Ulise, numerotate
const TOP = 5;
const shown = () => { const L = buyList(); return L.filter((c, i) => tpick(c.b) || i < TOP + L.filter((x) => tpick(x.b)).length).slice(0, TOP + 3); };
const isGreen = (c) => !c.x && c.P[K()] >= Math.round(S.cfg.min * 100);
function shell() {
  $('#app').innerHTML = `<header class="top"><button class="ic" data-act="menu" aria-label="Meniu">${MENU_SVG}</button><div class="live" id="live"><i></i><span>live</span></div></header>
  <main class="cols"><section class="col buy" aria-label="BUY"><h2>BUY <small id="nb"></small></h2><div class="list" id="buyL"></div></section>
  <section class="col sell" aria-label="SELL"><h2>SELL <small id="ns"></small></h2><div class="list" id="sellL"></div></section></main>`;
}
let sigB = '', sigS = '', anim = true;
function buyCard(c, i, rk = i) {
  const p = c.P[K()], g = isGreen(c);
  return `<button class="card bc${g ? ' go' : ''}${anim ? ' in' : ''}" style="--i:${i}" data-act="coin" data-b="${esc(c.b)}" aria-label="${esc(c.b)}, șansă ${p}%">
    ${g ? '<span class="tag">BUY</span>' : tpick(c.b) ? '<span class="tag tm">ECHIPA</span>' : `<span class="tag rk">#${rk + 1}</span>`}<div class="sym">${esc(c.b)}</div><div class="nm">${esc(c.n || ' ')}</div>
    <div class="pct">${p}<span>%</span></div><div class="bar"><i style="width:${p}%"></i></div>
    <div class="row"><span class="px" data-px="${esc(c.s)}">${nf(px(c.s, c.p))}</span><span data-ch="${esc(c.s)}" data-d="${c.ch}"></span></div>
    ${c.x ? `<div class="blk">${esc(c.x)}</div>` : ''}</button>`;
}
const posState = (p) => { const w = trk(p); return w.f.trail ? 'sell' : w.f.tg ? 'tg' : ''; };
function sellCard(p, i) {
  const w = trk(p), c = S.cfg, st = posState(p), r = coin(p.b)?.r?.[0];
  return `<div class="card sc ${st}${anim ? ' in' : ''}" style="--i:${i}">
    <div class="sym">${esc(p.b)}</div><div class="nm">la ${nf(p.p)} ${esc(p.s.slice(p.b.length))}</div>
    <div class="pl" data-pl="${esc(p.id)}">—</div>
    <div class="kv">vârf <b data-pk="${esc(p.id)}">${pc(w.pk / p.p - 1)}</b></div>
    <div class="kv">SELL la <b data-st="${esc(p.id)}">${nf(w.pk * (1 - c.tr / 100))}</b></div>
    ${st === 'sell' ? '<div class="now">VINDE ACUM</div>' : st === 'tg' ? `<div class="ok">✓ a atins +${c.tg}%</div>` : ''}
    ${r && st !== 'sell' ? `<div class="warn">⚠ ${esc(r)}</div>` : ''}
    <button class="mini" data-act="sold" data-id="${esc(p.id)}">Am vândut</button></div>`;
}
function renderLists() {
  const bl = $('#buyL'), sl = $('#sellL');
  if (!bl) return;
  if (!D) { bl.innerHTML = '<div class="skel"></div>'.repeat(4); sl.innerHTML = '<div class="skel"></div>'; return; }
  const L = shown(), sb = K() + S.cfg.min + L.map((c) => c.b + c.P[K()] + isGreen(c) + c.x + !!tpick(c.b)).join();
  if (sb !== sigB) { sigB = sb; bl.innerHTML = L.map((c, i, a) => buyCard(c, i, i - a.filter((x) => tpick(x.b)).length)).join('') || '<div class="card empty">Nicio monedă analizată încă.</div>'; }
  const P = [...S.pos].reverse(), ss = S.cfg.tr + P.map((p) => p.id + posState(p) + (coin(p.b)?.r?.[0] || '')).join();
  if (ss !== sigS) { sigS = ss; sl.innerHTML = P.map(sellCard).join('') || '<div class="card empty">Apasă pe o monedă din BUY și alege „Am cumpărat”. O urmăresc aici, la fiecare secundă.</div>'; }
  const ng = L.filter(isGreen).length;
  $('#nb').textContent = ng ? `${ng} verzi` : '';
  $('#ns').textContent = P.length ? String(P.length) : '';
  anim = false;
  updateNums();
}
function updateNums() {
  document.querySelectorAll('[data-px]').forEach((el) => {
    const v = live.get(el.dataset.px)?.c;
    if (!Number.isFinite(v)) return;
    if (el._v !== undefined && v !== el._v) { const cl = v > el._v ? 'up' : 'dn'; el.classList.remove('up', 'dn'); el.classList.add(cl); setTimeout(() => el.classList.remove(cl), 160); }
    el._v = v;
    el.textContent = nf(v);
  });
  document.querySelectorAll('[data-ch]').forEach((el) => {
    const x = live.get(el.dataset.ch), ch = x?.o > 0 ? x.c / x.o - 1 : +el.dataset.d;
    if (!Number.isFinite(ch)) return;
    el.textContent = pc(ch);
    el.style.color = ch >= 0 ? 'var(--g)' : 'var(--r)';
  });
  for (const p of S.pos) {
    const w = trk(p), v = px(p.s, null), pl = $(`[data-pl="${CSS.escape(p.id)}"]`);
    if (pl && Number.isFinite(v)) { const x = v / p.p - 1; pl.textContent = pc(x); pl.className = 'pl ' + (x >= 0 ? 'p' : 'm'); }
    const pk = $(`[data-pk="${CSS.escape(p.id)}"]`), st = $(`[data-st="${CSS.escape(p.id)}"]`);
    if (pk) pk.textContent = pc(w.pk / p.p - 1);
    if (st) st.textContent = nf(w.pk * (1 - S.cfg.tr / 100));
  }
}

/* ---------- foile care urcă de jos (stil iOS: se trag cu degetul, aruncate se închid) ---------- */
const stack = [];
const rubber = (x, d, c = 0.55) => (x * d * c) / (d + c * x);
function sheet(title, body, { onClose } = {}) {
  const scrim = document.createElement('div'), el = document.createElement('div');
  scrim.className = 'scrim';
  el.className = 'sheet';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', title);
  el.innerHTML = `<div class="sh-h"><div class="grab"></div><div class="sh-t"><h3>${esc(title)}</h3><button class="x" data-act="close" aria-label="Închide">✕</button></div></div><div class="sh-b">${body}</div>`;
  document.body.append(scrim, el);
  stack.forEach((s) => (s.el.inert = true));
  stack.push({ el, scrim, onClose, focus: document.activeElement });
  document.documentElement.classList.add('shown');
  $('#app').inert = true;
  requestAnimationFrame(() => requestAnimationFrame(() => { scrim.classList.add('on'); el.classList.add('on'); }));
  scrim.onclick = () => closeTop();
  drag(el);
  return el;
}
// up: foaia aruncată în sus pleacă pe sus; fast: aruncată cu degetul, deci se închide mai repede
function closeTop(up = false, fast = false) {
  const s = stack.pop();
  if (!s) return;
  if (fast) s.el.style.transition = s.scrim.style.transition = 'transform .3s cubic-bezier(.2,.8,.2,1), opacity .3s';
  s.scrim.style.opacity = '';
  s.el.style.transform = up ? `translateY(${-innerHeight}px)` : '';
  s.el.classList.remove('on'); s.scrim.classList.remove('on');
  setTimeout(() => { s.el.remove(); s.scrim.remove(); }, fast ? 320 : 520);
  if (stack.length) stack[stack.length - 1].el.inert = false;
  else { document.documentElement.classList.remove('shown'); $('#app').inert = false; }
  s.onClose?.();
  s.focus?.focus?.({ preventScroll: true });
}
const closeAll = () => { while (stack.length) closeTop(); };
// foaia se trage cu degetul de oriunde (sus sau jos); din conținut doar când acesta e derulat până la capăt,
// ca derularea normală să meargă în continuare
function drag(el) {
  const h = el.querySelector('.sh-h'), b = el.querySelector('.sh-b'), scrim = stack[stack.length - 1].scrim;
  let y0 = 0, dy = 0, on = false, hist = [];
  const start = (y, t) => { y0 = y; dy = 0; on = false; hist = [[t, 0]]; };
  const move = (y, t) => {
    dy = y - y0;
    if (!on) { el.style.transition = 'none'; on = true; }
    el.style.transform = `translateY(${dy}px)`;
    scrim.style.transition = 'none'; scrim.style.opacity = String(Math.max(0, 1 - Math.abs(dy) / el.offsetHeight));
    hist.push([t, dy]);
    if (hist.length > 5) hist.shift();
  };
  const end = () => {
    if (!on) return;
    on = false;
    el.style.transition = scrim.style.transition = '';
    const [ta, ya] = hist[0], [tb, yb] = hist[hist.length - 1], v = tb > ta ? ((yb - ya) / (tb - ta)) * 1000 : 0;
    // unde ar ajunge foaia aruncată (proiecția Apple), nu doar unde a lăsat-o degetul
    const to = dy + ((v / 1000) * 0.998) / (1 - 0.998), H = el.offsetHeight;
    if (to > H * 0.35) closeTop(false, true);
    else if (to < -H * 0.25) closeTop(true, true);
    else { el.style.transform = ''; scrim.style.opacity = ''; }
  };
  // mouse (calculator): de bara de sus
  h.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' || e.target.closest('button')) return;
    h.setPointerCapture(e.pointerId); start(e.clientY, e.timeStamp);
  });
  h.addEventListener('pointermove', (e) => { if (h.hasPointerCapture(e.pointerId)) move(e.clientY, e.timeStamp); });
  const up = (e) => { if (h.hasPointerCapture(e.pointerId)) { h.releasePointerCapture(e.pointerId); end(); } };
  h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
  // deget (telefon): de oriunde din foaie
  let ty = 0, st = 0, decided = false, mine = false;
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length > 1 || e.target.closest('input,textarea,select')) { mine = false; decided = true; return; }
    ty = e.touches[0].clientY; st = b.scrollTop; decided = false; mine = false;
    start(ty, e.timeStamp);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    const y = e.touches[0].clientY, d = y - ty;
    if (!decided) {
      if (Math.abs(d) < 6) return;
      const inBody = b.contains(e.target), atTop = b.scrollTop <= 0 && st <= 0, atEnd = b.scrollTop + b.clientHeight >= b.scrollHeight - 1;
      mine = !inBody || (d > 0 && atTop) || (d < 0 && atEnd);
      decided = true;
      if (mine) start(y, e.timeStamp); // pornim de aici, ca foaia să nu sară
    }
    if (mine) { e.preventDefault(); move(y, e.timeStamp); }
  }, { passive: false });
  const tend = () => { if (mine) end(); mine = false; };
  el.addEventListener('touchend', tend); el.addEventListener('touchcancel', tend);
}

/* ---------- paginile ---------- */
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent), standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
function scoreBlock(link = true) {
  const sc = D?.score || { n: 0, w: 0 };
  return `<${link ? 'button data-act="journal"' : 'div'} class="score"><div class="lbl" style="margin:0 0 6px">Scorul lui Ulise</div><div class="big">${sc.n ? pc0(sc.w / sc.n) : '—'}</div>
    <div class="fine" style="margin:8px 0 0">${sc.n ? `${sc.w} din ${sc.n} predicții verzi au ieșit bune` : 'Încă nicio predicție verde verificată'}${link ? ' · vezi jurnalul ›' : ''}</div></${link ? 'button' : 'div'}>`;
}
function teamBlock(link = true) {
  const T = D?.team, a = T?.score || { n: 0, w: 0 }, u = T?.ctl || { n: 0, w: 0 };
  return `<${link ? 'button data-act="team"' : 'div'} class="score"><div class="lbl" style="margin:0 0 6px">Scorul Echipei</div><div class="big">${a.n ? pc0(a.w / a.n) : '—'}</div>
    <div class="fine" style="margin:8px 0 0">${a.n ? `${a.w} din ${a.n} alegeri au ieșit bune` : 'Încă nicio alegere verificată'} · prima alegere a lui Ulise, în aceleași momente: ${u.n ? `${pc0(u.w / u.n)} (${u.w} din ${u.n})` : '—'}${link ? ' · vezi alegerile ›' : ''}</div></${link ? 'button' : 'div'}>`;
}
function openMenu() {
  sheet('Ulise', `<div class="grp"><button class="it" data-act="search"><span class="ico" style="background:#0a84ff">🔍</span>Caută<span class="chev">›</span></button></div>
    ${scoreBlock()}${teamBlock()}
    <div class="grp"><button class="it" data-act="settings"><span class="ico" style="background:#48484a">⚙️</span>Setări<span class="chev">›</span></button></div>
    ${isIOS && !standalone ? '<p class="fine">Ca să-l ai ca aplicație: în Safari apasă Partajează, apoi „Adaugă pe ecranul principal”.</p>' : ''}
    <p class="fine">${D ? `Analiză de acum ${Math.max(0, Math.round((Date.now() - D.t) / MIN))} min · ${D.stats.analyzed} monede · ${D.stats.feats} semnale fiecare` : 'Se încarcă analiza…'}</p>`);
}
function openSearch() {
  const el = sheet('Caută', `<input class="inp" id="q" placeholder="Bitcoin, DOGE, aur…" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Caută o monedă"><div class="grp" id="qr" style="display:none"></div><p class="fine" id="qn"></p>`);
  const q = $('#q', el), out = $('#qr', el), note = $('#qn', el);
  const run = () => {
    const t = q.value.trim().toLowerCase(), al = ALIAS[t];
    const res = !t || !D ? [] : D.uni.filter(([s]) => s.toLowerCase().startsWith(t) || (D.nm[s] || '').toLowerCase().includes(t) || s === al).slice(0, 30);
    out.innerHTML = res.map(([s]) => { const c = coin(s); return `<button class="it" data-act="coin" data-b="${esc(s)}"><div><b>${esc(s)}</b><div class="nm">${esc(D.nm[s] || '')}</div></div><span class="chev">${c ? c.P[K()] + '%' : ''} ›</span></button>`; }).join('');
    out.style.display = res.length ? '' : 'none';
    note.textContent = /^(argint|silver|xag)/.test(t) ? 'Argintul nu se poate cumpăra pe Binance Spot. Aurul da: se numește PAXG.' : t && !res.length ? 'Nicio monedă cu numele ăsta pe Binance Spot.' : '';
  };
  q.addEventListener('input', run);
  setTimeout(() => q.focus(), 380);
}
function ring(p, g) {
  const r = 70, C = 2 * Math.PI * r, col = g ? 'var(--g)' : p >= 50 ? '#ffd60a' : 'var(--o)';
  return `<div class="ring" role="img" aria-label="Șansă ${p}%"><svg width="170" height="170" viewBox="0 0 170 170"><circle class="tr" cx="85" cy="85" r="${r}"/><circle class="fg" cx="85" cy="85" r="${r}" stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C * (1 - p / 100)}" style="stroke:${col}"/></svg><div><b>${p}%</b><small>șansă</small></div></div>`;
}
function spark(a) {
  if (!(a?.length > 1)) return '';
  const lo = Math.min(...a), hi = Math.max(...a), y = (v) => (hi > lo ? 32 - ((v - lo) / (hi - lo)) * 30 : 17).toFixed(2);
  const pts = a.map((v, i) => `${((i / (a.length - 1)) * 100).toFixed(2)},${y(v)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 100 34" preserveAspectRatio="none" role="img" aria-label="Prețul în ultimele 48 de ore"><polyline points="${pts}" fill="none" stroke="${a[a.length - 1] >= a[0] ? 'var(--g)' : 'var(--r)'}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><div class="nm">ultimele 48 de ore</div>`;
}
function openCoin(b) {
  const c = coin(b), u = D?.uni.find((x) => x[0] === b);
  if (!c && !u) return;
  const q = quotesOf(b), sym = c?.s || b + (q.includes('USDT') ? 'USDT' : q[0]), bq = q.includes('EUR') ? 'EUR' : q[0], p = c?.P[K()];
  focusSym = sym; sync();
  const el = sheet(b, `<div class="hero"><div class="nm">${esc(D.nm[b] || c?.n || '')}</div><div class="p" data-px="${esc(sym)}">${nf(px(sym, c?.p ?? u?.[2]))}</div><div class="kv" data-ch="${esc(sym)}" data-d="${c?.ch ?? u?.[3]}"></div>${spark(c?.sp)}</div>
    ${c ? `${ring(p, isGreen(c))}<p class="fine" style="text-align:center">șanse să urce <b>+${S.cfg.tg}%</b> înainte să scadă ${S.cfg.tr}% de la vârf</p>` : '<p class="fine">Prea puțin volum pentru analiză (sub 1 milion $ pe zi): acolo prețul se mișcă ușor artificial.</p>'}
    ${tpick(b) ? `<div class="team"><b>🤝 Echipa recomandă</b>${esc(tpick(b).why)}${tpick(b).sk ? `<small>Scepticul: ${esc(tpick(b).sk)}</small>` : ''}</div>` : ''}
    ${c?.x ? `<div class="warn">Nu e verde acum: ${esc(c.x)}</div>` : ''}
    ${c?.r?.length ? `<div class="warn">⚠ ${c.r.map(esc).join('<br>⚠ ')}</div>` : ''}
    ${c?.y?.length ? `<div class="lbl">De ce</div><ul class="grp why">${c.y.map(([j, d]) => `<li class="${d > 0 ? 'u' : 'd'}"><i>${d > 0 ? '↑' : '↓'}</i>${esc(D.feat[j])}<span class="chev" style="font-size:12px">${d > 0 ? 'ajută' : 'încurcă'}</span></li>`).join('')}</ul>` : ''}
    ${c?.news?.length ? `<div class="lbl">Știri</div><div class="grp">${c.news.map((n) => `<a class="nw" href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener">${esc(n.title)}<small>${esc(n.src)} · ${when(n.t)}</small></a>`).join('')}</div>` : ''}
    <button class="btn g" data-act="bought" data-b="${esc(b)}">Am cumpărat</button>
    <a class="btn n" href="https://www.binance.com/ro/trade/${encodeURIComponent(b)}_${bq}?type=spot" target="_blank" rel="noopener">Deschide în Binance ↗</a>
    <p class="fine">Șansa vine din ce s-a întâmplat în trecut în situații asemănătoare. Nu e garanție și nu e sfat financiar. Tu decizi.</p>`, { onClose: () => { focusSym = null; sync(); } });
  updateNums();
  const fg = $('.fg', el);
  if (fg) setTimeout(() => (fg.style.strokeDashoffset = fg.dataset.off), 120);
}
async function priceOf(sym) {
  if (live.get(sym)?.c) return live.get(sym).c;
  try { return +(await (await fetch(`${BN}/api/v3/ticker/price?symbol=${sym}`)).json()).price; } catch { return NaN; }
}
function openBought(b) {
  const qs = quotesOf(b);
  let q = qs.includes('EUR') ? 'EUR' : qs[0];
  const el = sheet(`Am cumpărat ${b}`, `<div class="lbl">Cu ce ai plătit</div><div class="chips">${qs.map((x) => `<button data-act="pickq" data-q="${x}" aria-pressed="${x === q}">${x}</button>`).join('')}</div>
    <div class="lbl">Prețul la care ai cumpărat 1 ${esc(b)}</div><input class="inp" id="bp" inputmode="decimal" autocomplete="off" aria-label="Prețul de cumpărare"><p class="fine" id="bpv"></p>
    <button class="btn g" data-act="savebuy" data-b="${esc(b)}">Salvează și urmărește</button>
    <p class="fine">De acum îți dau SELL când scade ${S.cfg.tr}% de la cel mai înalt punct, și ⚠️ când văd semne de scădere.</p>`);
  const inp = $('#bp', el), v = $('#bpv', el);
  const show = () => { const x = parsePrice(inp.value); v.textContent = Number.isFinite(x) ? `= ${nf(x)} ${el.dataset.q}` : 'Scrie prețul, de exemplu 1300 sau 0,1612'; };
  const fill = async () => { el.dataset.q = q; const x = await priceOf(b + q); if (Number.isFinite(x)) inp.value = String(x).replace('.', ','); show(); };
  inp.addEventListener('input', show);
  el.pick = (x) => { q = x; fill(); };
  fill();
}
function saveBuy(a) {
  const el = stack[stack.length - 1]?.el, b = a.dataset.b, q = el?.dataset.q, x = parsePrice($('#bp', el)?.value);
  if (!Number.isFinite(x) || !q) { $('#bpv', el).textContent = 'Prețul nu e bun. Scrie un număr, de exemplu 1300 sau 0,1612.'; return; }
  const now = Date.now(), p = { id: now.toString(36) + Math.random().toString(36).slice(2, 6), b, s: b + q, p: x, t: now, n: {} };
  S.pos.push(p);
  S.trk[p.id] = { pk: x, last: now, f: {} };
  postState(); closeAll(); sync(); sigS = ''; dirty = true;
  toast(`Urmăresc ${b}`, `SELL când scade ${S.cfg.tr}% de la vârf. Prețul tău: ${nf(x)} ${q}.`);
}
function openSold(id) {
  const p = S.pos.find((x) => x.id === id);
  if (!p) return;
  const v = px(p.s, NaN);
  sheet(`Ai vândut ${p.b}?`, `<div class="hero"><div class="pl ${v >= p.p ? 'p' : 'm'}" style="font-size:44px">${pc(v / p.p - 1)}</div><p class="fine">față de ${nf(p.p)}, la prețul de acum</p></div>
    <button class="btn r" data-act="confirmsold" data-id="${esc(id)}">Da, am vândut</button><button class="btn n" data-act="close">Nu încă</button>
    <p class="fine">Ulise nu vinde nimic: confirmă doar după ce ai vândut tu în Binance. Moneda iese din SELL.</p>`);
}
function openJournal() {
  const v = D?.val?.[K()], rows = (D?.jr || []).map((j) => `<div class="jr"><div><b>${esc(j.b)}</b><div class="nm">${when(j.t)} · ${j.p}% · +${j.tg}% / SELL ${j.tr}%</div></div><div class="r">${j.s > 0 ? '<b style="color:var(--g)">✓ a urcat</b>' : j.s < 0 ? '<b style="color:var(--r)">✗ greșită</b>' : '<span class="nm">în curs</span>'}<div class="nm">vârf ${pc(j.pk / j.e - 1)}</div></div></div>`).join('');
  sheet('Scorul lui Ulise', `${scoreBlock(false)}
    ${rows ? `<div class="lbl">Jurnal: fiecare BUY verde și ce a urmat</div><div class="grp">${rows}</div>` : '<p class="fine">Aici apare fiecare BUY verde, verificat singur: a urcat cu adevărat sau nu. Nu trebuie să cumperi nimic ca să se numere.</p>'}
    ${v ? `<div class="lbl">Testul pe trecut, pe săptămâni pe care Ulise nu le-a văzut</div><div class="grp"><div class="jr">O monedă luată la întâmplare<span class="r"><b>${pc0(v.base)}</b></span></div><div class="jr">Cele mai bune 10% după Ulise<span class="r"><b>${pc0(v.top)}</b></span></div><div class="jr">Cea mai mare șansă găsită<span class="r"><b>${pc0(v.best)}</b></span></div></div>
    <p class="fine">Pentru +${S.cfg.tg}% înainte să scadă ${S.cfg.tr}% de la vârf, din ${v.n.toLocaleString('ro-RO')} situații.${v.best < S.cfg.min ? ` Nicio situație n-a ajuns la ${pc0(S.cfg.min)}: de aceea BUY verde apare rar sau deloc.` : ''}</p>` : ''}`);
}
function openTeam() {
  const T = D?.team, rows = (T?.jr || []).map((j) => `<div class="jr"><div><b>${esc(j.b)}</b><div class="nm">${when(j.t)} · +${j.tg}% / SELL ${j.tr}%</div>${j.why ? `<div class="nm">${esc(j.why)}</div>` : ''}</div><div class="r">${j.s > 0 ? '<b style="color:var(--g)">✓ a urcat</b>' : j.s < 0 ? '<b style="color:var(--r)">✗ greșită</b>' : '<span class="nm">în curs</span>'}<div class="nm">vârf ${pc(j.pk / j.e - 1)}</div></div></div>`).join('');
  sheet('Echipa', `${teamBlock(false)}
    ${T?.picks?.length ? `<div class="lbl">Acum recomandă</div><div class="grp">${T.picks.map((p) => `<button class="it" data-act="coin" data-b="${esc(p.b)}"><div><b>${esc(p.b)}</b><div class="nm">${esc(p.why)}</div></div><span class="chev">›</span></button>`).join('')}</div>` : `<p class="fine">${T?.t ? `Acum nu recomandă nimic: nicio monedă n-a trecut de Sceptic. Ultima discuție: ${when(T.t)}.` : 'Echipa n-a discutat încă.'}</p>`}
    ${rows ? `<div class="lbl">Fiecare alegere și ce a urmat</div><div class="grp">${rows}</div>` : ''}
    <p class="fine">Patru AI-uri gratuite (Cercetaș, Știri, Grafic, Sceptic) discută în spate la fiecare 30 de minute. Recomandă doar ce aprobă Scepticul. Nu e garanție și nu e sfat financiar. Tu decizi.</p>`);
}
function openSettings() {
  const c = S.cfg, seg = (k, vals, f) => `<div class="seg" role="group">${vals.map((v) => `<button data-act="cfg" data-k="${k}" data-v="${v}" aria-pressed="${c[k] === v}">${f(v)}</button>`).join('')}</div>`;
  const el = sheet('Setări', `<div class="lbl">Ținta: cât să urce</div>${seg('tg', D?.tgs || [3, 5, 10], (v) => `+${v}%`)}
    <div class="lbl">SELL: cât să scadă de la vârf</div>${seg('tr', D?.trs || [2, 3, 5], (v) => `${v}%`)}
    <div class="lbl">Verde de la șansa de <b id="minv">${pc0(c.min)}</b></div><input type="range" id="min" min="5" max="99" step="1" value="${Math.round(c.min * 100)}" aria-label="Șansa minimă pentru verde">
    <div class="lbl">Notificări pe telefon</div>
    <div class="grp" style="padding:12px 14px;font-size:14px;line-height:1.5">1. Instalează <b>ntfy</b> din App Store.<br>2. În ntfy apasă +, scrie codul tău și abonează-te.<br>3. Apasă „Trimite o probă”.</div>
    <input class="inp" id="code" value="${esc(S.code)}" placeholder="codul tău secret" autocapitalize="off" autocomplete="off" spellcheck="false" aria-label="Codul pentru notificări">
    <button class="btn n" data-act="savecode">Salvează codul</button><button class="btn l" data-act="testn">Trimite o probă</button>
    <p class="fine">Codul e secret: cine îl știe îți poate citi notificările.</p>
    ${D ? `<p class="fine">${D.nt ? '✓ Serverul are codul: îți trimite notificări și cu telefonul închis.' : 'Serverul nu are încă codul: până îl pui pe GitHub, notificările vin doar cât e aplicația deschisă.'}</p>` : ''}`);
  const r = $('#min', el);
  r.addEventListener('input', () => ($('#minv', el).textContent = r.value + '%'));
  r.addEventListener('change', () => { S.cfg.min = +r.value / 100; postState(); dirty = true; });
}

/* ---------- butoanele ---------- */
const ACT = {
  menu: openMenu, search: openSearch, journal: openJournal, team: openTeam, settings: openSettings, close: () => closeTop(),
  coin: (a) => openCoin(a.dataset.b), bought: (a) => openBought(a.dataset.b), savebuy: saveBuy, sold: (a) => openSold(a.dataset.id),
  pickq: (a) => { a.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === a)); stack[stack.length - 1]?.el.pick?.(a.dataset.q); },
  confirmsold: (a) => { const p = S.pos.find((x) => x.id === a.dataset.id); S.pos = S.pos.filter((x) => x.id !== a.dataset.id); delete S.trk[a.dataset.id]; postState(); closeAll(); sync(); dirty = true; if (p) toast(`${p.b} a ieșit din SELL`, 'Nu-l mai urmăresc.'); },
  cfg: (a) => { S.cfg[a.dataset.k] = +a.dataset.v; a.parentElement.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', x === a)); postState(); sync(); dirty = true; },
  savecode: () => { const v = $('#code').value.trim(); if (v && !/^[a-z0-9_-]{6,64}$/i.test(v)) { toast('Cod greșit', 'Doar litere, cifre, - și _, între 6 și 64 de caractere.'); return; } S.code = v; postState(); toast('Cod salvat', v ? 'Notificările vin pe codul ăsta.' : 'Notificările sunt oprite.'); },
  testn: () => { if (!S.code) { toast('Întâi codul', 'Scrie și salvează codul tău secret.'); return; } push('🟢 Ulise funcționează', 'Așa arată o notificare de la Ulise.', 3); toast('Probă trimisă', 'Ar trebui să apară pe telefon în câteva secunde.'); },
};
document.addEventListener('click', (e) => { const a = e.target.closest('[data-act]'); if (!a) return; const f = ACT[a.dataset.act]; if (f) { e.preventDefault(); f(a); } });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTop(); });

/* ---------- pornirea ---------- */
async function loadData() {
  try {
    const r = await fetch(`${DATA_URL}?t=${Date.now()}`, { cache: 'no-store' });
    const d = r.ok && (await r.json());
    if (d?.v === 2) { D = d; LS.set('data', d); }
  } catch { /* rămânem pe analiza salvată */ }
}
async function refresh() {
  await loadData();
  await pullState();
  mergeServer();
  await catchUp();
  checkWarn();
  save();
  sigB = sigS = ''; dirty = true;
  sync();
}
shell();
renderLists();
connect();
refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 60000);
setInterval(() => { if (dirty) { dirty = false; renderLists(); } }, 250);
setInterval(() => {
  const now = Date.now(), on = now - lastMsg < 4000 || now - restOk < 8000;
  $('#live')?.classList.toggle('on', on);
  if (now - lastMsg >= 5000 && now - lastRest >= 5000 && !document.hidden) { lastRest = now; restPrices(); }
  if (S.pos.length) save();
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { save(); ws?.close(); ws = null; }
  else { refresh(); connect(); }
});
if (!LOCAL && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
