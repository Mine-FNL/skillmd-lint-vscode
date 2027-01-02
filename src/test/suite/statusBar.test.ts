/**
 * Unit tests for the StatusBar indicator (src/statusBar.ts).
 *
 * The `vscode` module is aliased to the observable mock, so the created
 * status bar item's text / tooltip / show / dispose state is inspected
 * directly through `__mock.state`.
 */

import { strict as assert } from "assert";
import * as vscode from "vscode";

import { StatusBar } from "../../statusBar";

interface MockStatusBarItem {
  text: string;
  tooltip?: string;
  command?: string;
  shown: boolean;
  disposed: boolean;
}

interface MockApi {
  state: {
    createdStatusBarItems: MockStatusBarItem[];
  };
  reset(): void;
}

const mock = (vscode as unknown as { __mock: MockApi }).__mock;

function diagnostic(severity: vscode.DiagnosticSeverity): vscode.Diagnostic {
  return new vscode.Diagnostic(new vscode.Range(0, 0, 0, 0), "problem", severity);
}

function createdItem(): MockStatusBarItem {
  assert.equal(mock.state.createdStatusBarItems.length, 1);
  return mock.state.createdStatusBarItems[0];
}

describe("StatusBar (mocked vscode)", () => {
  beforeEach(() => {
    mock.reset();
  });

  describe("constructor", () => {
    it("creates one visible item wired to the lint command", () => {
      new StatusBar();
      const item = createdItem();
      assert.equal(item.command, "skillmd-lint.lintWorkspace");
      assert.equal(item.shown, true);
      assert.equal(item.disposed, false);
      assert.equal(item.text, "$(check) skillmd-lint");
      assert.equal(item.tooltip, "skillmd-lint: clean");
    });

    it("gives each instance its own status bar item", () => {
      const first = new StatusBar();
      const second = new StatusBar();
      assert.equal(mock.state.createdStatusBarItems.length, 2);
      first.dispose();
      assert.equal(mock.state.createdStatusBarItems[0].disposed, true);
      assert.equal(mock.state.createdStatusBarItems[1].disposed, false);
      second.dispose();
      assert.equal(mock.state.createdStatusBarItems[1].disposed, true);
    });
  });

  describe("update", () => {
    it("returns to the clean state for an empty diagnostic list", () => {
      const bar = new StatusBar();
      const item = createdItem();
      bar.update([diagnostic(vscode.DiagnosticSeverity.Error)]);
      assert.equal(item.text, "skillmd-lint $(error) 1");
      bar.update([]);
      assert.equal(item.text, "$(check) skillmd-lint");
      assert.equal(item.tooltip, "skillmd-lint: clean");
    });

    it("tallies error-only diagnostics", () => {
      const bar = new StatusBar();
      bar.update([
        diagnostic(vscode.DiagnosticSeverity.Error),
        diagnostic(vscode.DiagnosticSeverity.Error),
      ]);
      const item = createdItem();
      assert.equal(item.text, "skillmd-lint $(error) 2");
      assert.equal(item.tooltip, "skillmd-lint: 2 error(s), 0 warning(s), 0 info");
    });

    it("tallies warning-only diagnostics", () => {
      const bar = new StatusBar();
      bar.update([diagnostic(vscode.DiagnosticSeverity.Warning)]);
      const item = createdItem();
      assert.equal(item.text, "skillmd-lint $(warning) 1");
      assert.equal(item.tooltip, "skillmd-lint: 0 error(s), 1 warning(s), 0 info");
    });

    it("counts Information and Hint diagnostics as info", () => {
      const bar = new StatusBar();
      bar.update([
        diagnostic(vscode.DiagnosticSeverity.Information),
        diagnostic(vscode.DiagnosticSeverity.Hint),
      ]);
      const item = createdItem();
      assert.equal(item.text, "skillmd-lint $(info) 2");
      assert.equal(item.tooltip, "skillmd-lint: 0 error(s), 0 warning(s), 2 info");
    });

    it("tallies a mixed list in error, warning, info order", () => {
      const bar = new StatusBar();
      bar.update([
        diagnostic(vscode.DiagnosticSeverity.Information),
        diagnostic(vscode.DiagnosticSeverity.Warning),
        diagnostic(vscode.DiagnosticSeverity.Hint),
        diagnostic(vscode.DiagnosticSeverity.Error),
        diagnostic(vscode.DiagnosticSeverity.Warning),
      ]);
      const item = createdItem();
      assert.equal(item.text, "skillmd-lint $(error) 1  $(warning) 2  $(info) 2");
      assert.equal(item.tooltip, "skillmd-lint: 1 error(s), 2 warning(s), 2 info");
    });

    it("ignores diagnostics with an unknown severity", () => {
      const bar = new StatusBar();
      const item = createdItem();
      const odd = new vscode.Diagnostic(
        new vscode.Range(0, 0, 0, 0),
        "mystery",
        42 as unknown as vscode.DiagnosticSeverity
      );
      bar.update([odd]);
      assert.equal(item.text, "$(check) skillmd-lint");
      assert.equal(item.tooltip, "skillmd-lint: clean");

      bar.update([odd, diagnostic(vscode.DiagnosticSeverity.Error)]);
      assert.equal(item.text, "skillmd-lint $(error) 1");
      assert.equal(item.tooltip, "skillmd-lint: 1 error(s), 0 warning(s), 0 info");
    });

    it("replaces the previous tally without creating new items", () => {
      const bar = new StatusBar();
      const item = createdItem();
      bar.update([diagnostic(vscode.DiagnosticSeverity.Error)]);
      bar.update([diagnostic(vscode.DiagnosticSeverity.Warning)]);
      assert.equal(item.text, "skillmd-lint $(warning) 1");
      assert.equal(item.tooltip, "skillmd-lint: 0 error(s), 1 warning(s), 0 info");
      bar.update([]);
      assert.equal(item.text, "$(check) skillmd-lint");
      assert.equal(item.tooltip, "skillmd-lint: clean");
      assert.equal(mock.state.createdStatusBarItems.length, 1);
    });
  });

  describe("showFailure", () => {
    it("replaces the tally with an error state and the failure reason", () => {
      const bar = new StatusBar();
      const item = createdItem();
      bar.showFailure("spawn skillmd-lint ENOENT");
      assert.equal(item.text, "$(error) skillmd-lint");
      assert.equal(item.tooltip, "skillmd-lint: spawn skillmd-lint ENOENT");
      assert.equal(item.command, "skillmd-lint.lintWorkspace");
      assert.equal(item.shown, true);
      assert.equal(item.disposed, false);
    });

    it("is cleared by the next successful update", () => {
      const bar = new StatusBar();
      const item = createdItem();
      bar.showFailure("timed out");
      assert.equal(item.tooltip, "skillmd-lint: timed out");
      bar.update([]);
      assert.equal(item.text, "$(check) skillmd-lint");
      assert.equal(item.tooltip, "skillmd-lint: clean");
    });
  });

  describe("dispose", () => {
    it("disposes the underlying status bar item", () => {
      const bar = new StatusBar();
      const item = createdItem();
      assert.equal(item.disposed, false);
      bar.dispose();
      assert.equal(item.disposed, true);
    });
  });
});
