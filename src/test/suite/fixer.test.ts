/**
 * Edge-case tests for the pure fixer functions (src/fixer.ts).
 */

import { strict as assert } from "assert";

import {
  applySafeFixes,
  FRONTMATTER_TYPO_MAP,
  readFrontmatter,
  renameFrontmatterTypos,
  stripXmlFromDescription,
} from "../../fixer";

describe("stripXmlFromDescription (edge cases)", () => {
  it("returns text unchanged when there is no frontmatter", () => {
    const text = "# Heading\n\n<b>body markup</b> is not frontmatter\n";
    assert.strictEqual(stripXmlFromDescription(text), text);
  });

  it("accepts empty input", () => {
    assert.strictEqual(stripXmlFromDescription(""), "");
  });

  it("returns text unchanged when the frontmatter has no description", () => {
    const text = "---\nname: only-a-name\n---\n\n<b>body</b>\n";
    assert.strictEqual(stripXmlFromDescription(text), text);
  });

  it("returns text unchanged when only a typo of the description key exists", () => {
    const text = "---\nDescription: <b>XML</b>\n---\n";
    assert.strictEqual(stripXmlFromDescription(text), text);
  });

  it("returns text unchanged when the description has no XML", () => {
    const text = "---\nname: clean\ndescription: plain text\n---\n";
    assert.strictEqual(stripXmlFromDescription(text), text);
  });

  it("strips tags and writes the description double-quoted", () => {
    const input = "---\nname: demo\ndescription: <b>Bold</b> and <i>italic</i>\n---\n\n# Body\n";
    const expected = '---\nname: demo\ndescription: "Bold and italic"\n---\n\n# Body\n';
    assert.strictEqual(stripXmlFromDescription(input), expected);
  });

  it("strips escaped &lt;...&gt; entities", () => {
    const input =
      "---\nname: demo\ndescription: &lt;b&gt;Bold&lt;/b&gt; and &lt;i&gt;it&lt;/i&gt;\n---\n";
    const expected = '---\nname: demo\ndescription: "Bold and it"\n---\n';
    assert.strictEqual(stripXmlFromDescription(input), expected);
  });

  it("trims whitespace left behind by tag removal", () => {
    const input = "---\nname: demo\ndescription: <br> padded <br>\n---\n";
    const expected = '---\nname: demo\ndescription: "padded"\n---\n';
    assert.strictEqual(stripXmlFromDescription(input), expected);
  });

  it("escapes backslashes and double quotes in the rewritten value", () => {
    const input = '---\nname: demo\ndescription: <b>Say "hi"</b> in C:\\skills\n---\n';
    const expected =
      '---\nname: demo\ndescription: "Say \\"hi\\" in C:\\\\skills"\n---\n';
    assert.strictEqual(stripXmlFromDescription(input), expected);
  });

  it("unquotes a quoted description before stripping", () => {
    const doubleQuoted = '---\nname: demo\ndescription: "<b>quoted</b>"\n---\n';
    assert.strictEqual(
      stripXmlFromDescription(doubleQuoted),
      '---\nname: demo\ndescription: "quoted"\n---\n'
    );
    const singleQuoted = "---\nname: demo\ndescription: '<i>single</i>'\n---\n";
    assert.strictEqual(
      stripXmlFromDescription(singleQuoted),
      '---\nname: demo\ndescription: "single"\n---\n'
    );
  });

  it("only rewrites the description line, even when other keys contain angles", () => {
    const input = "---\nname: <b>keep</b>\ndescription: <i>drop</i> <b>tag</b>\n---\n";
    const expected = '---\nname: <b>keep</b>\ndescription: "drop tag"\n---\n';
    assert.strictEqual(stripXmlFromDescription(input), expected);
  });

  it("rewrites a description line that has spaces before the colon", () => {
    const input = "---\nname: demo\ndescription   : <b>spaced</b>\n---\n";
    const expected = '---\nname: demo\ndescription: "spaced"\n---\n';
    assert.strictEqual(stripXmlFromDescription(input), expected);
  });

  it("preserves CRLF endings when nothing needs rewriting", () => {
    const crlf = "---\r\nname: clean\r\ndescription: plain\r\n---\r\n\r\nBody\r\n";
    assert.strictEqual(stripXmlFromDescription(crlf), crlf);
  });
});

