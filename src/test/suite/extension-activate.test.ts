/**
 * Unit tests for the extension entry point (`activate`, `deactivate`,
 * `isSkillFile`).
 *
 * The `vscode` module is aliased to `./vscode-mock` when this suite is
 * bundled. Linting runs against a tiny fake `skillmd-lint` CLI written into
 * a temp dir so the real binary is never invoked.
 */

import { strict as assert } from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as vscode from "vscode";

import { activate, deactivate, isSkillFile } from "../../extension";
import { applySafeFixes } from "../../fixer";

/* ---------------------------- fixtures ---------------------------- */

const VALID_TEXT = `---
name: hello-world
description: A friendly hello-world skill for testing.
---

# Hello

Hi.
`;

const FIXABLE_TEXT = `---
Name: bad-case
description: <b>XML in description</b> missing name
---

# Body
`;

interface FakeDocument {
  uri: { fsPath: string; path: string; scheme: string };
  fileName: string;
  languageId: string;
  lineCount: number;
  getText(): string;
}

interface FakeEditor {
  document: FakeDocument;
}

interface MockStatusBarItem {
  command?: string;
  text: string;
  tooltip?: string;
  shown: boolean;
  disposed: boolean;
}

interface MockDiagnosticCollection {
  readonly entries: Map<unknown, vscode.Diagnostic[]>;
  disposed: boolean;
}

interface MockRange {
  start: { line: number; character: number };
  end: { line: number; character: number };
}

interface MockAppliedEdit {
  replacements: { uri: unknown; range: MockRange; newText: string }[];
}

interface MockState {
  config: Record<string, unknown>;
  activeTextEditor: FakeEditor | undefined;
  findFilesResult: unknown[];
  openTextDocumentImpl: ((uri: unknown) => Promise<unknown>) | undefined;
  applyEditResult: boolean;
  createdStatusBarItems: MockStatusBarItem[];
  diagnosticCollections: MockDiagnosticCollection[];
  registeredCommands: Map<string, (...args: unknown[]) => unknown>;
  informationMessages: string[];
  warningMessages: string[];
  errorMessages: string[];
  appliedEdits: MockAppliedEdit[];
}

interface MockApi {
  state: MockState;
  reset(): void;
  fireSave(doc: unknown): void;
  fireChange(event: unknown): void;
  fireClose(doc: unknown): void;
  fireActiveEditor(editor: unknown): void;
  fireConfigChange(section?: string): void;
}

const mock = (vscode as unknown as { __mock: MockApi }).__mock;

function state(): MockState {
  return mock.state;
}

interface FakeCliEntry {
  kind?: "clean" | "findings" | "crash";
  payload?: unknown;
  stderr?: string;
  code?: number;
  delayMs?: number;
}

interface FakeCliPlan {
  default?: FakeCliEntry;
  files?: Record<string, FakeCliEntry>;
  /** Entries keyed by a marker string that must appear in the linted file. */
  byContent?: Record<string, FakeCliEntry>;
}

interface FakeCli {
  dir: string;
  command: string;
  writePlan(plan: FakeCliPlan): void;
  invocations(): string[];
}

const FAKE_CLI_RUNNER = `"use strict";
const fs = require("fs");
const path = require("path");
const planPath = path.join(__dirname, "plan.json");
const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
const args = process.argv.slice(2);
const target = args[args.length - 1];
if (plan.log) {
  fs.appendFileSync(plan.log, target + "\\n");
}
const base = path.basename(target);
const text = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
let entry =
  (plan.files && (plan.files[target] || plan.files[base])) ||
  plan.default ||
  { kind: "clean" };
if (plan.byContent) {
  for (const [marker, candidate] of Object.entries(plan.byContent)) {
    if (text.includes(marker)) {
      entry = candidate;
      break;
    }
  }
}
const finish = () => {
  if (entry.kind === "crash") {
    if (entry.stderr) {
      process.stderr.write(entry.stderr);
    }
    process.exit(typeof entry.code === "number" ? entry.code : 1);
  }
  if (entry.kind === "findings") {
    process.stdout.write(JSON.stringify(entry.payload || []));
    process.exit(0);
  }
  process.stdout.write(
    JSON.stringify([
      { path: target, looks_like_skill: true, passed: true, errors: [], warnings: [] },
    ])
  );
  process.exit(0);
};
if (entry.delayMs && entry.delayMs > 0) {
  setTimeout(finish, entry.delayMs);
} else {
  finish();
}
`;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function installFakeCli(dir: string): FakeCli {
  const runner = path.join(dir, "fake-cli-runner.js");
  fs.writeFileSync(runner, FAKE_CLI_RUNNER, "utf8");
  const command = path.join(dir, "skillmd-lint");
  const wrapper = [
    "#!/bin/sh",
    `exec /usr/bin/env -u NODE_V8_COVERAGE ${shellQuote(process.execPath)} ${shellQuote(runner)} "$@"`,
    "",
  ].join("\n");
  fs.writeFileSync(command, wrapper, "utf8");
  fs.chmodSync(command, 0o755);

  const logFile = path.join(dir, "invocations.log");
  const writePlan = (plan: FakeCliPlan): void => {
    fs.rmSync(logFile, { force: true });
    fs.writeFileSync(
      path.join(dir, "plan.json"),
      JSON.stringify({ ...plan, log: logFile }),
      "utf8"
    );
  };
  writePlan({ default: { kind: "clean" } });

  const invocations = (): string[] => {
    if (!fs.existsSync(logFile)) {
      return [];
    }
    return fs
      .readFileSync(logFile, "utf8")
      .split("\n")
      .filter((line) => line.length > 0);
  };

  return { dir, command, writePlan, invocations };
}

