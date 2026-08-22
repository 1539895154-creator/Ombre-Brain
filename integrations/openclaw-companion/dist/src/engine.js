import { randomUUID } from "node:crypto";
import { actionKind, clamp, RESONANCE_LONGING_DELTA, SLOT_MS } from "./defaults.js";
function iso(value) { return value.toISOString(); }
function slotDate(value) { return new Date(Math.floor(value.getTime() / SLOT_MS) * SLOT_MS); }
export function slotId(value) { return iso(slotDate(value)); }
function localParts(value, timezone) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
    }).formatToParts(value);
    const get = (type) => parts.find((part) => part.type === type)?.value ?? "0";
    return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}
function isNight(value, settings) {
    const hour = localParts(value, settings.timezone).hour;
    if (settings.nightStartHour < settings.nightEndHour) {
        return hour >= settings.nightStartHour && hour < settings.nightEndHour;
    }
    return hour >= settings.nightStartHour || hour < settings.nightEndHour;
}
function freshCounters() {
    return { activities: 0, contacts: 0, bubblesSent: 0, searches: 0, clawpost: 0, letters: 0, errors: 0 };
}
function importantEvent(event) {
    return event.important === true || event.resonance === "strong" || event.resonance === "old_memory_strong";
}
export function externalToolSignature(toolName, params = {}) {
    const details = ["action", "command", "cmd", "query", "script", "path"]
        .map((key) => typeof params[key] === "string" ? params[key] : "")
        .join(" ");
    return `${toolName} ${details}`.toLowerCase();
}
export function isTrackedExternalTool(toolName, params = {}) {
    return /breath|hold|letter_write|clawpost|search|byted|web_search\.py/i.test(externalToolSignature(toolName, params));
}
function isSearchTool(toolName, params = {}) {
    return /search|byted|web_search\.py/i.test(externalToolSignature(toolName, params));
}
export class CompanionEngine {
    store;
    config;
    constructor(store, config) {
        this.store = store;
        this.config = config;
    }
    async getState(now, settings) {
        const current = await this.store.readState();
        if (current)
            return current;
        const parts = localParts(now, settings.timezone);
        const state = {
            schemaVersion: 1,
            energy: clamp(settings.initialEnergy),
            longing: clamp(settings.initialLonging),
            room: "猫柜区域",
            currentActivity: null,
            lastActivity: null,
            recentExperience: null,
            recentResonance: null,
            lastAdvancedSlot: slotId(now),
            lastActivitySlot: null,
            lastContactSlot: null,
            lastContactAt: null,
            awaitingReplySince: null,
            lastUserMessageAt: null,
            conversationId: null,
            conversationReduction: 0,
            pauseOrdinaryContacts: settings.pauseOrdinaryContacts,
            date: parts.date,
            daily: freshCounters(),
            contactsByRecipient: {},
            pendingHeartbeat: null,
            pendingRolloverDate: null,
            updatedAt: iso(now),
        };
        await this.store.writeState(state);
        return state;
    }
    eligibleActions(state, actions, settings) {
        return actions.filter((action) => {
            if (!action.enabled || action.executor === "user_files")
                return false;
            if (!action.repeatable && state.lastActivity === action.id)
                return false;
            if (action.executor === "clawpost" && state.daily.clawpost >= settings.maxClawPostPerDay)
                return false;
            const kind = actionKind(action);
            if (state.energy <= 30)
                return kind === "recover";
            if (state.energy >= 71)
                return kind === "consume";
            return true;
        });
    }
    async beginRollover(state, previousDate, now) {
        if (await this.store.readRollover())
            return;
        const events = await this.store.readTimeline(previousDate);
        const pending = {
            date: previousDate,
            createdAt: iso(now),
            attempts: 0,
            importantEvents: events.filter(importantEvent),
            timelinePath: this.store.timelinePath(previousDate),
        };
        await this.store.writeRollover(pending);
        state.pendingRolloverDate = previousDate;
    }
    async advance(state, now, settings) {
        const target = slotDate(now).getTime();
        let cursor = state.lastAdvancedSlot ? new Date(state.lastAdvancedSlot).getTime() : target - SLOT_MS;
        if (!Number.isFinite(cursor) || cursor > target)
            cursor = target - SLOT_MS;
        const oldest = target - SLOT_MS * 96;
        if (cursor < oldest)
            cursor = oldest;
        while (cursor < target) {
            cursor += SLOT_MS;
            const at = new Date(cursor);
            const parts = localParts(at, settings.timezone);
            if (parts.date !== state.date) {
                await this.beginRollover(state, state.date, at);
                state.date = parts.date;
                state.daily = freshCounters();
            }
            const before = { energy: state.energy, longing: state.longing };
            if (isNight(at, settings)) {
                state.energy = clamp(state.energy + 20);
                state.room = "卧室";
                state.currentActivity = "night_rest";
                state.lastActivity = "sleep";
                state.lastActivitySlot = iso(at);
                const event = {
                    id: randomUUID(), time: iso(at), slot: iso(at), type: "night_rest",
                    actionId: "night_rest", actionName: "夜间休息", room: "卧室",
                    detail: "规则化夜间休息（未调用模型）", resonance: "ordinary",
                    before, after: { energy: state.energy, longing: state.longing },
                };
                await this.store.appendTimeline(parts.date, event);
            }
            else {
                state.longing = clamp(state.longing + (state.longing < 70 ? 10 : state.longing < 100 ? 5 : 0));
            }
            state.lastAdvancedSlot = iso(at);
        }
        state.updatedAt = iso(now);
    }
    contactBoundary(state, now, settings) {
        if (state.pauseOrdinaryContacts) {
            return { allowed: false, reason: "普通主动联系已暂停（明确 Plan 仍由原履约链路执行）" };
        }
        if (state.lastContactAt) {
            const waitMinutes = state.longing >= 100 ? settings.maxLongingContactCooldownMinutes : settings.normalContactCooldownMinutes;
            const retryAtMs = new Date(state.lastContactAt).getTime() + waitMinutes * 60_000;
            if (now.getTime() < retryAtMs) {
                return { allowed: false, reason: "仍在主动联系冷却中", retryAt: iso(new Date(retryAtMs)) };
            }
        }
        return { allowed: true, reason: "普通主动联系当前可用" };
    }
    async prepareHeartbeat(now = new Date()) {
        return this.store.serialize(async () => {
            const { settings, actions } = await this.config.load();
            const state = await this.getState(now, settings);
            await this.advance(state, now, settings);
            const night = isNight(now, settings);
            const eligible = night ? [] : this.eligibleActions(state, actions, settings);
            state.pendingHeartbeat = night ? null : { slot: slotId(now), eligibleActionIds: eligible.map((action) => action.id), preparedAt: iso(now) };
            await this.store.writeState(state);
            return {
                state,
                eligibleActions: eligible,
                night,
                recentTimeline: await this.store.readTimeline(state.date),
                pendingRollover: await this.store.readRollover(),
            };
        });
    }
    async chooseActivity(actionId, detail, resonance, now = new Date()) {
        return this.store.serialize(async () => {
            const { settings, actions } = await this.config.load();
            const state = await this.getState(now, settings);
            await this.advance(state, now, settings);
            if (isNight(now, settings))
                throw new Error("夜间休息由规则执行，不能调用 companion_activity");
            const slot = slotId(now);
            if (state.lastActivitySlot === slot) {
                const existing = (await this.store.readTimeline(state.date)).find((event) => event.slot === slot && event.type === "activity");
                if (!existing)
                    throw new Error("本时间槽已经执行过活动");
                return { duplicate: true, state, event: existing, contactBoundary: this.contactBoundary(state, now, settings) };
            }
            const eligible = this.eligibleActions(state, actions, settings);
            const action = eligible.find((candidate) => candidate.id === actionId);
            if (!action)
                throw new Error(`动作 ${actionId} 当前不合法；只能从注入的合法动作列表选择`);
            const cleanDetail = detail.trim().slice(0, 500) || action.name;
            const before = { energy: state.energy, longing: state.longing };
            state.energy = clamp(state.energy + action.energyDelta);
            state.longing = clamp(state.longing + RESONANCE_LONGING_DELTA[resonance]);
            state.room = action.room;
            state.currentActivity = action.id;
            state.lastActivity = action.id;
            state.lastActivitySlot = slot;
            state.recentExperience = cleanDetail;
            state.recentResonance = resonance;
            state.daily.activities += 1;
            state.pendingHeartbeat = null;
            state.updatedAt = iso(now);
            const event = {
                id: randomUUID(), time: iso(now), slot, type: "activity", actionId: action.id,
                actionName: action.name, room: action.room, detail: cleanDetail, resonance,
                important: resonance === "strong" || resonance === "old_memory_strong",
                before, after: { energy: state.energy, longing: state.longing },
                tool: { executor: action.executor, instruction: action.prompt },
            };
            await this.store.appendTimeline(state.date, event);
            await this.store.writeState(state);
            const nextTool = action.executor === "state" || action.executor === "narrative"
                ? undefined : { name: action.executor, instruction: action.prompt };
            return { duplicate: false, state, event, contactBoundary: this.contactBoundary(state, now, settings), nextTool };
        });
    }
    async completeExperience(detail, resonance, important = false, now = new Date()) {
        return this.store.serialize(async () => {
            const { settings } = await this.config.load();
            const state = await this.getState(now, settings);
            if (state.lastActivitySlot !== slotId(now))
                throw new Error("当前时间槽还没有可补充的活动");
            const previousDelta = state.recentResonance ? RESONANCE_LONGING_DELTA[state.recentResonance] : 0;
            state.longing = clamp(state.longing - previousDelta + RESONANCE_LONGING_DELTA[resonance]);
            state.recentExperience = detail.trim().slice(0, 500) || state.recentExperience;
            state.recentResonance = resonance;
            state.updatedAt = iso(now);
            const event = {
                id: randomUUID(), time: iso(now), slot: slotId(now), type: "diagnostic",
                detail: `经历补全：${state.recentExperience ?? "无"}`,
                resonance, important: important || resonance === "strong" || resonance === "old_memory_strong",
                after: { energy: state.energy, longing: state.longing },
            };
            await this.store.appendTimeline(state.date, event);
            await this.store.writeState(state);
            return { state, contactBoundary: this.contactBoundary(state, now, settings) };
        });
    }
    async recordUserMessage(_content, now = new Date()) {
        return this.store.serialize(async () => {
            const { settings } = await this.config.load();
            const state = await this.getState(now, settings);
            await this.advance(state, now, settings);
            const previous = state.lastUserMessageAt ? new Date(state.lastUserMessageAt).getTime() : 0;
            const firstTurn = state.awaitingReplySince !== null || !state.conversationId || now.getTime() - previous > 45 * 60_000;
            if (firstTurn) {
                state.conversationId = randomUUID();
                state.conversationReduction = 0;
            }
            const room = Math.min(70 - state.conversationReduction, firstTurn ? 20 : 10);
            const reduction = Math.max(0, room);
            state.longing = Math.max(30, state.longing - reduction);
            state.conversationReduction += reduction;
            state.awaitingReplySince = null;
            state.lastUserMessageAt = iso(now);
            state.updatedAt = iso(now);
            if (firstTurn) {
                const event = {
                    id: randomUUID(), time: iso(now), slot: slotId(now), type: "user_message",
                    detail: "开始和麻麻聊天",
                    before: { energy: state.energy, longing: clamp(state.longing + reduction) },
                    after: { energy: state.energy, longing: state.longing },
                };
                await this.store.appendTimeline(state.date, event);
            }
            await this.store.writeState(state);
            return { firstTurn, state };
        });
    }
    async recordExternalContact(content, success, now = new Date()) {
        if (!success)
            return;
        await this.store.serialize(async () => {
            const { settings } = await this.config.load();
            const state = await this.getState(now, settings);
            if (state.lastContactSlot === slotId(now))
                return;
            state.lastContactAt = iso(now);
            state.lastContactSlot = slotId(now);
            state.awaitingReplySince ??= iso(now);
            state.daily.contacts += 1;
            state.daily.bubblesSent += 1;
            const event = {
                id: randomUUID(), time: iso(now), slot: slotId(now), type: "contact",
                contact: { reason: "心跳原生主动回复或其它既有主动链路", messages: [content.slice(0, 160)], status: "observed", resultCount: 1 },
            };
            await this.store.appendTimeline(state.date, event);
            await this.store.writeState(state);
        });
    }
    async externalToolPolicy(toolName, params, now = new Date()) {
        return this.store.serialize(async () => {
            const { settings } = await this.config.load();
            const state = await this.getState(now, settings);
            const normalized = externalToolSignature(toolName, params);
            if (normalized.includes("clawpost")) {
                if (normalized.includes("reply"))
                    return { allowed: false, reason: "禁止 ClawPost 自动往返信" };
                if (normalized.includes("send")) {
                    if (state.daily.clawpost >= settings.maxClawPostPerDay)
                        return { allowed: false, reason: "ClawPost 今日自动外发额度已用完" };
                    const recipient = this.findRecipient(params);
                    if (!recipient || !settings.clawPostAllowlist.includes(recipient))
                        return { allowed: false, reason: `ClawPost 自动外发仅允许：${settings.clawPostAllowlist.join(", ")}` };
                    const last = state.contactsByRecipient[recipient];
                    if (last) {
                        const retry = new Date(last).getTime() + settings.clawPostRecipientCooldownHours * 3_600_000;
                        if (now.getTime() < retry)
                            return { allowed: false, reason: `ClawPost 对 ${recipient} 仍在 24 小时冷却中` };
                    }
                }
            }
            return { allowed: true };
        });
    }
    findRecipient(params) {
        for (const key of ["to", "recipient", "recipient_id", "agent_id", "agentId"]) {
            const value = params[key];
            if (typeof value === "string" && value.trim())
                return value.trim();
        }
        return undefined;
    }
    async recordToolResult(toolName, success, result, now = new Date(), params = {}) {
        await this.store.serialize(async () => {
            const { settings } = await this.config.load();
            const state = await this.getState(now, settings);
            const normalized = externalToolSignature(toolName, params);
            if (success && isSearchTool(toolName, params))
                state.daily.searches += 1;
            if (success && normalized.includes("clawpost") && (normalized.includes("send") || String(params.action ?? "").toLowerCase() === "send")) {
                state.daily.clawpost += 1;
                const recipient = this.findRecipient(params);
                if (recipient)
                    state.contactsByRecipient[recipient] = iso(now);
            }
            if (success && normalized.includes("letter_write"))
                state.daily.letters += 1;
            if (!success)
                state.daily.errors += 1;
            const events = await this.store.readTimeline(state.date);
            const latest = [...events].reverse().find((event) => event.type === "activity" && event.tool && event.tool.result === undefined);
            if (latest) {
                latest.tool = { ...latest.tool, result: { toolName, success, summary: String(result ?? "").slice(0, 300) } };
                const diagnostic = {
                    id: randomUUID(), time: iso(now), slot: slotId(now), type: "diagnostic",
                    detail: `${toolName}: ${success ? "成功" : "失败"}`,
                    tool: latest.tool,
                };
                await this.store.appendTimeline(state.date, diagnostic);
            }
            await this.store.writeState(state);
        });
    }
    async completeRollover(success, error) {
        return this.store.serialize(async () => {
            const pending = await this.store.readRollover();
            if (!pending)
                return null;
            const state = await this.store.readState();
            if (success) {
                await this.store.deleteTimeline(pending.date);
                await this.store.deleteRollover();
                if (state) {
                    state.pendingRolloverDate = null;
                    await this.store.writeState(state);
                }
                return null;
            }
            pending.attempts += 1;
            pending.lastError = error?.slice(0, 500) || "Ombre 提炼失败";
            await this.store.writeRollover(pending);
            if (state) {
                state.daily.errors += 1;
                await this.store.writeState(state);
            }
            return pending;
        });
    }
    async setPaused(paused) {
        return this.store.serialize(async () => {
            const { settings } = await this.config.load();
            const now = new Date();
            const state = await this.getState(now, settings);
            state.pauseOrdinaryContacts = paused;
            state.updatedAt = iso(now);
            await this.store.writeState(state);
            return state;
        });
    }
    async status(now = new Date()) { return this.prepareHeartbeat(now); }
}
