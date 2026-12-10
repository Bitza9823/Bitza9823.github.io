// Ulise · scannerul automat. Rulează pe GitHub Actions la fiecare 5 minute: node ulise/scan.mjs <dosar>
// Citește toate piețele Binance Spot, calculează pentru fiecare monedă 22 de semnale (grafic pe o oră, 4 ore și o zi,
// modele de lumânări, volum, Bitcoin, toată piața, frică/lăcomie), le combină într-un model învățat pe trecut și
// verificat pe ultimele săptămâni nevăzute, citește știrile și calendarul, urmărește ce ai cumpărat și trimite
// notificări prin ntfy. Nu cumpără și nu vinde nimic: doar analizează și anunță.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const BN = 'https://data-api.binance.vision'; // datele publice Binance: merg și de pe serverele GitHub din SUA
const APP = 'https://bitza9823.github.io/ulise/';
const TOPIC = (process.env.NTFY_TOPIC || '').trim();
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const MIN_VOL = 1e6; // sub 1 mil. $ pe zi prețul se mișcă ușor artificial: nu intră în analiză
export const TGS = [0.03, 0.05, 0.1]; // ținte din Setări: cât trebuie să urce
export const TRS = [0.02, 0.03, 0.05]; // SELL din Setări: cât scade de la vârf
export const HZ = 14 * 24; // o predicție are 14 zile să-și atingă ținta
const DEF = { tg: 5, tr: 3, min: 0.9 }; // regulile utilizatorului: +5%, SELL la 3% sub vârf, verde de la 90%
export const key = (tg, tr) => `${Math.round(tg * 100)}_${Math.round(tr * 100)}`;
const QUOTES = ['USDC', 'EUR', 'USDT'];
const QCODE = { USDC: 'C', EUR: 'E', USDT: 'T' };
const SKIP = new Set('USDT USDC FDUSD TUSD BUSD DAI USDP EUR EURI AEUR USD1 XUSD BFUSD PYUSD USDE USDS RLUSD GBP TRY BRL JPY MXN ARS ZAR PLN RON UAH COP CZK IDRT BIDR BVND PAX WBTC WBETH BETH'.split(' '));
const NAMES = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', XRP: 'XRP', BNB: 'BNB', DOGE: 'Dogecoin', ADA: 'Cardano', TRX: 'TRON',
  AVAX: 'Avalanche', LINK: 'Chainlink', DOT: 'Polkadot', TON: 'Toncoin', SHIB: 'Shiba Inu', LTC: 'Litecoin', BCH: 'Bitcoin Cash',
  NEAR: 'NEAR', UNI: 'Uniswap', APT: 'Aptos', SUI: 'Sui', PEPE: 'Pepe', ICP: 'Internet Computer', ETC: 'Ethereum Classic',
  XLM: 'Stellar', HBAR: 'Hedera', FIL: 'Filecoin', ARB: 'Arbitrum', OP: 'Optimism', ATOM: 'Cosmos', INJ: 'Injective',
  RENDER: 'Render', IMX: 'Immutable', AAVE: 'Aave', GRT: 'The Graph', SEI: 'Sei', TIA: 'Celestia', WIF: 'dogwifhat',
  BONK: 'Bonk', FLOKI: 'Floki', ENA: 'Ethena', ONDO: 'Ondo', JUP: 'Jupiter', TAO: 'Bittensor', FET: 'Fetch.ai', WLD: 'Worldcoin',
  PAXG: 'Aur (PAXG)', ALGO: 'Algorand', VET: 'VeChain', SAND: 'The Sandbox', MANA: 'Decentraland', AXS: 'Axie Infinity',
  CRV: 'Curve', LDO: 'Lido', STX: 'Stacks', TRUMP: 'Official Trump', PENGU: 'Pudgy Penguins', ZEC: 'Zcash', POL: 'Polygon',
  VIRTUAL: 'Virtuals', BERA: 'Berachain', XMR: 'Monero', KAS: 'Kaspa', HYPE: 'Hyperliquid', S: 'Sonic', CAKE: 'PancakeSwap',
  EGLD: 'MultiversX', THETA: 'Theta', FTM: 'Fantom', RUNE: 'THORChain', ENS: 'ENS', PYTH: 'Pyth', JTO: 'Jito', W: 'Wormhole',
};
// cuvinte englezești scrise uneori cu majuscule, care sunt și nume de monede: nu le legăm de monedă în știri
const COMMON = new Set('THE FOR AND NEW NOW TOP ALL ONE BIG CAN GAS KEY LOW MAX ACE ACT AIR ANT ARK BAR CAT DOG EDU ICE JOE LIT NOT SUN WIN HIGH OPEN REAL SAFE STEP TRUE BOND DATA FORM GOAL HOOK MASK MOVE PEOPLE RARE TURBO USUAL FUN HOT PUMP BANK CHESS HOME LAYER MAGIC SAGA SIGN TREE RED KITE ERA INIT PROVE CEO ETF SEC USD'.split(' '));
// numele scrise cu majuscule (NEAR, XRP) se potrivesc doar exact; numele care sunt și cuvinte obișnuite
// (Stellar, Optimism, Jupiter…) doar dacă titlul vorbește clar despre crypto
const WORDY = new Set(['SOL', 'AVAX', 'XLM', 'OP', 'ATOM', 'RENDER', 'IMX', 'GRT', 'SUI', 'SEI', 'JUP', 'CRV', 'STX', 'POL', 'S', 'THETA', 'W', 'ONDO', 'TRUMP']);
const CRYPTO_CTX = /\b(crypto|token|coin|blockchain|defi|web3|altcoin|staking|etf|airdrop|memecoin|price)\b/i;
const NAME_RX = Object.entries(NAMES).map(([b, n]) => [b, b === 'PAXG' ? /\bgold\b/i : new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, n === n.toUpperCase() ? '' : 'i')]);

