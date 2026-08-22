import { appendFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CompanionState, PendingRollover, TimelineEvent } from "./types.js";

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export class CompanionStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly runtimeDir: string) {}

  get statePath(): string { return join(this.runtimeDir, "state.json"); }
  get rolloverPath(): string { return join(this.runtimeDir, "pending-rollover.json"); }
  timelinePath(date: string): string { return join(this.runtimeDir, "timeline", `${date}.jsonl`); }

  async init(): Promise<void> {
    await mkdir(join(this.runtimeDir, "timeline"), { recursive: true });
  }

  serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  async readState(): Promise<CompanionState | null> { return readJson(this.statePath); }

  async writeState(state: CompanionState): Promise<void> {
    await this.init();
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temporary, this.statePath);
  }

  async appendTimeline(date: string, event: TimelineEvent): Promise<void> {
    const path = this.timelinePath(date);
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify(event)}\n`, "utf8");
  }

  async readTimeline(date: string): Promise<TimelineEvent[]> {
    try {
      const text = await readFile(this.timelinePath(date), "utf8");
      return text.split("\n").filter(Boolean).flatMap((line) => {
        try { return [JSON.parse(line) as TimelineEvent]; } catch { return []; }
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async deleteTimeline(date: string): Promise<void> {
    try { await unlink(this.timelinePath(date)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async readRollover(): Promise<PendingRollover | null> { return readJson(this.rolloverPath); }

  async writeRollover(value: PendingRollover): Promise<void> {
    await this.init();
    await writeFile(this.rolloverPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  }

  async deleteRollover(): Promise<void> {
    try { await unlink(this.rolloverPath); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
