'use strict';

/**
 * 聚合分享工具包（沙盒 Share 弹窗与静态站共用的纯函数）
 *
 * 目标：把「我写了一个 bot → 朋友一键应战」的传播闭环压缩到一次点击：
 *   - 单向挑战链接（#vs=…&chal=1，见 shared/duelShare.js）
 *   - 对决结果回放链接（#code=…&vs=…&duel=1，见 shared/duelShare.js）
 *   - X / Reddit / Hacker News 发帖意图链接（预填文案，可带战绩）
 *   - Discord 等没有网页 intent 的平台：复制现成帖子文案
 *   - 可嵌入博客的 iframe 代码与 README 徽章 Markdown
 * 本模块不接触 DOM、剪贴板或网络，便于单测；所有 URL 均编码。
 *
 * result（可选）描述分享发起时的战绩上下文：
 *   { kind: 'duel' | 'compare', line: '已按当前语言组织好的战绩短语' }
 * line 由调用方用 i18n 格式化函数生成，本模块只负责把它织入模板。
 */

const DEFAULT_ORIGIN = 'https://bscbai.github.io/token-wars';

const POSTS = {
  en: {
    x: (url, r) => {
      if (r && r.kind === 'duel') {
        return `My Token Wars bot ${r.line}. Watch the 50-match auto-replay, then write your own decide(state) agent in JS or Python and rematch it right in the browser:\n${url}\n#AIAgents #LLM #IndieGame`;
      }
      if (r && r.kind === 'compare') {
        return `My Token Wars decide(state) bot ${r.line}. Write your own agent in JS or Python, run the same benchmark and challenge mine in the browser — no install:\n${url}\n#AIAgents #LLM #IndieGame`;
      }
      return `I built a Token Wars decide(state) bot and dared AI agents & tinkerers to beat it in 50 spawn-balanced browser duels. Write your own in JS or Python — no install, runs in the tab:\n${url}\n#AIAgents #LLM #IndieGame`;
    },
    discord: (url, r) => {
      if (r && r.kind === 'duel') {
        return `My Token Wars bot just ${r.line}! Open the 50-match replay, then challenge it with your own JS/Python decide(state) agent — no install:\n${url}`;
      }
      if (r && r.kind === 'compare') {
        return `My Token Wars bot just ${r.line}! Benchmark your own decide(state) agent against the same five reference AIs, then challenge mine — free, no install:\n${url}`;
      }
      return `Come beat my Token Wars bot! Write a decide(state) agent in JS/Python (or let ChatGPT/Claude draft one) and it auto-duels mine over 50 balanced matches in your browser — no install:\n${url}`;
    },
    redditTitle: (url, r) => {
      if (r && r.kind === 'duel') {
        return `My decide(state) bot just ${r.line} in a 50-match browser AI duel — watch the replay or build your own challenger`;
      }
      if (r && r.kind === 'compare') {
        return `My decide(state) bot just ${r.line} in this browser AI-arena benchmark — benchmark your own agent and challenge it`;
      }
      return 'I built a browser AI-arena: write a decide(state) bot and challenge mine (free, no install)';
    },
    hnTitle: (url, r) => {
      if (r && r.kind === 'duel') {
        return `Token Wars: my decide(state) bot just ${r.line} in a 50-match browser duel (JS/Python, no install)`;
      }
      if (r && r.kind === 'compare') {
        return `Token Wars benchmark: my decide(state) bot just ${r.line} (100 matches, JS/Python, in-browser)`;
      }
      return 'Token Wars – Write a decide(state) AI agent and duel my bot in the browser';
    },
  },
  zh: {
    x: (url, r) => {
      if (r && r.kind === 'duel') {
        return `我的 Token Wars bot 刚刚${r.line}。打开链接可看自动复现的整场对战；也可以用 JS/Python 写一个 decide(state) 智能体，直接在浏览器里向它应战：\n${url}\n#AIAgents #LLM #独立游戏`;
      }
      if (r && r.kind === 'compare') {
        return `我的 Token Wars decide(state) bot 刚刚${r.line}。用 JS/Python 写一个你自己的智能体，就能在浏览器里跑同样的基准并挑战我的 bot，无需安装：\n${url}\n#AIAgents #LLM #独立游戏`;
      }
      return `我给 Token Wars 写了个 decide(state) bot，欢迎 AI 爱好者来 50 场出生点平衡对战里打败它。JS/Python 都能写，浏览器直接跑、无需安装：\n${url}\n#AIAgents #LLM #独立游戏`;
    },
    discord: (url, r) => {
      if (r && r.kind === 'duel') {
        return `我的 Token Wars bot 刚刚${r.line}！打开就能看 50 场对战复现；用 JS/Python 写个 decide(state) 智能体即可向它应战，无需安装：\n${url}`;
      }
      if (r && r.kind === 'compare') {
        return `我的 Token Wars bot 刚刚${r.line}！你也可以让自己的 decide(state) 智能体挑战同样的五个参考 AI，再来和我的 bot 对战——免费免安装：\n${url}`;
      }
      return `来挑战我的 Token Wars bot！用 JS/Python 写一个 decide(state) 智能体（也可以让 ChatGPT/Claude 帮你写），打开链接就会在浏览器里和我的 bot 自动打 50 场平衡对战，无需安装：\n${url}`;
    },
    redditTitle: (url, r) => {
      if (r && r.kind === 'duel') {
        return `浏览器 AI 竞技场：我的 decide(state) bot 刚刚${r.line}——来看对战复现，或写个自己的 bot 应战`;
      }
      if (r && r.kind === 'compare') {
        return `我的 decide(state) bot 刚刚${r.line}——你也能跑同样的基准并写个 bot 挑战它（免费免安装）`;
      }
      return '我做了个浏览器 AI 竞技场：写一个 decide(state) bot 就能挑战我的 bot（免费免安装）';
    },
    hnTitle: (url, r) => {
      if (r && r.kind === 'duel') {
        return `Token Wars：我的 decide(state) bot 刚刚${r.line}（50 场浏览器对战，JS/Python 免安装）`;
      }
      if (r && r.kind === 'compare') {
        return `Token Wars 基准：我的 decide(state) bot 刚刚${r.line}（100 场，JS/Python 浏览器直接跑）`;
      }
      return 'Token Wars — 在浏览器里写 decide(state) AI 智能体并和我的 bot 对战';
    },
  },
};

