import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./atomic-file.js";
import { SoulProfileError } from "./profile.js";
import { loadSoulRegistry, type SoulRecord } from "./registry.js";
import { decodeUtf8Text } from "./text-file.js";

export const MODEL_PREFERENCE_FILE = "model-preference.json";
const MAX_PREFERENCE_BYTES = 16 * 1024;
/** 锁目录里的持有者说明：崩溃留下的锁能不能安全删，全靠它。 */
export const MODEL_PREFERENCE_LOCK_OWNER_FILE = "owner.json";

export interface ModelSelection {
  readonly provider: string;
  readonly model: string;
  readonly reasoningEffort?: string;
}

export interface ModelPreference {
  readonly modelRevision: number;
  readonly selection: ModelSelection | null;
}

export interface SavedModelPreference {
  readonly agentId: string;
  readonly preference: ModelPreference;
}

export type ModelPreferenceRow = SavedModelPreference | { readonly agentId: string; readonly error: "unreadable" };

export interface SaveModelPreferenceInput {
  readonly agentId: string;
  readonly expectedModelRevision: number;
  readonly selection: ModelSelection | null;
}

class ModelPreferenceError extends SoulProfileError {
  constructor(readonly code: "conflict" | "locked" | "unreadable" | "not-found" | "invalid", message: string) {
    super(message);
  }
}

// 内存队列负责同进程等待，排他目录负责共享数据根上的其他 Host。
const pending = new Map<string, Promise<void>>();

