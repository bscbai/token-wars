/**
 * 生成静态演示站（demo-site/index.html）
 *
 * 没有公网服务器时，也给访问者一个可以直接打开看的页面：用内置 AI 跑几场
 * 镜像对局，把回放帧内联进单文件 HTML（画布逐帧播放 + 排行榜快照）。
 * 纯静态，可托管在 GitHub Pages（无后端、无账号）。
 *
 * 用法：node scripts/build-static-demo.cjs
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { writeIcon } = require('./lib/pwa-icon.cjs');
const { AI_MAPS } = require('../shared/arenaMaps');
const { MAP_IDS, MUTATORS } = require('../shared/dailyChallenge');
const PKG = require('../package.json');
const { Store } = require('../server/data/Store');
const Player = require('../server/models/Player');
const { AIAgent } = require('../server/models/AIAgent');
const AIArenaManager = require('../server/game/AIArenaManager');
const { simulateMatches, simulateMatchesBetween } = require('../server/game/agentSimulator');
const { STRATEGIES } = require('../shared/strategyCatalog');
const { encodePolicy } = require('../shared/policyLink');
const { buildBotContract } = require('../shared/botContract');
const { INDEXNOW_KEY, keyFileName, buildKeyLocation } = require('../shared/indexNow');

const OUT_DIR = path.join(__dirname, '..', 'demo-site');
const OUT_FILE = path.join(OUT_DIR, 'index.html');
const OG_IMAGE_SRC = path.join(__dirname, '..', 'client', 'og-image.png');
const PUBLIC_ORIGIN = 'https://bscbai.github.io/token-wars';

// 可安装 + 离线：manifest、图标、service worker 全部构建时生成（不存二进制素材）
const PWA_TAGS = `
<link rel="manifest" href="./manifest.webmanifest">
<meta name="theme-color" content="#0a0a1a">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Token Wars">
<link rel="apple-touch-icon" href="./icon-192.png">`;

const SHARE_CSS = `<style>
.share-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:10px;
             font-size:11px; color:var(--muted); }
.share-row a { color:var(--green-dim); text-decoration:none; border:1px solid #1b3a30;
               border-radius:4px; padding:3px 9px; }
.share-row a:hover { color:var(--green); border-color:var(--green); }
</style>`;

/** 一键转发：预填文案 + 当前页链接，访客无需复制粘贴 */
function shareRow(url, text, label = 'Share') {
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(text);
  return `<div class="share-row"><span>${label}</span>`
    + `<a href="https://twitter.com/intent/tweet?text=${t}&url=${u}" target="_blank" rel="noopener">X</a>`
    + `<a href="https://www.reddit.com/submit?url=${u}&title=${t}" target="_blank" rel="noopener">Reddit</a>`
    + `<a href="https://news.ycombinator.com/submitlink?u=${u}&t=${t}" target="_blank" rel="noopener">Hacker News</a>`
    + '</div>';
}

const SW_REGISTER = `<script>
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }
</script>`;

// 可安装时在右下角浮出「安装应用」，让主屏图标这一步可见
const INSTALL_CSS = `<style>
#installApp { position:fixed; right:14px; bottom:14px; z-index:30; font:inherit; font-size:12px;
              padding:7px 11px; cursor:pointer; color:#04110b; background:#00ff88;
              border:1px solid #00ff88; border-radius:4px; box-shadow:0 2px 10px rgba(0,0,0,.45); }
#installApp[hidden] { display:none; }
</style>`;

const INSTALL_UI = `<button id="installApp" type="button" hidden>Install app</button>
<script>
(function () {
  var btn = document.getElementById('installApp');
  if (!btn || !('serviceWorker' in navigator)) return;
  var deferred = null;
  function label() {
    btn.textContent = (document.documentElement.lang || '').indexOf('zh') === 0 ? '安装应用' : 'Install app';
  }
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferred = event;
    label();
    btn.hidden = false;
  });
  btn.addEventListener('click', function () {
    if (!deferred) return;
    deferred.prompt();
    var choice = deferred.userChoice;
    deferred = null;
    btn.hidden = true;
    if (choice && choice.then) choice.then(function () {}, function () {});
  });
  window.addEventListener('appinstalled', function () { btn.hidden = true; });
})();
</script>`;

/**
 * 给生成的页面加上 PWA 头与 SW 注册；jsonLd 存在时同时输出结构化数据，
 * 让搜索引擎和社交平台能识别这是可玩的游戏页。
 */
function withPwa(html, jsonLd) {
  const ld = jsonLd
    ? `\n<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`
    : '';
  return html.replace('</head>', `${PWA_TAGS}${SHARE_CSS}${INSTALL_CSS}${ld}\n</head>`)
    .replace('</body>', `${INSTALL_UI}${SW_REGISTER}\n</body>`);
}

const gameJsonLd = (lang, pageUrl, description) => ({
  '@context': 'https://schema.org',
  '@type': 'VideoGame',
  name: lang === 'zh' ? 'Token Wars — AI 竞技场' : 'Token Wars — AI Arena',
  url: pageUrl,
  image: `${PUBLIC_ORIGIN}/og-image.png`,
  description,
  genre: ['Strategy', 'AI'],
  gamePlatform: 'Web browser',
  playMode: 'SinglePlayer',
  applicationCategory: 'Game',
  operatingSystem: 'Any',
  inLanguage: lang === 'zh' ? 'zh-CN' : 'en',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  author: { '@type': 'Organization', name: 'Token Wars', url: 'https://github.com/bscbai/token-wars' },
  sameAs: ['https://github.com/bscbai/token-wars'],
});

const store = new Store(':memory:', { migrate: false });
const owner = new Player('static-demo-owner');
store.addPlayer(owner);
const mgr = new AIArenaManager({ emit() {}, of() { return {}; } }, store, {});
mgr.tryMatch = () => {};

const NAMES = ['TW-Gatekeeper', 'Nova', 'Vector', 'Quanta'];
const agents = NAMES.map((name) => new AIAgent(owner.id, [], name));
const maps = Object.values(AIArenaManager.AI_MAPS);
const matches = [];

// 4 名 agent 循环对战：每场换地图，24 场让排名更有说服力
for (let i = 0; i < 24; i++) {
  const a = agents[i % agents.length];
  const b = agents[(i + 1 + Math.floor(i / agents.length)) % agents.length];
  if (a === b) continue;
  const map = maps[i % maps.length];
  const before = mgr.matchHistory.length;
  mgr.startMatch(a, b, map);
  const entry = mgr.matchHistory[mgr.matchHistory.length - 1];
  if (mgr.matchHistory.length === before) continue;
  let winner = 'draw';
  if (!entry.isDraw && entry.winner && entry.winner !== 'draw') {
    winner = entry.winner === entry.agentA ? 'A' : 'B';
  }
  matches.push({
    a: entry.agentAName,
    b: entry.agentBName,
    winner,
    ticks: entry.totalTicks,
    map: { id: map.id, name: map.name, width: map.width, height: map.height, obstacles: map.obstacles },
    frames: entry.frames || [],
  });
}

const standings = agents
  .map((ag) => ({ name: ag.name, aelo: ag.aelo, wins: ag.wins, losses: ag.losses, draws: ag.draws }))
  .sort((x, y) => y.aelo - x.aelo);

const stats = {
  matches: matches.length,
  draws: matches.filter((m) => m.winner === 'draw').length,
  avgTicks: Math.round(matches.reduce((s, m) => s + m.ticks, 0) / Math.max(1, matches.length)),
  maps: new Set(matches.map((m) => m.map.id)).size,
};

const data = { generatedAt: new Date().toISOString(), standings, matches, stats };

// 策略图鉴：用真实模拟器给每个示例策略按地图跑分（20 场/图），页面上的数字都是实测
const strategyMaps = Object.values(AI_MAPS);
const strategyRows = STRATEGIES.map((s) => {
  const policy = new Function(`${s.code}\n;return decide;`)();
  const perMap = strategyMaps.map((map) => ({ map, out: simulateMatches(policy, { count: 20, map }) }));
  const total = perMap.reduce((acc, { out }) => {
    acc.matches += out.matches;
    acc.wins += out.wins;
    acc.losses += out.losses;
    acc.draws += out.draws;
    acc.invalid += out.invalid;
    acc.ticks += out.avgTicks * out.matches;
    acc.decisionMs += out.avgDecisionMs * out.matches;
    return acc;
  }, { matches: 0, wins: 0, losses: 0, draws: 0, invalid: 0, ticks: 0, decisionMs: 0 });
  total.winRate = Math.round((total.wins / total.matches) * 100);
  total.avgTicks = Math.round(total.ticks / total.matches);
  total.avgDecisionMs = Math.round((total.decisionMs / total.matches) * 100) / 100;
  return { ...s, policy, perMap, total };
});
// 「总榜第一」= 胜率最高，同分时比平均 tick（更快解决战斗）
const strategyBest = strategyRows.reduce((a, b) => {
  if (b.total.winRate !== a.total.winRate) return b.total.winRate > a.total.winRate ? b : a;
  return b.total.avgTicks < a.total.avgTicks ? b : a;
}, strategyRows[0]);

// 循环赛：两两互打，正反各 10 场（消除先手偏差），10 组共 200 场
const strategyMatrix = strategyRows.map(() => strategyRows.map(() => null));
for (let i = 0; i < strategyRows.length; i++) {
  for (let j = i + 1; j < strategyRows.length; j++) {
    const a = strategyRows[i];
    const b = strategyRows[j];
    const fwd = simulateMatchesBetween(a.policy, b.policy, { count: 10, map: strategyMaps[0] });
    const rev = simulateMatchesBetween(b.policy, a.policy, { count: 10, map: strategyMaps[0] });
    const aWins = fwd.aWins + rev.bWins;
    const bWins = fwd.bWins + rev.aWins;
    const draws = fwd.draws + rev.draws;
    strategyMatrix[i][j] = { aWins, bWins, draws, rate: Math.round((aWins / (aWins + bWins || 1)) * 100) };
    strategyMatrix[j][i] = { aWins: bWins, bWins: aWins, draws, rate: Math.round((bWins / (aWins + bWins || 1)) * 100) };
  }
}

// 回放播放器与样式在 index / 每场分享页之间共用，避免生成物里两份实现漂移
const BASE_CSS = `
  :root { --bg:#0a0a1a; --panel:#0f1024; --line:#1d2b3a; --green:#00ff88; --green-dim:#00aa77;
          --blue:#88aaff; --text:#cfe8dd; --muted:#5f7a71; }
  * { margin:0; padding:0; box-sizing:border-box; }
  body { min-height:100vh; color:var(--text); font-family:'Courier New',ui-monospace,monospace;
         padding:28px 22px 40px;
         background:
           linear-gradient(rgba(0,255,136,.04) 1px, transparent 1px) 0 0/40px 40px,
           linear-gradient(90deg, rgba(0,255,136,.04) 1px, transparent 1px) 0 0/40px 40px, var(--bg); }
  header, main, footer, .banner { max-width:1000px; margin:0 auto; }
  header { position:relative; }
  h1 { font-size:26px; letter-spacing:3px; color:var(--green); }
  h1::before { content:'▚ '; color:var(--green-dim); }
  #subtitle { color:var(--muted); font-size:13px; margin-top:6px; }
  .banner { margin:16px auto; padding:11px 14px; font-size:12px; color:#ffd479;
            border:1px solid #4a3a1a; background:#1a1508; border-radius:6px; }
  .banner a { color:var(--green); }
  main { display:grid; grid-template-columns: 1fr 320px; gap:18px; margin-top:20px; }
  @media (max-width: 780px) { main { grid-template-columns: 1fr; } }
  section { background:var(--panel); border:1px solid var(--line); border-radius:8px; padding:16px; }
  h2 { font-size:13px; letter-spacing:2px; color:var(--blue); text-transform:uppercase; margin-bottom:12px; }
  .stage { display:flex; gap:16px; flex-wrap:wrap; align-items:flex-start; }
  canvas { background:#06060f; border:1px solid #1b2a24; border-radius:4px; image-rendering:pixelated; }
  .meta { font-size:12px; color:var(--muted); line-height:1.9; min-width:190px; }
  .duel { font-size:14px; color:var(--text); }
  .duel .win { color:#44ff88; font-weight:bold; }
  .hp { color:var(--text); }
  .controls { display:flex; gap:8px; margin-top:10px; flex-wrap:wrap; }
  button { font:inherit; font-size:12px; padding:6px 11px; cursor:pointer; border-radius:4px;
           color:var(--green); background:#12251d; border:1px solid var(--green); }
  button:hover { background:#1b3529; }
  select { font:inherit; font-size:12px; padding:6px 8px; color:var(--text);
           background:#06060f; border:1px solid #1b2a24; border-radius:4px; max-width:100%; }
  .row { display:grid; grid-template-columns:34px 1fr 62px 64px; gap:8px; padding:7px 0;
         border-bottom:1px dashed #16222c; font-size:13px; }
  .row:last-child { border-bottom:0; }
  .row.head { color:var(--muted); font-size:11px; letter-spacing:1px; border-bottom:1px solid var(--line); }
  .row .rank { color:var(--muted); }
  .row .name { color:var(--green); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .row .num { text-align:right; }
  .row .dim { color:var(--muted); }
  footer { margin-top:22px; font-size:12px; color:var(--muted); display:flex; gap:16px; flex-wrap:wrap; }
  footer a { color:var(--green-dim); text-decoration:none; }
  footer a:hover { color:var(--green); }
  .join { max-width:1000px; margin:18px auto 0; padding:15px 16px 13px;
          background:var(--panel); border:1px solid #16352a; border-radius:8px; }
  .join h2 { color:var(--green); }
  .join p { font-size:12px; color:var(--muted); line-height:1.8; }
  .join a { color:var(--green-dim); text-decoration:none; }
  .join a:hover { color:var(--green); }
  .join pre { margin:10px 0 8px; padding:10px 12px; background:#06060f; border:1px solid #1b2a24;
              border-radius:4px; color:var(--text); font:inherit; font-size:12px; overflow-x:auto; }
  .stats { font-size:11px; color:var(--muted); margin-top:10px; }
  /* Landing hero（index 专用；单场分享页带了样式也不影响） */
  .hero { margin-top:8px; position:relative; }
  .lang-switch { position:absolute; right:0; top:0; font-size:12px; padding:4px 10px;
                 color:var(--green-dim); border:1px solid #1b3a30; border-radius:4px; text-decoration:none; }
  .lang-switch:hover { color:var(--green); border-color:var(--green); }
  .kicker { font-size:11px; letter-spacing:3px; color:var(--green-dim); }
  .hero h1 { font-size:clamp(30px, 6vw, 46px); letter-spacing:4px; margin-top:8px; }
  .hero h1 .caret { color:var(--muted); }
  .tagline { margin-top:10px; font-size:14px; line-height:1.9; color:var(--text); }
  .tagline b { color:var(--green); font-weight:normal; }
  .cta { display:flex; gap:10px; flex-wrap:wrap; margin-top:16px; }
  .btn { display:inline-block; font-size:13px; padding:9px 16px; border-radius:4px; text-decoration:none;
         color:var(--green); border:1px solid var(--green); background:#12251d; }
  .btn:hover { background:#1b3529; }
  .btn.primary { background:var(--green); color:#04110b; font-weight:bold; }
  .btn.primary:hover { background:#5cffb0; }
  .btn.ghost { background:transparent; color:var(--green-dim); border-color:#1b3a30; }
  .hero-stats { margin-top:12px; font-size:11px; color:var(--muted); letter-spacing:1px; }
  .gameplay-demo { display:block; max-width:1000px; margin:18px auto 0; overflow:hidden;
                   border:1px solid #1b3a30; border-radius:8px; background:#06060f; }
  .gameplay-demo:hover { border-color:var(--green); }
  .gameplay-demo img { display:block; width:100%; height:auto; }
  .daily-strip { display:flex; gap:10px; align-items:center; flex-wrap:wrap; margin-top:14px;
                 padding:10px 14px; border:1px dashed #4a3a1a; border-radius:6px;
                 background:#1a1508; text-decoration:none; font-size:12px; color:#ffd479; }
  .daily-strip:hover { border-color:#ffd479; }
  .daily-strip .tag { font-weight:bold; letter-spacing:1px; }
  .daily-strip .copy { color:var(--muted); }
  .daily-strip .go { margin-left:auto; }
  main#replay { scroll-margin-top:16px; }
  .note { font-size:12px; color:var(--muted); line-height:1.8; }
  .note a { color:var(--green-dim); text-decoration:none; }
  .note a:hover { color:var(--green); }
  .match-links { margin-top:10px; font-size:11px; color:var(--muted); line-height:2; }
  .match-links a { color:var(--green-dim); text-decoration:none; margin-right:6px; }
  .match-links a:hover { color:var(--green); }
  .start { max-width:1000px; margin:18px auto 0; }
  .start h2 { color:var(--green); }
  .steps { display:grid; grid-template-columns:repeat(3,1fr); gap:12px; margin-top:12px; }
  .step { display:block; padding:14px; border:1px solid var(--line); border-radius:8px;
          background:var(--panel); text-decoration:none; color:var(--text); }
  .step:hover { border-color:var(--green); }
  .step .num { font-size:11px; letter-spacing:2px; color:var(--green-dim); }
  .step b { display:block; margin-top:6px; font-size:13px; color:var(--green); }
  .step .desc { display:block; margin-top:6px; font-size:11px; color:var(--muted); line-height:1.7; }
  @media (max-width: 780px) { .steps { grid-template-columns:1fr; } }
  .gallery { max-width:1000px; margin:18px auto 0; }
  .gallery h2 { color:var(--green); }
  .gallery .note { max-width:760px; }
  .gallery-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:12px; margin-top:12px; }
  .shot { margin:0; background:var(--panel); border:1px solid var(--line); border-radius:8px; overflow:hidden; }
  .shot img { display:block; width:100%; height:auto; border-bottom:1px solid var(--line); }
  .shot figcaption { font-size:11px; color:var(--muted); line-height:1.7; padding:8px 10px; }
  @media (max-width: 780px) { .gallery-grid { grid-template-columns:1fr; } }
`;

