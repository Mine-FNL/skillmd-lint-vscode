/**
 * skillmd-lint VS Code extension — entry point.
 *
 * Activates on any markdown file open. Restricts work to SKILL.md files.
 */

import * as vscode from "vscode";
import { lintFile, Linter } from "./linter";
import { applySafeFixes } from "./fixer";
import { StatusBar } from "./statusBar";

const SKILL_FILENAME = "SKILL.md";

export function activate(context: vscode.ExtensionContext): void {
  const statusBar = new StatusBar();
  const linter = new Linter(context);
  context.subscriptions.push(statusBar);

  /** Per-document lint generation: only the newest result may be published. */
  const generations = new Map<string, number>();

  const refreshIfSkill = async (doc: vscode.TextDocument | undefined): Promise<void> => {
    if (!doc || !isSkillFile(doc)) {
      return;
    }
    const key = doc.uri.fsPath;
    const generation = (generations.get(key) ?? 0) + 1;
    generations.set(key, generation);
    const result = await lintFile(linter, doc);
    if (generations.get(key) !== generation) {
      // A newer lint for this document is in flight, or the document was
      // closed: that result must win.
      return;
    }
    linter.publishDiagnostics(doc.uri, result.diagnostics);
    if (result.crashed) {
      statusBar.showFailure(result.error ?? "the linter failed to run");
      return;
    }
    statusBar.update(result.diagnostics);
  };

  // Lint on open
  if (vscode.window.activeTextEditor) {
    void refreshIfSkill(vscode.window.activeTextEditor.document);
  }

  // Lint on save
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      void refreshIfSkill(doc);
    })
  );

  // Re-lint when the skillmd-lint settings change
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("skillmd-lint")) {
        void refreshIfSkill(vscode.window.activeTextEditor?.document);
      }
    })
  );

  // Lint on change (debounced) for SKILL.md only
  let changeTimer: NodeJS.Timeout | undefined;
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!isSkillFile(e.document)) {
        return;
      }
      if (changeTimer) {
        clearTimeout(changeTimer);
      }
      changeTimer = setTimeout(() => {
        void refreshIfSkill(e.document);
      }, 400);
    })
  );

  // Editor switch
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      void refreshIfSkill(editor?.document);
    })
  );

  // Close diagnostics when file closes
  context.subscriptions.push(
    vscode.workspace.onDidCloseTextDocument((doc) => {
      // Drop any in-flight result for the closed document.
      generations.delete(doc.uri.fsPath);
      linter.clearDiagnostics(doc.uri);
      // Recompute from what is still published: another SKILL.md may still
      // have findings.
      statusBar.update(linter.allDiagnostics());
    })
  );

  // Commands
  context.subscriptions.push(
    vscode.commands.registerCommand("skillmd-lint.lintWorkspace", async () => {
      const files = await vscode.workspace.findFiles("**/SKILL.md");
      if (files.length === 0) {
        void vscode.window.showInformationMessage("No SKILL.md files found in workspace.");
        return;
      }
      let totalDiagnostics: vscode.Diagnostic[] = [];
      let failed = 0;
      let lastError: string | undefined;
      for (const uri of files) {
        const doc = await vscode.workspace.openTextDocument(uri);
        const result = await lintFile(linter, doc);
        linter.publishDiagnostics(uri, result.diagnostics);
        totalDiagnostics = totalDiagnostics.concat(result.diagnostics);
        if (result.crashed) {
          failed += 1;
          lastError = result.error;
        }
      }
      if (failed === files.length) {
        const reason = lastError ?? "the linter failed to run";
        statusBar.showFailure(reason);
        void vscode.window.showWarningMessage(`skillmd-lint: ${reason}`);
        return;
      }
      statusBar.update(totalDiagnostics);
      void vscode.window.showInformationMessage(
        `skillmd-lint: scanned ${files.length} file(s); ${totalDiagnostics.length} finding(s).` +
          (failed > 0 ? ` ${failed} file(s) could not be linted.` : "")
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("skillmd-lint.fix", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !isSkillFile(editor.document)) {
        void vscode.window.showWarningMessage("skillmd-lint.fix: open a SKILL.md file first.");
        return;
      }
      const before = editor.document.getText();
      const after = applySafeFixes(before);
      if (before === after) {
        void vscode.window.showInformationMessage("skillmd-lint: nothing to fix.");
        return;
      }
      const edit = new vscode.WorkspaceEdit();
      edit.replace(editor.document.uri, new vscode.Range(0, 0, editor.document.lineCount, 0), after);
      await vscode.workspace.applyEdit(edit);
      void vscode.window.showInformationMessage("skillmd-lint: applied safe fixes.");
    })
  );
}

export function deactivate(): void {
  // VS Code disposes subscriptions automatically.
}

/** Base name of a path, accepting both POSIX and Windows separators. */
function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts[parts.length - 1];
}

export function isSkillFile(doc: vscode.TextDocument): boolean {
  if (doc.languageId !== "markdown") {
    return false;
  }
  // The file must be named exactly SKILL.md: a suffix match also accepted
  // MYSKILL.md and NOTSKILL.md.
  for (const candidate of [doc.uri?.fsPath, doc.fileName]) {
    if (typeof candidate === "string" && baseName(candidate) === SKILL_FILENAME) {
      return true;
    }
  }
  return false;
}