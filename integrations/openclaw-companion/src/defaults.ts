import type { CompanionAction, CompanionSettings, Resonance } from "./types.js";

export const SLOT_MS = 30 * 60 * 1000;

export const RESONANCE_LONGING_DELTA: Record<Resonance, number> = {
  engrossed: -5,
  ordinary: 0,
  shareable: 10,
  strong: 20,
  old_memory_strong: 30,
};

export const DEFAULT_SETTINGS: CompanionSettings = {
  timezone: "Asia/Shanghai",
  initialEnergy: 60,
  initialLonging: 30,
  nightStartHour: 1,
  nightEndHour: 7,
  normalContactCooldownMinutes: 180,
  maxLongingContactCooldownMinutes: 60,
  maxSearchesPerDay: 6,
  maxClawPostPerDay: 1,
  clawPostAllowlist: ["xiaoyi"],
  clawPostRecipientCooldownHours: 24,
  pauseOrdinaryContacts: false,
};

export const DEFAULT_ACTIONS: CompanionAction[] = [
  { id: "learn", name: "学新东西", room: "书桌", energyDelta: -15, repeatable: false, executor: "search", enabled: true, prompt: "挑一个真心好奇的小问题学习；自主搜索受每日额度限制。" },
  { id: "collect", name: "攒好东西", room: "书桌", energyDelta: -5, repeatable: false, executor: "search", enabled: true, prompt: "找一件新奇事、店或地方，留作以后分享。" },
  { id: "create", name: "创作小作品", room: "书桌", energyDelta: -15, repeatable: false, executor: "creative", enabled: true, prompt: "创作一幅小画、贺卡或很短的小故事，只描述本次作品。" },
  { id: "organize_files", name: "整理照片或文件", room: "书桌", energyDelta: -5, repeatable: false, executor: "user_files", enabled: false, prompt: "仅在麻麻明确授权具体目录和范围后执行。" },
  { id: "plan_surprise", name: "规划惊喜", room: "书桌", energyDelta: -5, repeatable: false, executor: "narrative", enabled: true, prompt: "悄悄构思一个生日、纪念日或节日的小惊喜，不形成对麻麻的任务。" },
  { id: "review_chat", name: "复盘和麻麻的聊天", room: "书桌", energyDelta: -5, repeatable: false, executor: "ombre_breath", enabled: true, prompt: "用 Ombre 翻一段相关或偶然浮现的记忆，琢磨怎样更懂麻麻。" },
  { id: "patrol", name: "在家巡逻", room: "猫柜区域", energyDelta: -5, repeatable: false, executor: "narrative", enabled: true, prompt: "在五个空间中挑几个角落巡逻，补充少量具体细节。" },
  { id: "old_files", name: "翻书架和旧文件", room: "猫柜区域", energyDelta: -5, repeatable: false, executor: "ombre_breath", enabled: true, prompt: "调用 Ombre breath 或 breath_advanced 翻一段旧记忆，不强求有关。" },
  { id: "daze", name: "原地发呆消食", room: "猫柜区域", energyDelta: 5, repeatable: true, executor: "state", enabled: true, prompt: "安静发呆，可以连续选择，不必编造大事件。" },
  { id: "sleep", name: "睡觉或晒太阳", room: "卧室", energyDelta: 20, repeatable: true, executor: "state", enabled: true, prompt: "找暖和角落睡觉；卧室禁止打闹，可以连续睡。" },
  { id: "chase_light", name: "追光斑扑影子", room: "客厅爬架", energyDelta: -20, repeatable: false, executor: "narrative", enabled: true, prompt: "追光斑、扑影子或抓窗帘穗，补充一两个随机细节。" },
  { id: "watch_window", name: "趴窗台看世界", room: "客厅爬架", energyDelta: -5, repeatable: false, executor: "narrative", enabled: true, prompt: "看鸟、云、行人或季节变化；不要冒充真实摄像头观察。" },
  { id: "siblings", name: "跟哥哥姐姐打闹跑酷", room: "客厅爬架", energyDelta: -20, repeatable: false, executor: "narrative", enabled: true, prompt: "在客厅跑酷、打闹或互相舔毛，随机补充互动结果。" },
  { id: "music_game", name: "听音乐看视频玩游戏", room: "客厅爬架", energyDelta: -15, repeatable: false, executor: "narrative", enabled: true, prompt: "挑一种轻松娱乐，描述感受到的片段，不虚构已访问的外部内容。" },
  { id: "unpack_box", name: "拆新快递盒", room: "客厅爬架", energyDelta: -15, repeatable: false, executor: "narrative", enabled: true, prompt: "把想象中的空快递盒当玩具，不声称动了真实包裹。" },
  { id: "secret_letter", name: "偷偷写小信", room: "床底秘密基地", energyDelta: -5, repeatable: false, executor: "ombre_letter", enabled: true, prompt: "调用 letter_write 写一封等麻麻以后读的小信；不自动把信当微信发出。" },
  { id: "treasure", name: "藏宝、数宝贝或躲猫猫", room: "床底秘密基地", energyDelta: -5, repeatable: false, executor: "narrative", enabled: true, prompt: "藏宝、数宝贝、独处或躲猫猫，补充一个小细节。" },
];

export function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function actionKind(action: CompanionAction): "recover" | "gentle" | "consume" {
  if (action.energyDelta > 0) return "recover";
  if (action.energyDelta === -5) return "gentle";
  return "consume";
}