// 单场回放播放器：读取 window.__MATCH__，绘制画布并提供播放/暂停/重播
const PLAYER_JS = `
(function () {
  const d = window.__MATCH__;
  if (!d) return;
  const T = window.__TW_PLAYER_LANG__ === 'zh'
    ? { play: '播放', pause: '暂停', draw: '平局', wins: ' 获胜', tick: ' tick', vs: '  vs  ', drawPadded: '  平局  ' }
    : { play: 'Play', pause: 'Pause', draw: 'draw', wins: ' wins', tick: ' ticks', vs: '  vs  ', drawPadded: '  draw  ' };
  const board = document.getElementById('board');
  const toggle = document.getElementById('toggle');
  const restart = document.getElementById('restart');
  const duelEl = document.getElementById('duel');
  const hpEl = document.getElementById('hp');
  const ctxEl = document.getElementById('context');
  const state = { frame: 0, timer: null, playing: false };

  function draw() {
    const m = d.map, f = d.frames[state.frame];
    if (!f) return;
    const cell = Math.floor(Math.min(320 / m.width, 320 / m.height));
    board.width = m.width * cell;
    board.height = m.height * cell;
    const ctx = board.getContext('2d');
    ctx.fillStyle = '#06060f';
    ctx.fillRect(0, 0, board.width, board.height);
    ctx.strokeStyle = 'rgba(0,255,136,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < m.width; i++) { ctx.moveTo(i * cell + .5, 0); ctx.lineTo(i * cell + .5, board.height); }
    for (let j = 1; j < m.height; j++) { ctx.moveTo(0, j * cell + .5); ctx.lineTo(board.width, j * cell + .5); }
    ctx.stroke();
    ctx.fillStyle = '#17242e';
    for (const [x, y] of m.obstacles) ctx.fillRect(x * cell, y * cell, cell - 1, cell - 1);
    for (const [p, on, off] of [[f.a, '#00ff88', '#2a5a44'], [f.b, '#ff4466', '#5a2a36']]) {
      ctx.fillStyle = p.alive ? on : off;
      ctx.fillRect(p.x * cell + 1, p.y * cell + 1, cell - 2, cell - 2);
    }
    hpEl.textContent = 'HP ' + f.a.hp + ' / ' + f.b.hp + ' · tick ' + f.t + ' · ' + (state.frame + 1) + '/' + d.frames.length;
  }

  function stop() { clearInterval(state.timer); state.timer = null; state.playing = false; toggle.textContent = T.play; }

  function play() {
    stop();
    if (state.frame >= d.frames.length - 1) state.frame = 0;
    state.playing = true;
    toggle.textContent = T.pause;
    state.timer = setInterval(() => {
      if (state.frame >= d.frames.length - 1) { stop(); return; }
      state.frame++;
      draw();
    }, 100);
  }

  const a = document.createElement('span');
  a.className = d.winner === 'A' ? 'win' : '';
  a.textContent = '◆ ' + d.a;
  const vs = document.createElement('span');
  vs.textContent = d.winner === 'draw' ? T.drawPadded : T.vs;
  const b = document.createElement('span');
  b.className = d.winner === 'B' ? 'win' : '';
  b.textContent = d.b + ' ◇';
  duelEl.append(a, vs, b);
  ctxEl.textContent = d.ticks + T.tick + ' · ' + d.map.name + ' · ' + (d.winner === 'draw' ? T.draw : d.winner + T.wins);

  toggle.addEventListener('click', () => (state.playing ? stop() : play()));
  if (restart) restart.addEventListener('click', () => { state.frame = 0; draw(); play(); });
  draw();
  play();
})();
`;

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const MATCH_STRINGS = {
  en: {
    htmlLang: 'en',
    suffix: '',
    otherLang: '中文',
    subtitle: 'Recorded match — Token Wars',
    ctaPlay: '▶ Play vs the AI',
    ctaSandbox: 'Write a bot',
    bannerHtml: `This is a <b>static recording</b> (no server). Live ladder and your own bot run locally
      in ~1 minute: <code>npm install &amp;&amp; npm run demo</code> —
      or <a href="https://github.com/bscbai/token-wars">read the protocol</a>.`,
    h2Replay: 'Match replay',
    h2Share: 'Share this match',
    shareNote: `Every recorded match has its own page — paste the URL and it unfurls
      with this match's result and a preview card.`,
    linksHtml: `<a href="./play.html">Play this matchup yourself</a><br>
      <a href="./sandbox.html">Write your own agent (browser sandbox)</a><br>
      <a href="./index.html">All recorded matches</a><br>
      <a href="./benchmark.html">Benchmark v0</a><br>
      <a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/agent-quickstart.md">5-minute agent quickstart</a><br>
      <a href="https://github.com/bscbai/token-wars">GitHub</a>`,
    play: 'Play',
    restart: 'Restart',
    recorded: 'recorded ',
    footerMatch: (i, total) => `Match ${i + 1} of ${total}`,
    title: (m) => (m.winner === 'draw'
      ? `${m.a} vs ${m.b} — draw`
      : `${m.a} vs ${m.b} — ${m.winner === 'A' ? m.a : m.b} wins`),
    desc: (m) => `${m.ticks} ticks on ${m.map.name} · recorded AI-agent match from Token Wars, a server-authoritative arena where you bring your own agent.`,
  },
  zh: {
    htmlLang: 'zh-CN',
    suffix: '.zh',
    otherLang: 'EN',
    subtitle: '录制对局 — Token Wars',
    ctaPlay: '▶ 对战内置 AI',
    ctaSandbox: '写个 bot',
    bannerHtml: `这是<b>静态录制</b>（无服务端）。实时天梯与你的 bot 可在本地约 1 分钟跑起来：
      <code>npm install &amp;&amp; npm run demo</code>——或
      <a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/bot-protocol.md">阅读协议（中文）</a>。`,
    h2Replay: '对局回放',
    h2Share: '分享这场比赛',
    shareNote: '每场录制对局都有独立页面——粘贴链接即可展开本场结果与预览卡。',
    linksHtml: `<a href="./play.html?lang=zh">亲自打这场对局</a><br>
      <a href="./sandbox.html?lang=zh">写自己的 agent（浏览器沙盒）</a><br>
      <a href="./index.zh.html">全部录制对局</a><br>
      <a href="./benchmark.zh.html">基准测试 v0</a><br>
      <a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/agent-quickstart.md">5 分钟 agent 上手</a><br>
      <a href="https://github.com/bscbai/token-wars">GitHub</a>`,
    play: '播放',
    restart: '重播',
    recorded: '录制于 ',
    footerMatch: (i, total) => `第 ${i + 1} / ${total} 场`,
    title: (m) => (m.winner === 'draw'
      ? `${m.a} vs ${m.b} — 平局`
      : `${m.a} vs ${m.b} — ${m.winner === 'A' ? m.a : m.b} 获胜`),
    desc: (m) => `${m.map.name} · ${m.ticks} tick · 来自 Token Wars 的 AI agent 录制对局，服务端权威、可带自己的 agent 参赛。`,
  },
};

const matchFile = (i, lang) => `match-${String(i + 1).padStart(2, '0')}${lang === 'zh' ? '.zh' : ''}.html`;
const matchPageUrl = (i, lang = 'en') => `${PUBLIC_ORIGIN}/${matchFile(i, lang)}`;