/** 校验战绩上下文；任何不合法输入都安全退化为通用挑战文案 */
function normalizeResult(result) {
  if (!result || typeof result !== 'object') return null;
  if (result.kind !== 'duel' && result.kind !== 'compare') return null;
  if (typeof result.line !== 'string' || !result.line.trim()) return null;
  return { kind: result.kind, line: result.line.trim() };
}

function postCopy(lang, kind, url, result) {
  const table = POSTS[lang] || POSTS.en;
  const fallback = POSTS.en;
  const fn = table[kind] || fallback[kind];
  const r = normalizeResult(result);
  return typeof fn === 'function' ? fn(url, r) : String(fn || '');
}

/** X/Twitter 意图链接：文案内已含 URL */
function buildXShareUrl(lang, challengeUrl, result) {
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(postCopy(lang, 'x', challengeUrl, result))}`;
}

/** Reddit 提交意图 */
function buildRedditShareUrl(lang, challengeUrl, result) {
  const title = postCopy(lang, 'redditTitle', challengeUrl, result);
  return `https://www.reddit.com/submit?url=${encodeURIComponent(challengeUrl)}&title=${encodeURIComponent(title)}`;
}

/** Hacker News 提交意图 */
function buildHnShareUrl(lang, challengeUrl, result) {
  const title = postCopy(lang, 'hnTitle', challengeUrl, result);
  return `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(challengeUrl)}&t=${encodeURIComponent(title)}`;
}

/** 没有网页分享 intent 的社区（Discord/微信/即刻等）：返回可直接粘贴的帖子 */
function buildCommunityPost(lang, challengeUrl, result) {
  return postCopy(lang, 'discord', challengeUrl, result);
}

/**
 * 聚合所有可分享目标。
 * @param {{url:string, lang?:string, result?:{kind:'duel'|'compare', line:string}}} options
 *        url 通常是 buildChallengeShareUrl 或 buildDuelShareUrl 的结果
 */
function buildShareTargets(options = {}) {
  const url = String(options.url || '');
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  if (!url) throw new Error('buildShareTargets requires a challenge url');
  const result = normalizeResult(options.result);
  return {
    lang,
    url,
    result,
    x: buildXShareUrl(lang, url, result),
    reddit: buildRedditShareUrl(lang, url, result),
    hackernews: buildHnShareUrl(lang, url, result),
    communityPost: buildCommunityPost(lang, url, result),
  };
}

/** 可粘贴到博客/论坛的 iframe 嵌入代码（挑战页打开即自动对战） */
function buildEmbedCode(challengeUrl) {
  const safe = String(challengeUrl || '').replace(/"/g, '%22');
  return `<iframe src="${safe}" title="Token Wars bot challenge" width="420" height="780" `
    + 'style="max-width:100%;border:1px solid #1d2b3a;border-radius:12px" loading="lazy"></iframe>';
}

/** README/文档徽章 Markdown：徽章图 + 单向挑战链接 */
function buildChallengeBadge(challengeUrl) {
  const img = 'https://img.shields.io/badge/Token_Wars-%E2%96%B6_Challenge_this_bot-00ff88';
  return `[![Token Wars bot challenge](${img})](${challengeUrl})`;
}

module.exports = {
  DEFAULT_ORIGIN,
  POSTS,
  normalizeResult,
  postCopy,
  buildXShareUrl,
  buildRedditShareUrl,
  buildHnShareUrl,
  buildCommunityPost,
  buildShareTargets,
  buildEmbedCode,
  buildChallengeBadge,
};
