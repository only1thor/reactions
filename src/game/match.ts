/** Match rules: decks, the draw, budget, table and scoring. State is plain JSON so it can be saved. */
import { CARDS, GOLD_BONUS, type CardId } from './cards.ts';
import type { Side, Table } from './fight.ts';
import { shuffle, type Rng } from './rng.ts';

export const DECK_MIN = 12;
export const DECK_MAX = 20;
export const MAX_COPIES = 3;
export const SLOTS = 7;
export const HAND_MAX = 5;
export const DRAW = 5;
export const BUDGET = 5;
/** Unspent budget carried into the next round. */
export const CARRY_MAX = 5;
export const REROLL_COST = 1;
export const WINS_NEEDED = 4;
export const MAX_ROUNDS = 9;

export const roundHp = (round: number) => 60 + 25 * Math.min(round, 6);

export interface Player {
  pile: CardId[];
  discard: CardId[];
  draw: (CardId | null)[];
  hand: CardId[];
  table: Table;
  budget: number;
  income: number;
}
export interface Match {
  rng: Rng;
  round: number;
  wins: [number, number];
  players: [Player, Player];
  /** Each side's table in the last fight: all the opponent gets to see. */
  seen: [Table, Table];
}

export type Deck = Partial<Record<CardId, number>>;
export const deckSize = (d: Deck) => Object.values(d).reduce((a, b) => a + b, 0);
export const deckList = (d: Deck): CardId[] =>
  (Object.entries(d) as [CardId, number][]).flatMap(([id, n]) => Array<CardId>(n).fill(id));
export const isValidDeck = (d: Deck) =>
  deckSize(d) >= DECK_MIN && deckSize(d) <= DECK_MAX && Object.values(d).every((n) => n >= 0 && n <= MAX_COPIES);

export const tableCounts = (t: Table): Deck => {
  const d: Deck = {};
  for (const id of t) if (id) d[id] = (d[id] ?? 0) + 1;
  return d;
};

export const refund = (id: CardId) => Math.floor(CARDS[id].cost / 2);
const emptyTable = (): Table => Array<CardId | null>(SLOTS).fill(null);

export const newPlayer = (d: Deck, rng: Rng, income = BUDGET): Player => ({
  pile: shuffle(rng, deckList(d)), discard: [], draw: [], hand: [], table: emptyTable(), budget: 0, income,
});

export function newMatch(decks: [Deck, Deck], seed: number, incomes: [number, number] = [BUDGET, BUDGET]): Match {
  const rng: Rng = { state: seed | 0 };
  const m: Match = {
    rng, round: 0, wins: [0, 0],
    players: [newPlayer(decks[0], rng, incomes[0]), newPlayer(decks[1], rng, incomes[1])],
    seen: [emptyTable(), emptyTable()],
  };
  nextRound(m);
  return m;
}

export function nextRound(m: Match) {
  m.round++;
  for (const p of m.players) beginRound(p, m.rng);
}

export function beginRound(p: Player, rng: Rng) {
  const gold = p.table.filter((c) => c === 'Au').length;
  p.budget = Math.min(p.budget, CARRY_MAX) + p.income + gold * GOLD_BONUS;
  drawCards(rng, p);
}

function drawCards(rng: Rng, p: Player) {
  for (const c of p.draw) if (c) p.discard.push(c);
  p.draw = [];
  while (p.draw.length < DRAW) {
    if (p.pile.length === 0) {
      if (p.discard.length === 0) break;
      p.pile = shuffle(rng, p.discard);
      p.discard = [];
    }
    p.draw.push(p.pile.pop()!);
  }
}

export interface PoolEntry { id: CardId; count: number; chance: number }

/**
 * What the next draw can contain, whether from a reroll or the next round.
 * Draws come from the pile. Only when it runs short is the discard, with the cards on offer now, shuffled in.
 */
