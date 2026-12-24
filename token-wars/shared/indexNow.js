'use strict';

/**
 * IndexNow 即时收录（https://www.indexnow.org/documentation）纯逻辑
 *
 * 零第三方依赖、零隐式网络副作用：提交与 key 文件探测通过注入 fetchImpl 完成，
 * 既可在 Node 脚本/CI 中使用，也便于 vitest 单测。
 *
 * 采用官方 Option 2（keyLocation）：
 *   - Pages 项目子路径：https://bscbai.github.io/token-wars/<key>.txt
 *     只能提交 https://bscbai.github.io/token-wars/ 前缀下的 URL（规范要求）。
 *   - 镜像站根目录：https://token-wars.traesite.cn/<key>.txt
 *     可提交该镜像 host 根目录下全部 URL。
 */

const DEFAULT_ORIGIN = 'https://bscbai.github.io/token-wars';
const INDEXNOW_KEY = '5cb1a6bfd50586d5eb6926214650f330';
const DEFAULT_ENDPOINTS = [
  'https://api.indexnow.org/indexnow',
  'https://www.bing.com/indexnow',
];
const MAX_URLS_PER_POST = 10000;

function assertValidKey(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9-]{8,128}$/.test(key)) {
    throw new Error('IndexNow key must be 8-128 hex/dash characters');
  }
  return key;
}

function normalizeOrigin(origin) {
  const raw = String(origin || DEFAULT_ORIGIN).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid IndexNow origin: ${origin}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`IndexNow origin must be http(s): ${origin}`);
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

function keyFileName(key = INDEXNOW_KEY) {
  assertValidKey(key);
  return `${key}.txt`;
}

function buildKeyLocation(origin = DEFAULT_ORIGIN, key = INDEXNOW_KEY) {
  return `${normalizeOrigin(origin)}/${keyFileName(key)}`;
}

function decodeXmlEntities(text) {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function parseSitemapUrls(xml) {
  const urls = [];
  for (const m of String(xml || '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const u = decodeXmlEntities(m[1]).trim();
    if (u) urls.push(u);
  }
  return [...new Set(urls)];
}

/**
 * 把 sitemap 中的规范 URL 改写到另一个 origin（例如镜像站根目录），路径与查询/锚点保持不变。
 */
function remapUrlsToOrigin(urls, targetOrigin, sourceOrigin = DEFAULT_ORIGIN) {
  const from = normalizeOrigin(sourceOrigin);
  const to = normalizeOrigin(targetOrigin);
  return [...new Set(urls.map((u) => {
    const s = String(u);
    if (s !== from && !s.startsWith(`${from}/`)) {
      throw new Error(`URL ${s} does not belong to source origin ${from}`);
    }
    return to + s.slice(from.length);
  }))];
}

/**
 * 构造 IndexNow 批量提交 JSON；严格校验所有 URL 都在 keyLocation 所在目录前缀内。
 */
function buildIndexNowPayload({ origin = DEFAULT_ORIGIN, urls, key = INDEXNOW_KEY } = {}) {
  assertValidKey(key);
  const normalizedOrigin = normalizeOrigin(origin);
  const keyLocation = buildKeyLocation(normalizedOrigin, key);
  const scopePrefix = keyLocation.slice(0, keyLocation.lastIndexOf('/') + 1);
  const parsedOrigin = new URL(normalizedOrigin);
  if (!Array.isArray(urls) || urls.length === 0) {
    throw new Error('IndexNow urlList must be a non-empty array');
  }
  const unique = [...new Set(urls.map(String))];
  if (unique.length > MAX_URLS_PER_POST) {
    throw new Error(`IndexNow urlList exceeds ${MAX_URLS_PER_POST} URLs per POST`);
  }
  for (const u of unique) {
    let p;
    try { p = new URL(u); } catch { throw new Error(`Invalid URL in IndexNow submission: ${u}`); }
    if (p.host !== parsedOrigin.host || !u.startsWith(scopePrefix)) {
      throw new Error(`URL ${u} is outside keyLocation scope ${scopePrefix}`);
    }
  }
  return {
    host: parsedOrigin.host,
    key,
    keyLocation,
    urlList: unique,
  };
}

async function fetchWithTimeout(fetchImpl, url, init, timeoutMs) {
  const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  return fetchImpl(url, { ...init, signal });
}

/**
 * 线上探测 key 文件，返回 { ok, status, keyLocation, error? }，不抛网络异常。
 */
async function verifyKeyFile({ origin = DEFAULT_ORIGIN, key = INDEXNOW_KEY, fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const keyLocation = buildKeyLocation(origin, key);
  try {
    const res = await fetchWithTimeout(fetchImpl, keyLocation, { method: 'GET', headers: { 'Cache-Control': 'no-cache' } }, timeoutMs);
    const text = await res.text();
    const ok = res.status === 200 && text.trim() === key;
    return { ok, status: res.status, keyLocation };
  } catch (err) {
    return { ok: false, status: 0, keyLocation, error: err && err.message ? err.message : String(err) };
  }
}

/**
 * 向各 IndexNow 端点 POST 批量 URL，返回每个端点的 HTTP 状态（不抛 HTTP/网络错误）。
 */
async function submitIndexNow({
  origin = DEFAULT_ORIGIN,
  urls,
  key = INDEXNOW_KEY,
  endpoints = DEFAULT_ENDPOINTS,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  const payload = buildIndexNowPayload({ origin, urls, key });
  const body = JSON.stringify(payload);
  const results = [];
  for (const endpoint of endpoints) {
    try {
      const res = await fetchWithTimeout(fetchImpl, endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body,
      }, timeoutMs);
      let responseBody = '';
      try { responseBody = (await res.text()).slice(0, 500); } catch { /* ignore body read errors */ }
      results.push({
        endpoint,
        status: res.status,
        ok: res.status === 200 || res.status === 202,
        body: responseBody,
      });
    } catch (err) {
      results.push({ endpoint, status: 0, ok: false, error: err && err.message ? err.message : String(err) });
    }
  }
  return { payload, results };
}

module.exports = {
  DEFAULT_ORIGIN,
  INDEXNOW_KEY,
  DEFAULT_ENDPOINTS,
  MAX_URLS_PER_POST,
  normalizeOrigin,
  keyFileName,
  buildKeyLocation,
  parseSitemapUrls,
  remapUrlsToOrigin,
  buildIndexNowPayload,
  verifyKeyFile,
  submitIndexNow,
};
