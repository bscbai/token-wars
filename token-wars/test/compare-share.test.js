'use strict';

const { buildCompareShareUrl, isCompareShare } = require('../shared/compareShare');
const { decodePolicy } = require('../shared/policyLink');

describe('对比结果分享链接', () => {
  it('保留查询参数、移除旧 hash，并携带地图与自动对比标记', () => {
    const url = buildCompareShareUrl('https://example.test/sandbox.html?lang=zh#code=old', 'function decide(state) { return {type:"idle"}; }', 'cache_maze');
    const parsed = new URL(url);
    expect(parsed.search).toBe('?lang=zh');
    expect(parsed.hash).toContain('map=cache_maze');
    expect(parsed.hash).toContain('cmp=1');
    expect(isCompareShare(parsed.hash)).toBe(true);
  });

  it('策略载荷可无损解码', () => {
    const code = 'function decide(state) {\n  return { type: "attack" };\n}';
    const url = buildCompareShareUrl('https://example.test/sandbox.html', code, 'data_mine');
    const encoded = /[#&]code=([^&]+)/.exec(url)[1];
    expect(decodePolicy(encoded)).toBe(code);
  });

  it('只把精确的 cmp=1 视为自动对比链接', () => {
    expect(isCompareShare('#code=x&cmp=1')).toBe(true);
    expect(isCompareShare('#cmp=1&map=data_mine')).toBe(true);
    expect(isCompareShare('#cmp=10')).toBe(false);
    expect(isCompareShare('#code=cmp=1')).toBe(false);
    expect(isCompareShare('')).toBe(false);
  });
});
