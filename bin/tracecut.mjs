#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseProfile } from '../src/parser.mjs';
import { diffProfiles, summarizeProfile } from '../src/diff.mjs';
import { renderDiffSvg } from '../src/svg-export.mjs';

const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function usage() {
  return `tracecut v${VERSION} — local-first differential flamegraph profiler

Usage:
  tracecut diff <before> <after> [--top N] [--normalize] [--json] [--fail-on-regression <pct>]
  tracecut summary <profile> [--top N] [--json]
  tracecut svg <before> <after> [-o out.svg] [--title <text>] [--icicle] [--normalize]

Supported inputs:
  - Collapsed / folded stacks (perf, Go pprof, cargo-flamegraph)
  - V8 / Node.js .cpuprofile JSON
  - Chrome Trace Event JSON (X complete and B/E begin-end spans)

Exit codes:
  0  Success (or within regression threshold)
  1  Invalid arguments or malformed input
  2  Regression threshold exceeded (--fail-on-regression)
`;
}

function readProfileFile(filePath) {
  const resolved = path.resolve(filePath);
  const raw = fs.readFileSync(resolved, 'utf8');
  return parseProfile(raw);
}

function parseFlags(args) {
  const positionals = [];
  const flags = {
    top: 12,
    json: false,
    normalize: false,
    icicle: false,
    out: null,
    title: null,
    failOnRegression: null
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') {
      flags.json = true;
    } else if (a === '--normalize') {
      flags.normalize = true;
    } else if (a === '--icicle') {
      flags.icicle = true;
    } else if (a === '--top' && i + 1 < args.length) {
      flags.top = Math.max(1, Number.parseInt(args[++i], 10) || 12);
    } else if ((a === '-o' || a === '--out') && i + 1 < args.length) {
      flags.out = args[++i];
    } else if (a === '--title' && i + 1 < args.length) {
      flags.title = args[++i];
    } else if (a === '--fail-on-regression' && i + 1 < args.length) {
      const val = Number(args[++i]);
      if (!Number.isFinite(val) || val < 0) {
        throw new Error('--fail-on-regression expects a non-negative percentage');
      }
      flags.failOnRegression = val;
    } else if (a.startsWith('-')) {
      throw new Error(`Unknown flag: ${a}`);
    } else {
      positionals.push(a);
    }
  }

  return { positionals, flags };
}

function fmtSigned(num, decimals = 1) {
  const sign = num > 0 ? '+' : '';
  return `${sign}${num.toFixed(decimals)}`;
}

function runDiff(positionals, flags) {
  if (positionals.length < 2) {
    throw new Error('diff requires <before> and <after> file paths');
  }
  const before = readProfileFile(positionals[0]);
  const after = readProfileFile(positionals[1]);
  const result = diffProfiles(before, after, { normalize: flags.normalize });

  const regressions = result.regressions.slice(0, flags.top);
  const speedups = result.speedups.slice(0, flags.top);

  let breached = [];
  if (flags.failOnRegression !== null) {
    breached = result.functionDeltas.filter((fn) => {
      if (flags.normalize) {
        return fn.deltaSelfSharePct > flags.failOnRegression;
      }
      const pctOfBefore = result.beforeTotal > 0 ? (fn.deltaSelf / result.beforeTotal) * 100 : 0;
      return pctOfBefore > flags.failOnRegression;
    });
  }

  if (flags.json) {
    console.log(JSON.stringify({
      unit: result.unit,
      normalize: result.normalize,
      beforeTotal: result.beforeTotal,
      afterTotal: result.afterTotal,
      overallDelta: result.overallDelta,
      overallDeltaPct: result.overallDeltaPct,
      regressions,
      speedups,
      thresholdExceeded: breached.length > 0,
      breachedFunctions: breached.map((f) => f.name)
    }, null, 2));
  } else {
    console.log(
      `Tracecut diff (${result.unit}${result.normalize ? ', normalized' : ''}) | ` +
      `before=${result.beforeTotal.toFixed(0)} after=${result.afterTotal.toFixed(0)} ` +
      `net=${fmtSigned(result.overallDelta)} (${fmtSigned(result.overallDeltaPct)}%)`
    );
    console.log('');
    console.log('Top regressions (self delta):');
    if (regressions.length === 0) {
      console.log('  none');
    } else {
      for (const item of regressions) {
        console.log(
          `  ${fmtSigned(item.deltaSelf).padStart(9)} (${fmtSigned(item.deltaSelfSharePct, 2)}pp)  ${item.name}`
        );
      }
    }
    console.log('');
    console.log('Top speedups (self delta):');
    if (speedups.length === 0) {
      console.log('  none');
    } else {
      for (const item of speedups) {
        console.log(
          `  ${fmtSigned(item.deltaSelf).padStart(9)} (${fmtSigned(item.deltaSelfSharePct, 2)}pp)  ${item.name}`
        );
      }
    }
    if (flags.failOnRegression !== null && breached.length > 0) {
      console.error(
        `\nRegression threshold ${flags.failOnRegression}% exceeded by ${breached.length} function(s): ` +
        breached.slice(0, 5).map((b) => b.name).join(', ')
      );
    }
  }

  return breached.length > 0 ? 2 : 0;
}

function runSummary(positionals, flags) {
  if (positionals.length < 1) {
    throw new Error('summary requires <profile> file path');
  }
  const profile = readProfileFile(positionals[0]);
  const summary = summarizeProfile(profile, flags.top);

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(
      `Format: ${summary.format} | Unit: ${summary.unit} | Total: ${summary.totalWeight.toFixed(0)} | ` +
      `Samples: ${summary.sampleCount} | Stacks: ${summary.uniqueStacks}`
    );
    console.log('');
    console.log('Self-time hotspots:');
    for (const fn of summary.topFunctions) {
      console.log(
        `  ${fn.selfPct.toFixed(1).padStart(5)}% self  ${fn.totalPct.toFixed(1).padStart(5)}% total  ${fn.name}`
      );
    }
  }
  return 0;
}

function runSvg(positionals, flags) {
  if (positionals.length < 2) {
    throw new Error('svg requires <before> and <after> file paths');
  }
  const before = readProfileFile(positionals[0]);
  const after = readProfileFile(positionals[1]);
  const result = diffProfiles(before, after, { normalize: flags.normalize });
  const svg = renderDiffSvg(result, {
    title: flags.title || 'Tracecut Differential Flamegraph',
    icicle: flags.icicle
  });
  if (flags.out) {
    fs.writeFileSync(path.resolve(flags.out), svg, 'utf8');
    console.log(`Wrote differential SVG to ${flags.out}`);
  } else {
    process.stdout.write(svg + '\n');
  }
  return 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    console.log(usage());
    return 0;
  }
  if (args.includes('-v') || args.includes('--version')) {
    console.log(VERSION);
    return 0;
  }

  const [cmd, ...rest] = args;
  const { positionals, flags } = parseFlags(rest);

  if (cmd === 'diff') {
    return runDiff(positionals, flags);
  }
  if (cmd === 'summary') {
    return runSummary(positionals, flags);
  }
  if (cmd === 'svg') {
    return runSvg(positionals, flags);
  }
  throw new Error(`Unknown command "${cmd}". Run "tracecut --help" for usage.`);
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`tracecut: ${err.message}`);
  process.exitCode = 1;
}
