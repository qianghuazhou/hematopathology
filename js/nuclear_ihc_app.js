/* Page logic for nuclear_ihc_cell_estimator.html (Ki-67, p53, generic nuclear IHC).
 * Uses window.CD34Cell (segmentation, deconvolution) and window.IHCCell (nuclear grading). */
'use strict';
const $ = id => document.getElementById(id);
const orig = $('origCanvas'), ann = $('annCanvas');
const octx = orig.getContext('2d', { willReadFrequently: true }), actx = ann.getContext('2d', { willReadFrequently: true });
let img = new Image(), loaded = false, mode = 'roi', overlay = true;
const shapes = { roi: [], exclude: [], control: [] };
let poly = null, dragging = false, sx = 0, sy = 0, temp = null, finalEstimate = '', finalPattern = '';
let assay = 'ki67';
const cell = { net: null, loading: null, busy: false, cand: null, seg: null, meas: null, counts: null, overrides: {}, cls: null, aw: 0, ah: 0, scale: 1, rgba: null, deconv: null, pending: null, timer: null, hot: null, pattern: null, summary: null, control: null };
const brackets = ['<1%', '1-2%', '2-5%', '5-10%', '10-20%', '20-30%', '30-40%', '40-50%', '50-60%', '60-70%', '70-80%', '80-90%', '>90%'];
const P53_FINAL = ['Wild-type pattern', 'Overexpression (mutant-type) pattern', 'Null (complete absence) pattern', 'Cytoplasmic pattern', 'Equivocal'];
const P53_PRESETS = { solid: { m: 'strong', over: 80, nul: 1, cyto: 50 }, lymphoma: { m: 'any', over: 50, nul: 1, cyto: 50 }, myeloid: { m: 'strong', over: 10, nul: 1, cyto: 50 } };
// class codes: 1 neg, 2 1+, 3 2+, 4 3+, 5 excluded, 6 outside ROI, 7 control-region cell
const CODE = { neg: 1, w: 2, m: 3, s: 4, excl: 5 };
const COL = [null, [37, 99, 235], [250, 204, 21], [249, 115, 22], [220, 38, 38], [150, 150, 150], [150, 150, 150], [13, 148, 136]];

window.addEventListener('DOMContentLoaded', () => {
  const g = $('bracketGrid'); brackets.forEach(b => { const bt = document.createElement('button'); bt.textContent = b; bt.onclick = () => setManual(b); g.appendChild(bt); });
  const pf = $('p53Final'); P53_FINAL.forEach(b => { const bt = document.createElement('button'); bt.textContent = b; bt.onclick = () => { finalPattern = b; [...pf.children].forEach(x => x.classList.toggle('active', x === bt)); $('finalEstimate').textContent = b.replace(' pattern', ''); updateReport(); }; pf.appendChild(bt); });
  const q = new URLSearchParams(location.search).get('assay');
  if (q && ['ki67', 'p53', 'nuclear'].includes(q)) $('assay').value = q;
  syncCell(); setAssay($('assay').value);
});

function setAssay(a) {
  assay = a;
  document.querySelectorAll('.ki67only').forEach(el => el.style.display = a === 'ki67' ? '' : 'none');
  document.querySelectorAll('.p53only').forEach(el => el.style.display = a === 'p53' ? '' : 'none');
  document.querySelectorAll('.nonp53').forEach(el => el.style.display = a === 'p53' ? 'none' : '');
  $('stainWrap').style.display = a === 'nuclear' ? '' : 'none';
  $('posRuleWrap').style.display = a === 'nuclear' ? '' : 'none';
  if (a !== 'nuclear') $('posRule').value = '1';
  const t = { ki67: 'Ki-67 Cell-Based Estimator', p53: 'p53 IHC Cell-Based Pattern Estimator', nuclear: 'Nuclear IHC Cell-Based Estimator' }[a];
  $('pageTitle').textContent = t; document.title = t;
  const crumb = document.querySelector('.legacy-crumbs span[aria-current]'); if (crumb) crumb.textContent = t;
  $('m1lab').textContent = a === 'ki67' ? 'Ki-67 index' : a === 'p53' ? 'Any positive nuclei' : 'Positive nuclei';
  $('m2lab').textContent = a === 'p53' ? 'Strong (3+) nuclei' : 'Algorithm bracket';
  if (a !== 'p53' && mode === 'control') setMode('roi');
  finalEstimate = ''; finalPattern = ''; $('finalEstimate').textContent = 'Not set'; $('manualVal').textContent = 'Not set';
  [...$('p53Final').children].forEach(x => x.classList.remove('active'));
  if (a === 'p53') applyP53Preset();
  if (loaded && cell.meas) cellCount(); else { updateFields(); updateReport(); }
}

