/**
 * Differential call-tree builder, normalization math, and hotspot ranking.
 */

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
  const frames = stackKey.split(';');
  if (side === 'before') {
    root.beforeTotal += weight;
  } else {
    root.afterTotal += weight;
  }
  let node = root;
  const parts = [];
  for (let i = 0; i < frames.length; i++) {
    const name = frames[i];
    parts.push(name);
    let child = node.children.get(name);
    if (!child) {
      child = createNode(name, parts.join(';'), i + 1);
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

  function finalize(node) {
    node.deltaSelf = node.afterSelf - node.beforeSelf;
    node.deltaTotal = node.afterTotal - node.beforeTotal;
    node.beforeSharePct = (node.beforeTotal / denomBefore) * 100;
    node.afterSharePct = (node.afterTotal / denomAfter) * 100;
    node.deltaSharePct = node.afterSharePct - node.beforeSharePct;

    if (node.depth > 0) {
      if (Math.abs(node.deltaTotal) > maxAbsDeltaTotal) {
        maxAbsDeltaTotal = Math.abs(node.deltaTotal);
      }
      if (node.depth > maxDepth) {
        maxDepth = node.depth;
      }
      nodes.push(node);

      let agg = byFunction.get(node.name);
      if (!agg) {
        agg = {
          name: node.name,
          beforeSelf: 0,
          afterSelf: 0,
          deltaSelf: 0,
          beforeSelfSharePct: 0,
          afterSelfSharePct: 0,
          deltaSelfSharePct: 0,
          deltaSharePct: 0,
          paths: 0
        };
        byFunction.set(node.name, agg);
      }
      agg.beforeSelf += node.beforeSelf;
      agg.afterSelf += node.afterSelf;
      agg.deltaSelf = agg.afterSelf - agg.beforeSelf;
      agg.beforeSelfSharePct = (agg.beforeSelf / denomBefore) * 100;
      agg.afterSelfSharePct = (agg.afterSelf / denomAfter) * 100;
      agg.deltaSelfSharePct = agg.afterSelfSharePct - agg.beforeSelfSharePct;
      agg.paths += 1;
    }

    const sortedChildren = [...node.children.values()].sort((a, b) => {
      const aMax = Math.max(a.afterTotal, a.beforeTotal);
      const bMax = Math.max(b.afterTotal, b.beforeTotal);
      return bMax - aMax || a.name.localeCompare(b.name);
    });
    node.childrenList = sortedChildren;
    for (const child of sortedChildren) {
      finalize(child);
    }
  }

  finalize(root);

  const functionDeltas = [...byFunction.values()];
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
    const frames = path.split(';');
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