function makeDoc(
  filePath: string,
  text: string,
  options?: { languageId?: string; fileName?: string }
): FakeDocument {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf8");
  return {
    uri: vscode.Uri.file(filePath),
    fileName: options?.fileName ?? filePath,
    languageId: options?.languageId ?? "markdown",
    lineCount: text.split("\n").length,
    getText: () => text,
  };
}

interface FakeContext {
  subscriptions: { dispose(): void }[];
}

function makeContext(): FakeContext {
  return { subscriptions: [] };
}

function runActivate(context: FakeContext = makeContext()): FakeContext {
  activate(context as unknown as vscode.ExtensionContext);
  return context;
}

function statusBar(): MockStatusBarItem {
  const items = state().createdStatusBarItems;
  assert.equal(items.length, 1, "activate() should create exactly one status bar item");
  return items[0];
}

function collection(): MockDiagnosticCollection {
  const collections = state().diagnosticCollections;
  assert.equal(collections.length, 1, "activate() should create exactly one linter collection");
  return collections[0];
}

function findingsEntry(): FakeCliEntry {
  return {
    kind: "findings",
    payload: [
      {
        path: "SKILL.md",
        looks_like_skill: true,
        passed: false,
        errors: [
          { code: "E004", severity: "error", message: "name must be kebab-case", path: null },
        ],
        warnings: [{ code: "W003", severity: "warning", message: "body is very short", path: null }],
      },
    ],
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await delay(20);
  }
  assert.fail(`condition not met within ${timeoutMs}ms`);
}

/* ------------------------------- suite ------------------------------- */

