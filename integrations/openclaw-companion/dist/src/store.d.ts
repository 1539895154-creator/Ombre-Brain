import type { CompanionState, PendingRollover, TimelineEvent } from "./types.js";
export declare class CompanionStore {
    readonly runtimeDir: string;
    private queue;
    constructor(runtimeDir: string);
    get statePath(): string;
    get rolloverPath(): string;
    timelinePath(date: string): string;
    init(): Promise<void>;
    serialize<T>(work: () => Promise<T>): Promise<T>;
    readState(): Promise<CompanionState | null>;
    writeState(state: CompanionState): Promise<void>;
    appendTimeline(date: string, event: TimelineEvent): Promise<void>;
    readTimeline(date: string): Promise<TimelineEvent[]>;
    deleteTimeline(date: string): Promise<void>;
    readRollover(): Promise<PendingRollover | null>;
    writeRollover(value: PendingRollover): Promise<void>;
    deleteRollover(): Promise<void>;
}