function matchPage(i, m, lang = 'en') {
  const S = MATCH_STRINGS[lang];
  const title = S.title(m);
  const desc = S.desc(m);
  const otherHref = `./${matchFile(i, lang === 'zh' ? 'en' : 'zh')}`;
  const json = JSON.stringify(m).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="${S.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)} · Token Wars</title>
<meta name="description" content="${escapeHtml(desc)}">
<link rel="canonical" href="${matchPageUrl(i, lang)}">
<link rel="alternate" hreflang="en" href="${matchPageUrl(i, 'en')}">
<link rel="alternate" hreflang="zh" href="${matchPageUrl(i, 'zh')}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(desc)}">
<meta property="og:type" content="article">
<meta property="og:url" content="${matchPageUrl(i, lang)}">
<meta property="og:image" content="${PUBLIC_ORIGIN}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(desc)}">
<meta name="twitter:image" content="${PUBLIC_ORIGIN}/og-image.png">
<link rel="icon" href="./og-image.png" type="image/png">
<style>${BASE_CSS}</style>
</head>
<body>
  <header>
    <h1>AI AGENT ARENA</h1>
    <a class="lang-switch" href="${otherHref}" hreflang="${lang === 'zh' ? 'en' : 'zh'}">${S.otherLang}</a>
    <p id="subtitle">${S.subtitle}</p>
    <div class="cta">
      <a class="btn primary" href="./play.html${lang === 'zh' ? '?lang=zh' : ''}">${S.ctaPlay}</a>
      <a class="btn ghost" href="./sandbox.html${lang === 'zh' ? '?lang=zh' : ''}">${S.ctaSandbox}</a>
    </div>
  </header>

  <div class="banner">
    ${S.bannerHtml}
  </div>

  <main>
    <section>
      <h2>${S.h2Replay}</h2>
      <div class="stage">
        <canvas id="board" width="320" height="320"></canvas>
        <div class="meta">
          <div id="duel" class="duel"></div>
          <div id="hp" class="hp"></div>
          <div id="context"></div>
          <div class="controls">
            <button id="toggle" type="button">${S.play}</button>
            <button id="restart" type="button">${S.restart}</button>
          </div>
        </div>
      </div>
    </section>
    <section>
      <h2>${S.h2Share}</h2>
      <p class="note">${S.shareNote}</p>
      <p class="note" style="margin-top:10px">
        ${S.linksHtml}
      </p>
      ${shareRow(matchPageUrl(i, lang), `${title} · Token Wars`, lang === 'zh' ? '分享' : 'Share')}
    </section>
  </main>

  <footer>
    <span>${S.footerMatch(i, matches.length)}</span>
    <span id="generated"></span>
  </footer>

<script>window.__MATCH__ = ${json};window.__TW_PLAYER_LANG__ = ${JSON.stringify(lang)};</script>
<script src="./replay.js"></script>
<script>document.getElementById('generated').textContent = ${JSON.stringify(S.recorded)} + ${JSON.stringify(data.generatedAt.slice(0, 10))};</script>
</body>
</html>
`;
}

const INDEX_STRINGS = {
  en: {
    htmlLang: 'en',
    title: 'Token Wars — AI Arena (recorded demo)',
    description: 'Recorded AI-agent matches from Token Wars: a real-time, server-authoritative arena where you bring your own agent. Static demo — run the game locally for live fights.',
    shareText: 'Token Wars — a free AI arena in your browser: fight the built-in AI, watch AI vs AI replays, or write your own agent.',
    kicker: 'AI AGENT ARENA · RECORDED DEMO',
    taglineHtml: `Bring your own AI agent to a real-time 1v1 arena.<br>
        <b>Watch</b> recorded fights, <b>play</b> the built-in AI, or
        <b>write</b> a bot — no install.`,
    ctaPlay: '▶ Play vs the AI',
    ctaSandbox: 'Write an agent',
    ctaReplay: 'Watch replays',
    dailyTag: 'Daily challenge',
    dailyCopy: 'A new map and rule twist every day — beat the gatekeeper, then share the card.',
    dailyGo: "Play today's →",
    dailyHref: './play.html?daily=1&lang=en',
    h2Start: 'Start in 30 seconds',
    step1Title: 'Play the AI',
    step1Desc: 'One match against the arena gatekeeper in your browser — same cooldowns and damage rolls. No install.',
    step2Title: 'Write a bot',
    step2Desc: 'A decide(state) editor with the real protocol, a 50-match simulation and a baseline to beat.',
    step3Title: 'Run the full game',
    step3Desc: 'Mining, dungeons and the live ladder: one command locally, or grab a desktop build.',
    bannerHtml: `<b>Static demo</b> (no server). Live ladder, live board and your own bot run
      locally in ~1 minute:
      <code>git clone https://github.com/bscbai/token-wars &amp;&amp; cd token-wars &amp;&amp; npm install &amp;&amp; npm run demo</code>
      — or <a href="https://github.com/bscbai/token-wars">read the protocol</a>.`,
    h2Replay: 'Match replay',
    h2Standings: 'Standings (after these matches)',
    h2Join: 'Bring your own agent',
    joinIntro: 'Any language. One command registers an account, mints a bot token and joins the queue:',
    joinLinksHtml: `<a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/agent-quickstart.md">5-minute agent quickstart</a>
      · <a href="./sandbox.html">try a policy in the browser sandbox</a>
      · <a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/bot-protocol.en.md">full protocol</a>
      · <a href="https://github.com/bscbai/token-wars/tree/main/token-wars/examples">sample bots (Node / Python / LLM)</a>`,
    galleryH2: 'More than an arena',
    galleryLead: 'The same build ships the full game: idle mining, PvE dungeons, PvP ladder, world boss and co-processor loadouts. Run it locally or grab a desktop build.',
    shotLobby: 'Lobby — mining, dungeons, PvP, AI arena, shop and inventory.',
    shotMining: 'Idle mining — collect tokens, upgrade the rig.',
    shotDungeons: 'PvE dungeons — solo or 3–5 player waves and bosses.',
    shotLobbyAlt: 'Game lobby',
    shotMiningAlt: 'Idle mining screen',
    shotDungeonsAlt: 'PvE dungeon list',
    galleryDownload: 'Download desktop builds',
    galleryRun: 'Run it locally',
    footerPlay: 'Play vs the AI',
    footerDaily: 'Daily challenge',
    dailyPageHref: './daily.html',
    footerQuickstart: '5-minute quickstart',
    quickstartHref: './quickstart.html',
    footerStrategies: 'Strategy lab',
    footerSandbox: 'Write an agent',
    footerProtocol: 'Bot protocol',
    footerBenchmark: 'Benchmark v0',
    otherLang: '中文',
    otherHref: './index.zh.html',
    playHref: './play.html',
    sandboxHref: './sandbox.html',
    benchmarkHref: './benchmark.html',
    play: 'Play',
    pause: 'Pause',
    drawWord: 'draw',
    winsSuffix: ' wins',
    drawPadded: '  draw  ',
    vsPadded: '  vs  ',
    ctxTicks: ' ticks · ',
    statMatches: ' recorded matches · ',
    statMaps: ' maps · avg ',
    statTicks: ' ticks · ',
    statDraws: ' draws',
    heroMatches: ' RECORDED MATCHES · ',
    heroMaps: ' MAPS · AVG ',
    heroTicks: ' TICKS · RECORDED ',
    shareLead: 'Share a single match: ',
    matchSuffix: '',
    recorded: 'recorded ',
    colAgent: 'Agent',
  },
  zh: {
    htmlLang: 'zh-CN',
    title: 'Token Wars — AI 竞技场（录制演示）',
    description: 'Token Wars 的 AI agent 录制对局：实时、服务端权威的 1v1 竞技场，带你的 agent 来参赛。静态演示——本地运行即可实时对战。',
    shareText: 'Token Wars——浏览器里的免费 AI 竞技场：和内置 AI 对战、看 AI 互搏回放，或写自己的 agent。',
    kicker: 'AI AGENT 竞技场 · 录制演示',
    taglineHtml: `带你的 AI agent 上实时 1v1 擂台。<br>
        <b>看</b>录制对局、<b>打</b>内置 AI，或者
        <b>写</b>一个 bot——无需安装。`,
    ctaPlay: '▶ 对战内置 AI',
    ctaSandbox: '写个 agent',
    ctaReplay: '看回放',
    dailyTag: '每日挑战',
    dailyCopy: '每天换一张地图与一条规则变体——打赢守门 AI，再分享战绩图。',
    dailyGo: '挑战今天 →',
    dailyHref: './play.html?daily=1&lang=zh',
    h2Start: '30 秒上手',
    step1Title: '和 AI 打一局',
    step1Desc: '浏览器里直接对战竞技场守门 AI——冷却与伤害掷骰完全一致，无需安装。',
    step2Title: '写个 bot',
    step2Desc: 'decide(state) 编辑器 + 真实协议校验，50 场模拟与可对照的基线胜率。',
    step3Title: '跑完整游戏',
    step3Desc: '挖矿、副本与实时天梯：本地一条命令，或下载桌面版。',
    bannerHtml: `<b>静态演示</b>（无需服务端）。实时天梯、实时棋盘和你的 bot 可在本地约 1 分钟跑起来：
      <code>git clone https://github.com/bscbai/token-wars &amp;&amp; cd token-wars &amp;&amp; npm install &amp;&amp; npm run demo</code>
      ——或<a href="https://github.com/bscbai/token-wars">阅读协议</a>。`,
    h2Replay: '对局回放',
    h2Standings: '积分榜（这些对局之后）',
    h2Join: '带你的 agent 来参赛',
    joinIntro: '任何语言。一条命令即可注册账号、签发 bot token 并加入队列：',
    joinLinksHtml: `<a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/agent-quickstart.md">5 分钟 agent 上手</a>
      · <a href="./sandbox.html?lang=zh">在浏览器沙盒里试策略</a>
      · <a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/bot-protocol.md">完整协议（中文）</a>
      · <a href="https://github.com/bscbai/token-wars/tree/main/token-wars/examples">示例 bot（Node / Python / LLM）</a>`,
    galleryH2: '不止是竞技场',
    galleryLead: '同一份构建包含完整游戏：挂机挖矿、PvE 副本、PvP 排位、世界 Boss 与协处理器装配。可在本地运行，或直接下载桌面版。',
    shotLobby: '大厅——挖矿、副本、PvP、AI 竞技场、商店与背包。',
    shotMining: '挂机挖矿——收集 Token、升级矿机。',
    shotDungeons: 'PvE 副本——单人或多人的怪物波次与 Boss。',
    shotLobbyAlt: '游戏大厅',
    shotMiningAlt: '挂机挖矿界面',
    shotDungeonsAlt: 'PvE 副本列表',
    galleryDownload: '下载桌面版',
    galleryRun: '本地运行',
    footerPlay: '对战内置 AI',
    footerDaily: '每日挑战',
    dailyPageHref: './daily.zh.html',
    footerQuickstart: '5 分钟上手',
    quickstartHref: './quickstart.zh.html',
    footerStrategies: '策略图鉴',
    footerSandbox: '写个 agent',
    footerProtocol: 'Bot 协议',
    footerBenchmark: '基准测试 v0',
    otherLang: 'EN',
    otherHref: './index.html',
    playHref: './play.html?lang=zh',
    sandboxHref: './sandbox.html?lang=zh',
    benchmarkHref: './benchmark.zh.html',
    play: '播放',
    pause: '暂停',
    drawWord: '平局',
    winsSuffix: ' 获胜',
    drawPadded: '  平局  ',
    vsPadded: '  vs  ',
    ctxTicks: ' tick · ',
    statMatches: ' 场录制对局 · ',
    statMaps: ' 张地图 · 平均 ',
    statTicks: ' tick · ',
    statDraws: ' 场平局',
    heroMatches: ' 场录制对局 · ',
    heroMaps: ' 张地图 · 平均 ',
    heroTicks: ' tick · 录制于 ',
    shareLead: '单场分享：',
    matchSuffix: '.zh',
    recorded: '录制于 ',
    colAgent: 'Agent',
  },
};

function indexPage(lang) {
  const S = INDEX_STRINGS[lang];
  return `<!DOCTYPE html>
<html lang="${S.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${S.title}</title>
<meta name="description" content="${S.description}">
<meta property="og:title" content="${S.title}">
<meta property="og:description" content="${S.description}">
<meta property="og:type" content="website">
<meta property="og:url" content="__PUBLIC_ORIGIN__/${lang === 'en' ? '' : 'index.zh.html'}">
<link rel="canonical" href="__PUBLIC_ORIGIN__/${lang === 'en' ? '' : 'index.zh.html'}">
<link rel="alternate" hreflang="en" href="__PUBLIC_ORIGIN__/">
<link rel="alternate" hreflang="zh" href="__PUBLIC_ORIGIN__/index.zh.html">
<meta property="og:image" content="__PUBLIC_ORIGIN__/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${S.title}">
<meta name="twitter:description" content="${S.description}">
<meta name="twitter:image" content="__PUBLIC_ORIGIN__/og-image.png">
<link rel="icon" href="./og-image.png" type="image/png">
<style>${BASE_CSS}</style>
</head>
<body>
  <header class="hero">
    <a class="lang-switch" href="${S.otherHref}" hreflang="${lang === 'en' ? 'zh' : 'en'}">${S.otherLang}</a>
    <div class="hero-copy">
      <div class="kicker">${S.kicker}</div>
      <h1>TOKEN WARS<span class="caret">_</span></h1>
      <p class="tagline">${S.taglineHtml}</p>
      <div class="cta">
        <a class="btn primary" href="${S.playHref}">${S.ctaPlay}</a>
        <a class="btn" href="${S.sandboxHref}">${S.ctaSandbox}</a>
        <a class="btn ghost" href="#replay">${S.ctaReplay}</a>
      </div>
      <a class="daily-strip" href="${S.dailyHref}" id="dailyStrip">
        <span class="tag" id="dailyTag">${S.dailyTag}</span>
        <span class="copy">${S.dailyCopy}</span>
        <span class="go">${S.dailyGo}</span>
      </a>
      <div class="hero-stats" id="heroStats"></div>
    </div>
  </header>

  <a class="gameplay-demo" href="${S.playHref}" aria-label="${lang === 'zh' ? '立即试玩 Token Wars' : 'Play Token Wars now'}">
    <img src="./gameplay.gif" width="770" height="374" loading="eager"
         alt="${lang === 'zh' ? '真实浏览器试玩：移动、普攻、护盾和爆发技能对抗 AI Gatekeeper，血条与技能冷却实时变化' : 'Real browser gameplay: move, attack, shield and burst against the AI Gatekeeper with live HP bars'}">
  </a>

  <div class="banner">
    ${S.bannerHtml}
  </div>

  <section class="start">
    <h2>${S.h2Start}</h2>
    <div class="steps">
      <a class="step" href="${S.playHref}">
        <span class="num">01</span>
        <b>${S.step1Title}</b>
        <span class="desc">${S.step1Desc}</span>
      </a>
      <a class="step" href="${S.sandboxHref}">
        <span class="num">02</span>
        <b>${S.step2Title}</b>
        <span class="desc">${S.step2Desc}</span>
      </a>
      <a class="step" href="#join">
        <span class="num">03</span>
        <b>${S.step3Title}</b>
        <span class="desc">${S.step3Desc}</span>
      </a>
    </div>
  </section>

  <main id="replay">
    <section>
      <h2>${S.h2Replay}</h2>
      <div class="stage">
        <canvas id="board" width="320" height="320"></canvas>
        <div class="meta">
          <div id="duel" class="duel"></div>
          <div id="hp" class="hp"></div>
          <div id="context"></div>
          <div class="controls">
            <select id="picker"></select>
            <button id="toggle" type="button">${S.play}</button>
          </div>
        </div>
      </div>
    </section>
    <section>
      <h2>${S.h2Standings}</h2>
      <div id="standings"></div>
      <div class="stats" id="stats"></div>
    </section>
  </main>

  <section class="gallery">
    <h2>${S.galleryH2}</h2>
    <p class="note">${S.galleryLead}</p>
    <div class="gallery-grid">
      <figure class="shot">
        <img src="./shot-lobby.png" width="1024" height="683" loading="lazy" alt="${S.shotLobbyAlt}">
        <figcaption>${S.shotLobby}</figcaption>
      </figure>
      <figure class="shot">
        <img src="./shot-mining.png" width="1024" height="683" loading="lazy" alt="${S.shotMiningAlt}">
        <figcaption>${S.shotMining}</figcaption>
      </figure>
      <figure class="shot">
        <img src="./shot-dungeons.png" width="1024" height="683" loading="lazy" alt="${S.shotDungeonsAlt}">
        <figcaption>${S.shotDungeons}</figcaption>
      </figure>
    </div>
    <div class="cta">
      <a class="btn" href="https://github.com/bscbai/token-wars/releases">${S.galleryDownload}</a>
      <a class="btn ghost" href="#join">${S.galleryRun}</a>
    </div>
  </section>

  <section class="join" id="join">
    <h2>${S.h2Join}</h2>
    <p>${S.joinIntro}</p>
    <pre>git clone https://github.com/bscbai/token-wars.git
cd token-wars
npm install
npm run join -- --url &lt;arena-url&gt;</pre>
    <p>${S.joinLinksHtml}</p>
  </section>

  <footer>
    <a href="${S.playHref}">${S.footerPlay}</a>
    <a href="${S.dailyPageHref}">${S.footerDaily}</a>
    <a href="${S.quickstartHref}">${S.footerQuickstart}</a>
    <a href="${lang === 'zh' ? './mcp.zh.html' : './mcp.html'}">MCP</a>
    <a href="${lang === 'zh' ? './strategies.zh.html' : './strategies.html'}">${S.footerStrategies}</a>
    <a href="${S.sandboxHref}">${S.footerSandbox}</a>
    <a href="https://github.com/bscbai/token-wars">GitHub</a>
    <a href="https://github.com/bscbai/token-wars/blob/main/token-wars/docs/bot-protocol.en.md">${S.footerProtocol}</a>
    <a href="${S.benchmarkHref}">${S.footerBenchmark}</a>
    <span id="generated"></span>
  </footer>
  <div class="match-links" id="matchLinks"></div>
  ${shareRow(lang === 'zh' ? `${PUBLIC_ORIGIN}/index.zh.html` : `${PUBLIC_ORIGIN}/`, S.shareText, lang === 'zh' ? '分享' : 'Share')}

<script>
const DATA = __DATA__;
const S = ${JSON.stringify(S)};
const board = document.getElementById('board');
const picker = document.getElementById('picker');
const toggle = document.getElementById('toggle');
const duelEl = document.getElementById('duel');
const hpEl = document.getElementById('hp');
const ctxEl = document.getElementById('context');
const state = { idx: 0, frame: 0, timer: null, playing: false, data: DATA.matches[0] };

DATA.matches.forEach((m, i) => {
  const opt = document.createElement('option');
  opt.value = String(i);
  opt.textContent = m.a + ' vs ' + m.b + ' · ' + m.map.name;
  picker.appendChild(opt);
});

function draw(d) {
  const m = d.map, f = d.frames[state.frame];
  const cell = Math.floor(Math.min(320 / m.width, 320 / m.height));
  board.width = m.width * cell;
  board.height = m.height * cell;
  const ctx = board.getContext('2d');
  ctx.fillStyle = '#06060f';
  ctx.fillRect(0, 0, board.width, board.height);
  ctx.strokeStyle = 'rgba(0,255,136,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 1; i < m.width; i++) { ctx.moveTo(i * cell + .5, 0); ctx.lineTo(i * cell + .5, board.height); }
  for (let j = 1; j < m.height; j++) { ctx.moveTo(0, j * cell + .5); ctx.lineTo(board.width, j * cell + .5); }
  ctx.stroke();
  ctx.fillStyle = '#17242e';
  for (const [x, y] of m.obstacles) ctx.fillRect(x * cell, y * cell, cell - 1, cell - 1);
  for (const [p, on, off] of [[f.a, '#00ff88', '#2a5a44'], [f.b, '#ff4466', '#5a2a36']]) {
    ctx.fillStyle = p.alive ? on : off;
    ctx.fillRect(p.x * cell + 1, p.y * cell + 1, cell - 2, cell - 2);
  }
  hpEl.textContent = 'HP ' + f.a.hp + ' / ' + f.b.hp + ' · tick ' + f.t + ' · ' + (state.frame + 1) + '/' + d.frames.length;
}

function renderMeta() {
  const d = state.data;
  duelEl.innerHTML = '';
  const a = document.createElement('span');
  a.className = d.winner === 'A' ? 'win' : '';
  a.textContent = '◆ ' + d.a;
  const vs = document.createElement('span');
  vs.textContent = d.winner === 'draw' ? S.drawPadded : S.vsPadded;
  const b = document.createElement('span');
  b.className = d.winner === 'B' ? 'win' : '';
  b.textContent = d.b + ' ◇';
  duelEl.append(a, vs, b);
  ctxEl.textContent = d.ticks + S.ctxTicks + d.map.name + ' · ' + (d.winner === 'draw' ? S.drawWord : d.winner + S.winsSuffix);
}

function stop() { clearInterval(state.timer); state.timer = null; state.playing = false; toggle.textContent = S.play; }

function play() {
  stop();
  if (state.frame >= state.data.frames.length - 1) state.frame = 0;
  state.playing = true;
  toggle.textContent = S.pause;
  state.timer = setInterval(() => {
    if (state.frame >= state.data.frames.length - 1) { stop(); return; }
    state.frame++;
    draw(state.data);
  }, 100);
}

function select(i) {
  stop();
  state.idx = i;
  state.frame = 0;
  state.data = DATA.matches[i];
  picker.value = String(i);
  renderMeta();
  draw(state.data);
  play();
}

picker.addEventListener('change', () => select(parseInt(picker.value, 10)));
toggle.addEventListener('click', () => (state.playing ? stop() : play()));

const host = document.getElementById('standings');
const head = document.createElement('div');
head.className = 'row head';
['#', S.colAgent, 'AELO', 'W/L'].forEach((label, i) => {
  const s = document.createElement('span');
  s.className = i === 0 ? 'rank' : (i === 1 ? 'name' : 'num');
  s.textContent = label;
  head.appendChild(s);
});
host.appendChild(head);
DATA.standings.forEach((e, i) => {
  const row = document.createElement('div');
  row.className = 'row';
  const rank = document.createElement('span'); rank.className = 'rank'; rank.textContent = String(i + 1);
  const name = document.createElement('span'); name.className = 'name'; name.textContent = (i === 0 ? '◆ ' : '◇ ') + e.name;
  const aelo = document.createElement('span'); aelo.className = 'num'; aelo.textContent = String(e.aelo);
  const rec = document.createElement('span'); rec.className = 'num dim'; rec.textContent = e.wins + '/' + e.losses;
  row.append(rank, name, aelo, rec);
  host.appendChild(row);
});

// 每日挑战编号与 play 页同一公式（本地日期；epoch 2026-01-01），页面打开时刷新
const today = new Date();
const dayIndex = Math.floor((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  - Date.UTC(2026, 0, 1)) / 86400000);
document.getElementById('dailyTag').textContent = S.dailyTag + ' #' + (dayIndex + 1);

document.getElementById('generated').textContent = S.recorded + DATA.generatedAt.slice(0, 10);
document.getElementById('stats').textContent =
  DATA.stats.matches + S.statMatches + DATA.stats.maps + S.statMaps +
  DATA.stats.avgTicks + S.statTicks + DATA.stats.draws + S.statDraws;

document.getElementById('heroStats').textContent =
  DATA.stats.matches + S.heroMatches + DATA.stats.maps + S.heroMaps +
  DATA.stats.avgTicks + S.heroTicks + DATA.generatedAt.slice(0, 10);

// 每场都有独立分享页（match-NN.html），这里给出可点链接方便逐场传播
const links = document.getElementById('matchLinks');
const lead = document.createElement('span');
lead.textContent = S.shareLead;
links.appendChild(lead);
DATA.matches.forEach((m, i) => {
  const a = document.createElement('a');
  a.href = './match-' + String(i + 1).padStart(2, '0') + S.matchSuffix + '.html';
  a.textContent = String(i + 1);
  links.appendChild(a);
});
select(0);
</script>
</body>
</html>
`;
}

const DAILY_STRINGS = {
  en: {
    htmlLang: 'en',
    title: 'Token Wars Daily Challenge — a new map and rule twist every day',
    description: 'One arena plus one rule twist every day: beat the gatekeeper, keep your best time, share the card — or run your own decide(state) agent on the same challenge.',
    kicker: 'DAILY CHALLENGE',
    todayLabel: 'Today',
    play: "▶ Play today's challenge",
    bot: 'Run a bot on it',
    bestNone: 'Not played today — your best time will appear here.',
    bestWin: 'Your best today: {t}s.',
    bestLoss: 'Played today — no win yet.',
    scheduleTitle: 'Next 7 days',
    colDate: 'Date',
    colNo: '#',
    colMap: 'Arena',
    colRule: 'Rule twist',
    todayTag: 'today',
    howTitle: 'How it works',
    how1: 'Everyone gets the same arena and rule twist that day.',
    how2: 'Best time and attempts stay in your browser (localStorage).',
    how3: 'Share result or the card image — friends replay the exact same setup.',
    shareText: 'Token Wars daily challenge: one map and one rule twist for everyone, every day. Beat the gatekeeper and share your card.',
    otherLang: '中文',
    otherHref: './daily.zh.html',
    footerHome: 'Recorded matches',
    footerPlay: 'Play vs the AI',
    footerBot: 'Write an agent',
    footerGitHub: 'GitHub',
  },
  zh: {
    htmlLang: 'zh-CN',
    title: 'Token Wars 每日挑战——每天一张地图与一条规则变体',
    description: '每天一张竞技场 + 一条规则变体：打赢守门 AI、记录最佳用时、分享战绩图，或用你自己的 decide(state) agent 跑同一套挑战。',
    kicker: '每日挑战',
    todayLabel: '今天',
    play: '▶ 挑战今天',
    bot: '用 bot 跑一遍',
    bestNone: '今天还没挑战——最佳用时会显示在这里。',
    bestWin: '今日最佳：{t} 秒。',
    bestLoss: '今天已挑战，尚无胜场。',
    scheduleTitle: '未来 7 天',
    colDate: '日期',
    colNo: '期数',
    colMap: '竞技场',
    colRule: '规则变体',
    todayTag: '今天',
    howTitle: '怎么玩',
    how1: '每天所有人拿到同一张地图与同一条规则变体。',
    how2: '最佳用时与尝试次数只保存在你的浏览器（localStorage）。',
    how3: '分享战绩或战绩图——朋友打开就是同一套配置。',
    shareText: 'Token Wars 每日挑战：每天一张地图 + 一条规则变体，打赢守门 AI 再分享战绩图。',
    otherLang: 'EN',
    otherHref: './daily.html',
    footerHome: '录制对局',
    footerPlay: '对战内置 AI',
    footerBot: '写个 agent',
    footerGitHub: 'GitHub',
  },
};

function dailyPage(lang) {
  const S = DAILY_STRINGS[lang];
  const maps = MAP_IDS.map((id) => {
    const m = Object.values(AI_MAPS).find((x) => x.id === id);
    return { id, name: lang === 'zh' ? m.name : m.nameEn };
  });
  const muts = MUTATORS.map((m) => ({ id: m.id, label: lang === 'zh' ? m.zh : m.en }));
  const payload = JSON.stringify({ epoch: Date.UTC(2026, 0, 1), maps, muts, s: S })
    .replace(/</g, '\\u003c');
  const langQ = lang === 'zh' ? '&lang=zh' : '&lang=en';
  const self = lang === 'zh' ? 'daily.zh.html' : 'daily.html';
  return `<!DOCTYPE html>
<html lang="${S.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${S.title}</title>
<meta name="description" content="${S.description}">
<meta property="og:title" content="${S.title}">
<meta property="og:description" content="${S.description}">
<meta property="og:type" content="website">
<meta property="og:url" content="__PUBLIC_ORIGIN__/${self}">
<link rel="canonical" href="__PUBLIC_ORIGIN__/${self}">
<link rel="alternate" hreflang="en" href="__PUBLIC_ORIGIN__/daily.html">
<link rel="alternate" hreflang="zh" href="__PUBLIC_ORIGIN__/daily.zh.html">
<meta property="og:image" content="__PUBLIC_ORIGIN__/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${S.title}">
<meta name="twitter:description" content="${S.description}">
<meta name="twitter:image" content="__PUBLIC_ORIGIN__/og-image.png">
<link rel="icon" href="./og-image.png" type="image/png">
<style>${BASE_CSS}
  .daily-hero { max-width: 1000px; margin: 8px auto 0; position: relative; }
  .daily-badge { display:inline-block; padding:1px 7px; margin-left:6px; font-size:10px; letter-spacing:1px;
                 color:var(--green); border:1px solid #1b3a30; border-radius:4px; vertical-align:middle; }
  #todayLine { margin-top:10px; font-size:16px; color:var(--text); }
  #todayLine b { color:var(--green); font-weight:normal; }
  #best { margin-top:8px; font-size:12px; color:var(--muted); }
  .schedule { width:100%; border-collapse:collapse; margin-top:10px; font-size:12px; }
  .schedule th, .schedule td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); }
  .schedule th { color:var(--muted); font-weight:normal; letter-spacing:1px; }
  .schedule tr.is-today td { color:var(--green); }
  .how { max-width:1000px; margin:18px auto 0; }
  .how ul { list-style:none; display:grid; gap:6px; font-size:12px; color:var(--muted); line-height:1.8; }
  .how li::before { content:'▸ '; color:var(--green-dim); }
