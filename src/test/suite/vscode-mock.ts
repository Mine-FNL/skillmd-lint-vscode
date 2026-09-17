// Minimal stub of the `vscode` module used when running the suite outside
// the VS Code host.  Only the API surface we actually touch is mocked.

const Range = class {
  constructor(
    public readonly startLine: number,
    public readonly startCharacter: number,
    public readonly endLine: number,
    public readonly endCharacter: number
  ) {}
  get start() {
    return { line: this.startLine, character: this.startCharacter };
  }
  get end() {
    return { line: this.endLine, character: this.endCharacter };
  }
};

const DiagnosticSeverity = {
  Error: 0,
  Warning: 1,
  Information: 2,
  Hint: 3,
} as const;

const Diagnostic = class {
  constructor(
    public range: unknown,
    public message: string,
    public severity: number
  ) {}
  source?: string;
  code?: unknown;
};

const WorkspaceEdit = class {
  replace(): void {}
};

const StatusBarAlignment = { Left: 0, Right: 1 } as const;

const StatusBarItem = class {
  command: string | undefined;
  text = "";
  tooltip: string | undefined;
  show(): void {}
  hide(): void {}
  dispose(): void {}
};

const Uri = {
  file(p: string): { fsPath: string; path: string; scheme: string } {
    return { fsPath: p, path: p, scheme: "file" };
  },
};

const DiagnosticCollection = class {
  set(): void {}
  delete(): void {}
  clear(): void {}
  dispose(): void {}
};

module.exports = {
  Range,
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticCollection,
  WorkspaceEdit,
  StatusBarItem,
  StatusBarAlignment,
  Uri,
  window: {
    createStatusBarItem: () => new StatusBarItem(),
    activeTextEditor: undefined,
    showInformationMessage: () => Promise.resolve(),
    showWarningMessage: () => Promise.resolve(),
  },
  workspace: {
    getConfiguration: () => ({
      get: (key: string, def?: unknown) => def,
    }),
    onDidSaveTextDocument: () => ({ dispose: () => undefined }),
    onDidChangeTextDocument: () => ({ dispose: () => undefined }),
    onDidCloseTextDocument: () => ({ dispose: () => undefined }),
    findFiles: () => Promise.resolve([]),
    openTextDocument: () => Promise.reject(new Error("not used in unit tests")),
    applyEdit: () => Promise.resolve(true),
  },
  languages: {
    createDiagnosticCollection: () => new DiagnosticCollection(),
  },
  commands: {
    registerCommand: () => ({ dispose: () => undefined }),
  },
};

module.exports.Range = Range;
module.exports.Diagnostic = Diagnostic;
module.exports.DiagnosticSeverity = DiagnosticSeverity;
module.exports.DiagnosticCollection = DiagnosticCollection;
module.exports.WorkspaceEdit = WorkspaceEdit;
module.exports.StatusBarItem = StatusBarItem;
module.exports.StatusBarAlignment = StatusBarAlignment;
module.exports.Uri = Uri;