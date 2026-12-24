/** Shared deck mode: both sides take turns adding one card, then each plays an identical copy of the result. */
import { CARD_IDS, recipesFor, type CardId, type Recipe } from './cards.ts';
import { PRESETS } from './decks.ts';
import type { Side } from './fight.ts';
import { MAX_COPIES, type Deck } from './match.ts';
import { next, shuffle, type Rng } from './rng.ts';

export const PICKS_EACH = 10;
export const DRAFT_SIZE = PICKS_EACH * 2;
export const OFFER_SIZE = 3;

export interface Draft {
  rng: Rng;
  first: Side;
  /** In the order they were made. */
  picks: CardId[];
  /** The cards to choose from for the next pick. */
  offer: CardId[];
  /** How much the rival leans towards each preset's plan, so drafts differ from game to game. */
  taste: number[];
}

export const newTaste = (rng: Rng) => PRESETS.map(() => next(rng) * 3);

/** How a card would work with the cards already in a deck. */
export function fits(id: CardId, picks: CardId[]): { complete: Recipe[]; partial: Recipe[] } {
  const complete: Recipe[] = [], partial: Recipe[] = [];
  for (const r of recipesFor(id)) {
    const others = (Object.keys(r.needs) as CardId[]).filter((k) => k !== id);
    const have = others.filter((k) => picks.includes(k)).length;
    if (have === others.length) complete.push(r);
    else if (have) partial.push(r);
  }
  return { complete, partial };
}
export const canFlood = (picks: CardId[]) => picks.includes('H') && picks.includes('O');
export const explodes = (id: CardId) => id === 'Na' || id === 'K';

/** Three different cards to choose from. One of them goes with what is already in, so decks come together. */
export function offerCards(rng: Rng, picks: CardId[]): CardId[] {
  const open = CARD_IDS.filter((id) => picks.filter((p) => p === id).length < MAX_COPIES);
  const partners = open.flatMap((id) => {
    const { complete, partial } = fits(id, picks);
    const weight = complete.length * 3 + partial.length + (explodes(id) && canFlood(picks) ? 3 : 0);
    return Array<CardId>(weight).fill(id);
  });
  const first = partners.length ? [partners[Math.floor(next(rng) * partners.length)]] : [];
  const rest = shuffle(rng, open.filter((id) => id !== first[0]));
  return shuffle(rng, [...first, ...rest].slice(0, OFFER_SIZE));
}

export function newDraft(seed: number): Draft {
  const rng: Rng = { state: seed | 0 };
  return { rng, first: next(rng) < 0.5 ? 0 : 1, picks: [], taste: newTaste(rng), offer: offerCards(rng, []) };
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
  if (turn(d) === null || !d.offer.includes(id)) return false;
  d.picks.push(id);
  d.offer = turn(d) === null ? [] : offerCards(d.rng, d.picks);
  return true;
}

/**
 * The rival's choice from the offer. It follows whichever plan best fits its taste and the cards
 * already in, whoever added them, so it joins in on a strong start instead of ignoring it.
 */
export function rivalPick(d: Draft, taste = d.taste): CardId {
  const deck = draftDeck(d);
  const worth = (id: CardId) => Math.max(...PRESETS.map((p, i) => {
    if ((p.deck[id] ?? 0) <= (deck[id] ?? 0)) return 0;
    const fit = (Object.entries(p.deck) as [CardId, number][]).reduce((a, [k, n]) => a + Math.min(n, deck[k] ?? 0), 0);
    return fit + taste[i] + p.deck[id]! * 0.5;
  }));
  return [...d.offer].sort((a, b) => worth(b) - worth(a))[0];
}
