/**
 * Linter — subprocess wrapper around the skillmd-lint Python CLI.
 *
 * Exposes a single `Linter` class which knows how to:
 *   - read the current VS Code configuration
 *   - spawn the CLI as a child process
 *   - parse the JSON output into a `LinterResult`
 *   - convert findings to `vscode.Diagnostic` objects
 */

import { spawn } from "child_process";
import * as os from "os";
import * as path from "path";
import * as fs from "fs";
import * as vscode from "vscode";

export type LintSeverity = "error" | "warning" | "info";

export interface LintFinding {
  /** Stable rule id (e.g. "FRONTMATTER_REQUIRED"). */
  ruleId: string;
  /** "error" | "warning" | "info". */
  severity: LintSeverity;
  /** Human-readable message. */
  message: string;
  /** 1-based line number, when known. */
  line?: number;
  /** 1-based column, when known. */
  column?: number;
  /** Optional source location string. */
  source?: string;
}

interface InflightState {
  /** The lint currently running for this path. */
  running: Promise<LinterResult>;
  /** A re-run queued behind `running`; shared by further requests. */
  queued: Promise<LinterResult> | null;
}

export interface LinterResult {
  diagnostics: vscode.Diagnostic[];
  /** True when the CLI exited with a non-zero status. */
  crashed: boolean;
  /** Exit reason (only set when crashed). */
  error?: string;
  /** Raw JSON findings (may be empty). */
  findings: LintFinding[];
}

interface RawJsonShape {
  findings?: unknown[];
  results?: unknown[];
  diagnostics?: unknown[];
  errors?: unknown[];
  warnings?: unknown[];
}

/** Setting keys, relative to the `skillmd-lint` configuration section. */
const CONFIG_KEYS = {
  path: "path",
  strict: "strict",
  schema: "schema",
  version: "version",
} as const;

export class Linter {
  private readonly diagnosticCollection: vscode.DiagnosticCollection;
  /** Path → in-flight lint state: a running lint plus at most one queued re-run. */
  private readonly inflight: Map<string, InflightState> = new Map();
  /** URI path → diagnostics currently published, for workspace-wide tallies. */
  private readonly published: Map<string, vscode.Diagnostic[]> = new Map();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.diagnosticCollection = vscode.languages.createDiagnosticCollection("skillmd-lint");
    this.context.subscriptions.push(this.diagnosticCollection);
  }

  publishDiagnostics(uri: vscode.Uri, diagnostics: vscode.Diagnostic[]): void {
    this.published.set(uri.fsPath, diagnostics);
    this.diagnosticCollection.set(uri, diagnostics);
  }

  clearDiagnostics(uri: vscode.Uri): void {
    this.published.delete(uri.fsPath);
    this.diagnosticCollection.delete(uri);
  }

  clearAll(): void {
    this.published.clear();
    this.diagnosticCollection.clear();
  }

  /** Every diagnostic currently published, across all documents. */
  allDiagnostics(): vscode.Diagnostic[] {
    return [...this.published.values()].flat();
  }

  async lintFile(filePath: string): Promise<LinterResult> {
    const state = this.inflight.get(filePath);
    if (state) {
      if (state.queued) {
        // A re-run is already queued; it lints the newest content.
        return state.queued;
      }
      // A lint is running for this path: queue a trailing re-run so
      // changes made while it runs are not lost.
      const queued = state.running.then(() => this.runLint(filePath));
      state.queued = queued;
      queued.then(() => {
        if (this.inflight.get(filePath) === state) {
          this.inflight.delete(filePath);
        }
      });
      return queued;
    }
    const running = this.runLint(filePath);
    const entry: InflightState = { running, queued: null };
    this.inflight.set(filePath, entry);
    running.then(() => {
      const current = this.inflight.get(filePath);
      if (current === entry && !current.queued) {
        this.inflight.delete(filePath);
      }
    });
    return running;
  }

  private async runLint(filePath: string): Promise<LinterResult> {
    const config = this.readConfig();
    const argv = buildArgv(filePath, config);
    try {
      const { stdout, stderr, code } = await spawnProcess(config.path, argv);
      if (code !== 0 && !stdout.trim()) {
        return {
          diagnostics: [],
          crashed: true,
          error: stderr.trim() || `skillmd-lint exited with code ${code}`,
          findings: [],
        };
      }
      const findings = parseFindings(stdout);
      const diagnostics = findings.map(findingToDiagnostic);
      return { diagnostics, crashed: false, findings };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        diagnostics: [],
        crashed: true,
        error: message,
        findings: [],
      };
    }
  }

  private readConfig(): LinterConfig {
    // `getConfiguration(section)` already scopes the lookup, so the keys are
    // section-relative: `get("path")` reads `skillmd-lint.path`.
    const cfg = vscode.workspace.getConfiguration("skillmd-lint");
    return {
      path: (cfg.get<string>(CONFIG_KEYS.path) || "skillmd-lint").trim() || "skillmd-lint",
      strict: !!cfg.get<boolean>(CONFIG_KEYS.strict),
      schema: !!cfg.get<boolean>(CONFIG_KEYS.schema),
      version: cfg.get<string>(CONFIG_KEYS.version) || "1.1.0",
    };
  }

}

