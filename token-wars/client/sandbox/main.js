/**
 * 浏览器 Agent 沙盒（静态演示站 /sandbox）
 *
 * 让 AI 爱好者零安装写一个 decide(state) 策略，直接在浏览器里和竞技场同款
 * BuiltinBrain 对打。规则全部复用服务端实现：
 *   - 协议校验：server/game/BotProtocol.validateActionMessage
 *   - 动作执行：server/game/agentActionRules.executeAgentAction
 *   - 对手：server/game/BuiltinBrain
 *   - 地图：shared/arenaMaps
 * 另外按线上 parity 计数：500ms 决策截止、连续 3 次超时判负、单场 >10 次
 * 违规判负、120 秒平局。策略代码只在本机执行，不上传。
 */

'use strict';

const { AIAgent } = require('../../server/models/AIAgent');
const BuiltinBrain = require('../../server/game/BuiltinBrain');
const { executeAgentAction } = require('../../server/game/agentActionRules');
const { validateActionMessage } = require('../../server/game/BotProtocol');
const { simulateMatches, simulateMatchesBetween, simulateMatchesBetweenBalanced, simulateDuel, applySimRules } = require('../../server/game/agentSimulator');
const { AI_MAPS } = require('../../shared/arenaMaps');
const {
  LADDER, LADDER_STORAGE_KEY, tierById, isTierUnlocked, nextTier,
} = require('../../shared/gatekeeperLadder');
const { STRATEGIES, BALANCED, TURTLE } = require('../../shared/strategyCatalog');
const { buildBadge } = require('../../shared/botBadge');
const { combinePair, summarizeCompare } = require('../../shared/botCompare');
const { buildCompareShareUrl, isCompareShare } = require('../../shared/compareShare');
const { buildDuelShareUrl, isDuelShare, buildChallengeShareUrl, isChallengeShare } = require('../../shared/duelShare');
const { buildShareTargets, buildEmbedCode, buildChallengeBadge } = require('../../shared/shareKit');
const { readDraft, writeDraft } = require('../../shared/sandboxDraft');
const { readRuns, saveRuns, recordRun, removeRun } = require('../../shared/sandboxRuns');
const { renderAgentSource, renderPythonAgentSource } = require('../../shared/agentTemplate');
const { encodePolicy, decodePolicy } = require('../../shared/policyLink');

const TICK_MS = 50;
const MATCH_MAX_MS = 120000;
const DECISION_DEADLINE_MS = 500;
const TIMEOUT_LIMIT = 3;
const VIOLATION_LIMIT = 10;
const CELL = 24;
const MAP = AI_MAPS.DATA_MINE;
const MAP_LIST = Object.values(AI_MAPS);
const { dailyInfo } = require('../../shared/dailyChallenge');
const DAILY_RULE_KEYS = ['maxMs', 'hp', 'youHp', 'enemyShield', 'enemyAtkMult'];

function dailyRules(mutator) {
  const rules = {};
  for (const key of DAILY_RULE_KEYS) {
    if (mutator[key] !== undefined) rules[key] = mutator[key];
  }
  return rules;
}
let selectedMap = MAP;
const mapNameOf = (m) => (lang === 'zh' ? m.name : (m.nameEn || m.id));
const mapLabel = () => mapNameOf(selectedMap);
const PROTOCOL_VERSION = 1;

// 策略图鉴（shared/strategyCatalog.js）同时供预设下拉与静态站「策略图鉴」页使用
const SAMPLE_BALANCED = BALANCED;
const SAMPLE_TURTLE = TURTLE;
const PRESETS = STRATEGIES.map((s) => ({
  id: s.id, label: s.name, labelZh: s.nameZh, code: s.code,
}));

// --- 文案（英文为默认，中文用于 ?lang=zh / 浏览器语言 / 手动切换） -------------

const I18N = {
  en: {
    subtitle: 'Write <code>decide(state)</code>, fight the arena\'s built-in AI — locally, in this tab.',
    banner: `Real rules: protocol validation, cooldowns, shield drain and damage rolls come from the same
      modules the server uses. Parity limits apply too — 500&nbsp;ms decision deadline,
      3 consecutive timeouts or &gt;10 invalid actions = loss, 120&nbsp;s draw.
      Your code never leaves the browser. <a href="./play.html">Prefer to play yourself? →</a>`,
    liveMatch: 'Live match',
    yourAgent: 'YOUR AGENT',
    yourPolicy: 'Your policy',
    presetAria: 'preset',
    mapLabel: 'Simulate / Duel map',
    ladderTitle: 'Gatekeeper ladder',
    ladderHint: 'Beat a tier to unlock the next one — progress stays in this browser.',
    ladderLocked: 'Clear the previous tier first.',
    ladderAllCleared: 'All five tiers cleared — try Simulate all 5 maps, then export your bot.',
    editorAria: 'agent code',
    draftDefault: 'Draft autosaves in this browser.',
    draftSaving: 'Saving draft locally…',
    draftSaved: 'Draft saved locally · code stays in this browser.',
    draftRestored: 'Local draft restored — pick up where you left off.',
    draftFailed: 'Local draft unavailable (storage blocked or full).',
    historyTitle: 'Benchmark history',
    historyNote: 'Every Simulate 50 run saves a local version with its code, map and score. Restore or share it, or duel your current code against any saved version — the latest 12 runs stay in this browser.',
    historyEmpty: 'No saved runs yet — click Simulate 50 to record your first version.',
    historyBest: 'BEST',
    historyClear: 'Clear history',
    historyClearConfirm: 'Delete all saved benchmark versions in this browser?',
    historyDeleteConfirm: 'Delete this benchmark version?',
    historyRestore: 'Restore',
    historyShare: 'Share version',
    historyDuel: 'Duel current',
    historyDelete: 'Delete',
    historySaved: 'Benchmark saved to local history.',
    historySaveFailed: 'Benchmark history unavailable (storage blocked or full).',
    historyRestored: 'Version restored — code and map are back in the editor.',
    historyDeleted: 'Benchmark version deleted.',
    historyCleared: 'Benchmark history cleared.',
    historyDeleteFailed: 'Could not update local history (storage unavailable).',
    historyShared: 'Version link copied — it opens this code and map.',
    historyCopyPrompt: 'Copy this version link',
    run: 'Run (Ctrl+Enter)',
    stop: 'Stop',
    reset: 'Reset',
    share: 'Copy share link',
    shareKitOpen: 'Share / invite',
    skTitle: 'Share & invite AI builders',
    skSub: 'Your challenge link shares only the bot in your editor. Friends open it, keep their own policy, and auto-play 50 spawn-balanced matches against you — then post the result to X, Reddit, HN or Discord.',
    skLinkLabel: 'One-way challenge link',
    skCopy: 'Copy link',
    skDiscord: 'Copy Discord post',
    skEmbedLabel: 'Embed this challenge (blog / forum)',
    skCopyEmbed: 'Copy embed code',
    skBadgeLabel: 'README badge',
    skCopyBadge: 'Copy badge markdown',
    skCopiedLink: 'Challenge link copied — paste it anywhere.',
    skCopiedDiscord: 'Discord post copied — paste it into Discord.',
    skCopiedEmbed: 'Embed code copied — paste it into your blog or forum HTML.',
    skCopiedBadge: 'Badge markdown copied — paste it into your README.',
    skCopyPrompt: 'Copy this text',
    shareToSocial: 'Share result to X / Reddit / HN',
    skLinkLabelDuel: 'Duel replay link (opens the same 50 matches)',
    skEmbedLabelDuel: 'Embed this duel replay (blog / forum)',
    download: 'Download Node bot',
    downloadPy: 'Download Python bot',
    simulate: 'Simulate 50',
    simAll: 'Simulate all 5 maps',
    simulatingAll: 'Simulating all 5 maps (20 matches each)…',
    shareImage: 'Share image',
    copyBadge: 'Copy badge',
    badgeCopied: 'Badge markdown copied — paste it into your README.',
    copyBadgePrompt: 'Copy this badge markdown',
    compare: 'Compare vs 5 bots',
    comparing: 'Playing 100 matches against the five reference bots…',
    copyCompareResult: 'Copy comparison',
    compareCopied: 'Comparison copied — post it, then challenge friends with the link.',
    copyComparePrompt: 'Copy this comparison',
    shareCompareImage: 'Share comparison image',
    compareCardTitle: 'REFERENCE SHOWDOWN',
    compareCardTagline: '100 matches · five reference bots · one decide(state)',
    compareCardBeaten: 'REFERENCE BOTS BEATEN',
    shareDuelImage: 'Share duel card',
    duelCardTitle: 'BOT DUEL',
    duelWin: 'YOU WIN THE DUEL',
    duelLoss: 'OPPONENT WINS',
    duelDraw: 'DUEL DRAW',
    duelYou: 'Your policy',
    duelThem: "Friend's policy",
    duelCardTagline: 'decide(state) vs decide(state) — offline, in one tab',
    watchDuel: 'Watch one duel',
    replayPlay: 'Play',
    replayPause: 'Pause',
    dailyRun: 'Daily challenge',
    dailyRunning: "Running today's challenge (50 matches)…",
    cardSaved: 'Card saved — post it anywhere.',
    cardShared: 'Card shared.',
    benchTitle: 'BOT BENCHMARK',
    benchTagline: 'decide(state) — the same protocol as the live arena',
    benchWin: 'win rate',
    benchYou: 'Your bot',
    benchBase: 'Balanced preset',
    llmPrompt: 'Copy LLM prompt',
    llmCopied: 'Prompt copied — paste it into ChatGPT/Claude, then paste the code back here.',
    fencesStripped: 'Markdown fences removed — the code inside was used.',
    api: `<b>state</b>: <code>{ tick, timeLeftMs, you:{ x,y,hp,maxHp,shield,shieldActive,skills[{id,cooldownRemaining}] }, enemy:{ x,y,hp,maxHp,visible }, map:{ width,height,obstacles } }</code><br>
      <b>return</b>: <code>{type:'move',x,y}</code> · <code>{type:'attack'}</code> ·
      <code>{type:'skill',id:'token_burst'|'dodge_roll'|'shield'}</code> ·
      <code>{type:'shield'}</code> · <code>{type:'idle'}</code><br>
      Note: in a real match the server streams this state at 20&nbsp;Hz and your process has
      500&nbsp;ms per decision; here everything runs synchronously in one tab.
      <b>Copy share link</b> compresses your policy into the URL (nothing is stored);
      <b>Download Node bot</b> gives you a runnable competitor for a real arena;
      <b>Download Python bot</b> ships the same skeleton plus a playable default
      policy (your JS policy is kept as a reference comment);
      <b>Simulate 50</b> runs the same rules headlessly and reports win rate,
      invalid actions, timeouts and decision time — tune the policy, then export.
      <b>Copy LLM prompt</b> copies this whole spec, so you can ask ChatGPT or Claude for a policy and paste the code back.`,
    duelTitle: 'Duel another policy (50 spawn-balanced matches)',
    duelNote: `Paste a friend's share link (<code>#code=…</code> or a duel link) to load
      their policy and duel offline — 25 first spawns each, nothing uploaded. Shared result
      links run the duel automatically. <b>Copy result</b> posts the summary plus that link;
      <b>Copy challenge link</b> shares only your bot, so whoever opens it keeps their own
      policy and auto-plays 50 matches against yours.`,
    duelPlaceholder: 'https://bscbai.github.io/token-wars/sandbox.html#code=…',
    load: 'Load',
    copyDuelLink: 'Copy duel link',
    copyChallengeLink: 'Copy challenge link',
    challengeCopied: 'Challenge link copied — friends open it and their own bot fights yours automatically.',
    challengeLoaded: 'Challenge accepted — your current bot is dueling theirs now.',
    opponentAria: 'opponent code',
    duelRun: 'Duel 50',
    duelAll: 'Duel all 5 maps',
    duelingAll: 'Dueling all 5 maps (20 spawn-balanced matches each)…',
    copyResult: 'Copy result',
    footerPlay: 'Play as a human',
    footerDaily: 'Daily challenge',
    footerMatches: 'Recorded matches',
    footerQuickstart: '5-minute quickstart',
    footerStrategies: 'Strategy lab',
    footerLlms: 'llms.txt (for agents)',
    footerProtocol: 'Bot protocol',
    traceTitle: 'Decision trace',
    traceDownload: 'Download trace JSON',
    traceEmpty: 'Run a match to record decisions.',
    traceDownloaded: 'Trace downloaded — map, policy, result and per-tick HP.',
    resultWin: 'YOUR AGENT WINS',
    resultLoss: 'GATEKEEPER WINS',
    resultDraw: 'DRAW',
    reasonTimeouts: '3 consecutive decision timeouts',
    reasonInvalid: 'more than 10 invalid actions',
    reasonHp: 'hp reached 0',
    reasonBoth: 'both agents died on the same tick',
    reasonLimit: '120 s match limit',
    reasonThrew: 'your decide() threw',
    reasonStopped: 'stopped',
    decideMissing: 'Define a function named decide(state).',
    shareTooLarge: 'Policy too large for a link — use Download instead.',
    shareCopied: 'Share link copied — it opens this policy and runs it.',
    copyLinkPrompt: 'Copy this link',
    downloaded: 'Downloaded token-wars-agent.js — run it with BOT_TOKEN=… node token-wars-agent.js',
    downloadedPy: 'Downloaded token-wars-agent.py — pip install "python-socketio[client]", then BOT_URL=… BOT_TOKEN=… python token-wars-agent.py',
    simulating: 'Simulating 50 matches…',
    decodeFail: 'Could not decode an opponent policy from that link.',
    opponentLoaded: 'Opponent loaded — click "Duel 50".',
    bothLoaded: 'Both policies loaded from the link — click "Duel 50".',
    duelLinkCopied: 'Duel link copied — it opens both policies and runs 50 spawn-balanced matches.',
    copyDuelPrompt: 'Copy this duel link',
    needDuel: 'Run a duel first — then this copies a postable result.',
    dueling: 'Dueling 50 matches…',
    resultCopied: 'Result copied — paste it in Discord, X or a PR.',
    copyResultPrompt: 'Copy this result',
    loadedShare: 'Loaded a shared policy from the link.',
  },
  zh: {
    subtitle: '编写 <code>decide(state)</code>，与竞技场内置 AI 对战——全部在本标签页本地运行。',
    banner: `真实规则：协议校验、冷却、护盾消耗与伤害掷骰都复用服务端同一套模块。
      同样执行 parity 限制——500&nbsp;ms 决策截止、连续 3 次超时或 &gt;10 次非法动作判负、
      120&nbsp;s 平局。你的代码不会离开浏览器。
      <a href="./play.html">想亲自上场？→</a>`,
    liveMatch: '实时对局',
    yourAgent: '你的 AGENT',
    yourPolicy: '你的策略',
    presetAria: '预设策略',
    mapLabel: '模拟 / 对战地图',
    ladderTitle: '守门 AI 阶梯',
    ladderHint: '击败一档才解锁下一档——进度只存在这台浏览器。',
    ladderLocked: '先通过上一档。',
    ladderAllCleared: '五档全部通过——试试「模拟五张地图」，再导出你的 bot。',
    editorAria: 'agent 代码',
    draftDefault: '草稿会自动保存在这台浏览器。',
    draftSaving: '正在本地保存草稿…',
    draftSaved: '草稿已保存在本地 · 代码不会离开浏览器。',
    draftRestored: '已恢复本地草稿——可以从上次停下的地方继续。',
    draftFailed: '本地草稿不可用（存储被禁用或空间已满）。',
    historyTitle: '基准历史',
    historyNote: '每次模拟 50 场都会在本地保存代码、地图和战绩。可以恢复、分享，或让当前代码与任意历史版本直接对战——这台浏览器最多保留最近 12 条。',
    historyEmpty: '还没有历史记录——点「模拟 50 场」保存第一个版本。',
    historyBest: '最佳',
    historyClear: '清空历史',
    historyClearConfirm: '删除这台浏览器里的全部基准版本？',
    historyDeleteConfirm: '删除这条基准版本？',
    historyRestore: '恢复',
    historyShare: '分享版本',
    historyDuel: '与当前版本对战',
    historyDelete: '删除',
    historySaved: '基准已保存到本地历史。',
    historySaveFailed: '基准历史不可用（存储被禁用或空间已满）。',
    historyRestored: '已恢复版本——代码和地图已放回编辑器。',
    historyDeleted: '基准版本已删除。',
    historyCleared: '基准历史已清空。',
    historyDeleteFailed: '无法更新本地历史（存储不可用）。',
    historyShared: '版本链接已复制——打开即可载入这份代码和地图。',
    historyCopyPrompt: '复制此版本链接',
    run: '运行 (Ctrl+Enter)',
    stop: '停止',
    reset: '重置',
    share: '复制分享链接',
    shareKitOpen: '分享 / 邀请',
    skTitle: '分享并邀请 AI 爱好者',
    skSub: '挑战链接只公开编辑器里的 bot。朋友打开后保留自己的策略，自动和你的 bot 打 50 场出生点平衡对战，然后可把战绩发到 X、Reddit、HN 或 Discord。',
    skLinkLabel: '单向挑战链接',
    skCopy: '复制链接',
    skDiscord: '复制 Discord 文案',
    skEmbedLabel: '嵌入挑战（博客 / 论坛）',
    skCopyEmbed: '复制嵌入代码',
    skBadgeLabel: 'README 徽章',
    skCopyBadge: '复制徽章 Markdown',
    skCopiedLink: '挑战链接已复制——随处粘贴即可。',
    skCopiedDiscord: 'Discord 文案已复制——粘贴到 Discord 即可。',
    skCopiedEmbed: '嵌入代码已复制——粘贴到博客或论坛 HTML 中。',
    skCopiedBadge: '徽章 Markdown 已复制——粘贴到 README 即可。',
    skCopyPrompt: '复制这段文本',
    shareToSocial: '分享战绩到 X / Reddit / HN',
    skLinkLabelDuel: '对战回放链接（打开自动复现这 50 场）',
    skEmbedLabelDuel: '嵌入对战回放（博客 / 论坛）',
    download: '下载 Node bot',
    downloadPy: '下载 Python bot',
    simulate: '模拟 50 场',
    simAll: '模拟五张地图',
    simulatingAll: '正在模拟五张地图（各 20 场）…',
    shareImage: '生成基准图',
    copyBadge: '复制徽章',
    badgeCopied: '徽章 Markdown 已复制——粘进你的 README 即可。',
    copyBadgePrompt: '复制此徽章 Markdown',
    compare: '对比五个参考 bot',
    comparing: '正在和五个参考 bot 各打 20 场…',
    copyCompareResult: '复制对比战报',
    compareCopied: '对比战报已复制——发出去，再带链接挑战朋友。',
    copyComparePrompt: '复制此对比战报',
    shareCompareImage: '生成对比战绩图',
    compareCardTitle: '参考 BOT 对决',
    compareCardTagline: '100 场对战 · 五个参考 bot · 一个 decide(state)',
    compareCardBeaten: '击败参考 BOT',
    shareDuelImage: '生成对战图',
    duelCardTitle: 'BOT 对战',
    duelWin: '你赢下对战',
    duelLoss: '对手获胜',
    duelDraw: '对战平局',
    duelYou: '你的策略',
    duelThem: '对方策略',
    duelCardTagline: 'decide(state) vs decide(state) —— 离线单页对战',
    watchDuel: '看一场对战',
    replayPlay: '播放',
    replayPause: '暂停',
    dailyRun: '每日挑战',
    dailyRunning: '正在跑今日挑战（50 场）…',
    cardSaved: '基准图已保存，可直接发帖。',
    cardShared: '基准图已分享。',
    benchTitle: 'BOT 基准',
    benchTagline: 'decide(state) —— 与线上竞技场同一套协议',
    benchWin: '胜率',
    benchYou: '你的策略',
    benchBase: '均衡预设',
    llmPrompt: '复制 LLM 提示词',
    llmCopied: '提示词已复制——粘到 ChatGPT/Claude，再把生成的代码粘回编辑器。',
    fencesStripped: '已自动去掉 Markdown 代码围栏，直接使用其中的代码。',
    api: `<b>state</b>：<code>{ tick, timeLeftMs, you:{ x,y,hp,maxHp,shield,shieldActive,skills[{id,cooldownRemaining}] }, enemy:{ x,y,hp,maxHp,visible }, map:{ width,height,obstacles } }</code><br>
      <b>返回</b>：<code>{type:'move',x,y}</code> · <code>{type:'attack'}</code> ·
      <code>{type:'skill',id:'token_burst'|'dodge_roll'|'shield'}</code> ·
      <code>{type:'shield'}</code> · <code>{type:'idle'}</code><br>
      说明：真实对局中服务端以 20&nbsp;Hz 推送该 state，每个决策限时 500&nbsp;ms；
      这里全部在一个标签页内同步执行。
      <b>复制分享链接</b> 会把策略压缩进 URL（不存储任何内容）；
      <b>下载 Node bot</b> 生成可直接参赛的脚本；
      <b>下载 Python bot</b> 生成同样的连接骨架，并内置一份可直接开打的 Python
      策略（你的 JS 策略会以注释形式保留，方便改写）；
      <b>模拟 50 场</b> 用同一套规则无渲染跑 50 场，报告胜率、非法动作、超时与决策耗时——调好再导出。
      <b>复制 LLM 提示词</b> 会把整套说明复制走，可直接让 ChatGPT / Claude 写策略，再把代码粘回来。`,
    duelTitle: '与其他策略对战（50 场 · 出生点平衡）',
    duelNote: `粘贴朋友的分享链接（<code>#code=…</code> 或对战链接）即可载入对方策略并离线对战——
      双方各 25 次先手出生，不上传任何内容。分享的结果链接会自动开跑。
      <b>复制战绩</b> 生成摘要和该链接；<b>复制挑战链接</b> 只公开你的 bot，
      打开的人保留自己的策略并自动和你的打 50 场。`,
    duelPlaceholder: 'https://bscbai.github.io/token-wars/sandbox.html#code=…',
    load: '载入',
    copyDuelLink: '复制对战链接',
    copyChallengeLink: '复制挑战链接',
    challengeCopied: '挑战链接已复制——朋友打开后会用他自己的 bot 自动和你的打 50 场。',
    challengeLoaded: '已接受挑战——正在用你当前的 bot 和对方打 50 场。',
    opponentAria: '对手代码',
    duelRun: '对战 50 场',
    duelAll: '全地图对战',
    duelingAll: '正在跑 5 张地图（每图 20 场出生点平衡对战）…',
    copyResult: '复制战绩',
    footerPlay: '亲自试玩',
    footerDaily: '每日挑战',
    footerMatches: '录制对局',
    footerQuickstart: '5 分钟上手',
    footerStrategies: '策略图鉴',
    footerLlms: 'llms.txt（给 AI agent）',
    footerProtocol: 'Bot 协议',
    traceTitle: '决策轨迹',
    traceDownload: '下载轨迹 JSON',
    traceEmpty: '跑一场对局后这里会记录决策。',
    traceDownloaded: '轨迹已下载——包含地图、策略、结果与逐 tick 血量。',
    resultWin: '你的 AGENT 获胜',
    resultLoss: 'GATEKEEPER 获胜',
    resultDraw: '平局',
    reasonTimeouts: '连续 3 次决策超时',
    reasonInvalid: '非法动作超过 10 次',
    reasonHp: '血量归零',
    reasonBoth: '双方在同一 tick 阵亡',
    reasonLimit: '达到 120 秒上限',
    reasonThrew: '你的 decide() 抛错',
    reasonStopped: '已停止',
    decideMissing: '请定义名为 decide(state) 的函数。',
    shareTooLarge: '策略太大，无法放入链接——请改用下载。',
    shareCopied: '分享链接已复制——打开即可载入并运行该策略。',
    copyLinkPrompt: '复制此链接',
    downloaded: '已下载 token-wars-agent.js——用 BOT_TOKEN=… node token-wars-agent.js 运行',
    downloadedPy: '已下载 token-wars-agent.py——先 pip install "python-socketio[client]"，再 BOT_URL=… BOT_TOKEN=… python token-wars-agent.py',
    simulating: '正在模拟 50 场…',
    decodeFail: '无法从该链接解析出对手策略。',
    opponentLoaded: '对手已载入——点击“对战 50 场”。',
    bothLoaded: '已从链接载入双方策略——点击“对战 50 场”。',
    duelLinkCopied: '对战链接已复制——打开即载入双方并自动跑 50 场出生点平衡对战。',
    copyDuelPrompt: '复制此对战链接',
    needDuel: '先跑一场对战，再复制战绩。',
    dueling: '正在对战 50 场…',
    resultCopied: '战绩已复制——可粘贴到 Discord、X 或 PR。',
    copyResultPrompt: '复制此战绩',
    loadedShare: '已从链接载入分享的策略。',
  },
};

