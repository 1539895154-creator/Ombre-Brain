import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_ACTIONS, DEFAULT_SETTINGS } from "./defaults.js";
import type { CompanionAction, CompanionSettings } from "./types.js";

interface CachedConfig {
  stamp: string;
  settings: CompanionSettings;
  actions: CompanionAction[];
}

export type EditableActionFields = Pick<CompanionAction, "name" | "room" | "energyDelta" | "repeatable" | "executor" | "enabled" | "prompt">;

const ENERGY_DELTAS = new Set([-20, -15, -5, 5, 10, 20]);
const EXECUTORS = new Set(["state", "narrative", "ombre_breath", "ombre_hold", "ombre_letter", "clawpost", "search", "creative", "user_files"]);
const ACTION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function fileStamp(path: string): Promise<string> {
  try {
    const info = await stat(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return "missing";
  }
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

function mergeSettings(raw: unknown): CompanionSettings {
  if (!isObject(raw)) return { ...DEFAULT_SETTINGS };
  const merged = { ...DEFAULT_SETTINGS, ...raw } as CompanionSettings;
  merged.initialEnergy = Number.isFinite(merged.initialEnergy) ? merged.initialEnergy : 60;
  merged.initialLonging = Number.isFinite(merged.initialLonging) ? merged.initialLonging : 30;
  merged.clawPostAllowlist = Array.isArray(merged.clawPostAllowlist)
    ? merged.clawPostAllowlist.filter((item): item is string => typeof item === "string")
    : ["xiaoyi"];
  return merged;
}

function mergeActions(raw: unknown): CompanionAction[] {
  if (!Array.isArray(raw)) return DEFAULT_ACTIONS.map((action) => ({ ...action }));
  const defaults = new Map(DEFAULT_ACTIONS.map((action) => [action.id, action]));
  const result: CompanionAction[] = [];
  for (const item of raw) {
    if (!isObject(item) || typeof item.id !== "string") continue;
    const base = defaults.get(item.id);
    const candidate = { ...base, ...item } as Partial<CompanionAction>;
    if (
      !ACTION_ID_PATTERN.test(item.id)
      || typeof candidate.name !== "string" || !candidate.name.trim()
      || typeof candidate.room !== "string" || !candidate.room.trim()
      || typeof candidate.energyDelta !== "number" || !ENERGY_DELTAS.has(candidate.energyDelta)
      || typeof candidate.repeatable !== "boolean"
      || typeof candidate.executor !== "string" || !EXECUTORS.has(candidate.executor)
      || typeof candidate.enabled !== "boolean"
      || typeof candidate.prompt !== "string" || !candidate.prompt.trim()
    ) continue;
    result.push(candidate as CompanionAction);
  }
  return result.length > 0 ? result : DEFAULT_ACTIONS.map((action) => ({ ...action }));
}

function cleanActionFields(fields: EditableActionFields): EditableActionFields {
  const name = fields.name.trim();
  const room = fields.room.trim();
  const prompt = fields.prompt.trim();
  if (!name || name.length > 80) throw new Error("动作名称必须为 1–80 个字符");
  if (!room || room.length > 80) throw new Error("房间必须为 1–80 个字符");
  if (!prompt || prompt.length > 800) throw new Error("提示词必须为 1–800 个字符");
  if (!ENERGY_DELTAS.has(fields.energyDelta)) throw new Error("精力变化不在允许范围内");
  if (!EXECUTORS.has(fields.executor)) throw new Error("未知执行器");
  if (fields.executor === "user_files" && fields.enabled) {
    throw new Error("真实文件动作需要先明确授权具体目录和范围，不能从动作库页面直接启用");
  }
  return { ...fields, name, room, prompt };
}

export class ConfigLoader {
  private cached: CachedConfig | null = null;
  private updateQueue: Promise<unknown> = Promise.resolve();

  constructor(readonly configDir: string) {}

  private async rawActions(): Promise<unknown[]> {
    try {
      const raw = await readJson(join(this.configDir, "actions.json"));
      return Array.isArray(raw) ? raw : DEFAULT_ACTIONS.map((action) => ({ ...action }));
    } catch {
      return DEFAULT_ACTIONS.map((action) => ({ ...action }));
    }
  }

  private async writeActions(actions: unknown[]): Promise<void> {
    const actionsPath = join(this.configDir, "actions.json");
    await mkdir(this.configDir, { recursive: true });
    const temporary = `${actionsPath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(actions, null, 2)}\n`, "utf8");
    await rename(temporary, actionsPath);
    this.cached = null;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.updateQueue.then(work);
    this.updateQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  async load(): Promise<{ settings: CompanionSettings; actions: CompanionAction[] }> {
    const settingsPath = join(this.configDir, "settings.json");
    const actionsPath = join(this.configDir, "actions.json");
    const stamp = `${await fileStamp(settingsPath)}|${await fileStamp(actionsPath)}`;
    if (this.cached?.stamp === stamp) return this.cached;

    let settingsRaw: unknown;
    let actionsRaw: unknown;
    try { settingsRaw = await readJson(settingsPath); } catch { settingsRaw = {}; }
    try { actionsRaw = await readJson(actionsPath); } catch { actionsRaw = []; }
    this.cached = {
      stamp,
      settings: mergeSettings(settingsRaw),
      actions: mergeActions(actionsRaw),
    };
    return this.cached;
  }

  updateAction(actionId: string, fields: EditableActionFields): Promise<CompanionAction> {
    return this.enqueue(async () => {
      const cleanId = actionId.trim();
      if (!cleanId) throw new Error("缺少动作 ID");
      const cleaned = cleanActionFields(fields);
      const actions = await this.rawActions();
      const index = actions.findIndex((item) => isObject(item) && item.id === cleanId);
      if (index < 0) throw new Error(`找不到动作：${cleanId}`);
      const current = actions[index] as Record<string, unknown>;
      if (
        current.name === cleaned.name
        && current.room === cleaned.room
        && current.energyDelta === cleaned.energyDelta
        && current.repeatable === cleaned.repeatable
        && current.executor === cleaned.executor
        && current.enabled === cleaned.enabled
        && current.prompt === cleaned.prompt
      ) {
        return current as unknown as CompanionAction;
      }
      const updated = {
        ...current,
        ...cleaned,
      } as CompanionAction;
      actions[index] = updated;
      await this.writeActions(actions);
      return updated;
    });
  }

  createAction(fields: EditableActionFields): Promise<CompanionAction> {
    return this.enqueue(async () => {
      const cleaned = cleanActionFields(fields);
      const actions = await this.rawActions();
      const existingIds = new Set(actions.flatMap((item) => isObject(item) && typeof item.id === "string" ? [item.id] : []));
      let id = "";
      do { id = `custom_${randomBytes(6).toString("hex")}`; } while (existingIds.has(id));
      const created: CompanionAction = { id, ...cleaned };
      actions.push(created);
      await this.writeActions(actions);
      return created;
    });
  }

  deleteAction(actionId: string): Promise<CompanionAction> {
    return this.enqueue(async () => {
      const cleanId = actionId.trim();
      const actions = await this.rawActions();
      const index = actions.findIndex((item) => isObject(item) && item.id === cleanId);
      if (index < 0) throw new Error(`找不到动作：${cleanId}`);
      if (actions.length <= 1) throw new Error("动作库至少要保留一项动作");
      const [deleted] = actions.splice(index, 1);
      await this.writeActions(actions);
      return deleted as unknown as CompanionAction;
    });
  }

  renameRoom(oldRoom: string, newRoom: string): Promise<number> {
    return this.enqueue(async () => {
      const from = oldRoom.trim();
      const to = newRoom.trim();
      if (!from) throw new Error("缺少原房间名称");
      if (!to || to.length > 80) throw new Error("新房间名称必须为 1–80 个字符");
      const actions = await this.rawActions();
      let changed = 0;
      for (const item of actions) {
        if (isObject(item) && item.room === from) {
          if (from !== to) item.room = to;
          changed += 1;
        }
      }
      if (changed === 0) throw new Error(`找不到房间：${from}`);
      if (from !== to) await this.writeActions(actions);
      return changed;
    });
  }
}
