import { appendFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
async function readJson(path) {
    try {
        return JSON.parse(await readFile(path, "utf8"));
    }
    catch (error) {
        if (error.code === "ENOENT")
            return null;
        throw error;
    }
}
export class CompanionStore {
    runtimeDir;
    queue = Promise.resolve();
    constructor(runtimeDir) {
        this.runtimeDir = runtimeDir;
    }
    get statePath() { return join(this.runtimeDir, "state.json"); }
    get rolloverPath() { return join(this.runtimeDir, "pending-rollover.json"); }
    timelinePath(date) { return join(this.runtimeDir, "timeline", `${date}.jsonl`); }
    async init() {
        await mkdir(join(this.runtimeDir, "timeline"), { recursive: true });
    }
    serialize(work) {
        const next = this.queue.then(work, work);
        this.queue = next.then(() => undefined, () => undefined);
        return next;
    }
    async readState() { return readJson(this.statePath); }
    async writeState(state) {
        await this.init();
        const temporary = `${this.statePath}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
        await rename(temporary, this.statePath);
    }
    async appendTimeline(date, event) {
        const path = this.timelinePath(date);
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, `${JSON.stringify(event)}\n`, "utf8");
    }
    async readTimeline(date) {
        try {
            const text = await readFile(this.timelinePath(date), "utf8");
            return text.split("\n").filter(Boolean).flatMap((line) => {
                try {
                    return [JSON.parse(line)];
                }
                catch {
                    return [];
                }
            });
        }
        catch (error) {
            if (error.code === "ENOENT")
                return [];
            throw error;
        }
    }
    async deleteTimeline(date) {
        try {
            await unlink(this.timelinePath(date));
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
    async readRollover() { return readJson(this.rolloverPath); }
    async writeRollover(value) {
        await this.init();
        await writeFile(this.rolloverPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    }
    async deleteRollover() {
        try {
            await unlink(this.rolloverPath);
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
}
