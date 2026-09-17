# skillmd-lint (VS Code extension)

> Live `skillmd-lint` diagnostics for `SKILL.md` files.

[![CI](https://img.shields.io/github/actions/workflow/status/Mine-FNL/skillmd-lint-vscode/ci.yml?branch=main)](https://github.com/Mine-FNL/skillmd-lint-vscode/actions)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.85.0-blue.svg)](https://code.visualstudio.com/)

`skillmd-lint` runs the [`skillmd-lint`](https://pypi.org/project/skillmd-lint/)
Python package as a subprocess every time you open or save a `SKILL.md`,
surfaces the findings as native VS Code diagnostics (Errors / Warnings /
Information), and exposes a status-bar tally plus commands for workspace
scans and safe auto-fixes.

![skillmd-lint demo](./media/demo.png)

---

## Features

- ⚡ **Live diagnostics** on every `SKILL.md` open and save (debounced on
  change).
- 🩺 **Native VS Code severity mapping** — `error`, `warning`, and
  `information` levels map to the corresponding `vscode.DiagnosticSeverity`.
- 📊 **Status-bar tally** — click the status bar to lint the workspace.
- 🌐 **Workspace scan** — `skillmd-lint: Lint Workspace` lints every
  `SKILL.md` under the workspace root.
- 🛠️ **Safe auto-fixes** — `skillmd-lint: Apply Safe Fixes` removes XML
  from `description` and applies the `FRONTMATTER_TYPO_MAP` rename rules.
- 🔧 **Configurable** — set the CLI path, toggle strict / schema modes,
  pin a linter version.

## Installation

### From a `.vsix`

```bash
code --install-extension skillmd-lint-0.1.0.vsix
```

### From the Marketplace

> Marketplace publishing is intentionally deferred until the project is
> proven in production use.  Use the `.vsix` flow above until then.

### Requirements

You must have the [`skillmd-lint`](https://pypi.org/project/skillmd-lint/)
Python package on your `PATH` (the same one `skillmd-lint --help` would
find).  Install it with:

```bash
pip install skillmd-lint
```

You can override the binary location with the `skillmd-lint.path` setting.

## Configuration

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `skillmd-lint.path` | string | `skillmd-lint` | Path to the linter executable. |
| `skillmd-lint.strict` | boolean | `false` | Enable strict mode (`--strict`). |
| `skillmd-lint.schema` | boolean | `false` | Enable JSON Schema validation (`--schema`). |
| `skillmd-lint.version` | string | `1.1.0` | Pinned skillmd-lint version (`--version`). |

Example `settings.json`:

```json
{
  "skillmd-lint.path": "/opt/homebrew/bin/skillmd-lint",
  "skillmd-lint.strict": true,
  "skillmd-lint.schema": true
}
```

## Commands

| Command ID | Title | Behaviour |
| --- | --- | --- |
| `skillmd-lint.lintWorkspace` | `skillmd-lint: Lint Workspace` | Lint every `SKILL.md` under the workspace root. |
| `skillmd-lint.fix` | `skillmd-lint: Apply Safe Fixes` | Apply the documented safe fixes to the active `SKILL.md`. |

## How it works

1. The extension activates on any markdown editor but only acts on files
   named `SKILL.md`.
2. On open / save / change (debounced 400 ms), the current file's
   contents are linted via `child_process.spawn` using the CLI in
   `JSON` output mode.
3. The JSON payload is normalised — bare arrays, `{findings}`,
   `{results}`, and `{diagnostics}` envelopes are all accepted —
   and each finding becomes a `vscode.Diagnostic`.
4. The status-bar item shows the running tally.  Click it to lint the
   whole workspace.
5. The fixer runs in-memory string transforms and replaces the file
   contents via `vscode.WorkspaceEdit`.  No data is sent anywhere.

## Development

```bash
npm install            # or pnpm install
npm run compile        # builds dist/extension.js via esbuild
npm run lint           # eslint with @typescript-eslint/recommended
npm run test           # runs the Mocha suite headlessly
npm run test:vscode    # runs the suite inside the VS Code host
npm run package        # produces skillmd-lint-0.1.0.vsix
npm run dev            # watch mode
```

The source tree is intentionally compact:

```
src/
├── extension.ts          # activation + command registration
├── linter.ts             # subprocess wrapper + diagnostic mapping
├── fixer.ts              # safe auto-fixes
├── statusBar.ts          # status-bar item
└── test/
    ├── suite/index.ts       # Mocha entry
    ├── extension.test.ts    # unit tests
    └── fixtures/            # sample SKILL.md files
```

## Demo

The `media/demo.png` is a raster mock-up of the live experience:

![demo PNG](./media/demo.png)

## Contributing

1. Fork & clone.
2. `npm install`.
3. Make your change.
4. Add or update unit tests in `src/test/`.
5. `npm run ci` (compile + lint + test).
6. Open a pull request.

Please keep new fixes opt-in and conservative — anything that rewrites
user content must be documented and reviewable.

## License

MIT — see [LICENSE](./LICENSE).