/* ---------- regions ---------- */
function setMode(m) {
  mode = m; cancelPoly();
  ['Roi', 'Exclude', 'Control', 'Inspect'].forEach(n => $('mode' + n).classList.remove('active'));
  $('mode' + { roi: 'Roi', exclude: 'Exclude', control: 'Control', inspect: 'Inspect' }[m]).classList.add('active');
}
function point(e, c) { const r = c.getBoundingClientRect(); return { x: Math.max(0, Math.min(c.width, (e.clientX - r.left) * c.width / r.width)), y: Math.max(0, Math.min(c.height, (e.clientY - r.top) * c.height / r.height)) }; }
function normRect(x, y, w, h) { if (w < 0) { x += w; w = -w; } if (h < 0) { y += h; h = -h; } return { type: 'rect', x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) }; }
function inShape(x, y, s) {
  if (s.type === 'rect') return x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h;
  let inside = false; const p = s.pts;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if (((p[i].y > y) !== (p[j].y > y)) && (x < (p[j].x - p[i].x) * (y - p[i].y) / (p[j].y - p[i].y) + p[i].x)) inside = !inside;
  }
  return inside;
}
function inROI(x, y) { return (!shapes.roi.length || shapes.roi.some(s => inShape(x, y, s))) && !shapes.exclude.some(s => inShape(x, y, s)); }
function inControl(x, y) { return shapes.control.some(s => inShape(x, y, s)) && !shapes.exclude.some(s => inShape(x, y, s)); }
function shapeBounds(s) { if (s.type === 'rect') return { x0: s.x, y0: s.y, x1: s.x + s.w, y1: s.y + s.h }; const xs = s.pts.map(p => p.x), ys = s.pts.map(p => p.y); return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }; }
function cancelPoly() { poly = null; $('finishBtn').disabled = true; if (loaded) drawOverlay(); }
function finishPoly() {
  if (poly && poly.pts.length >= 3) { shapes[poly.kind].push({ type: 'poly', pts: poly.pts }); }
  poly = null; $('finishBtn').disabled = true; analyze();
}
function undoShape() { const k = mode === 'inspect' ? 'roi' : mode; if (poly) { poly.pts.pop(); if (!poly.pts.length) cancelPoly(); else drawOverlay(); return; } if (shapes[k].length) shapes[k].pop(); else for (const kk of ['control', 'exclude', 'roi']) if (shapes[kk].length) { shapes[kk].pop(); break; } analyze(); }
function clearShapes() { shapes.roi = []; shapes.exclude = []; shapes.control = []; cancelPoly(); analyze(); }
[orig, ann].forEach(c => {
  c.addEventListener('mousedown', e => {
    if (!loaded) return; const p = point(e, c);
    if (mode === 'inspect') { cellClick(p); return; }
    if ($('shapeType').value === 'poly') {
      if (!poly || poly.kind !== mode) poly = { kind: mode, pts: [] };
      const last = poly.pts[poly.pts.length - 1];
      if (!last || Math.hypot(last.x - p.x, last.y - p.y) > 3) poly.pts.push({ x: Math.round(p.x), y: Math.round(p.y) });
      $('finishBtn').disabled = poly.pts.length < 3; drawOverlay(); return;
    }
    dragging = true; sx = p.x; sy = p.y; temp = { type: 'rect', x: sx, y: sy, w: 0, h: 0 };
  });
  c.addEventListener('dblclick', e => { if ($('shapeType').value === 'poly' && poly) { e.preventDefault(); finishPoly(); } });
  c.addEventListener('mousemove', e => { const p = point(e, c); if (!dragging) { cellHover(p); return; } temp = normRect(sx, sy, p.x - sx, p.y - sy); drawOverlay(); });
  c.addEventListener('mouseup', e => {
    if (!dragging) return; dragging = false; const p = point(e, c); const r = normRect(sx, sy, p.x - sx, p.y - sy); temp = null;
    if (r.w < 5 || r.h < 5) { drawOverlay(); return; }
    shapes[mode].push(r); analyze();
  });
});
document.addEventListener('keydown', e => { if (!poly) return; if (e.key === 'Enter') finishPoly(); if (e.key === 'Escape') cancelPoly(); });

