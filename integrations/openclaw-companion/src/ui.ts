import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { EditableActionFields } from "./config.js";
import type { CompanionEngine } from "./engine.js";
import type { ActionExecutor, CompanionAction, CompanionSettings, CompanionState, PendingRollover, TimelineEvent } from "./types.js";

const BASE_PATH = "/plugins/openclaw-companion";
const NONCE_TTL_MS = 5 * 60_000;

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

const ENERGY_DELTAS = [-20, -15, -5, 5, 10, 20] as const;
const EXECUTORS: Array<{ value: ActionExecutor; label: string }> = [
  { value: "state", label: "纯状态" },
  { value: "narrative", label: "叙事活动" },
  { value: "ombre_breath", label: "Ombre 翻记忆" },
  { value: "ombre_hold", label: "Ombre 保存记忆" },
  { value: "ombre_letter", label: "Ombre 写信" },
  { value: "clawpost", label: "ClawPost" },
  { value: "search", label: "搜索" },
  { value: "creative", label: "创作" },
  { value: "user_files", label: "真实文件（受限）" },
];

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char] ?? char);
}

function localTime(value: string): string {
  try {
    return new Date(value).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return value;
  }
}

function eventTitle(event: TimelineEvent): string {
  return event.actionName ?? ({
    contact: "主动联系",
    user_message: "麻麻来聊天",
    night_rest: "夜间休息",
    diagnostic: "工具回执",
    activity: "活动",
  } as const)[event.type] ?? event.type;
}

function securityHeaders(res: ServerResponse, scriptNonce?: string): void {
  res.setHeader("cache-control", "no-store");
  const scriptPolicy = scriptNonce ? `; script-src 'nonce-${scriptNonce}'` : "";
  res.setHeader("content-security-policy", `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'${scriptPolicy}`);
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "SAMEORIGIN");
}

function isLoopback(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress?.toLowerCase();
  return address === "127.0.0.1" || address === "::1" || address?.startsWith("::ffff:127.") === true;
}

