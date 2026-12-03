# tracecut

[![CI](https://github.com/aarushvan/tracecut/actions/workflows/ci.yml/badge.svg)](https://github.com/aarushvan/tracecut/actions/workflows/ci.yml)

Local-first differential flamegraph and execution-trace profiler for systems code.

- **Live Web Studio:** https://aarushvan.github.io/tracecut/app.html (overview at https://aarushvan.github.io/tracecut/)
- **Zero uploads:** Parses traces strictly in browser memory or local Node.js with zero external npm dependencies.
- **Supported formats:**
  - Collapsed / folded stacks (`perf`, Go `pprof`, `cargo-flamegraph`)
  - V8 / Node.js `.cpuprofile` JSON
  - Chrome Trace Event JSON (`X` complete spans and per-thread `B`/`E` stacks)

## CLI Usage

Requires Node.js >= 20 with no external packages installed.

```bash
# Inspect single-profile hotspots
node bin/tracecut.mjs summary before.cpuprofile --top 10

# Compare before vs after and fail CI (exit 2) when any symbol regresses over 5pp
node bin/tracecut.mjs diff before.folded after.folded --normalize --fail-on-regression 5

# Machine-readable JSON diff
node bin/tracecut.mjs diff before.json after.json --json

# Export standalone differential SVG flamegraph
node bin/tracecut.mjs svg before.folded after.folded -o diff.svg
```

### Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success or within `--fail-on-regression` threshold |
| `1` | Invalid CLI arguments or malformed trace input |
| `2` | Regression budget exceeded |

## Browser Studio (`app.html`)

- Drag and drop two trace files (`before` and `after`) or paste raw trace text
- Built-in sample comparisons (`ast-merge`, `http-parser`)
- Interactive HiDPI Canvas flamegraph and icicle views with click-to-zoom breadcrumbs (`Esc` resets zoom)
- Live symbol search with branch share readout, normalized share toggle, ranked regressions/speedups tables, and 1-click SVG/JSON export

## Development

```bash
npm test
```

## License

MIT
