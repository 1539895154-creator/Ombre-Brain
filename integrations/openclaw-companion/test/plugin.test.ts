import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import plugin from "../src/index.js";
import { DEFAULT_ACTIONS } from "../src/defaults.js";
import { renderActionsUi, renderCompanionUi } from "../src/ui.js";

test("插件注册三个生活工具、完整钩子和可嵌入的 Control UI 路由", () => {
  const tools: string[] = [];
  const hooks: string[] = [];
  const routes: Array<Record<string, unknown>> = [];
  const tabs: Array<Record<string, unknown>> = [];
  const api = {
    pluginConfig: {}, config: {},
    registerTool: (_factory: unknown, options: { name?: string }) => tools.push(options.name ?? ""),
    on: (name: string) => hooks.push(name),
    registerHttpRoute: (route: Record<string, unknown>) => routes.push(route),
    session: { controls: { registerControlUiDescriptor: (tab: Record<string, unknown>) => tabs.push(tab) } },
  };
  plugin.register?.(api as never);
  assert.deepEqual(tools.sort(), ["companion_activity", "companion_experience", "companion_rollover"]);
  for (const hook of ["heartbeat_prompt_contribution", "before_prompt_build", "message_received", "message_sent", "before_tool_call", "after_tool_call"]) {
    assert(hooks.includes(hook));
  }
  assert.equal(routes[0]?.auth, "plugin");
  assert.equal(routes[0]?.match, "prefix");
  assert.equal(tabs[0]?.path, "/plugins/openclaw-companion/ui");
  assert.equal(tabs[1]?.id, "openclaw-companion-actions");
  assert.equal(tabs[1]?.path, "/plugins/openclaw-companion/actions");
});

test("Control UI 展示状态、时间线、额度、诊断和暂停开关", () => {
  const html = renderCompanionUi();
  for (const marker of ["小咪生活", "精力", "想念", "今日搜索", "ClawPost", "错误", "暂停普通主动联系", "今天做了什么"]) {
    assert(html.includes(marker));
  }
  assert(html.includes('http-equiv="refresh"'));
  assert(html.includes('href="/plugins/openclaw-companion/actions"'));
  assert(!html.includes("fetch("));
});

test("Control UI 将麻麻聊天和主动联系折叠到默认收起的状态事件", () => {
  const html = renderCompanionUi({
    timeline: [
      { id: "chat", time: "2026-08-15T04:00:00.000Z", slot: "2026-08-15T04:00:00.000Z", type: "user_message", detail: "麻麻来啦" },
      { id: "contact", time: "2026-08-15T04:15:00.000Z", slot: "2026-08-15T04:00:00.000Z", type: "contact", contact: { reason: "想麻麻", messages: ["麻麻在吗"], status: "observed" } },
      { id: "life", time: "2026-08-15T04:30:00.000Z", slot: "2026-08-15T04:30:00.000Z", type: "activity", actionName: "晒太阳", detail: "暖呼呼" },
    ],
  });
  assert(html.includes("<details class=\"state-events\">"));
  assert(html.includes("状态事件（2）"));
  assert(!html.includes("<details class=\"state-events\" open>"));
  assert(html.indexOf("晒太阳") < html.indexOf("状态事件（2）"));
  assert(html.indexOf("麻麻在吗") > html.indexOf("状态事件（2）"));
});

