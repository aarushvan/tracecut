import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseProfile, parseFolded, parseCpuProfile, parseChromeTrace } from '../src/parser.mjs';
import { diffProfiles, summarizeProfile } from '../src/diff.mjs';
import { renderDiffSvg } from '../src/svg-export.mjs';
import { compareProfiles } from '../web/compare.js';
import { computeComparison } from '../web/worker.js';
import { SAMPLES } from '../src/samples.mjs';

const CLI_PATH = path.resolve(import.meta.dirname, '../bin/tracecut.mjs');

test('parseFolded parses weighted folded stacks and ignores comments', () => {
  const raw = `
# perf collapsed output
main;worker;parse 120
main;worker;sort 30.5
main;worker;parse 10
`;
  const parsed = parseProfile(raw);
  assert.equal(parsed.format, 'folded');
  assert.equal(parsed.unit, 'samples');
  assert.equal(parsed.totalWeight, 160.5);
  assert.equal(parsed.stacks.get('main;worker;parse'), 130);
  assert.equal(parsed.stacks.get('main;worker;sort'), 30.5);
});

test('parseFolded rejects malformed lines cleanly', () => {
  assert.throws(() => parseFolded('main;worker_without_count'), /Invalid folded stack line/);
  assert.throws(() => parseProfile('   \n  '), /empty/);
});

test('parseCpuProfile resolves V8 tree parent chains and timeDeltas', () => {
  const cpuprofile = {
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '' }, children: [2] },
      { id: 2, callFrame: { functionName: 'serve', url: 'file:///app/server.js', lineNumber: 10 }, children: [3, 4] },
      { id: 3, callFrame: { functionName: 'decodeJson', url: 'file:///app/json.js', lineNumber: 4 }, children: [] },
      { id: 4, callFrame: { functionName: 'hashKey', url: 'file:///app/hash.js', lineNumber: 18 }, children: [] }
    ],
    samples: [3, 4, 3],
    timeDeltas: [200, 150, 50]
  };

  const parsed = parseProfile(JSON.stringify(cpuprofile));
  assert.equal(parsed.format, 'cpuprofile');
  assert.equal(parsed.unit, 'us');
  assert.equal(parsed.totalWeight, 400);
  assert.equal(parsed.stacks.get('serve;decodeJson'), 250);
  assert.equal(parsed.stacks.get('serve;hashKey'), 150);
});

test('parseCpuProfile supports hitCount fallback when samples array is absent', () => {
  const parsed = parseCpuProfile({
    nodes: [
      { id: 1, callFrame: { functionName: 'root' }, children: [2], hitCount: 0 },
      { id: 2, callFrame: { functionName: 'compileRegex' }, hitCount: 42 }
    ]
  });
  assert.equal(parsed.unit, 'samples');
  assert.equal(parsed.totalWeight, 42);
  assert.equal(parsed.stacks.get('compileRegex'), 42);
});

test('parseChromeTrace reconstructs nested X and B/E call stacks with exact self times', () => {
  const trace = {
    traceEvents: [
      { pid: 1, tid: 7, ph: 'B', name: 'pipeline', ts: 100 },
      { pid: 1, tid: 7, ph: 'X', name: 'parse', ts: 110, dur: 50 },
      { pid: 1, tid: 7, ph: 'X', name: 'tokenize', ts: 120, dur: 20 },
      { pid: 1, tid: 7, ph: 'E', name: 'pipeline', ts: 200 }
    ]
  };

  const parsed = parseChromeTrace(trace);
  assert.equal(parsed.format, 'chrome-trace');
  assert.equal(parsed.unit, 'us');
  assert.equal(parsed.totalWeight, 100);
  assert.equal(parsed.stacks.get('pipeline'), 50);
  assert.equal(parsed.stacks.get('pipeline;parse'), 30);
  assert.equal(parsed.stacks.get('pipeline;parse;tokenize'), 20);
});

test('diffProfiles accurately computes regressions, speedups, and normalized deltas', () => {
  const before = parseProfile(SAMPLES['ast-merge'].before);
  const after = parseProfile(SAMPLES['ast-merge'].after);

  const rawDiff = diffProfiles(before, after, { normalize: false });
  assert.equal(rawDiff.beforeTotal, 900);
  assert.equal(rawDiff.afterTotal, 1140);
  assert.equal(rawDiff.regressions[0].name, 'regexCompileFilter');
  assert.equal(rawDiff.regressions[0].deltaSelf, 320);
  assert.equal(rawDiff.speedups[0].name, 'appendPosting');
  assert.equal(rawDiff.speedups[0].deltaSelf, -100);

  const normDiff = diffProfiles(before, after, { normalize: true });
  assert.ok(Math.abs(normDiff.root.beforeTotal - normDiff.root.afterTotal) < 1e-6);
});