$('upload').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return; const rd = new FileReader();
  rd.onload = ev => {
    img.onload = () => {
      let w = img.width, h = img.height, max = 1800; if (Math.max(w, h) > max) { const s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
      orig.width = ann.width = w; orig.height = ann.height = h; octx.clearRect(0, 0, w, h); octx.drawImage(img, 0, 0, w, h); loaded = true;
      shapes.roi = []; shapes.exclude = []; shapes.control = []; poly = null; finalEstimate = ''; finalPattern = '';
      $('finalEstimate').textContent = 'Not set'; $('manualVal').textContent = 'Not set'; [...$('p53Final').children].forEach(x => x.classList.remove('active'));
      cell.cand = null; cell.seg = null; cell.meas = null; cell.overrides = {}; cellStage('seg');
    };
    img.src = ev.target.result;
  };
  rd.readAsDataURL(f);
});

/* ---------- settings ---------- */
function syncCell() {
  $('probVal').textContent = (+$('probT').value).toFixed(2); $('nmsVal').textContent = (+$('nmsT').value).toFixed(2);
  $('t1Val').textContent = (+$('t1T').value).toFixed(2); $('t2Val').textContent = (+$('t2T').value).toFixed(2); $('t3Val').textContent = (+$('t3T').value).toFixed(2);
  $('spVal').textContent = (+$('spT').value).toFixed(1); $('spT').disabled = !$('spindleChk').checked;
  $('minAVal').textContent = +$('minAT').value ? Math.round($('minAT').value * 100) + '% of median' : 'off';
  $('cyVal').textContent = (+$('cyT').value).toFixed(2); $('copVal').textContent = $('copT').value;
  $('overVal').textContent = $('overT').value; $('nullVal').textContent = $('nullT').value; $('cytoCutVal').textContent = $('cytoCutT').value;
}
function resetCellSettings() {
  $('probT').value = 0.5; $('nmsT').value = 0.3; $('t1T').value = 0.2; $('t2T').value = 0.4; $('t3T').value = 0.6; $('spindleChk').checked = true; $('spT').value = 3; $('minAT').value = 0; $('cyT').value = 0.2; $('copT').value = 75; $('recolChk').checked = true;
  syncCell(); cellStage(cell.cand ? 'nms' : 'seg');
}
function applyP53Preset() {
  const p = P53_PRESETS[$('p53Preset').value]; if (p) { $('overMetric').value = p.m; $('overT').value = p.over; $('nullT').value = p.nul; $('cytoCutT').value = p.cyto; }
  syncCell(); if (cell.meas) cellCount();
}
function markCustom() { $('p53Preset').value = 'custom'; syncCell(); if (cell.meas) cellCount(); }
function cellParams() {
  return { t1: +$('t1T').value, t2: Math.max(+$('t2T').value, +$('t1T').value), t3: Math.max(+$('t3T').value, +$('t2T').value, +$('t1T').value), excludeSpindle: $('spindleChk').checked, spindleElong: +$('spT').value, minAreaRel: +$('minAT').value, cytoOD: +$('cyT').value, cytoFrac: 0.4 };
}
function status(t) { $('cellStatus').textContent = t; } function prog(f) { $('cellProg').style.width = Math.round(f * 100) + '%'; }