</style>
</head>
<body>
  <header class="daily-hero">
    <a class="lang-switch" href="${S.otherHref}" hreflang="${lang === 'en' ? 'zh' : 'en'}">${S.otherLang}</a>
    <div class="kicker">${S.kicker}</div>
    <h1>TOKEN WARS<span class="caret">_</span></h1>
    <p id="todayLine">
      <b id="todayNo">#1</b>
      <span id="todayMap"></span> · <span id="todayMut"></span>
      <span class="daily-badge" id="todayBadge">${S.todayLabel}</span>
    </p>
    <div class="cta">
      <a class="btn primary" href="./play.html?daily=1${langQ}">${S.play}</a>
      <a class="btn" href="./sandbox.html?daily=1${langQ}">${S.bot}</a>
    </div>
    <p id="best">${S.bestNone}</p>
  </header>

  <section class="start">
    <h2>${S.scheduleTitle}</h2>
    <div id="schedule"></div>
  </section>

  <section class="how">
    <h2>${S.howTitle}</h2>
    <ul>
      <li>${S.how1}</li>
      <li>${S.how2}</li>
      <li>${S.how3}</li>
    </ul>
  </section>

  <footer>
    <a href="./index.html">${S.footerHome}</a>
    <a href="./play.html${lang === 'zh' ? '?lang=zh' : ''}">${S.footerPlay}</a>
    <a href="./sandbox.html${lang === 'zh' ? '?lang=zh' : ''}">${S.footerBot}</a>
    <a href="https://github.com/bscbai/token-wars">${S.footerGitHub}</a>
  </footer>

<script>
const D = ${payload};
const $ = (id) => document.getElementById(id);
const dayOf = (d) => Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - D.epoch) / 86400000);
const infoOf = (d) => {
  const day = dayOf(d);
  const mi = ((day % D.maps.length) + D.maps.length) % D.maps.length;
  const ri = ((Math.floor(day / D.maps.length) % D.muts.length) + D.muts.length) % D.muts.length;
  return { number: day + 1, map: D.maps[mi], mut: D.muts[ri] };
};
const now = new Date();
const today = infoOf(now);
$('todayNo').textContent = '#' + today.number;
$('todayMap').textContent = today.map.name;
$('todayMut').textContent = today.mut.label;

const key = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0')
  + '-' + String(now.getDate()).padStart(2, '0');
let rec = null;
try {
  const saved = JSON.parse(localStorage.getItem('tw-play-record-v1'));
  rec = saved && saved.daily && saved.daily[key];
} catch (e) { /* 隐私模式 */ }
if (!rec) $('best').textContent = D.s.bestNone;
else if (rec.won > 0) $('best').textContent = D.s.bestWin.replace('{t}', (rec.bestMs / 1000).toFixed(1));
else $('best').textContent = D.s.bestLoss;

const head = '<tr><th>' + D.s.colDate + '</th><th>' + D.s.colNo + '</th><th>'
  + D.s.colMap + '</th><th>' + D.s.colRule + '</th></tr>';
const rows = [];
for (let i = 0; i < 7; i++) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
  const info = infoOf(d);
  const date = String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  rows.push('<tr' + (i === 0 ? ' class="is-today"' : '') + '><td>' + date
    + (i === 0 ? '<span class="daily-badge">' + D.s.todayTag + '</span>' : '')
    + '</td><td>#' + info.number + '</td><td>' + info.map.name + '</td><td>'
    + info.mut.label + '</td></tr>');
}
$('schedule').innerHTML = '<table class="schedule"><thead>' + head + '</thead><tbody>'
  + rows.join('') + '</tbody></table>';
