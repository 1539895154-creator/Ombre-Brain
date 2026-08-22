import { ConfigLoader } from "./config.js";
import { CompanionStore } from "./store.js";
import type { ActivityResult, CompanionAction, CompanionSettings, CompanionState, ContactBoundary, ExperienceResult, HeartbeatSnapshot, PendingRollover, Resonance } from "./types.js";
export declare function slotId(value: Date): string;
export declare function externalToolSignature(toolName: string, params?: Record<string, unknown>): string;
export declare function isTrackedExternalTool(toolName: string, params?: Record<string, unknown>): boolean;
export declare class CompanionEngine {
    readonly store: CompanionStore;
    readonly config: ConfigLoader;
    constructor(store: CompanionStore, config: ConfigLoader);
    private getState;
    eligibleActions(state: CompanionState, actions: CompanionAction[], settings: CompanionSettings): CompanionAction[];
    private beginRollover;
    private advance;
    contactBoundary(state: CompanionState, now: Date, settings: CompanionSettings): ContactBoundary;
    prepareHeartbeat(now?: Date): Promise<HeartbeatSnapshot>;
    chooseActivity(actionId: string, detail: string, resonance: Resonance, now?: Date): Promise<ActivityResult>;
    completeExperience(detail: string, resonance: Resonance, important?: boolean, now?: Date): Promise<ExperienceResult>;
    recordUserMessage(_content: string, now?: Date): Promise<{
        firstTurn: boolean;
        state: CompanionState;
    }>;
    recordExternalContact(content: string, success: boolean, now?: Date): Promise<void>;
    externalToolPolicy(toolName: string, params: Record<string, unknown>, now?: Date): Promise<{
        allowed: boolean;
        reason?: string;
    }>;
    private findRecipient;
    recordToolResult(toolName: string, success: boolean, result: unknown, now?: Date, params?: Record<string, unknown>): Promise<void>;
    completeRollover(success: boolean, error?: string): Promise<PendingRollover | null>;
    setPaused(paused: boolean): Promise<CompanionState>;
    status(now?: Date): Promise<HeartbeatSnapshot>;
}
