/**
 * Pure ESM parsers for folded stacks, V8 .cpuprofile, and Chrome Trace Event JSON.
 * Normalized output: { format, unit, totalWeight, sampleCount, stacks: Map<string, number>, metadata }
 */

import { encodeStack } from './stack-key.mjs';

const SYNTHETIC_ROOTS = new Set(['(root)', 'root']);

function addStack(stacks, frames, weight) {
  if (!Number.isFinite(weight) || weight <= 0 || frames.length === 0) {
    return 0;
  }
  const key = encodeStack(frames);
  stacks.set(key, (stacks.get(key) || 0) + weight);
  return weight;
}

function shortSource(url) {
  if (typeof url !== 'string' || !url) {
    return '';
  }
  const cleaned = url.replace(/^file:\/\//, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

function formatCallFrame(cf, includeLocations = false) {
  if (!cf || typeof cf !== 'object') {
    return '(unknown)';
  }
  const fn = (typeof cf.functionName === 'string' && cf.functionName.trim()) || '(anonymous)';
  if (!includeLocations || !cf.url) {
    return fn;
  }
  const src = shortSource(cf.url);
  if (typeof cf.lineNumber === 'number' && cf.lineNumber >= 0) {
    return `${fn} (${src}:${cf.lineNumber + 1})`;
  }
  return `${fn} (${src})`;
}

export function parseFolded(text) {
  const stacks = new Map();
  let totalWeight = 0;
  let sampleCount = 0;
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) {
      continue;
    }
    const match = raw.match(/^(.*\S)\s+(\d+(?:\.\d+)?)$/);
    if (!match) {
      throw new Error(`Invalid folded stack line ${i + 1}: "${raw.slice(0, 64)}"`);
    }
    const frames = match[1].split(';').map((s) => s.trim()).filter(Boolean);
    const weight = Number(match[2]);
    if (frames.length === 0 || !Number.isFinite(weight)) {
      throw new Error(`Invalid folded stack line ${i + 1}: "${raw.slice(0, 64)}"`);
    }
    if (weight > 0) {
      totalWeight += addStack(stacks, frames, weight);
      sampleCount += 1;
    }
  }

  if (sampleCount === 0) {
    throw new Error('Folded profile contained no positive samples.');
  }

  return {
    format: 'folded',
    unit: 'samples',
    totalWeight,
    sampleCount,
    stacks,
    metadata: { stackLines: sampleCount }
  };
}

export function parseCpuProfile(data, options = {}) {
  if (!data || !Array.isArray(data.nodes)) {
    throw new Error('Invalid .cpuprofile: missing "nodes" array.');
  }

  const includeLocations = Boolean(options.includeLocations);
  const nodeMap = new Map();
  const parentMap = new Map();

  for (const node of data.nodes) {
    if (node && typeof node.id === 'number') {
      nodeMap.set(node.id, node);
    }
  }

  for (const node of nodeMap.values()) {
    if (Array.isArray(node.children)) {
      for (const childId of node.children) {
        if (!parentMap.has(childId)) {
          parentMap.set(childId, node.id);
        }
      }
    }
  }

  function resolveStack(nodeId) {
    const chain = [];
    const seen = new Set();
    let cur = nodeId;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const node = nodeMap.get(cur);
      if (!node) {
        break;
      }
      const label = formatCallFrame(node.callFrame, includeLocations);
      if (!SYNTHETIC_ROOTS.has(label) || chain.length === 0) {
        chain.push(label);
      }
      cur = parentMap.get(cur);
    }
    chain.reverse();
    if (chain.length > 1 && SYNTHETIC_ROOTS.has(chain[0])) {
      chain.shift();
    }
    return chain;
  }

  const stacks = new Map();
  let totalWeight = 0;
  let sampleCount = 0;

  const hasSamples = Array.isArray(data.samples) && data.samples.length > 0;
  const hasDeltas = hasSamples && Array.isArray(data.timeDeltas) && data.timeDeltas.length === data.samples.length;

  if (hasSamples) {
    for (let i = 0; i < data.samples.length; i++) {
      const nodeId = data.samples[i];
      const frames = resolveStack(nodeId);
      if (frames.length === 0) {
        continue;
      }
      const weight = hasDeltas ? Math.max(0, Number(data.timeDeltas[i]) || 0) : 1;
      if (Number.isFinite(weight) && weight > 0) {
        totalWeight += addStack(stacks, frames, weight);
        sampleCount += 1;
      }
    }
  } else {
    for (const node of nodeMap.values()) {
      const hits = Number(node.hitCount) || 0;
      if (Number.isFinite(hits) && hits > 0) {
        const frames = resolveStack(node.id);
        totalWeight += addStack(stacks, frames, hits);
        sampleCount += 1;
      }
    }
  }

  if (totalWeight <= 0) {
    throw new Error('.cpuprofile contained no positive sample weights or hitCounts.');
  }

  return {
    format: 'cpuprofile',
    unit: hasDeltas ? 'us' : 'samples',
    totalWeight,
    sampleCount,
    stacks,
    metadata: {
      nodeCount: nodeMap.size,
      startTime: data.startTime,
      endTime: data.endTime
    }
  };
}