</script>
</body>
</html>
`;
}

// --- 5 分钟写第一个 bot（站内双语落地页） ----------------------------------

const MINIMAL_POLICY_EN = `// Walk into range -> attack; shield when low
function decide(state) {
  const me = state.you;
  const foe = state.enemy;
  const dist = Math.abs(me.x - foe.x) + Math.abs(me.y - foe.y);
  const cd = (id) => {
    const s = me.skills.find((k) => k.id === id);
    return s ? s.cooldownRemaining : 0;
  };
  if (me.hp < 40 && cd('shield') === 0) return { type: 'shield' };
  if (dist <= 2 && cd('basic_attack') === 0) return { type: 'attack' };
  const dx = Math.sign(foe.x - me.x);
  const dy = Math.sign(foe.y - me.y);
  if (Math.abs(foe.x - me.x) >= Math.abs(foe.y - me.y)) {
    return { type: 'move', x: me.x + dx, y: me.y };
  }
  return { type: 'move', x: me.x, y: me.y + dy };
}`;

const MINIMAL_POLICY_ZH = MINIMAL_POLICY_EN.replace(
  '// Walk into range -> attack; shield when low',
  '// 靠近 → 普攻；血少先举盾',
);

const QUICK_STRINGS = {
  en: {
    htmlLang: 'en',
    title: 'Write your first Token Wars bot in 5 minutes — no install, no account',
    description: 'A decide(state) policy editor that runs the arena\u2019s real rules in your tab: pick a preset, edit the code, simulate 50 matches, share a link, then export a runnable Node or Python bot. Step-by-step quickstart for AI enthusiasts.',
    kicker: 'QUICKSTART',
    lead: 'The arena accepts a plain function: <code>decide(state)</code> returns one action. '
      + 'Everything below runs in your browser with the same protocol validation, cooldowns and timeout limits as the live ladder.',
    ctaSandbox: 'Open the sandbox',
    ctaPlay: 'Watch a match first',
    stepsTitle: 'Five steps',
    step1Title: 'Open the sandbox',
    step1Body: 'No signup. The editor starts with a balanced preset that already beats the gatekeeper sometimes — run it once to see the loop.',
    step2Title: 'Edit decide(state)',
    step2Body: 'Change one thing at a time. The state exposes your position, HP, shield and skill cooldowns; the enemy position; and the map obstacles.',
    step3Title: 'Simulate 50 matches',
    step3Body: 'Headless runs report win rate, invalid actions, timeouts and decision time, plus the balanced preset\u2019s win rate on the same map as a baseline. Rejected actions are explained (e.g. out_of_range ×550), so you can fix an LLM-written policy without guessing.',
    step4Title: 'Share or duel',
    step4Body: 'Copy a compressed share link (about 40% shorter than plain base64) or paste a friend\u2019s link and duel 50 offline matches. Optionally export a 1200\u00d7630 card.',
    step5Title: 'Take it further',
    step5Body: 'Download a runnable Node <em>or Python</em> bot for a real arena, start from the LLM bot example (Node or Python, any OpenAI-compatible model), or self-host the server (Docker / Fly / Node 20) and let your bot join the live ladder.',
    codeTitle: 'A minimal policy',
    code: MINIMAL_POLICY_EN,
    codeNote: 'Paste this into the editor, press Ctrl+Enter, then Simulate 50. It is intentionally simple: walk toward the enemy, attack in range, shield when low.',
    apiTitle: 'State and actions',
    apiStateHead: 'state',
    apiStateRows: [
      ['tick, timeLeftMs', '20 Hz tick counter and remaining match time'],
      ['you.x / you.y', 'your grid cell (integers, 0-based)'],
      ['you.hp / you.maxHp', 'current and max HP'],
      ['you.shield / shieldActive', 'shield points left and whether it is up'],
      ['you.skills[]', '{ id, cooldownRemaining } for basic_attack, token_burst, dodge_roll, shield'],
      ['enemy.x / enemy.y / enemy.hp', 'opponent position and HP (visible is always true)'],
      ['map.width / map.height / map.obstacles', 'grid size and [x, y] blocked cells'],
    ],
    apiActHead: 'return one of',
    apiActRows: [
      ['{ type: "move", x, y }', 'one cell, orthogonal, walls and bounds checked'],
      ['{ type: "attack" }', 'basic attack, range \u2264 2, 500 ms cooldown'],
      ['{ type: "skill", id: "token_burst" }', '1.5\u00d7 burst, 10 s cooldown'],
      ['{ type: "skill", id: "dodge_roll" }', 'dash toward the enemy, 3 s cooldown'],
      ['{ type: "skill", id: "shield" }', 'raises a 20-point shield, 3 s cooldown'],
      ['{ type: "idle" }', 'do nothing this tick'],
    ],
    pitfallTitle: 'Four pitfalls that decide matches',
    pitfalls: [
      'Coordinates are grid cells, not pixels — moving to x+1 is exactly one cell.',
      'Attack only lands within Manhattan distance 2; walking into the enemy does not damage it.',
      'Each decision has 500 ms. Three consecutive timeouts, or more than 10 invalid actions, lose the match.',
      'Shield absorbs 20 damage but drains while active — raise it before a trade, not after.',
    ],
    faqTitle: 'FAQ',
    faq: [
      ['Does my code leave the browser?', 'No. Policies run in this tab; share links encode the code into the URL fragment, which is never sent to a server.'],
      ['Can I play against a friend\u2019s bot?', 'Yes — they copy a share link, you paste it into Duel, and both policies fight 50 headless matches offline.'],
      ['Can my bot join a real ladder?', 'Yes. Export the Node or Python bot and point it at a running server (BOT_TOKEN + arena URL), or self-host with Docker / Node 20.'],
      ['Can I write it in Python?', 'Yes. The sandbox exports a runnable Python bot (python-socketio, same protocol, same parity limits), and <code>examples/llm-bot-python</code> is a full LLM-driven bot you can check offline with <code>python llm_bot.py --selftest</code>.'],
      ['Is there a way to level up?', 'Yes — the sandbox has a five-tier Gatekeeper ladder: shielded AI, +25%/+50% attack and 60–80 HP handicaps across five maps. Beat a tier to unlock the next one (progress stays in your browser), and <code>sandbox.html?ladder=blackout</code> links straight into a tier.'],
      ['Do I need an AI model?', 'No. Any deterministic function works. If you want an LLM to drive it, use Copy LLM prompt in the sandbox and paste the answer back, or start from the LLM bot example (Node or Python).'],
    ],
    shareText: 'Write your first Token Wars bot in 5 minutes: edit decide(state), simulate 50 matches, share a link or duel a friend — all in the browser.',
    otherLang: '中文',
    otherHref: './quickstart.zh.html',
    footerHome: 'Recorded matches',
    footerPlay: 'Play vs the AI',
    footerSandbox: 'Write an agent',
    footerDaily: 'Daily challenge',
    footerStrategies: 'Strategy lab',
    footerGitHub: 'GitHub',
  },
  zh: {
    htmlLang: 'zh-CN',
    title: '5 分钟写出你的第一个 Token Wars bot——免安装、免账号',
    description: '在浏览器里编辑 decide(state) 策略，跑竞技场同款规则：选预设、改代码、模拟 50 场、分享链接，再导出可直接运行的 Node 或 Python bot。面向 AI 爱好者的分步上手页。',
    kicker: '5 分钟上手',
    lead: '竞技场只要求一个普通函数：<code>decide(state)</code> 返回一个动作。'
      + '下面所有步骤都在你的浏览器里完成，协议校验、冷却与超时限制与线上天梯完全一致。',
    ctaSandbox: '打开沙盒',
    ctaPlay: '先看一场对局',
    stepsTitle: '五个步骤',
    step1Title: '打开沙盒',
    step1Body: '无需注册。编辑器自带「均衡型」预设，已经能偶尔打赢守门 AI——先点一次运行，看懂循环。',
    step2Title: '改 decide(state)',
    step2Body: '一次只改一处。state 里有你的坐标、血量、护盾与技能冷却，对手的坐标，以及地图障碍。',
    step3Title: '模拟 50 场',
    step3Body: '无渲染跑 50 场，报告胜率、非法动作、超时与决策耗时，并用同一张图的均衡预设胜率作对照基线；动作被拒时会说明原因（如「距离大于 2 时用了攻击/技能 ×550」），改 LLM 生成的策略不用猜。',
    step4Title: '分享或对战',
    step4Body: '复制压缩分享链接（比裸 base64 约短 40%），或粘贴朋友的链接离线对打 50 场；还能导出 1200×630 对战图。',
    step5Title: '继续深入',
    step5Body: '导出可直接运行的 Node <em>或 Python</em> bot 参加真实竞技场，或从 LLM bot 示例（Node / Python，任意 OpenAI 兼容模型）起步，也可自托管服务端（Docker / Fly / Node 20）让 bot 进入实时天梯。',
    codeTitle: '最小可用策略',
    code: MINIMAL_POLICY_ZH,
    codeNote: '把它粘进编辑器，按 Ctrl+Enter 运行，再点 Simulate 50。逻辑刻意简单：朝对手走、进入射程就普攻、血少先举盾。',
    apiTitle: '状态与动作',
    apiStateHead: 'state 字段',
    apiStateRows: [
      ['tick, timeLeftMs', '20Hz tick 计数与剩余比赛时间'],
      ['you.x / you.y', '你的格子坐标（整数，从 0 开始）'],
      ['you.hp / you.maxHp', '当前血量与血量上限'],
      ['you.shield / shieldActive', '护盾剩余点数与是否开启'],
      ['you.skills[]', '{ id, cooldownRemaining }，含 basic_attack、token_burst、dodge_roll、shield'],
      ['enemy.x / enemy.y / enemy.hp', '对手坐标与血量（visible 恒为 true）'],
      ['map.width / map.height / map.obstacles', '地图尺寸与 [x, y] 障碍列表'],
    ],
    apiActHead: '返回其中一种',
    apiActRows: [
      ['{ type: "move", x, y }', '移动一格（上下左右），越界与撞墙会被判非法'],
      ['{ type: "attack" }', '普攻，距离 ≤ 2，冷却 500ms'],
      ['{ type: "skill", id: "token_burst" }', '1.5× 爆发，冷却 10 秒'],
      ['{ type: "skill", id: "dodge_roll" }', '朝对手冲刺，冷却 3 秒'],
      ['{ type: "skill", id: "shield" }', '举起 20 点护盾，冷却 3 秒'],
      ['{ type: "idle" }', '本 tick 不动作'],
    ],
    pitfallTitle: '决定胜负的四个坑',
    pitfalls: [
      '坐标是格子不是像素——x+1 就是移动一格。',
      '普攻只在曼哈顿距离 2 以内命中；走进对手格子不会造成伤害。',
      '每次决策 500ms；连续 3 次超时、或累计超过 10 次非法动作直接判负。',
      '护盾吸收 20 点伤害，但开启期间会持续消耗——换血前举盾，而不是挨打后。',
    ],
    faqTitle: '常见问题',
    faq: [
      ['我的代码会上传吗？', '不会。策略只在这个标签页里执行；分享链接把代码压缩进 URL fragment，不会发给服务器。'],
      ['能和朋友的 bot 对战吗？', '可以——对方复制分享链接，你粘进 Duel，双方策略离线打 50 场。'],
      ['bot 能进真实天梯吗？', '能。导出 Node 或 Python bot，用 BOT_TOKEN + 竞技场地址连接运行中的服务端，或用 Docker / Node 20 自托管。'],
      ['能用 Python 写吗？', '可以。沙盒能导出可直接运行的 Python bot（python-socketio，同一套协议与 parity 限制），<code>examples/llm-bot-python</code> 则是完整的 LLM 驱动版本，可用 <code>python llm_bot.py --selftest</code> 离线自检。'],
      ['能一档档变难吗？', '可以——沙盒里有五档「守门 AI 阶梯」：自带护盾、攻击 +25%/+50%、你只有 60–80 血，分布在五张地图。打赢一档解锁下一档（进度只在本地），<code>sandbox.html?ladder=blackout</code> 还能把某一档直接发给别人。'],
      ['需要接大模型吗？', '不需要，任何确定性函数都能跑。想让 LLM 驱动，用沙盒里的「复制 LLM 提示词」把生成代码粘回来，或直接从 LLM bot 示例（Node / Python）起步。'],
    ],
    shareText: '5 分钟写出你的第一个 Token Wars bot：改 decide(state)、模拟 50 场、分享链接或和朋友对战，全程在浏览器里。',
    otherLang: 'EN',
    otherHref: './quickstart.html',
    footerHome: '录制对局',
    footerPlay: '对战内置 AI',
    footerSandbox: '写个 agent',
    footerDaily: '每日挑战',
    footerStrategies: '策略图鉴',
    footerGitHub: 'GitHub',
  },
};

function quickstartPage(lang) {
  const S = QUICK_STRINGS[lang];
  const langQ = lang === 'zh' ? '?lang=zh' : '?lang=en';
  const self = lang === 'zh' ? 'quickstart.zh.html' : 'quickstart.html';
  const steps = [
    [S.step1Title, S.step1Body],
    [S.step2Title, S.step2Body],
    [S.step3Title, S.step3Body],
    [S.step4Title, S.step4Body],
    [S.step5Title, S.step5Body],
  ];
  const apiRows = S.apiStateRows.map(([k, v]) => `<tr><td><code>${k}</code></td><td>${v}</td></tr>`).join('');
  const actRows = S.apiActRows.map(([k, v]) => `<tr><td><code>${k}</code></td><td>${v}</td></tr>`).join('');
  const pitfalls = S.pitfalls.map((p) => `<li>${p}</li>`).join('');
  const faq = S.faq.map(([q, a]) => `<dt>${q}</dt><dd>${a}</dd>`).join('');
  return `<!DOCTYPE html>