test('summarizeProfile ranks leaf functions and unique stacks', () => {
  const before = parseProfile(SAMPLES['http-parser'].before);
  const summary = summarizeProfile(before, 3);
  assert.equal(summary.totalWeight, 875);
  assert.equal(summary.topFunctions[0].name, 'malloc_chunk');
  assert.equal(summary.topFunctions.length, 3);
});

test('renderDiffSvg emits valid SVG with tooltips and differential fills', () => {
  const before = parseProfile(SAMPLES['http-parser'].before);
  const after = parseProfile(SAMPLES['http-parser'].after);
  const diff = diffProfiles(before, after);
  const svg = renderDiffSvg(diff, { title: 'HTTP Proxy Benchmark', icicle: true });

  assert.match(svg, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(svg, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /HTTP Proxy Benchmark/);
  assert.match(svg, /malloc_chunk/);
  assert.match(svg, /<\/svg>$/);
});

test('CLI diff, summary, svg, and --fail-on-regression work end to end', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracecut-cli-'));
  try {
    const beforePath = path.join(tmpDir, 'before.folded');
    const afterPath = path.join(tmpDir, 'after.folded');
    const svgOut = path.join(tmpDir, 'diff.svg');
    fs.writeFileSync(beforePath, SAMPLES['ast-merge'].before, 'utf8');
    fs.writeFileSync(afterPath, SAMPLES['ast-merge'].after, 'utf8');

    const summaryRes = spawnSync(process.execPath, [CLI_PATH, 'summary', beforePath, '--json'], { encoding: 'utf8' });
    assert.equal(summaryRes.status, 0);
    const summaryJson = JSON.parse(summaryRes.stdout);
    assert.equal(summaryJson.totalWeight, 900);

    const failRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'diff', beforePath, afterPath, '--fail-on-regression', '10', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(failRes.status, 2);
    const diffJson = JSON.parse(failRes.stdout);
    assert.equal(diffJson.thresholdExceeded, true);
    assert.ok(diffJson.breachedFunctions.includes('regexCompileFilter'));

    const passRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'diff', beforePath, afterPath, '--fail-on-regression', '90'],
      { encoding: 'utf8' }
    );
    assert.equal(passRes.status, 0);

    const svgRes = spawnSync(
      process.execPath,
      [CLI_PATH, 'svg', beforePath, afterPath, '-o', svgOut],
      { encoding: 'utf8' }
    );
    assert.equal(svgRes.status, 0);
    assert.ok(fs.existsSync(svgOut));
    assert.match(fs.readFileSync(svgOut, 'utf8'), /<svg /);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('folded rejects negative and overflowing weights with the line number', () => {
  assert.throws(() => parseFolded('# comment\nmain -1'), /line 2/);
  assert.throws(() => parseFolded(`main ${'9'.repeat(400)}`), /line 1/);
});

test('folded ignores zero-weight rows and rejects an all-zero profile', () => {
  assert.deepEqual([...parseFolded('main;ignore 0\nmain;keep 2').stacks], [['main;keep', 2]]);
  assert.throws(() => parseFolded('main 0'), /no positive samples/);
});

test('malformed and unrecognized JSON produce input errors', () => {
  assert.throws(() => parseProfile('{"nodes":'), /Malformed JSON profile/);
  assert.throws(() => parseProfile('{"nodes":null}'), /Unrecognized JSON profile/);
  assert.throws(() => parseProfile({ traceEvents: null }), /Unrecognized JSON profile/);
});

test('V8 rejects missing nodes and unusable sample sets', () => {
  assert.throws(() => parseCpuProfile({ samples: [1] }), /missing "nodes"/);
  assert.throws(() => parseCpuProfile({ nodes: [null], samples: [1] }), /no positive sample weights/);
  assert.throws(() => parseCpuProfile({ nodes: [{ id: 1 }], samples: [1], timeDeltas: [0] }), /no positive sample weights/);
});

test('V8 skips invalid IDs and nonfinite weights while recovering partial data', () => {
  const profile = parseCpuProfile({
    nodes: [null, { id: 1, callFrame: { functionName: 7 } }],
    samples: [1, 42, 1],
    timeDeltas: ['Infinity', 10, 5]
  });
  assert.equal(profile.sampleCount, 1);
  assert.deepEqual([...profile.stacks], [['(anonymous)', 5]]);
});

test('V8 parent cycles terminate without duplicating nodes', () => {
  const profile = parseCpuProfile({
    nodes: [
      { id: 1, children: [2], callFrame: { functionName: 'one' } },
      { id: 2, children: [1], callFrame: { functionName: 'two' } }
    ],
    samples: [2]
  });
  assert.deepEqual([...profile.stacks], [['one;two', 1]]);
});

test('Chrome Trace rejects a missing event list and invalid event durations', () => {
  assert.throws(() => parseChromeTrace({ traceEvents: {} }), /expected array/);
  assert.throws(() => parseChromeTrace([
    null,
    { ph: 'E', ts: 0 },
    { ph: 'B', ts: 1 },
    { ph: 'X', ts: 2, dur: 'Infinity' },
    { ph: 'X', ts: 3, dur: -2 },
    { ph: 'X', ts: '4', dur: 2 }
  ]), /no positive X\/B\/E durations/);
});

test('Chrome Trace keeps overlapping threads separate and sorts events by timestamp', () => {
  const profile = parseChromeTrace([
    { tid: 2, ph: 'X', ts: 1, dur: 5, name: 'background' },
    { tid: 1, ph: 'E', ts: 10 },
    { tid: 1, ph: 'X', ts: 1, dur: 5, name: 'parse' },
    { tid: 1, ph: 'B', ts: 0, name: 'request' }
  ]);
  assert.equal(profile.totalWeight, 15);
  assert.deepEqual([...profile.stacks], [['background', 5], ['request;parse', 5], ['request', 5]]);
});

test('250-frame stacks survive parse, diff and SVG export in all formats', () => {
  const frames = Array.from({ length: 250 }, (_, i) => `frame ${i}`);
  const profiles = [
    parseFolded(`${frames.join(';')} 5`),
    parseCpuProfile({
      nodes: frames.map((functionName, i) => ({
        id: i + 1, callFrame: { functionName }, children: i < 249 ? [i + 2] : []
      })),
      samples: [250]
    }),
    parseChromeTrace(frames.map((name, i) => ({ name, ph: 'X', ts: i, dur: 500 - i * 2 })))
  ];

  for (const profile of profiles) {
    const diff = diffProfiles(profile, profile);
    assert.equal(diff.maxDepth, 250);
    assert.equal(diff.root.subtreeDepth, 250);
    assert.match(renderDiffSvg(diff), /frame 249/);
    assert.deepEqual(diff.regressions, []);
  }
});

test('JSON symbol delimiters, spaces, quotes and backslashes survive round trips', () => {
  const root = 'handle "request"; retry';
  const leaf = String.raw`C:\project\load; "cache"`;
  const trace = parseChromeTrace([
    { name: root, ph: 'X', ts: 0, dur: 5 },
    { name: leaf, ph: 'X', ts: 1, dur: 2 }
  ]);
  const cpu = parseCpuProfile({
    nodes: [
      { id: 1, callFrame: { functionName: root }, children: [2] },
      { id: 2, callFrame: { functionName: leaf } }
    ],
    samples: [1, 2],
    timeDeltas: [3, 2]
  });
  const diff = diffProfiles(cpu, trace);
  assert.deepEqual(cpu.stacks, trace.stacks);
  assert.equal(diff.root.children.get(root).children.get(leaf).name, leaf);
  assert.equal(diff.functionDeltas.find((fn) => fn.name === leaf).callers[0].name, root);
  assert.equal(summarizeProfile(cpu).topStacks[1].leaf, leaf);
  assert.match(renderDiffSvg(diff), /handle &quot;request&quot;; retry/);
});

test('folded profiles preserve spaces, quotes and literal backslashes in names', () => {
  const before = parseFolded(String.raw`C:\\files\;worker "main thread" 2`);
  const diff = diffProfiles(before, before);
  assert.deepEqual(diff.functionDeltas.map(({ name }) => name),
    [String.raw`C:\\files` + '\\', 'worker "main thread"']);
});

test('diff handles a normalized zero-weight side with finite shares', () => {
  const empty = { unit: 'samples', totalWeight: 0, stacks: new Map() };
  const diff = diffProfiles(empty, parseFolded('main;work 3'), { normalize: true });
  assert.equal(diff.scaleAfter, 1);
  assert.equal(diff.root.deltaTotal, 3);
  assert.equal(diff.regressions[0].deltaSelfSharePct, 100);
  assert.equal(diff.overallDeltaPct, 0);
  assert.deepEqual(diffProfiles(empty, empty).functionDeltas, []);
});

test('identical profiles have zero symbol and relationship deltas', () => {
  const profile = parseFolded('main;worker 17\nmain;read 9');
  const diff = diffProfiles(profile, profile, { normalize: true });
  assert.deepEqual(diff.regressions, []);
  assert.deepEqual(diff.speedups, []);
  for (const fn of diff.functionDeltas) {
    assert.equal(fn.deltaTotal, 0);
    assert.ok([...fn.callers, ...fn.callees].every((edge) => edge.deltaTotal === 0));
  }
});

test('sandwich compares direct edges across paths, retains recursion and scales after weights', () => {
  const before = parseFolded('worker 3\nmain;worker 2\nmain;worker;worker;leaf 5');
  const after = parseFolded('other;worker;leaf 20');
  const diff = diffProfiles(before, after, { normalize: true });
  const worker = diff.functionDeltas.find((fn) => fn.name === 'worker');
  const edgeTotals = (edges) => Object.fromEntries(edges.map((edge) => [edge.name, edge.deltaTotal]));
  assert.equal(diff.scaleAfter, 0.5);
  assert.equal(worker.entry.deltaTotal, -3);
  assert.deepEqual(edgeTotals(worker.callers), { other: 10, main: -7, worker: -5 });
  assert.deepEqual(edgeTotals(worker.callees), { leaf: 5, worker: -5 });
  assert.equal(worker.deltaSelf, -5);
  assert.equal(worker.deltaTotal, -5);
});

test('seeded stack fuzzing conserves entry, caller, callee and self weights', () => {
  let seed = 0xc0ffee;
  const randomInt = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  };
  const randomProfile = () => parseFolded(Array.from({ length: 35 }, () => {
    const frames = Array.from({ length: 1 + randomInt(8) }, () => `fn ${randomInt(9)}`);
    return `${frames.join(';')} ${1 + randomInt(30)}`;
  }).join('\n'));

  for (let i = 0; i < 40; i++) {
    const before = randomProfile();
    const after = randomProfile();
    const diff = diffProfiles(before, after, { normalize: i % 2 === 0 });
    const symbols = new Map(diff.functionDeltas.map((fn) => [fn.name, fn]));
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);
    for (const fn of symbols.values()) {
      for (const [total, self] of [['beforeTotal', 'beforeSelf'], ['afterTotal', 'afterSelf'], ['deltaTotal', 'deltaSelf']]) {
        near(fn.callers.reduce((sum, edge) => sum + edge[total], fn.entry[total]), fn[total]);
        near(fn.callees.reduce((sum, edge) => sum + edge[total], fn[self]), fn[total]);
        for (const edge of fn.callees) {
          const reverse = symbols.get(edge.name).callers.find((caller) => caller.name === fn.name);
          near(edge[total], reverse[total]);
        }
      }
    }
  }
});