const FMT = {
  en: {
    compileError: (m) => `Compile error: ${m}`,
    decideThrew: (m) => `decide() threw: ${m}`,
    timeoutAction: (ms) => `idle(timeout ${Math.round(ms)}ms)`,
    simResult: (o, map) => `${o.matches} matches: ${o.wins}W / ${o.losses}L / ${o.draws}D`
      + ` (${o.winRate}% win) · avg ${o.avgTicks} ticks`
      + ` · invalid ${o.invalid} · timeouts ${o.timeouts}`
      + ` · decision avg ${o.avgDecisionMs}ms / max ${o.maxDecisionMs}ms`
      + ` · map ${map} · ${o.wallMs}ms wall`,
    simBaseline: (o) => ` · balanced preset ${o.winRate}% win for reference`,
    historyMeta: (o, map) => `${map} · ${o.wins}W / ${o.losses}L / ${o.draws}D · invalid ${o.invalid} · timeouts ${o.timeouts}`,
    invalidBreakdown: (list) => `\ninvalid reasons: ${list}`,
    invalidLive: (hint, n) => `Invalid action #${n}: ${hint}`,
    ladderStart: (name) => `Ladder · ${name} — beat the gatekeeper to unlock the next tier.`,
    ladderWin: (won, next) => `Cleared “${won}” — next up: ${next}.`,
    compareHeader: (map) => `Your policy vs the 5 reference bots (20 matches each · ${map}):`,
    compareRow: (name, rate, wins, losses, draws) => ` · ${name}: ${rate}% (${wins}W-${losses}L${draws ? `-${draws}D` : ''})`,
    compareSummary: (beaten, total, hardest) => `Beat ${beaten}/${total} reference bots${hardest ? ` · hardest: ${hardest}` : ''}.`,
    compareFailed: (m) => `Compare failed: ${m}`,
    comparePost: (map, rows, summary, hardest, url) => `Token Wars bot benchmark — ${map}, 100 matches:\n`
      + rows.map((r) => f('compareRow', r.name, r.rate, r.aWins, r.bWins, r.draws)).join('\n') + '\n'
      + f('compareSummary', summary.beaten, summary.total, hardest)
      + (url ? `\nChallenge my policy: ${url}` : ''),
    compareCardSub: (map) => `100 matches · ${map}`,
    compareCardHardest: (name) => `Hardest: ${name}`,
    simAllHeader: (t) => `${t.matches} matches vs the gatekeeper (20 per map):`
      + ` ${t.wins}W / ${t.losses}L / ${t.draws}D`,
    simAllRow: (map, o) => ` · ${map}: ${o.wins}W / ${o.losses}L (${o.winRate}%)`,
    dailyPrefix: (n, map, mut) => `Daily #${n} · ${map} · ${mut}`,
    duelCardSub: (n, map) => `${n} spawn-balanced matches · ${map}`,
    duelCardRecord: (o) => `you ${o.aWins}W · them ${o.bWins}W · ${o.draws}D`,
    skDuelLine: (o) => `closed a 50-match spawn-balanced duel at ${o.aWins}W ${o.bWins}L ${o.draws}D`,
    skCompareLine: (beaten, total, avg) => `beat ${beaten} of ${total} reference bots with a ${avg}% average win rate across 100 matches`,
    duelCardStats: (o) => `avg ${o.avgTicks} ticks · invalid ${o.aInvalid} vs ${o.bInvalid}`
      + ` · timeouts ${o.aTimeouts} vs ${o.bTimeouts}`,
    replayTick: (t, n, a, b) => `tick ${t}/${n} · HP ${a} : ${b}`,
    benchSubSingle: (n, map) => `${n} matches vs the Gatekeeper · ${map}`,
    benchSubAll: (n) => `${n} matches vs the Gatekeeper · all 5 maps`,
    benchRecord: (o) => `${o.wins}W–${o.losses}L–${o.draws}D`,
    benchStats: (o) => `invalid ${o.invalid} · timeouts ${o.timeouts}`
      + ` · avg ${o.avgTicks} ticks · ${o.avgDecisionMs}ms / decision`,
    simFailed: (m) => `Simulation failed: ${m}`,
    duelResult: (o, map) => `Duel ${o.matches}: you ${o.aWins}W / them ${o.bWins}W / ${o.draws}D`
      + ` (${o.winRateA}% vs ${o.winRateB}%) · avg ${o.avgTicks} ticks`
      + ` · your invalid ${o.aInvalid} / timeouts ${o.aTimeouts}`
      + ` · their invalid ${o.bInvalid} / timeouts ${o.bTimeouts}`
      + ` · spawns ${o.spawnSplit.aFirst}/${o.spawnSplit.bFirst}`
      + ` · map ${map} · ${o.wallMs}ms`,
    duelFailed: (m) => `Duel failed: ${m}`,
    duelPost: (o, url, map) => `Token Wars duel — 50 spawn-balanced matches, my decide(state) vs a friend's:`
      + ` you ${o.aWins}W / them ${o.bWins}W / ${o.draws}D`
      + ` (${o.winRateA}% vs ${o.winRateB}%), avg ${o.avgTicks} ticks on ${map}.`
      + (url ? ` Beat it: ${url}` : ''),
    duelAllStats: (o) => `${o.aWins}W / ${o.bWins}W / ${o.draws}D · ${o.winRateA}%`,
    duelAllSummary: (o) => `${o.matches} matches: you ${o.aWins}W / them ${o.bWins}W / ${o.draws}D`
      + ` (${o.winRateA}% vs ${o.winRateB}%) · ${o.wallMs}ms`,
    duelAllFailed: (m) => `All-map duel failed: ${m}`,
    stats: (o) => `tick ${o.tick} · decisions ${o.decisions} · invalid ${o.invalid}`
      + ` · timeouts ${o.timeouts} · avg ${o.avg}ms (max ${o.max}ms)`,
    lastAction: (label) => `last action: ${label}`,
    shield: (n) => `SHIELD ${n}`,
    traceSummary: (o) => `${o.ticks} ticks · invalid ${o.invalid} · timeouts ${o.timeouts}`,
  },
  zh: {
    compileError: (m) => `编译错误：${m}`,
    decideThrew: (m) => `decide() 抛错：${m}`,
    timeoutAction: (ms) => `idle(超时 ${Math.round(ms)}ms)`,
    simResult: (o, map) => `${o.matches} 场：${o.wins}胜 / ${o.losses}负 / ${o.draws}平`
      + `（胜率 ${o.winRate}%）· 平均 ${o.avgTicks} tick`
      + ` · 非法 ${o.invalid} · 超时 ${o.timeouts}`
      + ` · 决策 平均 ${o.avgDecisionMs}ms / 最大 ${o.maxDecisionMs}ms`
      + ` · 地图 ${map} · 总耗时 ${o.wallMs}ms`,
    simBaseline: (o) => ` · 参考：均衡预设胜率 ${o.winRate}%`,
    historyMeta: (o, map) => `${map} · ${o.wins}胜 / ${o.losses}负 / ${o.draws}平 · 非法 ${o.invalid} · 超时 ${o.timeouts}`,
    invalidBreakdown: (list) => `\n非法原因：${list}`,
    invalidLive: (hint, n) => `第 ${n} 次非法动作：${hint}`,
    ladderStart: (name) => `阶梯 · ${name}——打赢守门 AI 解锁下一档。`,
    ladderWin: (won, next) => `已通过「${won}」，下一档：${next}。`,
    compareHeader: (map) => `你的策略 vs 五个参考 bot（每组 20 场 · ${map}）：`,
    compareRow: (name, rate, wins, losses, draws) => ` · ${name}：${rate}%（${wins}胜 ${losses}负${draws ? ` ${draws}平` : ''}）`,
    compareSummary: (beaten, total, hardest) => `赢过 ${beaten}/${total} 个参考 bot${hardest ? ` · 最难打：${hardest}` : ''}。`,
    compareFailed: (m) => `对比失败：${m}`,
    comparePost: (map, rows, summary, hardest, url) => `Token Wars bot 基准——${map}，100 场对战：\n`
      + rows.map((r) => f('compareRow', r.name, r.rate, r.aWins, r.bWins, r.draws)).join('\n') + '\n'
      + f('compareSummary', summary.beaten, summary.total, hardest)
      + (url ? `\n挑战我的策略：${url}` : ''),
    compareCardSub: (map) => `100 场对战 · ${map}`,
    compareCardHardest: (name) => `最难打：${name}`,
    simAllHeader: (t) => `${t.matches} 场对守门 AI（每图 20 场）：`
      + `${t.wins}胜 / ${t.losses}负 / ${t.draws}平`,
    simAllRow: (map, o) => ` · ${map}：${o.wins}胜 ${o.losses}负（${o.winRate}%）`,
    dailyPrefix: (n, map, mut) => `每日挑战 #${n} · ${map} · ${mut}`,
    duelCardSub: (n, map) => `${n} 场出生点平衡对战 · ${map}`,
    duelCardRecord: (o) => `你 ${o.aWins}胜 · 对方 ${o.bWins}胜 · ${o.draws}平`,
    skDuelLine: (o) => `以 ${o.aWins} 胜 ${o.bWins} 负 ${o.draws} 平打完 50 场出生点平衡对战`,
    skCompareLine: (beaten, total, avg) => `在百场基准里击败 ${beaten}/${total} 个参考 bot，平均胜率 ${avg}%`,
    duelCardStats: (o) => `平均 ${o.avgTicks} tick · 非法 ${o.aInvalid} vs ${o.bInvalid}`
      + ` · 超时 ${o.aTimeouts} vs ${o.bTimeouts}`,
    replayTick: (t, n, a, b) => `tick ${t}/${n} · 血量 ${a} : ${b}`,
    benchSubSingle: (n, map) => `对守门 AI ${n} 场 · ${map}`,
    benchSubAll: (n) => `对守门 AI ${n} 场 · 五张地图`,
    benchRecord: (o) => `${o.wins}胜 ${o.losses}负 ${o.draws}平`,
    benchStats: (o) => `非法 ${o.invalid} · 超时 ${o.timeouts}`
      + ` · 平均 ${o.avgTicks} tick · 决策 ${o.avgDecisionMs}ms`,
    simFailed: (m) => `模拟失败：${m}`,
    duelResult: (o, map) => `对战 ${o.matches} 场：你 ${o.aWins}胜 / 对方 ${o.bWins}胜 / ${o.draws}平`
      + `（${o.winRateA}% vs ${o.winRateB}%）· 平均 ${o.avgTicks} tick`
      + ` · 你 非法 ${o.aInvalid} / 超时 ${o.aTimeouts}`
      + ` · 对方 非法 ${o.bInvalid} / 超时 ${o.bTimeouts}`
      + ` · 先手 ${o.spawnSplit.aFirst}/${o.spawnSplit.bFirst}`
      + ` · 地图 ${map} · 总耗时 ${o.wallMs}ms`,
    duelFailed: (m) => `对战失败：${m}`,
    duelPost: (o, url, map) => `Token Wars 对战——50 场出生点平衡对战，我的 decide(state) vs 朋友的：`
      + ` 我 ${o.aWins}胜 / 对方 ${o.bWins}胜 / ${o.draws}平`
      + `（${o.winRateA}% vs ${o.winRateB}%），${map}，平均 ${o.avgTicks} tick。`
      + (url ? ` 来挑战：${url}` : ''),
    duelAllStats: (o) => `${o.aWins}胜 / ${o.bWins}胜 / ${o.draws}平 · ${o.winRateA}%`,
    duelAllSummary: (o) => `${o.matches} 场：你 ${o.aWins}胜 / 对方 ${o.bWins}胜 / ${o.draws}平`
      + `（${o.winRateA}% vs ${o.winRateB}%）· 总耗时 ${o.wallMs}ms`,
    duelAllFailed: (m) => `全地图对战失败：${m}`,
    stats: (o) => `tick ${o.tick} · 决策 ${o.decisions} · 非法 ${o.invalid}`
      + ` · 超时 ${o.timeouts} · 平均 ${o.avg}ms（最大 ${o.max}ms）`,
    lastAction: (label) => `最近动作：${label}`,
    shield: (n) => `护盾 ${n}`,
    traceSummary: (o) => `${o.ticks} tick · 非法 ${o.invalid} · 超时 ${o.timeouts}`,
  },
};