/* ---------- pipeline ---------- */
async function ensureNet() {
  if (cell.net) return cell.net; if (cell.loading) return cell.loading;
  cell.loading = (async () => {
    status('Loading TensorFlow.js…');
    for (let i = 0; i < 100 && !window.tf; i++) await new Promise(r => setTimeout(r, 100));
    if (!window.tf) throw new Error('TensorFlow.js could not be loaded (check the internet connection).');
    try { await tf.setBackend('webgl'); } catch (e) { } if (tf.getBackend() !== 'webgl') await tf.setBackend('cpu'); await tf.ready();
    status('Loading StarDist weights (5.7 MB)…');
    const man = await (await fetch('models/stardist_he/manifest.json')).json();
    const buf = await (await fetch('models/stardist_he/weights.bin')).arrayBuffer();
    cell.net = await CD34Cell.loadNet(tf, man, buf);
    status('Model ready (' + tf.getBackend() + (tf.getBackend() === 'cpu' ? ' backend: slow; WebGL is not available' : ' backend') + ')');
    return cell.net;
  })();
  try { return await cell.loading; } catch (e) { cell.loading = null; throw e; }
}
function cellStage(stage) {
  const order = { seg: 0, nms: 1, measure: 2, classify: 3 };
  if (cell.pending == null || order[stage] < order[cell.pending]) cell.pending = stage;
  clearTimeout(cell.timer); cell.timer = setTimeout(runPending, stage === 'seg' ? 10 : 180);
}
async function runPending() {
  if (!loaded) return; if (cell.busy) { cell.timer = setTimeout(runPending, 150); return; }
  let st = cell.pending; cell.pending = null; if (st == null) return;
  cell.busy = true;
  try {
    if (st === 'seg' || !cell.cand) {
      const net = await ensureNet();
      const s = +$('scaleSel').value; let aw = Math.round(orig.width * s), ah = Math.round(orig.height * s);
      const cap = 3000 / Math.max(aw, ah); if (cap < 1) { aw = Math.round(aw * cap); ah = Math.round(ah * cap); }
      const oc = document.createElement('canvas'); oc.width = aw; oc.height = ah; const c = oc.getContext('2d', { willReadFrequently: true }); c.imageSmoothingQuality = 'high'; c.drawImage(img, 0, 0, aw, ah);
      cell.rgba = c.getImageData(0, 0, aw, ah).data; cell.aw = aw; cell.ah = ah; cell.scale = aw / orig.width;
      cell.deconv = CD34Cell.deconvolveHDAB(cell.rgba, aw * ah);
      const inp = $('recolChk').checked ? IHCCell.recolour(cell.deconv, aw * ah, 'nuclear') : cell.rgba;
      status('Segmenting nuclei…'); prog(0); const t0 = performance.now();
      cell.cand = await CD34Cell.predict(net, inp, aw, ah, { minProb: 0.3, onProgress: f => { prog(f); status('Segmenting nuclei… ' + Math.round(f * 100) + '%'); }, yieldFn: () => new Promise(r => setTimeout(r, 0)) });
      cell.overrides = {};
      status(`Segmentation done in ${((performance.now() - t0) / 1000).toFixed(1)} s (${tf.getBackend()})`); st = 'nms';
    }
    if (st === 'nms') { cell.seg = CD34Cell.nms(cell.cand, +$('probT').value, +$('nmsT').value); cell.overrides = {}; st = 'measure'; }
    if (st === 'measure') { cell.meas = IHCCell.measureNuclear(cell.seg, cell.deconv, {}); st = 'classify'; }
    if (st === 'classify') IHCCell.classifyNuclear(cell.meas, cellParams());
    cellCount();
  } catch (e) { console.error(e); status('Error: ' + e.message); prog(0); }
  finally { cell.busy = false; }
}
function analyze() { if (cell.meas) cellCount(); else drawOverlay(); }

