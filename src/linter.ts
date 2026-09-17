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
  findings?: LintFinding[];
  results?: LintFinding[];
  diagnostics?: LintFinding[];
}

const CONFIG_KEYS = {
  path: "skillmd-lint.path",
  strict: "skillmd-lint.strict",
  schema: "skillmd-lint.schema",
  version: "skillmd-lint.version",
} as const;

export class Linter {
  private readonly diagnosticCollection: vscode.DiagnosticCollection;
  /** Path → in-flight Promise (used to coalesce duplicate requests). */
  private readonly inflight: Map<string, Promise<LinterResult>> = new Map();

  constructor(private readonly context: vscode.ExtensionContext) {
    this.diagnosticCollection = vscode.languages.createDiagnosticCollection("skillmd-lint");
    this.context.subscriptions.push(this.diagnosticCollection);
  }

  publishDiagnostics(uri: vscode.Uri, diagnostics: vscode.Diagnostic[]): void {
    this.diagnosticCollection.set(uri, diagnostics);
  }

  clearDiagnostics(uri: vscode.Uri): void {
    this.diagnosticCollection.delete(uri);
  }

  clearAll(): void {
    this.diagnosticCollection.clear();
  }

  async lintFile(filePath: string): Promise<LinterResult> {
    const cached = this.inflight.get(filePath);
    if (cached) {
      return cached;
    }
    const p = this.runLint(filePath).finally(() => {
      this.inflight.delete(filePath);
    });
    this.inflight.set(filePath, p);
    return p;
  }

  private async runLint(filePath: string): Promise<LinterResult> {
    const config = this.readConfig();
    const argv = this.buildArgv(filePath, config);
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
    const cfg = vscode.workspace.getConfiguration("skillmd-lint");
    return {
      path: (cfg.get<string>(CONFIG_KEYS.path) || "skillmd-lint").trim() || "skillmd-lint",
      strict: !!cfg.get<boolean>(CONFIG_KEYS.strict),
      schema: !!cfg.get<boolean>(CONFIG_KEYS.schema),
      version: cfg.get<string>(CONFIG_KEYS.version) || "1.1.0",
    };
  }

  private buildArgv(filePath: string, config: LinterConfig): string[] {
    const argv: string[] = ["--format", "json"];
    if (config.strict) {
      argv.push("--strict");
    }
    if (config.schema) {
      argv.push("--schema");
    }
    if (config.version) {
      argv.push("--version", config.version);
    }
    argv.push(filePath);
    return argv;
  }
}

export interface LinterConfig {
  path: string;
  strict: boolean;
  schema: boolean;
  version: string;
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
 * Parse findings from the CLI's JSON output.  The CLI may emit either a bare
 * array, an object with `findings`, or an object with `results` /
 * `diagnostics`.  Anything else yields an empty list.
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
    return normalizeArray(parsed);
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as RawJsonShape;
    if (Array.isArray(obj.findings)) {
      return normalizeArray(obj.findings);
    }
    if (Array.isArray(obj.results)) {
      return normalizeArray(obj.results);
    }
    if (Array.isArray(obj.diagnostics)) {
      return normalizeArray(obj.diagnostics);
    }
  }
  return [];
}

function normalizeArray(arr: unknown[]): LintFinding[] {
  const out: LintFinding[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const f = item as Partial<LintFinding> & Record<string, unknown>;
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

/**
 * Convenience helper used by `extension.ts`.  Lints a single document and
 * returns a `LinterResult`.  Uses the given `Linter` instance so callers
 * share the diagnostic collection.
 */
export async function lintFile(
  linter: Linter,
  document: vscode.TextDocument
): Promise<LinterResult> {
  const filePath = document.uri.fsPath;
  if (!filePath || !fs.existsSync(filePath)) {
    // unsaved or virtual — fall back to writing to disk in a tmp dir
    const tmpPath = path.join(os.tmpdir(), `skillmd-${Date.now()}.md`);
    await fs.promises.writeFile(tmpPath, document.getText(), "utf8");
    try {
      return await linter.lintFile(tmpPath);
    } finally {
      fs.promises.unlink(tmpPath).catch(() => undefined);
    }
  }
  return linter.lintFile(filePath);
}