export interface LinterConfig {
  path: string;
  strict: boolean;
  schema: boolean;
  /** Informational only — never passed to the CLI.  See `buildArgv`. */
  version: string;
}

/**
 * Build the argument vector for one `skillmd-lint` invocation.
 *
 * `--version` is deliberately never passed: the CLI defines it as
 * `action="version"`, so it prints the version and exits before linting
 * anything.  The `skillmd-lint.version` setting is therefore informational.
 */
export function buildArgv(filePath: string, config: LinterConfig): string[] {
  const argv: string[] = ["--format", "json"];
  if (config.strict) {
    argv.push("--strict");
  }
  if (config.schema) {
    argv.push("--schema");
  }
  argv.push(filePath);
  return argv;
}

export function spawnProcess(
  command: string,
  args: string[]
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      reject(err);
      return;
    }
    child.stdout?.on("data", (b: Buffer) => (stdout += b.toString("utf8")));
    child.stderr?.on("data", (b: Buffer) => (stderr += b.toString("utf8")));
    child.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ stdout, stderr, code: code ?? -1 });
    });
  });
}

/**
 * Parse findings from the CLI's JSON output.
 *
 * `skillmd-lint --format json` emits one object per linted path:
 *
 * ```json
 * [{"path": "SKILL.md", "looks_like_skill": true, "passed": false,
 *   "errors":   [{"code": "E004", "severity": "error", "message": "…", "path": null}],
 *   "warnings": [{"code": "W003", "severity": "warning", "message": "…", "path": null}]}]
 * ```
 *
 * A bare array of findings and the `{findings}` / `{results}` /
 * `{diagnostics}` envelopes are still accepted.  Anything else yields an
 * empty list.
 */
export function parseFindings(raw: string): LintFinding[] {
  const text = raw.trim();
  if (!text) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }

  if (Array.isArray(parsed)) {
    const out: LintFinding[] = [];
    for (const item of parsed) {
      out.push(...(isResultObject(item) ? findingsFromResult(item) : normalizeArray([item])));
    }
    return out;
  }

  if (parsed && typeof parsed === "object") {
    const obj = parsed as RawJsonShape;
    if (isResultObject(obj)) {
      return findingsFromResult(obj);
    }
    for (const key of ["findings", "results", "diagnostics"] as const) {
      const value = obj[key];
      if (Array.isArray(value)) {
        return normalizeArray(value);
      }
    }
  }
  return [];
}