const comparisonRequest = { beforeRaw: 'main;parse 10', afterRaw: 'main;render 20', normalize: true };

test('worker helper and synchronous construction fallback return the same diff and Maps', async () => {
  const result = await compareProfiles(comparisonRequest, {
    createWorker() { throw new Error('Workers restricted'); }
  });
  assert.deepEqual(result, computeComparison(comparisonRequest));
  assert.equal(result.diff.root.children.get('main').afterTotal, 10);
});

test('worker reply preserves the comparison shape through structured cloning', async () => {
  let terminated = false;
  const result = await compareProfiles(comparisonRequest, {
    createWorker: () => ({
      postMessage(request) {
        queueMicrotask(() => this.onmessage({ data: structuredClone({ result: computeComparison(request) }) }));
      },
      terminate() { terminated = true; }
    })
  });
  assert.deepEqual(result, computeComparison(comparisonRequest));
  assert.equal(terminated, true);
});

test('worker load failure falls back and a cancelled job terminates', async () => {
  let terminated = 0;
  const fallback = await compareProfiles(comparisonRequest, {
    createWorker: () => ({
      postMessage() { queueMicrotask(() => this.onerror({ preventDefault() {} })); },
      terminate() { terminated += 1; }
    })
  });
  assert.deepEqual(fallback, computeComparison(comparisonRequest));
  const controller = new AbortController();
  const pending = compareProfiles(comparisonRequest, {
    signal: controller.signal,
    createWorker: () => ({ postMessage() {}, terminate() { terminated += 1; } })
  });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(terminated, 2);
});

