// Minimal stub of the `vscode` module used when running the suite outside
// the VS Code host.  Only the API surface we actually touch is mocked.
//
// The stub is deliberately observable: every registration (commands, event
// listeners, status bar items, diagnostic collections) and every user-facing
// message is recorded, and `__mock` lets a suite configure behaviour
// (configuration values, active editor, findFiles results, …) and fire the
// workspace/window events the extension subscribes to.

type Listener<T> = (event: T) => void;

class Emitter<T> {
  private listeners: Listener<T>[] = [];

  readonly event = (listener: Listener<T>): { dispose: () => void } => {
    this.listeners.push(listener);
    return {
      dispose: () => {
        this.listeners = this.listeners.filter((l) => l !== listener);
      },
    };
  };

  fire(event: T): void {
    for (const listener of [...this.listeners]) {
      listener(event);
    }
  }

  get listenerCount(): number {
    return this.listeners.length;
  }

  reset(): void {
    this.listeners = [];
  }
}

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
  readonly replacements: { uri: unknown; range: unknown; newText: string }[] = [];
  replace(uri: unknown, range: unknown, newText: string): void {
    this.replacements.push({ uri, range, newText });
  }
};

const StatusBarAlignment = { Left: 0, Right: 1 } as const;

const StatusBarItem = class {
  command: string | undefined;
  text = "";
  tooltip: string | undefined;
  shown = false;
  disposed = false;
  show(): void {
    this.shown = true;
  }
  hide(): void {
    this.shown = false;
  }
  dispose(): void {
    this.disposed = true;
  }
};

const Uri = {
  file(p: string): { fsPath: string; path: string; scheme: string } {
    return { fsPath: p, path: p, scheme: "file" };
  },
};

const DiagnosticCollection = class {
  readonly entries = new Map<unknown, unknown[]>();
  disposed = false;
  set(uri: unknown, diagnostics: unknown[]): void {
    this.entries.set(uri, diagnostics);
  }
  delete(uri: unknown): void {
    this.entries.delete(uri);
  }
  clear(): void {
    this.entries.clear();
  }
  dispose(): void {
    this.disposed = true;
  }
};

/* ------------------------------ state ------------------------------ */

const state = {
  /** Values returned by `workspace.getConfiguration(...).get(key, default)`. */
  config: {} as Record<string, unknown>,
  activeTextEditor: undefined as { document: unknown } | undefined,
  findFilesResult: [] as unknown[],
  /** When set, replaces the default `openTextDocument` rejection. */
  openTextDocumentImpl: undefined as ((uri: unknown) => Promise<unknown>) | undefined,
  applyEditResult: true,
  createdStatusBarItems: [] as InstanceType<typeof StatusBarItem>[],
  diagnosticCollections: [] as InstanceType<typeof DiagnosticCollection>[],
  registeredCommands: new Map<string, (...args: unknown[]) => unknown>(),
  informationMessages: [] as string[],
  warningMessages: [] as string[],
  errorMessages: [] as string[],
  appliedEdits: [] as InstanceType<typeof WorkspaceEdit>[],
  saveEmitter: new Emitter<unknown>(),
  changeEmitter: new Emitter<unknown>(),
  closeEmitter: new Emitter<unknown>(),
  activeEditorEmitter: new Emitter<unknown>(),
  configEmitter: new Emitter<unknown>(),
};

function reset(): void {
  state.config = {};
  state.activeTextEditor = undefined;
  state.findFilesResult = [];
  state.openTextDocumentImpl = undefined;
  state.applyEditResult = true;
  state.createdStatusBarItems = [];
  state.diagnosticCollections = [];
  state.registeredCommands = new Map();
  state.informationMessages = [];
  state.warningMessages = [];
  state.errorMessages = [];
  state.appliedEdits = [];
  state.saveEmitter.reset();
  state.changeEmitter.reset();
  state.closeEmitter.reset();
  state.activeEditorEmitter.reset();
  state.configEmitter.reset();
}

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
    createStatusBarItem: (): InstanceType<typeof StatusBarItem> => {
      const item = new StatusBarItem();
      state.createdStatusBarItems.push(item);
      return item;
    },
    get activeTextEditor() {
      return state.activeTextEditor;
    },
    set activeTextEditor(editor: { document: unknown } | undefined) {
      state.activeTextEditor = editor;
    },
    onDidChangeActiveTextEditor: state.activeEditorEmitter.event,
    showInformationMessage: (message: string): Promise<undefined> => {
      state.informationMessages.push(message);
      return Promise.resolve(undefined);
    },
    showWarningMessage: (message: string): Promise<undefined> => {
      state.warningMessages.push(message);
      return Promise.resolve(undefined);
    },
    showErrorMessage: (message: string): Promise<undefined> => {
      state.errorMessages.push(message);
      return Promise.resolve(undefined);
    },
  },
  workspace: {
    getConfiguration: (section?: string) => ({
      get: (key: string, def?: unknown): unknown => {
        // Mirror VS Code: keys are relative to the section, so
        // getConfiguration('skillmd-lint').get('path') reads
        // 'skillmd-lint.path' and nothing else.
        const fullKey = section ? `${section}.${key}` : key;
        return Object.prototype.hasOwnProperty.call(state.config, fullKey)
          ? state.config[fullKey]
          : def;
      },
    }),
    onDidChangeConfiguration: state.configEmitter.event,
    onDidSaveTextDocument: state.saveEmitter.event,
    onDidChangeTextDocument: state.changeEmitter.event,
    onDidCloseTextDocument: state.closeEmitter.event,
    findFiles: (): Promise<unknown[]> => Promise.resolve([...state.findFilesResult]),
    openTextDocument: (uri: unknown): Promise<unknown> =>
      state.openTextDocumentImpl
        ? state.openTextDocumentImpl(uri)
        : Promise.reject(new Error("not used in unit tests")),
    applyEdit: (edit: InstanceType<typeof WorkspaceEdit>): Promise<boolean> => {
      state.appliedEdits.push(edit);
      return Promise.resolve(state.applyEditResult);
    },
  },
  languages: {
    createDiagnosticCollection: (): InstanceType<typeof DiagnosticCollection> => {
      const collection = new DiagnosticCollection();
      state.diagnosticCollections.push(collection);
      return collection;
    },
  },
  commands: {
    registerCommand: (
      id: string,
      handler: (...args: unknown[]) => unknown
    ): { dispose: () => void } => {
      state.registeredCommands.set(id, handler);
      return {
        dispose: () => {
          state.registeredCommands.delete(id);
        },
      };
    },
    executeCommand: (id: string, ...args: unknown[]): unknown => {
      const handler = state.registeredCommands.get(id);
      if (!handler) {
        throw new Error(`command not registered: ${id}`);
      }
      return handler(...args);
    },
  },
  __mock: {
    state,
    reset,
    fireSave: (doc: unknown): void => state.saveEmitter.fire(doc),
    fireChange: (event: unknown): void => state.changeEmitter.fire(event),
    fireClose: (doc: unknown): void => state.closeEmitter.fire(doc),
    fireActiveEditor: (editor: unknown): void => state.activeEditorEmitter.fire(editor),
    fireConfigChange: (section?: string): void =>
      state.configEmitter.fire({
        affectsConfiguration: (candidate: string): boolean => !section || candidate === section,
      }),
  },
};