function cellCount() {
  if (!cell.meas) { drawOverlay(); return; }
  const m = cell.meas, s = cell.scale, cls = new Uint8Array(m.n + 1);
  const k = { neg: 0, w: 0, m: 0, s: 0, cyto: 0, excl: 0, corr: 0 }, ctl = { neg: 0, w: 0, m: 0, s: 0, cyto: 0 };
  const posRule = +$('posRule').value; const pts = [];
  for (let l = 1; l <= m.n; l++) {
    const ce = m.cells[l]; if (!ce) continue; const x = ce.cx / s, y = ce.cy / s;
    let g = ce.auto; const ov = cell.overrides[l];
    if (!inROI(x, y)) {
      if (assay === 'p53' && inControl(x, y)) { cls[l] = 7; if (g !== 'excl') { ctl[g]++; } } else cls[l] = 6;
      continue;
    }
    if (ov) { g = ov; k.corr++; }
    cls[l] = CODE[g];
    if (g === 'excl') { k.excl++; continue; }
    k[g]++; if (g === 'neg' && ce.cyto && !ov) k.cyto++;
    const rank = { neg: 0, w: 1, m: 2, s: 3 }[g];
    pts.push({ x, y, pos: rank >= posRule });
  }
  cell.cls = cls; cell.counts = k;
  const sm = IHCCell.summary(k); cell.summary = sm;
  // positivity for the chosen rule
  const tot = sm.total, npos = posRule === 1 ? k.w + k.m + k.s : posRule === 2 ? k.m + k.s : k.s;
  sm.rulePos = npos; sm.rulePct = tot ? npos / tot * 100 : 0;
  // internal control
  const cs = IHCCell.summary(ctl); cell.control = shapes.control.length && cs.total ? cs : null;
  // hotspot
  cell.hot = null;
  if (assay === 'ki67' && $('hotChk').checked && pts.length) {
    const b = shapes.roi.length ? shapes.roi.map(shapeBounds).reduce((a, c) => ({ x0: Math.min(a.x0, c.x0), y0: Math.min(a.y0, c.y0), x1: Math.max(a.x1, c.x1), y1: Math.max(a.y1, c.y1) })) : { x0: 0, y0: 0, x1: orig.width, y1: orig.height };
    cell.hot = IHCCell.hotspot(pts, Math.min(+$('hotK').value, pts.length), 2 * m.medRadius / s * 3, b);
  }
  // p53 pattern
  cell.pattern = assay === 'p53' ? IHCCell.p53Pattern(sm, { overMetric: $('overMetric').value, overCut: +$('overT').value, nullCut: +$('nullT').value, cytoCut: +$('cytoCutT').value, minCells: 100, controlPctAny: cell.control ? cell.control.pctAny : null }) : null;
  const diam = 2 * m.medRadius / s;
  $('cellDetail').innerHTML = `Nuclei segmented: ${m.nNuclei.toLocaleString()} · median nuclear diameter ${diam.toFixed(1)} px on screen (${(2 * m.medRadius).toFixed(1)} px to model) · excluded (spindle/size/manual): ${k.excl} · manual corrections: ${k.corr}` + (cell.control ? ` · internal control: ${cell.control.pos} of ${cell.control.total} nuclei positive (${cell.control.pctAny.toFixed(1)}%)` : '') + (cell.hot ? ` · hotspot: ${cell.hot.pos} of ${cell.hot.n} cells (${cell.hot.index.toFixed(1)}%)` : '');
  $('nucSizeNote').textContent = (2 * m.medRadius < 11) ? 'Nuclei look small for the model (median < 11 px). Try a larger image scale.' : (2 * m.medRadius > 32) ? 'Nuclei look large for the model (median > 32 px). Try a smaller image scale.' : 'Nuclear size is in the model\u2019s working range.';
  updateFields(); updateReport(); drawOverlay();
}

