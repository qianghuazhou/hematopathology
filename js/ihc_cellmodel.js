/*
 * Cell-based IHC model shared by the nuclear (Ki-67, p53, generic nuclear) and membrane estimators.
 * Builds on js/cd34_cellmodel.js (StarDist 2D_versatile_he nuclear segmentation in TF.js,
 * Ruifrok-Johnston H-DAB colour deconvolution, Voronoi-limited ring assignment).
 *
 * Adds:
 *  - recolour(): turns an H-DAB image into a pseudo-H&E image before segmentation, so that
 *    pale haematoxylin nuclei and brown DAB-positive nuclei both look like haematoxylin nuclei
 *    to the H&E-trained network (nuclear mode), or so that brown membranes look like eosin
 *    cytoplasm and do not hide the nuclei (membrane mode).
 *  - measureNuclear() / classifyNuclear(): per-nucleus mean DAB optical density in the nuclear
 *    core, graded negative / 1+ / 2+ / 3+ (QuPath-style "Nucleus: DAB OD mean" thresholds),
 *    plus a perinuclear (cytoplasmic) DAB ring for p53 cytoplasmic pattern.
 *  - summary(), p53Pattern(), hotspot(): percent positive, H-score, Allred-style scores,
 *    p53 pattern suggestion and a K-nearest-cell hotspot index.
 *
 * Works in the browser (window.IHCCell, needs window.CD34Cell) and in Node (module.exports).
 * Research / decision-support only. Not a validated diagnostic device.
 */
