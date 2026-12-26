'use strict';

const {
  INDEXNOW_KEY,
  DEFAULT_ORIGIN,
  DEFAULT_ENDPOINTS,
  keyFileName,
  buildKeyLocation,
  parseSitemapUrls,
  remapUrlsToOrigin,
  buildIndexNowPayload,
  verifyKeyFile,
  submitIndexNow,
} = require('../shared/indexNow');
const { parseArgs, main } = require('../scripts/submit-indexnow.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PAGES_URLS = [
  'https://bscbai.github.io/token-wars/',
  'https://bscbai.github.io/token-wars/sandbox.html',
  'https://bscbai.github.io/token-wars/index.zh.html',
];
const MIRROR = 'https://token-wars.traesite.cn';

function mockResponse(status, text = '') {
  return { status, text: async () => text };
}

describe('IndexNow 纯函数与校验', () => {
  it('使用合法的持久 32 位十六进制 key 并在对应 origin 生成 keyLocation', () => {
    expect(INDEXNOW_KEY).toMatch(/^[0-9a-f]{32}$/);
    expect(keyFileName()).toBe(`${INDEXNOW_KEY}.txt`);
    expect(buildKeyLocation(DEFAULT_ORIGIN)).toBe(`${DEFAULT_ORIGIN}/${INDEXNOW_KEY}.txt`);
    expect(buildKeyLocation(`${MIRROR}/`)).toBe(`${MIRROR}/${INDEXNOW_KEY}.txt`);
  });

  it('解析 sitemap <loc> 并解码 XML 实体、去重', () => {
    const xml = '<?xml version="1.0"?><urlset>'
      + `<url><loc>${DEFAULT_ORIGIN}/sandbox.html?a=1&amp;b=2</loc></url>`
      + `<url><loc>${DEFAULT_ORIGIN}/sandbox.html?a=1&amp;b=2</loc></url>`
      + `<url><loc>${DEFAULT_ORIGIN}/play.html</loc></url></urlset>`;
    expect(parseSitemapUrls(xml)).toEqual([
      `${DEFAULT_ORIGIN}/sandbox.html?a=1&b=2`,
      `${DEFAULT_ORIGIN}/play.html`,
    ]);
  });

  it('把规范 sitemap URL 映射到镜像根目录且保留路径', () => {
    expect(remapUrlsToOrigin(PAGES_URLS, MIRROR, DEFAULT_ORIGIN)).toEqual([
      `${MIRROR}/`,
      `${MIRROR}/sandbox.html`,
      `${MIRROR}/index.zh.html`,
    ]);
    expect(() => remapUrlsToOrigin(['https://evil.example.com/x'], MIRROR, DEFAULT_ORIGIN)).toThrow(/does not belong/);
  });

  it('按 Option 2 规则允许子路径 key 提交目录内 URL，拒绝跨目录或跨 host', () => {
    const pages = buildIndexNowPayload({ origin: DEFAULT_ORIGIN, urls: PAGES_URLS });
    expect(pages.host).toBe('bscbai.github.io');
    expect(pages.keyLocation).toBe(`${DEFAULT_ORIGIN}/${INDEXNOW_KEY}.txt`);
    expect(pages.urlList).toHaveLength(3);

    const mirror = buildIndexNowPayload({
      origin: MIRROR,
      urls: remapUrlsToOrigin(PAGES_URLS, MIRROR, DEFAULT_ORIGIN),
    });
    expect(mirror.host).toBe('token-wars.traesite.cn');
    expect(mirror.keyLocation).toBe(`${MIRROR}/${INDEXNOW_KEY}.txt`);

    expect(() => buildIndexNowPayload({
      origin: DEFAULT_ORIGIN,
      urls: ['https://bscbai.github.io/other-repo/page.html'],
    })).toThrow(/outside keyLocation scope/);
    expect(() => buildIndexNowPayload({
      origin: DEFAULT_ORIGIN,
      urls: [`${MIRROR}/sandbox.html`],
    })).toThrow(/outside keyLocation scope/);
    expect(() => buildIndexNowPayload({ origin: DEFAULT_ORIGIN, urls: [] })).toThrow(/non-empty/);
    expect(() => buildIndexNowPayload({ origin: DEFAULT_ORIGIN, urls: PAGES_URLS, key: 'short' })).toThrow(/key/);
  });

  it('verifyKeyFile 仅在 HTTP 200 且正文 trim 等于 key 时通过，网络异常不抛出', async () => {
    const good = await verifyKeyFile({
      origin: MIRROR,
      fetchImpl: async (url) => {
        expect(url).toBe(`${MIRROR}/${INDEXNOW_KEY}.txt`);
        return mockResponse(200, `${INDEXNOW_KEY}\n`);
      },
    });
    expect(good.ok).toBe(true);

    const wrong = await verifyKeyFile({ fetchImpl: async () => mockResponse(200, 'wrong') });
    expect(wrong.ok).toBe(false);
    const missing = await verifyKeyFile({ fetchImpl: async () => mockResponse(404, 'not found') });
    expect(missing.ok).toBe(false);
    const down = await verifyKeyFile({ fetchImpl: async () => { throw new Error('ECONNRESET'); } });
    expect(down).toEqual(expect.objectContaining({ ok: false, status: 0, error: 'ECONNRESET' }));
  });

  it('submitIndexNow 发送正确 JSON POST，接受 200/202，记录 403 与网络错误而不抛出', async () => {
    const calls = [];
    const { payload, results } = await submitIndexNow({
      origin: DEFAULT_ORIGIN,
      urls: PAGES_URLS,
      endpoints: ['https://ep1.example/indexnow', 'https://ep2.example/indexnow', 'https://ep3.example/indexnow'],
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        if (url.includes('ep1')) return mockResponse(202, 'Accepted');
        if (url.includes('ep2')) return mockResponse(403, 'Forbidden');
        throw new Error('socket hang up');
      },
    });
    expect(JSON.parse(calls[0].init.body)).toEqual(payload);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers['Content-Type']).toContain('application/json');
    expect(results.map((r) => [r.status, r.ok])).toEqual([[202, true], [403, false], [0, false]]);
    expect(DEFAULT_ENDPOINTS.length).toBeGreaterThanOrEqual(1);
  });

  it('CLI parseArgs 支持镜像 origin、dry-run 与自定义端点', () => {
    const opts = parseArgs(['--origin', MIRROR, '--dry-run', '--retries', '3', '--endpoint', 'https://ep.example/indexnow']);
    expect(opts.origin).toBe(MIRROR);
    expect(opts.dryRun).toBe(true);
    expect(opts.retries).toBe(3);
    expect(opts.endpoints).toEqual(['https://ep.example/indexnow']);
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown argument/);
  });

  it('CLI main dry-run 不发网络请求；真实模式先验 key 再提交并按结果返回退出码', async () => {
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tw-in-')), 'sitemap.xml');
    fs.writeFileSync(tmp, `<urlset>${PAGES_URLS.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`, 'utf8');
    let called = 0;
    const neverFetch = async () => { called++; throw new Error('should not fetch'); };
    expect(await main(['--dry-run', '--sitemap', tmp], { fetchImpl: neverFetch })).toBe(0);
    expect(called).toBe(0);

    const mirrorUrls = remapUrlsToOrigin(PAGES_URLS, MIRROR, DEFAULT_ORIGIN);
    const fetchOk = async (url, init) => {
      called++;
      if (init.method === 'GET') return mockResponse(200, INDEXNOW_KEY);
      expect(JSON.parse(init.body).urlList).toEqual(mirrorUrls);
      return mockResponse(200, 'OK');
    };
    expect(await main(['--origin', MIRROR, '--sitemap', tmp], { fetchImpl: fetchOk })).toBe(0);

    const fetchForbidden = async () => mockResponse(403, 'Forbidden');
    expect(await main(['--origin', MIRROR, '--sitemap', tmp, '--skip-verify'], { fetchImpl: fetchForbidden })).toBe(1);

    // 403 SiteVerificationNotCompleted 在第 3 次提交时恢复 202，验证提交阶段自身也会重试
    let postAttempts = 0;
    const flakyThenOk = async (url, init) => {
      if (init.method === 'GET') return mockResponse(200, INDEXNOW_KEY);
      postAttempts++;
      if (postAttempts <= 2) return mockResponse(403, 'SiteVerificationNotCompleted');
      return mockResponse(202, 'Accepted');
    };
    expect(await main(
      ['--origin', MIRROR, '--sitemap', tmp, '--retries', '5', '--retry-delay-ms', '1000'],
      { fetchImpl: flakyThenOk, sleepImpl: async () => {} },
    )).toBe(0);
    // 每次尝试打 2 个端点：第 1 次全 403（2 次 POST），第 2 次全 202（再 2 次 POST）
    expect(postAttempts).toBe(4);
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  });
});
