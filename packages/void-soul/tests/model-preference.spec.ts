import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deleteProfile, selectFacetForProfile } from "../src/soul-library.js";
import {
  loadModelPreferences, MODEL_PREFERENCE_FILE, MODEL_PREFERENCE_LOCK_OWNER_FILE, saveModelPreference, withModelPreferenceLock,
} from "../src/model-preference.js";

const roots: string[] = [];
const route = { provider: "provider/one", model: "namespace/same" };
const secondRoute = { provider: "provider/two", model: "namespace/same", reasoningEffort: "off" };

async function setup() {
  const dataDir = await mkdtemp(path.join(tmpdir(), "void-model-preference-"));
  roots.push(dataDir);
  const first = path.join(dataDir, "agents", "甲档案");
  const second = path.join(dataDir, "agents", "乙档案");
  for (const [id, directory] of [["first", first], ["second", second]] as const) {
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "SOUL.md"), `---\nid: ${id}\nname: ${id}\nsummary: test\n---\n测试档案。\n`);
  }
  return { dataDir, first, second };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const row = (agentId: string, modelRevision: number, selection: object | null) => ({ agentId, preference: { modelRevision, selection } });

describe("档案模型偏好", () => {
  it("缺文件只读为 0；按稳定 id 保存并冷读，清除递增且不碰角色文件", async () => {
    const { dataDir, first, second } = await setup();
    expect(await loadModelPreferences(dataDir)).toEqual([row("first", 0, null), row("second", 0, null)]);
    expect(await readFile(path.join(first, MODEL_PREFERENCE_FILE)).catch((error: NodeJS.ErrnoException) => error.code)).toBe("ENOENT");
    expect(existsSync(path.join(dataDir, "runtime"))).toBe(false);
    await selectFacetForProfile(dataDir, { profileId: "first", facetId: null });
    const facetFile = path.join(first, "state.json");
    const facetBefore = await readFile(facetFile);
    const soulBefore = await readFile(path.join(first, "SOUL.md"));
    expect(await saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: route })).toEqual(row("first", 1, route));
    expect(JSON.parse(await readFile(path.join(first, MODEL_PREFERENCE_FILE), "utf8"))).toEqual({ schemaVersion: 1, modelRevision: 1, selection: route });
    expect(existsSync(path.join(second, MODEL_PREFERENCE_FILE))).toBe(false);
    expect(await readFile(facetFile)).toEqual(facetBefore);
    expect(await readFile(path.join(first, "SOUL.md"))).toEqual(soulBefore);
    expect(await saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 1, selection: secondRoute })).toEqual(row("first", 2, secondRoute));
    expect(await saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 2, selection: null })).toEqual(row("first", 3, null));
    expect(await loadModelPreferences(dataDir)).toEqual([row("first", 3, null), row("second", 0, null)]);
  });

  it("同一修订的并发写只有一条成功；过期保存不覆盖", async () => {
    const { dataDir } = await setup();
    const settled = await Promise.allSettled([route, secondRoute].map(selection => saveModelPreference(dataDir, {
      agentId: "first", expectedModelRevision: 0, selection,
    })));
    expect(settled.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const failed = settled.find(result => result.status === "rejected");
    expect(["conflict", "locked"]).toContain(failed?.reason.code);
    await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: null })).rejects.toMatchObject({ code: "conflict" });
    const winner = settled.find(result => result.status === "fulfilled");
    expect(await loadModelPreferences(dataDir)).toEqual([winner?.value, row("second", 0, null)]);
  });

  it("坏 JSON 或未知版本只影响自己的卡，拒绝覆盖原始字节", async () => {
    const { dataDir, first } = await setup();
    const file = path.join(first, MODEL_PREFERENCE_FILE);
    for (const bad of ["{", '{"schemaVersion":2,"modelRevision":1,"selection":null}']) {
      await writeFile(file, bad);
      expect(await loadModelPreferences(dataDir)).toEqual([{ agentId: "first", error: "unreadable" }, row("second", 0, null)]);
      await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: route })).rejects.toMatchObject({ code: "unreadable" });
      expect(await readFile(file, "utf8")).toBe(bad);
    }
  });

  // 加字段（例如 §7 里留着的 generation）不能让现存文件变成「损坏」：判据是 schemaVersion，
  // 不是键的个数。多出来的键读得懂就忽略，保存时按本版本的结构重写。
  it("同版本多出来的字段照读，保存后按当前结构落盘", async () => {
    const { dataDir, first } = await setup();
    const file = path.join(first, MODEL_PREFERENCE_FILE);
    const future = { schemaVersion: 1, modelRevision: 4, selection: route, profileGeneration: "g-1" };
    await writeFile(file, JSON.stringify(future));
    expect(await loadModelPreferences(dataDir)).toEqual([row("first", 4, route), row("second", 0, null)]);
    await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 4, selection: secondRoute }))
      .resolves.toEqual(row("first", 5, secondRoute));
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schemaVersion: 1, modelRevision: 5, selection: secondRoute });
  });

  it("第二个模块实例的保存和回收都不能越过同一档案写锁", async () => {
    const { dataDir, second } = await setup();
    const { vi } = await import("vitest");
    const firstWriter = await import("../src/model-preference.js");
    vi.resetModules();
    const otherWriter = await import("../src/model-preference.js");
    const otherLibrary = await import("../src/soul-library.js");
    expect(otherWriter.saveModelPreference).not.toBe(firstWriter.saveModelPreference);
    expect(otherLibrary.deleteProfile).not.toBe(deleteProfile);

    const attempt = { agentId: "first", expectedModelRevision: 0, selection: route };
    await firstWriter.withModelPreferenceLock(dataDir, "first", async () => {
      const lock = path.join(await realpath(dataDir), "runtime", "model-preference-locks", createHash("sha256").update("first").digest("hex"));
      const contender = `
        const { mkdirSync } = require("node:fs");
        try {
          mkdirSync(process.argv[1]);
          process.exitCode = 1;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
        }
      `;
      execFileSync(process.execPath, ["-e", contender, lock], { stdio: "inherit", timeout: 5000 });
      await expect(otherWriter.saveModelPreference(dataDir, attempt)).rejects.toMatchObject({ code: "locked" });
      await expect(otherLibrary.deleteProfile(dataDir, { profileId: "first" })).rejects.toMatchObject({ code: "locked" });
      expect(await loadModelPreferences(dataDir)).toEqual([row("first", 0, null), row("second", 0, null)]);
      // 锁仅挡同一档案，不影响其他卡片。
      await otherWriter.saveModelPreference(dataDir, { ...attempt, agentId: "second" });
      expect(existsSync(path.join(second, MODEL_PREFERENCE_FILE))).toBe(true);
    });
    await expect(otherWriter.saveModelPreference(dataDir, attempt)).resolves.toEqual(row("first", 1, route));
    await expect(otherLibrary.deleteProfile(dataDir, { profileId: "first" })).resolves.toMatchObject({ moved: ["SOUL.md", MODEL_PREFERENCE_FILE] });
    await expect(firstWriter.saveModelPreference(dataDir, attempt)).rejects.toMatchObject({ code: "not-found" });
  });

  it("写锁时留下 owner.json，收尾把锁目录整份删掉", async () => {
    const { dataDir } = await setup();
    const locks = path.join(await realpath(dataDir), "runtime", "model-preference-locks");
    const lock = path.join(locks, createHash("sha256").update("first").digest("hex"));
    await withModelPreferenceLock(dataDir, "first", async () => {
      const owner = JSON.parse(await readFile(path.join(lock, MODEL_PREFERENCE_LOCK_OWNER_FILE), "utf8")) as Record<string, unknown>;
      expect(owner).toMatchObject({ pid: process.pid, host: hostname(), agentId: "first" });
      expect(typeof owner.startedAt).toBe("string");
    });
    expect(await readdir(locks)).toEqual([]);
  });

  it("他进程留下的锁给出可照着删的文案，删掉锁目录后继续", async () => {
    const { dataDir } = await setup();
    const { vi } = await import("vitest");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const locks = path.join(await realpath(dataDir), "runtime", "model-preference-locks");
    const lock = path.join(locks, createHash("sha256").update("first").digest("hex"));
    const attempt = { agentId: "first", expectedModelRevision: 0, selection: route };
    await mkdir(lock, { recursive: true });
    await writeFile(path.join(lock, MODEL_PREFERENCE_LOCK_OWNER_FILE), JSON.stringify({
      pid: 4242, host: "other-box", startedAt: "2026-12-12T00:00:00.000Z", agentId: "first",
    }));
    try {
      await expect(saveModelPreference(dataDir, attempt)).rejects.toMatchObject({
        code: "locked", message: expect.stringMatching(/pid 4242 @ other-box/),
      });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("runtime/model-preference-locks/"));
    } finally {
      warn.mockRestore();
    }
    await rm(lock, { recursive: true, force: true });
    await expect(saveModelPreference(dataDir, attempt)).resolves.toEqual(row("first", 1, route));
    expect(await readdir(locks)).toEqual([]);
  });

  it("独立 Node 进程留下的锁同时阻止保存与回收，人工清理后可继续", async () => {
    const { dataDir } = await setup();
    const locks = path.join(await realpath(dataDir), "runtime", "model-preference-locks");
    const lock = path.join(locks, createHash("sha256").update("first").digest("hex"));
    const options = { stdio: "inherit" as const, timeout: 5000 };
    execFileSync(process.execPath, ["-e", "require('node:fs').mkdirSync(process.argv[1], { recursive: true })", lock], options);
    const attempt = { agentId: "first", expectedModelRevision: 0, selection: route };
    await expect(saveModelPreference(dataDir, attempt)).rejects.toMatchObject({ code: "locked" });
    await expect(deleteProfile(dataDir, { profileId: "first" })).rejects.toMatchObject({ code: "locked" });
    expect(await loadModelPreferences(dataDir)).toEqual([row("first", 0, null), row("second", 0, null)]);
    expect(existsSync(lock)).toBe(true);
    execFileSync(process.execPath, ["-e", "require('node:fs').rmdirSync(process.argv[1])", lock], options);
    await expect(saveModelPreference(dataDir, attempt)).resolves.toEqual(row("first", 1, route));
    expect(await readdir(locks)).toEqual([]);
  });

  it("JSON 转义后超出读取上限的选择拒绝保存，现有文件仍可冷读", async () => {
    const { dataDir, first } = await setup();
    await saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: route });
    const before = await readFile(path.join(first, MODEL_PREFERENCE_FILE));
    const selection = { provider: "\ud800".repeat(1024), model: "\ud801".repeat(1024), reasoningEffort: "\ud802".repeat(1024) };
    await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 1, selection })).rejects.toMatchObject({ code: "invalid" });
    expect(await readFile(path.join(first, MODEL_PREFERENCE_FILE))).toEqual(before);
    expect(await loadModelPreferences(dataDir)).toEqual([row("first", 1, route), row("second", 0, null)]);
  });

  it("数据根缺失时列空表且保持只读，未知档案也不会创建目录", async () => {
    const { dataDir } = await setup();
    const missing = path.join(dataDir, "missing");
    expect(await loadModelPreferences(missing)).toEqual([]);
    await expect(saveModelPreference(missing, { agentId: "first", expectedModelRevision: 0, selection: route })).rejects.toMatchObject({ code: "not-found" });
    await expect(saveModelPreference(dataDir, { agentId: "missing", expectedModelRevision: 0, selection: route })).rejects.toMatchObject({ code: "not-found" });
    expect(existsSync(missing)).toBe(false);
    expect(existsSync(path.join(dataDir, "runtime"))).toBe(false);
  });

  it("锁父目录是 junction 时拒绝保存与回收，链接目标保持原样", async () => {
    for (const linkedParent of ["runtime", "model-preference-locks"]) {
      const { dataDir, first } = await setup();
      const outside = path.join(dataDir, "outside-locks");
      await mkdir(outside);
      await writeFile(path.join(outside, "keep.txt"), "保留");
      const runtime = path.join(dataDir, "runtime");
      if (linkedParent !== "runtime") await mkdir(runtime);
      const linked = linkedParent === "runtime" ? runtime : path.join(runtime, linkedParent);
      await symlink(outside, linked, "junction");
      await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: route })).rejects.toMatchObject({ code: "unreadable" });
      await expect(deleteProfile(dataDir, { profileId: "first" })).rejects.toMatchObject({ code: "unreadable" });
      expect(await readdir(outside)).toEqual(["keep.txt"]);
      expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("保留");
      expect(existsSync(path.join(first, "SOUL.md"))).toBe(true);
      expect(existsSync(path.join(first, MODEL_PREFERENCE_FILE))).toBe(false);
      expect(existsSync(path.join(dataDir, "trash"))).toBe(false);
    }
  });

  it("拒绝 C1 控制字符，不创建偏好文件", async () => {
    const { dataDir, first } = await setup();
    await expect(saveModelPreference(dataDir, {
      agentId: "first", expectedModelRevision: 0, selection: { ...route, reasoningEffort: "bad\u0085effort" },
    })).rejects.toMatchObject({ code: "invalid" });
    expect(existsSync(path.join(first, MODEL_PREFERENCE_FILE))).toBe(false);
    expect(existsSync(path.join(dataDir, "runtime"))).toBe(false);
  });

  it("拒绝偏好硬链接，回收前中止且不改目标原文", async () => {
    const { link } = await import("node:fs/promises");
    const { dataDir, first } = await setup();
    const outside = path.join(dataDir, "elsewhere.json");
    const original = '{"schemaVersion":1,"modelRevision":0,"selection":null}';
    await writeFile(outside, original);
    await link(outside, path.join(first, MODEL_PREFERENCE_FILE));
    expect(await loadModelPreferences(dataDir)).toEqual([{ agentId: "first", error: "unreadable" }, row("second", 0, null)]);
    await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: route })).rejects.toMatchObject({ code: "unreadable" });
    await expect(deleteProfile(dataDir, { profileId: "first" })).rejects.toMatchObject({ code: "unreadable" });
    expect(existsSync(path.join(first, "SOUL.md"))).toBe(true);
    expect(existsSync(path.join(dataDir, "trash"))).toBe(false);
    expect(await readFile(outside, "utf8")).toBe(original);
  });

  it("拒绝档案偏好 junction，其他档案与目标不受影响", async () => {
    const { dataDir, first } = await setup();
    const outside = path.join(dataDir, "elsewhere");
    await mkdir(outside);
    await writeFile(path.join(outside, "keep.txt"), "保留");
    await symlink(outside, path.join(first, MODEL_PREFERENCE_FILE), "junction");
    expect(await loadModelPreferences(dataDir)).toEqual([{ agentId: "first", error: "unreadable" }, row("second", 0, null)]);
    await expect(saveModelPreference(dataDir, { agentId: "first", expectedModelRevision: 0, selection: route })).rejects.toMatchObject({ code: "unreadable" });
    await expect(deleteProfile(dataDir, { profileId: "first" })).rejects.toMatchObject({ code: "unreadable" });
    expect(existsSync(path.join(first, "SOUL.md"))).toBe(true);
    expect(existsSync(path.join(dataDir, "trash"))).toBe(false);
    expect(await readFile(path.join(outside, "keep.txt"), "utf8")).toBe("保留");
  });
});
