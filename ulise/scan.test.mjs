// Verificări rapide pentru matematica scannerului: node --test ulise/
import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, rsi, trailPeak, isotonic, calib, resolve, aggregate, parseRss, parseJson } from './scan.mjs';

test('media EMA: pe un preț constant rămâne prețul, înainte de perioadă nu există', () => {
  const e = ema(Array(30).fill(5), 10);
  assert.ok(Number.isNaN(e[8]));
  assert.equal(e[9], 5);
  assert.equal(e[29], 5);
});

test('RSI: doar creșteri = 100, doar scăderi = 0', () => {
  const up = Array.from({ length: 30 }, (_, i) => 10 + i);
  assert.equal(rsi(up)[29], 100);
  assert.equal(rsi([...up].reverse())[29], 0);
});

test('SELL la vârf: vârful până la scăderea de 3%; scăderea și vârful în aceeași oră = întâi scăderea', () => {
  // 100 → vârf 106 → scade sub 102,82 (3% sub 106)
  assert.equal(trailPeak([100, 103, 106, 104], [100, 101, 104, 102], [100, 102, 105, 103], 0, 0.03).up.toFixed(2), '0.06');
  // ora 1 coboară la 96,9 (−3,1%) chiar dacă urcă și la 108: vârful rămâne prețul de intrare
  assert.equal(trailPeak([100, 108, 110], [100, 96.9, 105], [100, 100, 106], 0, 0.03).up, 0);
  // fără scădere până la capătul datelor: nedecis
  assert.equal(trailPeak([100, 101], [100, 99.5], [100, 100], 0, 0.03, 5).done, false);
});

test('calibrarea: șansele urcă odată cu scorul și dau procentul real din fiecare grup', () => {
  const px = Array.from({ length: 600 }, (_, i) => i / 600), k = isotonic(px, px.map((p) => +(p > 0.5)));
  assert.ok(calib(k, 0.1) <= calib(k, 0.6) && calib(k, 0.6) <= calib(k, 0.95));
  assert.ok(calib(k, 0.95) === 1 && calib(k, 0.1) === 0);
  assert.ok(isotonic([0.1, 0.9], [0, 1]).length === 1); // două cazuri nu fac un procent
});

test('jurnalul: +5% atins = bun; 3% sub vârf înainte = greșit', () => {
  const H = 3600e3, f = (h, l) => ({ t: h.map((_, i) => i * H), h, l, c: h });
  assert.equal(resolve({ b: 'X', t: H, e: 100, tg: 5, tr: 3, s: 0 }, f([100, 102, 106], [100, 99, 101]), 2 * H).s, 1);
  assert.equal(resolve({ b: 'X', t: H, e: 100, tg: 5, tr: 3, s: 0 }, f([100, 102, 104], [100, 96.9, 101]), 2 * H).s, -1);
  assert.equal(resolve({ b: 'X', t: H, e: 100, tg: 5, tr: 3, s: 0 }, f([100, 102], [100, 99.5]), 2 * H).s, 0);
});

test('lumânările de o oră se adună corect în lumânări de 4 ore', () => {
  const H = 3600e3;
  const a = [0, 1, 2, 3, 4].map((i) => ({ t: i * H, h: 10 + i, l: 5 - i, c: 7 + i }));
  const g = aggregate(a, 4 * H);
  assert.equal(g.length, 2);
  assert.deepEqual([g[0].h, g[0].l, g[0].c], [13, 2, 10]);
});

test('știrile RSS: titlu, link, sursă și dată', () => {
  const x = parseRss('<item><title><![CDATA[Bitcoin &amp; Ether rally]]></title><link>https://ex.com/a</link><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate><source url="x">Reuters</source></item>', 'Google News');
  assert.deepEqual(x[0], { title: 'Bitcoin & Ether rally', link: 'https://ex.com/a', src: 'Reuters', t: Date.parse('Tue, 08 Dec 2026 10:00:00 GMT') });
});

test('răspunsul AI-ului: JSON-ul se găsește și în ```json … ``` sau după text', () => {
  assert.deepEqual(parseJson('Iată:\n```json\n{"picks":[{"b":"BTC","why":"x"}]}\n```'), { picks: [{ b: 'BTC', why: 'x' }] });
  assert.throws(() => parseJson('niciun JSON'));
});