export async function withModelPreferenceLock<T>(
  dataDir: string, agentId: string, operation: (root: string, record: SoulRecord) => Promise<T>,
): Promise<T> {
  const root = await realpath(dataDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (root === undefined || !(await loadPreferenceRegistry(root)).has(agentId)) throw missingProfile(agentId);
  const key = JSON.stringify([root, agentId]);
  const result = (pending.get(key) ?? Promise.resolve()).then(async () => {
    const runtime = path.join(root, "runtime");
    const locks = path.join(runtime, "model-preference-locks");
    for (const directory of [runtime, locks]) {
      await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      if (!(await lstat(directory)).isDirectory() || await realpath(directory) !== directory) {
        throw new ModelPreferenceError("unreadable", "模型偏好锁目录不是实际目录");
      }
    }
    const lock = path.join(locks, createHash("sha256").update(agentId).digest("hex"));
    try {
      await mkdir(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw await lockConflict(root, lock, agentId);
      throw error;
    }
    await recordLockOwner(lock, agentId);
    try {
      const record = (await loadPreferenceRegistry(root)).get(agentId);
      if (record === undefined) throw missingProfile(agentId);
      return await operation(root, record);
    } finally {
      // 锁目录现在带着 owner.json，逐个 rmdir 不够；这个目录是本次独占创建的，整份删掉才安全。
      await rm(lock, { recursive: true, force: true });
    }
  });
  const settled = result.then(() => {}, () => {});
  pending.set(key, settled);
  try {
    return await result;
  } finally {
    if (pending.get(key) === settled) pending.delete(key);
  }
}

/** 崩溃留下的锁只能人工确认，所以先把持有者写进锁目录：pid、主机、开始时间。 */
interface LockOwner {
  readonly pid: number;
  readonly host: string;
  readonly startedAt: string;
}

async function recordLockOwner(lock: string, agentId: string): Promise<void> {
  const owner: LockOwner = { pid: process.pid, host: hostname(), startedAt: new Date().toISOString() };
  // 写不进去不阻断保存：锁本身已经拿到，这只是给人工排查留的线索。
  await writeFile(path.join(lock, MODEL_PREFERENCE_LOCK_OWNER_FILE), `${JSON.stringify({ ...owner, agentId })}\n`, "utf8")
    .catch(() => {});
}

async function readLockOwner(lock: string): Promise<LockOwner | undefined> {
  try {
    const data: unknown = JSON.parse(await readFile(path.join(lock, MODEL_PREFERENCE_LOCK_OWNER_FILE), "utf8"));
    if (!isRecord(data)) return undefined;
    const { pid, host, startedAt } = data;
    return typeof pid === "number" && typeof host === "string" && typeof startedAt === "string"
      ? { pid, host, startedAt }
      : undefined;
  } catch {
    return undefined;
  }
}

/** 另一个进程占着锁：报文要够人照着删，所以带上相对锁路径与持有者。 */
async function lockConflict(root: string, lock: string, agentId: string): Promise<ModelPreferenceError> {
  const holder = await readLockOwner(lock);
  const relative = path.relative(root, lock).split(path.sep).join("/");
  const who = holder === undefined
    ? "没有可读的持有者信息"
    : `pid ${String(holder.pid)} @ ${holder.host}，自 ${holder.startedAt}`;
  const message = `另一进程正在修改档案 "${agentId}"（${who}）。确认它已退出后删掉锁目录 ${relative}`;
  console.warn(`[void-soul] ${message}`);
  return new ModelPreferenceError("locked", message);
}

/** 档案 id 仅用于查注册表，文件落在真正承载该档案的目录。 */
export async function loadModelPreferences(dataDir: string): Promise<ModelPreferenceRow[]> {
  const records = await loadPreferenceRegistry(dataDir);
  const rows: ModelPreferenceRow[] = [];
  for (const record of [...records.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    try {
      rows.push({ agentId: record.id, preference: await readPreference(await preferencePath(dataDir, record)) });
    } catch {
      rows.push({ agentId: record.id, error: "unreadable" });
    }
  }
  return rows;
}

/** 只改一份档案；配置目录与会话是否存在并非保存条件。 */
export async function saveModelPreference(dataDir: string, input: SaveModelPreferenceInput): Promise<SavedModelPreference> {
  const { agentId, expectedModelRevision } = input;
  const selection = decodeSelection(input.selection);
  if (!validIdentifier(agentId) || !validRevision(expectedModelRevision) || selection === undefined) {
    throw new ModelPreferenceError("invalid", "档案模型偏好的选择或修订不合法");
  }
  return withModelPreferenceLock(dataDir, agentId, async (root, record) => {
    const target = path.join(await checkedProfileDirectory(root, record), MODEL_PREFERENCE_FILE);
    const before = await readPreference(target);
    if (before.modelRevision !== expectedModelRevision) {
      throw new ModelPreferenceError("conflict", "档案模型偏好已被更新，请重读后再编辑");
    }
    if (before.modelRevision === Number.MAX_SAFE_INTEGER) {
      throw new ModelPreferenceError("unreadable", "档案模型修订已达到上限");
    }
    const preference = { modelRevision: before.modelRevision + 1, selection };
    const content = `${JSON.stringify({ schemaVersion: 1, ...preference })}\n`;
    if (Buffer.byteLength(content, "utf8") > MAX_PREFERENCE_BYTES) {
      throw new ModelPreferenceError("invalid", "档案模型偏好超过文件大小上限");
    }
    await writeFileAtomic(target, content, { createDirectory: false });
    return { agentId, preference };
  });
}

async function lstatIfPresent(file: string) {
  return lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function loadPreferenceRegistry(dataDir: string) {
  const agents = await lstatIfPresent(path.resolve(dataDir, "agents"));
  if (agents !== undefined && !agents.isDirectory()) {
    throw new ModelPreferenceError("unreadable", "agents 不是实际目录，拒绝读取模型偏好");
  }
  return loadSoulRegistry(dataDir);
}

function missingProfile(agentId: string): ModelPreferenceError {
  return new ModelPreferenceError("not-found", `没有这份档案: ${agentId}`);
}

async function preferencePath(dataDir: string, record: SoulRecord): Promise<string> {
  return path.join(await checkedProfileDirectory(await realpath(dataDir), record), MODEL_PREFERENCE_FILE);
}

/** root 已规范化；目录和入口必须仍指向注册表读到的同一份档案。 */
export async function checkedProfileDirectory(root: string, record: SoulRecord): Promise<string> {
  const agents = path.join(root, "agents");
  const directory = path.join(agents, record.directoryName);
  const soul = path.join(directory, "SOUL.md");
  if (!(await lstatIfPresent(agents))?.isDirectory() || !(await lstatIfPresent(directory))?.isDirectory()
    || !(await lstatIfPresent(soul))?.isFile() || await realpath(soul) !== record.soulPath
    || path.dirname(record.soulPath) !== directory) {
    throw new ModelPreferenceError("unreadable", "档案目录或入口发生变化，拒绝操作");
  }
  return directory;
}

/** 回收时允许保留坏 JSON，但拒绝搬动链接、硬链接或整个目录。 */
export async function checkModelPreferenceFile(file: string) {
  const entry = await lstatIfPresent(file);
  if (entry !== undefined && (!entry.isFile() || entry.nlink !== 1)) {
    throw new ModelPreferenceError("unreadable", "模型偏好不是独立的普通文件");
  }
  return entry;
}

async function readPreference(file: string): Promise<ModelPreference> {
  try {
    const entry = await checkModelPreferenceFile(file);
    if (entry === undefined) return { modelRevision: 0, selection: null };
    if (entry.size > MAX_PREFERENCE_BYTES) throw new Error("偏好文件过大");
    const data: unknown = JSON.parse(decodeUtf8Text(await readFile(file), MODEL_PREFERENCE_FILE, undefined, MAX_PREFERENCE_BYTES));
    // 判据只看 schemaVersion：多出来的键是更新版本写的，读得懂就照读，别让加字段等于
    // 让所有现存文件变「损坏」（2026-12-12 复审 R4）。改结构时才升版本并在下面分流。
    if (!isRecord(data) || data.schemaVersion !== 1 || !validRevision(data.modelRevision)) {
      throw new Error("不支持的偏好文件格式");
    }
    const selection = decodeSelection(data.selection);
    if (selection === undefined) throw new Error("偏好文件缺少有效模型选择");
    return { modelRevision: data.modelRevision, selection };
  } catch {
    throw new ModelPreferenceError("unreadable", "档案模型偏好不可读，拒绝覆盖");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length <= 1024 && value.trim() !== "" && !/\p{Cc}/u.test(value);
}

function decodeSelection(value: unknown): ModelSelection | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || Object.keys(value).some(key => key !== "provider" && key !== "model" && key !== "reasoningEffort")) return undefined;
  const { provider, model, reasoningEffort } = value;
  if (!validIdentifier(provider) || !validIdentifier(model)) return undefined;
  if (reasoningEffort === undefined) return { provider, model };
  return validIdentifier(reasoningEffort) ? { provider, model, reasoningEffort } : undefined;
}
