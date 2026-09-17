import esbuild from "esbuild";

const watch = process.argv.includes("--watch");

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  platform: "node",
  target: "node18",
  format: "cjs",
  external: ["vscode"],
  sourcemap: true,
  minify: false,
  logLevel: "info",
};

// Also build the test runner so we can run unit tests without VS Code
// when @vscode/test-cli is not used (vitest would also be acceptable).
// We bundle each test file individually so the discovery walker in
// `src/test/suite/index.ts` can find them on disk.
const testEntries = [
  "src/test/suite/index.ts",
  "src/test/suite/extension.test.ts",
];

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  for (const entry of testEntries) {
    const tctx = await esbuild.context({
      entryPoints: [entry],
      bundle: true,
      outfile: entry
        .replace(/^src\//, "out/")
        .replace(/\.ts$/, ".js"),
      platform: "node",
      target: "node18",
      format: "cjs",
      // Alias the `vscode` module to a stub so the suite can run outside
      // the VS Code host.  Only used for tests.
      alias: {
        vscode: "./src/test/suite/vscode-mock.ts",
      },
      sourcemap: true,
      logLevel: "info",
    });
    await tctx.watch();
  }
  console.log("esbuild watching…");
} else {
  await esbuild.build(options);
  for (const entry of testEntries) {
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      outfile: entry
        .replace(/^src\//, "out/")
        .replace(/\.ts$/, ".js"),
      platform: "node",
      target: "node18",
      format: "cjs",
      // Alias the `vscode` module to a stub so the suite can run outside
      // the VS Code host.  Only used for tests.
      alias: {
        vscode: "./src/test/suite/vscode-mock.ts",
      },
      sourcemap: true,
      logLevel: "info",
    });
  }
}