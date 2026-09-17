/**
 * Standalone Mocha entry — runs the suite directly under Node so we can
 * validate the linter/fixer logic without launching the VS Code host.
 *
 * `npm test` invokes the compiled bundle in `out/test/suite/index.js`.
 */

import * as fs from "fs";
import * as path from "path";
import Mocha from "mocha";

export function run(): Promise<void> {
  const mocha = new Mocha({ ui: "bdd", color: true, timeout: 10_000 });
  const testsRoot = path.resolve(__dirname, "..");

  // In compiled form, sibling files live next to this index (out/test/...).
  // Walk the directory tree for `.test.js` files so any future sub-suite is
  // picked up.
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".test.js")) {
        files.push(full);
      }
    }
  };
  walk(testsRoot);
  files.sort();
  for (const f of files) {
    mocha.addFile(f);
  }
  return new Promise((resolve, reject) => {
    try {
      mocha.run((failures) => {
        if (failures > 0) {
          reject(new Error(`${failures} test(s) failed`));
        } else {
          resolve();
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}