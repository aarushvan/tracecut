/**
 * Differential call-tree builder, normalization math, and hotspot ranking.
 */

import { appendFrame, decodeStack } from './stack-key.mjs';

function createNode(name, path, depth) {
  return {
    name,
    path,
    depth,
    beforeSelf: 0,
    afterSelf: 0,
    beforeTotal: 0,
    afterTotal: 0,
    deltaSelf: 0,
    deltaTotal: 0,
    deltaSharePct: 0,
    beforeSharePct: 0,
    afterSharePct: 0,
    children: new Map()
  };
}

function insertStack(root, stackKey, weight, side) {
  const frames = decodeStack(stackKey);
  if (side === 'before') {
    root.beforeTotal += weight;
  } else {
    root.afterTotal += weight;
  }
  let node = root;
  for (let i = 0; i < frames.length; i++) {
    const name = frames[i];
    let child = node.children.get(name);
    if (!child) {
      child = createNode(name, appendFrame(node.path, name), i + 1);
      node.children.set(name, child);
    }
    if (side === 'before') {
      child.beforeTotal += weight;
    } else {
      child.afterTotal += weight;
    }
    node = child;
  }
  if (side === 'before') {
    node.beforeSelf += weight;
  } else {
    node.afterSelf += weight;
  }
}

function getSymbol(symbols, name) {
  let symbol = symbols.get(name);
  if (!symbol) {
    symbol = {
      name,
      beforeSelf: 0,
      afterSelf: 0,
      beforeTotal: 0,
      afterTotal: 0,
      paths: 0,
      entry: { beforeTotal: 0, afterTotal: 0 },
      callers: new Map(),
      callees: new Map()
    };
    symbols.set(name, symbol);
  }
  return symbol;
}

function addEdge(edges, name, node) {
  let edge = edges.get(name);
  if (!edge) {
    edge = { name, beforeTotal: 0, afterTotal: 0 };
    edges.set(name, edge);
  }
  edge.beforeTotal += node.beforeTotal;
  edge.afterTotal += node.afterTotal;
}

