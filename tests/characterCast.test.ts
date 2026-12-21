import { describe, expect, it, vi } from 'vitest';
import {
  consumeSessionCaptured, drawNextInboxReaction, INITIAL_HOSE_REACTION_DECK, INBOX_REACTION_KINDS,
  drawNextMarginReaction, INITIAL_REACTION_DECK, MARGIN_NOTE_CAST,
  markSessionCaptured, type HoseReactionKind, type MarginCharacterKind, type ReactionDeckState,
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

describe('Inbox reactions', () => {
  const kinds = ['tabs', ...characters].sort();
  const flavors = ['capture-url', 'capture-image', 'obsidian-link', 'promote-card'] as const;

  it('includes all nine controls and starts with an empty deck', () => {
    expect([...INBOX_REACTION_KINDS].sort()).toEqual(kinds);
    expect(INITIAL_HOSE_REACTION_DECK).toEqual({ bag: [], lastKind: null });
  });

  it.each(flavors)('draws full cycles of right-side %s cues without mutating the deck', flavor => {
    let state = INITIAL_HOSE_REACTION_DECK;
    for (let round = 0; round < 3; round++) {
      const drawn: HoseReactionKind[] = [];
      for (let i = 0; i < kinds.length; i++) {
        Object.freeze(state.bag);
        Object.freeze(state);
        const { cue, nextState } = drawNextInboxReaction(state, flavor, () => round / 2);
        expect(cue.kind).not.toBe(state.lastKind);
        expect(nextState.lastKind).toBe(cue.kind);
        expect(cue.anchor).toBe('right');
        expect(cue.sfx).toMatch(/^[A-Z]+!$/);
        expect(cue.caption).toMatch(/[a-z]/i);
        expect(cue.caption).not.toMatch(/\p{Script=Han}/u);
        if (flavor === 'promote-card') {
          expect(cue.caption).toMatch(/peel.*left.*(return|inbox)/i);
          if (cue.kind === 'toast') expect(cue.brief).toBe('Peel corner left to return');
        }
        drawn.push(cue.kind);
        state = nextState;
      }
      expect(drawn.sort()).toEqual(kinds);
      expect(state.bag).toHaveLength(0);
    }
  });

  it.each([0, 1])('avoids a forced repeat when refilling across flavors at RNG %s', value => {
    const rng = () => value;
    const first = drawNextInboxReaction(INITIAL_HOSE_REACTION_DECK, 'capture-url', rng).cue.kind;
    const { cue, nextState } = drawNextInboxReaction({ bag: [], lastKind: first }, 'promote-card', rng);
    expect(cue.kind).not.toBe(first);
    expect([cue.kind, ...nextState.bag].sort()).toEqual(kinds);
  });
});

describe('Inbox capture session', () => {
  it('consumes only the requested ID once and leaves previous snapshots intact', () => {
    const empty = new Set<string>();
    const first = markSessionCaptured(empty, 'one');
    const both = markSessionCaptured(markSessionCaptured(first, 'two'), 'one');
    expect(consumeSessionCaptured(both, 'waiting')).toEqual({ wasCapturedInSession: false, next: both });
    const consumed = consumeSessionCaptured(both, 'one');
    expect(consumed).toEqual({ wasCapturedInSession: true, next: new Set(['two']) });
    expect(consumeSessionCaptured(consumed.next, 'one').wasCapturedInSession).toBe(false);
    expect([...empty]).toEqual([]);
    expect([...first]).toEqual(['one']);
    expect([...both]).toEqual(['one', 'two']);
  });
});
