/*
 * Megakaryocyte detection and morphometry for H&E bone marrow trephine / clot images.
 *
 * Pipeline: H&E colour deconvolution (Ruifrok-Johnston H&E vectors) → haematoxylin nuclear mask (Otsu) →
 * scale calibration from ordinary marrow nuclei (default 7.5 µm median nuclear diameter) → candidate
 * megakaryocyte nuclei = groups of nuclear pieces within a lobe-joining distance that contain a large
 * piece and are surrounded by nucleus-free cytoplasm → per-megakaryocyte features (nuclear area, cell
 * diameter, lobes, separated lobes, hyperchromasia, contour solidity) → field-level summary (number per
 * mm² and per high-power field, size, clustering by nearest-neighbour distance, lobation, hyperchromasia).
 *
 * Works in the browser (window.MKCell) and in Node (module.exports). Pure JavaScript.
 * Research / decision-support only. Not a validated diagnostic device.
 */
(function (root) {
  'use strict';
  const MK = {};

  function otsuF(vals, lo, hi, bins = 256) {
    const hist = new Float64Array(bins); let n = 0;
    for (const v of vals) { const b = Math.max(0, Math.min(bins - 1, Math.floor((v - lo) / (hi - lo) * bins))); hist[b]++; n++; }
    let sum = 0; for (let i = 0; i < bins; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, t = bins >> 1;
    for (let i = 0; i < bins; i++) { wB += hist[i]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; t = i; } }
    return lo + (t + 0.5) / bins * (hi - lo);
  }

  /* H&E deconvolution → haematoxylin and eosin OD, brightness */
  MK.deconvolveHE = function (rgba, n) {
    const H = [0.650, 0.704, 0.286], E = [0.072, 0.990, 0.105];
    const nz = v => { const l = Math.hypot(...v); return v.map(a => a / l); };
    const h = nz(H), e = nz(E); let r = [h[1] * e[2] - h[2] * e[1], h[2] * e[0] - h[0] * e[2], h[0] * e[1] - h[1] * e[0]]; r = nz(r);
    const a = [h, e, r];
    const det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    const inv = [
      [(a[1][1] * a[2][2] - a[1][2] * a[2][1]) / det, (a[0][2] * a[2][1] - a[0][1] * a[2][2]) / det, (a[0][1] * a[1][2] - a[0][2] * a[1][1]) / det],
      [(a[1][2] * a[2][0] - a[1][0] * a[2][2]) / det, (a[0][0] * a[2][2] - a[0][2] * a[2][0]) / det, (a[0][2] * a[1][0] - a[0][0] * a[1][2]) / det],
      [(a[1][0] * a[2][1] - a[1][1] * a[2][0]) / det, (a[0][1] * a[2][0] - a[0][0] * a[2][1]) / det, (a[0][0] * a[1][1] - a[0][1] * a[1][0]) / det]];
    const lut = new Float32Array(256); for (let v = 0; v < 256; v++) lut[v] = -Math.log10((v + 1) / 256);
    const hem = new Float32Array(n), eo = new Float32Array(n), bright = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const R = rgba[i * 4], G = rgba[i * 4 + 1], B = rgba[i * 4 + 2], o0 = lut[R], o1 = lut[G], o2 = lut[B];
      hem[i] = o0 * inv[0][0] + o1 * inv[1][0] + o2 * inv[2][0];
      eo[i] = o0 * inv[0][1] + o1 * inv[1][1] + o2 * inv[2][1];
      bright[i] = (R + G + B) / 3;
    }
    return { hem, eo, bright };
  };

  function comps(mask, w, h) { // 8-connected
    const lab = new Int32Array(w * h), area = [0]; let n = 0; const st = new Int32Array(w * h);
    for (let s = 0; s < w * h; s++) {
      if (!mask[s] || lab[s]) continue; n++; let top = 0, a = 0; st[top++] = s; lab[s] = n;
      while (top) {
        const i = st[--top]; a++; const x = i % w, y = (i - x) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue; const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const j = yy * w + xx; if (mask[j] && !lab[j]) { lab[j] = n; st[top++] = j; }
        }
      }
      area.push(a);
    }
    return { lab, n, area };
  }
  function dilate(mask, w, h, r) { // square-ish via repeated 3x3 (chebyshev) passes using distance
    const INF = 1 << 28, d = new Int32Array(w * h);
    for (let i = 0; i < w * h; i++) d[i] = mask[i] ? 0 : INF;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (!d[i]) continue; let v = d[i]; if (x > 0) v = Math.min(v, d[i - 1] + 3); if (y > 0) { v = Math.min(v, d[i - w] + 3); if (x > 0) v = Math.min(v, d[i - w - 1] + 4); if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4); } d[i] = v; }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const i = y * w + x; if (!d[i]) continue; let v = d[i]; if (x < w - 1) v = Math.min(v, d[i + 1] + 3); if (y < h - 1) { v = Math.min(v, d[i + w] + 3); if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4); if (x > 0) v = Math.min(v, d[i + w - 1] + 4); } d[i] = v; }
    const out = new Uint8Array(w * h); const lim = r * 3; for (let i = 0; i < w * h; i++) out[i] = d[i] <= lim ? 1 : 0; return { out, d };
  }
  function boxBlur(src, w, h, r) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { let s = 0, c = 0; for (let x = -r; x < w; x++) { if (x + r < w) { s += src[y * w + x + r]; c++; } if (x - r - 1 >= 0) { s -= src[y * w + x - r - 1]; c--; } if (x >= 0) tmp[y * w + x] = s / c; } }
    for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let y = -r; y < h; y++) { if (y + r < h) { s += tmp[(y + r) * w + x]; c++; } if (y - r - 1 >= 0) { s -= tmp[(y - r - 1) * w + x]; c--; } if (y >= 0) out[y * w + x] = s / c; } }
    return out;
  }

  function convexHull(pts) {
    if (pts.length < 3) return pts.slice();
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    up.pop(); lo.pop(); return lo.concat(up);
  }
  function polyArea(p) { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += q[0] * r[1] - r[0] * q[1]; } return Math.abs(a) / 2; }

  /*
   * Detect megakaryocytes.
   * opts: { umPerPx (0 = auto from ordinary nuclei), refNucUm (median ordinary nuclear diameter, default 7.5),
   *         minNucUm2 (minimum megakaryocyte nuclear area, default 90 µm²), sensitivity (-0.1..0.1 OD shift) }
   */
  MK.detect = function (rgba, w, h, opts = {}) {
    const N = w * h, dec = MK.deconvolveHE(rgba, N);
    const step = Math.max(1, Math.floor(N / 300000)), sample = [];
    for (let i = 0; i < N; i += step) if (dec.bright[i] < 225) sample.push(dec.hem[i]);
    const hs = Float32Array.from(sample).sort(); const hiV = hs.length ? hs[Math.floor(hs.length * 0.995)] : 1;
    const thr = otsuF(sample, 0, Math.max(0.2, hiV)) + (opts.sensitivity || 0);
    const hsm = boxBlur(dec.hem, w, h, 1);
    const nuc = new Uint8Array(N), tissue = new Uint8Array(N);
    let tissueArea = 0;
    for (let i = 0; i < N; i++) { if (hsm[i] > thr) nuc[i] = 1; if (dec.bright[i] < 215) { tissue[i] = 1; tissueArea++; } }
    const cn = comps(nuc, w, h);
    // ordinary nuclei: median area of compact (round) pieces between 8 and 2000 px; merged clumps of
    // touching nuclei are irregular and are left out so they do not inflate the reference size
    const bbn = new Int32Array((cn.n + 1) * 4).fill(-1);
    for (let i = 0; i < N; i++) { const l = cn.lab[i]; if (!l) continue; const x = i % w, y = (i - x) / w, b = l * 4; if (bbn[b] < 0) { bbn[b] = x; bbn[b + 1] = x; bbn[b + 2] = y; bbn[b + 3] = y; } else { if (x < bbn[b]) bbn[b] = x; if (x > bbn[b + 1]) bbn[b + 1] = x; if (y < bbn[b + 2]) bbn[b + 2] = y; if (y > bbn[b + 3]) bbn[b + 3] = y; } }
    const round = [];
    for (let l = 1; l <= cn.n; l++) { const a = cn.area[l]; if (a < 8 || a > 2000) continue; const bw = bbn[l * 4 + 1] - bbn[l * 4] + 1, bh = bbn[l * 4 + 3] - bbn[l * 4 + 2] + 1; if (a / (Math.PI / 4 * bw * bh) > 0.75 && Math.max(bw, bh) / Math.min(bw, bh) < 1.5) round.push(a); }
    const small = (round.length >= 20 ? round : cn.area.slice(1).filter(a => a >= 8 && a <= 2000)).sort((a, b) => a - b);
    const medNuc = small.length ? small[small.length >> 1] : 60;
    const umPerPx = opts.umPerPx || ((opts.refNucUm ?? 7.5) / (2 * Math.sqrt(medNuc / Math.PI)));
    const px = um => um / umPerPx, px2 = um2 => um2 / (umPerPx * umPerPx);
    // per-piece stats
    const pc = new Float64Array((cn.n + 1) * 4); // area, sx, sy, hemSum
    for (let i = 0; i < N; i++) { const l = cn.lab[i]; if (!l) continue; const x = i % w, y = (i - x) / w; pc[l * 4]++; pc[l * 4 + 1] += x; pc[l * 4 + 2] += y; pc[l * 4 + 3] += dec.hem[i]; }
    // ordinary nuclear haematoxylin (pieces near the median size)
    const ordH = []; for (let l = 1; l <= cn.n; l++) { const a = pc[l * 4]; if (a > 0.5 * medNuc && a < 2 * medNuc) ordH.push(pc[l * 4 + 3] / a); }
    ordH.sort((a, b) => a - b); const medH = ordH.length ? ordH[ordH.length >> 1] : 0.5;
    // join lobes: dilate the mask of "large" pieces (≥ bigFactor × ordinary nucleus) and pull in nearby pieces
    const bigMin = Math.max(3 * medNuc, px2(opts.minLobeUm2 ?? 35));
    const big = new Uint8Array(N); for (let i = 0; i < N; i++) { const l = cn.lab[i]; if (l && pc[l * 4] >= bigMin) big[i] = 1; }
    const joinR = Math.max(2, Math.round(px(opts.lobeGapUm ?? 4)));
    const dj = dilate(big, w, h, joinR);
    const groupMask = new Uint8Array(N); for (let i = 0; i < N; i++) if (dj.out[i]) groupMask[i] = 1;
    const cg = comps(groupMask, w, h);
    // pieces belonging to each group (only pieces touching the group's dilated area, and not huge sheets)
    const gPieces = Array.from({ length: cg.n + 1 }, () => new Set());
    for (let i = 0; i < N; i++) { const l = cn.lab[i], g = cg.lab[i]; if (l && g) gPieces[g].add(l); }
    const minNuc = px2(opts.minNucUm2 ?? 90);
    const cands = [];
    for (let g = 1; g <= cg.n; g++) {
      const pieces = [...gPieces[g]]; if (!pieces.length) continue;
      // a piece counts as a lobe only if it is not ordinary-sized (small pieces nearby are other cells)
      const lobes = pieces.filter(l => pc[l * 4] >= 1.5 * medNuc);
      let area = 0, sx = 0, sy = 0, hsum = 0; for (const l of lobes) { area += pc[l * 4]; sx += pc[l * 4 + 1]; sy += pc[l * 4 + 2]; hsum += pc[l * 4 + 3]; }
      if (area < minNuc) continue;
      cands.push({ g, lobes, area, cx: sx / area, cy: sy / area, hem: hsum / area });
    }
    // per-candidate geometry from its lobe pixels
    const lobeOf = new Int32Array(cn.n + 1); cands.forEach((c, k) => c.lobes.forEach(l => { lobeOf[l] = k + 1; }));
    const M = new Float64Array((cands.length + 1) * 6), bb = new Int32Array((cands.length + 1) * 4).fill(-1);
    const bpts = Array.from({ length: cands.length + 1 }, () => []);
    for (let i = 0; i < N; i++) { const l = cn.lab[i]; if (!l) continue; const k = lobeOf[l]; if (!k) continue; const x = i % w, y = (i - x) / w, o = k * 6;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || cn.lab[i - 1] !== l || cn.lab[i + 1] !== l || cn.lab[i - w] !== l || cn.lab[i + w] !== l) bpts[k].push([x, y]); M[o]++; M[o + 1] += x; M[o + 2] += y; M[o + 3] += x * x; M[o + 4] += y * y; M[o + 5] += x * y; const b = k * 4; if (bb[b] < 0) { bb[b] = x; bb[b + 1] = x; bb[b + 2] = y; bb[b + 3] = y; } else { if (x < bb[b]) bb[b] = x; if (x > bb[b + 1]) bb[b + 1] = x; if (y < bb[b + 2]) bb[b + 2] = y; if (y > bb[b + 3]) bb[b + 3] = y; } }
    const mks = [];
    cands.forEach((c, k0) => {
      const k = k0 + 1, nr = Math.sqrt(c.area / Math.PI);
      // cytoplasm test: ring 0.35–1.0 nuclear radius outside the nuclear envelope must be mostly nucleus-free tissue
      const R = Math.max(bb[k * 4 + 1] - bb[k * 4], bb[k * 4 + 3] - bb[k * 4 + 2]) / 2 + 1;
      let ring = 0, clean = 0, fat = 0, eoS = 0;
      const r0 = R + 0.35 * nr, r1 = R + 1.0 * nr;
      const x0 = Math.max(0, Math.floor(c.cx - r1)), x1 = Math.min(w - 1, Math.ceil(c.cx + r1)), y0 = Math.max(0, Math.floor(c.cy - r1)), y1 = Math.min(h - 1, Math.ceil(c.cy + r1));
      for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) {
        const d = Math.hypot(x - c.cx, y - c.cy); if (d < r0 || d > r1) continue; const i = y * w + x;
        ring++; if (dec.bright[i] >= 215) { fat++; continue; } if (!nuc[i]) { clean++; eoS += dec.eo[i]; }
      }
      const cleanFrac = ring ? clean / ring : 0, fatFrac = ring ? fat / ring : 0;
      // cell extent: walk out along 16 rays until a foreign nucleus, fat, or a clear drop in eosin
      // (cell border) is hit; capped later at 2.2 × nuclear diameter
      const eoRef = clean ? eoS / clean : 0;
      let rays = [];
      for (let a = 0; a < 16; a++) {
        const ca = Math.cos(a * Math.PI / 8), sa = Math.sin(a * Math.PI / 8); let r = 0, inNuc = true;
        for (let t = 0; t < 4 * R + px(40); t++) {
          const x = Math.round(c.cx + ca * t), y = Math.round(c.cy + sa * t); if (x < 0 || y < 0 || x >= w || y >= h) break; const i = y * w + x;
          const l = cn.lab[i]; const own = l && lobeOf[l] === k;
          if (inNuc) { if (!own && t > R * 0.3) inNuc = false; r = t; continue; }
          if (own) { r = t; continue; }
          if ((l && !own) || dec.bright[i] >= 215 || (eoRef > 0.05 && dec.eo[i] < 0.6 * eoRef && t > R + 2)) break; r = t;
        }
        rays.push(r);
      }
      rays.sort((a, b) => a - b);
      const cellDiamPx = 2 * rays[rays.length >> 1];
      const o = k * 6, a = M[o], mx = M[o + 1] / a, my = M[o + 2] / a;
      // lobation: number of lobes after merging lobe pieces that touch (8-connected) + spread of lobes
      const sepLobes = c.lobes.length;
      let maxGap = 0;
      if (sepLobes > 1) { for (const l1 of c.lobes) { let md = Infinity; const x1c = pc[l1 * 4 + 1] / pc[l1 * 4], y1c = pc[l1 * 4 + 2] / pc[l1 * 4]; for (const l2 of c.lobes) { if (l1 === l2) continue; const d = Math.hypot(x1c - pc[l2 * 4 + 1] / pc[l2 * 4], y1c - pc[l2 * 4 + 2] / pc[l2 * 4]); if (d < md) md = d; } if (md > maxGap) maxGap = md; } }
      const hp = convexHull(bpts[k]); const hullA = Math.max(a, polyArea(hp));
      mks.push({
        id: mks.length + 1, cx: mx, cy: my, nucAreaPx: a, nucAreaUm2: a * umPerPx * umPerPx, nucDiamUm: 2 * Math.sqrt(a / Math.PI) * umPerPx,
        cellDiamUm: Math.min(2.2 * 2 * Math.sqrt(a / Math.PI), Math.max(cellDiamPx, 2 * Math.sqrt(a / Math.PI))) * umPerPx,
        cellDiamPx: Math.min(2.2 * 2 * Math.sqrt(a / Math.PI), Math.max(cellDiamPx, 2 * Math.sqrt(a / Math.PI))),
        lobes: sepLobes, lobeGapUm: maxGap * umPerPx, solidity: a / hullA, hull: hp, hyper: c.hem / medH, cleanFrac, fatFrac, eosin: clean ? eoS / clean : 0,
        bbox: [bb[k * 4], bb[k * 4 + 2], bb[k * 4 + 1], bb[k * 4 + 3]], lobeIds: c.lobes
      });
    });
    // keep candidates with enough surrounding cytoplasm (a crowd of ordinary nuclei fails this)
    // megakaryocyte cytoplasm is abundant and eosinophilic: compare with the median eosin of nucleus-free tissue
    const eoSample = []; for (let i = 0; i < N; i += step) if (!nuc[i] && dec.bright[i] < 215) eoSample.push(dec.eo[i]);
    eoSample.sort((a, b) => a - b); const medEo = eoSample.length ? eoSample[eoSample.length >> 1] : 0.2;
    const minClean = opts.minCleanFrac ?? 0.65, minEo = opts.minEosinRatio ?? 1.1;
    for (const m of mks) { m.eoRatio = medEo > 0 ? m.eosin / medEo : 1; m.auto = m.cleanFrac >= minClean && m.eoRatio >= minEo ? 'mk' : 'reject'; }
    return { mks, umPerPx, medEo, medNucPx: medNuc, medNucDiamUm: 2 * Math.sqrt(medNuc / Math.PI) * umPerPx, medH, thr, tissueAreaUm2: tissueArea * umPerPx * umPerPx, w, h, labels: cn.lab, lobeOwner: lobeOf };
  };

  /*
   * Field summary and suggested structured-field values.
   * accepted: array of mk objects counted as megakaryocytes. p: { hpfMm2 (0.237), normalLo, normalHi (per HPF),
   * smallUm, largeUm (nuclear diameter cut-offs, µm), tightUm, looseUm (nearest-neighbour gap for clusters) }
   */
  MK.summarize = function (det, accepted, p = {}) {
    const n = accepted.length, mm2 = det.tissueAreaUm2 / 1e6, hpf = p.hpfMm2 ?? 0.237;
    const perMm2 = mm2 > 0 ? n / mm2 : 0, perHpf = perMm2 * hpf;
    // size is judged on the nuclear diameter (measured directly); the cell diameter is an estimate
    const d = accepted.map(m => m.nucDiamUm).sort((a, b) => a - b);
    const med = n ? d[n >> 1] : 0, mean = n ? d.reduce((a, b) => a + b, 0) / n : 0;
    const sd = n > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0, cv = mean ? sd / mean : 0;
    const smallUm = p.smallUm ?? 12, largeUm = p.largeUm ?? 28;
    const nSmall = d.filter(x => x < smallUm).length, nLarge = d.filter(x => x > largeUm).length;
    // clustering: single linkage with edge-to-edge gap ≤ looseUm; tight if gap ≤ tightUm
    const tight = p.tightUm ?? 6, loose = p.looseUm ?? 25;
    const par = accepted.map((_, i) => i), f = x => { while (par[x] !== x) x = par[x] = par[par[x]]; return x; };
    const ftight = accepted.map((_, i) => i), ft = x => { while (ftight[x] !== x) x = ftight[x] = ftight[ftight[x]]; return x; };
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = accepted[i], b = accepted[j];
      const gap = Math.hypot(a.cx - b.cx, a.cy - b.cy) * det.umPerPx - (a.cellDiamUm + b.cellDiamUm) / 2;
      if (gap <= loose) par[f(i)] = f(j);
      if (gap <= tight) ftight[ft(i)] = ft(j);
    }
    const size = new Map(), sizeT = new Map(); for (let i = 0; i < n; i++) { size.set(f(i), (size.get(f(i)) || 0) + 1); sizeT.set(ft(i), (sizeT.get(ft(i)) || 0) + 1); }
    const groups = [...size.values()], tgroups = [...sizeT.values()];
    const maxLoose = groups.length ? Math.max(...groups) : 0, maxTight = tgroups.length ? Math.max(...tgroups) : 0;
    const inClusters = groups.filter(g => g >= 3).reduce((a, b) => a + b, 0);
    const lob = accepted.map(m => m.lobes);
    const nHypo = accepted.filter(m => m.lobes <= 1 && m.solidity > (p.hypoSolidity ?? 0.88)).length, nHyper = accepted.filter(m => m.lobes >= 4 || m.solidity < (p.hyperSolidity ?? 0.6)).length;
    const nSep = accepted.filter(m => m.lobes >= 2 && m.lobeGapUm > (p.sepGapUm ?? 6)).length;
    const nHyperchrom = accepted.filter(m => m.hyper >= (p.hyperRatio ?? 1.5)).length;
    const lo = p.normalLo ?? 2, hi = p.normalHi ?? 4;
    const sug = {};
    if (mm2 > 0) sug.mkcount = perHpf < lo ? 'decreased' : perHpf <= hi ? 'normal' : perHpf <= 2 * hi ? 'increased' : 'markedly increased';
    if (n >= 3) {
      sug.size = cv > 0.45 ? 'variable' : nLarge / n >= 0.4 ? 'large / giant mature' : nSmall / n >= 0.4 ? 'small / dwarf' : 'normal size';
      sug.distribution = maxTight >= 3 ? 'dense tight clusters' : inClusters >= 3 ? 'loose clusters' : maxLoose >= 2 ? 'small loose groups' : 'scattered singly';
      // atypia is only ever suggested as present; absence and nuclear lobation are left to the eye,
      // because section plane and crowding make "absent" or "hypolobated" calls unreliable from one image
      if (nHyperchrom / n >= 0.3) sug.hyperchrom = 'yes';
      if (nSep / n >= 0.2) sug.seplobes = 'yes';
    }
    const cd = accepted.map(m => m.cellDiamUm).sort((a, b) => a - b);
    return { n, mm2, perMm2, perHpf, medNucDiamUm: med, medCellDiamUm: n ? cd[n >> 1] : 0, cvDiam: cv, nSmall, nLarge, maxLoose, maxTight, inClusters, nHypo, nHyper, nSep, nHyperchrom, lobes: lob, suggestions: sug };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = MK;
  else root.MKCell = MK;
})(typeof self !== 'undefined' ? self : this);
