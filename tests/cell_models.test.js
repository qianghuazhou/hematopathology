// Unit tests for the cell-based tool models. Run: node --test tests/cell_models.test.js
// No dependencies: the test images are drawn here (synthetic), so these check the algorithms' logic,
// not their accuracy on real slides.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const IHC = require(path.join(__dirname, '../js/ihc_cellmodel.js'));
const CD34 = require(path.join(__dirname, '../js/cd34_cellmodel.js'));
const RBC = require(path.join(__dirname, '../js/rbc_cellmodel.js'));
const MK = require(path.join(__dirname, '../js/megakaryocyte_cellmodel.js'));

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
// Beer-Lambert render of OD layers: layers = [{od: Float32Array, vec:[r,g,b]}]
function render(w, h, layers, noise, rand) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) { let od = 0.02; for (const L of layers) od += L.od[i] * L.vec[c]; out[i * 4 + c] = 255 * Math.pow(10, -od) + (rand() - 0.5) * noise; }
    out[i * 4 + 3] = 255;
  }
  return out;
}
const Hv = [0.650, 0.704, 0.286], Dv = [0.268, 0.570, 0.776], Ev = [0.072, 0.990, 0.105];

/* ---------------- nuclear IHC ---------------- */
function nuclearScene() {
  const w = 400, h = 400, rand = rng(7), hem = new Float32Array(w * h), dab = new Float32Array(w * h);
  const labels = new Int32Array(w * h), truth = [];
  let n = 0;
  for (let gy = 20; gy < h - 20; gy += 30) for (let gx = 20; gx < w - 20; gx += 30) {
    n++; const g = ['neg', 'neg', 'w', 'm', 's'][n % 5]; truth.push(g);
    const od = { neg: 0, w: 0.3, m: 0.5, s: 0.9 }[g];
    for (let y = gy - 8; y <= gy + 8; y++) for (let x = gx - 8; x <= gx + 8; x++) {
      if ((x - gx) ** 2 + (y - gy) ** 2 > 64) continue; const i = y * w + x; labels[i] = n; hem[i] = 0.4; dab[i] = od;
    }
  }
  const rgba = render(w, h, [{ od: hem, vec: Hv }, { od: dab, vec: Dv }], 2, rand);
  const probs = [0]; for (let k = 1; k <= n; k++) probs.push(0.9);
  return { w, h, rgba, seg: { labels, n, w, h, probs }, truth };
}

test('nuclear IHC: per-nucleus grading matches the drawn intensities', () => {
  const { w, h, rgba, seg, truth } = nuclearScene();
  const dec = CD34.deconvolveHDAB(rgba, w * h);
  const meas = IHC.measureNuclear(seg, dec, {});
  IHC.classifyNuclear(meas, { t1: 0.2, t2: 0.4, t3: 0.6 });
  for (let l = 1; l <= seg.n; l++) assert.strictEqual(meas.cells[l].auto, truth[l - 1], `nucleus ${l}: DAB ${meas.cells[l].dabMean.toFixed(2)}`);
  const k = { neg: 0, w: 0, m: 0, s: 0, cyto: 0 }; truth.forEach(g => k[g]++);
  const s = IHC.summary(k);
  const T = truth.length, pct = v => v / T * 100;
  assert.ok(Math.abs(s.pctAny - pct(k.w + k.m + k.s)) < 1e-9);
  assert.ok(Math.abs(s.hscore - (pct(k.w) + 2 * pct(k.m) + 3 * pct(k.s))) < 1e-9);
});

test('p53 pattern rules', () => {
  const base = { overMetric: 'strong', overCut: 80, nullCut: 1, cytoCut: 50, minCells: 100 };
  const S = k => IHC.summary({ cyto: 0, ...k });
  assert.strictEqual(IHC.p53Pattern(S({ neg: 10, w: 0, m: 0, s: 190 }), base).key, 'over');
  assert.strictEqual(IHC.p53Pattern(S({ neg: 200, w: 0, m: 0, s: 0 }), base).key, 'null');
  assert.strictEqual(IHC.p53Pattern(S({ neg: 200, w: 0, m: 0, s: 0 }), { ...base, controlPctAny: 0 }).key, 'equivocal');
  assert.strictEqual(IHC.p53Pattern(S({ neg: 120, w: 40, m: 30, s: 10 }), base).key, 'wt');
  assert.strictEqual(IHC.p53Pattern(S({ neg: 200, w: 0, m: 0, s: 0, cyto: 150 }), base).key, 'cyto');
  assert.strictEqual(IHC.p53Pattern(S({ neg: 20, w: 0, m: 0, s: 5 }), base).key, 'insufficient');
  assert.strictEqual(IHC.p53Pattern(S({ neg: 170, w: 0, m: 10, s: 20 }), { ...base, overCut: 10 }).key, 'over');
});

