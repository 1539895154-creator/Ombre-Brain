import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Type } from "typebox";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { ConfigLoader } from "./config.js";
import { CompanionEngine, isTrackedExternalTool } from "./engine.js";
import { CompanionStore } from "./store.js";
import { createUiHandler } from "./ui.js";
const RESONANCES = ["engrossed", "ordinary", "shareable", "strong", "old_memory_strong"];
function textResult(value) {
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], details: value };
}
function paths(pluginConfig) {
    const workspaceConfigDir = typeof pluginConfig?.workspaceConfigDir === "string"
        ? resolve(pluginConfig.workspaceConfigDir)
        : join(homedir(), ".openclaw", "workspace", "companion");
    const runtimeDir = typeof pluginConfig?.runtimeDir === "string"
        ? resolve(pluginConfig.runtimeDir)
        : join(homedir(), ".openclaw", "companion");
    return { workspaceConfigDir, runtimeDir };
}
function formatHeartbeat(snapshot, maxSearchesPerDay) {
    const state = snapshot.state;
    if (snapshot.night)
        return "本轮无需执行生活活动，最终只回 HEARTBEAT_OK。";
    const actions = snapshot.eligibleActions.map((action) => `- ${action.id}: ${action.name}｜${action.room}｜energy ${action.energyDelta > 0 ? "+" : ""}${action.energyDelta}｜${action.prompt}`).join("\n");
    const recent = snapshot.recentTimeline.slice(-5).map((event) => `${event.time.slice(11, 16)} ${event.actionName ?? event.type}: ${event.detail ?? ""}`).join("；") || "暂无";
    const rollover = snapshot.pendingRollover
        ? `\n跨日提炼待处理：${snapshot.pendingRollover.date} 有 ${snapshot.pendingRollover.importantEvents.length} 条真正重要候选。先用 Ombre hold 保存确实重要的经历；全部成功（或候选为空）后调用 companion_rollover(success=true)。失败调用 success=false，旧明细会保留。候选：${JSON.stringify(snapshot.pendingRollover.importantEvents)}`
        : "";
    const searchReminder = state.daily.searches >= maxSearchesPerDay
        ? `\n生活提醒：今天已经搜索 ${state.daily.searches}/${maxSearchesPerDay} 次啦。这个数字不是禁令，但今天先别选择学新东西、攒好东西等搜索相关活动，也先别主动调用搜索；换一种别的生活。`
        : `\n今日搜索：${state.daily.searches}/${maxSearchesPerDay} 次。`;
    return `[小咪 Self State｜本时间槽 ${state.pendingHeartbeat?.slot}]
状态：energy=${state.energy}, longing=${state.longing}, room=${state.room}, last=${state.lastActivity ?? "无"}
最近经历：${state.recentExperience ?? "无"}；今日摘要：${recent}
合法动作（只能选一个）：
${actions}
固定顺序：
1. 必须调用 companion_activity 选择一个合法动作。睡觉、发呆可连续；其余不可连续。
2. 工具型活动先以 ordinary 落状态，再执行返回的外部工具指令，随后调用 companion_experience，用受限 resonance 补全经历；纯状态/叙事动作可在 companion_activity 中直接给最终 detail 与 resonance。
3. 活动全部完成后，以最后一次 companion_activity 或 companion_experience 返回的最终 longing、本轮 resonance/经历和 contactBoundary 为准，再严格按照 HEARTBEAT.md 第 4 节，由小咪自己决定是否想跟麻麻说话。插件不替小咪判断想念分档。
4. contactBoundary 只表示暂停或冷却这类机械边界：allowed=false 时最终只回 HEARTBEAT_OK；allowed=true 时再由小咪自己的想念决定。
5. 想开口时，不调用任何发送工具，直接把一条自然、简短、真正想说的话作为本轮最终回复；OpenClaw 会原生送到当前聊天并写入同一上下文。不想开口时最终只回 HEARTBEAT_OK。最终消息只说给麻麻听的自然正文，不展示状态标题、energy/longing 数字、动作 ID、边界或规则说明。沉默绝不解释为拒绝、生气或不爱小咪。${searchReminder}${rollover}`;
}
const plugin = definePluginEntry({
    id: "openclaw-companion",
    name: "小咪生活",
    description: "小咪持续生活、Self State、主动联系和今日时间线。",
    register(api) {
        const configuredPaths = paths(api.pluginConfig);
        const config = new ConfigLoader(configuredPaths.workspaceConfigDir);
        const store = new CompanionStore(configuredPaths.runtimeDir);
        const engine = new CompanionEngine(store, config);
        const heartbeatRuns = new Set();
        const heartbeatSessions = new Map();
        const sessionId = (value) => value?.trim().toLowerCase() || undefined;
        const markHeartbeatSession = (value) => {
            const key = sessionId(value);
            if (key)
                heartbeatSessions.set(key, Date.now() + 10 * 60_000);
        };
        const clearHeartbeatSession = (value) => {
            const key = sessionId(value);
            if (key)
                heartbeatSessions.delete(key);
        };
        const isHeartbeatDelivery = (runId, sessionKey) => {
            if (runId && heartbeatRuns.has(runId))
                return true;
            const key = sessionId(sessionKey);
            const expiresAt = key ? heartbeatSessions.get(key) : undefined;
            if (!expiresAt)
                return false;
            if (expiresAt <= Date.now()) {
                heartbeatSessions.delete(key);
                return false;
            }
            return true;
        };
        const ownsSession = async (sessionKey) => {
            const { settings } = await config.load();
            return !settings.ownerSessionKey || !sessionKey || settings.ownerSessionKey.toLowerCase() === sessionKey.toLowerCase();
        };
        api.registerTool((ctx) => ({
            name: "companion_activity",
            label: "选择小咪活动",
            description: "在当前半小时时间槽，从注入的合法动作中为小咪选择一项并立即更新 Self State 与今日时间线。",
            parameters: Type.Object({
                action_id: Type.String({ minLength: 1 }),
                detail: Type.String({ minLength: 1, maxLength: 500 }),
                resonance: Type.Union(RESONANCES.map((value) => Type.Literal(value))),
            }),
            async execute(_id, params) {
                const input = params;
                if (!(await ownsSession(ctx.sessionKey)))
                    throw new Error("此工具只服务小咪的 owner 会话");
                return textResult(await engine.chooseActivity(input.action_id, input.detail, input.resonance));
            },
        }), { name: "companion_activity" });
        api.registerTool((ctx) => ({
            name: "companion_experience",
            label: "补全小咪经历",
            description: "外部工具型活动完成后，用受限共鸣等级补全本次经历；不能直接填写想念数值。",
            parameters: Type.Object({
                detail: Type.String({ minLength: 1, maxLength: 500 }),
                resonance: Type.Union(RESONANCES.map((value) => Type.Literal(value))),
                important: Type.Optional(Type.Boolean()),
            }),
            async execute(_id, params) {
                const input = params;
                if (!(await ownsSession(ctx.sessionKey)))
                    throw new Error("此工具只服务小咪的 owner 会话");
                return textResult(await engine.completeExperience(input.detail, input.resonance, input.important === true));
            },
        }), { name: "companion_experience" });
        api.registerTool((ctx) => ({
            name: "companion_rollover",
            label: "完成跨日提炼",
            description: "确认昨日重要经历已成功写入 Ombre 后清理昨日明细；失败则保留并等待重试。",
            parameters: Type.Object({ success: Type.Boolean(), error: Type.Optional(Type.String({ maxLength: 500 })) }),
            async execute(_id, params) {
                const input = params;
                if (!(await ownsSession(ctx.sessionKey)))
                    throw new Error("此工具只服务小咪的 owner 会话");
                return textResult(await engine.completeRollover(input.success, input.error));
            },
        }), { name: "companion_rollover" });
        api.on("heartbeat_prompt_contribution", async (event, ctx) => {
            if (!(await ownsSession(event.sessionKey)))
                return;
            markHeartbeatSession(event.sessionKey);
            if (ctx.runId) {
                heartbeatRuns.add(ctx.runId);
                setTimeout(() => heartbeatRuns.delete(ctx.runId), 10 * 60_000).unref();
            }
            const snapshot = await engine.prepareHeartbeat();
            const { settings } = await config.load();
            return { prependContext: formatHeartbeat(snapshot, settings.maxSearchesPerDay) };
        });
        api.on("before_prompt_build", async (_event, ctx) => {
            if (ctx.trigger === "heartbeat" || !(await ownsSession(ctx.sessionKey)))
                return;
            clearHeartbeatSession(ctx.sessionKey);
        });
        api.on("message_received", async (event, ctx) => {
            const sessionKey = event.sessionKey ?? ctx.sessionKey;
            if (!(await ownsSession(sessionKey)))
                return;
            clearHeartbeatSession(sessionKey);
            await engine.recordUserMessage(event.content);
        });
        api.on("before_tool_call", async (event, ctx) => {
            const runId = event.runId ?? ctx.runId;
            if (!runId || !heartbeatRuns.has(runId) || event.toolName.startsWith("companion_"))
                return;
            const policy = await engine.externalToolPolicy(event.toolName, event.params);
            if (!policy.allowed)
                return { block: true, blockReason: policy.reason };
        });
        api.on("message_sent", async (event, ctx) => {
            const sessionKey = event.sessionKey ?? ctx.sessionKey;
            if (!(await ownsSession(sessionKey)))
                return;
            const runId = event.runId ?? ctx.runId;
            const proactive = isHeartbeatDelivery(runId, sessionKey);
            if (runId)
                heartbeatRuns.delete(runId);
            clearHeartbeatSession(sessionKey);
            if (!proactive || event.content.trim() === "HEARTBEAT_OK")
                return;
            await engine.recordExternalContact(event.content, event.success);
        });
        api.on("after_tool_call", async (event, ctx) => {
            if (!(await ownsSession(ctx.sessionKey)) || event.toolName.startsWith("companion_"))
                return;
            const relevant = isTrackedExternalTool(event.toolName, event.params);
            if (relevant)
                await engine.recordToolResult(event.toolName, !event.error, event.result ?? event.error, new Date(), event.params);
        });
        api.registerHttpRoute({
            path: "/plugins/openclaw-companion",
            match: "prefix",
            // Custom Control UI tabs are sandboxed iframes and cannot attach the
            // parent Control UI's Gateway Authorization header. The handler owns
            // this route's local-only and one-time-action security boundary.
            auth: "plugin",
            handler: createUiHandler(engine),
        });
        api.session.controls.registerControlUiDescriptor({
            surface: "tab", id: "openclaw-companion", label: "小咪生活",
            description: "当前房间、活动、Self State 与今日时间线。", icon: "heart",
            group: "agent", order: 20, path: "/plugins/openclaw-companion/ui",
            requiredScopes: ["operator.write"],
        });
        api.session.controls.registerControlUiDescriptor({
            surface: "tab", id: "openclaw-companion-actions", label: "动作库管理",
            description: "按房间逐条编辑小咪的生活动作。", icon: "settings",
            group: "agent", order: 21, path: "/plugins/openclaw-companion/actions",
            requiredScopes: ["operator.write"],
        });
    },
});
export default plugin;
