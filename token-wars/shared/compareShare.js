'use strict';

const { encodePolicy } = require('./policyLink');

function buildCompareShareUrl(baseUrl, code, mapId) {
  const clean = String(baseUrl || '').split('#')[0];
  return `${clean}#code=${encodePolicy(code)}&map=${encodeURIComponent(mapId)}&cmp=1`;
}

function isCompareShare(hash = '') {
  return /(?:^|[#&])cmp=1(?:&|$)/.test(hash);
}

module.exports = { buildCompareShareUrl, isCompareShare };
