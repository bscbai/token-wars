import { describe, it, expect } from 'vitest';
import { dashPath } from '../shared/arenaDash.js';

const map = (obstacles = []) => ({ width: 7, height: 7, obstacles });

describe('arena dash path', () => {
  it('moves up to three orthogonal tiles instead of jumping diagonally', () => {
    const path = dashPath(map(), { x: 1, y: 1 }, { x: 6, y: 6 }, 3);
    expect(path).toEqual([{ x: 2, y: 1 }, { x: 3, y: 1 }, { x: 4, y: 1 }]);
    for (let i = 1; i < path.length; i++) {
      expect(Math.abs(path[i].x - path[i - 1].x) + Math.abs(path[i].y - path[i - 1].y)).toBe(1);
    }
  });

  it('stops before an obstacle rather than dashing through it', () => {
    expect(dashPath(map([[3, 3]]), { x: 1, y: 3 }, { x: 6, y: 3 }, 3))
      .toEqual([{ x: 2, y: 3 }]);
  });

  it('does not land on the opponent', () => {
    expect(dashPath(map(), { x: 1, y: 3 }, { x: 3, y: 3 }, 3))
      .toEqual([{ x: 2, y: 3 }]);
  });

  it('stays inside map bounds', () => {
    expect(dashPath(map(), { x: 5, y: 5 }, { x: 6, y: 6 }, 3))
      .toEqual([{ x: 6, y: 5 }]);
  });

  it('returns no movement when already on the target tile', () => {
    expect(dashPath(map(), { x: 3, y: 3 }, { x: 3, y: 3 }, 3)).toEqual([]);
  });
});
