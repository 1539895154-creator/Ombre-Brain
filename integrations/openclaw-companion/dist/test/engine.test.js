import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ConfigLoader } from "../src/config.js";
import { DEFAULT_ACTIONS, DEFAULT_SETTINGS } from "../src/defaults.js";
import { CompanionEngine } from "../src/engine.js";
import { CompanionStore } from "../src/store.js";
async function fixture() {
    const root = await mkdtemp(join(tmpdir(), "companion-test-"));
    const store = new CompanionStore(join(root, "runtime"));
    const config = new ConfigLoader(join(root, "config"));
    const engine = new CompanionEngine(store, config);
    return { root, store, config, engine };
}
const DAY = new Date("2026-08-15T00:00:00.000Z"); // Asia/Shanghai 08:00
test("能量三档只暴露合法动作，并禁止非重复动作连续选择", async () => {
    const { engine } = await fixture();
    const snapshot = await engine.prepareHeartbeat(DAY);
    const state = snapshot.state;
    state.energy = 20;
    assert.deepEqual(engine.eligibleActions(state, DEFAULT_ACTIONS, DEFAULT_SETTINGS).map((a) => a.id).sort(), ["daze", "sleep"]);
    state.energy = 50;
    const middle = engine.eligibleActions(state, DEFAULT_ACTIONS, DEFAULT_SETTINGS);
    assert(middle.some((a) => a.energyDelta > 0));
    assert(middle.some((a) => a.energyDelta === -5));
    assert(middle.some((a) => a.energyDelta <= -15));
    state.energy = 80;
    assert(engine.eligibleActions(state, DEFAULT_ACTIONS, DEFAULT_SETTINGS).every((a) => a.energyDelta <= -15));
    state.lastActivity = "chase_light";
    assert(!engine.eligibleActions(state, DEFAULT_ACTIONS, DEFAULT_SETTINGS).some((a) => a.id === "chase_light"));
    state.lastActivity = "sleep";
    state.energy = 20;
    assert(engine.eligibleActions(state, DEFAULT_ACTIONS, DEFAULT_SETTINGS).some((a) => a.id === "sleep"));
});
test("活动按时间槽幂等、状态限制在 0–100", async () => {
    const { engine, store } = await fixture();
    const snapshot = await engine.prepareHeartbeat(DAY);
    snapshot.state.energy = 5;
    await store.writeState(snapshot.state);
    const first = await engine.chooseActivity("sleep", "缩在太阳晒到的小毯子上睡觉", "ordinary", DAY);
    assert.equal(first.duplicate, false);
    assert.equal(first.state.energy, 25);
    const second = await engine.chooseActivity("sleep", "重复调用", "ordinary", DAY);
    assert.equal(second.duplicate, true);
    assert.equal((await store.readTimeline(first.state.date)).filter((event) => event.type === "activity").length, 1);
    const later = new Date(DAY.getTime() + 30 * 60_000);
    const state = (await engine.prepareHeartbeat(later)).state;
    state.energy = 20;
    await store.writeState(state);
    const capped = await engine.chooseActivity("sleep", "继续补觉", "ordinary", later);
    assert.equal(capped.state.energy, 40);
});
test("01:00–07:00 自动休息且按真实时间恢复，不需要模型活动", async () => {
    const { engine, store } = await fixture();
    const beforeNight = new Date("2026-08-14T16:30:00.000Z"); // 00:30
    const snapshot = await engine.prepareHeartbeat(beforeNight);
    snapshot.state.energy = 10;
    await store.writeState(snapshot.state);
    const night = await engine.prepareHeartbeat(new Date("2026-08-14T18:00:00.000Z")); // 02:00
    assert.equal(night.night, true);
    assert.deepEqual(night.eligibleActions, []);
    assert.equal(night.state.energy, 70);
    assert((await store.readTimeline(night.state.date)).some((event) => event.type === "night_rest"));
    const morning = await engine.prepareHeartbeat(new Date("2026-08-14T23:00:00.000Z")); // 07:00
    assert.equal(morning.night, false);
    assert.equal(morning.state.energy, 100);
});
test("想念分段增长，聊天首轮 -20、后续 -10、单段最多 -70 且最低 30", async () => {
    const { engine, store } = await fixture();
    const first = await engine.prepareHeartbeat(DAY);
    assert.equal(first.state.longing, 30);
    const second = await engine.prepareHeartbeat(new Date(DAY.getTime() + 30 * 60_000));
    assert.equal(second.state.longing, 40);
    second.state.longing = 70;
    await store.writeState(second.state);
    const high = await engine.prepareHeartbeat(new Date(DAY.getTime() + 60 * 60_000));
    assert.equal(high.state.longing, 75);
    high.state.longing = 100;
    await store.writeState(high.state);
    const reply = await engine.recordUserMessage("麻麻回来啦", new Date(DAY.getTime() + 61 * 60_000));
    assert.equal(reply.firstTurn, true);
    assert.equal(reply.state.longing, 80);
    let now = DAY.getTime() + 62 * 60_000;
    for (let index = 0; index < 8; index += 1) {
        await engine.recordUserMessage(`继续聊天 ${index}`, new Date(now + index * 60_000));
    }
    const state = await store.readState();
    assert.equal(state?.conversationReduction, 70);
    assert.equal(state?.longing, 30);
    const chatEvents = (await store.readTimeline(state.date)).filter((event) => event.type === "user_message");
    assert.equal(chatEvents.length, 1);
    assert.equal(chatEvents[0]?.detail, "开始和麻麻聊天");
    assert(!JSON.stringify(chatEvents).includes("麻麻回来啦"));
});
test("主动联系由小咪决定，插件只维护暂停与冷却边界", async () => {
    const { engine, store } = await fixture();
    const snapshot = await engine.prepareHeartbeat(DAY);
    snapshot.state.longing = 100;
    await store.writeState(snapshot.state);
    assert.equal(engine.contactBoundary(snapshot.state, DAY, DEFAULT_SETTINGS).allowed, true);
    await engine.recordExternalContact("麻麻～小咪刚刚看到一朵玉米形状的云", true, DAY);
    const contacted = await store.readState();
    assert(contacted);
    assert.equal(contacted.longing, 100);
    assert(contacted.awaitingReplySince);
    assert.equal(contacted.daily.contacts, 1);
    assert.equal(contacted.daily.bubblesSent, 1);
    const early = engine.contactBoundary(contacted, new Date(DAY.getTime() + 59 * 60_000), DEFAULT_SETTINGS);
    assert.equal(early.allowed, false);
    const retry = engine.contactBoundary(contacted, new Date(DAY.getTime() + 60 * 60_000), DEFAULT_SETTINGS);
    assert.equal(retry.allowed, true);
    contacted.pauseOrdinaryContacts = true;
    assert.equal(engine.contactBoundary(contacted, new Date(DAY.getTime() + 60 * 60_000), DEFAULT_SETTINGS).allowed, false);
});
test("旧记忆强触动可在同一轮把想念推高，开口仍由小咪判断", async () => {
    const { engine, store } = await fixture();
    const snapshot = await engine.prepareHeartbeat(DAY);
    snapshot.state.energy = 50;
    snapshot.state.longing = 45;
    await store.writeState(snapshot.state);
    await engine.chooseActivity("old_files", "准备翻一段旧记忆", "ordinary", DAY);
    const result = await engine.completeExperience("忽然翻到很久以前麻麻安慰小咪的一幕", "old_memory_strong", true, DAY);
    assert.equal(result.state.longing, 75);
    assert.equal(result.state.recentResonance, "old_memory_strong");
    assert.equal(result.contactBoundary.allowed, true);
});
test("搜索每日六次后只作软提醒：exec 脚本搜索计数但动作和工具仍可用", async () => {
    const { engine } = await fixture();
    await engine.prepareHeartbeat(DAY);
    await engine.recordToolResult("byted_web_search", true, "ok", DAY);
    await engine.recordToolResult("search", true, "ok", DAY);
    for (let index = 0; index < 4; index += 1) {
        await engine.recordToolResult("exec", true, "ok", DAY, { command: `python3 ~/.openclaw/skills/byted-web-search/scripts/web_search.py \"问题 ${index}\" --count 3` });
    }
    await engine.recordToolResult("clawpost_send", true, "ok", DAY, { to: "xiaoyi" });
    await engine.recordToolResult("letter_write", true, "ok", DAY);
    const status = await engine.status(DAY);
    assert.equal(status.state.daily.searches, 6);
    assert.equal(status.state.daily.clawpost, 1);
    assert.equal(status.state.daily.letters, 1);
    assert(status.eligibleActions.some((action) => action.executor === "search"));
    assert.equal((await engine.externalToolPolicy("exec", { command: "python3 web_search.py 猫" }, DAY)).allowed, true);
    assert.equal((await engine.externalToolPolicy("clawpost_send", { to: "stranger" }, DAY)).allowed, false);
    assert.equal((await engine.externalToolPolicy("clawpost_reply", { to: "xiaoyi" }, DAY)).allowed, false);
});
test("跨日只保留重要候选；失败保留昨日明细，成功后删除", async () => {
    const { engine, store } = await fixture();
    const late = new Date("2026-08-15T15:30:00.000Z"); // 23:30
    const snapshot = await engine.prepareHeartbeat(late);
    snapshot.state.energy = 80;
    await store.writeState(snapshot.state);
    await engine.chooseActivity("create", "画了一张给麻麻的小卡片", "ordinary", late);
    await engine.completeExperience("这张卡片让我很想以后拿给麻麻看", "strong", true, late);
    const nextDay = new Date("2026-08-15T16:00:00.000Z"); // 00:00
    const rolled = await engine.prepareHeartbeat(nextDay);
    assert.equal(rolled.pendingRollover?.date, "2026-08-15");
    assert.equal(rolled.pendingRollover?.importantEvents.length, 1);
    await engine.completeRollover(false, "模拟 Ombre 不可用");
    assert.equal((await engine.status(nextDay)).pendingRollover?.attempts, 1);
    await stat(store.timelinePath("2026-08-15"));
    await engine.completeRollover(true);
    await assert.rejects(stat(store.timelinePath("2026-08-15")));
    assert.equal(await store.readRollover(), null);
});
test("配置按文件时间热加载", async () => {
    const { root, config } = await fixture();
    const configDir = join(root, "config");
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "settings.json"), JSON.stringify({ maxSearchesPerDay: 1 }), "utf8");
    assert.equal((await config.load()).settings.maxSearchesPerDay, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await writeFile(join(configDir, "settings.json"), JSON.stringify({ maxSearchesPerDay: 3 }), "utf8");
    assert.equal((await config.load()).settings.maxSearchesPerDay, 3);
    assert.equal(JSON.parse(await readFile(join(configDir, "settings.json"), "utf8")).maxSearchesPerDay, 3);
});
test("动作库可逐条原子保存并热加载，真实文件动作不能从页面启用", async () => {
    const { root, config } = await fixture();
    const configDir = join(root, "config");
    const actionsPath = join(configDir, "actions.json");
    await mkdir(configDir, { recursive: true });
    await writeFile(actionsPath, `${JSON.stringify(DEFAULT_ACTIONS, null, 2)}\n`, "utf8");
    const original = DEFAULT_ACTIONS.find((action) => action.id === "review_chat");
    assert(original);
    await config.updateAction("review_chat", {
        name: "慢慢想麻麻",
        room: "窗边",
        energyDelta: -5,
        repeatable: false,
        executor: "ombre_breath",
        enabled: true,
        prompt: "翻一段记忆，再慢慢想一想。",
    });
    const updated = (await config.load()).actions.find((action) => action.id === "review_chat");
    assert.equal(updated?.name, "慢慢想麻麻");
    assert.equal(updated?.room, "窗边");
    assert.equal(updated?.prompt, "翻一段记忆，再慢慢想一想。");
    const persisted = JSON.parse(await readFile(actionsPath, "utf8"));
    assert.equal(persisted.find((action) => action.id === "review_chat")?.name, "慢慢想麻麻");
    const beforeNoop = await readFile(actionsPath, "utf8");
    await config.updateAction("review_chat", {
        name: "慢慢想麻麻",
        room: "窗边",
        energyDelta: -5,
        repeatable: false,
        executor: "ombre_breath",
        enabled: true,
        prompt: "翻一段记忆，再慢慢想一想。",
    });
    assert.equal(await readFile(actionsPath, "utf8"), beforeNoop);
    await assert.rejects(config.updateAction("organize_files", {
        name: "整理麻麻的照片",
        room: "书房",
        energyDelta: -15,
        repeatable: false,
        executor: "user_files",
        enabled: true,
        prompt: "整理真实文件。",
    }), /明确授权/);
    const created = await config.createAction({
        name: "窗边画画",
        room: "临时房间",
        energyDelta: -5,
        repeatable: false,
        executor: "creative",
        enabled: true,
        prompt: "在窗边画一张小画。",
    });
    assert.match(created.id, /^custom_[a-f0-9]{12}$/);
    assert.equal((await config.load()).actions.find((action) => action.id === created.id)?.name, "窗边画画");
    assert.equal(await config.renameRoom("临时房间", "画室"), 1);
    assert.equal((await config.load()).actions.find((action) => action.id === created.id)?.room, "画室");
    const deleted = await config.deleteAction(created.id);
    assert.equal(deleted.id, created.id);
    assert.equal((await config.load()).actions.some((action) => action.id === created.id), false);
});
