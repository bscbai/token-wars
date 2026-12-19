'use strict';

/**
 * 聚合分享工具包（沙盒 Share 弹窗与静态站共用的纯函数）
 *
 * 目标：把「我写了一个 bot → 朋友一键应战」的传播闭环压缩到一次点击：
 *   - 单向挑战链接（#vs=…&chal=1，见 shared/duelShare.js）
 *   - X / Reddit / Hacker News 发帖意图链接（预填文案）
 *   - Discord 等没有网页 intent 的平台：复制现成帖子文案
 *   - 可嵌入博客的 iframe 代码与 README 徽章 Markdown
 * 本模块不接触 DOM、剪贴板或网络，便于单测；所有 URL 均编码。
 */

const DEFAULT_ORIGIN = 'https://bscbai.github.io/token-wars';

const POSTS = {
  en: {
    x: (url) => `I built a Token Wars decide(state) bot and dared AI agents & tinkerers to beat it in 50 spawn-balanced browser duels. Write your own in JS or Python — no install, runs in the tab:\n${url}\n#AIAgents #LLM #IndieGame`,
    discord: (url) => `Come beat my Token Wars bot! Write a decide(state) agent in JS/Python (or let ChatGPT/Claude draft one) and it auto-duels mine over 50 balanced matches in your browser — no install:\n${url}`,
    redditTitle: 'I built a browser AI-arena: write a decide(state) bot and challenge mine (free, no install)',
    hnTitle: 'Token Wars – Write a decide(state) AI agent and duel my bot in the browser',
  },
  zh: {
    x: (url) => `我给 Token Wars 写了个 decide(state) bot，欢迎 AI 爱好者来 50 场出生点平衡对战里打败它。JS/Python 都能写，浏览器直接跑、无需安装：\n${url}\n#AIAgents #LLM #独立游戏`,
    discord: (url) => `来挑战我的 Token Wars bot！用 JS/Python 写一个 decide(state) 智能体（也可以让 ChatGPT/Claude 帮你写），打开链接就会在浏览器里和我的 bot 自动打 50 场平衡对战，无需安装：\n${url}`,
    redditTitle: '我做了个浏览器 AI 竞技场：写一个 decide(state) bot 就能挑战我的 bot（免费免安装）',
    hnTitle: 'Token Wars — 在浏览器里写 decide(state) AI 智能体并和我的 bot 对战',
  },
};

function postCopy(lang, kind, url) {
  const table = POSTS[lang] || POSTS.en;
  const fallback = POSTS.en;
  const fn = table[kind] || fallback[kind];
  return typeof fn === 'function' ? fn(url) : String(fn || '');
}

/** X/Twitter 意图链接：文案内已含 URL */
function buildXShareUrl(lang, challengeUrl) {
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(postCopy(lang, 'x', challengeUrl))}`;
}

/** Reddit 提交意图 */
function buildRedditShareUrl(lang, challengeUrl) {
  const title = postCopy(lang, 'redditTitle', challengeUrl);
  return `https://www.reddit.com/submit?url=${encodeURIComponent(challengeUrl)}&title=${encodeURIComponent(title)}`;
}

/** Hacker News 提交意图 */
function buildHnShareUrl(lang, challengeUrl) {
  const title = postCopy(lang, 'hnTitle', challengeUrl);
  return `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(challengeUrl)}&t=${encodeURIComponent(title)}`;
}

/** 没有网页分享 intent 的社区（Discord/微信/即刻等）：返回可直接粘贴的帖子 */
function buildCommunityPost(lang, challengeUrl) {
  return postCopy(lang, 'discord', challengeUrl);
}

/**
 * 聚合所有可分享目标。
 * @param {{url:string, lang?:string}} options url 通常是 buildChallengeShareUrl 的结果
 */
function buildShareTargets(options = {}) {
  const url = String(options.url || '');
  const lang = options.lang === 'zh' ? 'zh' : 'en';
  if (!url) throw new Error('buildShareTargets requires a challenge url');
  return {
    lang,
    url,
    x: buildXShareUrl(lang, url),
    reddit: buildRedditShareUrl(lang, url),
    hackernews: buildHnShareUrl(lang, url),
    communityPost: buildCommunityPost(lang, url),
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
  postCopy,
  buildXShareUrl,
  buildRedditShareUrl,
  buildHnShareUrl,
  buildCommunityPost,
  buildShareTargets,
  buildEmbedCode,
  buildChallengeBadge,
};