/* ---------- unelte ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, opt = {}, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { ...opt, headers: { 'user-agent': 'Mozilla/5.0 (Ulise scanner)', ...opt.headers }, signal: AbortSignal.timeout(opt.timeout || 20000) });
      if (r.ok) return r;
      if (r.status !== 429 && r.status < 500) throw Object.assign(new Error(`${r.status} ${url}`), { final: true });
      throw new Error(`${r.status} ${url}`);
    } catch (e) {
      if (e.final || i >= tries) throw e;
      await sleep(1000 * i);
    }
  }
}
const json = async (u) => (await get(u)).json();
const text = async (u) => (await get(u)).text();
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = await fn(items[i]); } catch (e) { out[i] = null; console.log('sar peste', items[i]?.b ?? i, e.message); }
    }
  }));
  return out;
}
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const sig = (x) => +(+x).toPrecision(6);
const pct = (x) => (x >= 0 ? '+' : '') + (x * 100).toFixed(2).replace('.', ',') + '%';
const fmt = (x) => new Intl.NumberFormat('ro-RO', { maximumSignificantDigits: 6 }).format(x);
const hhmm = (t) => new Intl.DateTimeFormat('ro-RO', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Bucharest' }).format(t);
const clip = (x, a = 10) => (Number.isFinite(x) ? Math.max(-a, Math.min(a, x)) : 0);
const sigm = (z) => 1 / (1 + Math.exp(-z));

/* ---------- indicatori ---------- */
export function ema(a, p) {
  const o = new Array(a.length).fill(NaN);
  if (a.length < p) return o;
  let e = 0;
  for (let i = 0; i < p; i++) e += a[i] / p;
  o[p - 1] = e;
  const k = 2 / (p + 1);
  for (let i = p; i < a.length; i++) o[i] = e = a[i] * k + e * (1 - k);
  return o;
}
export function rsi(c, p = 14) {
  const o = new Array(c.length).fill(NaN);
  if (c.length <= p) return o;
  let g = 0, l = 0;
  for (let i = 1; i <= p; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d / p; else l -= d / p; }
  const val = () => (l === 0 ? 100 : 100 - 100 / (1 + g / l));
  o[p] = val();
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (p - 1) + Math.max(d, 0)) / p;
    l = (l * (p - 1) + Math.max(-d, 0)) / p;
    o[i] = val();
  }
  return o;
}
export function atr(h, l, c, p = 14) {
  const o = new Array(c.length).fill(NaN);
  if (c.length <= p) return o;
  const tr = (i) => Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  let a = 0;
  for (let i = 1; i <= p; i++) a += tr(i) / p;
  o[p] = a;
  for (let i = p + 1; i < c.length; i++) o[i] = a = (a * (p - 1) + tr(i)) / p;
  return o;
}
export function macdHist(c) {
  const f = ema(c, 12), s = ema(c, 26), m = c.map((_, i) => f[i] - s[i]);
  const from = 25, sg = ema(m.slice(from), 9);
  return m.map((x, i) => (i >= from ? x - sg[i - from] : NaN));
}
// lumânări de o oră → lumânări de 4 ore / o zi (UTC, ca la Binance)
export function aggregate(a, ms) {
  const out = [];
  let cur = null;
  for (const b of a) {
    const g = Math.floor(b.t / ms);
    if (!cur || cur.g !== g) out.push((cur = { g, t: g * ms, h: b.h, l: b.l, c: b.c }));
    else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; }
  }
  return out;
}
// pentru fiecare oră: indexul ultimei lumânări mari deja încheiate (ca să nu ne uităm în viitor)
function lastDone(t, g, ms) {
  const o = new Array(t.length);
  let j = -1;
  for (let i = 0; i < t.length; i++) {
    while (j + 1 < g.length && g[j + 1].t + ms <= t[i] + HOUR) j++;
    o[i] = j;
  }
  return o;
}
export function prep(a) {
  const t = a.map((x) => x.t), o = a.map((x) => x.o ?? x.c), h = a.map((x) => x.h), l = a.map((x) => x.l), c = a.map((x) => x.c), v = a.map((x) => x.v);
  const g4 = aggregate(a, 4 * HOUR), gd = aggregate(a, DAY), c4 = g4.map((x) => x.c);
  const s20 = new Array(c.length).fill(NaN), d20 = new Array(c.length).fill(NaN);
  for (let i = 19; i < c.length; i++) {
    let s = 0, q = 0;
    for (let j = i - 19; j <= i; j++) { s += c[j]; q += c[j] * c[j]; }
    s20[i] = s / 20; d20[i] = Math.sqrt(Math.max(0, q / 20 - s20[i] ** 2));
  }
  return {
    t, o, h, l, c, v, s20, d20,
    e20: ema(c, 20), e50: ema(c, 50), e200: ema(c, 200), r: rsi(c), mh: macdHist(c), at: atr(h, l, c),
    e20_4: ema(c4, 20), e50_4: ema(c4, 50), r4: rsi(c4), e20_d: ema(gd.map((x) => x.c), 20),
    m4: lastDone(t, g4, 4 * HOUR), md: lastDone(t, gd, DAY),
  };
}

/* ---------- semnalele (aceleași la antrenare și acum) ---------- */
export const FEAT = [
  'Prețul față de media pe 20 de ore', 'Prețul față de media pe 50 de ore', 'Prețul față de media pe 200 de ore',
  'Trendul pe 4 ore', 'Trendul pe o zi', 'RSI pe o oră', 'RSI pe 4 ore', 'Forța mișcării (MACD)',
  'Cât de mult se mișcă prețul', 'Cât a urcat în 24 de ore', 'Cât a urcat într-o săptămână', 'Banii care intră (volumul)',
  'Poziția în benzile Bollinger', 'Compresia prețului (benzi strânse)', 'Locul în intervalul ultimelor 55 de ore',
  'Ieșire peste maximul ultimelor 55 de ore', 'Model de lumânare: ciocan', 'Model de lumânare: înghițire',
  'Bitcoin în ultimele 24 de ore', 'Trendul Bitcoin', 'Câte monede urcă (toată piața)', 'Frică/Lăcomie',
];
// mk = piața la ora aceea: { b24: Bitcoin în 24h, bUp: Bitcoin peste media pe 50 de ore, br: partea de monede peste media lor, fg: 0..1 }
export function feats(f, i, mk) {
  const m4 = f.m4[i], md = f.md[i], c = f.c[i], at = f.at[i];
  if (i < 200 || m4 < 50 || md < 20 || !(at > 0) || !(f.e200[i] > 0) || !(f.d20[i] > 0) || !(f.r4[m4] >= 0) || !(f.e50_4[m4] > 0) || !(f.e20_d[md] > 0)) return null;
  let hi = -Infinity, lo = Infinity, v3 = 0, v20 = 0;
  for (let j = i - 55; j < i; j++) { hi = Math.max(hi, f.h[j]); lo = Math.min(lo, f.l[j]); }
  for (let j = i - 2; j <= i; j++) v3 += f.v[j];
  for (let j = i - 22; j <= i - 3; j++) v20 += f.v[j];
  const rg = f.h[i] - f.l[i], bd = Math.abs(c - f.o[i]), pre = (f.c[i - 1] - f.c[i - 6]) / at;
  const hammer = rg >= 0.8 * at && Math.min(f.o[i], c) - f.l[i] >= 0.6 * rg && f.h[i] - Math.max(f.o[i], c) <= 0.15 * rg && bd <= 0.35 * rg && pre < -1;
  const engulf = c > f.o[i] && f.c[i - 1] < f.o[i - 1] && f.o[i] <= f.c[i - 1] && c >= f.o[i - 1] && bd >= 0.6 * at && pre < -0.8;
  return [
    clip((c - f.e20[i]) / at), clip((c - f.e50[i]) / at), clip((c - f.e200[i]) / at, 30),
    f.e20_4[m4] > f.e50_4[m4] ? 1 : -1, c > f.e20_d[md] ? 1 : -1,
    f.r[i] / 100, f.r4[m4] / 100, clip(f.mh[i] / at),
    clip((at / c) * 100), clip((c / f.c[i - 24] - 1) * 100, 50), clip((c / f.c[i - 168] - 1) * 100, 100), clip(Math.log((v3 / 3 + 1e-9) / (v20 / 20 + 1e-9)), 3),
    clip((c - f.s20[i]) / (2 * f.d20[i]), 3), clip((f.d20[i] / f.s20[i]) * 100), hi > lo ? (c - lo) / (hi - lo) : 0.5,
    c > hi ? 1 : 0, hammer ? 1 : 0, engulf ? 1 : 0,
    clip(mk.b24 * 100, 30), mk.bUp, mk.br, mk.fg,
  ];
}
// cumpărat la închiderea orei i, vândut când scade tr de la vârf: cât de sus a ajuns vârful până atunci?
// în aceeași oră verificăm întâi scăderea, apoi vârful (cazul cel mai rău)
export function trailPeak(h, l, c, i, tr, hz = HZ) {
  const e = c[i], last = Math.min(i + hz, c.length - 1);
  let pk = e;
  for (let j = i + 1; j <= last; j++) {
    if (l[j] <= pk * (1 - tr)) return { up: pk / e - 1, done: true, exit: j };
    pk = Math.max(pk, h[j]);
  }
  return { up: pk / e - 1, done: i + hz <= c.length - 1, exit: last };
}
// piața la fiecare oră: Bitcoin + câte monede sunt peste media lor + frică/lăcomie (istoric pe zile)
export function marketCtx(res, fgHist) {
  const br = new Map();
  for (const { f } of res) for (let i = 50; i < f.c.length; i++) {
    const x = br.get(f.t[i]) || br.set(f.t[i], [0, 0]).get(f.t[i]);
    x[0] += f.c[i] > f.e50[i]; x[1]++;
  }
  const B = res.find((x) => x.e.b === 'BTC')?.f;
  if (!B) return () => null;
  const bi = new Map(B.t.map((t, i) => [t, i]));
  return (t) => {
    const j = bi.get(t), x = br.get(t);
    if (j === undefined || j < 24 || !(B.e50[j] > 0) || !x || x[1] < 10) return null;
    const fg = fgHist.get(Math.floor(t / DAY) * DAY) ?? fgHist.get(Math.floor(t / DAY) * DAY - DAY) ?? 50;
    return { b24: B.c[j] / B.c[j - 24] - 1, bUp: B.c[j] > B.e50[j] ? 1 : -1, br: x[0] / x[1], fg: fg / 100 };
  };
}

