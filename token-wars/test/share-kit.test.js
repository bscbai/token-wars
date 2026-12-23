'use strict';

const {
  buildShareTargets, buildEmbedCode, buildChallengeBadge,
  buildXShareUrl, buildRedditShareUrl, buildHnShareUrl, buildCommunityPost,
  normalizeResult,
} = require('../shared/shareKit');

const CHALLENGE_URL = 'https://bscbai.github.io/token-wars/sandbox.html#vs=abc&map=data_mine&chal=1';

describe('聚合分享工具包', () => {
  it('为英文生成 X/Reddit/HN 意图链接和社区文案，且 URL 被编码', () => {
    const t = buildShareTargets({ url: CHALLENGE_URL, lang: 'en' });
    expect(t.x).toMatch(/^https:\/\/twitter\.com\/intent\/tweet\?text=/);
    expect(t.reddit).toMatch(/^https:\/\/www\.reddit\.com\/submit\?url=/);
    expect(t.hackernews).toMatch(/^https:\/\/news\.ycombinator\.com\/submitlink\?u=/);
    for (const href of [t.x, t.reddit, t.hackernews]) {
      const parsed = new URL(href);
      expect(parsed.search).toBeTruthy();
    }
    expect(decodeURIComponent(t.x.split('text=')[1])).toContain(CHALLENGE_URL);
    expect(new URL(t.reddit).searchParams.get('url')).toBe(CHALLENGE_URL);
    expect(new URL(t.hackernews).searchParams.get('u')).toBe(CHALLENGE_URL);
    expect(t.communityPost).toContain(CHALLENGE_URL);
    expect(t.communityPost).toMatch(/beat my Token Wars bot/i);
  });

  it('中文模式使用中文预填文案', () => {
    const t = buildShareTargets({ url: CHALLENGE_URL, lang: 'zh' });
    expect(decodeURIComponent(t.x.split('text=')[1])).toContain('我给 Token Wars 写了个');
    expect(t.communityPost).toContain('来挑战我的 Token Wars bot');
    expect(new URL(t.reddit).searchParams.get('title')).toContain('浏览器 AI 竞技场');
    expect(new URL(t.hackernews).searchParams.get('t')).toContain('decide(state)');
  });

  it('未知语言回退英文，缺 url 抛错', () => {
    expect(buildShareTargets({ url: CHALLENGE_URL, lang: 'fr' }).lang).toBe('en');
    expect(() => buildShareTargets({})).toThrow(/url/);
  });

  it('单独的平台构造器输出一致', () => {
    expect(buildXShareUrl('zh', CHALLENGE_URL)).toContain('twitter.com');
    expect(buildRedditShareUrl('en', CHALLENGE_URL)).toContain('reddit.com');
    expect(buildHnShareUrl('en', CHALLENGE_URL)).toContain('ycombinator.com');
    expect(buildCommunityPost('en', CHALLENGE_URL)).toContain(CHALLENGE_URL);
  });

  it('embed 代码是安全可粘贴的 iframe，并转义双引号', () => {
    const code = buildEmbedCode(CHALLENGE_URL);
    expect(code).toContain('<iframe');
    expect(code).toContain(`src="${CHALLENGE_URL}"`);
    expect(code).toContain('loading="lazy"');
    expect(buildEmbedCode('https://x.test/a"onerror=1')).not.toContain('a"onerror');
  });

  it('徽章 Markdown 同时包含 shields 图片和挑战链接', () => {
    const md = buildChallengeBadge(CHALLENGE_URL);
    expect(md.startsWith('[![')).toBe(true);
    expect(md).toContain('img.shields.io/badge/Token_Wars');
    expect(md).toContain(`](${CHALLENGE_URL})`);
  });
});

describe('战绩感知分享文案（v1.60 结果区 CTA）', () => {
  const duelResult = { kind: 'duel', line: 'closed a 50-match spawn-balanced duel at 32W 18L 0D' };
  const compareResult = { kind: 'compare', line: 'beat 4 of 5 reference bots with a 72% average win rate across 100 matches' };
  const DUEL_URL = 'https://bscbai.github.io/token-wars/sandbox.html#code=aaa&vs=bbb&map=data_mine&duel=1';

  it('对决战绩进入英文 X/Discord/Reddit/HN 文案，且回放 URL 保留', () => {
    const t = buildShareTargets({ url: DUEL_URL, lang: 'en', result: duelResult });
    const xText = decodeURIComponent(t.x.split('text=')[1]);
    expect(xText).toContain('32W 18L 0D');
    expect(xText).toContain('auto-replay');
    expect(xText).toContain(DUEL_URL);
    expect(t.communityPost).toContain('32W 18L 0D');
    expect(new URL(t.reddit).searchParams.get('title')).toContain('50-match');
    expect(new URL(t.hackernews).searchParams.get('t')).toContain('Token Wars:');
    expect(new URL(t.reddit).searchParams.get('url')).toBe(DUEL_URL);
  });

  it('对比战绩进入中文文案，包含击败数与平均胜率', () => {
    const zhCompare = { kind: 'compare', line: '在百场基准里击败 4/5 个参考 bot，平均胜率 72%' };
    const t = buildShareTargets({ url: CHALLENGE_URL, lang: 'zh', result: zhCompare });
    const xText = decodeURIComponent(t.x.split('text=')[1]);
    expect(xText).toContain('击败 4/5 个参考 bot');
    expect(xText).toContain('平均胜率 72%');
    expect(xText).toContain(CHALLENGE_URL);
    expect(new URL(t.reddit).searchParams.get('title')).toContain('4/5');
    expect(t.communityPost).toContain('参考 AI');
  });

  it('中文对决文案通顺地织入战绩短语', () => {
    const zhDuel = { kind: 'duel', line: '以 32 胜 18 负 0 平打完 50 场出生点平衡对战' };
    const t = buildXShareUrl('zh', DUEL_URL, zhDuel);
    const text = decodeURIComponent(t.split('text=')[1]);
    expect(text).toContain('我的 Token Wars bot 刚刚以 32 胜 18 负 0 平打完 50 场');
    expect(text).toContain(DUEL_URL);
  });

  it('缺战绩、未知 kind 或空 line 时安全回退通用挑战文案', () => {
    expect(normalizeResult(null)).toBeNull();
    expect(normalizeResult({ kind: 'bogus', line: 'x' })).toBeNull();
    expect(normalizeResult({ kind: 'duel', line: '   ' })).toBeNull();
    const fallback = buildShareTargets({ url: CHALLENGE_URL, lang: 'en', result: { kind: 'duel' } });
    expect(decodeURIComponent(fallback.x.split('text=')[1])).toContain('dared AI agents');
    const direct = buildRedditShareUrl('en', CHALLENGE_URL, { kind: 'compare' });
    expect(new URL(direct).searchParams.get('title')).toContain('browser AI-arena');
  });

  it('buildShareTargets 回传归一化后的 result', () => {
    const t = buildShareTargets({ url: CHALLENGE_URL, result: compareResult });
    expect(t.result).toEqual(compareResult);
  });
});