function updateFields() {
  const sm = cell.summary, has = cell.counts && sm && sm.total;
  if (!has) { $('rawPct').textContent = '0%'; $('algoBracket').textContent = 'Not run'; $('cellPix').textContent = '0'; $('distBar').innerHTML = ''; $('distText').textContent = ''; $('patternBox').innerHTML = ''; return; }
  if (assay === 'p53') { $('rawPct').textContent = sm.pctAny.toFixed(1) + '%'; $('algoBracket').textContent = sm.pctStrong.toFixed(1) + '%'; $('cellPix').textContent = `${sm.pos.toLocaleString()} / ${sm.total.toLocaleString()}`; }
  else { $('rawPct').textContent = sm.rulePct.toFixed(1) + '%'; $('algoBracket').textContent = IHCCell.bracket(sm.rulePct); $('cellPix').textContent = `${sm.rulePos.toLocaleString()} / ${sm.total.toLocaleString()}`; }
  const seg = (p, c) => `<i style="width:${p}%;background:rgb(${COL[c].join(',')})"></i>`;
  $('distBar').innerHTML = seg(100 - sm.pctAny, 1) + seg(sm.pctWeak, 2) + seg(sm.pctMod, 3) + seg(sm.pctStrong, 4);
  $('distText').textContent = `Negative ${(100 - sm.pctAny).toFixed(1)}% · 1+ ${sm.pctWeak.toFixed(1)}% · 2+ ${sm.pctMod.toFixed(1)}% · 3+ ${sm.pctStrong.toFixed(1)}% · H-score ${Math.round(sm.hscore)} · Allred-style ${sm.allred} (PS ${sm.allredPS} + IS ${sm.allredIS})` + (assay === 'p53' ? ` · cytoplasmic-only ${sm.pctCyto.toFixed(1)}%` : '');
  if (assay === 'p53' && cell.pattern) $('patternBox').innerHTML = `<b>Suggested pattern: ${cell.pattern.label}</b><br>${cell.pattern.why}`;
}
function setManual(v) { finalEstimate = v; $('finalEstimate').textContent = v; $('manualVal').textContent = v; const n = parseInt(v.replace(/[^0-9]/g, '')); if (!Number.isNaN(n)) $('manualSlider').value = Math.min(n, 100); updateReport(); }

function updateReport() {
  const caseId = $('caseId').value.trim(), region = $('region').value, sm = cell.summary, k = cell.counts;
  const has = k && sm && sm.total;
  let t = '';
  if (assay === 'ki67') {
    const est = finalEstimate || (has ? IHCCell.bracket(sm.rulePct) : 'not determined');
    t = `Ki-67 proliferation index: approximately ${est} of tumour cell nuclei (${region}).`;
    if (has) t += ` Algorithm-assisted count: ${sm.rulePos} of ${sm.total} nuclei positive (${sm.rulePct.toFixed(1)}%).` + (cell.hot ? ` Hotspot: ${cell.hot.index.toFixed(1)}% (${cell.hot.pos} of ${cell.hot.n} cells).` : '');
  } else if (assay === 'p53') {
    const pat = finalPattern || (cell.pattern ? cell.pattern.label : 'not determined');
    t = `p53: ${pat.charAt(0).toLowerCase() + pat.slice(1)} (${region}).`;
    if (has) t += ` Algorithm-assisted count of ${sm.total} tumour nuclei: strong ${sm.pctStrong.toFixed(0)}%, moderate ${sm.pctMod.toFixed(0)}%, weak ${sm.pctWeak.toFixed(0)}%, negative ${(100 - sm.pctAny).toFixed(0)}%.`;
    if (cell.control) t += ` Internal control nuclei: ${cell.control.pctAny.toFixed(0)}% positive.`;
  } else {
    const stain = $('stainName').value, est = finalEstimate || (has ? IHCCell.bracket(sm.rulePct) : 'not determined');
    const rule = { 1: '', 2: ' (moderate or strong)', 3: ' (strong)' }[$('posRule').value];
    t = `${stain}: approximately ${est} of tumour cell nuclei positive${rule} (${region}).`;
    if (has) t += ` Algorithm-assisted count: ${sm.rulePos} of ${sm.total} nuclei (${sm.rulePct.toFixed(1)}%); H-score ${Math.round(sm.hscore)}.`;
  }
  if (has && k.corr) t += ` ${k.corr} nuclei manually reclassified.`;
  if (caseId) t = 'Case/block: ' + caseId + '\n' + t;
  $('report').value = t;
}