function initialLang() {
  const q = new URLSearchParams(location.search).get('lang');
  if (q === 'zh' || q === 'en') return q;
  try {
    const stored = localStorage.getItem('tw-sandbox-lang');
    if (stored === 'zh' || stored === 'en') return stored;
  } catch { /* 隐私模式忽略 */ }
  return (navigator.language || 'en').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

let lang = initialLang();
const t = (key) => (I18N[lang] && I18N[lang][key]) || I18N.en[key] || key;
const f = (key, ...args) => {
  const table = FMT[lang] || FMT.en;
  return (table[key] || FMT.en[key])(...args);
};

// 非法动作原因 → 人话（沙盒里最常见的排查问题就是「为什么我的动作被判非法」）
const INVALID_HINTS = {
  en: {
    invalid_action_type: 'unknown action type — return move / attack / skill / shield / idle',
    invalid_coordinates: 'move target is not an integer or is outside the map',
    invalid_skill: 'unknown skill id — use token_burst / dodge_roll / shield',
    invalid_envelope: 'malformed action message',
    invalid_tokens_used: 'tokensUsed must be a non-negative integer',
    out_of_range: 'attack/skill used while Manhattan distance > 2',
    cooldown: 'skill is still on cooldown',
    invalid_move: 'move is not one orthogonal cell or the cell is blocked',
    shield_active: 'shield is already up',
    invalid_action: 'action not supported by the rules',
  },
  zh: {
    invalid_action_type: '未知动作类型——只能是 move / attack / skill / shield / idle',
    invalid_coordinates: '移动目标不是整数或超出地图范围',
    invalid_skill: '未知技能 id——只能是 token_burst / dodge_roll / shield',
    invalid_envelope: '动作消息格式不对',
    invalid_tokens_used: 'tokensUsed 必须是非负整数',
    out_of_range: '距离大于 2 时用了攻击/技能',
    cooldown: '技能还在冷却中',
    invalid_move: '移动不是相邻一格，或目标格被阻挡',
    shield_active: '护盾已经开着',
    invalid_action: '规则不支持该动作',
  },
};

function hintFor(code) {
  const table = INVALID_HINTS[lang] || INVALID_HINTS.en;
  return table[code] || code;
}

/** 从 executeAgentAction 的 `idle(out_of_range)` 标签里取出原因码 */
function reasonFromLabel(label) {
  const m = /idle\(([^)]+)\)/.exec(label || '');
  return m ? m[1] : 'invalid_action';
}

/** 把 { code: count } 拼成「人话 ×次数」，最多 3 条 */
function reasonsToList(reasons) {
  return Object.entries(reasons || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([code, n]) => `${hintFor(code)} ×${n}`)
    .join(' · ');
}

function invalidBreakdownText(result) {
  const list = reasonsToList(result && result.invalidReasons);
  return list ? f('invalidBreakdown', list) : '';
}

// 给 LLM 的提示词：把 state/动作/规则一次说清，生成结果可直接粘回编辑器
const LLM_PROMPTS = {
  en: `You are writing a competitive bot for Token Wars, a real-time 1v1 grid arena.

Output one JavaScript function and nothing else:

function decide(state) {
  // return exactly one action object
}

state fields:
- tick, timeLeftMs
- you:   { x, y, hp, maxHp, shield, shieldActive, skills: [{ id, cooldownRemaining }] }
- enemy: { x, y, hp, maxHp, visible }
- map:   { width, height, obstacles: [[x, y], ...] }

Return exactly one of:
- { type: 'move', x, y }  one orthogonal step, inside the map and not into an obstacle
- { type: 'attack' }  basic attack, only when Manhattan distance to the enemy is <= 2
- { type: 'skill', id: 'token_burst' }  burst, distance <= 2
- { type: 'skill', id: 'dodge_roll' }  dash up to 3 tiles toward the enemy
- { type: 'shield' }  absorb 20 damage (skill id 'shield' also works)
- { type: 'idle' }

Rules: 120 s match, 500 ms per decision, 3 consecutive timeouts or more than 10 invalid actions lose the match.
Read cooldownRemaining from state instead of hardcoding cooldowns. Keep decide() deterministic and side-effect free.

Strategy hints: hold distance 2 when attacking, burst whenever ready, shield before trading when hp is low,
dash to close gaps, and walk around obstacles.

Return only the function in a single code block.`,
  zh: `你在为一个实时 1v1 格子竞技游戏 Token Wars 写 bot。

只输出一个 JavaScript 函数，不要解释：

function decide(state) {
  // 返回一个动作对象
}

state 字段：
- tick, timeLeftMs
- you:   { x, y, hp, maxHp, shield, shieldActive, skills: [{ id, cooldownRemaining }] }
- enemy: { x, y, hp, maxHp, visible }
- map:   { width, height, obstacles: [[x, y], ...] }

返回且只返回一种：
- { type: 'move', x, y }  向相邻格移动一步，不能越界或进入障碍
- { type: 'attack' }  普攻，仅当与敌人的曼哈顿距离 <= 2
- { type: 'skill', id: 'token_burst' }  爆发，距离 <= 2
- { type: 'skill', id: 'dodge_roll' }  向敌人冲刺最多 3 格
- { type: 'shield' }  护盾吸收 20 点伤害（技能 id 'shield' 亦可）
- { type: 'idle' }

规则：单场 120 秒，每次决策限时 500ms；连续 3 次超时或累计超过 10 次非法动作判负。
冷却一律读 state 里的 cooldownRemaining，不要写死数值。decide() 必须确定性、无副作用。

策略建议：进攻时保持距离 2；爆发一好就用；血量低时先举盾再换血；用冲刺拉近距离；绕开障碍。

只返回单个代码块中的函数。`,
};
const llmPromptText = () => LLM_PROMPTS[lang] || LLM_PROMPTS.en;

