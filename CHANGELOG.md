# Changelog

All notable changes to `skillmd-lint` (the VS Code extension) are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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