describe("extension entry point", () => {
  let cli!: FakeCli;

  beforeEach(() => {
    mock.reset();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skillmd-activate-"));
    cli = installFakeCli(dir);
    state().config["skillmd-lint.path"] = cli.command;
  });

  afterEach(() => {
    fs.rmSync(cli.dir, { recursive: true, force: true });
  });

  describe("activate wiring", () => {
    it("registers the status bar, diagnostics collection, listeners and commands", async () => {
      const context = runActivate();

      const bar = statusBar();
      assert.equal(bar.command, "skillmd-lint.lintWorkspace");
      assert.equal(bar.text, "$(check) skillmd-lint");
      assert.equal(bar.tooltip, "skillmd-lint: clean");
      assert.equal(bar.shown, true);

      assert.equal(collection().entries.size, 0);
      assert.deepEqual(
        [...state().registeredCommands.keys()].sort(),
        ["skillmd-lint.fix", "skillmd-lint.lintWorkspace"]
      );

      // statusBar + diagnostic collection + 5 event listeners + 2 commands
      assert.equal(context.subscriptions.length, 9);
      for (const disposable of context.subscriptions) {
        assert.equal(typeof disposable.dispose, "function");
      }

      await delay(150);
      assert.deepEqual(cli.invocations(), []);
      assert.equal(collection().entries.size, 0);
    });

    it("lints an already-open SKILL.md editor on activation", async () => {
      cli.writePlan({ default: findingsEntry() });
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);
      state().activeTextEditor = { document: doc };

      runActivate();

      await waitFor(() => collection().entries.has(doc.uri));
      const published = collection().entries.get(doc.uri) ?? [];
      assert.equal(published.length, 2);
      assert.deepEqual(
        published.map((d) => d.message),
        ["name must be kebab-case", "body is very short"]
      );
      assert.deepEqual(
        published.map((d) => d.code),
        ["E004", "W003"]
      );
      assert.equal(published[0].severity, vscode.DiagnosticSeverity.Error);
      assert.equal(published[1].severity, vscode.DiagnosticSeverity.Warning);

      const bar = statusBar();
      assert.equal(bar.text, "skillmd-lint $(error) 1  $(warning) 1");
      assert.equal(bar.tooltip, "skillmd-lint: 1 error(s), 1 warning(s), 0 info");
      assert.equal(cli.invocations().length, 1);
      assert.match(path.basename(cli.invocations()[0]), /^skillmd-\d+-\d+\.md$/);
    });

    it("shows a failure status when the linter crashes for the active editor", async () => {
      cli.writePlan({
        default: { kind: "crash", stderr: "spawn skillmd-lint ENOENT", code: 127 },
      });
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);
      state().activeTextEditor = { document: doc };

      runActivate();

      await waitFor(() => statusBar().text.startsWith("$(error)"));
      const bar = statusBar();
      assert.equal(bar.text, "$(error) skillmd-lint");
      assert.equal(bar.tooltip, "skillmd-lint: spawn skillmd-lint ENOENT");
      // Diagnostics are published (empty) before the failure branch returns.
      assert.deepEqual(collection().entries.get(doc.uri), []);
    });
  });

  describe("event handlers", () => {
    it("ignores saves of markdown files that are not SKILL.md", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const readme = makeDoc(path.join(cli.dir, "README.md"), "# Readme");

      mock.fireSave(readme);
      await delay(200);

      assert.deepEqual(cli.invocations(), []);
      assert.equal(collection().entries.size, 0);
      assert.equal(statusBar().text, "$(check) skillmd-lint");
    });

    it("lints a SKILL.md document on save", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);

      mock.fireSave(doc);

      await waitFor(() => collection().entries.has(doc.uri));
      assert.equal((collection().entries.get(doc.uri) ?? []).length, 2);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");
      assert.equal(cli.invocations().length, 1);
      assert.match(path.basename(cli.invocations()[0]), /^skillmd-\d+-\d+\.md$/);
    });

    it("ignores active editor changes with no editor or a non-SKILL.md document", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const readme = makeDoc(path.join(cli.dir, "docs", "guide.md"), "# Guide");

      mock.fireActiveEditor({ document: readme });
      mock.fireActiveEditor(undefined);
      await delay(200);

      assert.deepEqual(cli.invocations(), []);
      assert.equal(collection().entries.size, 0);
    });

    it("lints when a SKILL.md document becomes the active editor", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "skills", "SKILL.md"), FIXABLE_TEXT);

      mock.fireActiveEditor({ document: doc });

      await waitFor(() => collection().entries.has(doc.uri));
      assert.equal((collection().entries.get(doc.uri) ?? []).length, 2);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");
      assert.equal(cli.invocations().length, 1);
      assert.match(path.basename(cli.invocations()[0]), /^skillmd-\d+-\d+\.md$/);
    });

    it("ignores change events for documents that are not SKILL.md", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const readme = makeDoc(path.join(cli.dir, "README.md"), "# Readme");

      mock.fireChange({ document: readme });
      await delay(550);

      assert.deepEqual(cli.invocations(), []);
      assert.equal(collection().entries.size, 0);
    });

    it("debounces rapid changes and coalesces them into one lint", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);

      mock.fireChange({ document: doc });
      await delay(100);
      assert.deepEqual(cli.invocations(), [], "must not lint before the 400 ms debounce");

      // Reset the debounce timer with a second change.
      mock.fireChange({ document: doc });

      await waitFor(() => cli.invocations().length >= 1);
      await waitFor(() => collection().entries.has(doc.uri));
      await delay(150);

      assert.equal(cli.invocations().length, 1, "two rapid changes should coalesce into one lint");
      assert.equal(cli.invocations().length, 1);
      assert.match(path.basename(cli.invocations()[0]), /^skillmd-\d+-\d+\.md$/);
      assert.equal((collection().entries.get(doc.uri) ?? []).length, 2);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");
    }).timeout(10_000);


    it("re-lints the active SKILL.md when the skillmd-lint settings change", async () => {
      cli.writePlan({ default: findingsEntry() });
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);
      state().activeTextEditor = { document: doc };

      runActivate();
      await waitFor(() => collection().entries.has(doc.uri));
      const before = cli.invocations().length;

      mock.fireConfigChange("skillmd-lint");
      await waitFor(() => cli.invocations().length > before);
      const afterChange = cli.invocations().length;

      // Unrelated settings must not trigger a re-lint.
      mock.fireConfigChange("editor.fontSize");
      await delay(200);
      assert.equal(cli.invocations().length, afterChange);
    });


    it("drops a stale lint result that resolves after a newer one", async () => {
      const stale = {
        path: "SKILL.md",
        looks_like_skill: true,
        passed: false,
        errors: [{ code: "STALE", severity: "error", message: "stale result", path: null }],
        warnings: [],
      };
      const fresh = {
        path: "SKILL.md",
        looks_like_skill: true,
        passed: false,
        errors: [{ code: "FRESH", severity: "error", message: "fresh result", path: null }],
        warnings: [],
      };
      cli.writePlan({
        byContent: {
          "VERSION-A": { kind: "findings", payload: [stale], delayMs: 400 },
          "VERSION-B": { kind: "findings", payload: [fresh] },
        },
      });
      // The plan is keyed by buffer content, so it does not matter which
      // of the two concurrent lints reaches the CLI first.
      const buffer = { text: `${FIXABLE_TEXT}\nVERSION-A\n` };
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), buffer.text);
      doc.getText = () => buffer.text;
      runActivate();

      mock.fireSave(doc); // lints VERSION-A (slow)
      buffer.text = `${FIXABLE_TEXT}\nVERSION-B\n`;
      mock.fireSave(doc); // lints VERSION-B (fast, resolves first)

      await waitFor(() =>
        (collection().entries.get(doc.uri) ?? []).some((d) => d.code === "FRESH")
      );
      await delay(700); // let the slow lint resolve
      const published = collection().entries.get(doc.uri) ?? [];
      assert.deepEqual(published.map((d) => d.code), ["FRESH"]);
    }).timeout(10_000);


    it("keeps the tally for the remaining document when another one closes", async () => {
      const warningsOnlyResult = {
        path: "SKILL.md",
        looks_like_skill: true,
        passed: true,
        errors: [],
        warnings: [
          { code: "W001", severity: "warning", message: "no trigger", path: null },
          { code: "W002", severity: "warning", message: "no negative trigger", path: null },
        ],
      };
      cli.writePlan({
        byContent: {
          "<!-- errors -->": findingsEntry(),
          "<!-- warnings -->": { kind: "findings", payload: [warningsOnlyResult] },
        },
      });
      const withErrors = makeDoc(path.join(cli.dir, "a", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- errors -->\n`);
      const warningsOnly = makeDoc(path.join(cli.dir, "b", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- warnings -->\n`);
      runActivate();

      mock.fireSave(withErrors);
      await waitFor(() => collection().entries.has(withErrors.uri));
      mock.fireSave(warningsOnly);
      await waitFor(() => collection().entries.has(warningsOnly.uri));

      mock.fireClose(warningsOnly);

      assert.equal(collection().entries.has(warningsOnly.uri), false);
      assert.equal((collection().entries.get(withErrors.uri) ?? []).length, 2);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");
    });

    it("clears diagnostics and resets the status bar when a document closes", async () => {
      cli.writePlan({ default: findingsEntry() });
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);
      mock.fireSave(doc);
      await waitFor(() => collection().entries.has(doc.uri));
      assert.equal((collection().entries.get(doc.uri) ?? []).length, 2);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");

      mock.fireClose(doc);

      assert.equal(collection().entries.has(doc.uri), false);
      assert.equal(statusBar().text, "$(check) skillmd-lint");
      assert.equal(statusBar().tooltip, "skillmd-lint: clean");
    });
  });

  describe("skillmd-lint.lintWorkspace", () => {
    it("reports when the workspace has no SKILL.md files", async () => {
      runActivate();
      state().findFilesResult = [];

      await vscode.commands.executeCommand("skillmd-lint.lintWorkspace");

      assert.deepEqual(state().informationMessages, ["No SKILL.md files found in workspace."]);
      assert.deepEqual(state().warningMessages, []);
      assert.deepEqual(cli.invocations(), []);
      assert.equal(statusBar().text, "$(check) skillmd-lint");
    });

    it("shows a failure and warning when every file fails to lint", async () => {
      runActivate();
      const first = makeDoc(path.join(cli.dir, "a", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- first -->\n`);
      const second = makeDoc(path.join(cli.dir, "b", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- second -->\n`);
      state().findFilesResult = [first.uri, second.uri];
      state().openTextDocumentImpl = (uri) => {
        const target = (uri as { fsPath: string }).fsPath;
        return Promise.resolve(target === first.uri.fsPath ? first : second);
      };
      cli.writePlan({
        byContent: {
          "<!-- first -->": { kind: "crash", stderr: "first exploded", code: 2 },
          "<!-- second -->": { kind: "crash", stderr: "", code: 3 },
        },
      });

      await vscode.commands.executeCommand("skillmd-lint.lintWorkspace");

      // The second crash has no stderr, so its exit code is reported.
      assert.equal(statusBar().text, "$(error) skillmd-lint");
      assert.equal(statusBar().tooltip, "skillmd-lint: skillmd-lint exited with code 3");
      assert.deepEqual(state().warningMessages, ["skillmd-lint: skillmd-lint exited with code 3"]);
      assert.deepEqual(state().informationMessages, []);
      assert.deepEqual(collection().entries.get(first.uri), []);
      assert.deepEqual(collection().entries.get(second.uri), []);
      assert.equal(cli.invocations().length, 2);
    });

    it("publishes per-file diagnostics and reports partial failures in the summary", async () => {
      runActivate();
      const good = makeDoc(path.join(cli.dir, "good", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- good -->\n`);
      const bad = makeDoc(path.join(cli.dir, "bad", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- bad -->\n`);
      state().findFilesResult = [good.uri, bad.uri];
      state().openTextDocumentImpl = (uri) => {
        const target = (uri as { fsPath: string }).fsPath;
        return Promise.resolve(target === good.uri.fsPath ? good : bad);
      };
      cli.writePlan({
        byContent: {
          "<!-- good -->": findingsEntry(),
          "<!-- bad -->": { kind: "crash", stderr: "kaboom", code: 1 },
        },
      });

      await vscode.commands.executeCommand("skillmd-lint.lintWorkspace");

      assert.equal((collection().entries.get(good.uri) ?? []).length, 2);
      assert.deepEqual(collection().entries.get(bad.uri), []);
      assert.deepEqual(state().informationMessages, [
        "skillmd-lint: scanned 2 file(s); 2 finding(s). 1 file(s) could not be linted.",
      ]);
      assert.deepEqual(state().warningMessages, []);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");
      assert.equal(statusBar().tooltip, "skillmd-lint: 1 error(s), 1 warning(s), 0 info");
    });

    it("reports a plain summary when every file lints without crashing", async () => {
      runActivate();
      const finding = makeDoc(path.join(cli.dir, "one", "SKILL.md"), `${FIXABLE_TEXT}\n<!-- finding -->\n`);
      const clean = makeDoc(path.join(cli.dir, "two", "SKILL.md"), `${VALID_TEXT}\n<!-- clean -->\n`);
      state().findFilesResult = [finding.uri, clean.uri];
      state().openTextDocumentImpl = (uri) => {
        const target = (uri as { fsPath: string }).fsPath;
        return Promise.resolve(target === finding.uri.fsPath ? finding : clean);
      };
      cli.writePlan({
        byContent: {
          "<!-- finding -->": findingsEntry(),
          "<!-- clean -->": { kind: "clean" },
        },
      });

      await vscode.commands.executeCommand("skillmd-lint.lintWorkspace");

      assert.equal((collection().entries.get(finding.uri) ?? []).length, 2);
      assert.deepEqual(collection().entries.get(clean.uri), []);
      assert.deepEqual(state().informationMessages, [
        "skillmd-lint: scanned 2 file(s); 2 finding(s).",
      ]);
      assert.deepEqual(state().warningMessages, []);
      assert.equal(statusBar().text, "skillmd-lint $(error) 1  $(warning) 1");
    });
  });

  describe("skillmd-lint.fix", () => {
    it("warns when no editor is open", async () => {
      runActivate();
      state().activeTextEditor = undefined;

      await vscode.commands.executeCommand("skillmd-lint.fix");

      assert.deepEqual(state().warningMessages, ["skillmd-lint.fix: open a SKILL.md file first."]);
      assert.deepEqual(state().informationMessages, []);
      assert.equal(state().appliedEdits.length, 0);
    });

    it("warns when the active editor is not a SKILL.md document", async () => {
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "README.md"), FIXABLE_TEXT);
      state().activeTextEditor = { document: doc };

      await vscode.commands.executeCommand("skillmd-lint.fix");

      assert.deepEqual(state().warningMessages, ["skillmd-lint.fix: open a SKILL.md file first."]);
      assert.deepEqual(state().informationMessages, []);
      assert.equal(state().appliedEdits.length, 0);
    });

    it("reports nothing to fix when safe fixes leave the text unchanged", async () => {
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), VALID_TEXT);
      state().activeTextEditor = { document: doc };

      await vscode.commands.executeCommand("skillmd-lint.fix");

      assert.deepEqual(state().informationMessages, ["skillmd-lint: nothing to fix."]);
      assert.deepEqual(state().warningMessages, []);
      assert.equal(state().appliedEdits.length, 0);
    });

    it("applies a full-document WorkspaceEdit when safe fixes change the text", async () => {
      runActivate();
      const doc = makeDoc(path.join(cli.dir, "SKILL.md"), FIXABLE_TEXT);
      state().activeTextEditor = { document: doc };
      const expected = applySafeFixes(FIXABLE_TEXT);
      assert.notEqual(expected, FIXABLE_TEXT);

      await vscode.commands.executeCommand("skillmd-lint.fix");

      assert.equal(state().appliedEdits.length, 1);
      const edit = state().appliedEdits[0];
      assert.equal(edit.replacements.length, 1);
      const replacement = edit.replacements[0];
      assert.equal(replacement.uri, doc.uri);
      assert.equal(replacement.newText, expected);
      assert.deepEqual(replacement.range.start, { line: 0, character: 0 });
      assert.deepEqual(replacement.range.end, { line: doc.lineCount, character: 0 });
      assert.deepEqual(state().informationMessages, ["skillmd-lint: applied safe fixes."]);
      assert.deepEqual(state().warningMessages, []);
    });
  });

  describe("deactivate", () => {
    it("is a no-op that leaves registered resources intact", () => {
      const context = runActivate();
      const bar = statusBar();
      const diagnostics = collection();

      assert.equal(deactivate(), undefined);

      assert.equal(state().registeredCommands.size, 2);
      assert.equal(context.subscriptions.length, 9);
      assert.equal(bar.disposed, false);
      assert.equal(diagnostics.disposed, false);
    });
  });

  describe("isSkillFile path edge cases", () => {
    it("accepts a POSIX uri path ending in /SKILL.md even when fileName disagrees", () => {
      const doc = {
        languageId: "markdown",
        fileName: "/x/README.md",
        uri: { fsPath: "/x/SKILL.md" },
      } as unknown as vscode.TextDocument;
      assert.equal(isSkillFile(doc), true);
    });

    it("accepts a Windows uri path ending in \\SKILL.md", () => {
      const doc = {
        languageId: "markdown",
        fileName: "README.md",
        uri: { fsPath: "C:\\skills\\demo\\SKILL.md" },
      } as unknown as vscode.TextDocument;
      assert.equal(isSkillFile(doc), true);
    });

    it("falls back to fileName when the uri path is not a SKILL.md path", () => {
      const doc = {
        languageId: "markdown",
        fileName: "/x/SKILL.md",
        uri: { fsPath: "/x/README.md" },
      } as unknown as vscode.TextDocument;
      assert.equal(isSkillFile(doc), true);
    });

    it("falls back to fileName when the document has no uri", () => {
      const doc = {
        languageId: "markdown",
        fileName: "/x/SKILL.md",
        uri: undefined,
      } as unknown as vscode.TextDocument;
      assert.equal(isSkillFile(doc), true);
    });

    it("rejects non-markdown documents even when the paths point at SKILL.md", () => {
      const doc = {
        languageId: "plaintext",
        fileName: "/x/SKILL.md",
        uri: { fsPath: "/x/SKILL.md" },
      } as unknown as vscode.TextDocument;
      assert.equal(isSkillFile(doc), false);
    });


    it("rejects markdown files whose name merely ends with SKILL.md", () => {
      for (const name of ["MYSKILL.md", "NOTSKILL.md", "my-SKILL.md"]) {
        const doc = {
          languageId: "markdown",
          fileName: `/x/${name}`,
          uri: { fsPath: `/x/${name}` },
        } as unknown as vscode.TextDocument;
        assert.equal(isSkillFile(doc), false, name);
      }
    });

    it("rejects markdown files that are not named SKILL.md", () => {
      const doc = {
        languageId: "markdown",
        fileName: "/x/README.md",
        uri: { fsPath: "/x/README.md" },
      } as unknown as vscode.TextDocument;
      assert.equal(isSkillFile(doc), false);
    });
  });
});