/* ---------- modelul: regresie logistică + calibrare pe date nevăzute ---------- */
export function fitLogit(X, y, lam = 10, iters = 15) {
  const d = X[0].length + 1, w = new Float64Array(d);
  for (let it = 0; it < iters; it++) {
    const g = new Float64Array(d), H = new Float64Array(d * d), xr = new Float64Array(d);
    xr[0] = 1;
    for (let n = 0; n < X.length; n++) {
      const x = X[n];
      let z = w[0];
      for (let j = 1; j < d; j++) { xr[j] = x[j - 1]; z += w[j] * xr[j]; }
      const p = sigm(z), r = p - y[n], s = Math.max(p * (1 - p), 1e-6);
      for (let a = 0; a < d; a++) { g[a] += r * xr[a]; const sa = s * xr[a]; for (let b = a; b < d; b++) H[a * d + b] += sa * xr[b]; }
    }
    for (let a = 1; a < d; a++) { g[a] += lam * w[a]; H[a * d + a] += lam; }
    for (let a = 0; a < d; a++) for (let b = 0; b < a; b++) H[a * d + b] = H[b * d + a];
    const dw = solve(H, g, d);
    let mx = 0;
    for (let a = 0; a < d; a++) { w[a] -= dw[a]; mx = Math.max(mx, Math.abs(dw[a])); }
    if (mx < 1e-6) break;
  }
  return Array.from(w);
}
function solve(A, b, n) { // eliminare Gauss cu pivot
  const M = Array.from({ length: n }, (_, i) => [...A.slice(i * n, i * n + n), b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const v = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / v; if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j]; }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}
// calibrare izotonă: „când modelul a zis atât, cât s-a întâmplat de fapt” pe săptămânile nevăzute
export function isotonic(px, y) {
  const o = px.map((p, i) => [p, y[i]]).sort((a, b) => a[0] - b[0]), bl = [];
  for (const [p, v] of o) {
    bl.push({ s: v, n: 1, x: p });
    while (bl.length > 1 && bl[bl.length - 2].s / bl[bl.length - 2].n >= bl[bl.length - 1].s / bl[bl.length - 1].n) {
      const b = bl.pop(), a = bl[bl.length - 1];
      a.s += b.s; a.n += b.n; a.x = b.x;
    }
  }
  // grupurile prea mici (câteva cazuri „100%”) se unesc cu vecinul: un procent are nevoie de cel puțin 150 de cazuri
  while (bl.length > 1 && bl[bl.length - 1].n < 150) { const b = bl.pop(), a = bl[bl.length - 1]; a.s += b.s; a.n += b.n; a.x = b.x; }
  while (bl.length > 1 && bl[0].n < 150) { const b = bl.shift(); bl[0].s += b.s; bl[0].n += b.n; }
  return bl.map((b) => [r4(b.x), r4(b.s / b.n), b.n]);
}
export const calib = (k, p) => { for (const [x, y] of k) if (p <= x) return y; return k.length ? k[k.length - 1][1] : p; };
function auc(px, y) {
  const o = px.map((p, i) => [p, y[i]]).sort((a, b) => a[0] - b[0]);
  let pos = 0, rs = 0;
  o.forEach(([, v], i) => { if (v) { pos++; rs += i + 1; } });
  const neg = o.length - pos;
  return pos && neg ? (rs - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5;
}
// învață pe primele 70% din timp, verifică pe ultimele 30% (săptămâni pe care modelul nu le-a văzut)
export function train(res, mkAt, step = 3) {
  const rows = [];
  for (const { f } of res) for (let i = 250; i < f.c.length - 1; i += step) {
    const mk = mkAt(f.t[i]);
    const x = mk && feats(f, i, mk);
    if (!x) continue;
    const lab = {};
    for (const tr of TRS) { const r = trailPeak(f.h, f.l, f.c, i, tr); for (const tg of TGS) lab[key(tg, tr)] = r.up >= tg ? 1 : r.done ? 0 : null; }
    rows.push({ t: f.t[i], x, lab });
  }
  if (rows.length < 2000) return null;
  const cut = rows.map((r) => r.t).sort((a, b) => a - b)[Math.floor(rows.length * 0.7)];
  const tr = rows.filter((r) => r.t < cut), te = rows.filter((r) => r.t >= cut), d = FEAT.length;
  const mu = Array.from({ length: d }, (_, j) => tr.reduce((s, r) => s + r.x[j], 0) / tr.length);
  const sd = Array.from({ length: d }, (_, j) => Math.sqrt(tr.reduce((s, r) => s + (r.x[j] - mu[j]) ** 2, 0) / tr.length) || 1);
  const z = (x) => x.map((v, j) => (v - mu[j]) / sd[j]);
  const m = {};
  for (const tg of TGS) for (const trl of TRS) {
    const k = key(tg, trl), A = tr.filter((r) => r.lab[k] !== null), T = te.filter((r) => r.lab[k] !== null);
    const w = fitLogit(A.map((r) => z(r.x)), A.map((r) => r.lab[k]));
    const raw = (x) => { const q = z(x); let s = w[0]; for (let j = 0; j < d; j++) s += w[j + 1] * q[j]; return sigm(s); };
    const tp = T.map((r) => raw(r.x)), ty = T.map((r) => r.lab[k]), kn = isotonic(tp, ty);
    const cal = tp.map((p) => calib(kn, p)), ord = cal.map((p, i) => [p, ty[i]]).sort((a, b) => b[0] - a[0]);
    const top = ord.slice(0, Math.max(1, Math.floor(ord.length / 10))), hi = ord.filter(([p]) => p >= DEF.min);
    m[k] = {
      w, kn,
      val: { n: T.length, base: r4(ty.reduce((s, v) => s + v, 0) / (ty.length || 1)), auc: r4(auc(tp, ty)), top: r4(top.reduce((s, [, v]) => s + v, 0) / top.length), best: r4(ord[0]?.[0] || 0), n90: hi.length, w90: hi.filter(([, v]) => v).length },
    };
  }
  return { mu, sd, m, n: rows.length, cut };
}
export function predict(M, k, x) {
  const { w, kn } = M.m[k], d = FEAT.length, q = x.map((v, j) => (v - M.mu[j]) / M.sd[j]);
  let s = w[0];
  for (let j = 0; j < d; j++) s += w[j + 1] * q[j];
  // de ce: cât schimbă fiecare semnal șansa față de o monedă obișnuită
  const why = q.map((v, j) => [j, Math.round((sigm(s) - sigm(s - w[j + 1] * v)) * 1000) / 10]).filter(([, p]) => Math.abs(p) >= 0.5).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5);
  return { p: calib(kn, sigm(s)), raw: sigm(s), why }; // raw: scorul fin, doar pentru ordinea din BUY
}