test('hotspot finds the dense positive area', () => {
  const r = rng(3), pts = [];
  for (let i = 0; i < 3000; i++) { const x = r() * 1000, y = r() * 1000; pts.push({ x, y, pos: Math.hypot(x - 700, y - 300) < 150 ? r() < 0.8 : r() < 0.1 }); }
  const hs = IHC.hotspot(pts, 200, 40, { x0: 0, y0: 0, x1: 1000, y1: 1000 });
  assert.ok(Math.hypot(hs.cx - 700, hs.cy - 300) < 120, `hotspot at ${hs.cx},${hs.cy}`);
  assert.ok(hs.index > 50);
});

test('recolour: DAB-positive nuclei become dark haematoxylin-like in nuclear mode', () => {
  const { w, h, rgba, seg, truth } = nuclearScene();
  const dec = CD34.deconvolveHDAB(rgba, w * h);
  const out = IHC.recolour(dec, w * h, 'nuclear');
  const lum = i => (out[i * 4] + out[i * 4 + 1] + out[i * 4 + 2]) / 3;
  // centre of a strong (3+) nucleus and of a negative nucleus are both much darker than background
  const centres = []; for (let l = 1; l <= seg.n; l++) { let sx = 0, sy = 0, c = 0; for (let i = 0; i < w * h; i++) if (seg.labels[i] === l) { sx += i % w; sy += Math.floor(i / w); c++; } centres.push(Math.round(sy / c) * w + Math.round(sx / c)); }
  const bg = lum(5 * w + 5);
  const sIdx = truth.indexOf('s'), nIdx = truth.indexOf('neg');
  assert.ok(lum(centres[sIdx]) < bg - 80 && lum(centres[nIdx]) < bg - 80, `bg ${bg} s ${lum(centres[sIdx])} neg ${lum(centres[nIdx])}`);
  // membrane mode keeps a DAB-only area light-ish (eosin), not nuclear-dark
  const outM = IHC.recolour(dec, w * h, 'membrane');
  const lumM = i => (outM[i * 4] + outM[i * 4 + 1] + outM[i * 4 + 2]) / 3;
  assert.ok(lumM(centres[nIdx]) < lumM(5 * w + 5) - 60);
});

/* ---------------- red cells ---------------- */
function smear(withSch) {
  const w = 600, h = 600, rand = rng(11), od = new Float32Array(w * h), nucOD = new Float32Array(w * h);
  const truth = [], R = 15;
  const put = (fn, cls, cx, cy, pallor) => {
    for (let y = Math.max(0, cy - 25); y < Math.min(h, cy + 25); y++) for (let x = Math.max(0, cx - 25); x < Math.min(w, cx + 25); x++) {
      if (!fn(x - cx, y - cy)) continue; const r = Math.hypot(x - cx, y - cy) / R; od[y * w + x] = pallor ? 0.25 + 0.75 * Math.min(1, (r / 0.75) ** 1.5) : 1;
    }
    truth.push({ x: cx, y: cy, cls });
  };
  const disc = r => (x, y) => x * x + y * y <= r * r;
  let k = 0;
  for (let gy = 40; gy < h - 30; gy += 40) for (let gx = 40; gx < w - 30; gx += 40) {
    k++;
    if (withSch && k % 9 === 0) put((x, y) => x * x + y * y <= R * R && y > 0, 'helmet', gx, gy, false);
    else if (withSch && k % 9 === 4) put((x, y) => { const a = [[0, -16], [14, 10], [-14, 10]]; const s = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]); const d1 = s(a[0], a[1]), d2 = s(a[1], a[2]), d3 = s(a[2], a[0]); return (d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0); }, 'triangle', gx, gy, false);
    else put(disc(R * (0.95 + 0.1 * rand())), 'rbc', gx, gy, true);
  }
  // one white cell
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = Math.hypot(x - 300, y - 300); if (d < 12) { nucOD[y * w + x] = 0.9; od[y * w + x] = 0; } }
  const rgba = render(w, h, [{ od, vec: [0.10, 0.55, 0.38] }, { od: nucOD, vec: [0.55, 0.75, 0.25] }], 4, rand);
  return { w, h, rgba, truth };
}

