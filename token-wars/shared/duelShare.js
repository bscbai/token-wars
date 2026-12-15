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

/**
 * 单向挑战链接：只把发起方的策略放进对手位（#vs=），收到链接的人用自己的
 * 当前策略应战并自动开跑，因此发起方的身份不会覆盖收到方的草稿。
 */
function buildChallengeShareUrl(baseUrl, code, mapId) {
  const clean = String(baseUrl || '').split('#')[0];
  return `${clean}#vs=${encodePolicy(code)}&map=${encodeURIComponent(mapId)}&chal=1`;
}

function isChallengeShare(hash = '') {
  return /(?:^|[#&])chal=1(?:&|$)/.test(hash);
}

module.exports = {
  buildDuelShareUrl, isDuelShare, buildChallengeShareUrl, isChallengeShare,
};
