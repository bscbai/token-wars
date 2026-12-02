'use strict';

const { encodePolicy } = require('./policyLink');

function buildDuelShareUrl(baseUrl, code, opponentCode, mapId) {
  const clean = String(baseUrl || '').split('#')[0];
  return `${clean}#code=${encodePolicy(code)}&vs=${encodePolicy(opponentCode)}`
    + `&map=${encodeURIComponent(mapId)}&duel=1`;
}

function isDuelShare(hash = '') {
  return /(?:^|[#&])duel=1(?:&|$)/.test(hash);
}

module.exports = { buildDuelShareUrl, isDuelShare };
