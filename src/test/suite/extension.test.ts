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

import {
  parseFindings,
  findingToDiagnostic,
  LintFinding,
  spawnProcess,
} from "../../linter";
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
    assert.equal(props["skillmd-lint.version"].default, "1.1.0");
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