/* ---------- Binance ---------- */
async function klines(sym, iv, limit, { start, end } = {}) {
  let u = `${BN}/api/v3/klines?symbol=${sym}&interval=${iv}&limit=${limit}`;
  if (start) u += `&startTime=${Math.floor(start)}`;
  if (end) u += `&endTime=${Math.floor(end)}`;
  return (await json(u)).map((k) => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[7] }));
}
const closed = (k, ms, now = Date.now()) => k.filter((x) => x.t + ms <= now);
async function hours(sym) {
  const a = await klines(sym, '1h', 1000);
  if (a.length < 1000) return a;
  return (await klines(sym, '1h', 1000, { end: a[0].t - 1 })).concat(a);
}
async function analyze(e) {
  const a = closed(await hours(e.ref), HOUR);
  if (a.length < 700) return null; // listată de prea puțin timp: nu avem destul trecut
  return { e, f: prep(a), spark: a.slice(-48).map((x) => sig(x.c)) };
}

/* ---------- știri ---------- */
const gn = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q + ' when:1d')}&hl=en-US&gl=US&ceid=US:en`;
const FEEDS = [
  ['CoinDesk', 'https://www.coindesk.com/arc/outboundfeeds/rss/'],
  ['Cointelegraph', 'https://cointelegraph.com/rss'],
  ['Decrypt', 'https://decrypt.co/feed'],
  ['The Block', 'https://www.theblock.co/rss.xml'],
  ['Bitcoin Magazine', 'https://bitcoinmagazine.com/.rss/full/'],
  ['CryptoSlate', 'https://cryptoslate.com/feed/'],
  ['Google News', gn('bitcoin OR crypto OR ethereum')],
  ['Google News', gn('"Federal Reserve" OR inflation OR "interest rates" OR recession')],
  ['Google News', gn('war OR sanctions OR tariffs OR China OR "oil prices"')],
  ['Google News', gn('"stock market" OR "Wall Street" OR "gold price"')],
];
const NEG = /\b(hack(ed|s)?|exploit(ed|s)?|stolen|drain(ed)?|breach|lawsuit|sues?d?|fraud|scam|ponzi|delist(s|ed|ing)?|bans?|banned|crash(es|ed)?|plunges?d?|tumbles?d?|slumps?d?|sinks?|sank|bankrupt(cy)?|insolven\w*|liquidat\w*|sell-?off|dumps?|dumped|outflows?|investigat\w*|probe|halts?|halted|suspend(s|ed)?|vulnerabilit\w*|rug ?pull|warns?|warning|recession|war|attacks?|attacked|missiles?|sanctions?|tariffs?|fears?|slides?|drops?|falls?|fell)\b/gi;
const POS = /\b(surges?d?|rall(y|ies|ied)|soars?|soared|jumps?|jumped|climbs?|climbed|gains?|gained|record high|all-time high|approv(al|e|ed|es)|partnership|adopt(s|ed|ion)|inflows?|upgrades?d?|launch(es|ed)?|bullish|rebounds?|rebounded|breakout|accumulat\w*|rate cuts?|cuts? rates|rises?|rose)\b/gi;
const STRONG = /\b(hack(ed)?|exploit(ed)?|stolen|drained|delist(s|ed|ing)?|bankrupt(cy)?|insolven\w*|fraud|rug ?pull|sec (sues|charges)|halts? (withdrawals|trading))\b/i;
const GLOBAL = /\b(fed|federal reserve|powell|inflation|cpi|interest rates?|recession|tariffs?|war|sanctions?|china|oil|treasury|jobs report|unemployment|ecb|trump)\b/i;
const GLOBAL_BAD = /\b(war|invasion|missile|nuclear|default|bank collapse|market crash|emergency)\b/i;
function decode(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
export function parseRss(xml, src) {
  const out = [];
  for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/g)) {
    const tag = (n) => { const r = new RegExp(`<${n}\\b[^>]*>([\\s\\S]*?)</${n}>`).exec(m[0]); return r ? decode(r[1]) : ''; };
    const title = tag('title'), link = tag('link'), source = tag('source');
    if (title && /^https?:/.test(link)) out.push({ title, link, src: source || src, t: Date.parse(tag('pubDate')) || 0 });
  }
  return out;
}
function tagCoins(title, bases) {
  const out = new Set();
  for (const [b, rx] of NAME_RX) if (bases.has(b) && rx.test(title) && (!WORDY.has(b) || CRYPTO_CTX.test(title))) out.add(b);
  for (const w of title.match(/\b[A-Z0-9]{3,10}\b/g) || []) if (bases.has(w) && !COMMON.has(w)) out.add(w);
  return [...out];
}
async function gemini(items) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !items.length) return null;
  const prompt = 'Ești analist de piețe. Pentru fiecare titlu de știre de mai jos, spune impactul probabil asupra piețelor crypto: '
    + 's = 1 bun, -1 rău, 0 neutru; "strong": true doar pentru evenimente grave (hack, fraudă, faliment, delistare, război nou, criză bancară). '
    + 'Apoi "summary": 2 propoziții simple, în limba română, despre ce se întâmplă azi în lume și ce înseamnă pentru piețe. '
    + 'Răspunde doar cu JSON: {"items":[{"i":0,"s":1,"strong":false}],"summary":"..."}\n\n'
    + items.map((x, i) => `${i}. ${x.title}`).join('\n');
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const r = await get(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', temperature: 0.2 } }),
  }, 1);
  const d = await r.json();
  return JSON.parse(d.candidates[0].content.parts[0].text);
}
async function news(st, now, bases) {
  if (st.cache.news && now - st.cache.news.t < 4 * MIN) return st.cache.news;
  const lists = await Promise.all(FEEDS.map(([src, u]) => text(u).then((x) => parseRss(x, src)).catch(() => [])));
  const seen = new Set(), items = [];
  for (const it of lists.flat().sort((a, b) => b.t - a.t)) {
    if (now - it.t > DAY || it.t > now + HOUR) continue;
    const key = it.title.toLowerCase().replace(/\s+-\s+[^-]+$/, '').replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 70);
    if (seen.has(key)) continue;
    seen.add(key);
    const neg = (it.title.match(NEG) || []).length, pos = (it.title.match(POS) || []).length;
    items.push({ ...it, key, s: Math.sign(pos - neg), strong: STRONG.test(it.title) || (GLOBAL_BAD.test(it.title) && neg > pos), g: GLOBAL.test(it.title), coins: tagCoins(it.title, bases) });
    if (items.length >= 80) break;
  }
  // AI-ul (dacă are cheie) rulează cel mult o dată la 20 de minute, ca să rămână gratuit; între timp îi
  // refolosim verdictele pentru titlurile deja văzute
  const ai = (st.cache.ai ||= { t: 0, sum: null, v: {} });
  if (process.env.GEMINI_API_KEY && now - ai.t >= 20 * MIN) {
    ai.t = now;
    try {
      const out = await gemini(items.slice(0, 50));
      if (out?.items) { ai.v = {}; for (const x of out.items) { const it = items[x.i]; if (it) ai.v[it.key] = [Math.sign(+x.s) || 0, x.strong ? 1 : 0]; } }
      if (typeof out?.summary === 'string') ai.sum = out.summary.slice(0, 400);
    } catch (e) { console.log('AI știri:', e.message); }
  }
  for (const it of items) { const v = ai.v[it.key]; if (v) { it.s = v[0]; it.strong = !!v[1]; } }
  return (st.cache.news = { t: now, items, ai: process.env.GEMINI_API_KEY ? ai.sum : null });
}

/* ---------- Echipa: 4 AI-uri gratuite care discută în spate; în aplicație apar doar rezultatele ---------- */
// Kilo și OVH au modele gratuite fără cheie; dacă unul e ocupat, trecem la următorul
const LLMS = [
  ['https://api.kilo.ai/api/gateway/v1/chat/completions', 'google/gemma-4-31b-it:free'],
  ['https://api.kilo.ai/api/gateway/v1/chat/completions', 'nvidia/nemotron-3.5-lightning:free'],
  ['https://api.kilo.ai/api/gateway/v1/chat/completions', 'nvidia/nemotron-3-ultra-550b-a55b:free'],
  ['https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions', 'gpt-oss-120b'],
  ['https://oai.endpoints.kepler.ai.cloud.ovh.net/v1/chat/completions', 'Meta-Llama-3_3-70B-Instruct'],
];
export function parseJson(s) { // modelele pun uneori JSON-ul în ```json … ``` sau scriu ceva înainte
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  return JSON.parse(s.slice(a, b + 1));
}
async function ask(system, user, until) {
  for (const [url, model] of LLMS) {
    const left = until - Date.now();
    if (left < 15000) break; // scanarea are 10 minute pe GitHub: Echipa primește cel mult 4
    try {
      const r = await get(url, {
        method: 'POST', timeout: Math.min(120000, left), headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, temperature: 0.3, max_tokens: 12000, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
      }, 1);
      return parseJson((await r.json()).choices[0].message.content);
    } catch (e) { console.log('Echipa', model, e.message); }
  }
  return null;
}
const ROLES = 'Ești o echipă de analiști crypto care lucrează împreună: Cercetașul alege monedele cu mișcarea cea mai promițătoare, '
  + 'Analistul de știri verifică dacă știrile și lumea susțin mișcarea, Analistul de grafice verifică graficul și riscul. '
  + 'Fiți exigenți: e mai bine nicio monedă decât una slabă.';
const SKEPTIC = 'Ești Scepticul echipei. Treaba ta e să găsești motivele pentru care fiecare cumpărare propusă ar pierde bani '
  + '(trend slab, știri rele, Bitcoin în scădere, eveniment important aproape, monedă care a urcat deja prea mult). '
  + 'Aprobi doar ce rezistă criticii tale.';
// rulează cel mult o dată la 30 de minute; ce discută echipa rămâne pe server, aplicația primește doar alegerile finale
async function team(st, now, cands, ctx, cfg) {
  const T = (st.team ||= { t: 0, picks: [] });
  if (now - T.t < 30 * MIN || !cands.length) return null;
  const until = Date.now() + 4 * MIN;
  const brief = `Regula: cumpărăm doar dacă moneda poate urca +${cfg.tg}% înainte să scadă ${cfg.tr}% de la cel mai înalt punct.\n`
    + `Piața: ${ctx}\nMonede (șansa e modelul statistic al lui Ulise, din trecut):\n`
    + cands.map((c) => `- ${c.b} (${c.n || c.b}): preț ${c.p}, 24h ${pct(c.ch)}, șansă ${c.chance}%, ajută: ${c.up || '—'}; încurcă: ${c.dn || '—'}`
      + `${c.r.length ? `; riscuri: ${c.r.join('; ')}` : ''}${c.news.length ? `; știri: ${c.news.join(' | ')}` : ''}`).join('\n');
  const prop = await ask(ROLES, `${brief}\n\nAlegeți cel mult 3 monede de cumpărat acum (sau niciuna). Răspundeți doar cu JSON: `
    + '{"picks":[{"b":"BTC","why":"motivul, o propoziție simplă în română"}]}', until);
  if (!prop) return null; // niciun AI n-a răspuns: păstrăm alegerile de data trecută și reîncercăm la scanarea următoare
  T.t = now;
  const picks = (Array.isArray(prop.picks) ? prop.picks : []).filter((p) => cands.some((c) => c.b === p?.b)).slice(0, 3);
  let ok = [];
  if (picks.length) {
    const sk = await ask(SKEPTIC, `${brief}\n\nEchipa propune:\n${picks.map((p) => `- ${p.b}: ${p.why}`).join('\n')}\n\nPentru fiecare, spune dacă rezistă. `
      + 'Răspunde doar cu JSON: {"v":[{"b":"BTC","ok":true,"why":"de ce, o propoziție simplă în română"}]}', until);
    const v = (b) => (Array.isArray(sk?.v) ? sk.v : []).find((x) => x?.b === b);
    ok = picks.filter((p) => v(p.b)?.ok === true).map((p) => ({ b: p.b, why: String(p.why || '').slice(0, 200), sk: String(v(p.b).why || '').slice(0, 200) }));
  }
  T.picks = ok;
  console.log(`Echipa: ${picks.length} propuse, ${ok.length} aprobate de Sceptic`);
  return ok;
}

/* ---------- calendar economic + frică/lăcomie ---------- */
const EVENTS = [
  [/federal funds rate|fomc statement/i, 'Decizia Fed pe dobândă'], [/fomc press/i, 'Conferința Fed'], [/fomc.*minutes/i, 'Minutele Fed'],
  [/economic projections/i, 'Prognozele Fed'],
  [/pce/i, 'Inflația PCE'], [/cpi/i, 'Inflația (CPI)'], [/ppi/i, 'Prețurile producătorilor (PPI)'], [/non-?farm/i, 'Locurile de muncă (NFP)'],
  [/unemployment rate/i, 'Șomajul'], [/unemployment claims/i, 'Cererile de ajutor de șomaj'], [/gdp/i, 'PIB-ul'], [/retail sales/i, 'Vânzările retail'],
  [/pmi/i, 'Indicele PMI'], [/powell|fed chair/i, 'Discursul lui Powell (Fed)'], [/main refinancing rate|monetary policy statement/i, 'Decizia BCE pe dobândă'],
  [/ecb press|lagarde/i, 'Conferința BCE'],
];
const roEvent = (t, c) => `${(EVENTS.find(([rx]) => rx.test(t)) || [0, t])[1]} · ${c === 'USD' ? 'SUA' : 'zona euro'}`;
async function calendar(st, now) {
  if (st.cache.cal && now - st.cache.cal.t < HOUR) return st.cache.cal.items;
  try {
    const a = await json('https://nfs.faireconomy.media/ff_calendar_thisweek.json');
    const items = a.filter((x) => x.impact === 'High' && (x.country === 'USD' || x.country === 'EUR'))
      .map((x) => ({ t: Date.parse(x.date), title: roEvent(x.title, x.country) }))
      .filter((x, i, all) => x.t && all.findIndex((y) => y.t === x.t && y.title === x.title) === i);
    st.cache.cal = { t: now, items };
    return items;
  } catch (e) { console.log('calendar:', e.message); return st.cache.cal?.items || []; }
}
const FNG_RO = { 'Extreme Fear': 'Frică extremă', Fear: 'Frică', Neutral: 'Neutru', Greed: 'Lăcomie', 'Extreme Greed': 'Lăcomie extremă' };
// frica/lăcomia de azi + istoricul pe zile (intră în model ca semnal)
async function fearGreed(st, now) {
  if (!st.cache.fg || now - st.cache.fg.t >= HOUR) {
    try {
      const d = (await json('https://api.alternative.me/fng/?limit=400')).data;
      st.cache.fg = { t: now, d: d.map((x) => [+x.timestamp * 1000, +x.value, x.value_classification]) };
    } catch (e) { console.log('frică/lăcomie:', e.message); }
  }
  const d = st.cache.fg?.d || [];
  return { now: d[0] ? { v: d[0][1], l: FNG_RO[d[0][2]] || d[0][2] } : null, hist: new Map(d.map(([t, v]) => [Math.floor(t / DAY) * DAY, v])) };
}

/* ---------- notificări + pozițiile utilizatorului (prin ntfy) ---------- */
let sent = 0;
async function notify(title, message, priority = 3) {
  if (!TOPIC || sent >= 8) return; // cel mult 8 notificări pe scanare: fără avalanșe
  try {
    await get('https://ntfy.sh/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: TOPIC, title, message, priority, click: APP }) }, 2);
    sent++;
    await sleep(600);
  } catch (e) { console.log('ntfy:', e.message); }
}
// aplicația trimite pe „<cod>-stare” lista ta de poziții și setările; ntfy o păstrează 12 ore, așa că o retrimitem din 6 în 6 ore
async function readPositions() {
  if (!TOPIC) return null;
  let best = null;
  for (const line of (await text(`https://ntfy.sh/${TOPIC}-stare/json?poll=1&since=12h`)).split('\n')) {
    try {
      const m = JSON.parse(line);
      if (m.event !== 'message') continue;
      const s = JSON.parse(m.message);
      if (s?.v && Array.isArray(s.pos) && (!best || s.v >= best.s.v)) best = { s, time: m.time * 1000, raw: m.message };
    } catch { /* alte mesaje */ }
  }
  return best;
}
export const cfgOf = (c) => {
  const x = { ...DEF, ...c };
  return { tg: TGS.includes(x.tg / 100) ? x.tg : DEF.tg, tr: TRS.includes(x.tr / 100) ? x.tr : DEF.tr, min: Math.min(0.99, Math.max(0.05, +x.min || DEF.min)) };
};
async function watch(st, s, now, risk) {
  const cfg = cfgOf(s.cfg), keep = {}, alerts = [];
  for (const p of s.pos.slice(0, 40)) {
    if (!p?.id || !/^[A-Z0-9]+$/.test(p.s || '') || !(p.p > 0)) continue;
    const w = (keep[p.id] = st.pos[p.id] || { pk: p.p, last: p.t || now, f: {} });
    const gap = now - w.last, iv = gap <= 16 * HOUR ? ['1m', MIN] : gap <= 80 * HOUR ? ['5m', 5 * MIN] : ['1h', HOUR];
    let ks;
    try { ks = closed(await klines(p.s, iv[0], 1000, { start: w.last }), iv[1], now); } catch (e) { console.log('poziție', p.s, e.message); continue; }
    for (const k of ks) {
      const fresh = k.t >= now - 3 * HOUR; // ce s-a întâmplat de mult doar marcăm, nu mai trimitem notificare
      if (!w.f.trail && k.l <= w.pk * (1 - cfg.tr / 100)) { w.f.trail = k.t; if (fresh) alerts.push({ type: 'trail', p, at: k.l, pk: w.pk }); }
      w.pk = Math.max(w.pk, k.h);
      if (!w.f.tg && w.pk >= p.p * (1 + cfg.tg / 100)) { w.f.tg = k.t; if (fresh) alerts.push({ type: 'tg', p, at: w.pk }); }
      w.last = k.t + iv[1];
    }
    const why = risk.get(p.b);
    if (why?.length && !w.f.trail && now - (w.f.warn || 0) >= 6 * HOUR) { w.f.warn = now; alerts.push({ type: 'warn', p, why }); }
  }
  st.pos = keep; // ce ai vândut iese din urmărire
  for (const a of alerts) {
    const { p } = a, rel = (x) => pct(x / p.p - 1);
    if (a.type === 'warn' ? now - (p.n?.warn || 0) < 6 * HOUR : p.n?.[a.type]) continue; // aplicația, deschisă, a trimis-o deja
    if (a.type === 'trail') await notify(`🔴 SELL ${p.b}`, `A scăzut ${cfg.tr}% de la vârf: vârful a fost ${fmt(a.pk)} (${rel(a.pk)}), acum ${fmt(a.at)} (${rel(a.at)}).`, 5);
    else if (a.type === 'tg') await notify(`✅ ${p.b} a atins +${cfg.tg}%`, `${fmt(p.p)} → ${fmt(a.at)}. Ulise urmărește vârful și îți dă SELL când scade ${cfg.tr}% de la el.`, 4);
    else await notify(`⚠️ Atenție la ${p.b}`, `E posibil să scadă: ${a.why.join('; ')}.`, 4);
  }
  return cfg;
}
// jurnalul: fiecare predicție verde e verificată pe prețurile care au urmat (scăderea înaintea vârfului în aceeași oră)
export function resolve(j, f, now) {
  let pk = j.pk || j.e;
  for (let i = 0; i < f.c.length; i++) {
    if (f.t[i] < (j.lt || j.t)) continue;
    if (f.l[i] <= pk * (1 - j.tr / 100)) { j.s = pk >= j.e * (1 + j.tg / 100) ? 1 : -1; j.x = f.t[i]; break; }
    pk = Math.max(pk, f.h[i]);
    if (pk >= j.e * (1 + j.tg / 100)) { j.s = 1; j.x = f.t[i]; break; }
    j.lt = f.t[i] + HOUR;
  }
  j.pk = sig(pk);
  if (!j.s && now - j.t > HZ * HOUR) { j.s = -1; j.x = now; }
  return j;
}

