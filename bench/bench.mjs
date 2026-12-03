import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { cpus } from 'node:os';
import { parseProfile } from '../src/parser.mjs';
import { diffProfiles } from '../src/diff.mjs';

const samplesPerProfile = 100_000;
const routes = ['search', 'upload', 'catalog', 'orders', 'health', 'status', 'render', 'assets'];
const work = ['read headers', 'validate input', 'decode JSON', 'read cache', 'query index', 'serialize result'];
const paths = routes.flatMap((route) =>
  work.map((task) => ['serve request', route, task]));

function pathIndex(i, after) {
  const bucket = Math.imul(i + 1, 2654435761) >>> 24;
  return bucket < (after ? 90 : 60) ? (bucket + Number(after)) % work.length : bucket % paths.length;
}

function folded(after) {
  const keys = paths.map((frames) => frames.join(';'));
  return Array.from({ length: samplesPerProfile }, (_, i) => `${keys[pathIndex(i, after)]} 1`).join('\n');
}

function cpuProfile(after) {
  const nodes = [
    { id: 1, callFrame: { functionName: '(root)' }, children: [2] },
    { id: 2, callFrame: { functionName: 'serve request' }, children: routes.map((_, i) => i + 3) }
  ];
  const firstLeaf = nodes.length + routes.length + 1;
  for (const [i, route] of routes.entries()) {
    nodes.push({
      id: i + 3,
      callFrame: { functionName: route },
      children: work.map((_, j) => firstLeaf + i * work.length + j)
    });
  }
  for (const [i, frames] of paths.entries()) {
    nodes.push({ id: firstLeaf + i, callFrame: { functionName: frames.at(-1) } });
  }
  const samples = Array.from({ length: samplesPerProfile }, (_, i) => firstLeaf + pathIndex(i, after));
  const timeDeltas = samples.map((id, i) => 90 + (i % 21) + (after && id === firstLeaf ? 25 : 0));
  return JSON.stringify({ nodes, samples, timeDeltas });
}

function chromeTrace(after) {
  const traceEvents = [];
  for (let i = 0; i < samplesPerProfile / 4; i++) {
    const [, route, task] = paths[pathIndex(i, after)];
    const tid = i % 8;
    const ts = Math.floor(i / 8) * 100;
    traceEvents.push(
      { pid: 1, tid, ph: 'X', ts, dur: 86 + i % 5, name: 'serve request' },
      { pid: 1, tid, ph: 'X', ts: ts + 3, dur: 70, name: route },
      { pid: 1, tid, ph: 'X', ts: ts + 8, dur: 20, name: 'read request' },
      { pid: 1, tid, ph: 'X', ts: ts + 31, dur: after ? 36 : 30, name: task }
    );
  }
  return JSON.stringify({ traceEvents });
}

console.log(`Node ${process.version} · ${process.platform}/${process.arch} · ${cpus()[0]?.model}`);
console.log(`${samplesPerProfile} samples per profile · 1 measured comparison per format`);
console.log('Format | Parse ms | Diff ms | Total ms | Samples/sec');
for (const [format, generate] of [
  ['Folded', folded],
  ['V8 .cpuprofile', cpuProfile],
  ['Chrome Trace JSON', chromeTrace]
]) {
  const beforeRaw = generate(false);
  const afterRaw = generate(true);
  const start = performance.now();
  const before = parseProfile(beforeRaw);
  const after = parseProfile(afterRaw);
  const parsed = performance.now();
  const diff = diffProfiles(before, after, { normalize: true });
  const finished = performance.now();
  assert.equal(before.sampleCount, samplesPerProfile);
  assert.equal(after.sampleCount, samplesPerProfile);
  assert.ok(diff.regressions.length > 0 && diff.speedups.length > 0);
  console.log([
    format,
    (parsed - start).toFixed(2),
    (finished - parsed).toFixed(2),
    (finished - start).toFixed(2),
    Math.round((before.sampleCount + after.sampleCount) * 1000 / (finished - start))
  ].join(' | '));
}
