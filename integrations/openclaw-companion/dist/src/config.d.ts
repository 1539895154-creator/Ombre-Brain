import type { CompanionAction, CompanionSettings } from "./types.js";
export type EditableActionFields = Pick<CompanionAction, "name" | "room" | "energyDelta" | "repeatable" | "executor" | "enabled" | "prompt">;
export declare class ConfigLoader {
    readonly configDir: string;
    private cached;
    private updateQueue;
    constructor(configDir: string);
    private rawActions;
    private writeActions;
    private enqueue;
    load(): Promise<{
        settings: CompanionSettings;
        actions: CompanionAction[];
    }>;
    updateAction(actionId: string, fields: EditableActionFields): Promise<CompanionAction>;
    createAction(fields: EditableActionFields): Promise<CompanionAction>;
    deleteAction(actionId: string): Promise<CompanionAction>;
    renameRoom(oldRoom: string, newRoom: string): Promise<number>;
}
