/* Page logic for schistocyte_counter_v3.html. Uses window.RBCCell (js/rbc_cellmodel.js). */
'use strict';
const $ = id => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
let img = new Image(), loaded = false, mode = 'cycle', manualBracket = '';
let seg = null, meas = null, overrides = {}, marks = [], history = [], fields = [], detTimer = null;
const SCH = new Set(['helmet', 'triangle', 'kerato', 'fragment']);
const NAME = { rbc: 'normal RBC', helmet: 'helmet cell', triangle: 'triangular cell', kerato: 'keratocyte', fragment: 'fragment', micro: 'microspherocyte', uncertain: 'uncertain', wbc: 'white cell', plt: 'platelet', edge: 'cut by image edge', clump: 'overlapping cells', sch: 'schistocyte (manual)', excl: 'excluded (manual)' };
const brackets = ['<0.5%', '0.5–1%', '1–2%', '2–5%', '5–10%', '>10%'];

(function initBrackets() {
  const d = $('bracketButtons'); d.innerHTML = '';
  brackets.forEach(b => { const bt = document.createElement('button'); bt.textContent = b; bt.onclick = () => { manualBracket = manualBracket === b ? '' : b; [...d.children].forEach(x => x.classList.toggle('active', x.textContent === manualBracket)); updateAll(); }; d.appendChild(bt); });
})();

function setMode(m) { mode = m; ['Cycle', 'AddRbc', 'AddSch', 'Erase'].forEach(x => $('mode' + x).classList.remove('active')); $('mode' + { cycle: 'Cycle', addRbc: 'AddRbc', addSch: 'AddSch', erase: 'Erase' }[m]).classList.add('active'); }
function point(e) { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height }; }

$('upload').addEventListener('change', e => {
  const f = e.target.files[0]; if (!f) return; const rd = new FileReader();
  rd.onload = ev => { img.onload = () => loadImage(); img.src = ev.target.result; };
  rd.readAsDataURL(f);
});
function loadImage() {
  let w = img.width, h = img.height, max = 1800; if (Math.max(w, h) > max) { const s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
  canvas.width = w; canvas.height = h; loaded = true; seg = null; meas = null; overrides = {}; marks = []; history = [];
  $('detectBtn').disabled = false; detect();
}

function scheduleDetect() { if (!loaded) return; clearTimeout(detTimer); detTimer = setTimeout(detect, 250); }
function detect() {
  if (!loaded) return; $('status').textContent = 'Detecting cells…';
  setTimeout(() => {
    try {
      const t0 = performance.now();
      const oc = document.createElement('canvas'); oc.width = canvas.width; oc.height = canvas.height; const c = oc.getContext('2d', { willReadFrequently: true }); c.drawImage(img, 0, 0, oc.width, oc.height);
      const rgba = c.getImageData(0, 0, oc.width, oc.height).data;
      seg = RBCCell.segment(rgba, oc.width, oc.height, { sensitivity: +$('sens').value, diameter: +$('diam').value, splitTouching: $('splitChk').checked });
      meas = RBCCell.measure(seg, rgba); overrides = {}; history = [];
      reclassify(false);
      $('status').textContent = `Detected ${meas.cells.filter(x => x).length} objects in ${((performance.now() - t0) / 1000).toFixed(1)} s · median RBC diameter ${meas.medDiam.toFixed(1)} px` + (meas.joined ? ` · ${meas.joined} pale-cell pieces re-joined` : '') + '.';
    } catch (err) { console.error(err); $('status').textContent = 'Detection error: ' + (err && err.message || err); }
  }, 20);
}
function reclassify(keep = true) { if (!meas) { updateAll(); return; } RBCCell.classify(meas, { smallCut: +$('small').value }); if (!keep) overrides = {}; updateAll(); }
function clearDetection() { seg = null; meas = null; overrides = {}; updateAll(); $('status').textContent = 'Detection cleared.'; }

function finalClass(c) { const o = overrides[c.id]; return o || c.auto; }
function cellAt(p) {
  if (!meas) return null; const x = Math.round(p.x), y = Math.round(p.y);
  for (let r = 0; r <= 4; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= meas.w || yy >= meas.h) continue; const l = meas.labels[yy * meas.w + xx]; if (l && meas.cells[l]) return meas.cells[l]; }
  return null;
}
function snapshot() { history.push(JSON.stringify({ overrides, marks })); if (history.length > 80) history.shift(); }
function undoLast() { if (!history.length) return; const s = JSON.parse(history.pop()); overrides = s.overrides; marks = s.marks; updateAll(); }
function clearCorrections() { snapshot(); overrides = {}; marks = []; updateAll(); }

