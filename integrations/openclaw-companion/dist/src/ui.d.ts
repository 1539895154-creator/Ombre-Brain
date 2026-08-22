import type { IncomingMessage, ServerResponse } from "node:http";
import type { CompanionEngine } from "./engine.js";
import type { CompanionAction, CompanionSettings, CompanionState, PendingRollover, TimelineEvent } from "./types.js";
interface CompanionUiModel {
    state?: CompanionState;
    timeline?: TimelineEvent[];
    pendingRollover?: PendingRollover | null;
    settings?: Pick<CompanionSettings, "maxSearchesPerDay" | "maxClawPostPerDay">;
    pauseNonce?: string;
}
interface ActionsUiModel {
    actions: CompanionAction[];
    updateNonces?: Record<string, string>;
    deleteNonces?: Record<string, string>;
    roomNonces?: Record<string, string>;
    createNonce?: string;
    scriptNonce?: string;
    savedId?: string;
    success?: string;
    error?: string;
}
export declare function renderCompanionUi(model?: CompanionUiModel): string;
export declare function renderActionsUi(model: ActionsUiModel): string;
export declare function createUiHandler(engine: CompanionEngine): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
export {};
