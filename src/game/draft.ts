/** Shared deck mode: both sides take turns adding one card, then each plays an identical copy of the result. */
import { CARD_IDS, type CardId } from './cards.ts';
import { PRESETS } from './decks.ts';
import type { Side } from './fight.ts';
import { MAX_COPIES, type Deck } from './match.ts';
import { next, type Rng } from './rng.ts';

export const PICKS_EACH = 10;
export const DRAFT_SIZE = PICKS_EACH * 2;

export interface Draft {
  rng: Rng;
  first: Side;
  /** In the order they were made. */
  picks: CardId[];
  /** How much the rival leans towards each preset's plan, so drafts differ from game to game. */
  taste: number[];
}

export const newTaste = (rng: Rng) => PRESETS.map(() => next(rng) * 3);

export function newDraft(seed: number): Draft {
  const rng: Rng = { state: seed | 0 };
  return { rng, first: next(rng) < 0.5 ? 0 : 1, picks: [], taste: newTaste(rng) };
}

export const pickedBy = (d: Draft, i: number): Side => ((d.first + i) % 2) as Side;
/** Whose turn it is, or null when the deck is complete. */
export const turn = (d: Draft): Side | null => (d.picks.length < DRAFT_SIZE ? pickedBy(d, d.picks.length) : null);

export function draftDeck(d: Draft): Deck {
  const deck: Deck = {};
  for (const id of d.picks) deck[id] = (deck[id] ?? 0) + 1;
  return deck;
}

export function pick(d: Draft, id: CardId): boolean {
  if (turn(d) === null || (draftDeck(d)[id] ?? 0) >= MAX_COPIES) return false;
  d.picks.push(id);
  return true;
}

/**
 * The rival's choice. It follows whichever plan best fits its taste and the cards already in,
 * whoever added them, so it joins in on a strong start instead of ignoring it.
 */
export function rivalPick(d: Draft, taste = d.taste): CardId {
  const deck = draftDeck(d);
  const plans = PRESETS.map((p, i) => {
    const wanted = Object.entries(p.deck) as [CardId, number][];
    const fit = wanted.reduce((a, [id, n]) => a + Math.min(n, deck[id] ?? 0), 0);
    return { value: fit + taste[i], missing: wanted.map(([id, n]) => ({ id, n: n - (deck[id] ?? 0) })).filter((x) => x.n > 0) };
  }).filter((p) => p.missing.length).sort((a, b) => b.value - a.value);
  if (plans.length) {
    const most = Math.max(...plans[0].missing.map((x) => x.n));
    const best = plans[0].missing.filter((x) => x.n === most);
    return best[Math.floor(next(d.rng) * best.length)].id;
  }
  const open = CARD_IDS.filter((id) => (deck[id] ?? 0) < MAX_COPIES);
  return open[Math.floor(next(d.rng) * open.length)];
}
