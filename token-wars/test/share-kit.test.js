'use strict';

const {
  buildShareTargets, buildEmbedCode, buildChallengeBadge,
  buildXShareUrl, buildRedditShareUrl, buildHnShareUrl, buildCommunityPost,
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