async function readForm(req: IncomingMessage, maxBytes = 32 * 1024): Promise<URLSearchParams> {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    throw new Error("只接受网页表单提交");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new Error("表单内容过大");
    chunks.push(buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function renderCompanionUi(model: CompanionUiModel = {}): string {
  const state = model.state;
  const timeline = model.timeline ?? [];
  const stateEvents = timeline.filter((event) => event.type === "user_message" || event.type === "contact");
  const lifeTimeline = timeline.filter((event) => event.type !== "user_message" && event.type !== "contact");
  const settings = model.settings ?? { maxSearchesPerDay: 6, maxClawPostPerDay: 1 };
  const pauseLabel = state?.pauseOrdinaryContacts ? "恢复普通主动联系" : "暂停普通主动联系";
  const desiredPause = state?.pauseOrdinaryContacts ? "0" : "1";
  const pauseHref = model.pauseNonce
    ? `${BASE_PATH}/ui?intent=set-pause&paused=${desiredPause}&nonce=${encodeURIComponent(model.pauseNonce)}`
    : "#";
  const cards: Array<[string, string | number, boolean?]> = [
    ["房间", state?.room ?? "读取中"],
    ["活动", state?.currentActivity ?? "还没选"],
    ["精力", state?.energy ?? "—", true],
    ["想念", state?.longing ?? "—", true],
    ["今日主动", `${state?.daily.contacts ?? 0} 次`],
    ["今日搜索", `${state?.daily.searches ?? 0}/${settings.maxSearchesPerDay}`],
    ["ClawPost", `${state?.daily.clawpost ?? 0}/${settings.maxClawPostPerDay}`],
    ["错误", state?.daily.errors ?? 0],
  ];
  const cardHtml = cards.map(([label, value, score]) => {
    const width = score && typeof value === "number" ? Math.max(0, Math.min(100, value)) : 0;
    return `<div class="card"><div class="muted">${escapeHtml(label)}</div><div class="value">${escapeHtml(value)}</div>${score ? `<div class="bar"><i style="width:${width}%"></i></div>` : ""}</div>`;
  }).join("");
  const renderEvents = (events: TimelineEvent[]) => [...events].reverse().map((event) => {
      const detail = event.detail ?? event.contact?.messages.join(" / ") ?? "";
      const stateAfter = event.after ? ` · 精力 ${event.after.energy} · 想念 ${event.after.longing}` : "";
      return `<div class="event"><div class="muted">${escapeHtml(localTime(event.time))}</div><div><strong>${escapeHtml(eventTitle(event))}</strong><div>${escapeHtml(detail)}</div><div class="muted">${escapeHtml(event.room ?? "")}${escapeHtml(stateAfter)}</div></div></div>`;
    }).join("");
  const timelineHtml = lifeTimeline.length > 0
    ? renderEvents(lifeTimeline)
    : `<div class="empty">今天还没有活动</div>`;
  const stateEventsHtml = stateEvents.length > 0
    ? `<details class="state-events"><summary>状态事件（${stateEvents.length}）</summary><div class="timeline">${renderEvents(stateEvents)}</div></details>`
    : "";
  const rollover = model.pendingRollover
    ? `<div class="notice">昨日重要经历仍在等待提炼：${escapeHtml(model.pendingRollover.date)}</div>`
    : "";

  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30">
<title>小咪生活</title>
<style>
:root{color-scheme:light dark;font-family:ui-rounded,"PingFang SC",system-ui,sans-serif}body{margin:0;padding:24px;background:#fff8ee;color:#35261f}.wrap{max-width:980px;margin:auto}.top{display:flex;justify-content:space-between;gap:16px;align-items:center}.top-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;margin:18px 0}.card,.event,.notice{background:#fff;border:1px solid #eadccc;border-radius:18px;padding:16px;box-shadow:0 5px 18px #5e44200d}.value{font-size:30px;font-weight:750;margin-top:6px}.bar{height:8px;background:#eee1d4;border-radius:99px;overflow:hidden;margin-top:10px}.bar i{display:block;height:100%;background:#dc8e58}.timeline{display:grid;gap:10px}.event{display:grid;grid-template-columns:78px 1fr;gap:10px}.muted{color:#806e63;font-size:13px}.button{display:inline-block;border:0;border-radius:99px;padding:10px 16px;background:#704d38;color:white;text-decoration:none}.button.secondary{background:#a87859}.button.paused{background:#bd654f}.empty{text-align:center;padding:28px;color:#806e63}.notice{margin:12px 0;color:#8a5638}.state-events{margin-top:22px}.state-events summary{cursor:pointer;color:#806e63;font-weight:650;margin-bottom:10px}.state-events:not([open]) summary{margin-bottom:0}@media(prefers-color-scheme:dark){body{background:#1b1714;color:#f7eadf}.card,.event,.notice{background:#251f1b;border-color:#493b32}.bar{background:#43372f}.muted{color:#bba99d}}
</style></head><body><div class="wrap"><div class="top"><div><h1>🐾 小咪生活</h1><div class="muted">更新于 ${escapeHtml(state ? new Date(state.updatedAt).toLocaleString("zh-CN") : "读取中")}</div></div><div class="top-actions"><a class="button secondary" href="${BASE_PATH}/actions">管理动作库</a><a id="pause" class="button${state?.pauseOrdinaryContacts ? " paused" : ""}" href="${escapeHtml(pauseHref)}">${pauseLabel}</a></div></div>${rollover}<div class="cards">${cardHtml}</div><h2>今天做了什么</h2><div class="timeline">${timelineHtml}</div>${stateEventsHtml}</div></body></html>`;
}

export function renderActionsUi(model: ActionsUiModel): string {
  const grouped = new Map<string, CompanionAction[]>();
  for (const action of model.actions) {
    const room = action.room || "未分类";
    grouped.set(room, [...(grouped.get(room) ?? []), action]);
  }
  const rooms = [...grouped.keys()];
  const roomOptions = rooms.map((room) => `<option value="${escapeHtml(room)}"></option>`).join("");
  const renderEnergyOptions = (selected: number) => ENERGY_DELTAS.map((value) =>
    `<option value="${value}"${selected === value ? " selected" : ""}>${value > 0 ? "+" : ""}${value}</option>`,
  ).join("");
  const renderExecutorOptions = (selected: ActionExecutor) => EXECUTORS.map((item) =>
    `<option value="${item.value}"${selected === item.value ? " selected" : ""}>${escapeHtml(item.label)}</option>`,
  ).join("");
  const roomsHtml = [...grouped.entries()].map(([room, actions]) => {
    const actionHtml = actions.map((action) => {
      const updateNonce = model.updateNonces?.[action.id] ?? "";
      const deleteNonce = model.deleteNonces?.[action.id] ?? "";
      const filesRestricted = action.executor === "user_files";
      const saved = model.savedId === action.id;
      return `<details class="action"${saved ? " open" : ""}><summary><span><strong>${escapeHtml(action.name)}</strong><small>${escapeHtml(action.id)}</small></span><span class="summary-meta">${action.energyDelta > 0 ? "+" : ""}${action.energyDelta} 精力 · ${action.enabled ? "已启用" : "已停用"}</span></summary>
<form data-nav-form method="post" action="${BASE_PATH}/actions/update">
<input type="hidden" name="action_id" value="${escapeHtml(action.id)}"><input type="hidden" name="nonce" value="${escapeHtml(updateNonce)}">
<div class="grid"><label>动作名称<input name="name" maxlength="80" required value="${escapeHtml(action.name)}"></label><label>所属房间<input name="room" list="room-list" maxlength="80" required value="${escapeHtml(action.room)}"></label><label>精力变化<select name="energy_delta">${renderEnergyOptions(action.energyDelta)}</select></label><label>执行器<select name="executor">${renderExecutorOptions(action.executor)}</select></label></div>
<label>动作提示词<textarea name="prompt" maxlength="800" required rows="4">${escapeHtml(action.prompt)}</textarea></label>
<div class="checks"><label><input type="checkbox" name="repeatable" value="1"${action.repeatable ? " checked" : ""}> 允许连续选择</label><label><input type="checkbox" name="enabled" value="1"${action.enabled ? " checked" : ""}${filesRestricted ? " disabled" : ""}> 启用动作</label></div>
${filesRestricted ? `<div class="warning">真实文件动作只能在明确授权具体目录和范围后由配置启用，不能在这里直接打开。</div>` : ""}
<button type="submit">保存这一条</button>${saved ? `<span class="saved">已保存并热加载</span>` : ""}
</form><form data-nav-form class="delete-form" method="post" action="${BASE_PATH}/actions/delete"><input type="hidden" name="action_id" value="${escapeHtml(action.id)}"><input type="hidden" name="nonce" value="${escapeHtml(deleteNonce)}"><label class="delete-confirm"><input type="checkbox" name="confirm_delete" value="1" required> 我确认删除“${escapeHtml(action.name)}”</label><button class="danger" type="submit">删除动作</button></form></details>`;
    }).join("");
    const roomNonce = model.roomNonces?.[room] ?? "";
    return `<section><div class="room-heading"><h2>${escapeHtml(room)} <small>${actions.length} 项</small></h2><details class="room-edit"><summary>修改房间名称</summary><form data-nav-form method="post" action="${BASE_PATH}/actions/room"><input type="hidden" name="old_room" value="${escapeHtml(room)}"><input type="hidden" name="nonce" value="${escapeHtml(roomNonce)}"><label>新房间名称<input name="new_room" maxlength="80" required value="${escapeHtml(room)}"></label><button type="submit">应用到这 ${actions.length} 项</button></form></details></div><div class="action-list">${actionHtml}</div></section>`;
  }).join("");
  const notice = model.error
    ? `<div class="notice error">${escapeHtml(model.error)}</div>`
    : model.success
      ? `<div class="notice success">${escapeHtml(model.success)}</div>`
      : `<div class="notice">可以新增、逐条保存或删除动作，也可以整体修改房间名称；所有变更都会自动热加载。</div>`;
  const script = model.scriptNonce ? `<script nonce="${escapeHtml(model.scriptNonce)}">document.documentElement.dataset.actionsInteractive="1";function navigateForm(form,event){if(!form||!form.matches("[data-nav-form]"))return;if(event)event.preventDefault();if(!form.reportValidity())return;try{var query=new URLSearchParams(new FormData(form));window.location.assign(form.getAttribute("action")+"?"+query.toString());}catch(error){var notice=document.getElementById("interaction-error");if(notice){notice.hidden=false;notice.textContent="页面操作失败："+(error&&error.message?error.message:String(error));}}}document.addEventListener("click",function(event){var target=event.target;var button=target&&target.closest?target.closest('button[type="submit"]'):null;if(button&&button.form)navigateForm(button.form,event);});document.addEventListener("submit",function(event){navigateForm(event.target,event);});</script>` : "";

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>管理动作库</title>
<style>
:root{color-scheme:light dark;font-family:ui-rounded,"PingFang SC",system-ui,sans-serif}*{box-sizing:border-box}body{margin:0;padding:24px;background:#fff8ee;color:#35261f}.wrap{max-width:1040px;margin:auto}.top,.room-heading{display:flex;justify-content:space-between;align-items:center;gap:16px}.nav-actions{display:flex;gap:14px;flex-wrap:wrap;justify-content:flex-end}.back{color:#704d38;text-decoration:none;font-weight:700}.notice{padding:14px 16px;margin:16px 0;border-radius:14px;background:#fff0d8;color:#704d38}.notice.error,.warning{background:#fff0ed;color:#a34432}.notice.success{background:#e8f7ec;color:#39704b}.create-action,.action{background:#fff;border:1px solid #eadccc;border-radius:16px;box-shadow:0 5px 18px #5e44200d;overflow:hidden}.create-action>summary{cursor:pointer;padding:16px;font-weight:750;color:#704d38}.action-list{display:grid;gap:10px}.action summary{cursor:pointer;display:flex;justify-content:space-between;gap:16px;align-items:center;padding:16px}.action summary small{display:block;color:#806e63;font-weight:400;margin-top:3px}.summary-meta{color:#806e63;font-size:13px;white-space:nowrap}form{border-top:1px solid #eadccc;padding:16px}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}label{display:grid;gap:6px;font-size:13px;color:#6e5b50}input,select,textarea{width:100%;border:1px solid #d9c6b7;border-radius:10px;background:#fffdf9;color:#35261f;padding:10px 12px;font:inherit}textarea{resize:vertical}.checks{display:flex;gap:20px;flex-wrap:wrap;margin:14px 0}.checks label,.delete-confirm{display:flex;align-items:center;gap:7px}.checks input,.delete-confirm input{width:auto}.warning{padding:10px 12px;border-radius:10px;margin-bottom:12px;font-size:13px}button{border:0;border-radius:99px;padding:10px 18px;background:#704d38;color:#fff;font-weight:700;cursor:pointer}.danger{background:#ad493b}.delete-form{display:flex;align-items:center;justify-content:space-between;gap:12px;background:#fff8f6}.saved{margin-left:12px;color:#39704b;font-size:13px}.room-edit summary{cursor:pointer;color:#704d38;font-size:13px;font-weight:700}.room-edit form{margin-top:8px;border:1px solid #eadccc;border-radius:12px;background:#fff;padding:12px;min-width:300px}.room-edit button{margin-top:9px}section{margin-top:26px}h2 small{font-size:13px;color:#806e63;font-weight:400}@media(max-width:680px){.grid{grid-template-columns:1fr}.action summary,.top,.room-heading{align-items:flex-start}.summary-meta{white-space:normal;text-align:right}.delete-form{align-items:flex-start;flex-direction:column}.room-edit form{min-width:0}}@media(prefers-color-scheme:dark){body{background:#1b1714;color:#f7eadf}.create-action,.action,.room-edit form{background:#251f1b;border-color:#493b32}form{border-color:#493b32}input,select,textarea{background:#1e1916;color:#f7eadf;border-color:#5b493e}.notice{background:#34291f;color:#efcba9}.delete-form{background:#2d201d}.back{color:#efcba9}}
</style></head><body><div class="wrap"><div class="top"><div><h1>🧰 管理动作库</h1><div>按房间分类，共 ${model.actions.length} 项动作</div></div><div class="nav-actions"><a class="back" href="${BASE_PATH}/ui">← 小咪生活</a><span class="muted">会话请使用左侧栏返回</span></div></div>${notice}<noscript><div class="notice error">OpenClaw 以静态模式打开了这个页面。请先点击左侧其他页面，再重新点击“动作库管理”后编辑。</div></noscript><div id="interaction-error" class="notice error" hidden></div><details class="create-action"${model.savedId?.startsWith("custom_") ? " open" : ""}><summary>＋ 新增动作</summary><form data-nav-form method="post" action="${BASE_PATH}/actions/create"><input type="hidden" name="nonce" value="${escapeHtml(model.createNonce ?? "")}"><div class="grid"><label>动作名称<input name="name" maxlength="80" required placeholder="例如：在窗边画画"></label><label>所属房间<input name="room" list="room-list" maxlength="80" required placeholder="选择现有房间或输入新房间"></label><label>精力变化<select name="energy_delta">${renderEnergyOptions(-5)}</select></label><label>执行器<select name="executor">${renderExecutorOptions("narrative")}</select></label></div><label>动作提示词<textarea name="prompt" maxlength="800" required rows="4" placeholder="写清楚小咪要怎么完成这个动作"></textarea></label><div class="checks"><label><input type="checkbox" name="repeatable" value="1"> 允许连续选择</label><label><input type="checkbox" name="enabled" value="1" checked> 启用动作</label></div><button type="submit">创建动作</button></form></details><datalist id="room-list">${roomOptions}</datalist>${roomsHtml}</div>${script}</body></html>`;
}

export function createUiHandler(engine: CompanionEngine) {
  type UiOperation = "update" | "delete" | "create" | "rename-room";
  const pauseNonces = new Map<string, { paused: boolean; expiresAt: number }>();
  const actionNonces = new Map<string, { operation: UiOperation; target: string; expiresAt: number }>();

  function mintPauseNonce(paused: boolean): string {
    const now = Date.now();
    for (const [nonce, record] of pauseNonces) if (record.expiresAt <= now) pauseNonces.delete(nonce);
    const nonce = randomBytes(24).toString("base64url");
    pauseNonces.set(nonce, { paused, expiresAt: now + NONCE_TTL_MS });
    return nonce;
  }

  function mintActionNonce(operation: UiOperation, target: string): string {
    const now = Date.now();
    for (const [nonce, record] of actionNonces) if (record.expiresAt <= now) actionNonces.delete(nonce);
    const nonce = randomBytes(24).toString("base64url");
    actionNonces.set(nonce, { operation, target, expiresAt: now + NONCE_TTL_MS });
    return nonce;
  }

  function consumeActionNonce(nonce: string, operation: UiOperation, target: string): void {
    const record = actionNonces.get(nonce);
    actionNonces.delete(nonce);
    if (!record || record.expiresAt <= Date.now() || record.operation !== operation || record.target !== target) {
      throw new Error("页面已过期，请返回动作库页面后重新操作");
    }
  }

  function actionFields(form: URLSearchParams): EditableActionFields {
    return {
      name: String(form.get("name") ?? ""),
      room: String(form.get("room") ?? ""),
      energyDelta: Number(form.get("energy_delta")) as EditableActionFields["energyDelta"],
      repeatable: form.get("repeatable") === "1",
      executor: String(form.get("executor") ?? "") as ActionExecutor,
      enabled: form.get("enabled") === "1",
      prompt: String(form.get("prompt") ?? ""),
    };
  }

  async function requestForm(req: IncomingMessage, url: URL): Promise<URLSearchParams> {
    if (req.method === "GET") return url.searchParams;
    if (req.method === "POST") return readForm(req);
    throw new Error("只接受页面操作请求");
  }

  async function renderActionsPage(savedId?: string, error?: string, success?: string): Promise<{ html: string; scriptNonce: string }> {
    const { actions } = await engine.config.load();
    const rooms = [...new Set(actions.map((action) => action.room))];
    const updateNonces = Object.fromEntries(actions.map((action) => [action.id, mintActionNonce("update", action.id)]));
    const deleteNonces = Object.fromEntries(actions.map((action) => [action.id, mintActionNonce("delete", action.id)]));
    const roomNonces = Object.fromEntries(rooms.map((room) => [room, mintActionNonce("rename-room", room)]));
    const createNonce = mintActionNonce("create", "new");
    const scriptNonce = randomBytes(18).toString("base64url");
    return {
      html: renderActionsUi({ actions, updateNonces, deleteNonces, roomNonces, createNonce, scriptNonce, savedId, error, success }),
      scriptNonce,
    };
  }

  async function sendActionsPage(res: ServerResponse, statusCode: number, options: { savedId?: string; error?: string; success?: string } = {}): Promise<void> {
    const page = await renderActionsPage(options.savedId, options.error, options.success);
    securityHeaders(res, page.scriptNonce);
    res.statusCode = statusCode;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(page.html);
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const uiPath = `${BASE_PATH}/ui`;
    const actionsPath = `${BASE_PATH}/actions`;
    const updatePath = `${BASE_PATH}/actions/update`;
    const createPath = `${BASE_PATH}/actions/create`;
    const deletePath = `${BASE_PATH}/actions/delete`;
    const roomPath = `${BASE_PATH}/actions/room`;
    const mutationPaths = [updatePath, createPath, deletePath, roomPath];
    if (![uiPath, actionsPath, ...mutationPaths].includes(url.pathname)) return false;
    if (!isLoopback(req)) {
      securityHeaders(res);
      res.statusCode = 403;
      res.end("Local Control UI only");
      return true;
    }

    if (url.pathname === actionsPath) {
      if (req.method !== "GET") {
        securityHeaders(res);
        res.statusCode = 405;
        res.setHeader("allow", "GET");
        res.end("Method Not Allowed");
        return true;
      }
      const savedId = url.searchParams.get("saved") ?? undefined;
      const result = url.searchParams.get("result");
      const success = result === "deleted" ? "动作已删除并热加载" : result === "room-renamed" ? "房间名称已更新并热加载" : undefined;
      await sendActionsPage(res, 200, { savedId, success });
      return true;
    }

    if (mutationPaths.includes(url.pathname)) {
      if (req.method !== "GET" && req.method !== "POST") {
        securityHeaders(res);
        res.statusCode = 405;
        res.setHeader("allow", "GET, POST");
        res.end("Method Not Allowed");
        return true;
      }
      try {
        const form = await requestForm(req, url);
        const nonce = String(form.get("nonce") ?? "");
        if (url.pathname === updatePath) {
          const actionId = String(form.get("action_id") ?? "");
          consumeActionNonce(nonce, "update", actionId);
          await engine.config.updateAction(actionId, actionFields(form));
          securityHeaders(res);
          res.statusCode = 303;
          res.setHeader("location", `${actionsPath}?saved=${encodeURIComponent(actionId)}`);
          res.end();
          return true;
        }
        if (url.pathname === createPath) {
          consumeActionNonce(nonce, "create", "new");
          const created = await engine.config.createAction(actionFields(form));
          securityHeaders(res);
          res.statusCode = 303;
          res.setHeader("location", `${actionsPath}?saved=${encodeURIComponent(created.id)}`);
          res.end();
          return true;
        }
        if (url.pathname === deletePath) {
          const actionId = String(form.get("action_id") ?? "");
          consumeActionNonce(nonce, "delete", actionId);
          if (form.get("confirm_delete") !== "1") throw new Error("请先勾选确认删除");
          await engine.config.deleteAction(actionId);
          securityHeaders(res);
          res.statusCode = 303;
          res.setHeader("location", `${actionsPath}?result=deleted`);
          res.end();
          return true;
        }
        const oldRoom = String(form.get("old_room") ?? "");
        consumeActionNonce(nonce, "rename-room", oldRoom);
        await engine.config.renameRoom(oldRoom, String(form.get("new_room") ?? ""));
        securityHeaders(res);
        res.statusCode = 303;
        res.setHeader("location", `${actionsPath}?result=room-renamed`);
        res.end();
        return true;
      } catch (error) {
        await sendActionsPage(res, 400, { error: error instanceof Error ? error.message : "操作失败" });
        return true;
      }
    }

    if (req.method !== "GET") {
      securityHeaders(res);
      res.statusCode = 405;
      res.setHeader("allow", "GET");
      res.end("Method Not Allowed");
      return true;
    }

    if (url.searchParams.get("intent") === "set-pause") {
      const nonce = url.searchParams.get("nonce") ?? "";
      const record = pauseNonces.get(nonce);
      pauseNonces.delete(nonce);
      const paused = url.searchParams.get("paused") === "1";
      if (!record || record.expiresAt <= Date.now() || record.paused !== paused) {
        securityHeaders(res);
        res.statusCode = 403;
        res.end("Invalid or expired UI action");
        return true;
      }
      await engine.setPaused(paused);
      securityHeaders(res);
      res.statusCode = 303;
      res.setHeader("location", `${BASE_PATH}/ui`);
      res.end();
      return true;
    }

    const snapshot = await engine.status();
    const { settings } = await engine.config.load();
    const pauseNonce = mintPauseNonce(!snapshot.state.pauseOrdinaryContacts);
    securityHeaders(res);
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(renderCompanionUi({
      state: snapshot.state,
      timeline: snapshot.recentTimeline,
      pendingRollover: snapshot.pendingRollover,
      settings,
      pauseNonce,
    }));
    return true;
  };
}
