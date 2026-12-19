import { describe, expect, it } from 'vitest';
import { uniqueBoardSlug } from '../src/App';
import { isValidBoardSlug } from '../src/core/types';

describe('Bombadil fuzzing regressions', () => {
  it('allocates distinct valid slugs when creating consecutive boards with duplicate or colliding titles', () => {
    const taken = new Set<string>(['agent-spec-debate', 'making-of-storyboard']);

    const firstEvil = uniqueBoardSlug('../../evil', taken);
    expect(firstEvil).toBe('evil');
    expect(isValidBoardSlug(firstEvil)).toBe(true);
    taken.add(firstEvil);

    const secondEvil = uniqueBoardSlug('../../evil', taken);
    expect(secondEvil).toBe('evil-2');
    expect(isValidBoardSlug(secondEvil)).toBe(true);
    taken.add(secondEvil);

    const thirdEvil = uniqueBoardSlug('EVIL!!!', taken);
    expect(thirdEvil).toBe('evil-3');
    expect(isValidBoardSlug(thirdEvil)).toBe(true);
  });

  it('truncates long colliding slugs cleanly without violating the 48-char slug limit', () => {
    const longTitle = 'x'.repeat(120);
    const taken = new Set<string>([uniqueBoardSlug(longTitle, [])]);
    const second = uniqueBoardSlug(longTitle, taken);
    expect(second.length).toBeLessThanOrEqual(48);
    expect(second.endsWith('-2')).toBe(true);
    expect(isValidBoardSlug(second)).toBe(true);
    expect(taken.has(second)).toBe(false);
  });

  it('avoids collisions when two emoji/HTML titles sanitize to identical ASCII slugs', () => {
    const payload = '🔥🚀 <img src=x onerror="window.__xss=1">';
    const first = uniqueBoardSlug(payload, []);
    const second = uniqueBoardSlug(payload, [first]);
    expect(first).not.toBe(second);
    expect(isValidBoardSlug(first)).toBe(true);
    expect(isValidBoardSlug(second)).toBe(true);
  });
});