canvas.addEventListener('click', e => {
  if (!loaded) return; const p = point(e);
  if (mode === 'erase') { let bi = -1, bd = Infinity; marks.forEach((m, i) => { const d = Math.hypot(m.x - p.x, m.y - p.y); if (d < bd) { bd = d; bi = i; } }); if (bi >= 0 && bd < 20) { snapshot(); marks.splice(bi, 1); updateAll(); } return; }
  const c = cellAt(p);
  if (mode === 'cycle') {
    if (!c) return; snapshot();
    const cyc = ['sch', 'uncertain', 'rbc', 'excl', null]; const cur = overrides[c.id] || null; const nx = cyc[(cyc.indexOf(cur) + 1) % cyc.length];
    if (nx) overrides[c.id] = nx; else delete overrides[c.id]; updateAll(); hover(p); return;
  }
  snapshot(); marks.push({ x: Math.round(p.x), y: Math.round(p.y), type: mode === 'addSch' ? 'sch' : 'rbc' }); updateAll();
});
canvas.addEventListener('mousemove', e => hover(point(e)));
function hover(p) {
  const c = cellAt(p); if (!c) { $('hoverInfo').innerHTML = '&nbsp;'; return; }
  const k = finalClass(c);
  $('hoverInfo').textContent = `Cell #${c.id}: ${NAME[k] || k}${overrides[c.id] ? ' (manual)' : ''} · size ${(c.rel * 100).toFixed(0)}% of normal · circularity ${c.circ.toFixed(2)} · solidity ${c.solidity.toFixed(2)} · sharp corners ${c.corners} · straight border ${(c.straight / meas.medDiam * 100).toFixed(0)}% of diameter · notch depth ${(c.depth / (meas.medDiam / 2) * 100).toFixed(0)}% of radius`;
}

/* ---------- counting ---------- */
function fieldList() {
  const list = [];
  if (meas) for (const c of meas.cells) {
    if (!c) continue; let k = finalClass(c);
    if (k === 'sch') k = 'manualSch'; else if (k === 'excl') continue;
    list.push({ cls: k, rel: c.rel });
  }
  for (const m of marks) list.push({ cls: m.type === 'sch' ? 'manualSch' : 'manualRbc' });
  return list;
}
function sumFields(arr) { const out = {}; for (const f of arr) for (const [k, v] of Object.entries(f)) if (typeof v === 'number') out[k] = (out[k] || 0) + v; return out; }
function currentTally() { return RBCCell.tally(fieldList()); }
function combined() {
  // the microspherocyte rule applies to the combined count: other forms anywhere in the tally
  const cur = currentTally(); const all = sumFields([...fields, cur]);
  const forms = (all.helmet || 0) + (all.triangle || 0) + (all.kerato || 0) + (all.fragment || 0) + (all.manualSch || 0);
  const micro = all.micro || 0, microCounted = forms > 0 ? micro : 0;
  const denom = (all.rbc || 0) + (all.uncertain || 0) + (all.clumpCells || 0) + forms + micro + (all.manualRbc || 0);
  const sch = forms + microCounted;
  return { cur, all, forms, micro, microCounted, sch, denom, pct: denom ? sch / denom * 100 : 0, nFields: fields.length + (meas || marks.length ? 1 : 0) };
}
function addField() { if (!meas && !marks.length) return; const t = currentTally(); fields.push(t); meas = null; seg = null; overrides = {}; marks = []; history = []; loaded = false; canvas.width = canvas.width; $('status').textContent = `Field ${fields.length} added to the tally. Load the next image.`; $('upload').value = ''; updateAll(); }
function removeLastField() { fields.pop(); updateAll(); }
function resetTally() { fields = []; updateAll(); }
function autoBracket(p) { if (p < 0.5) return '<0.5%'; if (p < 1) return '0.5–1%'; if (p < 2) return '1–2%'; if (p < 5) return '2–5%'; if (p < 10) return '5–10%'; return '>10%'; }

