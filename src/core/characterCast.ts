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

export type FeedbackDockAnchor = 'left' | 'right';
export type HoseReactionKind = MarginCharacterKind | 'tabs';

export interface HoseReactionCue {
  kind: HoseReactionKind;
  sfx: string;
  caption: string;
  brief?: string;
  anchor: FeedbackDockAnchor;
}

export interface HoseReactionDeckState {
  bag: readonly HoseReactionKind[];
  lastKind: HoseReactionKind | null;
}

export const INITIAL_HOSE_REACTION_DECK: HoseReactionDeckState = { bag: [], lastKind: null };
export type InboxReactionFlavor = 'capture-url' | 'capture-image' | 'obsidian-link' | 'promote-card';
export const INBOX_REACTION_KINDS: readonly HoseReactionKind[] = [
  'tabs', 'checkbox', 'slider', 'rating', 'toggle', 'tooltip', 'progress', 'button', 'toast',
] as const;

const peelHint = 'Peel corner left to return';
const inboxCaptions: Record<InboxReactionFlavor, Record<HoseReactionKind, string>> = {
  'capture-url': {
    tabs: 'Link filed in Inbox',
    checkbox: 'Link saved!',
    slider: 'Link tucked away',
    rating: 'A find for the Inbox!',
    toggle: 'Link ready to pin',
    tooltip: 'Your link is in the Inbox',
    progress: 'Link saved for later',
    button: 'Link clipped!',
    toast: 'Link in Inbox!',
  },
  'capture-image': {
    tabs: 'Image filed in Inbox',
    checkbox: 'Image saved!',
    slider: 'Image tucked away',
    rating: 'Nice shot!',
    toggle: 'Image ready to pin',
    tooltip: 'Your image is in the Inbox',
    progress: 'Image saved for later',
    button: 'Image clipped!',
    toast: 'Image in Inbox!',
  },
  'obsidian-link': {
    tabs: 'Vault note on board',
    checkbox: 'Note linked!',
    slider: 'Note slipped onto canvas',
    rating: 'Vault note pinned!',
    toggle: 'Vault link added',
    tooltip: 'Your note is on the board',
    progress: 'Note added to canvas',
    button: 'Note pinned!',
    toast: 'Vault note linked!',
  },
  'promote-card': {
    tabs: 'Peel left to return to Inbox',
    checkbox: 'Pinned! Peel left to return',
    slider: peelHint,
    rating: 'Pinned! Peel left to return',
    toggle: 'Peel left to return to Inbox',
    tooltip: 'Peel the corner left to return to Inbox',
    progress: peelHint,
    button: 'Peel left to return',
    toast: `Pinned onto canvas · ${peelHint}`,
  },
};

function shuffleKinds<K>(kinds: readonly K[], rng: () => number): K[] {
  const out = [...kinds];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function drawKind<K extends HoseReactionKind>(
  state: { bag: readonly K[]; lastKind: K | null },
  kinds: readonly K[],
  rng: () => number,
) {
  const bag = state.bag.length > 0 ? [...state.bag] : shuffleKinds(kinds, rng);
  if (bag.length > 1 && state.lastKind !== null && bag[0] === state.lastKind) {
    // Swap the first item with a later item so consecutive bags never repeat back-to-back.
    const swapIdx = 1 + Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (bag.length - 1));
    [bag[0], bag[swapIdx]] = [bag[swapIdx], bag[0]];
  }
  const lastKind = bag.shift()!;
  return { bag, lastKind };
}

const marginKinds = MARGIN_NOTE_CAST.map(cue => cue.kind);
const marginCue = (kind: MarginCharacterKind) => MARGIN_NOTE_CAST.find(c => c.kind === kind) ?? MARGIN_NOTE_CAST[0];

/**
 * Draws the next Rubber Hose character from a shuffled bag so every consecutive
 * Margin Note triggers a distinct 1930s animated character with zero back-to-back repeats.
 */
export function drawNextMarginReaction(
  state: ReactionDeckState,
  rng: () => number = Math.random,
): { cue: MarginCharacterCue; nextState: ReactionDeckState } {
  const nextState = drawKind(state, marginKinds, rng);
  return { cue: marginCue(nextState.lastKind), nextState };
}

export function drawNextInboxReaction(
  state: HoseReactionDeckState,
  flavor: InboxReactionFlavor,
  rng: () => number = Math.random,
): { cue: HoseReactionCue; nextState: HoseReactionDeckState } {
  const nextState = drawKind(state, INBOX_REACTION_KINDS, rng);
  const kind = nextState.lastKind;
  const cue: HoseReactionCue = {
    kind,
    sfx: kind === 'tabs' ? 'POP!' : marginCue(kind).sfx,
    caption: inboxCaptions[flavor][kind],
    anchor: 'right',
  };
  if (flavor === 'promote-card' && kind === 'toast') cue.brief = peelHint;
  return { cue, nextState };
}

export function markSessionCaptured(ids: ReadonlySet<string>, itemId: string): ReadonlySet<string> {
  return ids.has(itemId) ? ids : new Set(ids).add(itemId);
}

export function consumeSessionCaptured(
  ids: ReadonlySet<string>,
  itemId: string,
): { wasCapturedInSession: boolean; next: ReadonlySet<string> } {
  if (!ids.has(itemId)) return { wasCapturedInSession: false, next: ids };
  const next = new Set(ids);
  next.delete(itemId);
  return { wasCapturedInSession: true, next };
}
