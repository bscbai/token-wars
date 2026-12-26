#!/usr/bin/env node
/**
 * 向 IndexNow 提交静态站全部 sitemap URL（Bing / Yandex 等参与引擎共享）。
 *
 * 用法：
 *   node scripts/submit-indexnow.cjs --dry-run
 *   node scripts/submit-indexnow.cjs
 *   node scripts/submit-indexnow.cjs --origin https://token-wars.traesite.cn
 *   node scripts/submit-indexnow.cjs --retries 6 --retry-delay-ms 10000   # CI 等 Pages CDN 生效
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  DEFAULT_ORIGIN,
  INDEXNOW_KEY,
  DEFAULT_ENDPOINTS,
  buildIndexNowPayload,
  buildKeyLocation,
  parseSitemapUrls,
  remapUrlsToOrigin,
  verifyKeyFile,
  submitIndexNow,
} = require('../shared/indexNow');

const DEFAULT_SITEMAP = path.join(__dirname, '..', 'demo-site', 'sitemap.xml');

function parseArgs(argv = process.argv.slice(2)) {
  const opts = {
    origin: DEFAULT_ORIGIN,
    sourceOrigin: DEFAULT_ORIGIN,
    sitemap: DEFAULT_SITEMAP,
    dryRun: false,
    skipVerify: false,
    retries: 1,
    retryDelayMs: 5000,
    endpoints: [...DEFAULT_ENDPOINTS],
    key: INDEXNOW_KEY,
  };
  let customEndpoints = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === '--origin') opts.origin = next();
    else if (arg === '--source-origin') opts.sourceOrigin = next();
    else if (arg === '--sitemap') opts.sitemap = path.resolve(next());
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-verify') opts.skipVerify = true;
    else if (arg === '--retries') opts.retries = Math.max(1, Number.parseInt(next(), 10) || 1);
    else if (arg === '--retry-delay-ms') opts.retryDelayMs = Math.max(0, Number.parseInt(next(), 10) || 0);
    else if (arg === '--endpoint') {
      if (!customEndpoints) { opts.endpoints = []; customEndpoints = true; }
      opts.endpoints.push(next());
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(argv = process.argv.slice(2), deps = {}) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log('Usage: node scripts/submit-indexnow.cjs [--origin URL] [--dry-run] [--skip-verify] [--retries N] [--retry-delay-ms MS] [--endpoint URL]');
    return 0;
  }
  const xml = fs.readFileSync(opts.sitemap, 'utf8');
  const sitemapUrls = parseSitemapUrls(xml);
  const urls = opts.sourceOrigin === opts.origin
    ? sitemapUrls
    : remapUrlsToOrigin(sitemapUrls, opts.origin, opts.sourceOrigin);
  const payload = buildIndexNowPayload({ origin: opts.origin, urls, key: opts.key });
  const fetchImpl = deps.fetchImpl || globalThis.fetch;

  if (opts.dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      host: payload.host,
      keyLocation: payload.keyLocation,
      urlCount: payload.urlList.length,
      firstUrls: payload.urlList.slice(0, 3),
      endpoints: opts.endpoints,
    }, null, 2));
    return 0;
  }

  if (!opts.skipVerify) {
    let verification = null;
    for (let attempt = 1; attempt <= opts.retries; attempt++) {
      verification = await verifyKeyFile({ origin: opts.origin, key: opts.key, fetchImpl });
      if (verification.ok) break;
      console.warn(`[indexnow] key file check attempt ${attempt}/${opts.retries} failed (${verification.status || verification.error}) at ${verification.keyLocation}`);
      if (attempt < opts.retries && opts.retryDelayMs > 0) await sleep(opts.retryDelayMs);
    }
    if (!verification.ok) {
      console.error(`[indexnow] key file not reachable or content mismatch: ${verification.keyLocation}`);
      return 1;
    }
    console.log(`[indexnow] key file verified: ${verification.keyLocation}`);
  }

  const sleepImpl = deps.sleepImpl || sleep;
  for (let attempt = 1; attempt <= opts.retries; attempt++) {
    const { results } = await submitIndexNow({
      origin: opts.origin,
      urls,
      key: opts.key,
      endpoints: opts.endpoints,
      fetchImpl,
    });
    for (const r of results) {
      console.log(JSON.stringify({ attempt, ...r, keyLocation: buildKeyLocation(opts.origin, opts.key), submitted: urls.length }));
    }
    if (results.some((r) => r.ok)) return 0;
    // 403 SiteVerificationNotCompleted / 429 / 5xx 在 Pages 刚部署完时是暂时的，重试提交本身
    if (attempt < opts.retries && opts.retryDelayMs > 0) {
      console.warn(`[indexnow] endpoints not ready on attempt ${attempt}/${opts.retries}; retrying in ${opts.retryDelayMs} ms`);
      await sleepImpl(opts.retryDelayMs);
    }
  }
  return 1;
}

if (require.main === module) {
  main().then(
    (code) => { process.exitCode = code; },
    (err) => { console.error(`[indexnow] ${err.stack || err.message}`); process.exitCode = 1; },
  );
}

module.exports = { parseArgs, main, DEFAULT_SITEMAP };
