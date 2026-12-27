/**
 * Status bar item — shows the most recent lint tally.
 */

import * as vscode from "vscode";

export class StatusBar {
  private readonly item: vscode.StatusBarItem;
  private current = { errors: 0, warnings: 0, infos: 0 };

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this.item.command = "skillmd-lint.lintWorkspace";
    this.item.tooltip = "skillmd-lint: click to lint the workspace";
    this.render();
    this.item.show();
  }

  update(diagnostics: vscode.Diagnostic[]): void {
    let errors = 0;
    let warnings = 0;
    let infos = 0;
    for (const d of diagnostics) {
      switch (d.severity) {
        case vscode.DiagnosticSeverity.Error:
          errors += 1;
          break;
        case vscode.DiagnosticSeverity.Warning:
          warnings += 1;
          break;
        case vscode.DiagnosticSeverity.Information:
        case vscode.DiagnosticSeverity.Hint:
          infos += 1;
          break;
      }
    }
    this.current = { errors, warnings, infos };
    this.render();
  }

  /**
   * Replace the tally with a visible failure state.  Used when the CLI could
   * not be run at all, so a missing or crashing linter is never reported as a
   * clean file.
   */
  showFailure(reason: string): void {
    this.item.text = "$(error) skillmd-lint";
    this.item.tooltip = `skillmd-lint: ${reason}`;
  }

  private render(): void {
    const { errors, warnings, infos } = this.current;
    const parts: string[] = [];
    if (errors) {
      parts.push(`$(error) ${errors}`);
    }
    if (warnings) {
      parts.push(`$(warning) ${warnings}`);
    }
    if (infos) {
      parts.push(`$(info) ${infos}`);
    }
    if (parts.length === 0) {
      this.item.text = "$(check) skillmd-lint";
      this.item.tooltip = "skillmd-lint: clean";
    } else {
      this.item.text = `skillmd-lint ${parts.join("  ")}`;
      this.item.tooltip = `skillmd-lint: ${errors} error(s), ${warnings} warning(s), ${infos} info`;
    }
  }

  dispose(): void {
    this.item.dispose();
  }
}