/* ---------- drawing ---------- */
const COLORS = { rbc: '#16a34a', sch: '#dc2626', micro: '#db2777', uncertain: '#f59e0b', excl: '#9ca3af', mark: '#2563eb' };
function colorOf(k) { if (SCH.has(k) || k === 'sch') return COLORS.sch; if (k === 'micro') return COLORS.micro; if (k === 'uncertain') return COLORS.uncertain; if (k === 'rbc' || k === 'clump') return COLORS.rbc; return COLORS.excl; }
function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height); if (!loaded) return; ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (meas) {
    const showRbc = $('showRbc').checked;
    for (const c of meas.cells) {
      if (!c || !c.contour || c.contour.length < 3) continue; const k = finalClass(c);
      if ((k === 'rbc' || k === 'clump') && !showRbc) continue;
      ctx.save(); ctx.strokeStyle = colorOf(k); ctx.lineWidth = (SCH.has(k) || k === 'sch' || k === 'micro') ? 2.5 : 1.3;
      ctx.beginPath(); c.contour.forEach((q, i) => i ? ctx.lineTo(q[0] + 0.5, q[1] + 0.5) : ctx.moveTo(q[0] + 0.5, q[1] + 0.5)); ctx.closePath(); ctx.stroke();
      if (SCH.has(k) || k === 'sch' || k === 'micro') { ctx.fillStyle = '#111'; ctx.font = 'bold 12px Arial'; ctx.fillText({ helmet: 'H', triangle: 'T', kerato: 'K', fragment: 'F', micro: 'M', sch: 'S' }[k], c.cx + meas.medDiam / 2, c.cy); }
      ctx.restore();
    }
  }
  for (const m of marks) { ctx.save(); ctx.lineWidth = 2; ctx.strokeStyle = m.type === 'sch' ? COLORS.sch : COLORS.mark; ctx.fillStyle = m.type === 'sch' ? 'rgba(220,38,38,.3)' : 'rgba(37,99,235,.25)'; ctx.beginPath(); ctx.arc(m.x, m.y, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.restore(); }
}

