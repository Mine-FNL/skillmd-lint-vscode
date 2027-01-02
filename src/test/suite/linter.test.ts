/**
 * Unit tests for the `Linter` class and the exported `lintFile` helper.
 *
 * The CLI subprocess is replaced with a tiny Node script written into a
 * temp directory, so every outcome (clean JSON, non-zero exit, crash,
 * spawn failure) is deterministic and the real `skillmd-lint` is never run.
 */

import { strict as assert } from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as vscode from "vscode";

import {
  Linter,
  LinterConfig,
  findingToDiagnostic,
  lintFile,
  parseFindings,
  spawnProcess,
} from "../../linter";

/* ---------------------------- mock access ---------------------------- */

interface MockDiagnosticCollection {
  entries: Map<unknown, unknown[]>;
  disposed: boolean;
  set(uri: unknown, diagnostics: unknown[]): void;
  delete(uri: unknown): void;
  clear(): void;
  dispose(): void;
}

interface MockApi {
  state: {
    config: Record<string, unknown>;
    diagnosticCollections: MockDiagnosticCollection[];
  };
  reset(): void;
}

const mock = (vscode as unknown as { __mock: MockApi }).__mock;

/* ---------------------------- fixtures ---------------------------- */

const RAW_RESULT = {
  path: "/tmp/SKILL.md",
  looks_like_skill: true,
  passed: false,
  errors: [{ code: "E004", severity: "error", message: "name must be kebab-case", path: null }],
  warnings: [{ code: "W003", severity: "warning", message: "body is short", path: null }],
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skillmd-linter-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeSkillFile(dir: string, name = "SKILL.md", content = "---\nname: demo\n---\n"): string {
  const filePath = path.join(dir, name);
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

function makeLinter(): { linter: Linter; subscriptions: unknown[] } {
  const subscriptions: unknown[] = [];
  const context = { subscriptions } as unknown as vscode.ExtensionContext;
  const linter = new Linter(context);
  return { linter, subscriptions };
}

interface LinterInternals {
  readConfig(): LinterConfig;
}

function readConfigOf(linter: Linter): LinterConfig {
  return (linter as unknown as LinterInternals).readConfig();
}

function fakeDocument(fsPath: string, text: string): vscode.TextDocument {
  return { uri: { fsPath }, getText: () => text } as unknown as vscode.TextDocument;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("timed out waiting for condition");
    }
    await sleep(10);
  }
}

/* -------------------------- fake CLI helper -------------------------- */

interface FakeCliOptions {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  delayMs?: number;
}

interface FakeCli {
  command: string;
  argvLog: string;
  inputLog: string;
  /** One entry per invocation with the argv the CLI received. */
  calls(): string[][];
}