test('red cells: normal smear gives no schistocytes', () => {
  const { w, h, rgba, truth } = smear(false);
  const seg = RBC.segment(rgba, w, h, {}); const m = RBC.measure(seg, rgba); RBC.classify(m, {});
  const list = m.cells.filter(Boolean).map(c => ({ cls: c.auto, rel: c.rel }));
  const t = RBC.tally(list);
  assert.strictEqual(t.sch, 0, JSON.stringify(t));
  assert.ok(Math.abs(t.denom - truth.filter(x => x.cls === 'rbc' && Math.hypot(x.x - 300, x.y - 300) > 5).length) <= 3, `denominator ${t.denom}`);
  assert.ok(t.wbc + t.plt >= 1, 'white cell left out');
});

test('red cells: helmet and triangular forms are flagged', () => {
  const { w, h, rgba, truth } = smear(true);
  const seg = RBC.segment(rgba, w, h, {}); const m = RBC.measure(seg, rgba); RBC.classify(m, {});
  const want = truth.filter(t => t.cls !== 'rbc').length;
  const t = RBC.tally(m.cells.filter(Boolean).map(c => ({ cls: c.auto, rel: c.rel })));
  assert.ok(t.sch >= want - 1 && t.sch <= want + 1, `schistocytes ${t.sch}, drawn ${want}`);
});

test('red cells: microspherocytes count only with other schistocyte forms (ICSH)', () => {
  assert.strictEqual(RBC.tally([{ cls: 'rbc' }, { cls: 'micro' }]).sch, 0);
  assert.strictEqual(RBC.tally([{ cls: 'rbc' }, { cls: 'micro' }, { cls: 'helmet' }]).sch, 2);
});

/* ---------------- megakaryocytes ---------------- */
test('megakaryocytes: detects large lobulated cells among ordinary nuclei', () => {
  const w = 700, h = 700, rand = rng(5), hem = new Float32Array(w * h), eo = new Float32Array(w * h).fill(0.25), occ = new Uint8Array(w * h);
  const mks = [[150, 150], [500, 200], [300, 520]];
  for (const [cx, cy] of mks) {
    for (let y = cy - 40; y <= cy + 40; y++) for (let x = cx - 40; x <= cx + 40; x++) { const d = Math.hypot(x - cx, y - cy); if (d <= 38) { occ[y * w + x] = 1; eo[y * w + x] = 0.45; } }
    for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2, lx = cx + 9 * Math.cos(a), ly = cy + 9 * Math.sin(a); for (let y = ly - 11; y <= ly + 11; y++) for (let x = lx - 11; x <= lx + 11; x++) if (Math.hypot(x - lx, y - ly) <= 10) hem[Math.round(y) * w + Math.round(x)] = 0.75; }
  }
  for (let t = 0; t < 6000; t++) {
    const cx = Math.floor(rand() * w), cy = Math.floor(rand() * h); let ok = true;
    for (let y = cy - 10; y <= cy + 10 && ok; y++) for (let x = cx - 10; x <= cx + 10; x++) if (x >= 0 && y >= 0 && x < w && y < h && occ[y * w + x]) { ok = false; break; }
    if (!ok) continue;
    for (let y = cy - 10; y <= cy + 10; y++) for (let x = cx - 10; x <= cx + 10; x++) { if (x < 0 || y < 0 || x >= w || y >= h) continue; const d = Math.hypot(x - cx, y - cy); if (d <= 10) occ[y * w + x] = 1; if (d <= 7.5) hem[y * w + x] = 0.6; }
  }
  const rgba = render(w, h, [{ od: hem, vec: Hv }, { od: eo, vec: Ev }], 3, rand);
  const det = MK.detect(rgba, w, h, {});
  const acc = det.mks.filter(m => m.auto === 'mk');
  assert.strictEqual(acc.length, 3, `found ${acc.length}`);
  for (const [cx, cy] of mks) assert.ok(acc.some(m => Math.hypot(m.cx - cx, m.cy - cy) < 15));
  assert.ok(Math.abs(det.umPerPx - 0.5) < 0.08, `scale ${det.umPerPx}`); // ordinary nuclei drawn 15 px = 7.5 µm
  const s = MK.summarize(det, acc, {});
  assert.ok(s.suggestions.mkcount && s.suggestions.distribution === 'scattered singly');
});