const brain = new BuiltinBrain();
const ui = {};
let you = null;
let enemy = null;
let policy = null;
let timer = null;
let running = false;
let ended = false;
let elapsed = 0;
let tick = 0;
let stats = null;
let lastAction = '-';
let lastError = '';
let lastDuel = null;
let lastDuelMeta = null; // { mapId, mapName }，对战图用
let lastMulti = null;
let lastSim = null; // Simulate 50 / 五图结果，用于生成基准图
let lastCompare = null; // { code, map, rows, summary }，对比战报与分享图用
let duelReplay = null; // { frames, idx, timer, map, out }，「看一场对战」逐帧回放
let lastResult = null;
let lastReasonKey = null;
let trace = [];
let liveInvalidReasons = {}; // 单场对局里的非法动作原因计数（展示用）
let ladderTier = null; // 正在挑战的阶梯档位（null = 自由对局）
let ladderCleared = loadLadderCleared();
let draftTimer = null;
let draftStatusKey = 'draftDefault';
let historyRuns = [];
let historyStatusKey = '';

function tierName(tier) {
  return lang === 'zh' ? tier.nameZh : tier.name;
}

function loadLadderCleared() {
  try {
    const raw = JSON.parse(localStorage.getItem(LADDER_STORAGE_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((id) => tierById(id)) : [];
  } catch {
    return [];
  }
}

function saveLadderCleared() {
  try { localStorage.setItem(LADDER_STORAGE_KEY, JSON.stringify(ladderCleared)); } catch { /* 隐私模式忽略 */ }
}

function renderDraftStatus() {
  if (ui.draftStatus) ui.draftStatus.textContent = t(draftStatusKey);
}

function saveDraftNow() {
  if (!ui.editor) return;
  clearTimeout(draftTimer);
  draftTimer = null;
  try {
    const ok = writeDraft(localStorage, { code: ui.editor.value, mapId: selectedMap.id }, MAP_LIST.map((m) => m.id));
    draftStatusKey = ok ? 'draftSaved' : 'draftFailed';
  } catch {
    draftStatusKey = 'draftFailed';
  }
  renderDraftStatus();
}

function scheduleDraftSave() {
  draftStatusKey = 'draftSaving';
  renderDraftStatus();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 350);
}

function restoreDraft() {
  try {
    return readDraft(localStorage, MAP_LIST.map((m) => m.id));
  } catch {
    return null;
  }
}

function loadHistory() {
  try {
    historyRuns = readRuns(localStorage, MAP_LIST.map((m) => m.id));
  } catch {
    historyRuns = [];
    historyStatusKey = 'historySaveFailed';
  }
  renderHistory();
}

function setHistoryStatus(key) {
  historyStatusKey = key;
  renderHistoryStatus();
}

function renderHistoryStatus() {
  if (ui.historyStatus) ui.historyStatus.textContent = historyStatusKey ? t(historyStatusKey) : '';
}

function renderHistory() {
  if (!ui.historyList) return;
  ui.historyList.innerHTML = '';
  ui.historyClear.disabled = historyRuns.length === 0;
  renderHistoryStatus();
  if (!historyRuns.length) {
    const empty = document.createElement('p');
    empty.className = 'history-note';
    empty.textContent = t('historyEmpty');
    ui.historyList.appendChild(empty);
    return;
  }
  const best = historyRuns.reduce((a, b) => {
    if (b.stats.winRate !== a.stats.winRate) return b.stats.winRate > a.stats.winRate ? b : a;
    if (b.stats.avgDecisionMs !== a.stats.avgDecisionMs) return b.stats.avgDecisionMs < a.stats.avgDecisionMs ? b : a;
    return b.savedAt > a.savedAt ? b : a;
  });
  historyRuns.forEach((run) => {
    const map = MAP_LIST.find((m) => m.id === run.mapId) || MAP;
    const item = document.createElement('article');
    item.className = 'history-item';
    item.dataset.runId = run.id;
    const head = document.createElement('div');
    head.className = 'history-head';
    const time = document.createElement('time');
    time.dateTime = new Date(run.savedAt).toISOString();
    time.textContent = new Date(run.savedAt).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US');
    const rate = document.createElement('span');
    rate.className = 'history-rate';
    rate.textContent = `${run.stats.winRate}%`;
    if (run.id === best.id) {
      const badge = document.createElement('span');
      badge.className = 'history-best';
      badge.textContent = t('historyBest');
      rate.appendChild(badge);
    }
    head.append(time, rate);
    const meta = document.createElement('div');
    meta.className = 'history-meta';
    meta.textContent = f('historyMeta', run.stats, mapNameOf(map));
    const actions = document.createElement('div');
    actions.className = 'history-actions';
    const action = (key, handler) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = t(key);
      button.addEventListener('click', handler);
      actions.appendChild(button);
    };
    action('historyRestore', () => restoreRun(run.id));
    action('historyShare', () => shareRun(run));
    action('historyDuel', () => duelHistoryRun(run));
    action('historyDelete', () => deleteRun(run.id));
    item.append(head, meta, actions);
    ui.historyList.appendChild(item);
  });
}

function saveBenchmarkRun(code, out, map) {
  try {
    const result = recordRun(localStorage, {
      code, mapId: map.id,
      stats: {
        matches: out.matches, wins: out.wins, losses: out.losses, draws: out.draws,
        winRate: out.winRate, invalid: out.invalid, timeouts: out.timeouts,
        avgTicks: out.avgTicks, avgDecisionMs: out.avgDecisionMs,
      },
    }, MAP_LIST.map((m) => m.id));
    historyRuns = result.runs;
    setHistoryStatus(result.saved ? 'historySaved' : 'historySaveFailed');
  } catch {
    setHistoryStatus('historySaveFailed');
  }
  renderHistory();
}

function restoreRun(id) {
  const run = historyRuns.find((entry) => entry.id === id);
  if (!run) return;
  ui.mapSelect.value = run.mapId;
  ui.mapSelect.dispatchEvent(new Event('change'));
  ui.editor.value = run.code;
  saveDraftNow();
  setHistoryStatus('historyRestored');
  renderHistory();
  ui.editor.focus();
}

function duelHistoryRun(run) {
  if (!run) return;
  ui.mapSelect.value = run.mapId;
  ui.mapSelect.dispatchEvent(new Event('change'));
  ui.opponentEditor.value = run.code;
  const panel = ui.duelResult.closest('details.duel');
  if (panel) panel.open = true;
  if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  runDuel();
}

async function shareRun(run) {
  const url = `${location.href.split('#')[0]}#code=${encodePolicy(run.code)}&map=${run.mapId}`;
  try {
    await navigator.clipboard.writeText(url);
    setHistoryStatus('historyShared');
  } catch {
    window.prompt(t('historyCopyPrompt'), url);
  }
}

function deleteRun(id) {
  if (!window.confirm(t('historyDeleteConfirm'))) return;
  try {
    const result = removeRun(localStorage, id, MAP_LIST.map((m) => m.id));
    historyRuns = result.runs;
    setHistoryStatus(result.saved ? 'historyDeleted' : 'historyDeleteFailed');
  } catch {
    setHistoryStatus('historyDeleteFailed');
  }
  renderHistory();
}

function clearHistory() {
  if (!window.confirm(t('historyClearConfirm'))) return;
  const current = historyRuns;
  historyRuns = [];
  try {
    const saved = saveRuns(localStorage, [], MAP_LIST.map((m) => m.id));
    if (!saved) historyRuns = current;
    setHistoryStatus(saved ? 'historyCleared' : 'historyDeleteFailed');
  } catch {
    historyRuns = current;
    setHistoryStatus('historyDeleteFailed');
  }
  renderHistory();
}

/** 记一次非法动作并在错误行说明「为什么」 */
function noteLiveInvalid(code) {
  liveInvalidReasons[code] = (liveInvalidReasons[code] || 0) + 1;
  ui.error.textContent = f('invalidLive', hintFor(code), stats.invalid);
}

const isWalkable = (x, y) => x >= 0 && y >= 0 && x < MAP.width && y < MAP.height
  && !MAP.obstacles.some(([ox, oy]) => ox === x && oy === y);

function freshAgents() {
  you = new AIAgent('sandbox-you', [], 'Your agent');
  you.name = 'YOUR AGENT';
  you.x = MAP.spawnA.x;
  you.y = MAP.spawnA.y;
  enemy = new AIAgent('sandbox-gatekeeper', [], 'Gatekeeper');
  enemy.x = MAP.spawnB.x;
  enemy.y = MAP.spawnB.y;
  // 阶梯档位的手感来自这里：与「模拟」共用 applySimRules，规则不会两处走样
  if (ladderTier) applySimRules(you, enemy, ladderTier.rules || {});
}

/** 当前档位的规则摘要：让玩家一眼看懂这档难在哪 */
function ruleSummary(tier) {
  const rules = (tier && tier.rules) || {};
  const parts = [];
  if (rules.hp) parts.push(lang === 'zh' ? `双方 ${rules.hp} 血` : `both ${rules.hp} HP`);
  if (rules.youHp) parts.push(lang === 'zh' ? `你 ${rules.youHp} 血` : `you ${rules.youHp} HP`);
  if (rules.enemyShield) parts.push(lang === 'zh' ? '守门 AI 自带护盾' : 'gatekeeper shield');
  if (rules.enemyAtkMult) {
    parts.push(lang === 'zh' ? `守门 AI 攻击 ×${rules.enemyAtkMult}` : `gatekeeper atk ×${rules.enemyAtkMult}`);
  }
  if (!parts.length) parts.push(lang === 'zh' ? '标准配置' : 'stock settings');
  return parts.join(' · ');
}

/** 重绘五档按钮：已解锁可点，已通关打勾，当前档位高亮 */
function renderLadder() {
  if (!ui.ladderTiers) return;
  ui.ladderTiers.innerHTML = '';
  LADDER.forEach((tier, i) => {
    const cleared = ladderCleared.includes(tier.id);
    const unlocked = isTierUnlocked(i, ladderCleared);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ladder-chip';
    btn.dataset.tier = tier.id;
    btn.disabled = !unlocked;
    if (cleared) btn.classList.add('cleared');
    if (ladderTier && ladderTier.id === tier.id) btn.classList.add('active');
    btn.textContent = `${cleared ? '✓' : i + 1} · ${tierName(tier)}`;
    btn.title = (lang === 'zh' ? tier.hintZh : tier.hint) + (unlocked ? '' : ` — ${t('ladderLocked')}`);
    btn.addEventListener('click', () => runLadderTier(tier.id));
    ui.ladderTiers.appendChild(btn);
  });
  if (ui.ladderStatus) {
    ui.ladderStatus.textContent = ladderTier
      ? `${tierName(ladderTier)} · ${mapNameOf(MAP_LIST.find((m) => m.id === ladderTier.mapId) || MAP)} · ${ruleSummary(ladderTier)}`
      : '';
  }
}

/** 选择某一档并开打（未解锁则提示） */
function runLadderTier(id) {
  const tier = tierById(id);
  if (!tier) return;
  if (!isTierUnlocked(LADDER.indexOf(tier), ladderCleared)) {
    ui.shareStatus.textContent = t('ladderLocked');
    return;
  }
  const map = MAP_LIST.find((m) => m.id === tier.mapId) || MAP;
  selectedMap = map;
  if (ui.mapSelect) ui.mapSelect.value = map.id;
  ladderTier = tier;
  ui.shareStatus.textContent = f('ladderStart', tierName(tier));
  renderLadder();
  start();
}

function resetStats() {
  stats = {
    decisions: 0, invalid: 0, timeouts: 0, consecutiveTimeouts: 0,
    totalDecideMs: 0, maxDecideMs: 0,
  };
}

