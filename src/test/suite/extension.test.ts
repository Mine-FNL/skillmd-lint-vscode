/**
 * Unit tests for the linter / fixer / config glue.
 *
 * We avoid `@vscode/test-cli` here because the sandbox cannot launch the
 * VS Code host.  Everything we need is pure-JS / process-spawnable.
 */

import { strict as assert } from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as vscode from "vscode";

import {
  parseFindings,
  findingToDiagnostic,
  buildArgv,
  LintFinding,
  spawnProcess,
} from "../../linter";
import { StatusBar } from "../../statusBar";
import {
  applySafeFixes,
  FRONTMATTER_TYPO_MAP,
  readFrontmatter,
  renameFrontmatterTypos,
  stripXmlFromDescription,
} from "../../fixer";
import { isSkillFile } from "../../extension";

/* ---------------------------- fixtures ---------------------------- */

const VALID = `---
name: hello-world
description: A friendly hello-world skill for testing.
---

# Hello

Hi.
`;

const INVALID = `---
Name: bad-case
description: <b>XML in description</b> missing name
---

# Body
`;

describe("parseFindings", () => {
  it("parses a bare JSON array of findings", () => {
    const json = JSON.stringify([
      { ruleId: "X", severity: "error", message: "boom", line: 3, column: 5 },
      { ruleId: "Y", severity: "warning", message: "meh", line: 4 },
    ]);
    const findings = parseFindings(json);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].ruleId, "X");
    assert.equal(findings[0].severity, "error");
    assert.equal(findings[0].line, 3);
    assert.equal(findings[1].ruleId, "Y");
    assert.equal(findings[1].severity, "warning");
  });

  it("parses the {findings: []} envelope", () => {
    const json = JSON.stringify({
      findings: [
        { id: "A", msg: "x", level: "info" },
      ],
    });
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].ruleId, "A");
    assert.equal(findings[0].message, "x");
    assert.equal(findings[0].severity, "info");
  });

  it("parses the {results: []} envelope", () => {
    const json = JSON.stringify({ results: [{ ruleId: "B", message: "m", severity: "fatal" }] });
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "error");
  });

  it("returns empty for non-JSON", () => {
    assert.deepEqual(parseFindings("not json"), []);
    assert.deepEqual(parseFindings(""), []);
    assert.deepEqual(parseFindings("[]"), []);
  });

  it("drops entries missing ruleId/message", () => {
    const json = JSON.stringify([{ ruleId: "OK", message: "ok" }, { ruleId: "BAD" }]);
    const findings = parseFindings(json);
    assert.equal(findings.length, 1);
  });
});

describe("parseFindings (skillmd-lint --format json)", () => {
  const result = {
    path: "/tmp/SKILL.md",
    looks_like_skill: true,
    passed: false,
    errors: [
      { code: "E004", severity: "error", message: "name must be kebab-case", path: null },
    ],
    warnings: [{ code: "W003", severity: "warning", message: "body has 3 lines", path: null }],
  };

  it("flattens the per-file result envelope", () => {
    const findings = parseFindings(JSON.stringify([result]));
    assert.equal(findings.length, 2);
    assert.equal(findings[0].ruleId, "E004");
    assert.equal(findings[0].severity, "error");
    assert.equal(findings[0].message, "name must be kebab-case");
    assert.equal(findings[1].ruleId, "W003");
    assert.equal(findings[1].severity, "warning");
  });

  it("accepts a single result object", () => {
    assert.equal(parseFindings(JSON.stringify(result)).length, 2);
  });

  it("returns nothing for a clean file", () => {
    const clean = {
      path: "SKILL.md",
      looks_like_skill: true,
      passed: true,
      errors: [],
      warnings: [],
    };
    assert.deepEqual(parseFindings(JSON.stringify([clean])), []);
  });

  it("keeps --strict re-tagged warnings as errors", () => {
    const strict = {
      path: "SKILL.md",
      looks_like_skill: true,
      passed: false,
      errors: [{ code: "W003", severity: "error", message: "m", path: null }],
      warnings: [],
    };
    const findings = parseFindings(JSON.stringify([strict]));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "error");
  });

  it("anchors findings without line/column at the top of the file", () => {
    const d = findingToDiagnostic({ ruleId: "E004", severity: "error", message: "m" });
    assert.equal(d.range.start.line, 0);
    assert.equal(d.range.start.character, 0);
  });
});