/** True for a per-file result object, i.e. one carrying `errors` / `warnings`. */
function isResultObject(item: unknown): item is RawJsonShape {
  if (!item || typeof item !== "object") {
    return false;
  }
  const obj = item as RawJsonShape;
  return Array.isArray(obj.errors) || Array.isArray(obj.warnings);
}

function findingsFromResult(result: RawJsonShape): LintFinding[] {
  const out: LintFinding[] = [];
  for (const key of ["errors", "warnings"] as const) {
    const value = result[key];
    if (Array.isArray(value)) {
      out.push(...normalizeArray(value));
    }
  }
  return out;
}

function normalizeArray(arr: unknown[]): LintFinding[] {
  const out: LintFinding[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const f = item as Partial<LintFinding> & Record<string, unknown>;
    // The CLI emits `code`; `ruleId` / `id` are accepted for compatibility.
    if (!f.ruleId && typeof f.code === "string") {
      f.ruleId = f.code;
    }
    if (!f.ruleId && typeof f.id === "string") {
      f.ruleId = f.id;
    }
    if (!f.message && typeof f.msg === "string") {
      f.message = f.msg;
    }
    if (!f.severity && typeof f.level === "string") {
      f.severity = normalizeSeverity(f.level);
    }
    if (typeof f.ruleId !== "string" || typeof f.message !== "string") {
      continue;
    }
    out.push({
      ruleId: f.ruleId,
      severity: normalizeSeverity(f.severity),
      message: f.message,
      line: typeof f.line === "number" ? f.line : undefined,
      column: typeof f.column === "number" ? f.column : undefined,
      source: typeof f.source === "string" ? f.source : undefined,
    });
  }
  return out;
}

function normalizeSeverity(input: unknown): LintSeverity {
  if (typeof input !== "string") {
    return "warning";
  }
  const lower = input.toLowerCase();
  if (lower === "error" || lower === "fatal") {
    return "error";
  }
  if (lower === "info" || lower === "information" || lower === "note") {
    return "info";
  }
  return "warning";
}

/**
 * Convert a `LintFinding` into a `vscode.Diagnostic`.  The position is
 * clamped to the document range when callers pass the document along.
 */
export function findingToDiagnostic(f: LintFinding): vscode.Diagnostic {
  const line = Math.max(0, (f.line ?? 1) - 1);
  const column = Math.max(0, (f.column ?? 1) - 1);
  const range = new vscode.Range(line, column, line, column);
  const severity = toDiagnosticSeverity(f.severity);
  const diag = new vscode.Diagnostic(range, f.message, severity);
  diag.source = "skillmd-lint";
  diag.code = f.ruleId;
  return diag;
}

function toDiagnosticSeverity(s: LintSeverity): vscode.DiagnosticSeverity {
  switch (s) {
    case "error":
      return vscode.DiagnosticSeverity.Error;
    case "info":
      return vscode.DiagnosticSeverity.Information;
    case "warning":
    default:
      return vscode.DiagnosticSeverity.Warning;
  }
}

let tempCounter = 0;

/**
 * Convenience helper used by `extension.ts`.  Lints the editor buffer of a
 * single document and returns a `LinterResult`.  Uses the given `Linter`
 * instance so callers share the diagnostic collection.
 *
 * The CLI has no stdin mode, so the buffer text is written to a unique temp
 * file and linted there; the caller publishes the findings against the
 * document.  Linting the buffer (never the file on disk) keeps as-you-type
 * diagnostics in step with unsaved edits.
 */
export async function lintFile(
  linter: Linter,
  document: vscode.TextDocument
): Promise<LinterResult> {
  tempCounter += 1;
  const tmpPath = path.join(os.tmpdir(), `skillmd-${Date.now()}-${tempCounter}.md`);
  await fs.promises.writeFile(tmpPath, document.getText(), "utf8");
  try {
    return await linter.lintFile(tmpPath);
  } finally {
    fs.promises.unlink(tmpPath).catch(() => undefined);
  }
}