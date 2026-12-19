export type MarginCharacterKind =
  | 'toast'
  | 'checkbox'
  | 'slider'
  | 'rating'
  | 'toggle'
  | 'tooltip'
  | 'progress'
  | 'button';

export interface MarginCharacterCue {
  kind: MarginCharacterKind;
  sfx: string;
  caption: string;
}

export const MARGIN_NOTE_CAST: readonly MarginCharacterCue[] = [
  { kind: 'toast', sfx: 'DING!', caption: 'Margin note!' },
  { kind: 'checkbox', sfx: 'SPLAT!', caption: 'Jotted down!' },
  { kind: 'slider', sfx: 'TOOT!', caption: 'Fresh take!' },
  { kind: 'rating', sfx: 'POP!', caption: 'Starred thought!' },
  { kind: 'toggle', sfx: 'CLICK!', caption: 'Bright idea!' },
  { kind: 'tooltip', sfx: 'TWEET!', caption: 'Pinned to desk!' },
  { kind: 'progress', sfx: 'PHEW!', caption: 'Cooking on canvas!' },
  { kind: 'button', sfx: 'BOP!', caption: 'Bopped a note on!' },
] as const;

export interface ReactionDeckState {
  bag: readonly MarginCharacterKind[];
  lastKind: MarginCharacterKind | null;
}

export const INITIAL_REACTION_DECK: ReactionDeckState = {
  bag: [],
  lastKind: null,
};

function shuffleKinds(
  kinds: readonly MarginCharacterKind[],
  rng: () => number,
): MarginCharacterKind[] {
  const out = [...kinds];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Draws the next Rubber Hose character from a shuffled bag so every consecutive
 * Margin Note triggers a distinct 1930s animated character with zero back-to-back repeats.
 */
export function drawNextMarginReaction(
  state: ReactionDeckState,
  rng: () => number = Math.random,
): { cue: MarginCharacterCue; nextState: ReactionDeckState } {
  let bag = state.bag.length > 0 ? [...state.bag] : shuffleKinds(MARGIN_NOTE_CAST.map(c => c.kind), rng);
  if (bag.length > 1 && state.lastKind !== null && bag[0] === state.lastKind) {
    // Swap the first item with a later item so consecutive bags never repeat back-to-back.
    const swapIdx = 1 + Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (bag.length - 1));
    [bag[0], bag[swapIdx]] = [bag[swapIdx], bag[0]];
  }
  const pickedKind = bag.shift()!;
  const cue = MARGIN_NOTE_CAST.find(c => c.kind === pickedKind) ?? MARGIN_NOTE_CAST[0];
  return {
    cue,
    nextState: {
      bag,
      lastKind: pickedKind,
    },
  };
}