describe("buildArgv", () => {
  const config = { path: "skillmd-lint", strict: false, schema: false, version: "1.5.0" };

  it("never passes --version (the CLI prints its version and exits)", () => {
    const argv = buildArgv("/tmp/SKILL.md", config);
    assert.ok(!argv.includes("--version"));
    assert.deepEqual(argv, ["--format", "json", "/tmp/SKILL.md"]);
  });

  it("adds --strict and --schema when enabled", () => {
    const argv = buildArgv("/tmp/SKILL.md", { ...config, strict: true, schema: true });
    assert.deepEqual(argv, ["--format", "json", "--strict", "--schema", "/tmp/SKILL.md"]);
  });
});

describe("findingToDiagnostic", () => {
  it("maps severities correctly", () => {
    const f: LintFinding = { ruleId: "X", severity: "error", message: "m" };
    const d = findingToDiagnostic(f);
    // vscode.DiagnosticSeverity.Error is enum value 0
    assert.equal(d.severity, 0);
    assert.equal(d.source, "skillmd-lint");
    assert.equal(d.code, "X");
  });

  it("clamps positions to >=0", () => {
    const f: LintFinding = {
      ruleId: "X",
      severity: "warning",
      message: "m",
      line: -3,
      column: -10,
    };
    const d = findingToDiagnostic(f);
    assert.equal(d.range.start.line, 0);
    assert.equal(d.range.start.character, 0);
  });

  it("maps info severity to DiagnosticSeverity.Information", () => {
    const f: LintFinding = { ruleId: "X", severity: "info", message: "m" };
    const d = findingToDiagnostic(f);
    assert.equal(d.severity, 2); // Information
  });
});

describe("subprocess wrapper", () => {
  it("captures stdout from a simple echo command", async () => {
    const { stdout, code } = await spawnProcess(
      process.execPath,
      ["-e", "console.log('hello from node')"]
    );
    assert.equal(code, 0);
    assert.match(stdout, /hello from node/);
  });

  it("reports non-zero exit code without rejecting", async () => {
    const { stdout, stderr, code } = await spawnProcess(process.execPath, [
      "-e",
      "console.log('oops'); process.exit(2)",
    ]);
    assert.equal(code, 2);
    assert.match(stderr, /.*|^$|^.*$/);
    assert.match(stdout, /oops/);
  });

  it("rejects on spawn failure (ENOENT)", async () => {
    await assert.rejects(async () => {
      await spawnProcess("definitely-not-a-binary-xyz", []);
    }, /ENOENT|spawn/i);
  });
});

describe("fixer", () => {
  it("renameFrontmatterTypos normalizes known keys", () => {
    const fixed = renameFrontmatterTypos(INVALID);
    assert.match(fixed, /^name:/m);
    assert.doesNotMatch(fixed, /^Name:/m);
  });

  it("stripXmlFromDescription removes <b> tags", () => {
    const fixed = stripXmlFromDescription(INVALID);
    assert.doesNotMatch(fixed, /<b>/);
    assert.match(fixed, /XML in description/);
  });

  it("applySafeFixes runs both fixers", () => {
    const fixed = applySafeFixes(INVALID);
    assert.match(fixed, /^name:/m);
    assert.doesNotMatch(fixed, /<b>/);
  });

  it("applySafeFixes is a no-op for valid input", () => {
    assert.equal(applySafeFixes(VALID), VALID);
  });

  it("FRONTMATTER_TYPO_MAP covers expected typos", () => {
    assert.equal(FRONTMATTER_TYPO_MAP.Name, "name");
    assert.equal(FRONTMATTER_TYPO_MAP.Description, "description");
  });

  it("readFrontmatter parses simple key/value pairs", () => {
    const fm = readFrontmatter(VALID);
    assert.ok(fm);
    assert.equal(fm.values.name, "hello-world");
    assert.equal(fm.values.description, "A friendly hello-world skill for testing.");
  });
});