export function diffProfiles(beforeProfile, afterProfile, options = {}) {
  const normalize = Boolean(options.normalize);
  const scaleAfter = normalize && afterProfile.totalWeight > 0 && beforeProfile.totalWeight > 0
    ? beforeProfile.totalWeight / afterProfile.totalWeight
    : 1;

  const root = createNode('all', '', 0);

  for (const [key, weight] of beforeProfile.stacks.entries()) {
    insertStack(root, key, weight, 'before');
  }
  for (const [key, weight] of afterProfile.stacks.entries()) {
    insertStack(root, key, weight * scaleAfter, 'after');
  }

  const denomBefore = root.beforeTotal || 1;
  const denomAfter = root.afterTotal || 1;
  let maxAbsDeltaTotal = 0;
  let maxDepth = 0;
  const nodes = [];
  const byFunction = new Map();

  function finalize(rootNode) {
    const order = [];
    const stack = [{ node: rootNode, parentSymbol: undefined }];
    while (stack.length > 0) {
      const { node, parentSymbol } = stack.pop();
      order.push(node);
      node.deltaSelf = node.afterSelf - node.beforeSelf;
      node.deltaTotal = node.afterTotal - node.beforeTotal;
      node.beforeSharePct = (node.beforeTotal / denomBefore) * 100;
      node.afterSharePct = (node.afterTotal / denomAfter) * 100;
      node.deltaSharePct = node.afterSharePct - node.beforeSharePct;

      let symbol;
      if (node.depth > 0) {
        maxAbsDeltaTotal = Math.max(maxAbsDeltaTotal, Math.abs(node.deltaTotal));
        maxDepth = Math.max(maxDepth, node.depth);
        nodes.push(node);

        symbol = getSymbol(byFunction, node.name);
        symbol.beforeSelf += node.beforeSelf;
        symbol.afterSelf += node.afterSelf;
        symbol.beforeTotal += node.beforeTotal;
        symbol.afterTotal += node.afterTotal;
        symbol.paths += 1;

        if (parentSymbol) {
          addEdge(symbol.callers, parentSymbol.name, node);
          addEdge(parentSymbol.callees, node.name, node);
        } else {
          symbol.entry.beforeTotal += node.beforeTotal;
          symbol.entry.afterTotal += node.afterTotal;
        }
      }

      const sortedChildren = [...node.children.values()].sort((a, b) => {
        const aMax = Math.max(a.afterTotal, a.beforeTotal);
        const bMax = Math.max(b.afterTotal, b.beforeTotal);
        return bMax - aMax || a.name.localeCompare(b.name);
      });
      node.childrenList = sortedChildren;
      node.subtreeDepth = 0;
      for (let i = sortedChildren.length - 1; i >= 0; i--) {
        stack.push({ node: sortedChildren[i], parentSymbol: symbol });
      }
    }
    for (let i = order.length - 1; i >= 0; i--) {
      const node = order[i];
      for (const child of node.childrenList) {
        node.subtreeDepth = Math.max(node.subtreeDepth, child.subtreeDepth + 1);
      }
    }
  }

  finalize(root);

  function finalizeContribution(contribution) {
    contribution.deltaTotal = contribution.afterTotal - contribution.beforeTotal;
    contribution.beforeSharePct = (contribution.beforeTotal / denomBefore) * 100;
    contribution.afterSharePct = (contribution.afterTotal / denomAfter) * 100;
    contribution.deltaSharePct = contribution.afterSharePct - contribution.beforeSharePct;
    return contribution;
  }

  function rankEdges(edges) {
    return [...edges.values()].map(finalizeContribution).sort((a, b) =>
      Math.abs(b.deltaTotal) - Math.abs(a.deltaTotal) ||
      Math.max(b.beforeTotal, b.afterTotal) - Math.max(a.beforeTotal, a.afterTotal) ||
      a.name.localeCompare(b.name));
  }

  const functionDeltas = [...byFunction.values()];
  for (const symbol of functionDeltas) {
    finalizeContribution(symbol);
    symbol.deltaSelf = symbol.afterSelf - symbol.beforeSelf;
    symbol.beforeSelfSharePct = (symbol.beforeSelf / denomBefore) * 100;
    symbol.afterSelfSharePct = (symbol.afterSelf / denomAfter) * 100;
    symbol.deltaSelfSharePct = symbol.afterSelfSharePct - symbol.beforeSelfSharePct;
    finalizeContribution(symbol.entry);
    symbol.callers = rankEdges(symbol.callers);
    symbol.callees = rankEdges(symbol.callees);
  }

  const regressions = [...functionDeltas]
    .filter((f) => f.deltaSelf > 0)
    .sort((a, b) => b.deltaSelf - a.deltaSelf || a.name.localeCompare(b.name));
  const speedups = [...functionDeltas]
    .filter((f) => f.deltaSelf < 0)
    .sort((a, b) => a.deltaSelf - b.deltaSelf || a.name.localeCompare(b.name));

  const stackRegressions = [...nodes]
    .filter((n) => n.deltaTotal > 0)
    .sort((a, b) => b.deltaTotal - a.deltaTotal || a.path.localeCompare(b.path));

  const overallDelta = afterProfile.totalWeight - beforeProfile.totalWeight;
  const overallDeltaPct = beforeProfile.totalWeight > 0
    ? ((afterProfile.totalWeight - beforeProfile.totalWeight) / beforeProfile.totalWeight) * 100
    : 0;

  return {
    unit: beforeProfile.unit,
    normalize,
    scaleAfter,
    beforeTotal: beforeProfile.totalWeight,
    afterTotal: afterProfile.totalWeight,
    overallDelta,
    overallDeltaPct,
    maxAbsDeltaTotal: maxAbsDeltaTotal || 1,
    maxDepth,
    nodeCount: nodes.length,
    root,
    functionDeltas,
    regressions,
    speedups,
    stackRegressions
  };
}

export function summarizeProfile(profile, topN = 15) {
  const byFunction = new Map();
  const stackEntries = [];

  for (const [path, weight] of profile.stacks.entries()) {
    const frames = decodeStack(path);
    const leaf = frames[frames.length - 1];
    stackEntries.push({
      path,
      leaf,
      weight,
      sharePct: (weight / (profile.totalWeight || 1)) * 100
    });

    const visited = new Set();
    for (let i = 0; i < frames.length; i++) {
      const fn = frames[i];
      let entry = byFunction.get(fn);
      if (!entry) {
        entry = { name: fn, self: 0, total: 0, selfPct: 0, totalPct: 0 };
        byFunction.set(fn, entry);
      }
      if (!visited.has(fn)) {
        entry.total += weight;
        visited.add(fn);
      }
      if (i === frames.length - 1) {
        entry.self += weight;
      }
    }
  }

  for (const entry of byFunction.values()) {
    entry.selfPct = (entry.self / (profile.totalWeight || 1)) * 100;
    entry.totalPct = (entry.total / (profile.totalWeight || 1)) * 100;
  }

  const topFunctions = [...byFunction.values()]
    .sort((a, b) => b.self - a.self || b.total - a.total || a.name.localeCompare(b.name))
    .slice(0, topN);

  const topStacks = stackEntries
    .sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path))
    .slice(0, topN);

  return {
    format: profile.format,
    unit: profile.unit,
    totalWeight: profile.totalWeight,
    sampleCount: profile.sampleCount,
    uniqueStacks: profile.stacks.size,
    topFunctions,
    topStacks
  };
}
