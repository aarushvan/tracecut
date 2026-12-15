/**
 * Standalone zero-dependency differential flamegraph SVG exporter.
 */

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function deltaColor(deltaTotal, maxAbsDelta) {
  if (Math.abs(deltaTotal) < 1e-6) {
    return '#36413d';
  }
  const t = Math.min(1, Math.abs(deltaTotal) / (maxAbsDelta || 1));
  if (deltaTotal > 0) {
    // Regression: muted bone -> terracotta -> rust red
    const r = Math.round(145 + t * 90);
    const g = Math.round(82 - t * 28);
    const b = Math.round(74 - t * 24);
    return `rgb(${r},${g},${b})`;
  }
  // Speedup: muted slate -> sage -> bright sage-mint
  const r = Math.round(76 + (1 - t) * 20);
  const g = Math.round(135 + t * 55);
  const b = Math.round(115 + t * 40);
  return `rgb(${r},${g},${b})`;
}

export function renderDiffSvg(diff, options = {}) {
  const width = options.width || 1200;
  const rowHeight = options.rowHeight || 22;
  const padX = 24;
  const headerH = 56;
  const icicle = Boolean(options.icicle);
  const chartWidth = width - padX * 2;
  const totalDepth = Math.max(1, diff.maxDepth + 1);
  const height = headerH + totalDepth * rowHeight + 36;
  const title = options.title || 'Tracecut Differential Flamegraph';

  const scaleTotal = Math.max(diff.root.beforeTotal, diff.root.afterTotal, 1);
  const rects = [];

  function walk(rootNode) {
    const stack = [[rootNode, 0]];
    while (stack.length > 0) {
      const [node, xOffset] = stack.pop();
      const nodeSpan = Math.max(node.afterTotal, node.beforeTotal);
      const w = (nodeSpan / scaleTotal) * chartWidth;
      if (w < 0.75) {
        continue;
      }

      const rowIdx = icicle ? node.depth : (totalDepth - 1 - node.depth);
      const y = headerH + rowIdx * rowHeight;
      const x = padX + xOffset;
      const fill = node.depth === 0 ? '#27312e' : deltaColor(node.deltaTotal, diff.maxAbsDeltaTotal);
      const sign = node.deltaTotal > 0 ? '+' : '';
      const tip = `${node.path || 'all'} | before=${node.beforeTotal.toFixed(1)} | after=${node.afterTotal.toFixed(1)} | delta=${sign}${node.deltaTotal.toFixed(1)} (${sign}${node.deltaSharePct.toFixed(2)}pp)`;

      let label = '';
      if (w > 46) {
        const maxChars = Math.floor((w - 10) / 7);
        const rawName = node.name.length > maxChars ? `${node.name.slice(0, Math.max(1, maxChars - 1))}...` : node.name;
        label = `<text x="${(x + 5).toFixed(1)}" y="${(y + rowHeight - 7).toFixed(1)}" fill="#e3e2da" font-family="JetBrains Mono, ui-monospace, monospace" font-size="11">${escapeXml(rawName)}</text>`;
      }

      rects.push(
        `<g class="tc-frame"><title>${escapeXml(tip)}</title><rect x="${x.toFixed(1)}" y="${y}" width="${Math.max(1, w - 1).toFixed(1)}" height="${rowHeight - 2}" rx="2" fill="${fill}" stroke="#161c1a" stroke-width="0.75"/>${label}</g>`
      );

      const childEntries = [];
      let childX = xOffset;
      for (const child of node.childrenList || []) {
        const childSpan = Math.max(child.afterTotal, child.beforeTotal);
        childEntries.push([child, childX]);
        childX += (childSpan / scaleTotal) * chartWidth;
      }
      for (let i = childEntries.length - 1; i >= 0; i--) {
        stack.push(childEntries[i]);
      }
    }
  }

  walk(diff.root);

  const overallSign = diff.overallDelta > 0 ? '+' : '';
  const subtitle = `Before: ${diff.beforeTotal.toFixed(0)} ${diff.unit} | After: ${diff.afterTotal.toFixed(0)} ${diff.unit} | Net: ${overallSign}${diff.overallDeltaPct.toFixed(1)}%`;

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<rect width="100%" height="100%" fill="#161c1a"/>`,
    `<text x="${padX}" y="26" fill="#e3e2da" font-family="Host Grotesk, system-ui, sans-serif" font-size="16" font-weight="600">${escapeXml(title)}</text>`,
    `<text x="${padX}" y="44" fill="#8e948d" font-family="JetBrains Mono, ui-monospace, monospace" font-size="12">${escapeXml(subtitle)}</text>`,
    ...rects,
    `</svg>`
  ].join('\n');
}
