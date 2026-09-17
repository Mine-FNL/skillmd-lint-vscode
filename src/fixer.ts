/**
 * Safe auto-fixes for SKILL.md files.
 *
 * Each fixer is a pure function: `(text) => text`.  They are intentionally
 * conservative — only the patterns documented as "safe" are applied.
 */

export type Fixer = (text: string) => string;

export const FRONTMATTER_TYPO_MAP: Record<string, string> = {
  Name: "name",
  Description: "description",
  NAMe: "name",
  DEScriptioN: "description",
  NaME: "name",
  Desc: "description",
  DESC: "description",
  NAME: "name",
};

/** Strip XML / HTML tags from the front-matter `description` value. */
export const stripXmlFromDescription: Fixer = (text: string) => {
  const fm = readFrontmatter(text);
  if (!fm) {
    return text;
  }
  const desc = fm.values.description;
  if (typeof desc !== "string") {
    return text;
  }
  const cleaned = desc.replace(/<[^>]*>/g, "").replace(/&lt;[^&]*&gt;/g, "").trim();
  if (cleaned === desc) {
    return text;
  }
  const lines = text.split(/\r?\n/);
  const newLines = [...lines];
  for (let i = fm.bodyStartLine; i <= fm.endLine; i++) {
    if (/^description\s*:/i.test(newLines[i] ?? "")) {
      newLines[i] = `description: ${quoteYamlValue(cleaned)}`;
      break;
    }
  }
  return newLines.join("\n");
};

/** Apply the FRONTMATTER_TYPO_MAP rename rules to front-matter keys. */
export const renameFrontmatterTypos: Fixer = (text: string) => {
  const fm = readFrontmatter(text);
  if (!fm) {
    return text;
  }
  const lines = text.split(/\r?\n/);
  let mutated = false;
  for (let i = fm.bodyStartLine; i <= fm.endLine; i++) {
    const line = lines[i] ?? "";
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const [, key, value] = match;
    const canonical = FRONTMATTER_TYPO_MAP[key];
    if (canonical && canonical !== key) {
      lines[i] = `${canonical}: ${value}`;
      mutated = true;
    }
  }
  return mutated ? lines.join("\n") : text;
};

/** Run all safe fixes in order. */
export function applySafeFixes(text: string): string {
  return [renameFrontmatterTypos, stripXmlFromDescription].reduce((acc, f) => f(acc), text);
}

/* --------------------------- internals --------------------------- */

interface Frontmatter {
  bodyStartLine: number;
  endLine: number;
  values: Record<string, unknown>;
}

export function readFrontmatter(text: string): Frontmatter | undefined {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") {
    return undefined;
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return undefined;
  }
  const values: Record<string, unknown> = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i] ?? "";
    const match = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const [, key, raw] = match;
    values[key] = unquoteYamlValue(raw);
  }
  return { bodyStartLine: 1, endLine: end - 1, values };
}

function unquoteYamlValue(raw: string): string {
  let v = raw.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    v = v.slice(1, -1);
  }
  return v;
}

function quoteYamlValue(v: string): string {
  // Use double quotes, escape embedded quotes.  Keep things simple — these
  // descriptions are short and rarely contain complex YAML.
  return `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}