function makeFakeCli(dir: string, name: string, options: FakeCliOptions = {}): FakeCli {
  const command = path.join(dir, name);
  const argvLog = path.join(dir, `${name}.argv.log`);
  const inputLog = path.join(dir, `${name}.input.log`);
  const delayMs = options.delayMs ?? 0;
  const script = [
    `#!${process.execPath}`,
    'const fs = require("fs");',
    "const argv = process.argv.slice(2);",
    `fs.appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(argv) + "\\n");`,
    "const target = argv[argv.length - 1];",
    `if (target && fs.existsSync(target)) fs.writeFileSync(${JSON.stringify(inputLog)}, fs.readFileSync(target, "utf8"));`,
    `const payload = ${JSON.stringify(options.stdout ?? "")};`,
    `const errText = ${JSON.stringify(options.stderr ?? "")};`,
    "const finish = () => {",
    "  if (payload) process.stdout.write(payload);",
    "  if (errText) process.stderr.write(errText);",
    `  process.exitCode = ${options.exitCode ?? 0};`,
    "};",
    `if (${delayMs} > 0) setTimeout(finish, ${delayMs}); else finish();`,
    "",
  ].join("\n");
  fs.writeFileSync(command, script, { mode: 0o755 });
  return {
    command,
    argvLog,
    inputLog,
    calls: () =>
      fs.existsSync(argvLog)
        ? fs
            .readFileSync(argvLog, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [],
  };
}

/* ------------------------------- setup ------------------------------- */

beforeEach(() => {
  mock.reset();
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop() as string;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------ Linter diagnostics ------------------------ */

describe("Linter diagnostic collection", () => {
  it("creates a diagnostic collection and registers it in context.subscriptions", () => {
    makeLinter();
    assert.equal(mock.state.diagnosticCollections.length, 1);
    const collection = mock.state.diagnosticCollections[0];
    assert.equal(collection.disposed, false);
    assert.equal(collection.entries.size, 0);
  });

  it("keeps the collection as the first subscription", () => {
    const { subscriptions } = makeLinter();
    assert.equal(subscriptions.length, 1);
    assert.equal(subscriptions[0], mock.state.diagnosticCollections[0]);
  });

  it("publishes diagnostics per uri, clears one uri, then clears all", () => {
    const { linter } = makeLinter();
    const collection = mock.state.diagnosticCollections[0];
    const uriA = vscode.Uri.file("/tmp/a/SKILL.md");
    const uriB = vscode.Uri.file("/tmp/b/SKILL.md");
    const diag = findingToDiagnostic({
      ruleId: "E004",
      severity: "error",
      message: "bad name",
      line: 2,
      column: 3,
    });

    linter.publishDiagnostics(uriA, [diag]);
    linter.publishDiagnostics(uriB, []);
    assert.deepEqual(collection.entries.get(uriA), [diag]);
    assert.deepEqual(collection.entries.get(uriB), []);
    assert.equal(collection.entries.size, 2);

    linter.clearDiagnostics(uriA);
    assert.equal(collection.entries.has(uriA), false);
    assert.equal(collection.entries.has(uriB), true);

    linter.clearAll();
    assert.equal(collection.entries.size, 0);
  });
});

/* --------------------------- Linter config --------------------------- */


  it("reports every published diagnostic across documents", () => {
    const { linter } = makeLinter();
    const uriA = vscode.Uri.file("/tmp/a/SKILL.md");
    const uriB = vscode.Uri.file("/tmp/b/SKILL.md");
    const error = findingToDiagnostic({
      ruleId: "E004",
      severity: "error",
      message: "bad name",
    });
    const warning = findingToDiagnostic({
      ruleId: "W003",
      severity: "warning",
      message: "short body",
    });

    assert.deepEqual(linter.allDiagnostics(), []);
    linter.publishDiagnostics(uriA, [error]);
    linter.publishDiagnostics(uriB, [warning]);
    assert.deepEqual(linter.allDiagnostics(), [error, warning]);

    linter.clearDiagnostics(uriA);
    assert.deepEqual(linter.allDiagnostics(), [warning]);

    linter.clearAll();
    assert.deepEqual(linter.allDiagnostics(), []);
  });

describe("Linter.readConfig", () => {
  it("falls back to defaults when nothing is configured", () => {
    const { linter } = makeLinter();
    assert.deepEqual(readConfigOf(linter), {
      path: "skillmd-lint",
      strict: false,
      schema: false,
      version: "1.1.0",
    });
  });

  it("returns the configured values when present", () => {
    const { linter } = makeLinter();
    mock.state.config["skillmd-lint.path"] = "/opt/bin/skillmd-lint";
    mock.state.config["skillmd-lint.strict"] = true;
    mock.state.config["skillmd-lint.schema"] = true;
    mock.state.config["skillmd-lint.version"] = "2.3.4";
    assert.deepEqual(readConfigOf(linter), {
      path: "/opt/bin/skillmd-lint",
      strict: true,
      schema: true,
      version: "2.3.4",
    });
  });

  it("trims the path and falls back to skillmd-lint when blank", () => {
    const { linter } = makeLinter();
    const cases: [string, string][] = [
      ["", "skillmd-lint"],
      ["   ", "skillmd-lint"],
      [" /opt/bin/skillmd-lint ", "/opt/bin/skillmd-lint"],
    ];
    for (const [raw, expected] of cases) {
      mock.state.config["skillmd-lint.path"] = raw;
      assert.equal(readConfigOf(linter).path, expected);
    }
  });

  it("coerces non-boolean strict/schema settings with !!", () => {
    const { linter } = makeLinter();
    mock.state.config["skillmd-lint.strict"] = "yes";
    mock.state.config["skillmd-lint.schema"] = 0;
    assert.deepEqual(
      { strict: readConfigOf(linter).strict, schema: readConfigOf(linter).schema },
      { strict: true, schema: false }
    );

    mock.state.config["skillmd-lint.strict"] = 0;
    mock.state.config["skillmd-lint.schema"] = "on";
    assert.deepEqual(
      { strict: readConfigOf(linter).strict, schema: readConfigOf(linter).schema },
      { strict: false, schema: true }
    );
  });

  it("falls back to 1.1.0 when version is unset, empty, or null", () => {
    const { linter } = makeLinter();
    delete mock.state.config["skillmd-lint.version"];
    assert.equal(readConfigOf(linter).version, "1.1.0");
    for (const raw of ["", null]) {
      mock.state.config["skillmd-lint.version"] = raw;
      assert.equal(readConfigOf(linter).version, "1.1.0");
    }
    mock.state.config["skillmd-lint.version"] = "2.0.0";
    assert.equal(readConfigOf(linter).version, "2.0.0");
  });
});

/* ---------------------------- Linter.runLint ---------------------------- */

describe("Linter.lintFile (runLint outcomes)", () => {
  it("spawns the CLI with --format json and the target path and maps findings", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-ok.js", { stdout: JSON.stringify([RAW_RESULT]) });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, false);
    assert.equal(result.error, undefined);
    assert.equal(result.findings.length, 2);
    assert.equal(result.findings[0].ruleId, "E004");
    assert.equal(result.diagnostics.length, 2);
    const [first, second] = result.diagnostics;
    assert.equal(first.message, "name must be kebab-case");
    assert.equal(first.severity, vscode.DiagnosticSeverity.Error);
    assert.equal(first.source, "skillmd-lint");
    assert.equal(first.code, "E004");
    assert.equal(first.range.start.line, 0);
    assert.equal(second.severity, vscode.DiagnosticSeverity.Warning);
    assert.equal(second.code, "W003");
    assert.deepEqual(cli.calls(), [["--format", "json", target]]);
  });

  it("maps info-severity findings from a diagnostics envelope to Information", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-info.js", {
      stdout: JSON.stringify({
        diagnostics: [{ code: "I001", severity: "info", message: "consider adding examples" }],
      }),
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, false);
    assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].ruleId, "I001");
    assert.equal(result.findings[0].severity, "info");
    assert.equal(result.diagnostics[0].severity, vscode.DiagnosticSeverity.Information);
    assert.equal(result.diagnostics[0].code, "I001");
  });

  it("adds --strict and --schema to the CLI argv when configured", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-flags.js", { stdout: "[]" });
    mock.state.config["skillmd-lint.path"] = cli.command;
    mock.state.config["skillmd-lint.strict"] = true;
    mock.state.config["skillmd-lint.schema"] = true;
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, false);
    assert.deepEqual(cli.calls(), [["--format", "json", "--strict", "--schema", target]]);
    assert.ok(!cli.calls()[0].includes("--version"));
  });

  it("queues a trailing re-run for the same path and cleans up after completion", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const other = makeSkillFile(dir, "OTHER.md");
    const cli = makeFakeCli(dir, "cli-slow.js", {
      stdout: JSON.stringify([RAW_RESULT]),
      delayMs: 60,
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const first = linter.lintFile(target);
    const second = linter.lintFile(target);
    const third = linter.lintFile(other);

    const [r1, r2, r3] = await Promise.all([first, second, third]);
    assert.deepEqual(r1.findings, r2.findings);
    assert.equal(r1.findings.length, 2);
    assert.equal(r3.findings.length, 2);
    // The second request must not reuse the in-flight run: it queues its own.
    assert.equal(cli.calls().length, 3);

    const afterCompletion = await linter.lintFile(target);
    assert.equal(afterCompletion.findings.length, 2);
    const calls = cli.calls();
    assert.equal(calls.length, 4);
    assert.equal(calls.filter((argv) => argv[argv.length - 1] === target).length, 3);
    assert.equal(calls.filter((argv) => argv[argv.length - 1] === other).length, 1);
  });

  it("re-lints content changed while a lint is in flight", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir, "SKILL.md", "VERSION-A\n");
    const cli = makeFakeCli(dir, "cli-slow-follow.js", {
      stdout: JSON.stringify([RAW_RESULT]),
      delayMs: 150,
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const first = linter.lintFile(target);
    fs.writeFileSync(target, "VERSION-B\n", "utf8");
    const second = linter.lintFile(target);

    const [r1, r2] = await Promise.all([first, second]);
    assert.equal(r1.crashed, false);
    assert.equal(r2.crashed, false);
    assert.equal(cli.calls().length, 2, "the follow-up request must trigger its own lint");
    assert.equal(fs.readFileSync(cli.inputLog, "utf8"), "VERSION-B\n");
  });

  it("shares an already queued re-run instead of queueing another", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-slow-shared.js", {
      stdout: JSON.stringify([RAW_RESULT]),
      delayMs: 120,
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const first = linter.lintFile(target);
    const second = linter.lintFile(target);
    const third = linter.lintFile(target);

    const results = await Promise.all([first, second, third]);
    for (const result of results) {
      assert.equal(result.findings.length, 2);
    }
    assert.equal(cli.calls().length, 2, "the third request shares the queued re-run");
  });

  it("reports a crashed result with the stderr message on non-zero exit and empty stdout", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-crash.js", {
      stderr: "Traceback: boom\n",
      exitCode: 2,
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, true);
    assert.equal(result.error, "Traceback: boom");
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.diagnostics, []);
  });

  it("falls back to an exit-code message when a crashed CLI writes nothing to stderr", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-silent-crash.js", { exitCode: 3 });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, true);
    assert.equal(result.error, "skillmd-lint exited with code 3");
    assert.deepEqual(result.findings, []);
  });

  it("still parses JSON findings when the CLI exits non-zero with stdout", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    const cli = makeFakeCli(dir, "cli-nonzero-json.js", {
      stdout: JSON.stringify([RAW_RESULT]),
      stderr: "warning: noisy\n",
      exitCode: 1,
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, false);
    assert.equal(result.findings.length, 2);
    assert.equal(result.diagnostics.length, 2);
    assert.equal(result.diagnostics[0].code, "E004");
  });

  it("reports a crashed result when the executable does not exist", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir);
    mock.state.config["skillmd-lint.path"] = path.join(dir, "missing-cli");
    const { linter } = makeLinter();

    const result = await linter.lintFile(target);

    assert.equal(result.crashed, true);
    assert.match(result.error ?? "", /ENOENT/);
    assert.deepEqual(result.findings, []);
    assert.deepEqual(result.diagnostics, []);
  });

  it("defaults to the skillmd-lint command when path is unset or blank", async () => {
    const emptyBin = makeTempDir();
    const originalPath = process.env.PATH;
    process.env.PATH = emptyBin;
    try {
      const { linter } = makeLinter();
      const missing = path.join(emptyBin, "SKILL.md");

      const unset = await linter.lintFile(missing);
      assert.equal(unset.crashed, true);
      assert.match(unset.error ?? "", /spawn skillmd-lint ENOENT/);

      mock.state.config["skillmd-lint.path"] = "   ";
      const blank = await linter.lintFile(missing);
      assert.equal(blank.crashed, true);
      assert.match(blank.error ?? "", /spawn skillmd-lint ENOENT/);
    } finally {
      process.env.PATH = originalPath;
    }
  });
});