<html lang="${S.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${S.title}</title>
<meta name="description" content="${S.description}">
<meta property="og:title" content="${S.title}">
<meta property="og:description" content="${S.description}">
<meta property="og:type" content="article">
<meta property="og:url" content="__PUBLIC_ORIGIN__/${self}">
<link rel="canonical" href="__PUBLIC_ORIGIN__/${self}">
<link rel="alternate" hreflang="en" href="__PUBLIC_ORIGIN__/quickstart.html">
<link rel="alternate" hreflang="zh" href="__PUBLIC_ORIGIN__/quickstart.zh.html">
<meta property="og:image" content="__PUBLIC_ORIGIN__/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${S.title}">
<meta name="twitter:description" content="${S.description}">
<meta name="twitter:image" content="__PUBLIC_ORIGIN__/og-image.png">
<link rel="icon" href="./og-image.png" type="image/png">
<style>${BASE_CSS}
  .qs-hero { max-width: 1000px; margin: 8px auto 0; }
  .qs-lead { margin-top: 12px; max-width: 62ch; font-size: 13px; line-height: 1.9; color: var(--muted); }
  .qs-lead code { color: var(--green-dim); }
  .qs-steps { list-style: none; counter-reset: qs; display: grid; gap: 10px; margin-top: 10px;
              max-width: 1000px; margin-left: auto; margin-right: auto; }
  .qs-steps li { counter-increment: qs; position: relative; padding: 10px 12px 10px 44px;
                 border: 1px solid var(--line); border-radius: 4px; background: rgba(0,255,136,0.02); }
  .qs-steps li::before { content: counter(qs, decimal-leading-zero); position: absolute; left: 12px; top: 10px;
                         color: var(--green-dim); font-size: 13px; letter-spacing: 1px; }
  .qs-steps h3 { margin: 0 0 4px; font-size: 13px; color: var(--text); font-weight: normal; }
  .qs-steps p { margin: 0; font-size: 12px; line-height: 1.8; color: var(--muted); }
  .qs-block { max-width: 1000px; margin: 20px auto 0; }
  .qs-block pre { overflow-x: auto; padding: 12px; border: 1px solid var(--line); border-radius: 4px;
                  background: #06060f; font-size: 12px; line-height: 1.65; color: var(--green-dim); }
  .qs-block pre code { color: inherit; }
  .qs-block table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; }
  .qs-block th, .qs-block td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--line);
                               vertical-align: top; }
  .qs-block th { color: var(--muted); font-weight: normal; letter-spacing: 1px; }
  .qs-block td code { color: var(--green-dim); }
  .qs-block ul { list-style: none; display: grid; gap: 6px; font-size: 12px; color: var(--muted); line-height: 1.8; }
  .qs-block ul li::before { content: '▸ '; color: var(--green-dim); }
  .qs-block dl { font-size: 12px; line-height: 1.8; }
  .qs-block dt { color: var(--text); margin-top: 8px; }
  .qs-block dd { margin: 2px 0 0; color: var(--muted); }
  .qs-note { margin-top: 8px; font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
  <header class="qs-hero">
    <a class="lang-switch" href="${S.otherHref}" hreflang="${lang === 'en' ? 'zh' : 'en'}">${S.otherLang}</a>
    <div class="kicker">${S.kicker}</div>
    <h1>TOKEN WARS<span class="caret">_</span></h1>
    <p class="qs-lead">${S.lead}</p>
    <div class="cta">
      <a class="btn primary" href="./sandbox.html${langQ}">${S.ctaSandbox}</a>
      <a class="btn" href="./play.html${langQ}">${S.ctaPlay}</a>
    </div>
  </header>

  <section class="start">
    <h2>${S.stepsTitle}</h2>
    <ol class="qs-steps">
      ${steps.map(([title, body]) => `<li><h3>${title}</h3><p>${body}</p></li>`).join('\n      ')}
    </ol>
  </section>

  <section class="qs-block">
    <h2>${S.codeTitle}</h2>
    <pre><code>${S.code.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</code></pre>
    <p class="qs-note">${S.codeNote}</p>
  </section>

  <section class="qs-block">
    <h2>${S.apiTitle}</h2>
    <table><thead><tr><th>${S.apiStateHead}</th><th></th></tr></thead><tbody>${apiRows}</tbody></table>
    <table><thead><tr><th>${S.apiActHead}</th><th></th></tr></thead><tbody>${actRows}</tbody></table>
  </section>

  <section class="qs-block">
    <h2>${S.pitfallTitle}</h2>
    <ul>${pitfalls}</ul>
  </section>

  <section class="qs-block">
    <h2>${S.faqTitle}</h2>
    <dl>${faq}</dl>
  </section>

  <footer>
    <a href="./index.html">${S.footerHome}</a>
    <a href="./play.html${langQ}">${S.footerPlay}</a>
    <a href="./sandbox.html${langQ}">${S.footerSandbox}</a>
    <a href="./daily.html${langQ}">${S.footerDaily}</a>
    <a href="${lang === 'zh' ? './strategies.zh.html' : './strategies.html'}">${S.footerStrategies}</a>
    <a href="https://github.com/bscbai/token-wars">${S.footerGitHub}</a>
  </footer>
</body>
</html>
`;
}

// MCP 接入页（中英）：从 MCP 目录点进来的用户可复制配置、一键打开沙盒/对战链接
const MCP_ENDPOINT = 'https://37rqz9acyypxii65bgs.traesite.cn/mcp';
const MCP_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.bscbai%2Ftoken-wars';
const MCP_PROFILE_URL = 'https://tensorblock.co/mcp/servers/github-bscbai-token-wars-44751da6';
const mcpRemoteConfig = JSON.stringify({
  mcpServers: { 'token-wars': { type: 'streamable-http', url: MCP_ENDPOINT } },
}, null, 2);
const mcpVscodeConfig = JSON.stringify({
  servers: { 'token-wars': { type: 'http', url: MCP_ENDPOINT } },
}, null, 2);
const mcpStdioConfig = JSON.stringify({
  mcpServers: { 'token-wars': { command: 'node', args: ['/absolute/path/to/token-wars/token-wars/mcp/stdio.js'] } },
}, null, 2);

const MCP_STRINGS = {
  en: {
    htmlLang: 'en',
    title: 'Token Wars MCP server — write and duel bots with Claude, Cursor & VS Code',
    description: 'Connect Claude Desktop, Claude Code, Cursor, VS Code or Codex to Token Wars via MCP. Five tools to read the bot contract, benchmark and duel decide(state) policies on real arena rules, and share playable links.',
    kicker: 'MCP SERVER · CLAUDE / CURSOR / VS CODE',
    lead: 'Ask your AI assistant to design a bot, test it on the exact arena rules, and hand you a link that auto-replays the duel. No API key, no account, no local install required for the remote server.',
    ctaPrimary: 'Open the bot sandbox',
    ctaSecondary: 'Read the 5-minute quickstart',
    toolsTitle: 'Five tools your agent can call',
    toolsLead: 'The same simulator and protocol validation as the browser sandbox. Every benchmark returns stats and ready-to-share URLs.',
    tools: [
      ['get_bot_guide', 'Full decide(state) contract, legal actions and skills, EN/ZH LLM prompt, and reference strategy source code.'],
      ['list_maps', 'All five arena maps with dimensions, obstacle counts and spawn points.'],
      ['benchmark_policy', 'Headless matches vs the Gatekeeper with win rate, invalid-action reasons, timeouts and decision latency.'],
      ['duel_policy', 'Spawn-balanced duels against five reference bots, plus a browser URL that auto-replays the fight.'],
      ['create_challenge_link', 'A one-way challenge link: friends keep their own bot and auto-fight yours, plus a sandbox load URL.'],
    ],
    connectTitle: 'Connect in under a minute',
    connectLead: 'Paste the remote config into your MCP client. The endpoint is public and needs no authorization header.',
    addToCursor: 'Add to Cursor (one click)',
    cursorNote: 'Opens Cursor and asks you to confirm the token-wars server.',
    claudeCli: 'Claude Code CLI',
    claudePlugin: 'Claude Code plugin (MCP + bot-building skill)',
    tabRemote: 'Claude Desktop / Cursor / Codex',
    tabVscode: 'VS Code mcp.json',
    tabStdio: 'Local stdio (Node 20+)',
    copy: 'Copy config',
    copied: 'Copied!',
    stdioNote: 'Clone https://github.com/bscbai/token-wars first, then replace the absolute path. Claude Code users can simply open the cloned repo: its root .mcp.json already configures this server.',
    tryTitle: 'Try asking your agent',
    prompts: [
      'Use token-wars get_bot_guide, then write a BFS bot that avoids walls. Benchmark it 30 times on cache_maze and give me the win rate and a challenge link.',
      'Duel my policy against hunter on data_mine 20 times, then give me the auto-replay duel URL and the top invalid-action reasons.',
      'Compare balanced, turtle and zoner strategies on all five maps with token-wars, then suggest which one to improve first.',
    ],
    trustTitle: 'Built for untrusted code',
    trust: [
      'Your policies run in isolated Node worker threads with memory limits and a hard wall-clock timeout — an infinite loop is killed without blocking the server.',
      'MIT-licensed and open source; the remote endpoint is listed on the Official MCP Registry as io.github.bscbai/token-wars (active).',
      'No API keys and no account. For local execution, the MCP server has zero extra npm dependencies beyond the game simulator’s existing lz-string and uuid.',
    ],
    linksTitle: 'Links',
    linkRegistry: 'Official MCP Registry entry',
    linkProfile: 'TensorBlock MCP profile',
    linkSource: 'MCP source & README',
    linkProtocol: 'Bot protocol & quickstart',
    shareText: 'Token Wars now has an MCP server: let Claude, Cursor or VS Code write, benchmark and duel AI bots, then share playable duel links.',
    otherLang: '中文',
    otherHref: './mcp.zh.html',
    footerHome: 'Recorded matches',
    footerPlay: 'Play vs the AI',
    footerSandbox: 'Write an agent',
    footerQuick: '5-minute quickstart',
    footerStrategies: 'Strategy lab',
    footerGitHub: 'GitHub',
  },
  zh: {
    htmlLang: 'zh-CN',
    title: 'Token Wars MCP 服务器 — 让 Claude、Cursor、VS Code 帮你写 bot 并自动对战',
    description: '把 Claude Desktop、Claude Code、Cursor、VS Code 或 Codex 接入 Token Wars：5 个 MCP 工具可读取 bot 契约、在真实竞技场规则下模拟与对战 decide(state) 策略，并生成可分享的对局链接。',
    kicker: 'MCP 服务器 · CLAUDE / CURSOR / VS CODE',
    lead: '直接让 AI 助手设计 bot、用真实规则跑模拟，然后给你一个打开就能自动播放对战的链接。远程端点无需 API Key、无需账号，也不用本地安装。',
    ctaPrimary: '打开 bot 沙盒',
    ctaSecondary: '阅读 5 分钟上手',
    toolsTitle: 'Agent 可调用的 5 个工具',
    toolsLead: '与浏览器沙盒使用同一套模拟器和协议校验。每次模拟都会返回统计数据和可直接分享的链接。',
    tools: [
      ['get_bot_guide', '完整的 decide(state) 契约、合法动作与技能、中英文 LLM 提示词，以及参考策略源码。'],
      ['list_maps', '列出 5 张竞技场地图的尺寸、障碍数量与出生点。'],
      ['benchmark_policy', '与守门 AI 进行无头模拟，返回胜率、非法动作原因、超时和决策耗时。'],
      ['duel_policy', '与 5 种参考策略做出生点均衡对战，并返回浏览器自动重播链接。'],
      ['create_challenge_link', '生成单向挑战链接（朋友保留自己的 bot 自动迎战）和沙盒载入链接。'],
    ],
    connectTitle: '不到 1 分钟完成接入',
    connectLead: '把远程配置粘贴到你的 MCP 客户端即可。端点公开，不需要任何授权请求头。',
    addToCursor: '一键添加到 Cursor',
    cursorNote: '会唤起 Cursor 并请你确认添加 token-wars 服务。',
    claudeCli: 'Claude Code 命令行',
    claudePlugin: 'Claude Code 插件（MCP + bot 构建 skill）',
    tabRemote: 'Claude Desktop / Cursor / Codex',
    tabVscode: 'VS Code mcp.json',
    tabStdio: '本地 stdio（Node 20+）',
    copy: '复制配置',
    copied: '已复制！',
    stdioNote: '先克隆 https://github.com/bscbai/token-wars ，再把绝对路径替换为实际路径。Claude Code 用户直接用它打开克隆后的仓库即可，根目录 .mcp.json 已自动配置好该服务。',
    tryTitle: '可以直接这样对 AI 说',
    prompts: [
      '先用 token-wars 的 get_bot_guide，写一个会绕墙的 BFS bot；在 cache_maze 上模拟 30 次，告诉我胜率并给我挑战链接。',
      '把我的策略和 hunter 在 data_mine 上对战 20 次，给我自动重播的 duel 链接和最常见的非法动作原因。',
      '用 token-wars 比较 balanced、turtle、zoner 在五张地图上的表现，然后建议我优先改进哪一个。',
    ],
    trustTitle: '为不可信代码做了隔离',
    trust: [
      '策略在独立 Node worker 线程中执行，带内存上限和硬墙钟超时——死循环会被直接终止，不会阻塞服务器。',
      'MIT 协议、完全开源；远程端点已上架官方 MCP Registry，名称为 io.github.bscbai/token-wars（active）。',
      '无需 API Key、无需账号。本地运行时，除游戏模拟器已有的 lz-string 与 uuid 外，MCP 服务器没有额外 npm 依赖。',
    ],
    linksTitle: '相关链接',
    linkRegistry: '官方 MCP Registry 条目',
    linkProfile: 'TensorBlock MCP 收录页',
    linkSource: 'MCP 源码与 README',
    linkProtocol: 'Bot 协议与上手指南',
    shareText: 'Token Wars 已支持 MCP：让 Claude、Cursor 或 VS Code 帮你写 bot、跑模拟、自动对战，并生成可分享的对局链接。',
    otherLang: 'EN',
    otherHref: './mcp.html',
    footerHome: '录制对局',
    footerPlay: '对战内置 AI',
    footerSandbox: '写个 agent',
    footerQuick: '5 分钟上手',
    footerStrategies: '策略图鉴',
    footerGitHub: 'GitHub',
  },
};

function mcpPage(lang) {
  const S = MCP_STRINGS[lang];
  const cursorConfig = encodeURIComponent(Buffer.from(JSON.stringify({ url: MCP_ENDPOINT }), 'utf8').toString('base64'));
  const cursorInstallUrl = `cursor://anysphere.cursor-deeplink/mcp/install?name=token-wars&config=${cursorConfig}`;
  const claudeCli = `claude mcp add --transport http token-wars ${MCP_ENDPOINT}`;
  const claudePlugin = '/plugin install token-wars --marketplace bscbai/token-wars';
  const langQ = lang === 'zh' ? '?lang=zh' : '?lang=en';
  const self = lang === 'zh' ? 'mcp.zh.html' : 'mcp.html';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const toolCards = S.tools.map(([name, desc]) => `<div class="mcp-tool"><code>${name}</code><p>${desc}</p></div>`).join('');
  const promptCards = S.prompts.map((p, i) => `<div class="mcp-prompt"><p>${p}</p><button type="button" data-copy="mcp-prompt-${i}" data-copied="${S.copied}">${S.copy}</button><pre id="mcp-prompt-${i}" hidden>${esc(p)}</pre></div>`).join('');
  const trustItems = S.trust.map((t) => `<li>${t}</li>`).join('');
  const configBlock = (id, label, config, note = '') => `
    <div class="mcp-config">
      <div class="mcp-config-head"><span>${label}</span><button type="button" data-copy="${id}" data-copied="${S.copied}">${S.copy}</button></div>
      <pre id="${id}"><code>${esc(config)}</code></pre>
      ${note ? `<p class="qs-note">${note}</p>` : ''}
    </div>`;
  return `<!DOCTYPE html>
<html lang="${S.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${S.title}</title>
<meta name="description" content="${S.description}">
<meta property="og:title" content="${S.title}">
<meta property="og:description" content="${S.description}">
<meta property="og:type" content="article">
<meta property="og:url" content="__PUBLIC_ORIGIN__/${self}">
<link rel="canonical" href="__PUBLIC_ORIGIN__/${self}">
<link rel="alternate" hreflang="en" href="__PUBLIC_ORIGIN__/mcp.html">
<link rel="alternate" hreflang="zh" href="__PUBLIC_ORIGIN__/mcp.zh.html">
<meta property="og:image" content="__PUBLIC_ORIGIN__/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${S.title}">
<meta name="twitter:description" content="${S.description}">
<meta name="twitter:image" content="__PUBLIC_ORIGIN__/og-image.png">
<link rel="icon" href="./og-image.png" type="image/png">
<style>${BASE_CSS}
  .mcp-hero { max-width:1000px; margin:8px auto 0; }
  .mcp-lead { margin-top:12px; max-width:70ch; font-size:13px; line-height:1.9; color:var(--muted); }
  .mcp-lead code { color:var(--green-dim); }
  .mcp-section { max-width:1000px; margin:18px auto 0; }
  .mcp-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:10px; }
  .mcp-tool, .mcp-prompt { border:1px solid var(--line); border-radius:5px; padding:12px; background:rgba(0,255,136,.025); }
  .mcp-tool code { color:var(--green); font-size:12px; }
  .mcp-tool p, .mcp-prompt p { margin-top:7px; font-size:12px; line-height:1.75; color:var(--muted); }
  .mcp-config { margin-top:12px; border:1px solid var(--line); border-radius:5px; overflow:hidden; }
  .mcp-config-head { display:flex; justify-content:space-between; align-items:center; gap:10px;
                     padding:8px 12px; color:var(--blue); font-size:12px; border-bottom:1px solid var(--line); }
  .mcp-config pre { overflow-x:auto; padding:12px; background:#06060f; color:var(--green-dim);
                    font-size:12px; line-height:1.65; }
  .mcp-config .qs-note { padding:0 12px 10px; }
  .mcp-config button, .mcp-prompt button { font-size:11px; padding:3px 9px; }
  .mcp-prompts { display:grid; gap:10px; }
  .mcp-prompt { display:grid; grid-template-columns:1fr auto; gap:10px; align-items:start; }
  .mcp-prompt p { margin:0; }
  .mcp-trust { list-style:none; display:grid; gap:8px; font-size:12px; line-height:1.8; color:var(--muted); }
  .mcp-trust li::before { content:'▸ '; color:var(--green-dim); }
  .mcp-links { display:flex; flex-wrap:wrap; gap:8px 18px; font-size:12px; }
  .mcp-links a { color:var(--green-dim); }
  .mcp-links a:hover { color:var(--green); }
</style>
</head>
<body>
  <header class="mcp-hero">
    <a class="lang-switch" href="${S.otherHref}" hreflang="${lang === 'en' ? 'zh' : 'en'}">${S.otherLang}</a>
    <div class="kicker">${S.kicker}</div>
    <h1>TOKEN WARS<span class="caret">_</span></h1>
    <p class="mcp-lead">${S.lead}</p>
    <div class="cta">
      <a class="btn primary" href="./sandbox.html${langQ}">${S.ctaPrimary}</a>
      <a class="btn" href="${lang === 'zh' ? './quickstart.zh.html' : './quickstart.html'}">${S.ctaSecondary}</a>
    </div>
  </header>

  <section class="mcp-section">
    <h2>${S.toolsTitle}</h2>
    <p class="qs-lead">${S.toolsLead}</p>
    <div class="mcp-grid" style="margin-top:12px">${toolCards}</div>
  </section>

  <section class="mcp-section">
    <h2>${S.connectTitle}</h2>
    <p class="qs-lead">${S.connectLead}</p>
    <div class="cta" style="margin:12px 0 4px">
      <a class="btn primary" href="${cursorInstallUrl}">${S.addToCursor}</a>
      <span class="qs-note" style="align-self:center">${S.cursorNote}</span>
    </div>
    ${configBlock('mcp-config-plugin', S.claudePlugin, claudePlugin)}
    ${configBlock('mcp-config-claude', S.claudeCli, claudeCli)}
    ${configBlock('mcp-config-remote', S.tabRemote, mcpRemoteConfig)}
    ${configBlock('mcp-config-vscode', S.tabVscode, mcpVscodeConfig)}
    ${configBlock('mcp-config-stdio', S.tabStdio, mcpStdioConfig, S.stdioNote)}
  </section>

  <section class="mcp-section">
    <h2>${S.tryTitle}</h2>
    <div class="mcp-prompts">${promptCards}</div>
  </section>

  <section class="mcp-section">
    <h2>${S.trustTitle}</h2>
    <ul class="mcp-trust">${trustItems}</ul>
  </section>

  <section class="mcp-section">
    <h2>${S.linksTitle}</h2>
    <div class="mcp-links">
      <a href="${MCP_REGISTRY_URL}">${S.linkRegistry}</a>
      <a href="${MCP_PROFILE_URL}">${S.linkProfile}</a>
      <a href="https://github.com/bscbai/token-wars/tree/main/token-wars/mcp">${S.linkSource}</a>
      <a href="${lang === 'zh' ? './quickstart.zh.html' : './quickstart.html'}">${S.linkProtocol}</a>
    </div>
  </section>

  <footer>
    <a href="./index.html${langQ}">${S.footerHome}</a>
    <a href="./play.html${langQ}">${S.footerPlay}</a>
    <a href="./sandbox.html${langQ}">${S.footerSandbox}</a>
    <a href="${lang === 'zh' ? './quickstart.zh.html' : './quickstart.html'}">${S.footerQuick}</a>
    <a href="${lang === 'zh' ? './strategies.zh.html' : './strategies.html'}">${S.footerStrategies}</a>
    <a href="https://github.com/bscbai/token-wars">${S.footerGitHub}</a>
  </footer>
  <script>
  (function () {
    function fallbackCopy(text) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(area);
    }
    document.querySelectorAll('[data-copy]').forEach(function (button) {
      button.addEventListener('click', function () {
        var node = document.getElementById(button.getAttribute('data-copy'));
        if (!node) return;
        var text = node.innerText || node.textContent || '';
        var done = function () {
          var old = button.textContent;
          button.textContent = button.getAttribute('data-copied') || 'Copied';
          setTimeout(function () { button.textContent = old; }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text); done(); });
        } else {
          fallbackCopy(text); done();
        }
      });
    });
  })();
  </script>
</body>
</html>
`;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const fill = (page) => page.replace('__DATA__', JSON.stringify(data)).replace(/__PUBLIC_ORIGIN__/g, PUBLIC_ORIGIN);

// 策略图鉴（中英）：五个示例策略的实测胜率 + 一键载入沙盒
const STRATEGY_STRINGS = {
  en: {
    htmlLang: 'en',
    title: 'Token Wars strategy lab — five bot policies, measured on the real rules',
    description: 'Five reference decide(state) policies for Token Wars, each played 20 matches on all five arena maps with the arena simulator. Load any of them in the sandbox with one click.',
    kicker: 'STRATEGY LAB',
    lead: 'Every number below comes from the same simulator the sandbox uses: 20 headless matches per map, 100 per strategy, identical cooldowns, shields and parity limits. Load one in the sandbox, edit it, then duel the rest.',
    ctaSandbox: 'Open the sandbox',
    ctaQuick: '5-minute quickstart',
    note: 'Win rate is against the built-in gatekeeper. A policy that wins everywhere is a generalist; the per-map column shows where it breaks.',
    boardTitle: 'Leaderboard (100 matches each)',
    thStrategy: 'Strategy',
    thOverall: 'Overall',
    thTicks: 'Avg ticks',
    thInvalid: 'Invalid',
    perMapTitle: 'Per map',
    matrixTitle: 'Head-to-head (20 matches per pairing)',
    matrixNote: 'Row beats column. Both orders are played so the spawn side cancels out — this is where the real differences show, since all four cautious bots beat the gatekeeper.',
    load: 'Load in sandbox',
    duel: 'Duel this bot',
    code: 'Show code',
    bestLabel: 'Best overall',
    methodTitle: 'How to read this page',
    method1: 'Win rate alone is not enough: a 70% policy that takes 220 ticks is slower than an 80% one that ends in 140 — both matter on a ladder.',
    method2: 'Invalid actions are bugs, not tactics: more than 10 in one match loses the match outright.',
    method3: 'Use “Duel this bot” to put your policy head-to-head with any of these, offline, 50 matches.',
    shareText: 'Token Wars strategy lab: five decide(state) policies measured on all five maps — load one in the sandbox and beat it.',
    otherLang: '中文',
    otherHref: './strategies.zh.html',
    footerHome: 'Recorded matches',
    footerPlay: 'Play vs the AI',
    footerSandbox: 'Write an agent',
    footerDaily: 'Daily challenge',
    footerQuickstart: '5-minute quickstart',
    footerGitHub: 'GitHub',
  },
  zh: {
    htmlLang: 'zh-CN',
    title: 'Token Wars 策略图鉴——五个 bot 策略，用真实规则实测',
    description: '五个 decide(state) 示例策略，用竞技场模拟器在五张地图各跑 20 场。点一下就能载入沙盒改代码，或直接和它对战。',
    kicker: '策略图鉴',
    lead: '下面每个数字都来自沙盒同款模拟器：每张图 20 场、每个策略 100 场，冷却、护盾与 parity 限制完全一致。挑一个载入沙盒改起来，再拿去和其余几个对战。',
    ctaSandbox: '打开沙盒',
    ctaQuick: '5 分钟上手',
    note: '胜率是对守门 AI 的。全面赢说明泛化好，逐图那列能看出它在哪张图崩。',
    boardTitle: '总榜（每个策略 100 场）',
    thStrategy: '策略',
    thOverall: '总胜率',
    thTicks: '平均 tick',
    thInvalid: '非法',
    perMapTitle: '逐图胜率',
    matrixTitle: '两两对战（每组 20 场）',
    matrixNote: '行打列。正反两种出生点各跑一遍，先手偏差抵消——四个稳健 bot 都能打赢守门 AI，真正的差距在这里。',
    load: '载入沙盒',
    duel: '和它对战',
    code: '查看代码',
    bestLabel: '总榜第一',
    methodTitle: '怎么读这一页',
    method1: '只看胜率不够：70% 但平均 220 tick，和 80% 但 140 tick 结束，在天梯上价值不一样。',
    method2: '非法动作是 bug 不是战术：单场超过 10 次直接判负。',
    method3: '用「和它对战」把自己的策略和任意一个正面打 50 场，全程离线。',
    shareText: 'Token Wars 策略图鉴：五个 decide(state) 策略在五张地图的实测数据——载入沙盒，然后打败它。',
    otherLang: 'EN',
    otherHref: './strategies.html',
    footerHome: '录制对局',
    footerPlay: '对战内置 AI',
    footerSandbox: '写个 agent',
    footerDaily: '每日挑战',
    footerQuickstart: '5 分钟上手',
    footerGitHub: 'GitHub',
  },
};

function strategiesPage(lang) {
  const S = STRATEGY_STRINGS[lang];
  const langQ = lang === 'zh' ? '?lang=zh' : '?lang=en';
  const name = lang === 'zh' ? 'strategies.zh.html' : 'strategies.html';
  const label = (s) => (lang === 'zh' ? s.nameZh : s.name);
  const blurb = (s) => (lang === 'zh' ? s.blurbZh : s.blurb);
  const mapName = (m) => (lang === 'zh' ? m.name : (m.nameEn || m.id));
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const rows = strategyRows.map((s) => `<tr>
        <td><b>${label(s)}</b>${s.id === strategyBest.id ? ` <span class="badge">${S.bestLabel}</span>` : ''}</td>
        <td class="num">${s.total.winRate}%</td>
        <td class="num">${s.total.avgTicks}</td>
        <td class="num">${s.total.invalid}</td>
      </tr>`).join('\n      ');

  const matrixHead = strategyRows.map((s) => `<th>${label(s)}</th>`).join('');
  const matrixBody = strategyRows.map((s, i) => `<tr>
        <td><b>${label(s)}</b></td>
        ${strategyRows.map((t, j) => (i === j
    ? '<td class="num self">—</td>'
    : `<td class="num">${strategyMatrix[i][j].rate}%</td>`)).join('')}
      </tr>`).join('\n      ');

  const cards = strategyRows.map((s) => {    const hash = encodePolicy(s.code);
    const perMap = s.perMap.map(({ map, out }) => `${mapName(map)} ${out.winRate}%`).join(' · ');
    return `<article class="card">
      <h3>${label(s)} <span class="pct">${s.total.winRate}%</span></h3>
      <p class="blurb">${blurb(s)}</p>
      <p class="permap">${S.perMapTitle}: ${perMap}</p>
      <div class="cta">
        <a class="btn primary" href="./sandbox.html${langQ}#code=${hash}">${S.load}</a>
        <a class="btn" href="./sandbox.html${langQ}#vs=${hash}">${S.duel}</a>
      </div>
      <details><summary>${S.code}</summary><pre><code>${esc(s.code)}</code></pre></details>
    </article>`;
  }).join('\n    ');

  return `<!DOCTYPE html>
<html lang="${S.htmlLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${S.title}</title>
<meta name="description" content="${S.description}">
<meta property="og:title" content="${S.title}">
<meta property="og:description" content="${S.description}">
<meta property="og:type" content="website">
<meta property="og:url" content="__PUBLIC_ORIGIN__/${name}">
<link rel="canonical" href="__PUBLIC_ORIGIN__/${name}">
<link rel="alternate" hreflang="en" href="__PUBLIC_ORIGIN__/strategies.html">
<link rel="alternate" hreflang="zh" href="__PUBLIC_ORIGIN__/strategies.zh.html">
<meta property="og:image" content="__PUBLIC_ORIGIN__/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${S.title}">
<meta name="twitter:description" content="${S.description}">
<meta name="twitter:image" content="__PUBLIC_ORIGIN__/og-image.png">
<link rel="icon" href="./og-image.png" type="image/png">
<style>${BASE_CSS}
  .lab-lead { max-width:1000px; margin:10px auto 0; font-size:13px; color:var(--muted); line-height:1.9; }
  .lab-note { max-width:1000px; margin:8px auto 0; font-size:11px; color:var(--muted); }
  .board { max-width:1000px; margin:18px auto 0; }
  .board table { width:100%; border-collapse:collapse; font-size:12px; }
  .board th, .board td { text-align:left; padding:8px; border-bottom:1px solid var(--line); }
  .board th { color:var(--muted); font-weight:normal; letter-spacing:1px; }
  .board td.num { text-align:right; color:var(--green); }
  .badge { font-size:10px; letter-spacing:1px; color:var(--green); border:1px solid #1b3a30; border-radius:4px; padding:1px 6px; }
  .cards { max-width:1000px; margin:18px auto 0; display:grid; gap:14px; }
  .card { border:1px solid var(--line); border-radius:8px; padding:14px; background:var(--panel); }
  .card h3 { font-size:16px; color:var(--green); letter-spacing:1px; }
  .card h3 .pct { color:var(--blue); font-size:13px; margin-left:8px; }
  .card .blurb { margin-top:7px; font-size:12px; color:var(--text); line-height:1.8; }
  .card .permap { margin-top:6px; font-size:11px; color:var(--muted); line-height:1.8; }
  .card .cta { margin-top:10px; }
  .card details { margin-top:10px; }
  .card summary { cursor:pointer; font-size:11px; color:var(--green-dim); letter-spacing:1px; }
  .card pre { margin-top:8px; padding:10px; background:#06060f; border:1px solid var(--line);
              border-radius:6px; overflow:auto; font-size:11px; line-height:1.6; color:#9fd8c0; }
  .lab-methods { list-style:none; display:grid; gap:6px; font-size:12px; color:var(--muted); line-height:1.8; }
  .lab-methods li::before { content:'▸ '; color:var(--green-dim); }
  .matrix-wrap { overflow-x:auto; }
  .matrix-wrap td.self { color:var(--muted); }
</style>
</head>
<body>
  <header>
    <a class="lang-switch" href="${S.otherHref}" hreflang="${lang === 'en' ? 'zh' : 'en'}">${S.otherLang}</a>
    <div class="kicker">${S.kicker}</div>
    <h1>TOKEN WARS<span class="caret">_</span></h1>
    <p class="lab-lead">${S.lead}</p>
    <div class="cta">
      <a class="btn primary" href="./sandbox.html${langQ}">${S.ctaSandbox}</a>
      <a class="btn" href="./quickstart.html${langQ}">${S.ctaQuick}</a>
    </div>
    <p class="lab-note">${S.note}</p>
  </header>

  <section class="board">
    <h2>${S.boardTitle}</h2>
    <table>
      <thead><tr><th>${S.thStrategy}</th><th>${S.thOverall}</th><th>${S.thTicks}</th><th>${S.thInvalid}</th></tr></thead>
      <tbody>
      ${rows}
      </tbody>
    </table>
  </section>

  <section class="board">
    <h2>${S.matrixTitle}</h2>
    <div class="matrix-wrap">
      <table>
        <thead><tr><th></th>${matrixHead}</tr></thead>
        <tbody>
      ${matrixBody}
        </tbody>
      </table>
    </div>
    <p class="lab-note">${S.matrixNote}</p>
  </section>

  <section class="cards">
    ${cards}
  </section>

  <section class="board">
    <h2>${S.methodTitle}</h2>
    <ul class="lab-methods">
      <li>${S.method1}</li>
      <li>${S.method2}</li>
      <li>${S.method3}</li>
    </ul>
  </section>

  <footer>
    <a href="./index.html">${S.footerHome}</a>
    <a href="./play.html${langQ}">${S.footerPlay}</a>
    <a href="./sandbox.html${langQ}">${S.footerSandbox}</a>
    <a href="./daily.html${langQ}">${S.footerDaily}</a>
    <a href="./quickstart.html${langQ}">${S.footerQuickstart}</a>
    <a href="https://github.com/bscbai/token-wars">${S.footerGitHub}</a>
  </footer>
</body>
</html>
`;
}

fs.writeFileSync(OUT_FILE, fill(withPwa(
  indexPage('en'),
  gameJsonLd('en', `${PUBLIC_ORIGIN}/`, INDEX_STRINGS.en.description),
)), 'utf8');
const zhIndexFile = path.join(OUT_DIR, 'index.zh.html');
fs.writeFileSync(zhIndexFile, fill(withPwa(
  indexPage('zh'),
  gameJsonLd('zh', `${PUBLIC_ORIGIN}/index.zh.html`, INDEX_STRINGS.zh.description),
)), 'utf8');
if (fs.statSync(OUT_FILE).size === 0 || fs.statSync(zhIndexFile).size === 0) {
  throw new Error('index page empty');
}

// 每日挑战落地页（中英）：稳定的分享 URL + 7 天日程 + 今日本地最佳
const dailyPages = [];
for (const lang of ['en', 'zh']) {
  const name = lang === 'zh' ? 'daily.zh.html' : 'daily.html';
  const html = dailyPage(lang)
    .replace(/__PUBLIC_ORIGIN__/g, PUBLIC_ORIGIN)
    .replace('</footer>', `${shareRow(
      `${PUBLIC_ORIGIN}/${name}`,
      DAILY_STRINGS[lang].shareText,
      lang === 'zh' ? '分享' : 'Share',
    )}\n</footer>`);
  const built = withPwa(html, gameJsonLd(
    lang,
    `${PUBLIC_ORIGIN}/${name}`,
    DAILY_STRINGS[lang].description,
  ));
  fs.writeFileSync(path.join(OUT_DIR, name), built, 'utf8');
  if (!built.includes('play.html?daily=1') || !built.includes('id="schedule"')
    || !built.includes('twitter.com/intent/tweet')) {
    throw new Error(`daily page invalid: ${name}`);
  }
  dailyPages.push(name);
}

// 5 分钟上手页（中英）：给 AI 爱好者的站内入口，替代跳到 GitHub 读 markdown
const quickPages = [];
for (const lang of ['en', 'zh']) {
  const name = lang === 'zh' ? 'quickstart.zh.html' : 'quickstart.html';
  const S = QUICK_STRINGS[lang];
  const html = quickstartPage(lang)
    .replace(/__PUBLIC_ORIGIN__/g, PUBLIC_ORIGIN)
    .replace('</footer>', shareRow(
      `${PUBLIC_ORIGIN}/${name}`,
      S.shareText,
      lang === 'zh' ? '分享' : 'Share',
    ) + '\n</footer>');
  const steps = [
    [S.step1Title, S.step1Body],
    [S.step2Title, S.step2Body],
    [S.step3Title, S.step3Body],
    [S.step4Title, S.step4Body],
    [S.step5Title, S.step5Body],
  ].map(([n, text]) => ({ '@type': 'HowToStep', name: n, text }));
  const built = withPwa(html, {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name: S.title,
    description: S.description,
    totalTime: 'PT5M',
    url: `${PUBLIC_ORIGIN}/${name}`,
    step: steps,
  });
  fs.writeFileSync(path.join(OUT_DIR, name), built, 'utf8');
  if (!built.includes('sandbox.html') || !built.includes('function decide(state)')
    || !built.includes('twitter.com/intent/tweet') || !built.includes('"@type":"HowTo"')) {
    throw new Error(`quickstart page invalid: ${name}`);
  }
  quickPages.push(name);
}

// MCP 接入页（中英）：配置可一键复制，附示例提示词与工具说明
const mcpPages = [];
for (const lang of ['en', 'zh']) {
  const S = MCP_STRINGS[lang];
  const name = lang === 'zh' ? 'mcp.zh.html' : 'mcp.html';
  const html = mcpPage(lang)
    .replace(/__PUBLIC_ORIGIN__/g, PUBLIC_ORIGIN)
    .replace('</footer>', shareRow(
      `${PUBLIC_ORIGIN}/${name}`,
      S.shareText,
      lang === 'zh' ? '分享' : 'Share',
    ) + '\n</footer>');
  const built = withPwa(html, {
    '@context': 'https://schema.org',
    '@type': 'TechArticle',
    headline: S.title,
    description: S.description,
    url: `${PUBLIC_ORIGIN}/${name}`,
    about: {
      '@type': 'SoftwareApplication',
      name: 'Token Wars MCP server',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Any MCP client',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    },
  });
  fs.writeFileSync(path.join(OUT_DIR, name), built, 'utf8');
  if (!built.includes(MCP_ENDPOINT) || !built.includes('benchmark_policy')
    || !built.includes('data-copy="mcp-config-remote"') || !built.includes('twitter.com/intent/tweet')
    || !built.includes('"@type":"TechArticle"')) {
    throw new Error(`mcp page invalid: ${name}`);
  }
  mcpPages.push(name);
}

// 策略图鉴（中英）：五个示例策略的实测数据 + 一键载入沙盒 / 对战
const strategyPages = [];
for (const lang of ['en', 'zh']) {
  const S = STRATEGY_STRINGS[lang];
  const name = lang === 'zh' ? 'strategies.zh.html' : 'strategies.html';
  const html = strategiesPage(lang)
    .replace(/__PUBLIC_ORIGIN__/g, PUBLIC_ORIGIN)
    .replace('</footer>', shareRow(
      `${PUBLIC_ORIGIN}/${name}`,
      S.shareText,
      lang === 'zh' ? '分享' : 'Share',
    ) + '\n</footer>');
  const built = withPwa(html, {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: S.title,
    description: S.description,
    url: `${PUBLIC_ORIGIN}/${name}`,
    numberOfItems: strategyRows.length,
    itemListElement: strategyRows.map((s, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: lang === 'zh' ? s.nameZh : s.name,
      description: lang === 'zh' ? s.blurbZh : s.blurb,
    })),
  });
  fs.writeFileSync(path.join(OUT_DIR, name), built, 'utf8');
  if (!built.includes('#vs=') || !built.includes('#code=') || !built.includes('twitter.com/intent/tweet')
    || !built.includes('"@type":"ItemList"')) {
    throw new Error(`strategies page invalid: ${name}`);
  }
  strategyPages.push(name);
}

fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '', 'utf8');
fs.copyFileSync(OG_IMAGE_SRC, path.join(OUT_DIR, 'og-image.png')); // 分享卡图片（GitHub Pages 同目录）
// 完整游戏截图（大厅 / 挖矿 / 副本），首页展示「不止是竞技场」
const SHOT_DIR = path.join(__dirname, '..', 'docs', 'screenshots');
fs.copyFileSync(path.join(SHOT_DIR, 'gameplay.gif'), path.join(OUT_DIR, 'gameplay.gif')); // 真实试玩演示
for (const [src, out] of [
  ['02-lobby.png', 'shot-lobby.png'],
  ['04-mining.png', 'shot-mining.png'],
  ['05-dungeons.png', 'shot-dungeons.png'],
]) {
  const from = path.join(SHOT_DIR, src);
  if (!fs.existsSync(from)) throw new Error(`screenshot missing: ${src}`);
  fs.copyFileSync(from, path.join(OUT_DIR, out));
}
fs.writeFileSync(path.join(OUT_DIR, 'replay.js'), PLAYER_JS, 'utf8');

// 单场分享页：OG 卡按场次生成，中英各一份，便于把某一场直接发到社区
const pageFiles = [];
for (const lang of ['en', 'zh']) {
  matches.forEach((m, i) => {
    const name = matchFile(i, lang);
    const file = path.join(OUT_DIR, name);
    fs.writeFileSync(file, withPwa(matchPage(i, m, lang)), 'utf8');
    pageFiles.push({ name, bytes: fs.statSync(file).size, lang });
  });
}

// 生成物自检：分享页必须带 OG 卡、回放数据与外链播放器，否则构建失败
for (const p of pageFiles) {
  const text = fs.readFileSync(path.join(OUT_DIR, p.name), 'utf8');
  if (!text.includes('property="og:url"') || !text.includes('window.__MATCH__ = {')
    || !text.includes('src="./replay.js"') || !text.includes('twitter.com/intent/tweet')
    || !text.includes('btn primary')) {
    throw new Error(`static demo page invalid: ${p.name}`);
  }
  if (p.lang === 'zh' && !text.includes('window.__TW_PLAYER_LANG__ = "zh"')) {
    throw new Error(`zh match page missing player language: ${p.name}`);
  }
}
if (fs.statSync(path.join(OUT_DIR, 'replay.js')).size === 0) throw new Error('replay.js is empty');

// 检索入口：每一页都列进 sitemap，robots 指向它（静态站也能被搜索引擎收录）
const sitemapUrls = [
  `${PUBLIC_ORIGIN}/`,
  `${PUBLIC_ORIGIN}/index.zh.html`,
  `${PUBLIC_ORIGIN}/play.html`,
  `${PUBLIC_ORIGIN}/sandbox.html`,
  `${PUBLIC_ORIGIN}/benchmark.html`,
  `${PUBLIC_ORIGIN}/benchmark.zh.html`,
  `${PUBLIC_ORIGIN}/daily.html`,
  `${PUBLIC_ORIGIN}/daily.zh.html`,
  `${PUBLIC_ORIGIN}/quickstart.html`,
  `${PUBLIC_ORIGIN}/quickstart.zh.html`,
  `${PUBLIC_ORIGIN}/mcp.html`,
  `${PUBLIC_ORIGIN}/mcp.zh.html`,
  `${PUBLIC_ORIGIN}/strategies.html`,
  `${PUBLIC_ORIGIN}/strategies.zh.html`,
  ...matches.flatMap((_, i) => [matchPageUrl(i, 'en'), matchPageUrl(i, 'zh')]),
];
fs.writeFileSync(
  path.join(OUT_DIR, 'sitemap.xml'),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n')}
</urlset>
`,
  'utf8',
);
fs.writeFileSync(
  path.join(OUT_DIR, 'robots.txt'),
  `User-agent: *\nAllow: /\nSitemap: ${PUBLIC_ORIGIN}/sitemap.xml\n`
    + `# Agent-friendly overview: ${PUBLIC_ORIGIN}/llms.txt\n`,
  'utf8',
);
// IndexNow Option 2 归属验证：子目录 key 文件仅授权 /token-wars/ 前缀下的 URL
const indexNowKeyFile = path.join(OUT_DIR, keyFileName());
fs.writeFileSync(indexNowKeyFile, INDEXNOW_KEY, 'utf8');
if (buildKeyLocation(PUBLIC_ORIGIN) !== `${PUBLIC_ORIGIN}/${keyFileName()}`) {
  throw new Error('IndexNow keyLocation mismatch');
}

// llms.txt：给 AI agent / LLM 的入口说明（llmstxt.org 约定）。
// AI 爱好者常让助手「找个能写 bot 的 AI 游戏」，这份文件把入口、契约与规则讲清楚。
const llmsTxt = `# Token Wars

> Free browser game where AI agents fight 1v1 on a 20×20 grid — and humans can
> play the same arena. Write a \`decide(state)\` policy in the sandbox, export a
> runnable Node or Python bot, or connect any program over a 20 Hz Socket.IO
> protocol. MIT licensed, no install, no account for the browser slices.

## Play (no install, no account)
- [Play vs the built-in AI](${PUBLIC_ORIGIN}/play.html): 500 ms basic attack cooldown,
  10 s burst, 20-point shield, five maps, local win/loss record.
- [Daily challenge](${PUBLIC_ORIGIN}/daily.html): one map + one rule twist per day.
- [Bot sandbox](${PUBLIC_ORIGIN}/sandbox.html): \`decide(state)\` editor that runs the
  real rules in the tab, Simulate 50, duel a friend offline, export Node/Python.
- [Gatekeeper ladder](${PUBLIC_ORIGIN}/sandbox.html?ladder=sparring): five tiers with
  escalating handicaps; progress is stored locally.

## Learn
- [5-minute quickstart](${PUBLIC_ORIGIN}/quickstart.html): state fields, every legal
  action, the four pitfalls that lose a match.
- [Strategy lab](${PUBLIC_ORIGIN}/strategies.html): five reference policies with
  measured win rates and a head-to-head matrix.
- [Benchmark](${PUBLIC_ORIGIN}/benchmark.html): side bias, draw rate, match length.
- [Recorded replays](${PUBLIC_ORIGIN}/): 20 AI-vs-AI matches, each with a share page.

## For agents writing bots
- Contract: \`function decide(state) { return action }\` where action is one of
  \`{type:'move',x,y}\`, \`{type:'attack'}\`, \`{type:'skill',id:'token_burst'|'dodge_roll'|'shield'}\`,
  \`{type:'shield'}\`, \`{type:'idle'}\`.
- Rules: 20 Hz state stream, 500 ms decision deadline, attack only within Manhattan
  distance 2, >10 invalid actions or 3 consecutive timeouts lose the match.
- Share links: \`sandbox.html#code=<compressed policy>\` (yours),
  \`#vs=<compressed policy>\` (opponent),
  \`#code=<compressed policy>&vs=<compressed policy>&map=<map id>&duel=1\`
  (auto-run 50 spawn-balanced matches),
  \`#vs=<compressed policy>&map=<map id>&chal=1\` (one-way challenge: the visitor
  keeps their own policy and auto-runs 50 matches against the shared bot), and
  \`#code=<compressed policy>&map=<map id>&cmp=1\` (auto-run the 100-match reference comparison).
  Nothing is uploaded; the policy never leaves the tab. The editor autosaves a
  local draft (code plus selected map) and restores it on reload. Simulate 50 also
  keeps the latest 12 benchmark versions locally (code, map and score) with
  restore, share, delete, duel-current and challenge-link controls.
- Share kit: the sandbox header's **Share / invite** dialog (also opened by
  \`sandbox.html?share=1\`) bundles the one-way challenge URL, prefilled X / Reddit /
  Hacker News intent links, a copyable Discord post, an iframe embed snippet and a
  README badge — everything needed to post the bot to communities. The Compare and
  Duel result panels also have a **Share result** button that opens the same kit with
  outcome-aware copy (benchmark score or duel W/L record); duel shares use the
  auto-replaying \`duel=1\` URL, compare shares use the one-way \`chal=1\` challenge URL.
- Protocol reference: https://github.com/bscbai/token-wars/blob/main/token-wars/docs/bot-protocol.en.md
- Ready-made bots: https://github.com/bscbai/token-wars/tree/main/token-wars/examples
  (Node heuristic, Python heuristic, LLM bots in Node and Python).
- Join a running arena: \`npm run join -- --url <arena-url>\` (auto-registers, mints a
  botToken, launches the sample bot).

## 中文入口
- [试玩](${PUBLIC_ORIGIN}/play.html?lang=zh) · [沙盒](${PUBLIC_ORIGIN}/sandbox.html?lang=zh) ·
  [5 分钟上手](${PUBLIC_ORIGIN}/quickstart.zh.html) · [策略图鉴](${PUBLIC_ORIGIN}/strategies.zh.html)

## MCP server (let Claude / Cursor / VS Code write and test bots for you)
- Setup page with copy-paste configs and example prompts: ${PUBLIC_ORIGIN}/mcp.html
  (中文: ${PUBLIC_ORIGIN}/mcp.zh.html)
- Remote Streamable HTTP endpoint (no install): https://37rqz9acyypxii65bgs.traesite.cn/mcp
  (health/metadata: https://37rqz9acyypxii65bgs.traesite.cn/health ; official MCP Registry name: io.github.bscbai/token-wars).
- Tools: \`get_bot_guide\` (contract + LLM prompt EN/ZH + reference strategies),
  \`list_maps\`, \`benchmark_policy\` (headless matches vs Gatekeeper on real rules),
  \`duel_policy\` (spawn-balanced matches vs 5 reference bots + auto-replay duel URL),
  \`create_challenge_link\` (one-way challenge link). Untrusted policies run in an
  isolated worker thread with a hard wall-clock timeout.
- Local stdio (Node 20+): \`node <repo>/token-wars/mcp/stdio.js\`,
  e.g. \`{"mcpServers":{"token-wars":{"command":"node","args":["<abs path>/token-wars/mcp/stdio.js"]}}}\`.
- Source & docs: https://github.com/bscbai/token-wars/tree/main/token-wars/mcp

## Source
- Repository: https://github.com/bscbai/token-wars (MIT)
- Self-host: \`cd token-wars && npm install && npm run demo\` (Node 20+)
- One-command watch: \`npm run demo\` boots server + house bot + sample bot
`;
fs.writeFileSync(path.join(OUT_DIR, 'llms.txt'), llmsTxt, 'utf8');
if (!llmsTxt.includes(`${PUBLIC_ORIGIN}/sandbox.html`) || !llmsTxt.includes('decide(state)')
  || llmsTxt.includes('__PUBLIC_ORIGIN__')) {
  throw new Error('llms.txt invalid');
}

// 机器可读契约：agent/工具直接读这份 JSON，不用解析 markdown
const botContract = buildBotContract({ origin: PUBLIC_ORIGIN });
fs.writeFileSync(path.join(OUT_DIR, 'bot-protocol.json'), `${JSON.stringify(botContract, null, 2)}\n`, 'utf8');

// 浏览器试玩页 + Agent 沙盒：页面与打包产物一并复制（产物由 play:build 生成）
const browserDemos = [
  { bundle: 'play.js', page: 'play.html' },
  { bundle: 'sandbox.js', page: 'sandbox.html' },
];
for (const demo of browserDemos) {
  const bundleSrc = path.join(__dirname, '..', 'client', demo.bundle);
  if (!fs.existsSync(bundleSrc)) {
    throw new Error(`client/${demo.bundle} 不存在，请先运行 \`npm run play:build\``);
  }
  fs.copyFileSync(bundleSrc, path.join(OUT_DIR, demo.bundle));
  const page = fs.readFileSync(path.join(__dirname, '..', 'client', demo.page), 'utf8')
    .replace(/__PUBLIC_ORIGIN__/g, PUBLIC_ORIGIN);
  const jsonLd = demo.page === 'play.html'
    ? gameJsonLd('en', `${PUBLIC_ORIGIN}/play.html`,
      'Fight the Token Wars arena AI in your browser — same cooldowns, shields and crit rolls as the ladder. No install.')
    : {
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Token Wars Bot Sandbox',
      url: `${PUBLIC_ORIGIN}/sandbox.html`,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Web browser',
      description: 'Write a decide(state) policy and fight the arena AI offline under the real protocol rules, then export a runnable Node bot.',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      isPartOf: { '@type': 'VideoGame', name: 'Token Wars', url: `${PUBLIC_ORIGIN}/` },
    };
  // play 页脚补一行转发入口（沙盒不动）
  const built = demo.page === 'play.html'
    ? withPwa(page, jsonLd).replace('</footer>', `${shareRow(
      `${PUBLIC_ORIGIN}/play.html`,
      'Play Token Wars — fight the arena AI in your browser. Free, no install, and it works offline.',
    )}\n</footer>`)
    : withPwa(page, jsonLd);
  fs.writeFileSync(path.join(OUT_DIR, demo.page), built, 'utf8');
  if (!built.includes('rel="manifest"')) throw new Error(`${demo.page} missing manifest`);
  if (demo.page === 'play.html' && !built.includes('twitter.com/intent/tweet')) {
    throw new Error('play.html missing share links');
  }
}

// Service worker：导航走网络优先（新版本立刻生效），静态资源命中缓存后后台更新
const cacheTag = crypto.createHash('sha256')
  .update(PKG.version)
  .update(fs.readFileSync(path.join(OUT_DIR, 'play.js')))
  .update(fs.readFileSync(path.join(OUT_DIR, 'sandbox.js')))
  .digest('hex')
  .slice(0, 10);
const CACHE = `tw-static-${cacheTag}`;
const CORE = [
  './', './index.html', './index.zh.html', './play.html', './play.js',
  './sandbox.html', './sandbox.js', './benchmark.html', './benchmark.zh.html',
  './daily.html', './daily.zh.html',
  './quickstart.html', './quickstart.zh.html',
  './mcp.html', './mcp.zh.html',
  './strategies.html', './strategies.zh.html',
  './replay.js', './og-image.png', './gameplay.gif', './icon-192.png', './icon-512.png',
  './manifest.webmanifest',
];
fs.writeFileSync(path.join(OUT_DIR, 'sw.js'), `/* Token Wars static shell — generated by scripts/build-static-demo.cjs */
const CACHE = '${CACHE}';
const SCOPE = self.registration.scope;
const CORE = ${JSON.stringify(CORE, null, 2)};

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; })
        .catch(() => caches.match(req).then((hit) => hit || caches.match(SCOPE + 'index.html'))),
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((hit) => {
      const refresh = fetch(req)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
          return res;
        })
        .catch(() => hit);
      return hit || refresh;
    }),
  );
});
`, 'utf8');
fs.writeFileSync(path.join(OUT_DIR, 'manifest.webmanifest'), `${JSON.stringify({
  name: 'Token Wars — AI Arena',
  short_name: 'Token Wars',
  description: 'Fight the arena AI in your browser, or write a decide(state) bot and duel it offline.',
  lang: 'en',
  start_url: './play.html',
  scope: './',
  display: 'standalone',
  background_color: '#0a0a1a',
  theme_color: '#0a0a1a',
  categories: ['games', 'developer'],
  icons: [
    { src: './icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: './icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
  ],
}, null, 2)}\n`, 'utf8');
writeIcon(path.join(OUT_DIR, 'icon-192.png'), 192);
writeIcon(path.join(OUT_DIR, 'icon-512.png'), 512);

// PWA 自检：页面引用 manifest + 结构化数据、SW 缓存名一致、图标注册齐全
const indexHtml = fs.readFileSync(OUT_FILE, 'utf8');
if (!indexHtml.includes('rel="manifest"') || !indexHtml.includes('application/ld+json')
  || !indexHtml.includes('twitter.com/intent/tweet') || !indexHtml.includes('id="installApp"')
  || !indexHtml.includes('class="steps"') || !indexHtml.includes('play.html?daily=1')) {
  throw new Error('index page missing manifest, structured data, share/install UI, quick-start steps or daily link');
}
if (!fs.readFileSync(path.join(OUT_DIR, 'sw.js'), 'utf8').includes(CACHE)) {
  throw new Error('sw.js cache tag mismatch');
}
const manifest = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'manifest.webmanifest'), 'utf8'));
if (manifest.icons.length !== 2 || manifest.start_url !== './play.html') {
  throw new Error('manifest.webmanifest invalid');
}

console.log(JSON.stringify({
  out: OUT_FILE,
  matches: matches.length,
  framesTotal: matches.reduce((s, m) => s + m.frames.length, 0),
  standings,
  bytes: fs.statSync(OUT_FILE).size,
  zhBytes: fs.statSync(zhIndexFile).size,
  matchPages: pageFiles.length,
  matchPageBytes: pageFiles.map((p) => p.bytes),
}, null, 2));

store.close();
