import { parseProfile } from '../src/parser.mjs';
import { diffProfiles } from '../src/diff.mjs';
import { renderDiffSvg } from '../src/svg-export.mjs';
import { SAMPLES } from '../src/samples.mjs';

const els = {
  sampleSelect: document.getElementById('sample-select'),
  beforeFile: document.getElementById('before-file'),
  afterFile: document.getElementById('after-file'),
  beforeDrop: document.getElementById('before-drop'),
  afterDrop: document.getElementById('after-drop'),
  beforeMeta: document.getElementById('before-meta'),
  afterMeta: document.getElementById('after-meta'),
  searchInput: document.getElementById('search-input'),
  matchReadout: document.getElementById('match-readout'),
  normalizeBtn: document.getElementById('normalize-toggle'),
  orientationBtn: document.getElementById('orientation-toggle'),
  resetZoomBtn: document.getElementById('reset-zoom'),
  exportSvgBtn: document.getElementById('export-svg'),
  exportJsonBtn: document.getElementById('export-json'),
  compareTextBtn: document.getElementById('toggle-paste'),
  pasteDrawer: document.getElementById('paste-drawer'),
  beforeText: document.getElementById('before-text'),
  afterText: document.getElementById('after-text'),
  applyPasteBtn: document.getElementById('apply-paste'),
  swapBtn: document.getElementById('swap-profiles'),
  breadcrumbs: document.getElementById('breadcrumbs'),
  canvas: document.getElementById('flame-canvas'),
  tooltip: document.getElementById('tooltip'),
  statusBanner: document.getElementById('status-banner'),
  kpiBefore: document.getElementById('kpi-before'),
  kpiAfter: document.getElementById('kpi-after'),
  kpiDelta: document.getElementById('kpi-delta'),
  kpiTopReg: document.getElementById('kpi-top-reg'),
  regressionsBody: document.getElementById('regressions-body'),
  speedupsBody: document.getElementById('speedups-body')
};

const state = {
  beforeRaw: SAMPLES['ast-merge'].before,
  afterRaw: SAMPLES['ast-merge'].after,
  beforeLabel: 'before.folded (builtin: ast-merge)',
  afterLabel: 'after.folded (builtin: ast-merge)',
  beforeProfile: null,
  afterProfile: null,
  diff: null,
  normalize: true,
  icicle: false,
  search: '',
  zoomPath: '',
  rects: [],
  hoveredRect: null
};

function deltaColor(deltaTotal, maxAbs, depth, highlighted, dimmed) {
  if (depth === 0) {
    return '#28332f';
  }
  if (highlighted) {
    return '#d7b56d';
  }
  let base;
  if (Math.abs(deltaTotal) < 1e-6) {
    base = [54, 65, 61];
  } else {
    const t = Math.min(1, Math.abs(deltaTotal) / (maxAbs || 1));
    if (deltaTotal > 0) {
      base = [Math.round(148 + t * 88), Math.round(84 - t * 28), Math.round(74 - t * 22)];
    } else {
      base = [Math.round(78 + (1 - t) * 18), Math.round(138 + t * 54), Math.round(118 + t * 38)];
    }
  }
  if (dimmed) {
    return `rgba(${base[0]},${base[1]},${base[2]},0.35)`;
  }
  return `rgb(${base[0]},${base[1]},${base[2]})`;
}

function fmtNum(val, unit) {
  if (unit === 'us') {
    if (Math.abs(val) >= 1000) {
      return `${(val / 1000).toFixed(2)} ms`;
    }
    return `${val.toFixed(0)} us`;
  }
  return val.toFixed(0);
}

function fmtSigned(val, decimals = 1) {
  return `${val > 0 ? '+' : ''}${val.toFixed(decimals)}`;
}

function findNodeByPath(root, targetPath) {
  if (!targetPath) {
    return root;
  }
  const parts = targetPath.split(';');
  let cur = root;
  for (const part of parts) {
    const next = cur.children.get(part);
    if (!next) {
      return root;
    }
    cur = next;
  }
  return cur;
}

function recompute() {
  els.statusBanner.hidden = true;
  try {
    state.beforeProfile = parseProfile(state.beforeRaw);
    state.afterProfile = parseProfile(state.afterRaw);
  } catch (err) {
    els.statusBanner.textContent = err.message;
    els.statusBanner.hidden = false;
    return;
  }

  state.diff = diffProfiles(state.beforeProfile, state.afterProfile, {
    normalize: state.normalize
  });

  if (state.zoomPath && findNodeByPath(state.diff.root, state.zoomPath) === state.diff.root) {
    state.zoomPath = '';
  }

  els.beforeMeta.textContent = `${state.beforeLabel} · ${state.beforeProfile.format} · ${fmtNum(state.beforeProfile.totalWeight, state.beforeProfile.unit)}`;
  els.afterMeta.textContent = `${state.afterLabel} · ${state.afterProfile.format} · ${fmtNum(state.afterProfile.totalWeight, state.afterProfile.unit)}`;

  renderKpis();
  renderBreadcrumbs();
  renderTables();
  drawCanvas();
}