/* ---------- output ---------- */
function updateAll() {
  draw(); const C = combined(), cur = C.cur;
  $('rbcCount').textContent = C.denom; $('schCount').textContent = C.sch; $('pct').textContent = C.pct.toFixed(2) + '%'; $('uncCount').textContent = C.all.uncertain || 0; $('fieldCount').textContent = cur.denom;
  $('tallyBar').style.width = Math.min(100, C.denom / 10) + '%';
  $('tallyText').textContent = `${C.denom} of 1000 red cells counted over ${C.nFields} field${C.nFields === 1 ? '' : 's'}${C.denom >= 1000 ? ' (ICSH target reached)' : ''}.`;
  const row = (lab, t) => `<tr><td>${lab}</td><td>${t.denom}</td><td>${(t.helmet || 0)}</td><td>${(t.triangle || 0)}</td><td>${(t.kerato || 0)}</td><td>${(t.fragment || 0)}</td><td>${(t.micro || 0)}</td><td>${(t.manualSch || 0)}</td><td>${(t.uncertain || 0)}</td><td>${(t.wbc || 0) + (t.plt || 0) + (t.edge || 0)}</td></tr>`;
  $('fieldTable').innerHTML = `<tr><th>Field</th><th>RBCs</th><th>Helmet</th><th>Triangular</th><th>Keratocyte</th><th>Fragment</th><th>Micro&shy;spherocyte</th><th>Manual schist.</th><th>Uncertain</th><th>Left out</th></tr>` + fields.map((f, i) => row('Field ' + (i + 1), f)).join('') + ((meas || marks.length) ? row('Current field', cur) : '') + `<tr><td colspan="10"><strong>Schistocytes ${C.sch} of ${C.denom} red cells (${C.pct.toFixed(2)}%)</strong>${C.micro && !C.microCounted ? ' · microspherocytes not counted because no other schistocyte forms were found' : ''}</td></tr>`;
  updateReport(C);
}
function updateReport(C = combined()) {
  const b = manualBracket || autoBracket(C.pct), caseId = $('caseId').value.trim();
  let t = caseId ? 'Case/slide: ' + caseId + '\n' : '';
  t += `Schistocytes: approximately ${b} (${C.sch} of ${C.denom} red cells, ${C.pct.toFixed(2)}%; ${C.nFields} field${C.nFields === 1 ? '' : 's'}, ${$('region').value}).`;
  const parts = []; const a = C.all;
  if (a.helmet) parts.push(`${a.helmet} helmet`); if (a.triangle) parts.push(`${a.triangle} triangular`); if (a.kerato) parts.push(`${a.kerato} keratocyte${a.kerato > 1 ? 's' : ''}`); if (a.fragment) parts.push(`${a.fragment} fragment${a.fragment > 1 ? 's' : ''}`); if (C.microCounted) parts.push(`${C.microCounted} microspherocyte${C.microCounted > 1 ? 's' : ''}`); if (a.manualSch) parts.push(`${a.manualSch} marked manually`);
  if (parts.length) t += ` Forms: ${parts.join(', ')}.`;
  if (C.denom && C.denom < 1000) t += ` Fewer than 1000 red cells counted.`;
  if (C.pct > 1) t += ' This is above the ICSH 1% threshold.';
  $('report').value = t;
}
function copyReport() { $('report').select(); document.execCommand('copy'); }
function downloadAnnotated() { if (!canvas.width) return; draw(); const a = document.createElement('a'); a.download = 'schistocyte_annotated.png'; a.href = canvas.toDataURL('image/png'); a.click(); }
function downloadCSV() {
  const rows = [['field', 'cell_id', 'x', 'y', 'size_rel', 'circularity', 'solidity', 'corners', 'straight_px', 'notch_depth_px', 'auto_class', 'manual_class']];
  if (meas) for (const c of meas.cells) { if (!c) continue; rows.push(['current', c.id, c.cx.toFixed(1), c.cy.toFixed(1), (c.rel || 0).toFixed(3), (c.circ || 0).toFixed(3), (c.solidity || 0).toFixed(3), c.corners || 0, (c.straight || 0).toFixed(1), (c.depth || 0).toFixed(1), c.auto, overrides[c.id] || '']); }
  marks.forEach((m, i) => rows.push(['current', 'mark' + (i + 1), m.x, m.y, '', '', '', '', '', '', '', m.type === 'sch' ? 'added schistocyte' : 'added RBC']));
  rows.push([]); rows.push(['field', 'rbc_denominator', 'helmet', 'triangle', 'keratocyte', 'fragment', 'microspherocyte', 'manual_schistocyte', 'uncertain']);
  fields.forEach((f, i) => rows.push([i + 1, f.denom, f.helmet, f.triangle, f.kerato, f.fragment, f.micro, f.manualSch, f.uncertain]));
  const C = combined(); rows.push(['total', C.denom, '', '', '', '', '', '', '', 'schistocytes', C.sch, 'pct', C.pct.toFixed(2)]);
  const csv = rows.map(r => r.map(v => '"' + String(v ?? '').replaceAll('"', '""') + '"').join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' }), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = 'schistocyte_count.csv'; a.click(); URL.revokeObjectURL(url);
}
updateAll();
