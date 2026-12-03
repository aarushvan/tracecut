import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseProfile, parseFolded, parseCpuProfile, parseChromeTrace } from '../src/parser.mjs';
import { diffProfiles, summarizeProfile } from '../src/diff.mjs';
import { renderDiffSvg } from '../src/svg-export.mjs';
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
