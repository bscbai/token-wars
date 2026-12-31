'use strict';

function dashPath(map, from, to, range = 3) {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  if (!dx && !dy) return [];

  const horizontal = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);
  const stepX = horizontal ? dx : 0;
  const stepY = horizontal ? 0 : dy;
  const path = [];
  let x = from.x;
  let y = from.y;

  for (let i = 0; i < range; i++) {
    const nx = x + stepX;
    const ny = y + stepY;
    if (nx < 0 || ny < 0 || nx >= map.width || ny >= map.height) break;
    if (map.obstacles.some(([ox, oy]) => ox === nx && oy === ny)) break;
    // Do not dash through or onto the opponent.
    if (nx === to.x && ny === to.y) break;
    path.push({ x: nx, y: ny });
    x = nx;
    y = ny;
  }
  return path;
}

module.exports = { dashPath };