/* ------------------------- exported lintFile() ------------------------- */

describe("lintFile helper", () => {
  it("lints the editor buffer rather than the file on disk", async () => {
    const dir = makeTempDir();
    const target = makeSkillFile(dir, "SKILL.md", "on-disk content\n");
    const cli = makeFakeCli(dir, "cli-existing.js", {
      stdout: JSON.stringify([RAW_RESULT]),
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await lintFile(linter, fakeDocument(target, "dirty editor buffer\n"));

    assert.equal(result.crashed, false);
    assert.equal(result.findings.length, 2);
    const argv = cli.calls()[0];
    const lintedPath = argv[argv.length - 1];
    assert.notEqual(lintedPath, target);
    assert.match(path.basename(lintedPath), /^skillmd-\d+-\d+\.md$/);
    assert.equal(fs.readFileSync(cli.inputLog, "utf8"), "dirty editor buffer\n");
    assert.equal(fs.readFileSync(target, "utf8"), "on-disk content\n");
  });

  it("writes an unsaved document to a temp file, lints it, and removes it", async () => {
    const dir = makeTempDir();
    const content = "---\nname: unsaved-skill\n---\nbody\n";
    const cli = makeFakeCli(dir, "cli-unsaved.js", {
      stdout: JSON.stringify([RAW_RESULT]),
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await lintFile(linter, fakeDocument("", content));

    assert.equal(result.crashed, false);
    assert.equal(result.findings.length, 2);
    const calls = cli.calls();
    assert.equal(calls.length, 1);
    const argv = calls[0];
    const lintedPath = argv[argv.length - 1];
    assert.equal(path.dirname(lintedPath), path.resolve(os.tmpdir()));
    assert.match(path.basename(lintedPath), /^skillmd-\d+-\d+\.md$/);
    assert.equal(fs.readFileSync(cli.inputLog, "utf8"), content);
    await waitFor(() => !fs.existsSync(lintedPath));
    assert.equal(fs.existsSync(lintedPath), false);
  });

  it("falls back to a temp file when the document path does not exist yet", async () => {
    const dir = makeTempDir();
    const content = "virtual buffer\n";
    const missingPath = path.join(dir, "not-yet-saved", "SKILL.md");
    const cli = makeFakeCli(dir, "cli-virtual.js", {
      stdout: JSON.stringify([RAW_RESULT]),
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await lintFile(linter, fakeDocument(missingPath, content));

    assert.equal(result.findings.length, 2);
    const argv = cli.calls()[0];
    const lintedPath = argv[argv.length - 1];
    assert.notEqual(lintedPath, missingPath);
    assert.match(path.basename(lintedPath), /^skillmd-\d+-\d+\.md$/);
    assert.equal(fs.existsSync(missingPath), false);
    assert.equal(fs.readFileSync(cli.inputLog, "utf8"), content);
    await waitFor(() => !fs.existsSync(lintedPath));
    assert.equal(fs.existsSync(lintedPath), false);
  });

  it("removes the temp file even when the lint crashes", async () => {
    const dir = makeTempDir();
    const cli = makeFakeCli(dir, "cli-crash-unsaved.js", {
      stderr: "kaboom",
      exitCode: 4,
    });
    mock.state.config["skillmd-lint.path"] = cli.command;
    const { linter } = makeLinter();

    const result = await lintFile(linter, fakeDocument("", "unsaved body\n"));

    assert.equal(result.crashed, true);
    assert.equal(result.error, "kaboom");
    const argv = cli.calls()[0];
    const tmpPath = argv[argv.length - 1];
    assert.match(path.basename(tmpPath), /^skillmd-\d+-\d+\.md$/);
    await waitFor(() => !fs.existsSync(tmpPath));
    assert.equal(fs.existsSync(tmpPath), false);
  });
});

/* ----------------------- parseFindings extras ----------------------- */

describe("parseFindings (remaining branches)", () => {
  it("accepts the {diagnostics: []} envelope", () => {
    const json = JSON.stringify({
      diagnostics: [{ ruleId: "D1", message: "from diagnostics", severity: "info" }],
    });
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "D1");
  });

  it("checks envelope keys in findings, results, diagnostics order", () => {
    const json = JSON.stringify({
      findings: [{ ruleId: "F", message: "findings", severity: "error" }],
      results: [{ ruleId: "R", message: "results", severity: "error" }],
      diagnostics: [{ ruleId: "D", message: "diagnostics", severity: "error" }],
    });
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "F");
  });

  it("falls through to later envelope keys when an earlier one is not an array", () => {
    const json = JSON.stringify({
      findings: "nope",
      results: { not: "an array" },
      diagnostics: [{ ruleId: "D", message: "m", severity: "warning" }],
    });
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "D");
  });

  it("returns empty for objects without a recognised findings array", () => {
    assert.deepEqual(parseFindings(JSON.stringify({})), []);
    assert.deepEqual(parseFindings(JSON.stringify({ findings: "nope", results: 7 })), []);
    assert.deepEqual(parseFindings(JSON.stringify({ unexpected: [1, 2] })), []);
  });

  it("returns empty for JSON primitives", () => {
    assert.deepEqual(parseFindings("42"), []);
    assert.deepEqual(parseFindings("null"), []);
    assert.deepEqual(parseFindings('"hello"'), []);
    assert.deepEqual(parseFindings("true"), []);
  });

  it("returns empty for blank or malformed JSON input", () => {
    assert.deepEqual(parseFindings(""), []);
    assert.deepEqual(parseFindings("   \n\t"), []);
    assert.deepEqual(parseFindings("{not valid json"), []);
    assert.deepEqual(parseFindings("[{"), []);
  });

  it("skips non-object entries in bare arrays and envelopes", () => {
    const bare = JSON.stringify([
      "oops",
      42,
      null,
      true,
      { ruleId: "A", message: "kept", severity: "warning" },
    ]);
    const fromBare = parseFindings(bare);
    assert.equal(fromBare.length, 1);
    assert.equal(fromBare[0].ruleId, "A");

    const enveloped = JSON.stringify({
      results: [null, 7, { ruleId: "B", message: "kept too", severity: "info" }],
    });
    const fromEnvelope = parseFindings(enveloped);
    assert.equal(fromEnvelope.length, 1);
    assert.equal(fromEnvelope[0].ruleId, "B");
  });

  it("flattens result objects mixed with plain findings in a bare array", () => {
    const json = JSON.stringify([
      { path: "a", errors: [{ code: "E1", severity: "error", message: "e" }] },
      { code: "W1", severity: "warning", message: "w" },
      { path: "b", warnings: [{ code: "W2", severity: "warning", message: "w2" }] },
    ]);
    const findings = parseFindings(json);
    assert.deepEqual(
      findings.map((f) => f.ruleId),
      ["E1", "W1", "W2"]
    );
  });

  it("ignores non-array errors/warnings on a result object", () => {
    const json = JSON.stringify({
      errors: "not-an-array",
      warnings: [{ code: "W9", severity: "warning", message: "w" }],
    });
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "W9");
  });

  it("prefers explicit ruleId/message/severity over code/id/msg/level aliases", () => {
    const json = JSON.stringify([
      {
        ruleId: "R",
        id: "I",
        code: "C",
        message: "explicit",
        msg: "alias",
        severity: "error",
        level: "info",
      },
    ]);
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "R");
    assert.equal(findings[0].message, "explicit");
    assert.equal(findings[0].severity, "error");
  });

  it("resolves code over id, falls back to id, and maps msg/level aliases", () => {
    const json = JSON.stringify([
      { code: "C1", id: "I1", msg: "m1", level: "note" },
      { id: "I2", msg: "m2", level: "INFORMATION" },
      { code: "C3", message: "m3", severity: "warning", level: "error" },
    ]);
    const findings = parseFindings(json);
    assert.equal(findings.length, 3);
    assert.equal(findings[0].ruleId, "C1");
    assert.equal(findings[0].message, "m1");
    assert.equal(findings[0].severity, "info");
    assert.equal(findings[1].ruleId, "I2");
    assert.equal(findings[1].message, "m2");
    assert.equal(findings[1].severity, "info");
    assert.equal(findings[2].ruleId, "C3");
    assert.equal(findings[2].severity, "warning");
  });

  it("drops entries whose ruleId or message resolve to non-strings", () => {
    const json = JSON.stringify([
      { ruleId: 5, message: "numeric id" },
      { code: "NO_MSG" },
      { ruleId: "NO_MSG_ALIAS", msg: 7 },
      { message: "no id" },
      { ruleId: "OK", message: "kept" },
    ]);
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "OK");
    assert.equal(findings[0].severity, "warning");
  });

  it("normalises severity aliases and unknown levels", () => {
    const json = JSON.stringify([
      { ruleId: "E1", message: "m", level: "ERROR" },
      { ruleId: "E2", message: "m", level: "Fatal" },
      { ruleId: "I1", message: "m", level: "Information" },
      { ruleId: "I2", message: "m", severity: "note" },
      { ruleId: "W1", message: "m", severity: "bogus" },
      { ruleId: "W2", message: "m", level: "hint" },
      { ruleId: "W3", message: "m" },
      { ruleId: "W4", message: "m", severity: 3 },
      { ruleId: "W5", message: "m", level: "" },
    ]);
    const findings = parseFindings(json);
    assert.deepEqual(
      findings.map((f) => f.severity),
      [
        "error",
        "error",
        "info",
        "info",
        "warning",
        "warning",
        "warning",
        "warning",
        "warning",
      ]
    );
  });

  it("keeps numeric line/column and string source, dropping other types", () => {
    const json = JSON.stringify([
      { ruleId: "A", message: "m", line: 4, column: 2, source: "frontmatter" },
      { ruleId: "B", message: "m", line: "4", column: null, source: 9 },
    ]);
    const findings = parseFindings(json);
    assert.deepEqual(
      findings.map((f) => ({ line: f.line, column: f.column, source: f.source })),
      [
        { line: 4, column: 2, source: "frontmatter" },
        { line: undefined, column: undefined, source: undefined },
      ]
    );
  });
});

/* ---------------------- spawnProcess edge cases ---------------------- */

describe("spawnProcess edge cases", () => {
  it("rejects when spawn throws synchronously for an invalid command", async () => {
    await assert.rejects(() => spawnProcess("bad\0command", []), /null bytes/i);
  });

  (process.platform === "win32" ? it.skip : it)(
    "reports exit code -1 when the child is terminated by a signal",
    async () => {
      const { stdout, stderr, code } = await spawnProcess(process.execPath, [
        "-e",
        "process.kill(process.pid, 'SIGKILL')",
      ]);
      assert.equal(code, -1);
      assert.equal(stdout, "");
      assert.equal(stderr, "");
    }
  );
});