describe("renameFrontmatterTypos (edge cases)", () => {
  it("returns text unchanged when there is no frontmatter", () => {
    const text = "# Title\n\nName: looks-like-a-key\n";
    assert.strictEqual(renameFrontmatterTypos(text), text);
  });

  it("returns text unchanged for unterminated frontmatter", () => {
    const text = "---\nName: broken\n";
    assert.strictEqual(renameFrontmatterTypos(text), text);
  });

  it("does not treat a blank first line followed by --- as frontmatter", () => {
    const text = "\n---\nName: hidden\n---\n";
    assert.strictEqual(renameFrontmatterTypos(text), text);
  });

  it("skips comments, indented lines and list items inside frontmatter", () => {
    const input = [
      "---",
      "# Name: comment",
      "Name: demo",
      "    Name: indented",
      "- Name: list item",
      "---",
      "",
    ].join("\n");
    const expected = [
      "---",
      "# Name: comment",
      "name: demo",
      "    Name: indented",
      "- Name: list item",
      "---",
      "",
    ].join("\n");
    assert.strictEqual(renameFrontmatterTypos(input), expected);
  });

  it("renames every typo listed in FRONTMATTER_TYPO_MAP", () => {
    for (const [typo, canonical] of Object.entries(FRONTMATTER_TYPO_MAP)) {
      const input = `---\n${typo}: value-one\n---\n\nBody\n`;
      const expected = `---\n${canonical}: value-one\n---\n\nBody\n`;
      assert.strictEqual(renameFrontmatterTypos(input), expected, `${typo} -> ${canonical}`);
    }
  });

  it("returns text unchanged when keys are already canonical", () => {
    const text = "---\nname: ok\ndescription: ok\n---\n";
    assert.strictEqual(renameFrontmatterTypos(text), text);
  });

  it("only rewrites lines inside the frontmatter", () => {
    const input = "---\nName: inside\n---\n\nName: outside\nDesc: outside\n";
    const expected = "---\nname: inside\n---\n\nName: outside\nDesc: outside\n";
    assert.strictEqual(renameFrontmatterTypos(input), expected);
  });

  it("preserves values containing colons and trims the separator whitespace", () => {
    const input = "---\nName:\t  demo: with colon\n---\n";
    const expected = "---\nname: demo: with colon\n---\n";
    assert.strictEqual(renameFrontmatterTypos(input), expected);
  });

  it("keeps keys outside the typo map byte-for-byte", () => {
    const input = "---\ncustom_key-2: keep\nname: fine\nDesc: spelled-short\n---\n";
    const expected = "---\ncustom_key-2: keep\nname: fine\ndescription: spelled-short\n---\n";
    assert.strictEqual(renameFrontmatterTypos(input), expected);
  });
});

