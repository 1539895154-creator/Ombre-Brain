# 小咪持续生活与 Self State

原生 OpenClaw 插件。它只负责小咪当下的生活状态与主动联系边界；Ombre 继续负责记忆、重要经历与 Letter，旧待办链路保持独立。

## V1 基线配置

`examples/v1/` 保存了经过一周实际运行的 V1 配置基线：

- `HEARTBEAT.md`：心跳生活流程与开口分档
- `actions.json`：五个房间、十五项活动
- `settings.json`：不含私人会话 ID 的安全配置模板

首次使用时把它们分别复制到 `~/.openclaw/workspace/HEARTBEAT.md` 和 `~/.openclaw/workspace/companion/`。`ownerSessionKey` 属于个人运行配置，不包含在仓库模板中；需要限定 owner 会话时请在本地 `settings.json` 自行添加。

## 数据边界

- 可编辑配置：`~/.openclaw/workspace/companion/settings.json`、`actions.json`
- 运行状态：`~/.openclaw/companion/state.json`
- 今日时间线：`~/.openclaw/companion/timeline/YYYY-MM-DD.jsonl`
- 跨日待提炼：`~/.openclaw/companion/pending-rollover.json`

插件按文件 mtime 热加载配置。`organize_files` 默认关闭，不能自主操作真实照片或用户文件。

## 动作库管理

在 OpenClaw Control UI 的“小咪生活”页点击“管理动作库”，或直接使用侧边栏的“动作库管理”入口，可以按房间展开动作。页面支持新增动作、逐条编辑与删除，也可以一次修改某个房间名称并应用到房间内全部动作；会话仍从外层左侧栏进入。每次变更都会原子写回 `actions.json` 并立即热加载，不需要重启 Gateway。真实文件执行器仍须在明确授权具体目录与范围后通过配置启用，管理页不会解除这项限制。

动作库表单运行在 OpenClaw 的 `scripts` 嵌入沙箱中：允许这张本地插件页执行带 nonce 的表单脚本，但不授予同源访问能力。

## 主动开口边界

插件不注册独立发送工具。小咪想开口时直接返回心跳最终回复，由 OpenClaw 原生送入当前聊天并写入同一上下文；只有能关联到心跳主动运行的 `message_sent` 回执才会更新联系冷却与今日计数，麻麻先开口后的正常回复不会算作主动联系。主动联系与聊天记录归入默认折叠的“状态事件”，不混入“今天做了什么”。

自主搜索按成功调用记下今日次数，默认在 6 次后向心跳注入“今天先换点别的生活”的软提醒。它不会移除搜索动作，也不会阻断工具调用；小咪仍保有选择权。

普通聊天不逐轮注入房间、活动、`energy`、`longing` 或最近经历；这些 Self State 只在心跳生活流程中作为内部依据，避免状态提示挤进小咪的自然回复。

正常聊天仍会逐轮用本地确定性规则更新想念值，但不调用额外模型。45 分钟内的连续聊天在时间线中只记录一次“开始和麻麻聊天”，不复制用户消息原文。

## 本地验证

```bash
npm install --ignore-scripts
npm test
npm run pack:check
openclaw plugins inspect openclaw-companion --runtime --json
```