/* ---------- drawing ---------- */
function drawShape(s, fill, stroke) {
  actx.save(); actx.fillStyle = fill; actx.strokeStyle = stroke; actx.lineWidth = 3;
  if (s.type === 'rect') { actx.fillRect(s.x, s.y, s.w, s.h); actx.strokeRect(s.x, s.y, s.w, s.h); }
  else { actx.beginPath(); s.pts.forEach((p, i) => i ? actx.lineTo(p.x, p.y) : actx.moveTo(p.x, p.y)); actx.closePath(); actx.fill(); actx.stroke(); }
  actx.restore();
}
const SHAPE_COL = { roi: ['rgba(34,197,94,.06)', 'rgba(34,197,94,.95)'], exclude: ['rgba(239,68,68,.14)', 'rgba(239,68,68,.95)'], control: ['rgba(13,148,136,.10)', 'rgba(13,148,136,.95)'] };
function drawShapes() {
  for (const k of ['roi', 'exclude', 'control']) shapes[k].forEach(s => drawShape(s, ...SHAPE_COL[k]));
  if (temp) drawShape(temp, ...(SHAPE_COL[mode] || SHAPE_COL.roi));
  if (poly && poly.pts.length) {
    actx.save(); actx.strokeStyle = SHAPE_COL[poly.kind][1]; actx.lineWidth = 2; actx.setLineDash([6, 4]); actx.beginPath();
    poly.pts.forEach((p, i) => i ? actx.lineTo(p.x, p.y) : actx.moveTo(p.x, p.y)); actx.stroke(); actx.setLineDash([]);
    actx.fillStyle = SHAPE_COL[poly.kind][1]; poly.pts.forEach(p => { actx.beginPath(); actx.arc(p.x, p.y, 3, 0, 7); actx.fill(); }); actx.restore();
  }
  if (cell.hot) { actx.save(); actx.strokeStyle = '#111'; actx.lineWidth = 3; actx.setLineDash([8, 6]); actx.beginPath(); actx.arc(cell.hot.cx, cell.hot.cy, cell.hot.r, 0, 7); actx.stroke(); actx.restore(); }
}
function drawOverlay() {
  if (!loaded) return; const w = ann.width, h = ann.height; actx.clearRect(0, 0, w, h); actx.drawImage(orig, 0, 0);
  if (overlay && cell.meas && cell.cls) {
    const m = cell.meas, aw = cell.aw, ah = cell.ah, lab = m.labels, cls = cell.cls, op = $('copT').value / 100, fill = $('ovStyle').value === 'fill';
    const oc = document.createElement('canvas'); oc.width = aw; oc.height = ah; const c = oc.getContext('2d'); const im = c.createImageData(aw, ah), d = im.data;
    const showCyto = assay === 'p53';
    for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) {
      const i = y * aw + x, l = lab[i]; if (!l) continue; const k = cls[l]; if (!k) continue;
      const edge = x === 0 || y === 0 || x === aw - 1 || y === ah - 1 || lab[i - 1] !== l || lab[i + 1] !== l || lab[i - aw] !== l || lab[i + aw] !== l;
      if (!edge && !fill) continue;
      let cc = COL[k]; if (edge && showCyto && k === 1 && m.cells[l].cyto && !cell.overrides[l]) cc = [147, 51, 234];
      const j = i * 4; d[j] = cc[0]; d[j + 1] = cc[1]; d[j + 2] = cc[2]; d[j + 3] = Math.round(255 * op * (edge ? (k >= 5 ? 0.6 : 1) : (k >= 5 ? 0.2 : 0.5)));
    }
    c.putImageData(im, 0, 0); actx.imageSmoothingEnabled = false; actx.drawImage(oc, 0, 0, w, h); actx.imageSmoothingEnabled = true;
  }
  drawShapes();
}
function toggleOverlay() { overlay = !overlay; document.querySelectorAll('.ovBtn').forEach(b => { b.textContent = overlay ? 'Overlay on' : 'Overlay off'; b.classList.toggle('active', overlay); }); drawOverlay(); }

