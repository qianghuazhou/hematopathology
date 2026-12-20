/* Image assist for megakaryocyte_morphology_classifier.html. Uses window.MKCell (js/megakaryocyte_cellmodel.js).
 * Detects megakaryocytes on an H&E marrow image, measures them and suggests values for the structured fields.
 * Suggestions are applied only when the user presses "Apply suggestions"; the classifier itself is unchanged. */
'use strict';
(function () {
  const g = id => document.getElementById(id);
  const cv = g('mkCanvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  let img = new Image(), loaded = false, det = null, overrides = {}, added = [], sum = null, imode = 'toggle';
  const FIELD_LABEL = { mkcount: 'Megakaryocyte number', size: 'Size', distribution: 'Distribution / clustering', nuclei: 'Nuclear morphology', hyperchrom: 'Hyperchromatic atypia', seplobes: 'Separated nuclear lobes' };
  const VAL_LABEL = { yes: 'Present', no: 'Absent' };

  g('mkUpload').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return; const rd = new FileReader();
    rd.onload = ev => { img.onload = () => { let w = img.width, h = img.height, max = 2000; if (Math.max(w, h) > max) { const s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); } cv.width = w; cv.height = h; loaded = true; mkDetect(); }; img.src = ev.target.result; };
    rd.readAsDataURL(f);
  });
  window.mkLoadImage = (im) => { img = im; cv.width = im.width; cv.height = im.height; loaded = true; mkDetect(); };

  function opts() { const u = +g('mkUm').value; return { umPerPx: u > 0 ? u : 0, sensitivity: +g('mkSens').value, minNucUm2: +g('mkMinNuc').value }; }
  function sumOpts() { return { hpfMm2: +g('mkHpf').value, normalLo: +g('mkLo').value, normalHi: +g('mkHi').value }; }
  window.mkDetect = function () {
    if (!loaded) return; g('mkStatus').textContent = 'Detecting megakaryocytes…';
    setTimeout(() => {
      try {
        const oc = document.createElement('canvas'); oc.width = cv.width; oc.height = cv.height; const c = oc.getContext('2d', { willReadFrequently: true }); c.drawImage(img, 0, 0, oc.width, oc.height);
        const rgba = c.getImageData(0, 0, oc.width, oc.height).data, t0 = performance.now();
        det = MKCell.detect(rgba, oc.width, oc.height, opts()); overrides = {}; added = [];
        g('mkStatus').textContent = `Done in ${((performance.now() - t0) / 1000).toFixed(1)} s · scale ${det.umPerPx.toFixed(3)} µm/px (${+g('mkUm').value > 0 ? 'set by you' : 'estimated from ordinary nuclei, median ' + det.medNucDiamUm.toFixed(1) + ' µm'}) · tissue area ${(det.tissueAreaUm2 / 1e6).toFixed(3)} mm²`;
        mkUpdate();
      } catch (err) { console.error(err); g('mkStatus').textContent = 'Error: ' + (err && err.message || err); }
    }, 20);
  };
  function accepted() { if (!det) return []; return det.mks.filter(m => (overrides[m.id] || m.auto) === 'mk'); }
  window.mkUpdate = function () {
    if (!det) { draw(); return; }
    const acc = accepted();
    sum = MKCell.summarize(det, acc, sumOpts());
    const nTot = acc.length + added.length, perHpf = sum.mm2 ? nTot / sum.mm2 * (+g('mkHpf').value) : 0;
    // added (manual) megakaryocytes count toward number only
    if (added.length) { const p = sumOpts(); sum.suggestions.mkcount = perHpf < p.normalLo ? 'decreased' : perHpf <= p.normalHi ? 'normal' : perHpf <= 2 * p.normalHi ? 'increased' : 'markedly increased'; }
    const s = sum.suggestions;
    g('mkMetrics').innerHTML = `<b>${nTot}</b> megakaryocytes${added.length ? ` (${added.length} added by hand)` : ''} in ${sum.mm2.toFixed(3)} mm² of marrow (${(nTot / Math.max(1e-9, sum.mm2)).toFixed(0)}/mm², about <b>${perHpf.toFixed(1)}</b> per high-power field)` +
      (acc.length ? ` · median nuclear diameter ${sum.medNucDiamUm.toFixed(1)} µm (cell about ${sum.medCellDiamUm.toFixed(0)} µm) · small ${sum.nSmall}, large ${sum.nLarge} · largest group ${sum.maxLoose} (touching ${sum.maxTight}) · hyperchromatic ${sum.nHyperchrom} · separated lobes ${sum.nSep}` : '');
    g('mkSuggest').innerHTML = Object.keys(FIELD_LABEL).filter(k => s[k]).map(k => `<tr><td>${FIELD_LABEL[k]}</td><td><b>${VAL_LABEL[s[k]] || s[k]}</b></td><td>${g(k).value ? (g(k).options[g(k).selectedIndex].text) : 'Not specified'}</td></tr>`).join('') || '<tr><td colspan="3">At least 3 megakaryocytes are needed for size, clustering and nuclear suggestions.</td></tr>';
    draw();
  };
  window.mkApply = function () {
    if (!sum) return; for (const [k, v] of Object.entries(sum.suggestions)) { const sel = g(k); if (!sel) continue; const opt = [...sel.options].find(o => (o.value || o.text) === v || o.text === v); if (opt) sel.value = opt.value || opt.text; }
    mkUpdate(); g('mkStatus').textContent = 'Suggestions applied to the structured fields. Review them before classifying.';
  };
  window.mkAddText = function () {
    if (!sum) return; const acc = accepted(), nTot = acc.length + added.length, perHpf = sum.mm2 ? nTot / sum.mm2 * (+g('mkHpf').value) : 0;
    const txt = `Image-assisted count: ${nTot} megakaryocytes in ${sum.mm2.toFixed(2)} mm² (about ${perHpf.toFixed(1)} per high-power field)` + (acc.length ? `; median nuclear diameter ${sum.medNucDiamUm.toFixed(0)} µm; largest group ${sum.maxLoose}.` : '.');
    const ta = g('freeText'); ta.value = (ta.value.trim() ? ta.value.trim() + ' ' : '') + txt;
  };
  window.mkSetMode = function (m) { imode = m; g('mkModeToggle').classList.toggle('secondary', m !== 'toggle'); g('mkModeAdd').classList.toggle('secondary', m !== 'add'); };
  window.mkClear = function () { overrides = {}; added = []; mkUpdate(); };

  function pt(e) { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * cv.width / r.width, y: (e.clientY - r.top) * cv.height / r.height }; }
  function nearest(p) { if (!det) return null; let b = null, bd = Infinity; for (const m of det.mks) { const d = Math.hypot(m.cx - p.x, m.cy - p.y); if (d < bd) { bd = d; b = m; } } return b && bd <= Math.max(20, b.cellDiamPx / 2) ? b : null; }
  cv.addEventListener('click', e => {
    if (!det) return; const p = pt(e);
    if (imode === 'add') { const i = added.findIndex(a => Math.hypot(a.x - p.x, a.y - p.y) < 15); if (i >= 0) added.splice(i, 1); else added.push({ x: p.x, y: p.y }); mkUpdate(); return; }
    const m = nearest(p); if (!m) return; const cur = overrides[m.id] || m.auto; const nx = cur === 'mk' ? 'reject' : 'mk';
    if (nx === m.auto) delete overrides[m.id]; else overrides[m.id] = nx; mkUpdate();
  });
  cv.addEventListener('mousemove', e => {
    const m = nearest(pt(e)); if (!m) { g('mkHover').innerHTML = '&nbsp;'; return; }
    g('mkHover').textContent = `#${m.id} ${(overrides[m.id] || m.auto) === 'mk' ? 'counted' : 'not counted'}${overrides[m.id] ? ' (manual)' : ''} · nucleus ${m.nucDiamUm.toFixed(1)} µm · cell about ${m.cellDiamUm.toFixed(0)} µm · nuclear pieces ${m.lobes} · solidity ${m.solidity.toFixed(2)} · haematoxylin ${m.hyper.toFixed(2)}× ordinary nuclei · surrounding cytoplasm ${(m.cleanFrac * 100).toFixed(0)}% nucleus-free`;
  });
  function draw() {
    cx.clearRect(0, 0, cv.width, cv.height); if (!loaded) return; cx.drawImage(img, 0, 0, cv.width, cv.height); if (!det) return;
    for (const m of det.mks) {
      const on = (overrides[m.id] || m.auto) === 'mk';
      cx.save(); cx.lineWidth = on ? 3 : 2; cx.strokeStyle = on ? '#16a34a' : '#9ca3af'; if (!on) cx.setLineDash([6, 4]);
      cx.beginPath(); cx.arc(m.cx, m.cy, m.cellDiamPx / 2, 0, Math.PI * 2); cx.stroke();
      if (on && m.hull && m.hull.length > 2) { cx.strokeStyle = '#7c3aed'; cx.lineWidth = 1.5; cx.setLineDash([]); cx.beginPath(); m.hull.forEach((q, i) => i ? cx.lineTo(q[0], q[1]) : cx.moveTo(q[0], q[1])); cx.closePath(); cx.stroke(); }
      cx.fillStyle = '#111'; cx.font = 'bold 13px Arial'; cx.fillText('#' + m.id, m.cx + m.cellDiamPx / 2 + 3, m.cy); cx.restore();
    }
    for (const a of added) { cx.save(); cx.strokeStyle = '#2563eb'; cx.lineWidth = 3; cx.beginPath(); cx.arc(a.x, a.y, 14, 0, Math.PI * 2); cx.stroke(); cx.restore(); }
  }
})();