function renderKpis() {
  const d = state.diff;
  if (!d) {
    return;
  }
  els.kpiBefore.textContent = fmtNum(d.beforeTotal, d.unit);
  els.kpiAfter.textContent = fmtNum(d.afterTotal, d.unit);
  els.kpiDelta.textContent = `${fmtSigned(d.overallDeltaPct, 1)}%`;
  els.kpiDelta.dataset.tone = d.overallDelta > 0 ? 'reg' : d.overallDelta < 0 ? 'imp' : 'flat';

  const topReg = d.regressions[0];
  if (topReg) {
    els.kpiTopReg.textContent = `${topReg.name} (${fmtSigned(topReg.deltaSelfSharePct, 2)}pp)`;
  } else {
    els.kpiTopReg.textContent = 'None detected';
  }
}

function renderBreadcrumbs() {
  const parts = state.zoomPath ? state.zoomPath.split(';') : [];
  const items = [{ label: 'all', path: '' }];
  let acc = [];
  for (const part of parts) {
    acc.push(part);
    items.push({ label: part, path: acc.join(';') });
  }
  els.breadcrumbs.innerHTML = items
    .map((item, idx) => {
      const sep = idx > 0 ? '<span class="crumb-sep" aria-hidden="true">/</span>' : '';
      const active = idx === items.length - 1 ? ' aria-current="location"' : '';
      return `${sep}<button type="button" class="crumb-btn" data-zoom="${escapeHtml(item.path)}"${active}>${escapeHtml(item.label)}</button>`;
    })
    .join('');

  els.resetZoomBtn.disabled = !state.zoomPath;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderTableRows(tbody, list, unit, isReg) {
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="muted">No ${isReg ? 'regressions' : 'speedups'} found</td></tr>`;
    return;
  }
  tbody.innerHTML = list.slice(0, 12).map((row) => {
    const cls = isReg ? 'val-reg' : 'val-imp';
    return `<tr data-fn="${escapeHtml(row.name)}">
      <td class="mono fn-cell" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</td>
      <td class="mono num">${fmtNum(row.beforeSelf, unit)}</td>
      <td class="mono num">${fmtNum(row.afterSelf, unit)}</td>
      <td class="mono num ${cls}">${fmtSigned(row.deltaSelfSharePct, 2)}pp</td>
    </tr>`;
  }).join('');
}

function renderTables() {
  const d = state.diff;
  if (!d) {
    return;
  }
  renderTableRows(els.regressionsBody, d.regressions, d.unit, true);
  renderTableRows(els.speedupsBody, d.speedups, d.unit, false);
}

function collectVisibleDepth(node) {
  let max = 0;
  function walk(n, d) {
    if (d > max) {
      max = d;
    }
    for (const c of n.childrenList || []) {
      walk(c, d + 1);
    }
  }
  walk(node, 0);
  return max;
}

function drawCanvas() {
  const d = state.diff;
  const canvas = els.canvas;
  if (!d || !canvas) {
    return;
  }
  const zoomNode = findNodeByPath(d.root, state.zoomPath);
  const depthCount = Math.max(4, collectVisibleDepth(zoomNode) + 1);
  const rowH = 26;
  const pad = 12;
  const cssHeight = Math.max(260, depthCount * rowH + pad * 2);
  const cssWidth = canvas.parentElement.clientWidth || 960;
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  const chartW = cssWidth - pad * 2;
  const scaleSpan = Math.max(zoomNode.beforeTotal, zoomNode.afterTotal, 1);
  const query = state.search.trim().toLowerCase();
  let matchedSharePct = 0;
  const matchedLeaves = new Set();

  state.rects = [];

  function walk(node, relDepth, x0) {
    const span = Math.max(node.beforeTotal, node.afterTotal);
    const w = (span / scaleSpan) * chartW;
    if (w < 1.2) {
      return;
    }
    const rowIdx = state.icicle ? relDepth : (depthCount - 1 - relDepth);
    const y = pad + rowIdx * rowH;
    const x = pad + x0;
    const h = rowH - 2;

    const isMatch = query.length > 0 && node.name.toLowerCase().includes(query);
    if (isMatch && node.depth > 0) {
      let ancestorMatched = false;
      const parts = node.path.split(';');
      for (let i = 0; i < parts.length - 1; i++) {
        if (parts[i].toLowerCase().includes(query)) {
          ancestorMatched = true;
          break;
        }
      }
      if (!ancestorMatched && !matchedLeaves.has(node.path)) {
        matchedLeaves.add(node.path);
        matchedSharePct += Math.max(node.afterSharePct, node.beforeSharePct);
      }
    }

    const color = deltaColor(
      node.deltaTotal,
      d.maxAbsDeltaTotal,
      node.depth,
      isMatch,
      query.length > 0 && !isMatch
    );

    ctx.fillStyle = color;
    ctx.fillRect(x, y, Math.max(1, w - 1), h);

    if (state.hoveredRect && state.hoveredRect.node === node) {
      ctx.strokeStyle = '#e3e2da';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 2), h - 1);
    }

    if (w > 42) {
      ctx.fillStyle = isMatch ? '#161c1a' : '#e3e2da';
      ctx.font = '500 12px "JetBrains Mono", ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      const maxChars = Math.max(1, Math.floor((w - 10) / 7.2));
      const label = node.name.length > maxChars ? `${node.name.slice(0, maxChars - 1)}…` : node.name;
      ctx.fillText(label, x + 5, y + h / 2);
    }

    state.rects.push({ x, y, w: Math.max(1, w - 1), h, node });

    let childX = x0;
    for (const child of node.childrenList || []) {
      const childSpan = Math.max(child.beforeTotal, child.afterTotal);
      walk(child, relDepth + 1, childX);
      childX += (childSpan / scaleSpan) * chartW;
    }
  }

  walk(zoomNode, 0, 0);

  if (query.length > 0) {
    els.matchReadout.textContent = `${matchedLeaves.size} branch(es) · ${matchedSharePct.toFixed(1)}% max span`;
  } else {
    els.matchReadout.textContent = `${d.nodeCount} frames`;
  }
}

function hitTest(clientX, clientY) {
  const rect = els.canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  for (let i = state.rects.length - 1; i >= 0; i--) {
    const r = state.rects[i];
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
      return r;
    }
  }
  return null;
}

function updateTooltip(hit, clientX, clientY) {
  if (!hit || !state.diff) {
    els.tooltip.hidden = true;
    return;
  }
  const n = hit.node;
  const unit = state.diff.unit;
  els.tooltip.innerHTML = `
    <div class="tip-title mono">${escapeHtml(n.path || 'all')}</div>
    <div class="tip-grid mono">
      <span>Before: ${fmtNum(n.beforeTotal, unit)} (${n.beforeSharePct.toFixed(1)}%)</span>
      <span>After: ${fmtNum(n.afterTotal, unit)} (${n.afterSharePct.toFixed(1)}%)</span>
      <span>Total delta: ${fmtSigned(n.deltaTotal)} (${fmtSigned(n.deltaSharePct, 2)}pp)</span>
      <span>Self: ${fmtNum(n.beforeSelf, unit)} -> ${fmtNum(n.afterSelf, unit)}</span>
    </div>`;
  els.tooltip.hidden = false;

  const pad = 14;
  const tipW = els.tooltip.offsetWidth || 260;
  const tipH = els.tooltip.offsetHeight || 88;
  const left = Math.min(window.innerWidth - tipW - pad, Math.max(pad, clientX + 14));
  const top = Math.min(window.innerHeight - tipH - pad, Math.max(pad, clientY + 14));
  els.tooltip.style.left = `${left}px`;
  els.tooltip.style.top = `${top}px`;
}

function loadFile(file, side) {
  if (!file) {
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    if (side === 'before') {
      state.beforeRaw = String(reader.result);
      state.beforeLabel = file.name;
      els.beforeText.value = state.beforeRaw;
    } else {
      state.afterRaw = String(reader.result);
      state.afterLabel = file.name;
      els.afterText.value = state.afterRaw;
    }
    state.zoomPath = '';
    recompute();
  };
  reader.readAsText(file);
}

function wireDropZone(zone, input, side) {
  input.addEventListener('change', (e) => loadFile(e.target.files[0], side));
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('is-over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('is-over');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      loadFile(e.dataTransfer.files[0], side);
    }
  });
}

function downloadFile(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

wireDropZone(els.beforeDrop, els.beforeFile, 'before');
wireDropZone(els.afterDrop, els.afterFile, 'after');

els.sampleSelect.addEventListener('change', () => {
  const sample = SAMPLES[els.sampleSelect.value];
  if (!sample) {
    return;
  }
  state.beforeRaw = sample.before;
  state.afterRaw = sample.after;
  state.beforeLabel = `before.folded (builtin: ${sample.id})`;
  state.afterLabel = `after.folded (builtin: ${sample.id})`;
  els.beforeText.value = sample.before;
  els.afterText.value = sample.after;
  state.zoomPath = '';
  recompute();
});

els.searchInput.addEventListener('input', () => {
  state.search = els.searchInput.value;
  drawCanvas();
});

els.normalizeBtn.addEventListener('click', () => {
  state.normalize = !state.normalize;
  els.normalizeBtn.setAttribute('aria-pressed', String(state.normalize));
  els.normalizeBtn.textContent = state.normalize ? 'Scale: Normalized' : 'Scale: Raw';
  recompute();
});

els.orientationBtn.addEventListener('click', () => {
  state.icicle = !state.icicle;
  els.orientationBtn.setAttribute('aria-pressed', String(state.icicle));
  els.orientationBtn.textContent = state.icicle ? 'View: Icicle' : 'View: Flame';
  drawCanvas();
});

els.resetZoomBtn.addEventListener('click', () => {
  state.zoomPath = '';
  renderBreadcrumbs();
  drawCanvas();
});

els.compareTextBtn.addEventListener('click', () => {
  const next = !els.pasteDrawer.hidden;
  els.pasteDrawer.hidden = next;
  els.compareTextBtn.setAttribute('aria-expanded', String(!next));
  if (!next) {
    els.beforeText.value = state.beforeRaw;
    els.afterText.value = state.afterRaw;
  }
});

els.applyPasteBtn.addEventListener('click', () => {
  state.beforeRaw = els.beforeText.value;
  state.afterRaw = els.afterText.value;
  state.beforeLabel = 'pasted-before';
  state.afterLabel = 'pasted-after';
  state.zoomPath = '';
  recompute();
});

els.swapBtn.addEventListener('click', () => {
  [state.beforeRaw, state.afterRaw] = [state.afterRaw, state.beforeRaw];
  [state.beforeLabel, state.afterLabel] = [state.afterLabel, state.beforeLabel];
  els.beforeText.value = state.beforeRaw;
  els.afterText.value = state.afterRaw;
  recompute();
});

els.breadcrumbs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-zoom]');
  if (!btn) {
    return;
  }
  state.zoomPath = btn.dataset.zoom || '';
  renderBreadcrumbs();
  drawCanvas();
});

[els.regressionsBody, els.speedupsBody].forEach((tbody) => {
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-fn]');
    if (!tr) {
      return;
    }
    els.searchInput.value = tr.dataset.fn;
    state.search = tr.dataset.fn;
    drawCanvas();
  });
});

els.canvas.addEventListener('mousemove', (e) => {
  const hit = hitTest(e.clientX, e.clientY);
  if (hit !== state.hoveredRect) {
    state.hoveredRect = hit;
    drawCanvas();
  }
  els.canvas.style.cursor = hit ? 'pointer' : 'default';
  updateTooltip(hit, e.clientX, e.clientY);
});

els.canvas.addEventListener('mouseleave', () => {
  if (state.hoveredRect) {
    state.hoveredRect = null;
    drawCanvas();
  }
  els.tooltip.hidden = true;
});

els.canvas.addEventListener('click', (e) => {
  const hit = hitTest(e.clientX, e.clientY);
  if (!hit) {
    return;
  }
  state.zoomPath = hit.node.path;
  renderBreadcrumbs();
  drawCanvas();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.zoomPath) {
    state.zoomPath = '';
    renderBreadcrumbs();
    drawCanvas();
  }
});

els.exportSvgBtn.addEventListener('click', () => {
  if (!state.diff) {
    return;
  }
  const svg = renderDiffSvg(state.diff, {
    title: `Tracecut Diff: ${state.beforeLabel} vs ${state.afterLabel}`,
    icicle: state.icicle
  });
  downloadFile('tracecut-diff.svg', svg, 'image/svg+xml');
});

els.exportJsonBtn.addEventListener('click', () => {
  if (!state.diff) {
    return;
  }
  const payload = {
    unit: state.diff.unit,
    normalize: state.diff.normalize,
    beforeTotal: state.diff.beforeTotal,
    afterTotal: state.diff.afterTotal,
    overallDelta: state.diff.overallDelta,
    overallDeltaPct: state.diff.overallDeltaPct,
    regressions: state.diff.regressions,
    speedups: state.diff.speedups
  };
  downloadFile('tracecut-diff.json', JSON.stringify(payload, null, 2), 'application/json');
});

new ResizeObserver(() => drawCanvas()).observe(els.canvas.parentElement);
recompute();