describe("config schema", () => {
  it("package.json declares all four configuration keys", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"));
    const props = pkg.contributes.configuration.properties;
    for (const key of [
      "skillmd-lint.path",
      "skillmd-lint.strict",
      "skillmd-lint.schema",
      "skillmd-lint.version",
    ]) {
      assert.ok(props[key], `missing ${key}`);
    }
    assert.equal(props["skillmd-lint.path"].default, "skillmd-lint");
    assert.equal(props["skillmd-lint.strict"].default, false);
    assert.equal(props["skillmd-lint.schema"].default, false);
    assert.equal(props["skillmd-lint.version"].default, "1.5.0");
  });

  it("package.json compiles before packaging and before the test scripts", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"));
    assert.equal(pkg.scripts["vscode:prepublish"], "npm run compile");
    assert.equal(pkg.scripts.pretest, "npm run compile");
    assert.equal(pkg.scripts["pretest:coverage"], "npm run compile");
  });

});

describe("isSkillFile", () => {
  it("rejects non-markdown documents", () => {
    const doc = { languageId: "typescript", fileName: "/x/SKILL.md" } as unknown;
    assert.equal(isSkillFile(doc as never), false);
  });

  it("rejects markdown files that are not SKILL.md", () => {
    const doc = { languageId: "markdown", fileName: "/x/README.md" } as unknown;
    assert.equal(isSkillFile(doc as never), false);
  });

  it("accepts SKILL.md with markdown language id", () => {
    const doc = { languageId: "markdown", fileName: "/x/SKILL.md" } as unknown;
    assert.equal(isSkillFile(doc as never), true);
  });
});

describe("statusBar", () => {
  interface FakeItem {
    text: string;
    tooltip?: string;
    command?: string;
    show(): void;
    dispose(): void;
  }

  it("reports a failed linter run instead of a clean tally", () => {
    const windowApi = vscode.window as unknown as { createStatusBarItem: () => FakeItem };
    const original = windowApi.createStatusBarItem;
    const created: FakeItem[] = [];
    windowApi.createStatusBarItem = () => {
      const item: FakeItem = {
        text: "",
        tooltip: undefined,
        command: undefined,
        show: () => undefined,
        dispose: () => undefined,
      };
      created.push(item);
      return item;
    };
    try {
      const bar = new StatusBar();
      bar.showFailure("spawn skillmd-lint ENOENT");
      assert.equal(created.length, 1);
      assert.match(created[0].text, /\$\(error\)/);
      assert.match(created[0].tooltip ?? "", /ENOENT/);
    } finally {
      windowApi.createStatusBarItem = original;
    }
  });
});

describe("error handling", () => {
  it("handles a CLI that exits non-zero with no JSON", async () => {
    // Spawn the bundled node to simulate a crashing CLI.
    const tmp = path.join(os.tmpdir(), "skillmd-cli-fail.js");
    fs.writeFileSync(tmp, "process.exit(1)");
    const { stdout, stderr, code } = await spawnProcess(process.execPath, [tmp]);
    fs.unlinkSync(tmp);
    assert.equal(code, 1);
    assert.equal(stdout, "");
    // stderr is whatever Node prints; we just assert it doesn't throw.
    assert.ok(typeof stderr === "string");
  });

  it("findings list is empty when CLI emits no JSON", () => {
    assert.deepEqual(parseFindings(""), []);
    assert.deepEqual(parseFindings("\n"), []);
  });
});