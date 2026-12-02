'use strict';

const { buildDuelShareUrl, isDuelShare } = require('../shared/duelShare');
const { decodePolicy } = require('../shared/policyLink');

describe('对战分享链接', () => {
  it('保留查询参数、移除旧 hash，并携带双方策略、地图与自动对战标记', () => {
    const url = buildDuelShareUrl(
      'https://example.test/sandbox.html?lang=zh#code=old',
      'function decide() { return {type:"idle"}; }',
      'function decide() { return {type:"attack"}; }',
      'cache_maze',
    );
    const parsed = new URL(url);
    expect(parsed.search).toBe('?lang=zh');
    expect(parsed.hash).toContain('map=cache_maze');
    expect(parsed.hash).toContain('duel=1');
    expect(isDuelShare(parsed.hash)).toBe(true);
  });

  it('双方策略载荷都可无损解码', () => {
    const mine = 'function decide(state) {\n  return { type: "idle" };\n}';
    const theirs = 'function decide(state) {\n  return { type: "attack" };\n}';
    const url = buildDuelShareUrl('https://example.test/sandbox.html', mine, theirs, 'data_mine');
    expect(decodePolicy(/(?:^|[#&])code=([^&]+)/.exec(url)[1])).toBe(mine);
    expect(decodePolicy(/(?:^|[#&])vs=([^&]+)/.exec(url)[1])).toBe(theirs);
  });

  it('只把精确的 duel=1 视为自动对战链接', () => {
    expect(isDuelShare('#code=x&duel=1')).toBe(true);
    expect(isDuelShare('#duel=1&map=data_mine')).toBe(true);
    expect(isDuelShare('#duel=10')).toBe(false);
    expect(isDuelShare('#code=duel=1')).toBe(false);
    expect(isDuelShare('')).toBe(false);
  });
});