test("麻麻触发的正常回复不计主动联系，心跳原生消息才记账", async () => {
  const root = await mkdtemp(join(tmpdir(), "companion-plugin-test-"));
  const handlers = new Map<string, Array<(event: any, ctx: any) => Promise<unknown> | unknown>>();
  const api = {
    pluginConfig: { workspaceConfigDir: join(root, "config"), runtimeDir: join(root, "runtime") },
    config: {},
    registerTool: () => undefined,
    on: (name: string, handler: (event: any, ctx: any) => Promise<unknown> | unknown) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerHttpRoute: () => undefined,
    session: { controls: { registerControlUiDescriptor: () => undefined } },
  };
  plugin.register?.(api as never);
  const call = async (name: string, event: Record<string, unknown>, ctx: Record<string, unknown>) => {
    let result: unknown;
    for (const handler of handlers.get(name) ?? []) result = await handler(event, ctx);
    return result;
  };
  const sessionKey = "agent:main:test:direct:mama";

  const normalChatContribution = await call("before_prompt_build", { prompt: "小咪在吗", messages: [] }, { sessionKey, trigger: "message", runId: "user-run" });
  assert.equal(normalChatContribution, undefined);
  await call("message_received", { content: "小咪在吗", sessionKey }, { sessionKey, runId: "user-run" });
  await call("message_sent", { content: "在呢麻麻", success: true, sessionKey }, { sessionKey });
  let state = JSON.parse(await readFile(join(root, "runtime", "state.json"), "utf8")) as { date: string; daily: { contacts: number } };
  assert.equal(state.daily.contacts, 0);

  await call("heartbeat_prompt_contribution", { sessionKey }, { sessionKey, runId: "heartbeat-run" });
  await call("message_sent", { content: "忽然有点想麻麻啦", success: true, sessionKey }, { sessionKey });
  state = JSON.parse(await readFile(join(root, "runtime", "state.json"), "utf8")) as { date: string; daily: { contacts: number } };
  assert.equal(state.daily.contacts, 1);
  const timeline = (await readFile(join(root, "runtime", "timeline", `${state.date}.jsonl`), "utf8"))
    .trim().split("\n").map((line) => JSON.parse(line) as { type: string });
  assert.equal(timeline.filter((event) => event.type === "contact").length, 1);

  const statePath = join(root, "runtime", "state.json");
  const fullState = JSON.parse(await readFile(statePath, "utf8")) as { daily: { searches: number } };
  fullState.daily.searches = 6;
  await writeFile(statePath, `${JSON.stringify(fullState, null, 2)}\n`, "utf8");
  const contribution = await call("heartbeat_prompt_contribution", { sessionKey }, { sessionKey, runId: "heartbeat-soft-search" }) as { prependContext: string };
  assert(contribution.prependContext.includes("今天已经搜索 6/6 次啦"));
  assert(contribution.prependContext.includes("这个数字不是禁令"));
  assert(contribution.prependContext.includes("插件不替小咪判断想念分档"));
  assert(!contribution.prependContext.includes("当前联系策略"));
  assert(!contribution.prependContext.includes("contactPolicy"));
  assert(contribution.prependContext.includes("不展示状态标题"));
});

test("动作库管理页按房间分组并逐条提供安全编辑表单", () => {
  const updateNonces = Object.fromEntries(DEFAULT_ACTIONS.map((action) => [action.id, `update-${action.id}`]));
  const deleteNonces = Object.fromEntries(DEFAULT_ACTIONS.map((action) => [action.id, `delete-${action.id}`]));
  const roomNonces = Object.fromEntries([...new Set(DEFAULT_ACTIONS.map((action) => action.room))].map((room) => [room, `room-${room}`]));
  const html = renderActionsUi({ actions: DEFAULT_ACTIONS, updateNonces, deleteNonces, roomNonces, createNonce: "create-new", scriptNonce: "script-safe" });
  assert(html.includes("管理动作库"));
  assert(html.includes("按房间分类"));
  assert(html.includes('action="/plugins/openclaw-companion/actions/update"'));
  assert(html.includes('action="/plugins/openclaw-companion/actions/create"'));
  assert(html.includes('action="/plugins/openclaw-companion/actions/delete"'));
  assert(html.includes('action="/plugins/openclaw-companion/actions/room"'));
  for (const field of ['name="name"', 'name="room"', 'name="energy_delta"', 'name="executor"', 'name="prompt"', 'name="repeatable"', 'name="enabled"']) {
    assert(html.includes(field));
  }
  for (const action of DEFAULT_ACTIONS) assert(html.includes(`value="${action.id}"`));
  assert(html.includes("真实文件（受限）"));
  assert(html.includes("不能在这里直接打开"));
  for (const marker of ["＋ 新增动作", "删除动作", "修改房间名称", "会话请使用左侧栏返回"]) assert(html.includes(marker));
  assert(html.includes('href="/plugins/openclaw-companion/ui"'));
  assert(html.includes('data-nav-form'));
  assert(html.includes('nonce="script-safe"'));
  assert(html.includes("OpenClaw 以静态模式打开了这个页面"));
  assert(!html.includes('target="_top"'));
});
