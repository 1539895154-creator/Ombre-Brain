import type { CompanionAction, CompanionSettings, Resonance } from "./types.js";
export declare const SLOT_MS: number;
export declare const RESONANCE_LONGING_DELTA: Record<Resonance, number>;
export declare const DEFAULT_SETTINGS: CompanionSettings;
export declare const DEFAULT_ACTIONS: CompanionAction[];
export declare function clamp(value: number): number;
export declare function actionKind(action: CompanionAction): "recover" | "gentle" | "consume";