describe("readFrontmatter (edge cases)", () => {
  it("returns undefined for empty input and for a lone delimiter", () => {
    assert.strictEqual(readFrontmatter(""), undefined);
    assert.strictEqual(readFrontmatter("---"), undefined);
  });

  it("returns undefined when the first line is not a delimiter", () => {
    assert.strictEqual(readFrontmatter("name: x\n---\n"), undefined);
    assert.strictEqual(readFrontmatter("\n---\nname: x\n---\n"), undefined);
  });

  it("returns undefined for unterminated frontmatter", () => {
    assert.strictEqual(readFrontmatter("---\nname: x\ndescription: y\n"), undefined);
  });

  it("accepts delimiters with surrounding whitespace", () => {
    const fm = readFrontmatter("  ---  \nname: x\n---\t\nbody\n");
    assert.ok(fm);
    assert.deepEqual(fm.values, { name: "x" });
    assert.equal(fm.bodyStartLine, 1);
    assert.equal(fm.endLine, 1);
  });

  it("stops at the first closing delimiter", () => {
    const fm = readFrontmatter("---\nname: x\n---\n---\ndescription: body-lookalike\n---\n");
    assert.ok(fm);
    assert.deepEqual(fm.values, { name: "x" });
    assert.equal(fm.endLine, 1);
  });

  it("reports bodyStartLine and endLine for multi-key frontmatter", () => {
    const fm = readFrontmatter("---\nname: x\ndescription: y\n---\nbody\n");
    assert.ok(fm);
    assert.equal(fm.bodyStartLine, 1);
    assert.equal(fm.endLine, 2);
    assert.deepEqual(fm.values, { name: "x", description: "y" });
  });

  it("returns an empty value map for empty frontmatter", () => {
    const fm = readFrontmatter("---\n---\n");
    assert.ok(fm);
    assert.deepEqual(fm.values, {});
    assert.equal(fm.endLine, 0);
    assert.equal(fm.bodyStartLine, 1);
  });

  it("skips lines that are not simple key: value pairs", () => {
    const fm = readFrontmatter(
      "---\n# comment\n- list item\nnot a pair\n  indented: nested\n: empty key\nvalid_key-1: ok\n---\n"
    );
    assert.ok(fm);
    assert.deepEqual(fm.values, { "valid_key-1": "ok" });
  });

  it("keeps colons inside values", () => {
    const fm = readFrontmatter("---\nurl: https://example.com/a:b\n---\n");
    assert.ok(fm);
    assert.equal(fm.values.url, "https://example.com/a:b");
  });

  it("unquotes matching quote pairs and leaves unmatched quotes alone", () => {
    const text = [
      "---",
      'double: "double quoted"',
      "single: 'single quoted'",
      'leading-double: "unterminated',
      'trailing-double: unterminated"',
      "leading-single: 'unterminated",
      "trailing-single: unterminated'",
      "mixed: \"abc'",
      "plain: no quotes at all",
      'padded: "  padded value  "',
      'quoted-with-padding: "x"   ',
      'empty-double: ""',
      "empty-single: ''",
      "---",
      "",
    ].join("\n");
    const fm = readFrontmatter(text);
    assert.ok(fm);
    assert.equal(fm.values.double, "double quoted");
    assert.equal(fm.values.single, "single quoted");
    assert.equal(fm.values["leading-double"], '"unterminated');
    assert.equal(fm.values["trailing-double"], 'unterminated"');
    assert.equal(fm.values["leading-single"], "'unterminated");
    assert.equal(fm.values["trailing-single"], "unterminated'");
    assert.equal(fm.values.mixed, "\"abc'");
    assert.equal(fm.values.plain, "no quotes at all");
    assert.equal(fm.values.padded, "  padded value  ");
    assert.equal(fm.values["quoted-with-padding"], "x");
    assert.equal(fm.values["empty-double"], "");
    assert.equal(fm.values["empty-single"], "");
  });
});

describe("applySafeFixes (edge cases)", () => {
  it("renames a Description typo and then strips its XML", () => {
    const input = "---\nDescription: <b>XML</b>\n---\n";
    const expected = '---\ndescription: "XML"\n---\n';
    assert.strictEqual(applySafeFixes(input), expected);
  });

  it("applies rename before strip across multiple keys", () => {
    const input = "---\nName: demo-skill\nDESC: <b>Desc</b>\n---\n";
    const expected = '---\nname: demo-skill\ndescription: "Desc"\n---\n';
    assert.strictEqual(applySafeFixes(input), expected);
  });

  it("leaves a renamed Description unquoted when there is no XML", () => {
    const input = "---\nDescription: plain value\n---\n";
    const expected = "---\ndescription: plain value\n---\n";
    assert.strictEqual(applySafeFixes(input), expected);
  });

  it("is a no-op for text without frontmatter", () => {
    const text = "Name: not frontmatter <b>x</b>\n";
    assert.strictEqual(applySafeFixes(text), text);
  });
});
