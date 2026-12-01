/**
 * 战绩徽章（shared/botBadge.js）
 *
 * 徽章是给 bot 作者放进自己 README 的分享物料，格式必须稳定：
 * 空格、百分号编码错了 shields.io 就会 404 或显示乱码。
 */

const { buildBadge, badgeUrl, badgeMessage, DEFAULT_ORIGIN } = require('../shared/botBadge');

describe('战绩徽章', () => {
  it('shields.io URL 的编码符合约定（空格→下划线，%→%25）', () => {
    expect(badgeUrl(78)).toBe('https://img.shields.io/badge/Token_Wars-78%25_vs_gatekeeper-00ff88');
    expect(badgeUrl(100)).toBe('https://img.shields.io/badge/Token_Wars-100%25_vs_gatekeeper-00ff88');
    expect(badgeUrl(0)).toBe('https://img.shields.io/badge/Token_Wars-0%25_vs_gatekeeper-00ff88');
  });

  it('胜率四舍五入并夹在 0–100，异常输入按 0 处理', () => {
    expect(badgeMessage(78.4)).toBe('78% vs gatekeeper');
    expect(badgeMessage(78.6)).toBe('79% vs gatekeeper');
    expect(badgeMessage(120)).toBe('100% vs gatekeeper');
    expect(badgeMessage(Number.NaN)).toBe('0% vs gatekeeper');
  });

  it('markdown 链接回到沙盒页，text 带上场次', () => {
    const badge = buildBadge({ winRate: 78, matches: 50 });
    expect(badge.markdown).toBe(`[![Token Wars](${badge.url})](${DEFAULT_ORIGIN}/sandbox.html)`);
    expect(badge.text).toContain('78% vs gatekeeper over 50 matches');
    expect(badge.text).toContain(`${DEFAULT_ORIGIN}/sandbox.html`);
  });

  it('可以换 origin（镜像站）与颜色', () => {
    const badge = buildBadge({ winRate: 50, origin: 'https://example.test' });
    expect(badge.markdown).toContain('https://example.test/sandbox.html');
    expect(badge.text).toContain('https://example.test/sandbox.html');
    expect(badgeUrl(50, { color: '88aaff' })).toContain('-88aaff');
  });
});
