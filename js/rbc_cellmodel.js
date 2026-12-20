/*
 * Red cell segmentation and schistocyte candidate classification for peripheral blood smear images.
 *
 * Pipeline: green-channel Otsu foreground → central-pallor hole filling → white cell / platelet
 * detection (purple nuclear signal) → distance transform → seed merging by saddle (neck) test →
 * marker-controlled watershed → per-cell shape features (relative area, circularity, solidity,
 * sharp corners, straight edges, concavity depth, central pallor) → rule-based class.
 *
 * Classes follow the ICSH schistocyte recommendations (Zini G, et al. Int J Lab Hematol 2012;34:107-16;
 * update Int J Lab Hematol 2021;43:1264-71): schistocytes are smaller than intact red cells and include
 * fragments with sharp angles and straight borders, helmet cells, small triangular cells and keratocytes
 * (horn cells); microspherocytes are counted only when other schistocyte forms are present.
 *
 * Works in the browser (window.RBCCell) and in Node (module.exports). Pure JavaScript, no dependencies.
 * Research / decision-support only. Not a validated diagnostic device.
 */
(function (root) {
  'use strict';
  const RBC = {};

  function otsu(hist, total) {
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue; const wF = total - wB; if (!wF) break;
      sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF);
      if (v > best) { best = v; thr = t; }
    }
    return thr;
  }

  // 4-connected components of mask==val; returns {lab, n, area[], touch[] (touches border)}
  function comps(mask, w, h, val) {
    const lab = new Int32Array(w * h), area = [0], touch = [0]; let n = 0;
    const st = new Int32Array(w * h);
    for (let s = 0; s < w * h; s++) {
      if (mask[s] !== val || lab[s]) continue;
      n++; let top = 0, a = 0, t = 0; st[top++] = s; lab[s] = n;
      while (top) {
        const i = st[--top]; a++; const x = i % w, y = (i - x) / w;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) t = 1;
        if (x > 0 && mask[i - 1] === val && !lab[i - 1]) { lab[i - 1] = n; st[top++] = i - 1; }
        if (x < w - 1 && mask[i + 1] === val && !lab[i + 1]) { lab[i + 1] = n; st[top++] = i + 1; }
        if (y > 0 && mask[i - w] === val && !lab[i - w]) { lab[i - w] = n; st[top++] = i - w; }
        if (y < h - 1 && mask[i + w] === val && !lab[i + w]) { lab[i + w] = n; st[top++] = i + w; }
      }
      area.push(a); touch.push(t);
    }
    return { lab, n, area, touch };
  }

  // chamfer 3-4 distance to background, returned in pixel units
  function distance(mask, w, h) {
    const INF = 1 << 28, d = new Int32Array(w * h);
    for (let i = 0; i < w * h; i++) d[i] = mask[i] ? INF : 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!d[i]) continue; let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 3); else v = Math.min(v, 3);
      if (y > 0) { v = Math.min(v, d[i - w] + 3); if (x > 0) v = Math.min(v, d[i - w - 1] + 4); if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4); } else v = Math.min(v, 3);
      d[i] = v;
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x; if (!d[i]) continue; let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 3); else v = Math.min(v, 3);
      if (y < h - 1) { v = Math.min(v, d[i + w] + 3); if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4); if (x > 0) v = Math.min(v, d[i + w - 1] + 4); } else v = Math.min(v, 3);
      d[i] = v;
    }
    const f = new Float32Array(w * h); for (let i = 0; i < w * h; i++) f[i] = d[i] / 3; return f;
  }

  /*
   * Segment red cells.
   * opts: { sensitivity (-30..30, shifts the Otsu threshold), diameter (expected RBC diameter px, 0 = auto),
   *         splitTouching (bool, default true) }
   */
  RBC.segment = function (rgba, w, h, opts = {}) {
    const N = w * h;
    const G = new Uint8Array(N), hist = new Uint32Array(256), purple = new Uint8Array(N);
    for (let i = 0; i < N; i++) { const g = rgba[i * 4 + 1]; G[i] = g; hist[g]++; }
    const thr = Math.max(10, Math.min(250, otsu(hist, N) + (opts.sensitivity || 0)));
    // background level: median of pixels above threshold
    let acc = 0, bgTot = 0; for (let v = thr + 1; v < 256; v++) bgTot += hist[v];
    let bgG = 230; for (let v = thr + 1; v < 256; v++) { acc += hist[v]; if (acc >= bgTot / 2) { bgG = v; break; } }
    const fg = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const R = rgba[i * 4], Gv = G[i], B = rgba[i * 4 + 2];
      if (Gv <= thr) fg[i] = 1;
      // purple nuclear / platelet signal: blue above red and clearly darker than background
      if (B > R + 12 && Gv < bgG - 50) purple[i] = 1;
    }
    // expected diameter from components (rings count as their bounding size)
    const c0 = comps(fg, w, h, 1);
    let D = opts.diameter || 0;
    if (!D) {
      const bb = new Int32Array((c0.n + 1) * 4).fill(-1);
      for (let i = 0; i < N; i++) { const l = c0.lab[i]; if (!l) continue; const x = i % w, y = (i - x) / w, b = l * 4; if (bb[b] < 0) { bb[b] = x; bb[b + 1] = x; bb[b + 2] = y; bb[b + 3] = y; } else { if (x < bb[b]) bb[b] = x; if (x > bb[b + 1]) bb[b + 1] = x; if (y < bb[b + 2]) bb[b + 2] = y; if (y > bb[b + 3]) bb[b + 3] = y; } }
      const ds = [];
      for (let l = 1; l <= c0.n; l++) { if (c0.touch[l] || c0.area[l] < 30) continue; const bw = bb[l * 4 + 1] - bb[l * 4] + 1, bh = bb[l * 4 + 3] - bb[l * 4 + 2] + 1; if (Math.max(bw, bh) / Math.min(bw, bh) < 1.25) ds.push((bw + bh) / 2); }
      ds.sort((a, b) => a - b); D = ds.length ? ds[ds.length >> 1] : 30;
    }
    const R0 = D / 2;
    // fill central pallor: background holes not touching the border and smaller than a cell
    const cb = comps(fg, w, h, 0), maxHole = Math.PI * (0.48 * D) * (0.48 * D);
    for (let i = 0; i < N; i++) { const l = cb.lab[i]; if (l && !cb.touch[l] && cb.area[l] < maxHole) fg[i] = 1; }
    // pallor map (pixels that were background before filling)
    const pallor = new Uint8Array(N); for (let i = 0; i < N; i++) { const l = cb.lab[i]; if (l && !cb.touch[l] && cb.area[l] < maxHole) pallor[i] = 1; }
    // light opening to remove 1-px bridges
    const er = new Uint8Array(N), op = new Uint8Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; er[i] = fg[i] && fg[i - 1] && fg[i + 1] && fg[i - w] && fg[i + w] ? 1 : 0; }
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; op[i] = er[i] || er[i - 1] || er[i + 1] || er[i - w] || er[i + w] ? 1 : 0; }
    const mask = op;
    const dist = distance(mask, w, h);
    // seeds: local maxima of the distance map on a 3x3 neighbourhood, above 0.3 R
    const minPeak = 0.3 * R0, cand = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, v = dist[i]; if (v < minPeak) continue;
      if (v >= dist[i - 1] && v >= dist[i + 1] && v >= dist[i - w] && v >= dist[i + w] && v >= dist[i - w - 1] && v >= dist[i - w + 1] && v >= dist[i + w - 1] && v >= dist[i + w + 1]) cand.push({ x, y, v });
    }
    cand.sort((a, b) => b.v - a.v);
    const seeds = [];
    const split = opts.splitTouching !== false;
    for (const c of cand) {
      let merge = false;
      for (const s of seeds) {
        const dd = Math.hypot(s.x - c.x, s.y - c.y);
        if (dd < 0.5 * R0) { merge = true; break; }
        if (dd > 2.2 * R0) continue;
        if (!split) { if (dd < 1.6 * R0) { merge = true; break; } continue; }
        // saddle test: minimum distance value along the segment between the two peaks
        let mn = Infinity; const steps = Math.ceil(dd);
        for (let k = 0; k <= steps; k++) { const xx = Math.round(s.x + (c.x - s.x) * k / steps), yy = Math.round(s.y + (c.y - s.y) * k / steps); const v = dist[yy * w + xx]; if (v < mn) mn = v; }
        if (mn >= 0.72 * Math.min(s.v, c.v)) { merge = true; break; } // no neck: same cell
      }
      if (!merge) seeds.push(c);
    }
    // a component no bigger than about one cell keeps only its strongest seed (stops open-pallor rings
    // and notched cells from being cut into pieces); small pieces whose peak is below the seed level
    // (thin fragments, platelets) still get one seed
    const cm = comps(mask, w, h, 1), has = new Uint8Array(cm.n + 1), bestI = new Int32Array(cm.n + 1).fill(-1);
    const oneCell = 1.35 * Math.PI * R0 * R0;
    const kept = [];
    for (const sd of seeds) { const l = cm.lab[sd.y * w + sd.x]; if (cm.area[l] < oneCell && has[l]) continue; has[l] = 1; kept.push(sd); }
    seeds.length = 0; seeds.push(...kept);
    for (let i = 0; i < N; i++) { const l = cm.lab[i]; if (!l || has[l]) continue; if (bestI[l] < 0 || dist[i] > dist[bestI[l]]) bestI[l] = i; }
    const minArea = Math.max(6, 0.01 * Math.PI * R0 * R0);
    for (let l = 1; l <= cm.n; l++) if (!has[l] && bestI[l] >= 0 && cm.area[l] >= minArea) { const i = bestI[l], x = i % w; seeds.push({ x, y: (i - x) / w, v: dist[i] }); }
    // marker-controlled watershed on -distance (bucket queue)
    const labels = new Int32Array(N), Q = 4096, buckets = Array.from({ length: Q }, () => []);
    const key = v => Math.max(0, Q - 1 - Math.min(Q - 1, Math.round(v * 8)));
    seeds.forEach((s, k) => { const i = s.y * w + s.x; labels[i] = k + 1; buckets[key(dist[i])].push(i); });
    for (let b = 0; b < Q; b++) {
      const bk = buckets[b];
      while (bk.length) {
        const i = bk.pop(), l = labels[i], x = i % w;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w];
        for (const j of nb) {
          if (j < 0 || j >= N || !mask[j] || labels[j]) continue;
          labels[j] = l; const kb = Math.max(b, key(dist[j])); buckets[kb].push(j);
        }
      }
    }
    return { labels, n: seeds.length, w, h, D, thr, bgG, purple, pallor, G };
  };

  /* ---------- contour & shape ---------- */
  // Moore-neighbour boundary tracing of label l starting at its first pixel (raster order)
  function trace(labels, w, h, l, start) {
    const dx = [1, 1, 0, -1, -1, -1, 0, 1], dy = [0, 1, 1, 1, 0, -1, -1, -1];
    const pts = []; let cx = start % w, cy = (start - cx) / w; const sx = cx, sy = cy;
    let dir = 7, guard = 0;
    const inL = (x, y) => x >= 0 && y >= 0 && x < w && y < h && labels[y * w + x] === l;
    do {
      pts.push([cx, cy]);
      let found = false;
      for (let k = 0; k < 8; k++) {
        const d = (dir + 6 + k) % 8, nx = cx + dx[d], ny = cy + dy[d];
        if (inL(nx, ny)) { cx = nx; cy = ny; dir = d; found = true; break; }
      }
      if (!found) break;
      if (++guard > 20000) break;
    } while (!(cx === sx && cy === sy));
    return pts;
  }
  function resample(pts, M) {
    const n = pts.length; if (n < 3) return pts.slice();
    const cum = [0]; for (let i = 1; i <= n; i++) { const a = pts[i - 1], b = pts[i % n]; cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
    const L = cum[n], out = []; let j = 0;
    for (let k = 0; k < M; k++) {
      const t = k * L / M; while (cum[j + 1] < t) j++;
      const a = pts[j], b = pts[(j + 1) % n], f = (t - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]);
      out.push([a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
    }
    return { pts: out, length: L };
  }
  function hull(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    up.pop(); lo.pop(); return lo.concat(up);
  }
  function polyArea(p) { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += q[0] * r[1] - r[0] * q[1]; } return Math.abs(a) / 2; }
  function segDist(p, a, b) { const vx = b[0] - a[0], vy = b[1] - a[1], L = vx * vx + vy * vy; let t = L ? ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / L : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy); }

  /*
   * Measure each segmented cell.
   */
  RBC.measure = function (seg, rgba) {
    const { labels, n, w, h, purple, pallor, G, bgG } = seg, N = w * h;
    const area = new Float64Array(n + 1), sx = new Float64Array(n + 1), sy = new Float64Array(n + 1), first = new Int32Array(n + 1).fill(-1);
    const pur = new Float64Array(n + 1), pal = new Float64Array(n + 1), dens = new Float64Array(n + 1), touch = new Uint8Array(n + 1);
    const S = new Float64Array((n + 1) * 3);
    for (let i = 0; i < N; i++) {
      const l = labels[i]; if (!l) continue; const x = i % w, y = (i - x) / w;
      if (first[l] < 0) first[l] = i;
      area[l]++; sx[l] += x; sy[l] += y; S[l * 3] += x * x; S[l * 3 + 1] += y * y; S[l * 3 + 2] += x * y;
      if (purple[i]) pur[l]++; if (pallor[i] || G[i] > bgG - 25) pal[l]++; dens[l] += bgG - G[i];
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touch[l] = 1;
    }
    const cells = [null];
    for (let l = 1; l <= n; l++) {
      const a = area[l]; if (!a) { cells.push(null); continue; }
      const mx = sx[l] / a, my = sy[l] / a;
      const cxx = S[l * 3] / a - mx * mx, cyy = S[l * 3 + 1] / a - my * my, cxy = S[l * 3 + 2] / a - mx * my;
      const tr = cxx + cyy, det = cxx * cyy - cxy * cxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
      const elong = Math.sqrt((tr / 2 + disc) / Math.max(1e-6, tr / 2 - disc));
      const raw = trace(labels, w, h, l, first[l]);
      const c = { id: l, area: a, cx: mx, cy: my, elong, purpleFrac: pur[l] / a, pallorFrac: pal[l] / a, density: dens[l] / a, edge: !!touch[l] };
      if (raw.length < 8) { Object.assign(c, { contour: raw, perimeter: raw.length, circ: 0, solidity: 1, corners: 0, straight: 0, depth: 0, hullArea: a }); cells.push(c); continue; }
      const M = 64, rs = resample(raw, M), P = rs.pts;
      const hp = hull(raw), hA = Math.max(a, polyArea(hp));
      c.contour = P; c.perimeter = rs.length;
      c.circ = Math.min(1.2, 4 * Math.PI * a / (rs.length * rs.length));
      c.solidity = a / hA; c.hullArea = hA;
      // orientation of the resampled contour
      const orient = Math.sign(P.reduce((s, q, i) => { const r = P[(i + 1) % M]; return s + (q[0] * r[1] - r[0] * q[1]); }, 0)) || 1;
      const k = 6, ang = new Float64Array(M), convex = new Uint8Array(M);
      for (let i = 0; i < M; i++) {
        const p0 = P[(i - k + M) % M], p1 = P[i], p2 = P[(i + k) % M];
        const ax = p0[0] - p1[0], ay = p0[1] - p1[1], bx = p2[0] - p1[0], by = p2[1] - p1[1];
        ang[i] = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) + 1e-9)))) * 180 / Math.PI;
        const cr = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0]);
        convex[i] = Math.sign(cr) === orient ? 1 : 0;
      }
      // sharp convex corners (non-maximum suppressed)
      let corners = 0;
      for (let i = 0; i < M; i++) {
        if (!convex[i] || ang[i] > 118) continue;
        let isMin = true; for (let j = 1; j <= k; j++) { if (ang[(i + j) % M] < ang[i] || ang[(i - j + M) % M] < ang[i]) { isMin = false; break; } }
        if (isMin) corners++;
      }
      // longest straight run (angles close to 180°)
      let best = 0, run = 0;
      for (let t = 0; t < 2 * M; t++) { if (ang[t % M] >= 166) { run++; if (run > best) best = run; } else run = 0; }
      c.straight = Math.min(M, best) * rs.length / M;
      // concavity depth: max distance from the contour to the convex hull
      let depth = 0;
      for (const q of P) { let md = Infinity; for (let i = 0; i < hp.length; i++) { const dd = segDist(q, hp[i], hp[(i + 1) % hp.length]); if (dd < md) md = dd; } if (md > depth) depth = md; }
      c.depth = depth; c.corners = corners;
      cells.push(c);
    }
    // reference size: median area of intact round cells
    // sizes use the convex envelope (hull area), so an open central pallor does not make a cell look small
    const ref = cells.filter(c => c && !c.edge && c.purpleFrac < 0.1 && c.solidity > 0.93 && c.circ > 0.8).map(c => c.hullArea).sort((a, b) => a - b);
    const all = cells.filter(c => c && !c.edge).map(c => c.hullArea).sort((a, b) => a - b);
    const medArea = ref.length >= 5 ? ref[ref.length >> 1] : all.length ? all[all.length >> 1] : 1;
    const medDiam = 2 * Math.sqrt(medArea / Math.PI);
    // re-join a red cell that thresholding broke into pieces (pale rim / open central pallor):
    // two or more small pieces close together whose joint outline is round and one cell in size
    if (!seg._joined) {
      const small = cells.filter(c => c && !c.edge && c.purpleFrac < 0.2 && c.hullArea / medArea < 0.45 && c.contour && c.contour.length >= 3 && !(c.circ > 0.82 && c.solidity > 0.92 && c.hullArea / medArea >= 0.25)); // not round microspherocyte-sized cells
      const par = new Map(small.map(c => [c.id, c.id]));
      const f = x => { while (par.get(x) !== x) x = par.get(x); return x; };
      for (let i = 0; i < small.length; i++) for (let j = i + 1; j < small.length; j++) if (Math.hypot(small[i].cx - small[j].cx, small[i].cy - small[j].cy) < 0.7 * medDiam) par.set(f(small[i].id), f(small[j].id));
      const groups = new Map(); for (const c of small) { const r = f(c.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(c); }
      const remap = new Map();
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        const hp = hull([].concat(...g.map(c => c.contour))), hA = polyArea(hp);
        let per = 0; for (let i = 0; i < hp.length; i++) { const q = hp[i], r = hp[(i + 1) % hp.length]; per += Math.hypot(q[0] - r[0], q[1] - r[1]); }
        const rel = hA / medArea, circ = 4 * Math.PI * hA / (per * per);
        if (rel >= 0.6 && rel <= 1.25 && circ > 0.8) for (const c of g) remap.set(c.id, g[0].id);
      }
      if (remap.size) {
        for (let i = 0; i < N; i++) { const l = labels[i]; if (l && remap.has(l)) labels[i] = remap.get(l); }
        seg._joined = remap.size;
        return RBC.measure(seg, rgba);
      }
    }
    return { cells, n, medArea, medDiam, w, h, labels, joined: seg._joined || 0 };
  };

  /*
   * Rule-based class per cell.
   * p: { smallCut (rel. area below which a cell counts as small, default 0.8), cornerAngle (unused here) }
   * c.auto: 'rbc' | 'helmet' | 'triangle' | 'kerato' | 'fragment' | 'micro' | 'uncertain' | 'wbc' | 'plt' | 'edge' | 'clump'
   */
  RBC.SCHISTO = ['helmet', 'triangle', 'kerato', 'fragment'];
  RBC.classify = function (meas, p = {}) {
    const small = p.smallCut ?? 0.8, Dm = meas.medDiam, Rm = Dm / 2;
    for (const c of meas.cells) {
      if (!c) continue;
      const rel = c.hullArea / meas.medArea; c.rel = rel;
      let k;
      if (c.edge) k = 'edge';
      else if (c.purpleFrac > 0.2) k = rel < 0.35 ? 'plt' : 'wbc';
      else if (rel < 0.05) k = 'plt';
      else if (rel < 0.12) k = 'uncertain'; // tiny non-purple piece: debris or minute fragment, review
      else if (rel > 1.9 && c.solidity < 0.9) k = 'clump';
      else {
        const dep = c.depth / Rm;
        if (dep > 0.28 && c.corners >= 2 && rel < 1.05) k = 'kerato';
        else if (rel < small && c.corners >= 3 && c.solidity > 0.85) k = 'triangle';
        else if (rel < small && c.straight >= 0.55 * Dm && c.corners >= 1) k = 'helmet';
        else if (rel < small * 0.94 && (c.solidity < 0.88 || c.circ < 0.72 || c.corners >= 2)) k = 'fragment';
        else if (rel < 0.6 && c.circ > 0.82 && c.solidity > 0.92 && c.pallorFrac < 0.04) k = 'micro';
        else if (rel < small && (c.corners >= 1 || c.solidity < 0.92 || c.straight >= 0.4 * Dm)) k = 'uncertain';
        else k = 'rbc';
      }
      c.auto = k;
    }
  };

  /*
   * Tally from final classes {cls: count}. Microspherocytes enter the numerator only when other
   * schistocyte forms are present (ICSH). Clumps count as round(rel) cells in the denominator.
   */
  RBC.tally = function (list) {
    const k = { rbc: 0, helmet: 0, triangle: 0, kerato: 0, fragment: 0, micro: 0, uncertain: 0, wbc: 0, plt: 0, edge: 0, clump: 0, clumpCells: 0, manualRbc: 0, manualSch: 0 };
    for (const it of list) { k[it.cls] = (k[it.cls] || 0) + 1; if (it.cls === 'clump') k.clumpCells += Math.max(2, Math.round(it.rel || 2)); }
    const forms = k.helmet + k.triangle + k.kerato + k.fragment + k.manualSch;
    const microCounted = forms > 0 ? k.micro : 0;
    const sch = forms + microCounted;
    const denom = k.rbc + k.uncertain + k.clumpCells + k.helmet + k.triangle + k.kerato + k.fragment + k.micro + k.manualRbc + k.manualSch;
    return { ...k, forms, microCounted, sch, denom, pct: denom ? sch / denom * 100 : 0 };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = RBC;
  else root.RBCCell = RBC;
})(typeof self !== 'undefined' ? self : this);
