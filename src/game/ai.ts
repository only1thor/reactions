/**
 * The opponent. It plays by the same rules as the player and only knows the table the
 * player fought with last round. It picks purchases by simulating the resulting fights.
 */
import { CARDS, type CardId } from './cards.ts';
import { Fight, type Side, type Table } from './fight.ts';
import { buy, HAND_MAX, recycleFromHand, reroll, roundHp, SLOTS, type Match } from './match.ts';

/** Worth of a gold card in round 0, in the units evaluate() returns. */
export const AI = { gold: 0.4 };

/** Sparring partner for round 1, before the player's table has been seen. */
const DUMMY: Table = ['H', 'Fe', 'Ne', null, null, null, null];

function evaluate(table: Table, foe: Table, round: number): number {
  const f = new Fight(table, foe, roundHp(round), false).run();
  const [me, them] = f.sides;
  let value = (Math.max(0, me.hp) - Math.max(0, them.hp)) / me.maxHp;
  // Winning or losing faster separates otherwise equal results.
  value += (f.winner === 0 ? 1 : f.winner === 1 ? -1 : 0) * (1 + 6 / (6 + f.time));
  // Gold's extra budget doesn't show in a fight, so its value has to be stated.
  value += table.filter((c) => c === 'Au').length * Math.max(0, AI.gold - round * 0.1);
  return value;
}

/**
 * A sensible first layout: each xenon left of a strong card, helium between strong cards,
 * titanium last so it swings after Shield lands on the same tick.
 * It depends only on which cards are in the pool, so equal pools are recognised as equal.
 */
function order(pool: CardId[]): CardId[] {
  const helpers = pool.filter((c) => c === 'Xe' || c === 'He').sort().reverse();
  const rest = pool.filter((c) => c !== 'Xe' && c !== 'He')
    .sort((a, b) => Number(a === 'Ti') - Number(b === 'Ti') || CARDS[b].cost - CARDS[a].cost || (a < b ? -1 : 1));
  const out: CardId[] = [];
  while (helpers.length || rest.length) {
    if (helpers.length) out.push(helpers.shift()!);
    if (rest.length) out.push(rest.shift()!);
  }
  return out;
}

const pad = (cards: CardId[]): Table => [...cards, ...Array<null>(SLOTS - cards.length).fill(null)];

/** Best table from a pool: drop the least useful card until it fits, then try swaps. */
function arrange(pool: CardId[], score: (t: Table) => number, polish: boolean): { table: CardId[]; value: number } {
  let cards = order(pool);
  while (cards.length > SLOTS) {
    let best = -Infinity, keep = cards;
    for (let i = 0; i < cards.length; i++) {
      if (cards.indexOf(cards[i]) !== i) continue;
      const rest = cards.filter((_, j) => j !== i);
      const v = score(rest);
      if (v > best) { best = v; keep = rest; }
    }
    cards = keep;
  }
  let value = score(pad(cards));
  if (polish && cards.some((c) => c === 'He' || c === 'Xe')) {
    for (let i = 0; i < cards.length; i++) for (let j = i + 1; j < cards.length; j++) {
      const t = [...cards];
      [t[i], t[j]] = [t[j], t[i]];
      const v = score(pad(t));
      if (v > value) { value = v; cards = t; }
    }
  }
  return { table: cards, value };
}

export function aiTurn(m: Match, side: Side) {
  const p = m.players[side];
  const seen = m.seen[side === 0 ? 1 : 0];
  const foe = seen.some(Boolean) ? seen : DUMMY;
  // Different purchases often lead to the same table, so remember results within a turn.
  const known = new Map<string, number>();
  const score = (t: Table) => {
    const key = t.filter(Boolean).join();
    let v = known.get(key);
    if (v === undefined) known.set(key, (v = evaluate(t, foe, m.round)));
    return v;
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const owned = [...(p.table.filter(Boolean) as CardId[]), ...p.hand];
    let best = { subset: 0, value: -Infinity };
    const tried = new Set<string>();
    for (let subset = 0; subset < 1 << p.draw.length; subset++) {
      const picks = p.draw.filter((c, i) => c && subset & (1 << i)) as CardId[];
      const cost = picks.reduce((a, c) => a + CARDS[c].cost, 0);
      const key = [...picks].sort().join();
      if (cost > p.budget || tried.has(key)) continue;
      tried.add(key);
      const value = arrange([...owned, ...picks], score, false).value - cost * 0.01;
      if (value > best.value) best = { subset, value };
    }
    // Make room, then buy the chosen cards.
    for (let i = 0; i < p.draw.length; i++) {
      if (!(best.subset & (1 << i)) || !p.draw[i]) continue;
      while (p.hand.length >= HAND_MAX) recycleFromHand(p, 0);
      buy(p, i);
    }
    const pool = [...(p.table.filter(Boolean) as CardId[]), ...p.hand];
    const { table } = arrange(pool, score, true);
    const bench = [...pool];
    for (const c of table) bench.splice(bench.indexOf(c), 1);
    p.table = pad(table);
    p.hand = bench;
    while (p.hand.length > HAND_MAX) recycleFromHand(p, 0);
    // Spend what is left on one fresh look, if it could still afford something afterwards.
    if (p.budget < 3 || !reroll(m, side)) break;
  }
}
