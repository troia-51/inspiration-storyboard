import { describe, expect, it, vi } from 'vitest';
import {
  drawNextMarginReaction, INITIAL_REACTION_DECK, MARGIN_NOTE_CAST,
  type MarginCharacterKind, type ReactionDeckState,
} from '../src/core/characterCast';

const characters = ['toast', 'checkbox', 'slider', 'rating', 'toggle', 'tooltip', 'progress', 'button'] as const;
const fullCast = [...characters].sort();

describe('MARGIN_NOTE_CAST', () => {
  it('has exactly eight distinct characters with captions and sound effects', () => {
    expect(MARGIN_NOTE_CAST.map(cue => cue.kind).sort()).toEqual(fullCast);
    for (const cue of MARGIN_NOTE_CAST) {
      expect(cue.caption.trim(), cue.kind).not.toBe('');
      expect(cue.sfx.trim(), cue.kind).not.toBe('');
    }
    expect(INITIAL_REACTION_DECK).toStrictEqual({ bag: [], lastKind: null });
  });
});

describe('drawNextMarginReaction', () => {
  it.each([0, 0.5, 0.999999, 1])('draws each character exactly once per bag at constant RNG %s', value => {
    let state = INITIAL_REACTION_DECK;
    for (let round = 0; round < 6; round++) {
      const drawn: MarginCharacterKind[] = [];
      for (let i = 0; i < characters.length; i++) {
        const { cue, nextState } = drawNextMarginReaction(state, () => value);
        expect(cue.kind).not.toBe(state.lastKind);
        expect(cue).toEqual(MARGIN_NOTE_CAST.find(c => c.kind === cue.kind));
        expect(nextState.lastKind).toBe(cue.kind);
        drawn.push(cue.kind);
        expect([...drawn, ...nextState.bag].sort()).toEqual(fullCast);
        state = nextState;
      }
      expect(state.bag).toHaveLength(0);
      expect(drawn.sort()).toEqual(fullCast);
    }
  });

  it.each([0, 0.999999])('avoids a forced collision at refill even at RNG %s', value => {
    // Constant shuffles alone can miss the case where the next bag starts with the previous last kind.
    const rng = () => value;
    const first = drawNextMarginReaction(INITIAL_REACTION_DECK, rng).cue.kind;
    const previous = drawNextMarginReaction({ bag: [first], lastKind: null }, rng);
    expect(previous.nextState).toEqual({ bag: [], lastKind: first });
    const { cue, nextState } = drawNextMarginReaction(previous.nextState, rng);
    expect(cue.kind).not.toBe(first);
    expect(nextState.bag).toContain(first);
    expect([cue.kind, ...nextState.bag].sort()).toEqual(fullCast);
  });

  it('shuffles on refill and consumes the remaining order without re-rolling', () => {
    const order = (value: number) => {
      const { cue, nextState } = drawNextMarginReaction(INITIAL_REACTION_DECK, () => value);
      return [cue.kind, ...nextState.bag];
    };
    expect(order(0)).not.toEqual(order(0.999999));
    const rng = vi.fn(() => 0);
    const { cue, nextState } = drawNextMarginReaction({ bag: ['rating', 'slider'], lastKind: 'button' }, rng);
    expect(cue.kind).toBe('rating');
    expect(nextState).toEqual({ bag: ['slider'], lastKind: 'rating' });
    expect(rng).not.toHaveBeenCalled();
  });

  it('leaves the caller’s state and bag intact on refill, collision and ordinary draws', () => {
    const inputs: ReactionDeckState[] = [
      { bag: [], lastKind: null },
      { bag: ['button', 'rating', 'checkbox'], lastKind: 'button' },
      { bag: ['progress', 'tooltip'], lastKind: 'toast' },
    ];
    for (const input of inputs) {
      const snapshot = structuredClone(input);
      Object.freeze(input.bag);
      Object.freeze(input);
      const { cue, nextState } = drawNextMarginReaction(input, () => 0);
      expect(input).toEqual(snapshot);
      expect(nextState).not.toBe(input);
      expect(nextState.bag).not.toBe(input.bag);
      expect(cue.kind).not.toBe(input.lastKind);
      expect(drawNextMarginReaction(input, () => 0)).toEqual({ cue, nextState });
    }
  });
});