/* ---------- inspect / correct ---------- */
function labelAt(p) {
  const m = cell.meas; if (!m) return 0; const s = cell.scale; const x = Math.round(p.x * s), y = Math.round(p.y * s);
  for (let r = 0; r <= 3; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= cell.aw || yy >= cell.ah) continue; const l = m.labels[yy * cell.aw + xx]; if (l && m.cells[l]) return l; }
  return 0;
}
function cellClick(p) { const l = labelAt(p); if (!l) return; const cyc = ['s', 'm', 'w', 'neg', 'excl', null]; const cur = cell.overrides[l] || null; const nx = cyc[(cyc.indexOf(cur) + 1) % cyc.length]; if (nx) cell.overrides[l] = nx; else delete cell.overrides[l]; cellCount(); cellHover(p); }
function cellHover(p) {
  if (!cell.meas) return; const l = labelAt(p); if (!l) { $('hoverInfo').innerHTML = '&nbsp;'; return; }
  const c = cell.meas.cells[l]; const name = { 1: 'negative', 2: '1+', 3: '2+', 4: '3+', 5: 'excluded', 6: 'outside ROI', 7: 'internal control' }[cell.cls ? cell.cls[l] : 0] || '';
  $('hoverInfo').textContent = `Nucleus #${l}: ${name}${cell.overrides[l] ? ' (manual)' : ''} · nuclear DAB OD ${c.dabMean.toFixed(2)} · cytoplasmic DAB OD ${c.cytoDab.toFixed(2)} · elongation ${c.elong.toFixed(1)} · area ${Math.round(c.area)} px` + (c.cyto ? ' · cytoplasmic staining' : '');
}
function clearOverrides() { cell.overrides = {}; cellCount(); }
function resetAll() { shapes.roi = []; shapes.exclude = []; shapes.control = []; poly = null; cell.overrides = {}; finalEstimate = ''; finalPattern = ''; $('finalEstimate').textContent = 'Not set'; $('manualVal').textContent = 'Not set'; [...$('p53Final').children].forEach(x => x.classList.remove('active')); analyze(); }

/* ---------- export ---------- */
function copyReport() { const t = $('report'); t.select(); document.execCommand('copy'); }
function downloadAnnotated() { if (!ann.width) return; drawOverlay(); const a = document.createElement('a'); a.download = assay + '_annotated.png'; a.href = ann.toDataURL('image/png'); a.click(); }
function csvDownload(rows, name) { const csv = rows.map(r => r.map(x => '"' + String(x).replaceAll('"', '""') + '"').join(',')).join('\n'); const blob = new Blob([csv], { type: 'text/csv' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url); }
function downloadCSV() {
  const sm = cell.summary || {}, k = cell.counts || {};
  csvDownload([['case_block', 'assay', 'stain', 'positive_rule', 'pct_positive', 'bracket', 'final', 'counted_nuclei', 'neg', '1+', '2+', '3+', 'h_score', 'allred', 'excluded', 'manual_corrections', 'hotspot_pct', 'hotspot_cells', 'p53_suggested', 'control_pct_positive', 't1', 't2', 't3', 'image_scale', 'prob_thresh', 'regions'],
    [$('caseId').value, assay, assay === 'nuclear' ? $('stainName').value : assay, $('posRule').value + '+', sm.rulePct != null ? sm.rulePct.toFixed(2) : '', sm.rulePct != null ? IHCCell.bracket(sm.rulePct) : '', assay === 'p53' ? finalPattern : finalEstimate, sm.total || 0, k.neg || 0, k.w || 0, k.m || 0, k.s || 0, sm.hscore != null ? Math.round(sm.hscore) : '', sm.allred ?? '', k.excl || 0, k.corr || 0, cell.hot ? cell.hot.index.toFixed(2) : '', cell.hot ? cell.hot.n : '', cell.pattern ? cell.pattern.label : '', cell.control ? cell.control.pctAny.toFixed(2) : '', $('t1T').value, $('t2T').value, $('t3T').value, $('scaleSel').value, $('probT').value, JSON.stringify(shapes)]], assay + '_cell_estimate.csv');
}
function downloadCellCSV() {
  if (!cell.meas) return; const m = cell.meas, s = cell.scale; const name = { 1: 'neg', 2: '1+', 3: '2+', 4: '3+', 5: 'excluded', 6: 'outside', 7: 'control' };
  const rows = [['nucleus_id', 'x_px', 'y_px', 'area_px', 'elongation', 'nuclear_dab_od', 'cytoplasmic_dab_od', 'auto_class', 'manual_class', 'final_class']];
  for (let l = 1; l <= m.n; l++) { const c = m.cells[l]; if (!c) continue; rows.push([l, (c.cx / s).toFixed(1), (c.cy / s).toFixed(1), Math.round(c.area / (s * s)), c.elong.toFixed(2), c.dabMean.toFixed(3), c.cytoDab.toFixed(3), c.auto, cell.overrides[l] || '', name[cell.cls[l]] || '']); }
  csvDownload(rows, assay + '_nuclei.csv');
}