// LLM 回复常带 ```js 围栏或前后说明：抽出第一个代码块再编译
function normalizePolicyCode(src) {
  const text = (src || '').trim();
  const fenced = text.match(/```[a-zA-Z0-9+#-]*[ \t]*\r?\n([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  return text.replace(/^```[a-zA-Z0-9+#-]*[ \t]*\r?\n?/, '').replace(/```[ \t]*$/, '').trim();
}

function compilePolicy(code = ui.editor.value) {
  const factory = new Function(`${normalizePolicyCode(code)}\n;return typeof decide === 'function' ? decide : null;`);
  const fn = factory();
  if (typeof fn !== 'function') throw new Error(t('decideMissing'));
  return fn;
}

function start() {
  stop();
  hideDuelReplay();
  lastError = '';
  liveInvalidReasons = {};
  ui.error.textContent = '';
  if (ui.shareStatus.textContent === t('fencesStripped')) ui.shareStatus.textContent = '';
  ui.result.classList.remove('show');
  ui.resultText.textContent = '';
  lastResult = null;
  lastReasonKey = null;
  trace = [];
  if (ui.traceList) {
    ui.traceList.innerHTML = '';
    ui.traceSummary.textContent = t('traceEmpty');
    ui.traceStatus.textContent = '';
  }
  ended = false;
  running = true;
  elapsed = 0;
  tick = 0;
  lastAction = '-';
  freshAgents();
  resetStats();
  try {
    policy = compilePolicy();
    if (normalizePolicyCode(ui.editor.value) !== ui.editor.value.trim()) {
      ui.shareStatus.textContent = t('fencesStripped');
    }
  } catch (err) {
    running = false;
    lastError = err.message;
    ui.error.textContent = f('compileError', err.message);
    draw();
    updateHud();
    return;
  }
  timer = setInterval(step, TICK_MS);
  draw();
  updateHud();
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  running = false;
}

function renderOutcome() {
  if (!lastResult) return;
  const key = lastResult === 'win' ? 'resultWin' : (lastResult === 'loss' ? 'resultLoss' : 'resultDraw');
  ui.resultText.textContent = t(key);
  ui.result.dataset.result = lastResult;
  ui.result.classList.add('show');
  ui.reason.textContent = lastReasonKey ? t(lastReasonKey) : '';
}

function finish(result, reasonKey) {
  ended = true;
  running = false;
  stop();
  lastResult = result;
  lastReasonKey = reasonKey || null;
  renderOutcome();
  renderTrace();
  updateHud();
  if (result === 'win' && ladderTier) {
    const won = ladderTier;
    if (!ladderCleared.includes(won.id)) {
      ladderCleared = ladderCleared.concat(won.id);
      saveLadderCleared();
    }
    const nxt = nextTier(won.id);
    ui.shareStatus.textContent = nxt ? f('ladderWin', tierName(won), tierName(nxt)) : t('ladderAllCleared');
    renderLadder();
  }
}

function renderTrace() {
  if (!ui.traceList) return;
  ui.traceSummary.textContent = trace.length
    ? f('traceSummary', { ticks: trace.length, invalid: stats.invalid, timeouts: stats.timeouts })
    : t('traceEmpty');
  ui.traceList.innerHTML = '';
  const from = Math.max(0, trace.length - 160);
  for (let i = from; i < trace.length; i++) {
    const e = trace[i];
    const row = document.createElement('div');
    const tick = document.createElement('span');
    tick.className = 'dim';
    tick.textContent = e.t;
    const act = document.createElement('span');
    act.textContent = e.action;
    const hp = document.createElement('span');
    hp.className = 'dim';
    hp.textContent = `${e.youHp}/${e.enemyHp}`;
    row.append(tick, act, hp);
    ui.traceList.appendChild(row);
  }
  if (trace.length) ui.traceList.scrollTop = ui.traceList.scrollHeight;
}

function downloadTrace() {
  const payload = {
    map: selectedMap.id,
    result: lastResult,
    reason: lastReasonKey,
    // 复现一局需要知道双方上限与阶梯加成（例如「你 60 血」）
    match: {
      youMaxHp: you ? you.maxHp : null,
      enemyMaxHp: enemy ? enemy.maxHp : null,
      ladder: ladderTier ? { id: ladderTier.id, rules: ladderTier.rules } : null,
    },
    policy: normalizePolicyCode(ui.editor.value),
    stats: { ...stats },
    invalidReasons: { ...liveInvalidReasons },
    ticks: trace,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = 'token-wars-trace.json';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
  ui.traceStatus.textContent = t('traceDownloaded');
}

function buildState() {
  const now = performance.now();
  return {
    matchId: 'sandbox',
    tick,
    timeLeftMs: Math.max(0, MATCH_MAX_MS - elapsed),
    you: {
      x: you.x, y: you.y, hp: you.hp, maxHp: you.maxHp,
      shield: you.shield, shieldActive: you.shieldActive,
      skills: you.skills.map((s) => ({
        id: s.id,
        cooldownRemaining: Math.max(0, s.cooldown - (now - s.lastUsed)),
      })),
    },
    enemy: { x: enemy.x, y: enemy.y, hp: enemy.hp, maxHp: enemy.maxHp, visible: true },
    tokens: [],
    map: { width: MAP.width, height: MAP.height, obstacles: MAP.obstacles },
  };
}

function playerTurn(now) {
  you.tickShield();
  const snapshot = buildState();
  const t0 = performance.now();
  let action;
  try {
    // structuredClone 模拟线上序列化：策略改动 state 不会污染对局
    action = policy(structuredClone(snapshot));
  } catch (err) {
    lastError = f('decideThrew', err.message);
    ui.error.textContent = lastError;
    finish('loss', 'reasonThrew');
    return false;
  }
  const decideMs = performance.now() - t0;
  stats.decisions++;
  stats.totalDecideMs += decideMs;
  stats.maxDecideMs = Math.max(stats.maxDecideMs, decideMs);

  // 线上 500ms 截止：超时按 idle 计，连续 3 次判负
  if (decideMs > DECISION_DEADLINE_MS) {
    stats.timeouts++;
    stats.consecutiveTimeouts++;
    lastAction = f('timeoutAction', decideMs);
    return true;
  }
  stats.consecutiveTimeouts = 0;

  const msg = {
    protocolVersion: PROTOCOL_VERSION,
    matchId: 'sandbox',
    tick,
    action,
    tokensUsed: 0,
  };
  const validation = validateActionMessage(msg, { width: MAP.width, height: MAP.height });
  if (!validation.valid) {
    stats.invalid++;
    lastAction = `idle(${validation.code})`;
    noteLiveInvalid(validation.code);
    return true;
  }
  const applied = executeAgentAction(you, enemy, validation.action, { now, map: MAP, isWalkable });
  if (applied.invalid) {
    stats.invalid++;
    noteLiveInvalid(reasonFromLabel(applied.label));
  }
  lastAction = applied.label;
  return true;
}

function step() {
  if (!running || ended) return;
  tick++;
  elapsed += TICK_MS;
  const now = performance.now();
  const canAct = [you.alive, enemy.alive];

  if (canAct[0]) playerTurn(now);
  if (canAct[1] && !ended) brain.decide(enemy, you, { now, map: MAP, isWalkable });

  trace.push({ t: tick, action: lastAction, youHp: you.hp, enemyHp: enemy.hp });

  draw();
  updateHud();

  if (stats.consecutiveTimeouts >= TIMEOUT_LIMIT) return finish('loss', 'reasonTimeouts');
  if (stats.invalid > VIOLATION_LIMIT) return finish('loss', 'reasonInvalid');
  if (!you.alive || !enemy.alive) {
    return finish(you.alive ? 'win' : (enemy.alive ? 'loss' : 'draw'),
      you.alive || enemy.alive ? 'reasonHp' : 'reasonBoth');
  }
  if (elapsed >= MATCH_MAX_MS) return finish('draw', 'reasonLimit');
}

// --- 分享与导出 ---------------------------------------------------------------

const MAX_HASH_CHARS = 20000;

function paramFromHash(name) {
  const re = new RegExp(`(?:^|[#&])${name}=([^&]+)`);
  const m = re.exec(location.hash || '');
  return m ? decodePolicy(m[1]) : null;
}

function codeFromHash() {
  return paramFromHash('code');
}

async function copyLlmPrompt() {
  const text = llmPromptText();
  try {
    await navigator.clipboard.writeText(text);
    ui.shareStatus.textContent = t('llmCopied');
  } catch {
    window.prompt(t('llmPrompt'), text);
  }
}

// 战绩徽章：把最近一次模拟的胜率做成 shields.io 徽章，方便贴进自己的 README
async function copyBadge() {
  if (!lastSim) return;
  const stats = lastSim.kind === 'all' ? lastSim.total : lastSim.out;
  const badge = buildBadge({ winRate: stats.winRate, matches: stats.matches });
  try {
    await navigator.clipboard.writeText(badge.markdown);
    ui.shareStatus.textContent = t('badgeCopied');
  } catch {
    window.prompt(t('copyBadgePrompt'), badge.markdown);
  }
}

// 和策略图鉴里的五个参考策略各打 20 场（正反各 10 场），给出「赢过几个」
function runCompare() {
  let mine;
  try {
    mine = compilePolicy();
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  stop();
  ui.error.textContent = '';
  ui.compare.disabled = true;
  ui.compareCopy.hidden = true;
  ui.compareCard.hidden = true;
  ui.compareShareKit.hidden = true;
  ui.compareResult.textContent = t('comparing');
  lastCompare = null;
  const map = selectedMap;
  const code = normalizePolicyCode(ui.editor.value);
  setTimeout(() => {
    try {
      const rows = STRATEGIES.map((s) => {
        const theirs = compilePolicy(s.code);
        const fwd = simulateMatchesBetween(mine, theirs, { count: 10, map });
        const rev = simulateMatchesBetween(theirs, mine, { count: 10, map });
        return { id: s.id, name: lang === 'zh' ? s.nameZh : s.name, ...combinePair(fwd, rev) };
      });
      const summary = summarizeCompare(rows);
      const hardest = rows.find((r) => r.id === summary.hardestId);
      lastCompare = { code, map, rows, summary };
      ui.compareResult.textContent = f('compareHeader', mapNameOf(map)) + '\n'
        + rows.map((r) => f('compareRow', r.name, r.rate, r.aWins, r.bWins, r.draws)).join('\n') + '\n'
        + f('compareSummary', summary.beaten, summary.total, hardest ? hardest.name : '');
      ui.compareCopy.hidden = false;
      ui.compareCard.hidden = false;
      ui.compareShareKit.hidden = false;
    } catch (err) {
      ui.error.textContent = f('compareFailed', err.message);
      ui.compareResult.textContent = '';
    } finally {
      ui.compare.disabled = false;
    }
  }, 30);
}

async function copyShareLink() {
  const code = normalizePolicyCode(ui.editor.value);
  if (code.length > MAX_HASH_CHARS) {
    ui.shareStatus.textContent = t('shareTooLarge');
    return;
  }
  const url = `${location.href.split('#')[0]}#code=${encodePolicy(code)}`;
  history.replaceState(null, '', url);
  try {
    await navigator.clipboard.writeText(url);
    ui.shareStatus.textContent = t('shareCopied');
  } catch {
    window.prompt(t('copyLinkPrompt'), url);
  }
}

function downloadAgent() {
  downloadBlob(renderAgentSource(normalizePolicyCode(ui.editor.value)), 'text/javascript', 'token-wars-agent.js');
  ui.shareStatus.textContent = t('downloaded');
}

// Python 版：脚本本身带可玩的默认策略，导出的 JS 策略作为注释附在末尾
function downloadPythonAgent() {
  downloadBlob(renderPythonAgentSource(normalizePolicyCode(ui.editor.value)), 'text/x-python', 'token-wars-agent.py');
  ui.shareStatus.textContent = t('downloadedPy');
}

function downloadBlob(src, type, filename) {
  const blob = new Blob([src], { type });
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a); // 部分浏览器要求锚点在文档里才会触发下载
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 2000);
}

// 批量评估：暂停动画，直接跑 50 场，给出胜率与耗时（AI 作者调参用）
function simulateBatch() {
  let policy;
  try {
    policy = compilePolicy();
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  stop();
  ui.error.textContent = '';
  ui.simulate.disabled = true;
  ui.simResult.textContent = t('simulating');
  lastSim = null;
  ui.shareCard.hidden = true;
  ui.badge.disabled = true;
  const map = selectedMap;
  const mapName = mapLabel();
  const code = normalizePolicyCode(ui.editor.value);
  // 先让浏览器画一帧，再进入同步模拟
  setTimeout(() => {
    try {
      const out = simulateMatches(policy, { count: 50, map });
      // 同一张图再跑一次内置「均衡型」预设，给胜率一个可对照的基线
      const baseline = simulateMatches(compilePolicy(SAMPLE_BALANCED), { count: 50, map });
      ui.simResult.textContent = f('simResult', out, mapName) + f('simBaseline', baseline)
        + invalidBreakdownText(out);
      lastSim = { kind: 'single', out, baseline, mapName, mapId: map.id };
      saveBenchmarkRun(code, out, map);
      ui.shareCard.hidden = false;
      ui.badge.disabled = false;
    } catch (err) {
      ui.error.textContent = f('simFailed', err.message);
      ui.simResult.textContent = '';
    } finally {
      ui.simulate.disabled = false;
    }
  }, 30);
}

// 泛化评估：同一策略在五张图各跑 20 场，看对守门 AI 的胜率是否稳定
function simulateAllMaps() {
  let policy;
  try {
    policy = compilePolicy();
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  stop();
  ui.error.textContent = '';
  ui.simulate.disabled = true;
  ui.simAll.disabled = true;
  ui.simResult.textContent = t('simulatingAll');
  lastSim = null;
  ui.shareCard.hidden = true;
  ui.badge.disabled = true;
  setTimeout(() => {
    try {
      const rows = MAP_LIST.map((m) => ({ map: m, out: simulateMatches(policy, { count: 20, map: m }) }));
      const total = rows.reduce((acc, { out }) => {
        acc.matches += out.matches;
        acc.wins += out.wins;
        acc.losses += out.losses;
        acc.draws += out.draws;
        acc.invalid += out.invalid;
        acc.timeouts += out.timeouts;
        acc._ticks += out.avgTicks * out.matches;
        acc._decision += out.avgDecisionMs * out.matches;
        for (const [code, n] of Object.entries(out.invalidReasons || {})) {
          acc.invalidReasons[code] = (acc.invalidReasons[code] || 0) + n;
        }
        return acc;
      }, {
        matches: 0, wins: 0, losses: 0, draws: 0, invalid: 0, timeouts: 0,
        _ticks: 0, _decision: 0, invalidReasons: {},
      });
      total.avgTicks = Math.round(total._ticks / total.matches);
      total.avgDecisionMs = Math.round((total._decision / total.matches) * 100) / 100;
      total.winRate = Math.round((total.wins / total.matches) * 100);
      ui.simResult.textContent = `${f('simAllHeader', total)}\n`
        + rows.map(({ map, out }) => f('simAllRow', mapNameOf(map), out)).join('\n')
        + invalidBreakdownText(total);
      lastSim = { kind: 'all', rows, total };
      ui.shareCard.hidden = false;
      ui.badge.disabled = false;
    } catch (err) {
      ui.error.textContent = f('simFailed', err.message);
      ui.simResult.textContent = '';
    } finally {
      ui.simulate.disabled = false;
      ui.simAll.disabled = false;
    }
  }, 30);
}

// 每日挑战：今天的图 + 规则变体（配置来自 shared/dailyChallenge.js）
function renderDailyLabel() {
  if (!ui.dailyRun) return;
  ui.dailyRun.textContent = `${t('dailyRun')} #${dailyInfo().number}`;
}

function runDaily() {
  let policy;
  try {
    policy = compilePolicy();
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  stop();
  ui.error.textContent = '';
  ui.simulate.disabled = true;
  ui.simAll.disabled = true;
  ui.dailyRun.disabled = true;
  lastSim = null;
  ui.shareCard.hidden = true;
  ui.badge.disabled = true;

  const info = dailyInfo();
  const map = MAP_LIST.find((m) => m.id === info.mapId) || MAP;
  const mutText = lang === 'zh' ? info.mutator.zh : info.mutator.en;
  const mapName = mapNameOf(map);
  const rules = dailyRules(info.mutator);
  selectedMap = map;
  ui.mapSelect.value = map.id;
  ui.simResult.textContent = t('dailyRunning');

  setTimeout(() => {
    try {
      const opts = { count: 50, map, rules };
      const out = simulateMatches(policy, opts);
      const baseline = simulateMatches(compilePolicy(SAMPLE_BALANCED), opts);
      ui.simResult.textContent = `${f('dailyPrefix', info.number, mapName, mutText)}\n`
        + f('simResult', out, mapName) + f('simBaseline', baseline) + invalidBreakdownText(out);
      lastSim = {
        kind: 'single', out, baseline, mapName, mapId: map.id,
        daily: { number: info.number, mut: mutText },
      };
      ui.shareCard.hidden = false;
      ui.badge.disabled = false;
    } catch (err) {
      ui.error.textContent = f('simFailed', err.message);
      ui.simResult.textContent = '';
    } finally {
      ui.simulate.disabled = false;
      ui.simAll.disabled = false;
      ui.dailyRun.disabled = false;
    }
  }, 30);
}

// --- 基准图（1200×630 PNG，把最近一次 Simulate 结果发到 X / Discord） --------

function fitText(ctx, text, maxWidth, size, weight = '') {
  let px = size;
  do {
    ctx.font = `${weight}${px}px 'Courier New', ui-monospace, monospace`;
    if (ctx.measureText(text).width <= maxWidth) return px;
    px -= 2;
  } while (px > 10);
  return px;
}

function buildBenchCard() {
  const mono = "'Courier New', ui-monospace, monospace";
  const all = lastSim.kind === 'all';
  const stats = all ? lastSim.total : lastSim.out;
  const rate = all ? lastSim.total.winRate : lastSim.out.winRate;
  const color = rate >= 50 ? '#00ff88' : '#ff4466';

  const card = document.createElement('canvas');
  card.width = 1200;
  card.height = 630;
  const ctx = card.getContext('2d');

  ctx.fillStyle = '#06060f';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = 'rgba(0,255,136,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 40; x < 1200; x += 40) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, 630); }
  for (let y = 40; y < 630; y += 40) { ctx.moveTo(0, y + 0.5); ctx.lineTo(1200, y + 0.5); }
  ctx.stroke();

  ctx.fillStyle = '#00ff88';
  ctx.font = `22px ${mono}`;
  ctx.fillText('▚ TOKEN WARS', 60, 92);
  ctx.strokeStyle = 'rgba(0,255,136,0.35)';
  ctx.beginPath();
  ctx.moveTo(60, 112);
  ctx.lineTo(300, 112);
  ctx.stroke();
  ctx.fillStyle = '#88aaff';
  ctx.font = `22px ${mono}`;
  ctx.textAlign = 'right';
  ctx.fillText(t('benchTitle'), 1140, 92);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#5f7a71';
  ctx.font = `18px ${mono}`;
  ctx.fillText(t('benchWin').toUpperCase(), 60, 162);
  ctx.fillStyle = color;
  ctx.font = `bold 104px ${mono}`;
  ctx.fillText(`${rate}%`, 60, 258);

  const sub = all
    ? f('benchSubAll', stats.matches)
    : (lastSim.daily
      ? f('dailyPrefix', lastSim.daily.number, lastSim.mapName, lastSim.daily.mut)
      : f('benchSubSingle', stats.matches, lastSim.mapName));
  const subSize = fitText(ctx, sub, 620, 24);
  ctx.fillStyle = '#8fb3a5';
  ctx.font = `${subSize}px ${mono}`;
  ctx.fillText(sub, 60, 308);

  ctx.fillStyle = '#cfe8dd';
  ctx.font = `26px ${mono}`;
  ctx.fillText(f('benchRecord', stats), 60, 360);

  const statLine = f('benchStats', stats);
  const statSize = fitText(ctx, statLine, 620, 20);
  ctx.fillStyle = '#5f7a71';
  ctx.font = `${statSize}px ${mono}`;
  ctx.fillText(statLine, 60, 400);

  const bar = (label, value, y) => {
    ctx.fillStyle = '#8fb3a5';
    ctx.font = `18px ${mono}`;
    ctx.fillText(label, 720, y - 10);
    ctx.fillStyle = '#0a1520';
    ctx.fillRect(720, y, 380, 16);
    ctx.strokeStyle = '#1b2a24';
    ctx.strokeRect(720.5, y + 0.5, 379, 15);
    const w = Math.max(2, Math.round((380 * Math.min(100, Math.max(0, value))) / 100));
    ctx.fillStyle = value >= 50 ? '#00ff88' : '#ff4466';
    ctx.fillRect(720, y, w, 16);
    ctx.fillStyle = '#cfe8dd';
    ctx.font = `18px ${mono}`;
    ctx.fillText(`${value}%`, 1112, y + 14);
  };

  if (all) {
    lastSim.rows.forEach(({ map, out }, i) => bar(mapNameOf(map), out.winRate, 215 + i * 56));
  } else {
    bar(t('benchYou'), lastSim.out.winRate, 300);
    bar(t('benchBase'), lastSim.baseline.winRate, 380);
  }

  ctx.strokeStyle = 'rgba(0,255,136,0.2)';
  ctx.beginPath();
  ctx.moveTo(60, 500);
  ctx.lineTo(1140, 500);
  ctx.stroke();
  ctx.fillStyle = '#8fb3a5';
  ctx.font = `20px ${mono}`;
  ctx.fillText(t('benchTagline'), 60, 536);
  ctx.fillStyle = '#00aa77';
  ctx.font = `22px ${mono}`;
  ctx.fillText('bscbai.github.io/token-wars/sandbox.html', 60, 580);

  return card;
}

function benchCardFileName() {
  const rate = lastSim.kind === 'all' ? lastSim.total.winRate : lastSim.out.winRate;
  if (lastSim.daily) return `token-wars-bot-daily-${lastSim.daily.number}-${rate}pct.png`;
  const tag = lastSim.kind === 'all' ? 'all-maps' : lastSim.mapId;
  return `token-wars-bot-${tag}-${rate}pct.png`;
}

async function shareBenchCard() {
  if (!lastSim) return;
  const blob = await new Promise((resolve) => buildBenchCard().toBlob(resolve, 'image/png'));
  if (!blob) return;
  const file = new File([blob], benchCardFileName(), { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: t('benchTagline') });
      ui.shareStatus.textContent = t('cardShared');
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  ui.shareStatus.textContent = t('cardSaved');
}

// --- 对比战报与分享图（100 场参考 bot 基准） ---------------------------------

function compareShareUrl() {
  if (!lastCompare) return '';
  return buildCompareShareUrl(location.href, lastCompare.code, lastCompare.map.id);
}

async function copyCompareResult() {
  if (!lastCompare) return;
  const url = compareShareUrl();
  const hardest = lastCompare.rows.find((r) => r.id === lastCompare.summary.hardestId);
  const text = f('comparePost', mapNameOf(lastCompare.map), lastCompare.rows,
    lastCompare.summary, hardest ? hardest.name : '', url);
  try {
    await navigator.clipboard.writeText(text);
    ui.shareStatus.textContent = t('compareCopied');
  } catch {
    window.prompt(t('copyComparePrompt'), text);
  }
}

function buildCompareCard() {
  const mono = "'Courier New', ui-monospace, monospace";
  const card = document.createElement('canvas');
  card.width = 1200;
  card.height = 630;
  const ctx = card.getContext('2d');

  ctx.fillStyle = '#06060f';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = 'rgba(0,255,136,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 40; x < 1200; x += 40) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, 630); }
  for (let y = 40; y < 630; y += 40) { ctx.moveTo(0, y + 0.5); ctx.lineTo(1200, y + 0.5); }
  ctx.stroke();

  ctx.fillStyle = '#00ff88';
  ctx.font = `22px ${mono}`;
  ctx.fillText('▚ TOKEN WARS', 60, 92);
  ctx.strokeStyle = 'rgba(0,255,136,0.35)';
  ctx.beginPath();
  ctx.moveTo(60, 112);
  ctx.lineTo(300, 112);
  ctx.stroke();
  ctx.fillStyle = '#88aaff';
  ctx.font = `22px ${mono}`;
  ctx.textAlign = 'right';
  ctx.fillText(t('compareCardTitle'), 1140, 92);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#5f7a71';
  ctx.font = `18px ${mono}`;
  ctx.fillText(t('compareCardBeaten'), 60, 170);
  ctx.fillStyle = '#00ff88';
  ctx.font = `bold 112px ${mono}`;
  ctx.fillText(`${lastCompare.summary.beaten}/${lastCompare.summary.total}`, 60, 282);

  const sub = f('compareCardSub', mapNameOf(lastCompare.map));
  ctx.fillStyle = '#8fb3a5';
  ctx.font = `${fitText(ctx, sub, 560, 24)}px ${mono}`;
  ctx.fillText(sub, 60, 338);
  const hardest = lastCompare.rows.find((r) => r.id === lastCompare.summary.hardestId);
  if (hardest) {
    const label = f('compareCardHardest', hardest.name);
    ctx.fillStyle = '#cfe8dd';
    ctx.font = `${fitText(ctx, label, 560, 26)}px ${mono}`;
    ctx.fillText(label, 60, 390);
  }

  lastCompare.rows.forEach((row, i) => {
    const y = 196 + i * 62;
    ctx.fillStyle = '#8fb3a5';
    ctx.font = `${fitText(ctx, row.name, 180, 18)}px ${mono}`;
    ctx.fillText(row.name, 680, y + 14);
    ctx.fillStyle = '#0a1520';
    ctx.fillRect(880, y, 220, 16);
    ctx.strokeStyle = '#1b2a24';
    ctx.strokeRect(880.5, y + 0.5, 219, 15);
    ctx.fillStyle = row.rate > 50 ? '#00ff88' : '#ff4466';
    ctx.fillRect(880, y, Math.max(2, Math.round(220 * row.rate / 100)), 16);
    ctx.fillStyle = '#cfe8dd';
    ctx.font = `18px ${mono}`;
    ctx.fillText(`${row.rate}%`, 1112, y + 14);
  });

  ctx.strokeStyle = 'rgba(0,255,136,0.2)';
  ctx.beginPath();
  ctx.moveTo(60, 500);
  ctx.lineTo(1140, 500);
  ctx.stroke();
  ctx.fillStyle = '#8fb3a5';
  ctx.font = `20px ${mono}`;
  ctx.fillText(t('compareCardTagline'), 60, 536);
  ctx.fillStyle = '#00aa77';
  ctx.font = `22px ${mono}`;
  ctx.fillText('bscbai.github.io/token-wars/sandbox.html', 60, 580);
  return card;
}

async function shareCompareCard() {
  if (!lastCompare) return;
  const blob = await new Promise((resolve) => buildCompareCard().toBlob(resolve, 'image/png'));
  if (!blob) return;
  const file = new File([blob], `token-wars-compare-${lastCompare.map.id}-${lastCompare.summary.beaten}of${lastCompare.summary.total}.png`, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: t('compareCardTagline') });
      ui.shareStatus.textContent = t('cardShared');
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  ui.shareStatus.textContent = t('cardSaved');
}

// --- 对战图（1200×630 PNG，把 50 场 duel 结果发到 X / Discord） ---------------

function buildDuelCard() {
  const o = lastDuel;
  const mono = "'Courier New', ui-monospace, monospace";
  const mine = o.aWins;
  const theirs = o.bWins;
  const outcome = mine > theirs ? 'duelWin' : (theirs > mine ? 'duelLoss' : 'duelDraw');
  const color = mine > theirs ? '#00ff88' : (theirs > mine ? '#ff4466' : '#88aaff');
  const mapName = lastDuelMeta ? lastDuelMeta.mapName : mapNameOf(selectedMap);

  const card = document.createElement('canvas');
  card.width = 1200;
  card.height = 630;
  const ctx = card.getContext('2d');

  ctx.fillStyle = '#06060f';
  ctx.fillRect(0, 0, 1200, 630);
  ctx.strokeStyle = 'rgba(0,255,136,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 40; x < 1200; x += 40) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, 630); }
  for (let y = 40; y < 630; y += 40) { ctx.moveTo(0, y + 0.5); ctx.lineTo(1200, y + 0.5); }
  ctx.stroke();

  ctx.fillStyle = '#00ff88';
  ctx.font = `22px ${mono}`;
  ctx.fillText('▚ TOKEN WARS', 60, 92);
  ctx.strokeStyle = 'rgba(0,255,136,0.35)';
  ctx.beginPath();
  ctx.moveTo(60, 112);
  ctx.lineTo(300, 112);
  ctx.stroke();
  ctx.fillStyle = '#88aaff';
  ctx.font = `22px ${mono}`;
  ctx.textAlign = 'right';
  ctx.fillText(t('duelCardTitle'), 1140, 92);
  ctx.textAlign = 'left';

  const resultText = t(outcome);
  const resultSize = fitText(ctx, resultText, 640, 76, 'bold ');
  ctx.fillStyle = color;
  ctx.font = `bold ${resultSize}px ${mono}`;
  ctx.fillText(resultText, 60, 235);

  const sub = f('duelCardSub', o.matches, mapName);
  const subSize = fitText(ctx, sub, 620, 24);
  ctx.fillStyle = '#8fb3a5';
  ctx.font = `${subSize}px ${mono}`;
  ctx.fillText(sub, 60, 288);

  ctx.fillStyle = '#cfe8dd';
  ctx.font = `26px ${mono}`;
  ctx.fillText(f('duelCardRecord', o), 60, 340);

  const statLine = f('duelCardStats', o);
  const statSize = fitText(ctx, statLine, 620, 20);
  ctx.fillStyle = '#5f7a71';
  ctx.font = `${statSize}px ${mono}`;
  ctx.fillText(statLine, 60, 382);

  const bar = (label, value, y) => {
    ctx.fillStyle = '#8fb3a5';
    ctx.font = `18px ${mono}`;
    ctx.fillText(label, 720, y - 10);
    ctx.fillStyle = '#0a1520';
    ctx.fillRect(720, y, 380, 16);
    ctx.strokeStyle = '#1b2a24';
    ctx.strokeRect(720.5, y + 0.5, 379, 15);
    const w = Math.max(2, Math.round((380 * Math.min(100, Math.max(0, value))) / 100));
    ctx.fillStyle = value >= 50 ? '#00ff88' : '#ff4466';
    ctx.fillRect(720, y, w, 16);
    ctx.fillStyle = '#cfe8dd';
    ctx.font = `18px ${mono}`;
    ctx.fillText(`${value}%`, 1112, y + 14);
  };
  bar(t('duelYou'), o.winRateA, 300);
  bar(t('duelThem'), o.winRateB, 380);

  ctx.strokeStyle = 'rgba(0,255,136,0.2)';
  ctx.beginPath();
  ctx.moveTo(60, 500);
  ctx.lineTo(1140, 500);
  ctx.stroke();
  ctx.fillStyle = '#8fb3a5';
  ctx.font = `20px ${mono}`;
  ctx.fillText(t('duelCardTagline'), 60, 536);
  ctx.fillStyle = '#00aa77';
  ctx.font = `22px ${mono}`;
  ctx.fillText('bscbai.github.io/token-wars/sandbox.html', 60, 580);

  return card;
}

function duelCardFileName() {
  const mapId = lastDuelMeta ? lastDuelMeta.mapId : selectedMap.id;
  return `token-wars-duel-${mapId}-${lastDuel.aWins}w-${lastDuel.bWins}w.png`;
}

async function shareDuelCard() {
  if (!lastDuel) return;
  const blob = await new Promise((resolve) => buildDuelCard().toBlob(resolve, 'image/png'));
  if (!blob) return;
  const file = new File([blob], duelCardFileName(), { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], text: t('duelCardTagline') });
      ui.shareStatus.textContent = t('cardShared');
      return;
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  ui.shareStatus.textContent = t('cardSaved');
}

// 双策略对打：粘贴朋友的分享链接（#code=… 或 #vs=…）即可离线比一场
function loadOpponentFromInput() {
  const raw = ui.duelLink.value.trim();
  if (!raw) return;
  let code = null;
  const vs = /(?:^|[#&])vs=([^&]+)/.exec(raw);
  if (vs) code = decodePolicy(vs[1]);
  if (!code) {
    const own = /(?:^|[#&])code=([^&]+)/.exec(raw);
    if (own) code = decodePolicy(own[1]);
  }
  if (!code) code = decodePolicy(raw.replace(/^.*#/, ''));
  if (!code) {
    ui.duelResult.textContent = t('decodeFail');
    return;
  }
  ui.opponentEditor.value = code;
  const mapParam = /(?:^|[#&])map=([a-z_]+)/.exec(raw);
  if (mapParam && MAP_LIST.some((m) => m.id === mapParam[1])) {
    ui.mapSelect.value = mapParam[1];
    selectedMap = MAP_LIST.find((m) => m.id === mapParam[1]);
  }
  lastDuel = null;
  lastDuelMeta = null;
  ui.duelCard.hidden = true;
  ui.duelShareKit.hidden = true;
  hideDuelReplay();
  ui.duelResult.textContent = t('opponentLoaded');
}

function duelUrl() {
  const code = normalizePolicyCode(ui.editor.value);
  const opp = normalizePolicyCode(ui.opponentEditor.value);
  if (code.length + opp.length > MAX_HASH_CHARS) return null;
  return buildDuelShareUrl(location.href, code, opp, selectedMap.id);
}

function copyDuelLink() {
  const url = duelUrl();
  if (!url) {
    ui.duelResult.textContent = t('shareTooLarge');
    return;
  }
  history.replaceState(null, '', url);
  navigator.clipboard.writeText(url)
    .then(() => { ui.duelResult.textContent = t('duelLinkCopied'); })
    .catch(() => { window.prompt(t('copyDuelPrompt'), url); });
}

function copyChallengeLink() {
  const code = normalizePolicyCode(ui.editor.value);
  if (code.length > MAX_HASH_CHARS) {
    ui.duelResult.textContent = t('shareTooLarge');
    return;
  }
  const url = buildChallengeShareUrl(location.href, code, selectedMap.id);
  navigator.clipboard.writeText(url)
    .then(() => { ui.duelResult.textContent = t('challengeCopied'); })
    .catch(() => { window.prompt(t('copyDuelPrompt'), url); });
}

// --- 聚合分享弹窗：挑战链接 + 社媒意图 + embed + 徽章 ---------------------

function currentChallengeUrl() {
  const code = normalizePolicyCode(ui.editor.value);
  if (!code || code.length > MAX_HASH_CHARS) {
    // 代码过大时退化为不带策略的沙盒入口，保证分享动作仍可完成
    return location.href.split('#')[0];
  }
  return buildChallengeShareUrl(location.href, code, selectedMap.id);
}

function skFlash(message) {
  ui.skStatus.textContent = message;
}

async function skCopyText(text, okKey) {
  try {
    await navigator.clipboard.writeText(text);
    skFlash(t(okKey));
  } catch {
    window.prompt(t('skCopyPrompt'), text);
  }
}

// 切换弹窗内 label 的 i18n 键与文本；更新 data-i18n 以保证语言切换后仍正确
function setSkLabel(el, key) {
  if (!el) return;
  el.dataset.i18n = key;
  el.textContent = t(key);
}

/**
 * 打开聚合分享弹窗。
 * @param {{url?:string, result?:{kind:'duel'|'compare', line:string}}} [options]
 *        从对决/对比结果区进入时携带已本地化的战绩短语，社媒文案会带上战绩。
 */
function openShareKit(options = {}) {
  const result = options && options.result
    && (options.result.kind === 'duel' || options.result.kind === 'compare')
    && options.result.line
    ? { kind: options.result.kind, line: String(options.result.line) }
    : null;
  const url = (options && options.url) || currentChallengeUrl();
  const targets = buildShareTargets({ url, lang, result });
  ui.skLink.value = url;
  ui.skX.href = targets.x;
  ui.skReddit.href = targets.reddit;
  ui.skHn.href = targets.hackernews;
  ui.skDiscord.dataset.post = targets.communityPost;
  ui.skEmbed.value = buildEmbedCode(url);
  ui.skBadge.value = buildChallengeBadge(url);
  ui.skStatus.textContent = '';
  if (result) {
    ui.skContext.textContent = result.line;
    ui.skContext.hidden = false;
  } else {
    ui.skContext.textContent = '';
    ui.skContext.hidden = true;
  }
  const duelMode = !!(result && result.kind === 'duel');
  setSkLabel(ui.skLinkLabel, duelMode ? 'skLinkLabelDuel' : 'skLinkLabel');
  setSkLabel(ui.skEmbedLabel, duelMode ? 'skEmbedLabelDuel' : 'skEmbedLabel');
  ui.shareKitModal.hidden = false;
  ui.skClose.focus();
}

// 对决结果高点分享：弹窗使用完整对决回放链接（打开自动复现同一场），文案带战绩
function shareDuelToKit() {
  if (!lastDuel) {
    ui.duelResult.textContent = t('needDuel');
    return;
  }
  const url = duelUrl() || currentChallengeUrl();
  openShareKit({ url, result: { kind: 'duel', line: f('skDuelLine', lastDuel) } });
}

// 对比结果高点分享：战绩作为社交证明，链接仍是单向挑战（朋友保留自己的策略）
function shareCompareToKit() {
  if (!lastCompare) return;
  const rows = lastCompare.rows || [];
  const avg = rows.length
    ? Math.round(rows.reduce((sum, r) => sum + (r.rate || 0), 0) / rows.length)
    : 0;
  openShareKit({
    url: currentChallengeUrl(),
    result: {
      kind: 'compare',
      line: f('skCompareLine', lastCompare.summary.beaten, lastCompare.summary.total, avg),
    },
  });
}

function closeShareKit() {
  ui.shareKitModal.hidden = true;
  ui.shareKitOpen.focus();
}

function copyDuelResult() {
  if (!lastDuel) {
    ui.duelResult.textContent = t('needDuel');
    return;
  }
  const url = duelUrl();
  const text = f('duelPost', lastDuel, url, mapLabel());
  navigator.clipboard.writeText(text)
    .then(() => { ui.duelResult.textContent = t('resultCopied'); })
    .catch(() => { window.prompt(t('copyResultPrompt'), text); });
}

function runDuel() {
  let mine;
  let theirs;
  try {
    mine = compilePolicy();
    theirs = compilePolicy(ui.opponentEditor.value);
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  stop();
  hideDuelReplay();
  ui.error.textContent = '';
  ui.duelRun.disabled = true;
  lastDuel = null;
  lastDuelMeta = null;
  lastMulti = null;
  ui.duelCard.hidden = true;
  ui.duelShareKit.hidden = true;
  ui.duelAllResult.textContent = '';
  ui.duelResult.textContent = t('dueling');
  const map = selectedMap;
  const mapName = mapLabel();
  setTimeout(() => {
    try {
      const out = simulateMatchesBetweenBalanced(mine, theirs, { count: 50, map });
      lastDuel = out;
      lastDuelMeta = { mapId: map.id, mapName };
      ui.duelCard.hidden = false;
      ui.duelShareKit.hidden = false;
      ui.duelWatch.hidden = false;
      ui.duelResult.textContent = f('duelResult', out, mapName)
        + (out.aInvalid > 0 ? invalidBreakdownText({ invalidReasons: out.aInvalidReasons }) : '');
    } catch (err) {
      ui.error.textContent = f('duelFailed', err.message);
      ui.duelResult.textContent = '';
      ui.duelWatch.hidden = true;
    } finally {
      ui.duelRun.disabled = false;
    }
  }, 30);
}

// 一次真实对局的逐 tick 回放（约 100ms 一帧，可暂停/重播）
const REPLAY_MS = 100;

function stopReplay() {
  if (duelReplay && duelReplay.timer) clearInterval(duelReplay.timer);
  if (duelReplay) duelReplay.timer = null;
}

function hideDuelReplay() {
  stopReplay();
  duelReplay = null;
  if (ui.duelReplay) ui.duelReplay.hidden = true;
  if (ui.duelWatch) ui.duelWatch.hidden = true;
  if (ui.duelTick) ui.duelTick.textContent = '';
}

function setReplayButton(playing) {
  if (ui.duelPlay) ui.duelPlay.textContent = t(playing ? 'replayPause' : 'replayPlay');
}

function drawDuelFrame() {
  if (!duelReplay || !duelReplay.frames.length) return;
  const frame = duelReplay.frames[duelReplay.idx];
  const map = duelReplay.map;
  const canvas = ui.duelBoard;
  const ctx = canvas.getContext('2d');
  const w = map.width * CELL;
  const h = map.height * CELL;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  ctx.fillStyle = '#06060f';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(0,255,136,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < map.width; i++) { ctx.moveTo(i * CELL + 0.5, 0); ctx.lineTo(i * CELL + 0.5, h); }
  for (let j = 1; j < map.height; j++) { ctx.moveTo(0, j * CELL + 0.5); ctx.lineTo(w, j * CELL + 0.5); }
  ctx.stroke();
  ctx.fillStyle = '#17242e';
  for (const [x, y] of map.obstacles) ctx.fillRect(x * CELL, y * CELL, CELL - 1, CELL - 1);

  const entity = (a, color) => {
    if (!a || !a.alive) return;
    ctx.fillStyle = color;
    ctx.fillRect(a.x * CELL + 2, a.y * CELL + 2, CELL - 4, CELL - 4);
  };
  entity(frame.a, '#00ff88');
  entity(frame.b, '#ff4466');
  ui.duelTick.textContent = f('replayTick', frame.t, duelReplay.frames.length, frame.a.hp, frame.b.hp);
}

function playReplay() {
  if (!duelReplay) return;
  if (duelReplay.idx >= duelReplay.frames.length - 1) duelReplay.idx = 0;
  if (duelReplay.timer) return;
  drawDuelFrame();
  setReplayButton(true);
  duelReplay.timer = setInterval(() => {
    if (!duelReplay) return;
    duelReplay.idx++;
    if (duelReplay.idx >= duelReplay.frames.length) {
      duelReplay.idx = duelReplay.frames.length - 1;
      stopReplay();
      setReplayButton(false);
    }
    drawDuelFrame();
  }, REPLAY_MS);
}

function pauseReplay() {
  if (!duelReplay) return;
  stopReplay();
  setReplayButton(false);
}

function toggleDuelReplay() {
  if (!duelReplay) return;
  if (duelReplay.timer) pauseReplay();
  else playReplay();
}

function watchOneDuel() {
  let mine;
  let theirs;
  try {
    mine = compilePolicy();
    theirs = compilePolicy(ui.opponentEditor.value);
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  const map = selectedMap;
  let out;
  try {
    out = simulateDuel(mine, theirs, { map, recordFrames: true });
  } catch (err) {
    ui.error.textContent = f('duelFailed', err.message);
    return;
  }
  const frames = out.frames || [];
  if (!frames.length) return;
  stopReplay();
  duelReplay = { frames, idx: 0, timer: null, map, out };
  ui.duelReplay.hidden = false;
  drawDuelFrame();
  playReplay();
}

function renderAllMaps() {
  if (!ui.duelAllResult) return;
  ui.duelAllResult.innerHTML = '';
  if (!lastMulti) return;
  lastMulti.rows.forEach(({ map, out }) => {
    const row = document.createElement('div');
    row.className = 'mapline';
    const name = document.createElement('span');
    name.textContent = mapNameOf(map) + ' ';
    const stats = document.createElement('span');
    stats.textContent = f('duelAllStats', out);
    row.append(name, stats);
    ui.duelAllResult.appendChild(row);
  });
  const total = document.createElement('div');
  total.className = 'mapline total';
  total.textContent = f('duelAllSummary', lastMulti.total);
  ui.duelAllResult.appendChild(total);
}

function runDuelAll() {
  let mine;
  let theirs;
  try {
    mine = compilePolicy();
    theirs = compilePolicy(ui.opponentEditor.value);
  } catch (err) {
    ui.error.textContent = f('compileError', err.message);
    return;
  }
  stop();
  hideDuelReplay();
  ui.error.textContent = '';
  ui.duelRun.disabled = true;
  ui.duelAll.disabled = true;
  lastDuel = null;
  lastDuelMeta = null;
  lastMulti = null;
  ui.duelCard.hidden = true;
  ui.duelShareKit.hidden = true;
  ui.duelResult.textContent = '';
  ui.duelAllResult.textContent = t('duelingAll');
  setTimeout(() => {
    const t0 = performance.now();
    try {
      const per = 20;
      const rows = MAP_LIST.map((m) => ({
        map: m,
        out: simulateMatchesBetweenBalanced(mine, theirs, { count: per, map: m }),
      }));
      const total = rows.reduce((acc, { out }) => {
        acc.matches += out.matches;
        acc.aWins += out.aWins;
        acc.bWins += out.bWins;
        acc.draws += out.draws;
        return acc;
      }, { matches: 0, aWins: 0, bWins: 0, draws: 0 });
      total.winRateA = total.matches ? Math.round((total.aWins / total.matches) * 100) : 0;
      total.winRateB = total.matches ? Math.round((total.bWins / total.matches) * 100) : 0;
      total.wallMs = Math.round(performance.now() - t0);
      lastMulti = { per, rows, total };
      renderAllMaps();
    } catch (err) {
      ui.error.textContent = f('duelAllFailed', err.message);
      ui.duelAllResult.textContent = '';
    } finally {
      ui.duelRun.disabled = false;
      ui.duelAll.disabled = false;
    }
  }, 30);
}

// --- 渲染 -------------------------------------------------------------------

function draw() {
  const ctx = ui.canvas.getContext('2d');
  const w = MAP.width * CELL;
  const h = MAP.height * CELL;
  if (ui.canvas.width !== w) { ui.canvas.width = w; ui.canvas.height = h; }
  ctx.fillStyle = '#06060f';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(0,255,136,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < MAP.width; i++) { ctx.moveTo(i * CELL + 0.5, 0); ctx.lineTo(i * CELL + 0.5, h); }
  for (let j = 1; j < MAP.height; j++) { ctx.moveTo(0, j * CELL + 0.5); ctx.lineTo(w, j * CELL + 0.5); }
  ctx.stroke();
  ctx.fillStyle = '#17242e';
  for (const [x, y] of MAP.obstacles) ctx.fillRect(x * CELL, y * CELL, CELL - 1, CELL - 1);

  const entity = (a, color) => {
    if (!a || !a.alive) return;
    ctx.fillStyle = a.shieldActive ? '#88aaff' : color;
    ctx.fillRect(a.x * CELL + 2, a.y * CELL + 2, CELL - 4, CELL - 4);
    if (a.shieldActive) {
      ctx.strokeStyle = '#88aaff';
      ctx.lineWidth = 2;
      ctx.strokeRect(a.x * CELL + 1, a.y * CELL + 1, CELL - 2, CELL - 2);
    }
  };
  entity(enemy, '#ff4466');
  entity(you, '#00ff88');
}

const pct = (a) => Math.max(0, Math.round((a.hp / a.maxHp) * 100));

function updateHud() {
  if (!you) return;
  ui.hpYou.textContent = `${pct(you)}`;
  ui.hpEnemy.textContent = `${pct(enemy)}`;
  ui.barYou.style.width = `${pct(you)}%`;
  ui.barEnemy.style.width = `${pct(enemy)}%`;
  const left = Math.max(0, MATCH_MAX_MS - elapsed);
  const s = Math.ceil(left / 1000);
  ui.clock.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  ui.stats.textContent = f('stats', {
    tick,
    decisions: stats.decisions,
    invalid: stats.invalid,
    timeouts: stats.timeouts,
    avg: stats.decisions ? Math.round(stats.totalDecideMs / stats.decisions) : 0,
    max: Math.round(stats.maxDecideMs),
  });
  ui.lastAction.textContent = f('lastAction', lastAction);
  ui.shieldTag.textContent = you.shieldActive ? f('shield', you.shield) : '';
}

function populatePresets() {
  const prev = ui.preset.value;
  ui.preset.innerHTML = '';
  PRESETS.forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = lang === 'zh' ? p.labelZh : p.label;
    ui.preset.appendChild(opt);
  });
  ui.preset.value = PRESETS.some((p) => p.id === prev) ? prev : PRESETS[0].id;
}

function populateMaps() {
  const prev = (ui.mapSelect && ui.mapSelect.value) || selectedMap.id;
  ui.mapSelect.innerHTML = '';
  MAP_LIST.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = mapNameOf(m);
    ui.mapSelect.appendChild(opt);
  });
  const next = MAP_LIST.some((m) => m.id === prev) ? prev : MAP.id;
  ui.mapSelect.value = next;
  selectedMap = MAP_LIST.find((m) => m.id === next) || MAP;
}

function applyLang(next) {
  if (next === 'zh' || next === 'en') lang = next;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
  ui.lang.textContent = lang === 'zh' ? 'EN' : '中文';
  ui.lang.setAttribute('aria-label', lang === 'zh' ? 'Switch to English' : '切换到中文');
  populatePresets();
  populateMaps();
  renderOutcome();
  renderTrace();
  renderAllMaps();
  renderDailyLabel();
  renderLadder();
  if (ui.footerQuickstart) {
    ui.footerQuickstart.href = lang === 'zh' ? './quickstart.zh.html' : './quickstart.html';
  }
  if (ui.footerStrategies) {
    ui.footerStrategies.href = lang === 'zh' ? './strategies.zh.html' : './strategies.html';
  }
  updateHud();
  renderDraftStatus();
  renderHistory();
  if (duelReplay) {
    drawDuelFrame();
    setReplayButton(!!duelReplay.timer);
  }
}

// --- 启动 -------------------------------------------------------------------

function boot() {
  const $ = (id) => document.getElementById(id);
  Object.assign(ui, {
    canvas: $('board'),
    editor: $('editor'),
    draftStatus: $('draftStatus'),
    historyList: $('historyList'),
    historyClear: $('historyClear'),
    historyStatus: $('historyStatus'),
    preset: $('preset'),
    mapSelect: $('mapSelect'),
    run: $('run'),
    stop: $('stop'),
    reset: $('reset'),
    share: $('share'),
    download: $('download'),
    downloadPy: $('downloadPy'),
    simulate: $('simulate'),
    simAll: $('simAll'),
    dailyRun: $('dailyRun'),
    shareCard: $('shareCard'),
    badge: $('badge'),
    compare: $('compare'),
    compareResult: $('compareResult'),
    compareCopy: $('compareCopy'),
    compareCard: $('compareCard'),
    compareShareKit: $('compareShareKit'),
    llm: $('llm'),
    simResult: $('simResult'),
    shareStatus: $('shareStatus'),
    ladderTiers: $('ladderTiers'),
    ladderStatus: $('ladderStatus'),
    opponentEditor: $('opponentEditor'),
    duelRun: $('duelRun'),
    duelAll: $('duelAll'),
    duelResult: $('duelResult'),
    duelAllResult: $('duelAllResult'),
    duelLink: $('duelLink'),
    duelLoad: $('duelLoad'),
    duelShare: $('duelShare'),
    duelChallenge: $('duelChallenge'),
    shareKitOpen: $('shareKitOpen'),
    shareKitModal: $('shareKitModal'),
    skClose: $('skClose'),
    skLink: $('skLink'),
    skCopyLink: $('skCopyLink'),
    skX: $('skX'),
    skReddit: $('skReddit'),
    skHn: $('skHn'),
    skDiscord: $('skDiscord'),
    skCopyEmbed: $('skCopyEmbed'),
    skCopyBadge: $('skCopyBadge'),
    skEmbed: $('skEmbed'),
    skBadge: $('skBadge'),
    skStatus: $('skStatus'),
    skContext: $('skContext'),
    skLinkLabel: $('skLinkLabel'),
    skEmbedLabel: $('skEmbedLabel'),
    duelCopy: $('duelCopy'),
    duelCard: $('duelCard'),
    duelShareKit: $('duelShareKit'),
    duelWatch: $('duelWatch'),
    duelReplay: $('duelReplay'),
    duelBoard: $('duelBoard'),
    duelPlay: $('duelPlay'),
    duelTick: $('duelTick'),
    footerQuickstart: $('footerQuickstart'),
    footerStrategies: $('footerStrategies'),
    lang: $('lang'),
    error: $('error'),
    result: $('result'),
    resultText: $('resultText'),
    reason: $('reason'),
    hpYou: $('hpYou'),
    hpEnemy: $('hpEnemy'),
    barYou: $('barYou'),
    barEnemy: $('barEnemy'),
    clock: $('clock'),
    stats: $('stats'),
    lastAction: $('lastAction'),
    shieldTag: $('shieldTag'),
    traceDetails: $('traceDetails'),
    traceSummary: $('traceSummary'),
    traceList: $('traceList'),
    traceDownload: $('traceDownload'),
    traceStatus: $('traceStatus'),
  });

  populatePresets();
  ui.editor.value = SAMPLE_BALANCED;
  ui.opponentEditor.value = SAMPLE_TURTLE;
  const draft = restoreDraft();
  if (draft) {
    ui.editor.value = draft.code;
    selectedMap = MAP_LIST.find((m) => m.id === draft.mapId) || MAP;
    draftStatusKey = 'draftRestored';
  }
  const shared = codeFromHash();
  if (shared) {
    ui.editor.value = shared;
    ui.shareStatus.textContent = t('loadedShare');
  }
  const sharedOpponent = paramFromHash('vs');
  if (sharedOpponent) {
    ui.opponentEditor.value = sharedOpponent;
    ui.duelResult.textContent = t(isChallengeShare(location.hash) ? 'challengeLoaded' : 'bothLoaded');
  }
  ui.preset.addEventListener('change', () => {
    const preset = PRESETS.find((p) => p.id === ui.preset.value) || PRESETS[0];
    ui.editor.value = preset.code;
    scheduleDraftSave();
  });
  ui.mapSelect.addEventListener('change', () => {
    selectedMap = MAP_LIST.find((m) => m.id === ui.mapSelect.value) || MAP;
    ladderTier = null;
    renderLadder();
    lastDuel = null;
    lastDuelMeta = null;
    lastMulti = null;
    lastSim = null;
    ui.duelResult.textContent = '';
    ui.duelAllResult.textContent = '';
    ui.duelCard.hidden = true;
    ui.duelShareKit.hidden = true;
    hideDuelReplay();
    ui.simResult.textContent = '';
    ui.shareCard.hidden = true;
    ui.badge.disabled = true;
    lastCompare = null;
    ui.compareResult.textContent = '';
    ui.compareCopy.hidden = true;
    ui.compareCard.hidden = true;
    ui.compareShareKit.hidden = true;
    scheduleDraftSave();
  });
  ui.run.addEventListener('click', () => {
    // 手动运行 = 自由对局，退出阶梯档位的加成
    if (ladderTier) {
      ladderTier = null;
      renderLadder();
    }
    start();
  });
  ui.stop.addEventListener('click', () => { stop(); ui.reason.textContent = t('reasonStopped'); });
  ui.share.addEventListener('click', copyShareLink);
  ui.download.addEventListener('click', downloadAgent);
  ui.downloadPy.addEventListener('click', downloadPythonAgent);
  ui.simulate.addEventListener('click', simulateBatch);
  ui.simAll.addEventListener('click', simulateAllMaps);
  ui.dailyRun.addEventListener('click', runDaily);
  ui.shareCard.addEventListener('click', shareBenchCard);
  ui.badge.addEventListener('click', copyBadge);
  ui.compare.addEventListener('click', runCompare);
  ui.compareCopy.addEventListener('click', copyCompareResult);
  ui.compareCard.addEventListener('click', shareCompareCard);
  ui.compareShareKit.addEventListener('click', shareCompareToKit);
  ui.llm.addEventListener('click', copyLlmPrompt);
  ui.historyClear.addEventListener('click', clearHistory);
  ui.duelRun.addEventListener('click', runDuel);
  ui.duelAll.addEventListener('click', runDuelAll);
  ui.duelWatch.addEventListener('click', watchOneDuel);
  ui.duelPlay.addEventListener('click', toggleDuelReplay);
  ui.duelLoad.addEventListener('click', loadOpponentFromInput);
  ui.duelShare.addEventListener('click', copyDuelLink);
  ui.duelChallenge.addEventListener('click', copyChallengeLink);
  ui.shareKitOpen.addEventListener('click', () => openShareKit());
  ui.skClose.addEventListener('click', closeShareKit);
  ui.shareKitModal.querySelector('.sk-backdrop').addEventListener('click', closeShareKit);
  ui.skCopyLink.addEventListener('click', () => skCopyText(ui.skLink.value, 'skCopiedLink'));
  ui.skCopyEmbed.addEventListener('click', () => skCopyText(ui.skEmbed.value, 'skCopiedEmbed'));
  ui.skCopyBadge.addEventListener('click', () => skCopyText(ui.skBadge.value, 'skCopiedBadge'));
  ui.skDiscord.addEventListener('click', () => skCopyText(ui.skDiscord.dataset.post || '', 'skCopiedDiscord'));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !ui.shareKitModal.hidden) closeShareKit();
  });
  ui.duelCopy.addEventListener('click', copyDuelResult);
  ui.duelCard.addEventListener('click', shareDuelCard);
  ui.duelShareKit.addEventListener('click', shareDuelToKit);
  ui.traceDownload.addEventListener('click', downloadTrace);
  ui.traceDetails.addEventListener('toggle', () => {
    if (ui.traceDetails.open) renderTrace();
  });
  ui.lang.addEventListener('click', () => {
    const next = lang === 'zh' ? 'en' : 'zh';
    try { localStorage.setItem('tw-sandbox-lang', next); } catch { /* 隐私模式忽略 */ }
    applyLang(next);
  });
  ui.editor.addEventListener('input', scheduleDraftSave);
  ui.editor.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      start();
    }
  });
  ui.reset.addEventListener('click', () => {
    stop();
    hideDuelReplay();
    ended = false;
    elapsed = 0;
    tick = 0;
    lastResult = null;
    lastReasonKey = null;
    trace = [];
    ui.traceList.innerHTML = '';
    ui.traceSummary.textContent = t('traceEmpty');
    ui.traceStatus.textContent = '';
    resetStats();
    freshAgents();
    ui.result.classList.remove('show');
    ui.error.textContent = '';
    draw();
    updateHud();
  });

  window.addEventListener('pagehide', () => { if (draftTimer) saveDraftNow(); });

  freshAgents();
  resetStats();
  applyLang();
  loadHistory();
  const sharedMap = /(?:^|[#&])map=([a-z_]+)/.exec(location.hash || '');
  if (sharedMap && MAP_LIST.some((m) => m.id === sharedMap[1])) {
    ui.mapSelect.value = sharedMap[1];
    selectedMap = MAP_LIST.find((m) => m.id === sharedMap[1]);
  }

  // ?ladder=<tier>：直接把某一档发出去（已解锁才生效）
  const sharedTier = new URLSearchParams(location.search).get('ladder');
  if (sharedTier) {
    const tier = tierById(sharedTier);
    if (tier && isTierUnlocked(LADDER.indexOf(tier), ladderCleared)) {
      selectedMap = MAP_LIST.find((m) => m.id === tier.mapId) || MAP;
      ui.mapSelect.value = selectedMap.id;
      ladderTier = tier;
      ui.shareStatus.textContent = f('ladderStart', tierName(tier));
      renderLadder();
    }
  }
  if (!draft || shared || sharedMap || sharedTier) saveDraftNow();
  draw();
  updateHud();

  // 打开页面即跑一次默认策略；对比/对战/挑战分享链接直接跑对应基准
  const autoDuel = !!sharedOpponent
    && (isDuelShare(location.hash) || isChallengeShare(location.hash));
  if (isCompareShare(location.hash)) {
    setTimeout(runCompare, 120);
  } else if (autoDuel) {
    setTimeout(runDuel, 120);
  } else {
    start();
  }

  // ?daily=1：直接用今天的图与规则评估当前策略（分享「今天的 bot 挑战」用）
  if (!isCompareShare(location.hash) && !autoDuel
      && new URLSearchParams(location.search).get('daily') === '1') {
    setTimeout(runDaily, 120);
  }

  // ?share=1：落地后直接打开聚合分享弹窗（外部帖子/落地页 CTA 用）
  if (new URLSearchParams(location.search).get('share') === '1') {
    setTimeout(openShareKit, 200);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
