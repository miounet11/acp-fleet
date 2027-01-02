import assert from "node:assert/strict";
import test from "node:test";
import { patternMatches, validateWriteScope } from "../dist/writescope.js";

test("writeScope globs accept in-scope files and reject others", () => {
  assert.equal(patternMatches("src/auth/login.ts", "src/auth/**"), true);
  assert.equal(patternMatches("src/auth/nested/a.ts", "src/auth/**"), true);
  assert.equal(patternMatches("src/billing/pay.ts", "src/auth/**"), false);
  assert.equal(patternMatches("tests/auth/login.test.ts", "tests/auth"), true);
  assert.equal(patternMatches("README.md", "**"), true);

  const ok = validateWriteScope(
    [
      { path: "src/auth/login.ts", status: "M" },
      { path: "tests/auth/login.test.ts", status: "??" },
    ],
    ["src/auth/**", "tests/auth/**"],
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.violations, []);

  const bad = validateWriteScope(
    [
      { path: "src/auth/login.ts", status: "M" },
      { path: "src/secret.ts", status: "M" },
    ],
    ["src/auth/**"],
  );
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.violations, ["src/secret.ts"]);
});

test("empty writeScope is treated as a violation", () => {
  const report = validateWriteScope([{ path: "a.ts", status: "M" }], []);
  assert.equal(report.ok, false);
});

test("writeScope ignores common cache directories and keeps source files strict", () => {
  const report = validateWriteScope(
    [
      { path: "src/app.ts", status: "M" },
      { path: ".pnpm-store/index", status: "??" },
      { path: "lib/__pycache__/app.cpython-312.pyc", status: "??" },
    ],
    ["src/**"],
  );
  assert.equal(report.ok, true);
  const leaked = validateWriteScope(
    [
      { path: "src/app.ts", status: "M" },
      { path: "README.md", status: "M" },
    ],
    ["src/**"],
  );
  assert.equal(leaked.ok, false);
  assert.deepEqual(leaked.violations, ["README.md"]);
});

test("writeScope ignores Swift, npm, and Xcode cache directories at any depth", () => {
  const ignored = validateWriteScope(
    [
      { path: "src/app.ts", status: "M" },
      { path: ".swift-tmp/TemporaryDirectory.3Utwle/.keep-directory", status: "??" },
      { path: "pkg/.swift-tmp/TemporaryDirectory.xx/.keep-directory", status: "??" },
      { path: ".npm-cache-w1/index.json", status: "??" },
      { path: "web/.npm-cache/pkg.tgz", status: "??" },
      { path: ".npm-cache-foo/blob", status: "??" },
      { path: ".dd/Logs/build.log", status: "??" },
      { path: "ios/.dd/Build/Intermediates.noindex/x", status: "??" },
    ],
    ["src/**"],
  );
  assert.equal(ignored.ok, true);
  assert.deepEqual(ignored.violations, []);

  const leaked = validateWriteScope(
    [
      { path: "src/app.ts", status: "M" },
      { path: ".github/workflows/ci.yml", status: "M" },
      { path: "src/other.ts", status: "M" },
    ],
    ["src/app.ts"],
  );
  assert.equal(leaked.ok, false);
  assert.deepEqual(leaked.violations, [".github/workflows/ci.yml", "src/other.ts"]);
});
