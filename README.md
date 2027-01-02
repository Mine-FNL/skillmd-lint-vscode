<div align="center">

# 🩺 skillmd-lint for VS Code

**Broken `SKILL.md`? See it in the Problems panel while you type — no terminal, no CI round-trip.**

[![CI](https://github.com/Mine-FNL/skillmd-lint-vscode/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Mine-FNL/skillmd-lint-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.85.0-blue.svg)](https://code.visualstudio.com/)
[![Release](https://img.shields.io/github/v/release/Mine-FNL/skillmd-lint-vscode)](https://github.com/Mine-FNL/skillmd-lint-vscode/releases/latest)

⭐ **[Star this repo](https://github.com/Mine-FNL/skillmd-lint-vscode)** if it saves you time — stars are how other SKILL.md authors find it.

</div>

Open a `SKILL.md` and the extension runs the real
[`skillmd-lint`](https://github.com/Mine-FNL/skillmd-lint) CLI in the background —
on open, on save, and as you type. Findings land in the Problems panel with the
CLI's own rule codes (`E004`, `W003`, `S001` …), and the status bar keeps a live
error / warning / info tally you can click to lint the whole workspace.

![skillmd-lint diagnostics in the Problems panel](./media/demo.png)

> `media/demo.png` is an illustrative mock-up, not a screenshot — the rule codes
> drawn in it are placeholders, not the CLI's real codes.

---

## Install

The extension is **not on the Marketplace** yet, and the published
[`v0.1.0` release](https://github.com/Mine-FNL/skillmd-lint-vscode/releases/tag/v0.1.0)
predates the CLI-compatibility fix — build the `.vsix` yourself until the next
release:

```bash
# 1. the linter itself — it is not on PyPI, install it from GitHub
pipx install git+https://github.com/Mine-FNL/skillmd-lint.git

# 2. the extension
git clone https://github.com/Mine-FNL/skillmd-lint-vscode.git
cd skillmd-lint-vscode
npm ci
npm run compile          # builds dist/extension.js (vsce repeats this via vscode:prepublish)
npm run package          # builds skillmd-lint-0.1.0.vsix
code --install-extension skillmd-lint-0.1.0.vsix
```

Then open any `SKILL.md`.

**Requirements:** VS Code `^1.85.0`, Node `>=18` to build, and the
`skillmd-lint` executable on your `PATH`. Pin a linter release with
`pipx install git+https://github.com/Mine-FNL/skillmd-lint.git@v1.5.0`. If the
executable is missing, the status bar shows an error state instead of a clean
tally — point `skillmd-lint.path` at the right binary to fix it.

## Features

- ⚡ **Live diagnostics** — lints on open, on save, and on change (debounced
  400 ms).
- 🩺 **Native severities** — the CLI's `error` / `warning` / `info` map to
  `vscode.DiagnosticSeverity` Error / Warning / Information, with the rule
  code as the diagnostic code.
- 📊 **Status-bar tally** — errors, warnings and info for the last run; click
  it to lint the workspace.
- 🌐 **Workspace scan** — `skillmd-lint: Lint Workspace` lints every
  `SKILL.md` in the workspace and reports the totals.
- 🛠️ **Safe auto-fixes** — `skillmd-lint: Apply Safe Fixes` strips XML/HTML
  tags from the front-matter `description` and renames the front-matter keys
  listed in the extension's own `FRONTMATTER_TYPO_MAP`.
- 🔧 **Configurable** — CLI path, strict mode, JSON Schema validation.

## Commands

| Command ID | Title | Behaviour |
| --- | --- | --- |
| `skillmd-lint.lintWorkspace` | `skillmd-lint: Lint Workspace` | Lint every `SKILL.md` in the workspace. |
| `skillmd-lint.fix` | `skillmd-lint: Apply Safe Fixes` | Apply the safe fixes to the active `SKILL.md`. |

## Configuration

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `skillmd-lint.path` | string | `skillmd-lint` | Path to the linter executable. |
| `skillmd-lint.strict` | boolean | `false` | Pass `--strict` (the CLI re-tags warnings as errors). |
| `skillmd-lint.schema` | boolean | `false` | Pass `--schema` (adds JSON Schema findings, `S001`…). |
| `skillmd-lint.version` | string | `1.5.0` | Informational: the CLI version this extension was verified against. The CLI has no version-pin flag, so this is never passed to it. |

Example `settings.json`:

```json
{
  "skillmd-lint.path": "/opt/homebrew/bin/skillmd-lint",
  "skillmd-lint.strict": true,
  "skillmd-lint.schema": true
}
```

## How it works

1. The extension activates on `onLanguage:markdown` but only acts on files
   named `SKILL.md`.
2. On open / save / change (debounced 400 ms) it spawns
   `skillmd-lint --format json [--strict] [--schema] <file>` with
   `child_process.spawn`.
3. The CLI answers with one object per linted path —
   `{path, looks_like_skill, passed, errors[], warnings[]}`, each finding
   carrying `code` / `severity` / `message` — which is flattened into
   `vscode.Diagnostic` objects.
4. The status-bar item shows the running tally; clicking it scans the
   workspace. A missing or crashing CLI shows an error state instead of an
   empty "clean" tally.
5. The fixer runs in-memory string transforms and applies them through
   `vscode.WorkspaceEdit`. Nothing leaves your machine.

## Known limitations

- **Not on the Marketplace.** Install a locally built `.vsix`.
- **The linter is not on PyPI.** Install it from GitHub (see [Install](#install)).
- **Findings point at the top of the file.** The CLI's JSON output carries no
  line or column, so every diagnostic is anchored at line 1.
- **The safe fixes are the extension's own.** They are not the CLI's
  `--fix`, and the extension's `FRONTMATTER_TYPO_MAP` is a small casing map
  of its own, not the CLI's typo table.
- **CI runs on a self-hosted macOS runner**, not a GitHub-hosted VM.

## Development

```bash
npm ci                 # install dependencies
npm run compile        # bundles dist/extension.js + out/test/suite via esbuild
npm run lint           # eslint, @typescript-eslint/recommended
npm test               # Mocha unit suite, no VS Code host required
npm run package        # vsce package -> skillmd-lint-0.1.0.vsix
npm run dev            # esbuild watch mode
npm run ci             # compile + lint + test
```

The source tree is intentionally compact:

```
src/
├── extension.ts             # activation + command registration
├── linter.ts                # subprocess wrapper + diagnostic mapping
├── fixer.ts                 # safe auto-fixes
├── statusBar.ts             # status-bar item
└── test/
    ├── suite/index.ts          # Mocha entry
    ├── suite/extension.test.ts  # unit tests
    ├── suite/vscode-mock.ts    # `vscode` stub used by the unit suite
    └── fixtures/               # sample SKILL.md files
```

## Contributing

1. Fork & clone.
2. `npm ci`.
3. Make your change.
4. Add or update unit tests in `src/test/`.
5. `npm run ci` (compile + lint + test).
6. Open a pull request.

Please keep new fixes opt-in and conservative — anything that rewrites user
content must be documented and reviewable.

## License

MIT — see [LICENSE](./LICENSE).
