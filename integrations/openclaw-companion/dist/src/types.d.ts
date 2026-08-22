export type Resonance = "engrossed" | "ordinary" | "shareable" | "strong" | "old_memory_strong";
export type ActionKind = "recover" | "gentle" | "consume";
export type ActionExecutor = "state" | "narrative" | "ombre_breath" | "ombre_hold" | "ombre_letter" | "clawpost" | "search" | "creative" | "user_files";
export interface CompanionAction {
    id: string;
    name: string;
    room: string;
    energyDelta: -20 | -15 | -5 | 5 | 10 | 20;
    repeatable: boolean;
    executor: ActionExecutor;
    enabled: boolean;
    prompt: string;
}
export interface CompanionSettings {
    timezone: string;
    initialEnergy: number;
    initialLonging: number;
    nightStartHour: number;
    nightEndHour: number;
    normalContactCooldownMinutes: number;
    maxLongingContactCooldownMinutes: number;
    maxSearchesPerDay: number;
    maxClawPostPerDay: number;
    clawPostAllowlist: string[];
    clawPostRecipientCooldownHours: number;
    pauseOrdinaryContacts: boolean;
    ownerSessionKey?: string;
}
export interface DailyCounters {
    activities: number;
    contacts: number;
    bubblesSent: number;
    searches: number;
    clawpost: number;
    letters: number;
    errors: number;
}
export interface PendingHeartbeat {
    slot: string;
    eligibleActionIds: string[];
    preparedAt: string;
}
export interface CompanionState {
    schemaVersion: 1;
    energy: number;
    longing: number;
    room: string;
    currentActivity: string | null;
    lastActivity: string | null;
    recentExperience: string | null;
    recentResonance: Resonance | null;
    lastAdvancedSlot: string | null;
    lastActivitySlot: string | null;
    lastContactSlot: string | null;
    lastContactAt: string | null;
    awaitingReplySince: string | null;
    lastUserMessageAt: string | null;
    conversationId: string | null;
    conversationReduction: number;
    pauseOrdinaryContacts: boolean;
    date: string;
    daily: DailyCounters;
    contactsByRecipient: Record<string, string>;
    pendingHeartbeat: PendingHeartbeat | null;
    pendingRolloverDate: string | null;
    updatedAt: string;
}
export interface TimelineEvent {
    id: string;
    time: string;
    slot: string;
    type: "activity" | "night_rest" | "contact" | "user_message" | "diagnostic";
    actionId?: string;
    actionName?: string;
    room?: string;
    detail?: string;
    resonance?: Resonance;
    important?: boolean;
    before?: {
        energy: number;
        longing: number;
    };
    after?: {
        energy: number;
        longing: number;
    };
    tool?: {
        executor: ActionExecutor;
        instruction?: string;
        result?: unknown;
    };
    contact?: {
        reason: string;
        messages: string[];
        status: "sent" | "suppressed" | "partial_failed" | "failed" | "observed";
        resultCount?: number;
        error?: string;
    };
}
export interface PendingRollover {
    date: string;
    createdAt: string;
    attempts: number;
    importantEvents: TimelineEvent[];
    timelinePath: string;
    lastError?: string;
}
export interface ActivityResult {
    duplicate: boolean;
    state: CompanionState;
    event: TimelineEvent;
    contactBoundary: ContactBoundary;
    nextTool?: {
        name: string;
        instruction: string;
    };
}
export interface ContactBoundary {
    allowed: boolean;
    reason: string;
    retryAt?: string;
}
export interface ExperienceResult {
    state: CompanionState;
    contactBoundary: ContactBoundary;
}
export interface HeartbeatSnapshot {
    state: CompanionState;
    eligibleActions: CompanionAction[];
    night: boolean;
    recentTimeline: TimelineEvent[];
    pendingRollover: PendingRollover | null;
}
