import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteProfile } from "../src/soul-library.js";

/**
 * 归档回滚的二次故障。用确定性注入（不是真 OS 故障）：`rename` 在「回收站 → 档案」方向
 * 失败，`appendFile` 在写删除留痕时失败。真 OS 下的同一场景仍列在文档的未验证清单里。
 */

const fault = vi.hoisted(() => ({
  rename: undefined as ((from: string, to: string) => boolean) | undefined,
  appendFile: undefined as ((file: string) => boolean) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const broken = (message: string) => Object.assign(new Error(message), { code: "EIO" });
  return {
    ...actual,
    async rename(from: string, to: string) {
      if (fault.rename?.(String(from), String(to)) === true) throw broken("simulated rename failure");
      return actual.rename(from, to);
    },
    async appendFile(file: string, ...rest: unknown[]) {
      if (fault.appendFile?.(String(file)) === true) throw broken("simulated append failure");
      return (actual.appendFile as unknown as (...args: unknown[]) => Promise<void>)(file, ...rest);
    },
  };
});

const roots: string[] = [];

beforeEach(() => {
  fault.rename = undefined;
  fault.appendFile = undefined;
});

afterEach(async () => {
  fault.rename = undefined;
  fault.appendFile = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setup() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "void-archive-rollback-"));
  roots.push(dataDir);
  const archive = path.join(dataDir, "agents", "甲档案");
  await mkdir(path.join(archive, "history"), { recursive: true });
  await writeFile(path.join(archive, "SOUL.md"), "---\nid: first\nname: 甲\nsummary: test\n---\n底线正文。\n");
  await writeFile(path.join(archive, "state.json"), JSON.stringify({ activeFacetId: null }));
  await writeFile(path.join(archive, "history", "SOUL-abc.md"), "旧版正文。\n");
  await mkdir(path.join(dataDir, "trash"), { recursive: true });
  await writeFile(path.join(dataDir, "trash", "deletions.jsonl"), "");
  return { dataDir, archive, trash: path.join(dataDir, "trash") };
}

describe("档案回收的回滚", () => {
  it("回滚本身失败时如实报「恢复未完成」，并留下可检查的两侧", async () => {
    const { dataDir, archive, trash } = await setup();
    fault.appendFile = (file) => file.endsWith("deletions.jsonl");
    fault.rename = (from) => from.split(path.sep).includes("trash");

    const error: unknown = await deleteProfile(dataDir, { profileId: "first" }).catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(AggregateError);
    const aggregate = error as AggregateError;
    expect(aggregate.message).toMatch(/回收失败且恢复未完成/);
    expect(aggregate.errors).toHaveLength(2);

    // 回滚没成功，就不许留下「档案还在」的假象：目录被重建但三个白名单文件都在回收站。
    expect(existsSync(archive)).toBe(true);
    expect(await readdir(archive)).toEqual([]);
    const trashDir = (await readdir(trash)).find((name) => name.endsWith("-甲档案"));
    expect(trashDir).toBeDefined();
    expect((await readdir(path.join(trash, trashDir!))).sort()).toEqual(["SOUL.md", "history", "state.json"]);
  });

  it("留痕写失败但回滚成功时，档案原样回来，只把原始错误抛出去", async () => {
    const { dataDir, archive, trash } = await setup();
    fault.appendFile = (file) => file.endsWith("deletions.jsonl");

    await expect(deleteProfile(dataDir, { profileId: "first" })).rejects.toMatchObject({ code: "EIO" });

    expect((await readdir(archive)).sort()).toEqual(["SOUL.md", "history", "state.json"]);
    expect(await readFile(path.join(archive, "SOUL.md"), "utf8")).toContain("底线正文");
    // 回滚完成后空回收目录也清了；归档留痕还在（那一行没写进去）。
    expect(await readdir(trash)).toEqual(["deletions.jsonl"]);
  });
});