export function nextDraw(p: Player): { possible: PoolEntry[]; later: PoolEntry[] } {
  const rest = [...p.discard, ...p.draw.filter((c) => c !== null)];
  const count = (cards: CardId[], id: CardId) => cards.filter((c) => c === id).length;
  /** Chance of at least one hit when drawing `take` cards from `total`, `hits` of which match. */
  const atLeastOne = (total: number, hits: number, take: number) => {
    let miss = 1;
    for (let i = 0; i < Math.min(take, total); i++) miss *= Math.max(0, total - hits - i) / (total - i);
    return 1 - miss;
  };
  const short = Math.max(0, DRAW - p.pile.length);
  const possible: PoolEntry[] = [], later: PoolEntry[] = [];
  for (const id of new Set([...p.pile, ...rest])) {
    const inPile = count(p.pile, id), inRest = count(rest, id);
    if (short === 0) {
      if (inPile) possible.push({ id, count: inPile, chance: atLeastOne(p.pile.length, inPile, DRAW) });
      if (inRest) later.push({ id, count: inRest, chance: 0 });
    } else {
      possible.push({ id, count: inPile + inRest, chance: inPile ? 1 : atLeastOne(rest.length, inRest, short) });
    }
  }
  const order = (a: PoolEntry, b: PoolEntry) => b.chance - a.chance || CARDS[a.id].number - CARDS[b.id].number;
  return { possible: possible.sort(order), later: later.sort(order) };
}

export const reroll = (m: Match, side: Side): boolean => redraw(m.players[side], m.rng);

export function redraw(p: Player, rng: Rng): boolean {
  if (p.budget < REROLL_COST) return false;
  p.budget -= REROLL_COST;
  drawCards(rng, p);
  return true;
}

export function canBuy(p: Player, i: number): boolean {
  const id = p.draw[i];
  return !!id && CARDS[id].cost <= p.budget && p.hand.length < HAND_MAX;
}

export function buy(p: Player, i: number): boolean {
  if (!canBuy(p, i)) return false;
  const id = p.draw[i]!;
  p.budget -= CARDS[id].cost;
  p.hand.push(id);
  p.draw[i] = null;
  return true;
}

export function recycleFromHand(p: Player, i: number) {
  const [id] = p.hand.splice(i, 1);
  if (!id) return;
  p.discard.push(id);
  p.budget += refund(id);
}

/** Put a hand card on the table. A card already in that slot goes back to the hand. */
export function place(p: Player, handIndex: number, slot: number) {
  const id = p.hand[handIndex];
  if (!id) return;
  const previous = p.table[slot];
  if (previous) p.hand[handIndex] = previous;
  else p.hand.splice(handIndex, 1);
  p.table[slot] = id;
}

export function swapSlots(p: Player, a: number, b: number) {
  [p.table[a], p.table[b]] = [p.table[b], p.table[a]];
}

export function pickUp(p: Player, slot: number): boolean {
  const id = p.table[slot];
  if (!id || p.hand.length >= HAND_MAX) return false;
  p.hand.push(id);
  p.table[slot] = null;
  return true;
}

/** Everything a player can do in the shop. Plain data, so a turn can be logged, sent and checked. */
export type Op = ['buy', number] | ['reroll'] | ['place', number, number] | ['swap', number, number] | ['pickup', number] | ['recycle', number];

/** Does `op` if it is legal, and says whether it was. Safe to call with data from another player. */
export function applyOp(p: Player, rng: Rng, op: Op): boolean {
  const [kind, a, b] = op as [string, number, number];
  const within = (n: number, size: number) => Number.isInteger(n) && n >= 0 && n < size;
  switch (kind) {
    case 'buy': return within(a, p.draw.length) && buy(p, a);
    case 'reroll': return redraw(p, rng);
    case 'place': if (!within(a, p.hand.length) || !within(b, SLOTS)) return false; place(p, a, b); return true;
    case 'swap': if (!within(a, SLOTS) || !within(b, SLOTS)) return false; swapSlots(p, a, b); return true;
    case 'pickup': return within(a, SLOTS) && pickUp(p, a);
    case 'recycle': if (!within(a, p.hand.length)) return false; recycleFromHand(p, a); return true;
    default: return false;
  }
}

/** Record a fight result. A draw scores for nobody. */
export function score(m: Match, winner: Side | null) {
  if (winner !== null) m.wins[winner]++;
  m.seen = [[...m.players[0].table], [...m.players[1].table]];
}

/** 0 or 1 for a winner, 'draw', or null while the match is still going. */
export function matchResult(m: Pick<Match, 'wins' | 'round'>): Side | 'draw' | null {
  if (m.wins[0] >= WINS_NEEDED) return 0;
  if (m.wins[1] >= WINS_NEEDED) return 1;
  if (m.round < MAX_ROUNDS) return null;
  return m.wins[0] === m.wins[1] ? 'draw' : m.wins[0] > m.wins[1] ? 0 : 1;
}