export function parseChromeTrace(data) {
  const events = Array.isArray(data) ? data : data && Array.isArray(data.traceEvents) ? data.traceEvents : null;
  if (!events) {
    throw new Error('Invalid Chrome Trace JSON: expected array or { traceEvents: [...] }.');
  }

  const perThread = new Map();
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') {
      continue;
    }
    if (ev.ph !== 'X' && ev.ph !== 'B' && ev.ph !== 'E') {
      continue;
    }
    if (typeof ev.ts !== 'number' || !Number.isFinite(ev.ts)) {
      continue;
    }
    const key = `${ev.pid ?? 0}:${ev.tid ?? 0}`;
    if (!perThread.has(key)) {
      perThread.set(key, []);
    }
    perThread.get(key).push(ev);
  }

  const stacks = new Map();
  let totalWeight = 0;
  let processedEvents = 0;

  for (const [, list] of perThread.entries()) {
    list.sort((a, b) => {
      if (a.ts !== b.ts) {
        return a.ts - b.ts;
      }
      if (a.ph === 'E' && b.ph !== 'E') {
        return -1;
      }
      if (b.ph === 'E' && a.ph !== 'E') {
        return 1;
      }
      if (a.ph === 'X' && b.ph === 'X') {
        return (b.dur || 0) - (a.dur || 0);
      }
      return 0;
    });

    const stack = [];

    function closeCompleteUntil(ts) {
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (!top.isComplete || top.endTs > ts) {
          break;
        }
        const closed = stack.pop();
        const self = Math.max(0, closed.dur - closed.childDur);
        const path = [...stack.map((f) => f.name), closed.name];
        if (self > 0) {
          totalWeight += addStack(stacks, path, self);
          processedEvents += 1;
        }
        if (stack.length > 0) {
          stack[stack.length - 1].childDur += closed.dur;
        }
      }
    }

    for (const ev of list) {
      closeCompleteUntil(ev.ts);
      const name = (ev.name && String(ev.name).trim()) || (ev.cat && String(ev.cat).trim()) || '(event)';

      if (ev.ph === 'X') {
        const dur = Number(ev.dur) || 0;
        if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(ev.ts + dur)) {
          continue;
        }
        stack.push({
          name,
          ts: ev.ts,
          endTs: ev.ts + dur,
          dur,
          childDur: 0,
          isComplete: true
        });
      } else if (ev.ph === 'B') {
        stack.push({
          name,
          ts: ev.ts,
          childDur: 0,
          isComplete: false
        });
      } else if (ev.ph === 'E') {
        let idx = stack.length - 1;
        while (idx >= 0 && stack[idx].isComplete) {
          idx -= 1;
        }
        if (idx < 0) {
          continue;
        }
        while (stack.length - 1 > idx) {
          const inner = stack.pop();
          const self = Math.max(0, inner.dur - inner.childDur);
          if (self > 0) {
            totalWeight += addStack(stacks, [...stack.map((f) => f.name), inner.name], self);
            processedEvents += 1;
          }
          if (stack.length > 0) {
            stack[stack.length - 1].childDur += inner.dur;
          }
        }
        const frame = stack.pop();
        const dur = Math.max(0, ev.ts - frame.ts);
        const self = Math.max(0, dur - frame.childDur);
        if (self > 0) {
          totalWeight += addStack(stacks, [...stack.map((f) => f.name), frame.name], self);
          processedEvents += 1;
        }
        if (stack.length > 0) {
          stack[stack.length - 1].childDur += dur;
        }
      }
    }

    closeCompleteUntil(Number.POSITIVE_INFINITY);
  }

  if (totalWeight <= 0) {
    throw new Error('Chrome Trace contained no positive X/B/E durations.');
  }

  return {
    format: 'chrome-trace',
    unit: 'us',
    totalWeight,
    sampleCount: processedEvents,
    stacks,
    metadata: {
      threads: [...perThread.keys()]
    }
  };
}

export function parseProfile(input, options = {}) {
  if (input && typeof input === 'object' && !Array.isArray(input) && !(input instanceof Uint8Array)) {
    if (Array.isArray(input.nodes)) {
      return parseCpuProfile(input, options);
    }
    if (Array.isArray(input.traceEvents)) {
      return parseChromeTrace(input);
    }
    throw new Error('Unrecognized JSON profile: expected V8 .cpuprofile or Chrome Trace JSON.');
  }
  if (Array.isArray(input)) {
    return parseChromeTrace(input);
  }

  const text = typeof input === 'string' ? input : new TextDecoder().decode(input);
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Profile input is empty.');
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      if (trimmed.startsWith('[')) {
        try {
          return parseFolded(text);
        } catch {
          // Fall through to the JSON error below.
        }
      }
      throw new Error(`Malformed JSON profile: ${err.message}`);
    }
    if (Array.isArray(parsed) || (parsed && Array.isArray(parsed.traceEvents))) {
      return parseChromeTrace(parsed);
    }
    if (parsed && Array.isArray(parsed.nodes)) {
      return parseCpuProfile(parsed, options);
    }
    throw new Error('Unrecognized JSON profile: expected V8 .cpuprofile or Chrome Trace JSON.');
  }

  return parseFolded(text);
}
