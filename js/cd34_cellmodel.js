/*
 * CD34 cell-based model: StarDist nuclear segmentation (TF.js) + membrane-ring DAB rule
 * + vessel/endothelial exclusion class.
 *
 * Nuclear segmentation uses the published StarDist 2D_versatile_he weights
 * (Schmidt et al., MICCAI 2018; Weigert et al., WACV 2020; stardist-models v0.1, BSD-3-Clause),
 * re-implemented here as TF.js ops. Colour deconvolution: Ruifrok & Johnston, Anal Quant Cytol Histol 2001.
 *
 * Works in the browser (window.CD34Cell) and in Node (module.exports) for testing.
 * Research / decision-support only. Not a validated diagnostic device.
 */
(function (root) {
  'use strict';
  const CD34Cell = {};
  const N_RAYS = 32, GRID = 2;
  const LAYERS = ['conv2d_1', 'conv2d_2', 'down_level_0_no_0', 'down_level_0_no_1', 'down_level_1_no_0',
    'down_level_1_no_1', 'down_level_2_no_0', 'down_level_2_no_1', 'middle_0', 'middle_2',
    'up_level_2_no_0', 'up_level_2_no_2', 'up_level_1_no_0', 'up_level_1_no_2', 'up_level_0_no_0',
    'up_level_0_no_2', 'features', 'prob', 'dist'];

  /* ---------------- network ---------------- */
  CD34Cell.loadNet = async function (tf, manifest, arrayBuffer) {
    const f32 = new Float32Array(arrayBuffer);
    const W = {};
    for (const t of manifest.tensors) {
      const size = t.shape.reduce((a, b) => a * b, 1);
      W[t.name] = tf.tensor(f32.slice(t.offset, t.offset + size), t.shape, 'float32');
    }
    for (const n of LAYERS) if (!W[n + '/kernel']) throw new Error('Missing weights for ' + n);
    return { tf, W, manifest };
  };

  function forward(net, x) { // x: [1,H,W,3], H,W multiples of 16
    const { tf, W } = net;
    return tf.tidy(() => {
      const c = (t, n, act) => {
        let y = tf.add(tf.conv2d(t, W[n + '/kernel'], 1, 'same'), W[n + '/bias']);
        if (act === 'relu') y = tf.relu(y); else if (act === 'sigmoid') y = tf.sigmoid(y);
        return y;
      };
      const pool = t => tf.maxPool(t, 2, 2, 'valid');
      const up = t => tf.image.resizeNearestNeighbor(t, [t.shape[1] * 2, t.shape[2] * 2]);
      let h = c(x, 'conv2d_1', 'relu'); h = c(h, 'conv2d_2', 'relu'); h = pool(h);
      const skip = [];
      for (let d = 0; d < 3; d++) {
        h = c(h, `down_level_${d}_no_0`, 'relu'); h = c(h, `down_level_${d}_no_1`, 'relu');
        skip.push(h); h = pool(h);
      }
      h = c(h, 'middle_0', 'relu'); h = c(h, 'middle_2', 'relu');
      for (let d = 2; d >= 0; d--) {
        h = tf.concat([up(h), skip[d]], 3);
        h = c(h, `up_level_${d}_no_0`, 'relu'); h = c(h, `up_level_${d}_no_2`, 'relu');
      }
      h = c(h, 'features', 'relu');
      return tf.concat([c(h, 'prob', 'sigmoid'), c(h, 'dist', 'linear')], 3); // [1,h/2,w/2,33]
    });
  }
  CD34Cell._forward = forward;

  /* Percentile normalisation (StarDist default: 1 / 99.8 over all channels jointly) */
  function percentiles(rgba, n, pLo, pHi) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) { hist[rgba[i * 4]]++; hist[rgba[i * 4 + 1]]++; hist[rgba[i * 4 + 2]]++; }
    const tot = n * 3; let acc = 0, lo = 0, hi = 255, gotLo = false;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (!gotLo && acc >= tot * pLo / 100) { lo = v; gotLo = true; }
      if (acc >= tot * pHi / 100) { hi = v; break; }
    }
    return [lo, Math.max(hi, lo + 1)];
  }

  /*
   * Run StarDist over the image in tiles. Returns candidates with prob >= minProb:
   * {n, y, x (full-res centre), prob, dist (n*32)}.
   */
  CD34Cell.predict = async function (net, rgba, w, h, opts = {}) {
    const tf = net.tf;
    const minProb = opts.minProb ?? 0.3;
    const B = opts.block ?? 256, M = opts.margin ?? 32, T = B + 2 * M;
    const [lo, hi] = percentiles(rgba, w * h, 1, 99.8);
    const scale = 1 / (hi - lo);
    let cap = 65536, n = 0;
    let cy = new Float32Array(cap), cx = new Float32Array(cap), cp = new Float32Array(cap), cd = new Float32Array(cap * N_RAYS);
    const grow = () => {
      cap *= 2;
      const ny = new Float32Array(cap); ny.set(cy); cy = ny;
      const nx = new Float32Array(cap); nx.set(cx); cx = nx;
      const np = new Float32Array(cap); np.set(cp); cp = np;
      const nd = new Float32Array(cap * N_RAYS); nd.set(cd); cd = nd;
    };
    const tile = new Float32Array(T * T * 3);
    const nby = Math.ceil(h / B), nbx = Math.ceil(w / B), total = nby * nbx;
    let done = 0;
    for (let by = 0; by < nby; by++) for (let bx = 0; bx < nbx; bx++) {
      const oy = by * B - M, ox = bx * B - M;
      for (let ty = 0; ty < T; ty++) {
        const sy = Math.min(h - 1, Math.max(0, oy + ty));
        for (let tx = 0; tx < T; tx++) {
          const sx = Math.min(w - 1, Math.max(0, ox + tx));
          const si = (sy * w + sx) * 4, ti = (ty * T + tx) * 3;
          tile[ti] = (rgba[si] - lo) * scale; tile[ti + 1] = (rgba[si + 1] - lo) * scale; tile[ti + 2] = (rgba[si + 2] - lo) * scale;
        }
      }
      const xin = tf.tensor4d(tile, [1, T, T, 3]);
      const out = forward(net, xin); xin.dispose();
      const o = await out.data(); out.dispose();
      const G = T / GRID, m = M / GRID, b = B / GRID;
      for (let gy = m; gy < m + b; gy++) {
        const fy = oy + gy * GRID; if (fy >= h) break;
        for (let gx = m; gx < m + b; gx++) {
          const fx = ox + gx * GRID; if (fx >= w) break;
          const k = (gy * G + gx) * 33, p = o[k];
          if (p < minProb) continue;
          if (n >= cap) grow();
          cy[n] = fy; cx[n] = fx; cp[n] = p;
          for (let r = 0; r < N_RAYS; r++) cd[n * N_RAYS + r] = Math.max(0, o[k + 1 + r]);
          n++;
        }
      }
      done++;
      if (opts.onProgress) opts.onProgress(done / total);
      if (opts.yieldFn) await opts.yieldFn();
    }
    return { n, y: cy, x: cx, prob: cp, dist: cd, w, h };
  };

  /* ---------------- polygon NMS by rasterisation ---------------- */
  const COS = new Float32Array(N_RAYS), SIN = new Float32Array(N_RAYS);
  for (let r = 0; r < N_RAYS; r++) { const a = 2 * Math.PI * r / N_RAYS; COS[r] = Math.cos(a); SIN[r] = Math.sin(a); }

  function polyOf(c, i) {
    const py = new Float32Array(N_RAYS), px = new Float32Array(N_RAYS);
    for (let r = 0; r < N_RAYS; r++) { const d = c.dist[i * N_RAYS + r]; py[r] = c.y[i] + d * SIN[r]; px[r] = c.x[i] + d * COS[r]; }
    return [py, px];
  }

  // scanline fill; calls fn(rowStartIndex, x0, x1) per span (pixel centres)
  function rasterSpans(py, px, w, h, fn) {
    let ymin = Infinity, ymax = -Infinity;
    for (let r = 0; r < N_RAYS; r++) { if (py[r] < ymin) ymin = py[r]; if (py[r] > ymax) ymax = py[r]; }
    const y0 = Math.max(0, Math.ceil(ymin - 0.5)), y1 = Math.min(h - 1, Math.floor(ymax - 0.5));
    const xs = [];
    for (let y = y0; y <= y1; y++) {
      const yc = y + 0.5; xs.length = 0;
      for (let r = 0; r < N_RAYS; r++) {
        const r2 = (r + 1) % N_RAYS, ya = py[r], yb = py[r2];
        if ((ya <= yc && yb > yc) || (yb <= yc && ya > yc)) xs.push(px[r] + (yc - ya) / (yb - ya) * (px[r2] - px[r]));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
        if (x1 >= x0) fn(y * w, x0, x1);
      }
    }
  }

  /*
   * Greedy NMS: candidates sorted by probability; a candidate is rejected when its overlap with an
   * accepted nucleus exceeds nmsThresh (intersection / smaller area). Returns label map + nuclei.
   */
  CD34Cell.nms = function (c, probThresh, nmsThresh, opts = {}) {
    const w = c.w, h = c.h;
    const idx = [];
    for (let i = 0; i < c.n; i++) if (c.prob[i] >= probThresh) idx.push(i);
    idx.sort((a, b) => c.prob[b] - c.prob[a]);
    const labels = new Int32Array(w * h);
    const areas = [0], polys = [null], probs = [0];
    const minArea = opts.minArea ?? 6;
    const ovL = new Int32Array(64), ovC = new Int32Array(64);
    let nl = 0;
    for (const i of idx) {
      const cyi = Math.round(c.y[i]), cxi = Math.round(c.x[i]);
      // quick reject: centre already deep inside an accepted nucleus
      const lc = labels[Math.min(h - 1, cyi) * w + Math.min(w - 1, cxi)];
      const [py, px] = polyOf(c, i);
      let area = 0, nov = 0;
      rasterSpans(py, px, w, h, (row, x0, x1) => {
        for (let x = x0; x <= x1; x++) {
          area++;
          const l = labels[row + x];
          if (l) {
            let k = 0; while (k < nov && ovL[k] !== l) k++;
            if (k === nov && nov < 64) { ovL[nov] = l; ovC[nov] = 0; nov++; }
            if (k < 64) ovC[k]++;
          }
        }
      });
      if (area < minArea) continue;
      let reject = false;
      for (let k = 0; k < nov; k++) if (ovC[k] / Math.min(area, areas[ovL[k]]) > nmsThresh) { reject = true; break; }
      if (reject) continue;
      nl++;
      const id = nl; let own = 0;
      rasterSpans(py, px, w, h, (row, x0, x1) => { for (let x = x0; x <= x1; x++) if (!labels[row + x]) { labels[row + x] = id; own++; } });
      areas.push(own); polys.push([py, px]); probs.push(c.prob[i]);
    }
    return { labels, n: nl, areas, polys, probs, w, h };
  };

  /* ---------------- colour deconvolution (H-DAB) ---------------- */
  CD34Cell.deconvolveHDAB = function (rgba, n) {
    const H = [0.650, 0.704, 0.286], D = [0.268, 0.570, 0.776];
    const nz = v => { const l = Math.hypot(v[0], v[1], v[2]); return v.map(a => a / l); };
    const h = nz(H), d = nz(D);
    let r = [h[1] * d[2] - h[2] * d[1], h[2] * d[0] - h[0] * d[2], h[0] * d[1] - h[1] * d[0]]; r = nz(r);
    const m = [h, d, r]; // rows = stains, cols = RGB
    // invert 3x3 (OD_rgb = conc · m  =>  conc = OD · m^-1)
    const a = m, det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
    const inv = [
      [(a[1][1] * a[2][2] - a[1][2] * a[2][1]) / det, (a[0][2] * a[2][1] - a[0][1] * a[2][2]) / det, (a[0][1] * a[1][2] - a[0][2] * a[1][1]) / det],
      [(a[1][2] * a[2][0] - a[1][0] * a[2][2]) / det, (a[0][0] * a[2][2] - a[0][2] * a[2][0]) / det, (a[0][2] * a[1][0] - a[0][0] * a[1][2]) / det],
      [(a[1][0] * a[2][1] - a[1][1] * a[2][0]) / det, (a[0][1] * a[2][0] - a[0][0] * a[2][1]) / det, (a[0][0] * a[1][1] - a[0][1] * a[1][0]) / det]];
    const lut = new Float32Array(256); for (let v = 0; v < 256; v++) lut[v] = -Math.log10((v + 1) / 256);
    const hem = new Float32Array(n), dab = new Float32Array(n), bright = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const R = rgba[i * 4], G = rgba[i * 4 + 1], Bv = rgba[i * 4 + 2];
      const o0 = lut[R], o1 = lut[G], o2 = lut[Bv];
      hem[i] = o0 * inv[0][0] + o1 * inv[1][0] + o2 * inv[2][0];
      dab[i] = o0 * inv[0][1] + o1 * inv[1][1] + o2 * inv[2][1];
      bright[i] = (R + G + Bv) / 3;
    }
    return { hem, dab, bright };
  };

  /* ---------------- ring assignment (label propagation, chamfer 3-4) ---------------- */
  function ringMap(labels, w, h, maxDist) {
    const INF = 1 << 29, lim = maxDist * 3;
    const dist = new Int32Array(w * h), own = new Int32Array(w * h);
    for (let i = 0; i < w * h; i++) { if (labels[i]) { dist[i] = 0; own[i] = labels[i]; } else { dist[i] = INF; } }
    const relax = (i, j, c) => { const nd = dist[j] + c; if (nd < dist[i]) { dist[i] = nd; own[i] = own[j]; } };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!dist[i]) continue;
      if (x > 0) relax(i, i - 1, 3);
      if (y > 0) { relax(i, i - w, 3); if (x > 0) relax(i, i - w - 1, 4); if (x < w - 1) relax(i, i - w + 1, 4); }
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x; if (!dist[i]) continue;
      if (x < w - 1) relax(i, i + 1, 3);
      if (y < h - 1) { relax(i, i + w, 3); if (x < w - 1) relax(i, i + w + 1, 4); if (x > 0) relax(i, i + w - 1, 4); }
    }
    for (let i = 0; i < w * h; i++) if (dist[i] > lim) own[i] = 0;
    return { own, dist };
  }

  /* ---------------- connected components (8-conn) ---------------- */
  function components(mask, w, h) {
    const lab = new Int32Array(w * h); const parent = [0];
    const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); };
    let nl = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!mask[i]) continue;
      const nb = [];
      if (x > 0 && lab[i - 1]) nb.push(lab[i - 1]);
      if (y > 0) { if (lab[i - w]) nb.push(lab[i - w]); if (x > 0 && lab[i - w - 1]) nb.push(lab[i - w - 1]); if (x < w - 1 && lab[i - w + 1]) nb.push(lab[i - w + 1]); }
      if (!nb.length) { nl++; parent.push(nl); lab[i] = nl; }
      else { let m = nb[0]; for (const v of nb) m = Math.min(m, v); lab[i] = m; for (const v of nb) uni(m, v); }
    }
    const remap = new Int32Array(nl + 1); let k = 0;
    for (let l = 1; l <= nl; l++) { const r = find(l); if (!remap[r]) remap[r] = ++k; remap[l] = remap[r]; }
    for (let i = 0; i < w * h; i++) if (lab[i]) lab[i] = remap[lab[i]];
    return { lab, n: k };
  }

  function morph(mask, w, h, r, dilate) {
    let cur = mask;
    for (let it = 0; it < r; it++) {
      const out = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let v = cur[i];
        if (dilate) { if (!v) v = (x > 0 && cur[i - 1]) || (x < w - 1 && cur[i + 1]) || (y > 0 && cur[i - w]) || (y < h - 1 && cur[i + w]) ? 1 : 0; }
        else { if (v) v = (x > 0 && !cur[i - 1]) || (x < w - 1 && !cur[i + 1]) || (y > 0 && !cur[i - w]) || (y < h - 1 && !cur[i + w]) ? 0 : 1; }
        out[i] = v;
      }
      cur = out;
    }
    return cur;
  }

  function shapeStats(sum, sy, sx, syy, sxx, sxy) {
    const my = sy / sum, mx = sx / sum;
    const cyy = syy / sum - my * my, cxx = sxx / sum - mx * mx, cxy = sxy / sum - my * mx;
    const tr = cyy + cxx, det = cyy * cxx - cxy * cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = Math.max(1e-6, tr / 2 - disc);
    return { my, mx, elong: Math.sqrt(l1 / l2), major: 4 * Math.sqrt(l1) };
  }

  /*
   * Measure every nucleus: shape, membrane-ring DAB, and vessel-component context.
   * Expensive part; run once per segmentation + ring-width/DAB threshold change.
   */
  CD34Cell.measure = function (seg, deconv, p) {
    const { labels, n, w, h } = seg, N = w * h;
    const { dab, bright } = deconv;
    // shape moments
    const S = new Float64Array((n + 1) * 6), hemSum = new Float64Array(n + 1), dabIn = new Float64Array(n + 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const l = labels[y * w + x]; if (!l) continue;
      const o = l * 6; S[o]++; S[o + 1] += y; S[o + 2] += x; S[o + 3] += y * y; S[o + 4] += x * x; S[o + 5] += x * y;
      hemSum[l] += deconv.hem[y * w + x]; dabIn[l] += dab[y * w + x];
    }
    const cells = new Array(n + 1);
    const areaList = [];
    for (let l = 1; l <= n; l++) {
      const o = l * 6; const a = S[o];
      if (!a) { cells[l] = null; continue; }
      const st = shapeStats(a, S[o + 1], S[o + 2], S[o + 3], S[o + 4], S[o + 5]);
      cells[l] = { id: l, area: a, cy: st.my, cx: st.mx, elong: st.elong, major: st.major, hem: hemSum[l] / a, dabNuc: dabIn[l] / a, prob: seg.probs[l] };
      areaList.push(a);
    }
    areaList.sort((a, b) => a - b);
    const medArea = areaList.length ? areaList[areaList.length >> 1] : 50;
    const medRadius = Math.sqrt(medArea / Math.PI);
    const ringW = p.ringAuto ? Math.max(2, Math.round(medRadius * 0.45)) : p.ringWidth;

    // DAB mask and vessel components
    const dmask = new Uint8Array(N);
    for (let i = 0; i < N; i++) dmask[i] = dab[i] >= p.dabThresh && bright[i] < 245 ? 1 : 0;
    const vesselPix = new Uint8Array(N);
    let vesselComps = 0;
    if (p.vesselAuto) {
      const closed = morph(morph(dmask, w, h, 2, true), w, h, 2, false);
      const cc = components(closed, w, h);
      const M = new Float64Array((cc.n + 1) * 6), bb = new Int32Array((cc.n + 1) * 4).fill(-1);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const l = cc.lab[y * w + x]; if (!l) continue;
        const o = l * 6; M[o]++; M[o + 1] += y; M[o + 2] += x; M[o + 3] += y * y; M[o + 4] += x * x; M[o + 5] += x * y;
        const b = l * 4; if (bb[b] < 0) { bb[b] = y; bb[b + 1] = y; bb[b + 2] = x; bb[b + 3] = x; } else { if (y > bb[b + 1]) bb[b + 1] = y; if (x < bb[b + 2]) bb[b + 2] = x; if (x > bb[b + 3]) bb[b + 3] = x; }
      }
      const isV = new Uint8Array(cc.n + 1);
      for (let l = 1; l <= cc.n; l++) {
        const o = l * 6, a = M[o]; if (a < p.vesselMinSize * medArea) continue;
        const st = shapeStats(a, M[o + 1], M[o + 2], M[o + 3], M[o + 4], M[o + 5]);
        const b = l * 4, fill = a / ((bb[b + 1] - bb[b] + 1) * (bb[b + 3] - bb[b + 2] + 1));
        // elongated streak (sinusoid / capillary in length) or ring/branching (low fill: lumen-containing vessel)
        if (st.elong >= p.vesselElong || fill < 0.28) { isV[l] = 1; vesselComps++; }
      }
      for (let i = 0; i < N; i++) if (isV[cc.lab[i]]) vesselPix[i] = 1;
    }

    // DAB-obscured cells: cell-sized DAB blobs with no detected nucleus (hematoxylin hidden under DAB)
    const lab2 = labels.slice(); let nTot = n;
    const rescued = [];
    if (p.rescue) {
      const rm0 = ringMap(labels, w, h, ringW + 1);
      const bm = new Uint8Array(N);
      for (let i = 0; i < N; i++) bm[i] = dmask[i] && !rm0.own[i] && !vesselPix[i] ? 1 : 0;
      const open = morph(morph(bm, w, h, 1, false), w, h, 1, true);
      const cc = components(open, w, h);
      const vNear = p.vesselAuto ? morph(vesselPix, w, h, 6, true) : new Uint8Array(N);
      const M = new Float64Array((cc.n + 1) * 6), bb = new Int32Array((cc.n + 1) * 4).fill(-1), dsum = new Float64Array(cc.n + 1), nearV = new Float64Array(cc.n + 1);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, l = cc.lab[i]; if (!l) continue;
        const o = l * 6; M[o]++; M[o + 1] += y; M[o + 2] += x; M[o + 3] += y * y; M[o + 4] += x * x; M[o + 5] += x * y;
        dsum[l] += dab[i]; if (vNear[i]) nearV[l]++;
        const q = l * 4; if (bb[q] < 0) { bb[q] = y; bb[q + 1] = y; bb[q + 2] = x; bb[q + 3] = x; } else { if (y > bb[q + 1]) bb[q + 1] = y; if (x < bb[q + 2]) bb[q + 2] = x; if (x > bb[q + 3]) bb[q + 3] = x; }
      }
      const idmap = new Int32Array(cc.n + 1);
      for (let k = 1; k <= cc.n; k++) {
        const o = k * 6, A = M[o];
        // a DAB-obscured cell is a compact, cell-sized, strongly stained blob that is not part of a vessel wall
        if (A < 0.8 * medArea || A > 4 * medArea) continue;
        const st = shapeStats(A, M[o + 1], M[o + 2], M[o + 3], M[o + 4], M[o + 5]);
        const q = k * 4, fill = A / ((bb[q + 1] - bb[q] + 1) * (bb[q + 3] - bb[q + 2] + 1));
        if (st.elong > 2.2 || fill < 0.55) continue;            // fragments, strands, irregular blobs
        if (nearV[k] / A > 0.05) continue;                      // touches / lies on a vessel wall
        if (dsum[k] / A < 1.5 * p.dabThresh) continue;          // not strongly stained
        idmap[k] = ++nTot; rescued.push({ id: nTot, est: Math.max(1, Math.round(A / (1.6 * medArea))) });
      }
      for (let i = 0; i < N; i++) { const k = cc.lab[i]; if (k && idmap[k]) lab2[i] = idmap[k]; }
      if (rescued.length) {
        const acc = new Float64Array((nTot + 1) * 6);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const l = lab2[y * w + x]; if (l > n) { const o = l * 6; acc[o]++; acc[o + 1] += y; acc[o + 2] += x; acc[o + 3] += y * y; acc[o + 4] += x * x; acc[o + 5] += x * y; } }
        for (const r of rescued) {
          const o = r.id * 6, st = shapeStats(acc[o], acc[o + 1], acc[o + 2], acc[o + 3], acc[o + 4], acc[o + 5]);
          cells[r.id] = { id: r.id, area: acc[o], cy: st.my, cx: st.mx, elong: st.elong, major: st.major, hem: 0, dabNuc: 1, prob: 0, rescued: true, est: r.est,
            ringN: 0, ringFrac: 1, ringDab: 0, vesselFrac: 0, ringFracNV: 1, coverage: 1, nucInVessel: 0 };
        }
      }
    }

    // ring statistics: outer band (Voronoi-limited, ringW px) + 2 px inner nuclear rim (membrane overlying the edge)
    const rm = ringMap(labels, w, h, ringW);
    const SEC = 16;
    const rN = new Float64Array(n + 1), rPos = new Float64Array(n + 1), rDab = new Float64Array(n + 1), rVes = new Float64Array(n + 1), rPosNV = new Float64Array(n + 1), rNV = new Float64Array(n + 1);
    const secT = new Uint16Array((n + 1) * SEC), secP = new Uint16Array((n + 1) * SEC);
    const rim = new Uint8Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, l = labels[i]; if (!l) continue;
      for (let dy = -2; dy <= 2 && !rim[i]; dy++) for (let dx = -2; dx <= 2; dx++) {
        if (Math.abs(dy) + Math.abs(dx) > 2) continue;
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || xx < 0 || yy >= h || xx >= w || labels[yy * w + xx] !== l) { rim[i] = 1; break; }
      }
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const l = labels[i] ? (rim[i] ? labels[i] : 0) : rm.own[i];
      if (!l || !cells[l]) continue;
      if (bright[i] >= 238) continue; // empty fat / background is not membrane
      rN[l]++; rDab[l] += dab[i];
      const pos = dab[i] >= p.dabThresh;
      if (pos) rPos[l]++;
      if (vesselPix[i]) { rVes[l]++; } else {
        rNV[l]++; if (pos) rPosNV[l]++;
        const c = cells[l];
        let a = Math.atan2(y - c.cy, x - c.cx); if (a < 0) a += 2 * Math.PI;
        const s = Math.min(SEC - 1, Math.floor(a / (2 * Math.PI) * SEC));
        secT[l * SEC + s]++; if (pos) secP[l * SEC + s]++;
      }
    }
    for (let l = 1; l <= n; l++) {
      const c = cells[l]; if (!c) continue;
      c.ringN = rN[l]; c.ringFrac = rN[l] ? rPos[l] / rN[l] : 0; c.ringDab = rN[l] ? rDab[l] / rN[l] : 0;
      c.vesselFrac = rN[l] ? rVes[l] / rN[l] : 0;
      c.ringFracNV = rNV[l] ? rPosNV[l] / rNV[l] : 0; // ring positivity after removing vessel pixels
      let st = 0, sp = 0;
      for (let s = 0; s < SEC; s++) { const t = secT[l * SEC + s]; if (t) { st++; if (secP[l * SEC + s] / t >= 0.4) sp++; } }
      c.coverage = st ? sp / st : 0; // circumferential coverage of the membrane ring (non-vessel part)
      c.nucInVessel = 0;
    }
    // nuclei sitting on vessel components
    if (p.vesselAuto) {
      const cnt = new Float64Array(n + 1);
      for (let i = 0; i < N; i++) if (labels[i] && vesselPix[i]) cnt[labels[i]]++;
      for (let l = 1; l <= n; l++) if (cells[l]) cells[l].nucInVessel = cnt[l] / cells[l].area;
    }
    return { cells, n: nTot, nNuclei: n, labels: lab2, medArea, medRadius, ringW, vesselPix, vesselComps, ringOwner: rm.own, rescuedCount: rescued.length };
  };

  /*
   * Classify (cheap; rerun on slider change).
   * class: 'pos' | 'neg' | 'vessel'
   */
  CD34Cell.classify = function (meas, p) {
    for (let l = 1; l <= meas.n; l++) {
      const c = meas.cells[l]; if (!c) continue;
      let cls;
      const onVessel = p.vesselAuto && (c.vesselFrac >= 0.4 || c.nucInVessel >= 0.3);
      if (onVessel && c.elong >= p.endoElong) cls = 'vessel';
      else {
        // membrane-ring rule; if the ring touches a vessel, judge it on its non-vessel part only
        const frac = p.vesselAuto && c.vesselFrac > 0 ? c.ringFracNV : c.ringFrac;
        cls = (c.rescued || (frac >= p.ringFrac && c.coverage >= p.ringCoverage)) ? 'pos' : 'neg';
      }
      c.auto = cls;
    }
  };

  // shared helpers for the other cell-based tools (js/ihc_cellmodel.js, js/megakaryocyte_cellmodel.js)
  CD34Cell._ringMap = ringMap; CD34Cell._components = components; CD34Cell._morph = morph;
  CD34Cell._shapeStats = shapeStats; CD34Cell._rasterSpans = rasterSpans; CD34Cell._polyOf = polyOf;

  if (typeof module !== 'undefined' && module.exports) module.exports = CD34Cell;
  else root.CD34Cell = CD34Cell;
})(typeof self !== 'undefined' ? self : this);