/* ---------- scanarea ---------- */
async function main() {
  const dir = process.argv[2] || 'out', t0 = Date.now(), now = t0;
  mkdirSync(dir, { recursive: true });
  let st = {};
  try { st = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')); } catch { /* prima scanare */ }
  st.notified ||= {}; st.newsSent ||= []; st.evSent ||= {}; st.pos ||= {}; st.cache ||= {}; st.jr ||= [];

  const [ex, tk] = await Promise.all([json(`${BN}/api/v3/exchangeInfo?permissions=SPOT`), json(`${BN}/api/v3/ticker/24hr`)]);
  const tick = new Map(tk.map((x) => [x.symbol, x]));
  const eurUsd = +(tick.get('EURUSDT')?.lastPrice || 1.08);
  const bases = new Map();
  for (const s of ex.symbols) {
    if (s.status !== 'TRADING' || !QUOTES.includes(s.quoteAsset) || SKIP.has(s.baseAsset)) continue;
    if (!bases.has(s.baseAsset)) bases.set(s.baseAsset, { b: s.baseAsset, q: {} });
    bases.get(s.baseAsset).q[s.quoteAsset] = s.symbol;
  }
  const uni = [];
  for (const e of bases.values()) {
    e.ref = e.q.USDT || e.q.USDC || e.q.EUR;
    const t = tick.get(e.ref);
    if (!t || !(+t.lastPrice > 0)) continue;
    e.p = +t.lastPrice; e.ch = +t.priceChangePercent / 100;
    e.vol = +t.quoteVolume * (e.ref.endsWith('EUR') ? eurUsd : 1);
    if (Math.abs(e.p - 1) < 0.02 && Math.abs(e.ch) < 0.005 && !NAMES[e.b]) continue; // aproape sigur o monedă-dolar
    uni.push(e);
  }
  const liquid = uni.filter((e) => e.vol >= MIN_VOL);
  const res = (await pool(liquid, 8, analyze)).filter(Boolean);
  const [fg, ev] = await Promise.all([fearGreed(st, now), calendar(st, now)]);
  const mkAt = marketCtx(res, fg.hist);
  const t1 = Date.now(), M = train(res, mkAt);
  if (!M) throw new Error('prea puține date pentru model');
  console.log(`model: ${M.n} situații din trecut, ${((Date.now() - t1) / 1000).toFixed(1)} s`);

  const nw = await news(st, now, new Set(uni.map((e) => e.b)));
  const byCoin = new Map();
  for (const it of nw.items) for (const b of it.coins) (byCoin.get(b) || byCoin.set(b, []).get(b)).push(it);
  const badNews = (b) => (byCoin.get(b) || []).find((it) => it.strong && it.s < 0);
  const evNear = ev.find((x) => x.t > now && x.t - now <= HOUR);
  const B = res.find((x) => x.e.b === 'BTC')?.f, bj = B ? B.c.length - 1 : 0, btc4 = B ? B.c[bj] / B.c[bj - 4] - 1 : 0;

  let ps = null;
  try { ps = await readPositions(); } catch (e) { console.log('stare ntfy:', e.message); }
  const cfg = cfgOf(ps?.s.cfg), K0 = key(cfg.tg / 100, cfg.tr / 100);

  const coins = [], risk = new Map(), green = [];
  for (const x of res) {
    const { e, f } = x, i = f.c.length - 1, mk = mkAt(f.t[i]), fx = mk && feats(f, i, mk);
    if (!fx) continue;
    const P = {}, bad = badNews(e.b);
    const R = {}; // ordinea fină în interiorul aceluiași procent
    for (const k of Object.keys(M.m)) { const q = predict(M, k, fx); P[k] = Math.round(q.p * 100); R[k] = Math.round(q.raw * 1e4); }
    const { why } = predict(M, K0, fx);
    const r = [];
    if (f.c[i] < f.e20[i] && f.mh[i] < 0 && f.e20[i] < f.e50[i]) r.push('graficul pe o oră s-a întors în jos');
    if (btc4 <= -0.02) r.push(`Bitcoin a scăzut ${pct(btc4)} în 4 ore`);
    if (bad) r.push(`știre rea: ${bad.title}`);
    if (evNear) r.push(`la ${hhmm(evNear.t)} e ${evNear.title}`);
    if (r.length) risk.set(e.b, r);
    const block = bad ? 'știre gravă' : evNear ? `${evNear.title} la ${hhmm(evNear.t)}` : 0;
    const c = {
      b: e.b, n: NAMES[e.b] || '', s: e.ref, q: QUOTES.filter((q) => e.q[q]).map((q) => QCODE[q]).join(''), p: sig(e.p), ch: r4(e.ch),
      P, R, y: why, r, x: block, sp: x.spark,
      news: (byCoin.get(e.b) || []).slice(0, 3).map(({ title, link, src, t, s }) => ({ title, link, src, t, s })),
    };
    coins.push(c);
    if (!block && P[K0] / 100 >= cfg.min) green.push(c);
  }
  coins.sort((a, b) => b.P[K0] - a.P[K0] || b.R[K0] - a.R[K0]);

  // pozițiile utilizatorului (SELL și ⚠️), înaintea notificărilor BUY, fiindcă sunt mai urgente
  if (ps) {
    await watch(st, ps.s, now, risk);
    if (now - ps.time > 6 * HOUR) await get(`https://ntfy.sh/${TOPIC}-stare`, { method: 'POST', body: ps.raw }, 2).catch(() => {});
  }

  // jurnalul: notăm fiecare predicție verde (una deschisă pe monedă) și le verificăm pe cele deschise
  const fBy = new Map(res.map((x) => [x.e.b, x.f]));
  for (const c of green) {
    if (st.jr.some((j) => j.b === c.b && !j.s)) continue;
    const f = fBy.get(c.b);
    st.jr.push({ b: c.b, t: f.t[f.t.length - 1] + HOUR, e: f.c[f.c.length - 1], p: c.P[K0], tg: cfg.tg, tr: cfg.tr, s: 0 });
  }
  for (const j of st.jr) if (!j.s && fBy.has(j.b)) resolve(j, fBy.get(j.b), now);
  st.jr = st.jr.slice(-300);
  const done = st.jr.filter((j) => j.s);

  // Echipa: discută în spate cele mai bune 8 monede după Ulise. Ca s-o comparăm cinstit, la fiecare discuție notăm
  // și prima alegere a lui Ulise (uj); ambele jurnale se verifică singure pe prețurile care urmează
  st.tj ||= []; st.uj ||= [];
  const cands = coins.filter((c) => !c.x).slice(0, 8).map((c) => ({
    b: c.b, n: c.n, p: c.p, ch: c.ch, chance: c.P[K0], r: c.r, news: c.news.map((n) => n.title),
    up: c.y.filter(([, d]) => d > 0).map(([j]) => FEAT[j].toLowerCase()).join(', '), dn: c.y.filter(([, d]) => d < 0).map(([j]) => FEAT[j].toLowerCase()).join(', '),
  }));
  const ctx = `Bitcoin ${pct(uni.find((e) => e.b === 'BTC')?.ch || 0)} în 24h și ${pct(btc4)} în 4h; frică/lăcomie ${fg.now ? `${fg.now.v} (${fg.now.l})` : 'necunoscut'}`
    + `${evNear ? `; în mai puțin de o oră: ${evNear.title}` : ''}${nw.ai ? `; lumea azi: ${nw.ai}` : ''}`;
  const tp = await team(st, now, cands, ctx, cfg);
  const open = (jr, b, extra) => {
    const f = fBy.get(b);
    if (f && !jr.some((j) => j.b === b && !j.s)) jr.push({ b, t: f.t[f.t.length - 1] + HOUR, e: f.c[f.c.length - 1], tg: cfg.tg, tr: cfg.tr, s: 0, ...extra });
  };
  if (tp) {
    for (const p of tp) open(st.tj, p.b, { why: p.why });
    if (cands[0]) open(st.uj, cands[0].b, { p: cands[0].chance });
  }
  for (const jr of [st.tj, st.uj]) for (const j of jr) if (!j.s && fBy.has(j.b)) resolve(j, fBy.get(j.b), now);
  st.tj = st.tj.slice(-300); st.uj = st.uj.slice(-300);
  const sc = (jr) => { const d = jr.filter((j) => j.s); return { n: d.length, w: d.filter((j) => j.s > 0).length }; };
  for (const p of tp || []) {
    if (now - (st.notified['T:' + p.b] || 0) < 12 * HOUR) continue;
    st.notified['T:' + p.b] = now;
    await notify(`🤝 Echipa: BUY ${p.b}`, `${p.why} Ținta +${cfg.tg}%, SELL la ${cfg.tr}% sub vârf. Nu e garanție. Tu decizi.`, 4);
  }

  // notificări BUY: o dată la 12 ore pe monedă
  for (const c of green.slice(0, 3)) {
    if (now - (st.notified[c.b] || 0) < 12 * HOUR) continue;
    st.notified[c.b] = now;
    const why = c.y.filter(([, d]) => d > 0).slice(0, 2).map(([j]) => FEAT[j].toLowerCase()).join(', ');
    await notify(`🟢 BUY ${c.b}`, `Șansă ${c.P[K0]}% să urce +${cfg.tg}% înainte să scadă ${cfg.tr}% de la vârf.${why ? ` Ajută: ${why}.` : ''} Nu e garanție. Tu decizi.`, 4);
  }
  // evenimente mari în următoarele 2 ore
  for (const x of ev.filter((y) => y.t > now && y.t - now <= 2 * HOUR)) {
    const k = `${x.t}|${x.title}`;
    if (st.evSent[k]) continue;
    st.evSent[k] = now;
    await notify(`⚠️ La ${hhmm(x.t)}: ${x.title}`, 'Piețele pot sări brusc în jurul acestei ore.', 4);
  }
  // știri grave: despre ce ai cumpărat, despre Bitcoin/Ethereum sau despre lume
  const held = new Set((ps?.s.pos || []).map((p) => p.b));
  for (const it of nw.items.filter((y) => y.strong && y.s < 0 && now - y.t < 3 * HOUR)) {
    const mine = it.coins.find((b) => held.has(b));
    if (!mine && !it.g && !it.coins.some((b) => b === 'BTC' || b === 'ETH')) continue;
    if (st.newsSent.includes(it.link)) continue;
    st.newsSent.push(it.link);
    await notify(mine ? `📰 Atenție la ${mine}` : '📰 Știre importantă', `${it.title} (${it.src})`, mine ? 5 : 4);
    break; // cel mult una pe scanare
  }
  st.newsSent = st.newsSent.slice(-200);
  for (const [k, t] of Object.entries(st.evSent)) if (now - t > 3 * DAY) delete st.evSent[k];
  for (const [k, t] of Object.entries(st.notified)) if (now - t > 2 * DAY) delete st.notified[k];

  const data = {
    v: 2, t: now, nt: TOPIC ? 1 : 0, def: DEF, tgs: TGS.map((x) => x * 100), trs: TRS.map((x) => x * 100), // nt: aplicația vede dacă serverul are codul de notificări, fără să-l afle
    team: { t: st.team?.t || 0, picks: now - (st.team?.t || 0) < 2 * HOUR ? st.team.picks : [], // o recomandare veche nu mai e recomandare
      score: sc(st.tj), ctl: sc(st.uj), jr: st.tj.slice(-60).reverse() },
    stats: { all: uni.length, liquid: liquid.length, analyzed: coins.length, rows: M.n, cut: M.cut, feats: FEAT.length },
    val: Object.fromEntries(Object.entries(M.m).map(([k, m]) => [k, m.val])),
    feat: FEAT, c: coins,
    score: { n: done.length, w: done.filter((j) => j.s > 0).length },
    jr: st.jr.slice(-100).reverse(),
    fg: fg.now, btc: B ? { ch: r4(uni.find((e) => e.b === 'BTC')?.ch || 0), c4: r4(btc4) } : null, ai: nw.ai,
    ev: ev.filter((x) => x.t >= now - 2 * HOUR && x.t <= now + 2 * DAY),
    uni: uni.sort((a, b) => b.vol - a.vol).map((e) => [e.b, QUOTES.filter((q) => e.q[q]).map((q) => QCODE[q]).join(''), sig(e.p), r4(e.ch)]),
    nm: Object.fromEntries(Object.entries(NAMES).filter(([b]) => bases.has(b))),
    news: nw.items.slice(0, 40).map(({ title, link, src, t, s, strong, coins: cs }) => ({ title, link, src, t, s, strong, coins: cs })),
    pos: Object.fromEntries(Object.entries(st.pos).map(([id, w]) => [id, { pk: sig(w.pk), f: w.f }])),
  };
  writeFileSync(join(dir, 'data.json'), JSON.stringify(data));
  writeFileSync(join(dir, 'state.json'), JSON.stringify(st));
  const v = M.m[K0].val;
  console.log(`Ulise: ${uni.length} monede, ${liquid.length} cu volum, ${coins.length} analizate, ${green.length} verzi, ${nw.items.length} știri, ${sent} notificări, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log(`+${cfg.tg}% / SELL ${cfg.tr}% pe date nevăzute: la întâmplare ${(v.base * 100).toFixed(1)}%, cele mai bune 10% ${(v.top * 100).toFixed(1)}%, AUC ${v.auc}, cazuri ≥90%: ${v.n90} (${v.w90} bune)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
