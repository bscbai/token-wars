'use strict';

/**
 * 战绩徽章（CLI --badge 与沙盒「Copy badge」共用）
 *
 * 用途：让 bot 作者把「Token Wars 78% vs gatekeeper」放进自己的 README，
 * 既是一个可炫耀的指标，也是一条回到游戏的链接。
 */

const BADGE_LABEL = 'Token Wars';
const BADGE_COLOR = '00ff88';
const DEFAULT_ORIGIN = 'https://bscbai.github.io/token-wars';

/** 徽章右侧文案：78% vs gatekeeper */
function badgeMessage(winRate) {
  const rate = Math.max(0, Math.min(100, Math.round(Number(winRate) || 0)));
  return `${rate}% vs gatekeeper`;
}

/** shields.io 静态徽章 URL（空格转下划线，百分号转义） */
function badgeUrl(winRate, options = {}) {
  const color = options.color || BADGE_COLOR;
  const label = BADGE_LABEL.replace(/ /g, '_');
  const message = badgeMessage(winRate).replace(/%/g, '%25').replace(/ /g, '_');
  return `https://img.shields.io/badge/${label}-${message}-${color}`;
}

/**
 * @param {{ winRate?: number, matches?: number, origin?: string }} stats
 * @returns {{ url: string, markdown: string, text: string }}
 */
function buildBadge(stats = {}) {
  const origin = stats.origin || DEFAULT_ORIGIN;
  const url = badgeUrl(stats.winRate);
  const link = `${origin}/sandbox.html`;
  const over = stats.matches ? ` over ${stats.matches} matches` : '';
  return {
    url,
    markdown: `[![Token Wars](${url})](${link})`,
    text: `Token Wars: ${badgeMessage(stats.winRate)}${over} — ${link}`,
  };
}

module.exports = {
  buildBadge, badgeUrl, badgeMessage, BADGE_COLOR, DEFAULT_ORIGIN,
};
