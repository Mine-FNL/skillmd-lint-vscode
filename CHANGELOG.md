# Changelog

All notable changes to `skillmd-lint` (the VS Code extension) are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- The extension now works with the real `skillmd-lint` CLI.  It no longer
  passes `--version <value>`: the CLI defines `--version` as "print the
  version and exit", so every lint run returned zero findings.
- `parseFindings` understands the CLI's `--format json` payload — a list of
  per-file results (`{path, looks_like_skill, passed, errors[], warnings[]}`)
  whose findings carry `code` / `severity` / `message`.  Bare finding
  arrays and the `{findings}` / `{results}` / `{diagnostics}` envelopes are
  still accepted.
- A missing or crashing CLI now shows a failure state in the status bar
  instead of an empty "clean" tally.

### Changed
- `skillmd-lint.version` is informational only and is never passed to the
  CLI, which has no version-pin flag.  Its default is now `1.5.0`, the CLI
  version this extension was verified against.
- CI runs on the self-hosted macOS runner instead of `ubuntu-latest`, and
  installs dependencies with `npm ci`.

### Removed
- `npm run test:vscode` — it pointed at `out/test/runTest.js`, which is never
  built.  `npm test` runs the Mocha unit suite.

## [0.1.0] - 2026-09-17

### Added
- Activate on `onLanguage:markdown` and restrict work to `SKILL.md` files.
- Spawn the `skillmd-lint` CLI as a subprocess and parse JSON output.
- Map findings to `vscode.Diagnostic` with `Error`, `Warning`, and
  `Information` severities.
- Status-bar item showing the running tally of errors / warnings / info.
- Command `skillmd-lint.lintWorkspace` — lints every `SKILL.md` in the workspace.
- Command `skillmd-lint.fix` — applies known-safe auto-fixes:
  - Renames front-matter keys via `FRONTMATTER_TYPO_MAP`.
  - Strips XML/HTML tags from the `description` value.
- Configuration via `package.json`:
  - `skillmd-lint.path` (default `skillmd-lint`)
  - `skillmd-lint.strict` (default `false`)
  - `skillmd-lint.schema` (default `false`)
  - `skillmd-lint.version` (default `1.1.0`)
- CI workflow (`.github/workflows/ci.yml`) compiling, linting, and testing on
  push / pull request.
- Unit-test suite (Mocha) covering the linter wrapper, finding→diagnostic
  mapping, fixer safe fixes, config schema, and error paths.