(function (root) {
  'use strict';
  const Core = (typeof module !== 'undefined' && module.exports) ? require('./cd34_cellmodel.js') : root.CD34Cell;
  const IHC = {};

  /* ---------------- helpers ---------------- */
  function pct(arr, q) { // arr: Float32Array/array (copied & sorted)
    if (!arr.length) return 0;
    const s = Float32Array.from(arr).sort();
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
  }

  /*
   * Pseudo-H&E recolouring.
   * mode 'nuclear':  nucleus signal = max(normalised haematoxylin, normalised DAB) -> haematoxylin colour;
   *                  tissue gets a faint eosin tint.
   * mode 'membrane': nucleus signal = normalised haematoxylin -> haematoxylin colour;
   *                  DAB -> eosin colour (cytoplasm-like), so brown rings do not look like nuclei.
   * Returns a new RGBA Uint8ClampedArray of the same size.
   */
  IHC.recolour = function (deconv, n, mode, opts = {}) {
    const { hem, dab, bright } = deconv;
    // robust haematoxylin scale from tissue pixels (sampled)
    const step = Math.max(1, Math.floor(n / 200000));
    const hs = [];
    for (let i = 0; i < n; i += step) if (bright[i] < 235 && hem[i] > 0) hs.push(hem[i]);
    const hP = Math.max(opts.minHemScale ?? 0.25, pct(hs, 0.99));
    const dS = opts.dabScale ?? 0.8;
    const HV = [0.650, 0.704, 0.286], EV = [0.072, 0.990, 0.105]; // H&E reference OD vectors
    const nucOD = opts.nucOD ?? 0.95, eoOD = opts.eosinOD ?? 0.35;
    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const hn = Math.max(0, hem[i]) / hP, dn = Math.max(0, dab[i]) / dS;
      let nuc, eo;
      if (mode === 'membrane') { nuc = Math.min(1.4, hn); eo = Math.min(1, dn); }
      else { nuc = Math.min(1.4, Math.max(hn, dn)); eo = bright[i] < 235 ? 0.35 : 0.05; }
      const o0 = nuc * nucOD * HV[0] + eo * eoOD * EV[0];
      const o1 = nuc * nucOD * HV[1] + eo * eoOD * EV[1];
      const o2 = nuc * nucOD * HV[2] + eo * eoOD * EV[2];
      const j = i * 4;
      out[j] = 255 * Math.pow(10, -o0); out[j + 1] = 255 * Math.pow(10, -o1); out[j + 2] = 255 * Math.pow(10, -o2); out[j + 3] = 255;
    }
    return out;
  };

  /*
   * Per-nucleus measurements for nuclear stains.
   * seg: CD34Cell.nms() result; deconv: CD34Cell.deconvolveHDAB() result.
   * p: { cytoRingAuto (bool), cytoRing (px), dabPix (pixel OD for "positive pixel") }
   */
  IHC.measureNuclear = function (seg, deconv, p = {}) {
    const { labels, n, w, h } = seg, N = w * h;
    const { dab, hem, bright } = deconv;
    const pixThr = p.dabPix ?? 0.2;
    // inner distance to the nuclear boundary (chamfer 3-4, same-label paths only)
    const INF = 1 << 29, din = new Int32Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, l = labels[i]; if (!l) continue;
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 || labels[i - 1] !== l || labels[i + 1] !== l || labels[i - w] !== l || labels[i + w] !== l;
      din[i] = edge ? 3 : INF;
    }
    const rel = (i, j, c) => { if (labels[j] === labels[i] && din[j] + c < din[i]) din[i] = din[j] + c; };
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; if (!labels[i] || din[i] === 3) continue; rel(i, i - 1, 3); rel(i, i - w, 3); rel(i, i - w - 1, 4); rel(i, i - w + 1, 4); }
    for (let y = h - 2; y >= 1; y--) for (let x = w - 2; x >= 1; x--) { const i = y * w + x; if (!labels[i] || din[i] === 3) continue; rel(i, i + 1, 3); rel(i, i + w, 3); rel(i, i + w + 1, 4); rel(i, i + w - 1, 4); }
    const S = new Float64Array((n + 1) * 6), dAll = new Float64Array(n + 1), hAll = new Float64Array(n + 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, l = labels[i]; if (!l) continue;
      const o = l * 6; S[o]++; S[o + 1] += y; S[o + 2] += x; S[o + 3] += y * y; S[o + 4] += x * x; S[o + 5] += x * y;
      dAll[l] += dab[i]; hAll[l] += hem[i];
    }
    // core = pixels deeper than 30% of the equivalent radius (at least 1 px in from the edge);
    // rim = the rest. Keeps membrane / cytoplasmic DAB at the edge out of the nuclear mean.
    const cut = new Float64Array(n + 1);
    for (let l = 1; l <= n; l++) cut[l] = Math.max(4, 3 * 0.3 * Math.sqrt(S[l * 6] / Math.PI));
    const dC = new Float64Array(n + 1), nC = new Float64Array(n + 1), pC = new Float64Array(n + 1), dR = new Float64Array(n + 1), nR = new Float64Array(n + 1), pR = new Float64Array(n + 1);
    for (let i = 0; i < N; i++) {
      const l = labels[i]; if (!l) continue;
      if (din[i] >= cut[l]) { dC[l] += dab[i]; nC[l]++; if (dab[i] >= pixThr) pC[l]++; }
      else { dR[l] += dab[i]; nR[l]++; if (dab[i] >= pixThr) pR[l]++; }
    }
    const cells = new Array(n + 1), areas = [];
    for (let l = 1; l <= n; l++) {
      const o = l * 6, a = S[o]; if (!a) { cells[l] = null; continue; }
      const st = Core._shapeStats(a, S[o + 1], S[o + 2], S[o + 3], S[o + 4], S[o + 5]);
      const useCore = nC[l] >= 4;
      cells[l] = {
        id: l, area: a, cy: st.my, cx: st.mx, elong: st.elong, major: st.major,
        dabMean: useCore ? dC[l] / nC[l] : dAll[l] / a,
        dabPosFrac: useCore ? pC[l] / nC[l] : 0,
        rimDab: nR[l] ? dR[l] / nR[l] : 0, rimFrac: nR[l] ? pR[l] / nR[l] : 0,
        hem: hAll[l] / a, prob: seg.probs[l]
      };
      areas.push(a);
    }
    areas.sort((a, b) => a - b);
    const medArea = areas.length ? areas[areas.length >> 1] : 50, medRadius = Math.sqrt(medArea / Math.PI);
    const ringW = p.cytoRingAuto === false ? (p.cytoRing ?? 3) : Math.max(2, Math.round(medRadius * 0.45));
    // perinuclear ring (outside the nucleus only), Voronoi-limited between neighbours
    const rm = Core._ringMap(labels, w, h, ringW);
    const rN = new Float64Array(n + 1), rD = new Float64Array(n + 1), rP = new Float64Array(n + 1);
    for (let i = 0; i < N; i++) {
      if (labels[i]) continue; const l = rm.own[i]; if (!l || !cells[l]) continue;
      if (bright[i] >= 238) continue;
      rN[l]++; rD[l] += dab[i]; if (dab[i] >= pixThr) rP[l]++;
    }
    for (let l = 1; l <= n; l++) {
      const c = cells[l]; if (!c) continue;
      const ringDab = rN[l] ? rD[l] / rN[l] : 0, ringFrac = rN[l] ? rP[l] / rN[l] : 0;
      // the segmentation may include a stained cytoplasmic rim in the "nucleus": take the stronger of rim and outer ring
      if (c.rimDab > ringDab) { c.cytoDab = c.rimDab; c.cytoFrac = c.rimFrac; } else { c.cytoDab = ringDab; c.cytoFrac = ringFrac; }
    }
    return { cells, n, nNuclei: n, labels, medArea, medRadius, ringW };
  };

  /*
   * Classify (cheap; rerun on slider change).
   * p: { t1, t2, t3 (nuclear DAB OD mean for 1+/2+/3+), excludeSpindle, spindleElong,
   *      minAreaRel, maxAreaRel (fraction / multiple of median nuclear area; 0 = off),
   *      cytoOD, cytoFrac (cytoplasmic-only flag) }
   * c.auto: 'neg' | 'w' (1+) | 'm' (2+) | 's' (3+) | 'excl' (left out of the denominator)
   */
  IHC.classifyNuclear = function (meas, p) {
    const t1 = p.t1 ?? 0.2, t2 = p.t2 ?? 0.4, t3 = p.t3 ?? 0.6;
    for (let l = 1; l <= meas.n; l++) {
      const c = meas.cells[l]; if (!c) continue;
      let cls;
      const rel = c.area / meas.medArea;
      if (p.excludeSpindle && c.elong >= (p.spindleElong ?? 3)) cls = 'excl';
      else if (p.minAreaRel && rel < p.minAreaRel) cls = 'excl';
      else if (p.maxAreaRel && rel > p.maxAreaRel) cls = 'excl';
      else if (c.dabMean >= t3) cls = 's';
      else if (c.dabMean >= t2) cls = 'm';
      else if (c.dabMean >= t1) cls = 'w';
      else cls = 'neg';
      c.auto = cls;
      c.cyto = cls === 'neg' && c.cytoDab >= (p.cytoOD ?? 0.2) && c.cytoFrac >= (p.cytoFrac ?? 0.4);
    }
  };

  /*
   * counts: { neg, w, m, s, cyto } (cyto = nuclear-negative cells with cytoplasmic DAB; already inside neg)
   */
  IHC.summary = function (k) {
    const tot = k.neg + k.w + k.m + k.s;
    const f = v => tot ? v / tot * 100 : 0;
    const pAny = f(k.w + k.m + k.s), pW = f(k.w), pM = f(k.m), pS = f(k.s);
    const hscore = pW + 2 * pM + 3 * pS;
    // Allred: proportion score 0-5 and intensity score 0-3 (average intensity of positive cells)
    const ps = pAny === 0 ? 0 : pAny < 1 ? 1 : pAny <= 10 ? 2 : pAny <= 33.4 ? 3 : pAny <= 66.7 ? 4 : 5;
    const npos = k.w + k.m + k.s;
    const meanI = npos ? (k.w + 2 * k.m + 3 * k.s) / npos : 0;
    const is = npos ? Math.min(3, Math.max(1, Math.round(meanI))) : 0;
    return { total: tot, pos: npos, pctAny: pAny, pctWeak: pW, pctMod: pM, pctStrong: pS, pctModStrong: pM + pS, pctCyto: f(k.cyto || 0), hscore, allredPS: ps, allredIS: is, allred: ps + is };
  };

  /*
   * p53 pattern suggestion from the summary.
   * p: { overMetric: 'strong' | 'modstrong' | 'any', overCut (%), nullCut (%), cytoCut (%), minCells,
   *      controlPctAny (optional: % positive nuclei in a drawn internal-control region) }
   */
  IHC.p53Pattern = function (s, p) {
    const minCells = p.minCells ?? 100;
    if (s.total < minCells) return { key: 'insufficient', label: 'Insufficient cells', why: `${s.total} nuclei counted (fewer than ${minCells}). Enlarge or add tumour regions.` };
    const metric = p.overMetric === 'any' ? s.pctAny : p.overMetric === 'modstrong' ? s.pctModStrong : s.pctStrong;
    const mName = p.overMetric === 'any' ? 'positive' : p.overMetric === 'modstrong' ? 'moderate-to-strong' : 'strong (3+)';
    if (metric >= p.overCut) return { key: 'over', label: 'Overexpression (mutant-type) pattern', why: `${metric.toFixed(1)}% ${mName} tumour nuclei (cut-off ${p.overCut}%).` };
    if (s.pctCyto >= (p.cytoCut ?? 50) && s.pctAny < 50) return { key: 'cyto', label: 'Cytoplasmic pattern (possible mutant-type)', why: `${s.pctCyto.toFixed(1)}% of nuclear-negative cells show cytoplasmic DAB.` };
    if (s.pctAny < p.nullCut) {
      const ctl = p.controlPctAny;
      const ctlTxt = ctl == null ? 'Confirm that internal control cells (stromal cells, lymphocytes) show staining.' : ctl >= 5 ? `Internal control region shows ${ctl.toFixed(1)}% positive nuclei (control adequate).` : `Internal control region shows only ${ctl.toFixed(1)}% positive nuclei: staining may have failed; treat as equivocal.`;
      if (ctl != null && ctl < 5) return { key: 'equivocal', label: 'Equivocal (possible null; weak internal control)', why: `${s.pctAny.toFixed(1)}% positive tumour nuclei. ${ctlTxt}` };
      return { key: 'null', label: 'Null (complete absence) pattern', why: `${s.pctAny.toFixed(1)}% positive tumour nuclei (cut-off < ${p.nullCut}%). ${ctlTxt}` };
    }
    return { key: 'wt', label: 'Wild-type (heterogeneous) pattern', why: `${s.pctAny.toFixed(1)}% positive with variable intensity (strong ${s.pctStrong.toFixed(1)}%, moderate ${s.pctMod.toFixed(1)}%, weak ${s.pctWeak.toFixed(1)}%).` };
  };

  /*
   * Hotspot: among counted cells pts [{x,y,pos}], the K nearest cells around grid centres;
   * returns the centre with the highest positive fraction (ties: more positives).
   */
  IHC.hotspot = function (pts, K, step, bbox, maxCentres = 400) {
    if (!pts.length || pts.length < K) return null;
    const { x0, y0, x1, y1 } = bbox;
    // keep the grid to at most maxCentres points
    const area = Math.max(1, (x1 - x0) * (y1 - y0));
    step = Math.max(step, Math.sqrt(area / maxCentres));
    const n = pts.length, d = new Float64Array(n), ds = new Float64Array(n);
    let best = null;
    for (let cy = y0 + step / 2; cy < y1; cy += step) for (let cx = x0 + step / 2; cx < x1; cx += step) {
      for (let i = 0; i < n; i++) { const dx = pts[i].x - cx, dy = pts[i].y - cy; d[i] = dx * dx + dy * dy; }
      ds.set(d); ds.sort();
      const dk = ds[K - 1];
      let pos = 0, cnt = 0;
      for (let i = 0; i < n; i++) if (d[i] <= dk) { cnt++; if (pts[i].pos) pos++; }
      const idx = pos / cnt * 100;
      if (!best || idx > best.index) best = { pos, n: cnt, index: idx, cx, cy, r: Math.sqrt(dk) };
    }
    return best;
  };

  IHC.bracket = function (p) {
    const B = [[1, '<1%'], [2, '1-2%'], [5, '2-5%'], [10, '5-10%'], [20, '10-20%'], [30, '20-30%'], [40, '30-40%'], [50, '40-50%'], [60, '50-60%'], [70, '60-70%'], [80, '70-80%'], [90, '80-90%']];
    for (const [t, l] of B) if (p < t) return l;
    return '>90%';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = IHC;
  else root.IHCCell = IHC;
})(typeof self !== 'undefined' ? self : this);
