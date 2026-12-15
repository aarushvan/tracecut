# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.1] - 2026-12-16
### Added
- MIT LICENSE file.
- Median benchmark table in the README, measured with Node v24.24.0 on Apple M5.

### Changed
- CLI `--version` now reads the version from `package.json`.

### Fixed
- Folded stacks whose first frame starts with `[` are no longer treated as malformed JSON.
- Diff and SVG export handle very deep stacks without a recursion stack overflow.

## [1.1.0] - 2026-12-03
### Added
- Studio call relationship inspection for direct callers and callees.
- Worker-based Studio comparisons with a synchronous fallback.
- Benchmark script and throughput section.

## [1.0.0] - 2026-12-03
### Added
- Initial release: folded stack, V8 .cpuprofile, and Chrome Trace JSON parsing.
- Differential flamegraph computation, CLI commands, and SVG export.
- Browser Studio.
