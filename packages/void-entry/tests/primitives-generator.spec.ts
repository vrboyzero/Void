import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const moduleName = "@deepseek-ai/dsh-client-ui-primitives";
const generator = fileURLToPath(new URL("../../../scripts/gen-primitives-types.mjs", import.meta.url));
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "void-primitives-"));
  temporaryRoots.push(root);
  const script = join(root, "scripts/gen-primitives-types.mjs");
  const client = join(root, "packages/void-entry/src/client");
  mkdirSync(dirname(script), { recursive: true });
  mkdirSync(client, { recursive: true });
  copyFileSync(generator, script);
  writeFileSync(join(client, "panel.ts"), `import { Button } from "${moduleName}";\n`);
  return { root, script };
}

function createPackage(packageDir: string, types: string, version: string) {
  const index = join(packageDir, types);
  mkdirSync(dirname(index), { recursive: true });
  writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: moduleName, types, version }));
  writeFileSync(index, "export { Button } from './Button.tsx';\n");
  writeFileSync(join(dirname(index), "Button.d.ts"), "export declare function Button(): string;\n");
}

function run(script: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
}

/**
 * 把「本机没有独立 primitives 包、只能按已装 web frontend 的版本去 npm 取」这条路径
 * 摆好：假 tar 包、假全局 npm 根、假 npm（`VOID_TEST_FAIL_PACK=1` 时 pack 直接失败，
 * 用来证明第二次跑没有联网）。
 */
function downloadable() {
  const { root, script } = fixture();
  const version = "9.9.9-rc.3";
  const packageDir = join(root, "download/package");
  const archive = join(root, "package.tgz");
  createPackage(packageDir, "lib/types/client/index.d.ts", version);
  const packed = spawnSync("tar", ["-czf", archive, "-C", dirname(packageDir), "package"], { encoding: "utf8" });
  expect(packed.status, packed.stderr).toBe(0);

  const globalRoot = join(root, "global");
  const frontend = join(globalRoot, "@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-frontend");
  mkdirSync(frontend, { recursive: true });
  writeFileSync(join(frontend, "package.json"), JSON.stringify({ devDependencies: { [moduleName]: version } }));
  const bin = join(root, "bin");
  mkdirSync(bin);
  const fakeNpm = join(bin, "npm.cjs");
  writeFileSync(fakeNpm, `
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'root') process.stdout.write(process.env.VOID_TEST_GLOBAL_ROOT);
else if (args[0] === 'pack' && args[1] === process.env.VOID_TEST_PACKAGE) {
  if (process.env.VOID_TEST_FAIL_PACK === '1') process.exit(1);
  fs.copyFileSync(process.env.VOID_TEST_ARCHIVE, path.join(args[3], 'package.tgz'));
} else process.exit(1);
`);
  if (process.platform === "win32") {
    writeFileSync(join(bin, "npm.cmd"), `@"${process.execPath}" "${fakeNpm}" %*\r\n`);
  } else {
    const executable = join(bin, "npm");
    writeFileSync(executable, `#!${process.execPath}\nrequire(${JSON.stringify(fakeNpm)});\n`);
    chmodSync(executable, 0o755);
  }
  const env = {
    ...process.env,
    PATH: [bin, process.env.PATH ?? ""].join(delimiter),
    DSH_HOST_PRIMITIVES_DIR: "",
    VOID_TEST_GLOBAL_ROOT: globalRoot,
    VOID_TEST_PACKAGE: `${moduleName}@${version}`,
    VOID_TEST_ARCHIVE: archive,
  };
  return { root, script, frontend, env, version };
}

describe("host primitives generator", () => {
  it("reads the type entry declared by both host package layouts", () => {
    const { root, script } = fixture();
    const oldPackage = join(root, "old");
    const newPackage = join(root, "new");
    createPackage(oldPackage, "lib/types/index.d.ts", "0.2.2-rc.5");
    createPackage(newPackage, "lib/types/client/index.d.ts", "0.2.3-alpha.4");

    const generated = run(script, ["--from", oldPackage]);
    expect(generated.status, generated.stderr).toBe(0);
    expect(generated.stdout).toContain("0.2.2-rc.5");
    const checked = run(script, ["--check", "--from", newPackage]);
    expect(checked.status, checked.stderr).toBe(0);
  });

  it("downloads the installed frontend's exact primitives version when the package is absent", () => {
    const { script, frontend, env, version } = downloadable();
    const generated = run(script, [], env);
    expect(generated.status, generated.stderr).toBe(0);
    expect(generated.stderr).toContain(`${moduleName}@${version}`);

    writeFileSync(join(frontend, "package.json"), JSON.stringify({ devDependencies: { [moduleName]: `^${version}` } }));
    const rejected = run(script, ["--check"], env);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain("未声明精确的");
  });

  // 门禁是 pack-all.ps1 的第一步：下载过一次之后，断网也得能继续跑（2026-12-12 复审 R8）。
  it("reuses the versioned cache instead of downloading again", () => {
    const { script, env, version } = downloadable();
    const first = run(script, [], env);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stderr).toContain(`从 npm 取 ${moduleName}@${version}`);

    const offline = run(script, [], { ...env, VOID_TEST_FAIL_PACK: "1" });
    expect(offline.status, offline.stderr).toBe(0);
    expect(offline.stderr).toContain(`用缓存的 ${moduleName}@${version}`);
    expect(offline.stderr).not.toContain("从 npm 取");
  });
});