test('worker-reported parse errors and fallback parse errors surface directly', async () => {
  const request = { ...comparisonRequest, afterRaw: 'broken' };
  assert.throws(() => computeComparison(request), /Invalid folded stack/);
  await assert.rejects(compareProfiles(request, {
    createWorker() { throw new Error('unsupported'); }
  }), /Invalid folded stack/);
  await assert.rejects(compareProfiles(comparisonRequest, {
    createWorker: () => ({
      postMessage() { this.onmessage({ data: { error: 'bad profile' } }); },
      terminate() {}
    })
  }), /bad profile/);
});

test('SVG output is deterministic across equivalent folded input orders', () => {
  const before = parseFolded('root;zeta 3\nroot;alpha 3');
  const reversed = parseFolded('root;alpha 3\nroot;zeta 3');
  const after = parseFolded('root;zeta 4\nroot;alpha 4');
  const first = renderDiffSvg(diffProfiles(before, after), { title: 'A & B' });
  assert.equal(first, renderDiffSvg(diffProfiles(reversed, after), { title: 'A & B' }));
  assert.match(first, /A &amp; B/);
});

test('CLI --normalize, --top and --json compose for ranked diff output', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracecut-flags-'));
  try {
    const before = path.join(dir, 'before.folded');
    const after = path.join(dir, 'after.folded');
    fs.writeFileSync(before, SAMPLES['ast-merge'].before);
    fs.writeFileSync(after, SAMPLES['ast-merge'].after);
    const cli = (...args) => spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' });
    const normalized = cli('diff', before, after, '--normalize', '--top', '1', '--json');
    assert.equal(normalized.status, 0, normalized.stderr);
    const data = JSON.parse(normalized.stdout);
    assert.equal(data.normalize, true);
    assert.equal(data.regressions.length, 1);
    assert.equal(data.speedups.length, 1);
    assert.equal(data.regressions[0].name, 'regexCompileFilter');
    assert.notEqual(data.regressions[0].deltaSelf, 320);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --icicle reverses frame depth orientation in stdout SVG', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracecut-icicle-'));
  try {
    const profile = path.join(dir, 'profile.folded');
    fs.writeFileSync(profile, 'main;leaf 3');
    const svg = (...flags) => {
      const result = spawnSync(process.execPath, [CLI_PATH, 'svg', profile, profile, ...flags], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return [...result.stdout.matchAll(/<g class="tc-frame">.*?<rect x="[^"]+" y="(\d+)"/g)]
        .map(([, y]) => Number(y));
    };
    const flame = svg();
    const icicle = svg('--icicle');
    assert.equal(flame.length, 3);
    assert.deepEqual(icicle, flame.toReversed());
    assert.ok(icicle[0] < icicle[1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits 1 for invalid regression flags and malformed profiles', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracecut-invalid-'));
  try {
    const bad = path.join(dir, 'bad.folded');
    fs.writeFileSync(bad, 'main invalid');
    const cli = (...args) => spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: 'utf8' });
    const flag = cli('diff', bad, bad, '--fail-on-regression', '-1');
    assert.equal(flag.status, 1);
    assert.match(flag.stderr, /non-negative percentage/);
    const malformed = cli('diff', bad, bad, '--fail-on-regression', '10');
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /Invalid folded stack line/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('folded stacks whose first frame starts with a bracket are not treated as JSON', () => {
  const parsed = parseProfile('[unknown];main;leaf 5\n');
  assert.equal(parsed.format, 'folded');
  assert.equal(parsed.totalWeight, 5);
  assert.deepEqual([...parsed.stacks], [['[unknown];main;leaf', 5]]);
  assert.throws(() => parseProfile('[{"nodes": ['), /Malformed JSON profile/);
});

test('deep folded stacks diff and render without stack overflow', () => {
  const frames = Array.from({ length: 15000 }, (_, i) => `frame ${i}`);
  const profile = parseFolded(`${frames.join(';')} 3`);
  const diff = diffProfiles(profile, profile, { normalize: true });
  assert.equal(diff.maxDepth, 15000);
  assert.equal(diff.root.subtreeDepth, 15000);

  const root = {
    depth: 0, name: 'all', path: '', beforeTotal: 1, afterTotal: 1,
    deltaTotal: 0, deltaSharePct: 0, childrenList: []
  };
  let node = root;
  for (let depth = 1; depth <= 15000; depth++) {
    const child = {
      depth, name: 'leaf', path: 'leaf', beforeTotal: 1, afterTotal: 1,
      deltaTotal: 0, deltaSharePct: 0, childrenList: []
    };
    node.childrenList.push(child);
    node = child;
  }
  const svg = renderDiffSvg({
    maxDepth: 15000, maxAbsDeltaTotal: 1, beforeTotal: 1, afterTotal: 1,
    overallDelta: 0, overallDeltaPct: 0, unit: 'samples', root
  });
  assert.match(svg, /<\/svg>$/);
});

test('CLI --version matches package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../package.json'), 'utf8'));
  const res = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), pkg.version);
});
