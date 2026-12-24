import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiTurn } from '../src/game/ai.ts';
import { CARD_IDS, CARDS, RECIPES, type CardId } from '../src/game/cards.ts';
import { PRESETS } from '../src/game/decks.ts';
import { DRAFT_SIZE, draftDeck, newDraft, pick, pickedBy, PICKS_EACH, rivalPick, turn } from '../src/game/draft.ts';
import { Fight, type FightEvent, type Table } from '../src/game/fight.ts';
import { introFight, INTRO_FOE, INTRO_HP, introTable } from '../src/game/intro.ts';
import { archive, HISTORY_MAX, recordRound, replayFight, stillAccurate, type GameRecord } from '../src/game/history.ts';
import * as M from '../src/game/match.ts';
import type { Stats } from '../src/game/stats.ts';
import { shuffle } from '../src/game/rng.ts';

const until = (f: Fight, seconds: number) => {
  const events: (FightEvent & { t: number })[] = [];
  while (f.time < seconds - 1e-6 && !f.over) for (const e of f.step()) events.push({ ...e, t: f.time });
  return events;
};

test('two hydrogen and an oxygen flood the enemy at 4s, and sodium then explodes', () => {
  const f = new Fight(['H', 'O', 'Na'], [null], 500);
  const events = until(f, 4.05);
  const flood = events.find((e) => e.kind === 'flood');
  assert.equal(flood?.t.toFixed(1), '4.0');
  assert.ok(events.some((e) => e.kind === 'explode' && e.level === 1));
  assert.equal(f.sides[1].flood, 0, 'the explosion uses up the water');
  assert.equal(f.sides[0].beaker.H, 1, 'and gives one hydrogen back');
  assert.equal(f.sides[0].beaker.Na ?? 0, 0, 'and uses up the sodium');
});

test('sodium on dry ground stays in the beaker and becomes salt', () => {
  const events = until(new Fight(['Na', 'Cl'], [null], 500), 5.1);
  assert.ok(events.some((e) => e.kind === 'reaction' && e.recipe.id === 'salt'));
});

test('water level stops at 3 and puts out Burn', () => {
  const f = new Fight(['H', 'H', 'O', 'Mg'], [null], 5000);
  until(f, 28);
  assert.equal(f.sides[1].flood, 3);
  f.sides[1].burn = 9;
  f.flood(0);
  assert.equal(f.sides[1].burn, 0);
});

test('Shield blocks Burn but not Poison', () => {
  const f = new Fight([null], [null], 100);
  f.sides[1].shield = 50;
  f.burn(0, 5); f.poison(0, 5);
  until(f, 1);
  assert.equal(f.sides[1].shield, 45);
  assert.equal(f.sides[1].hp, 95);
});

test('identical tables always tie, so neither side has an edge', () => {
  for (const p of PRESETS) {
    const t = Object.keys(p.deck).slice(0, 7) as Table;
    const f = new Fight(t, t, 150).run();
    assert.equal(f.sides[0].hp, f.sides[1].hp, p.id);
    assert.equal(f.winner, null);
  }
});

test('every fight ends, even between two walls of shield', () => {
  const wall: Table = Array(7).fill('Fe');
  const f = new Fight(wall, wall, 210).run();
  assert.ok(f.time < 50);
});

test('xenon chains and lone cards do not recurse or crash', () => {
  new Fight(Array(7).fill('Xe'), ['Xe', 'Xe', 'U', 'He', 'Xe'], 200).run();
  for (const id of CARD_IDS) new Fight([id], [null], 100).run();
});

test('recipes only use elements that can produce atoms', () => {
  for (const r of RECIPES) for (const k of Object.keys(r.needs) as CardId[]) assert.ok(CARDS[k].atom, `${r.name}: ${k}`);
});

test('presets are legal decks, and the limits hold', () => {
  for (const p of PRESETS) assert.ok(M.isValidDeck(p.deck), p.name);
  assert.ok(!M.isValidDeck({ H: 3 }));
  assert.ok(!M.isValidDeck({ H: 4, O: 3, Na: 3, K: 3 }));
});

test('no card is lost or duplicated over whole matches, and nobody overspends', () => {
  for (let i = 0; i < PRESETS.length; i++) {
    const decks: [M.Deck, M.Deck] = [PRESETS[i].deck, PRESETS[(i + 3) % PRESETS.length].deck];
    const m = M.newMatch(decks, i);
    for (;;) {
      aiTurn(m, 0); aiTurn(m, 1);
      m.players.forEach((p, s) => {
        const all = [...p.pile, ...p.discard, ...p.draw, ...p.hand, ...p.table].filter(Boolean).sort();
        assert.deepEqual(all, M.deckList(decks[s]).sort());
        assert.ok(p.budget >= 0 && p.hand.length <= M.HAND_MAX && p.table.length === M.SLOTS);
      });
      M.score(m, new Fight(m.players[0].table, m.players[1].table, M.roundHp(m.round)).run().winner);
      if (M.matchResult(m) !== null) break;
      M.nextRound(m);
    }
  }
});

test('placing onto an occupied slot returns that card to the hand', () => {
  const m = M.newMatch([PRESETS[0].deck, PRESETS[1].deck], 1), p = m.players[0];
  p.hand = ['H', 'O'];
  M.place(p, 0, 2); M.place(p, 0, 2);
  assert.equal(p.table[2], 'O');
  assert.deepEqual(p.hand, ['H']);
});

test('a saved round replays to exactly the same fight, and notices changed cards', () => {
  const saved = JSON.parse(JSON.stringify(recordRound(4, [['H', 'O', 'Na', 'Xe', 'K', null, 'He'], ['Fe', null, 'C', 'Ti', 'Si', 'Cl', 'U']])));
  const f = replayFight(saved).run();
  assert.deepEqual([f.winner, f.ticks, f.sides[0].hp, f.sides[1].hp], [saved.winner, saved.ticks, ...saved.hp]);
  assert.ok(stillAccurate(saved));
  assert.ok(!stillAccurate({ ...saved, ticks: saved.ticks + 1 }));
});

test('history keeps the newest games and skips ones without a fight', () => {
  const game: GameRecord = { started: 0, foe: 'burn', level: 'easy', result: null, rounds: [recordRound(1, [['H'], ['O']])] };
  let h: GameRecord[] = archive([], { ...game, rounds: [] }, 'left');
  assert.equal(h.length, 0);
  for (let i = 0; i < HISTORY_MAX + 5; i++) h = archive(h, { ...game, started: i }, 1);
  assert.equal(h.length, HISTORY_MAX);
  assert.equal(h[0].started, HISTORY_MAX + 4);
});

test('deck view odds match what redrawing actually gives, with a full and a short pile', () => {
  for (const pile of [8, 3, 0]) {
    const m = M.newMatch([{ H: 3, O: 3, Na: 3, K: 2, He: 1, N: 1 }, PRESETS[1].deck], 5), p = m.players[0];
    p.discard.push(...p.pile.splice(pile));
    const { possible, later } = M.nextDraw(p);
    assert.equal([...possible, ...later].reduce((a, c) => a + c.count, 0), 13);
    const seen: Record<string, number> = {}, runs = 20000;
    for (let i = 0; i < runs; i++) {
      // Shuffle a copy, since a player does not know the order of the pile.
      const trial = structuredClone(m), t = trial.players[0];
      t.pile = shuffle(m.rng, t.pile); trial.rng.state = i * 9973; t.budget = 1;
      M.reroll(trial, 0);
      for (const c of new Set(t.draw)) seen[c!] = (seen[c!] ?? 0) + 1;
    }
    const chance = Object.fromEntries(possible.map((c) => [c.id, c.chance]));
    for (const id of CARD_IDS) assert.ok(Math.abs((seen[id] ?? 0) / runs - (chance[id] ?? 0)) < 0.02, `pile ${pile}, ${id}`);
  }
});

test('when both fall in the same tick, the one with more health left wins', () => {
  for (const [a, b, winner] of [[-3, -10, 0], [-10, -3, 1], [-4, -4, null]] as const) {
    const f = new Fight([null], [null], 100);
    f.sides[0].hp = a; f.sides[1].hp = b;
    f.step();
    assert.ok(f.over);
    assert.equal(f.winner, winner);
  }
});

test('a draft alternates one card at a time and always gives a legal 20 card deck', () => {
  const decks = new Set<string>(), starts = new Set<number>();
  for (let seed = 0; seed < 200; seed++) {
    const d = newDraft(seed);
    starts.add(d.first);
    while (turn(d) !== null) {
      assert.equal(new Set(d.offer).size, 3);
      assert.ok(!CARD_IDS.some((c) => !d.offer.includes(c) && pick(d, c)), 'only offered cards can be added');
      assert.ok(pick(d, turn(d) === 1 ? rivalPick(d) : d.offer[0]));
    }
    assert.equal(d.picks.length, DRAFT_SIZE);
    assert.equal(d.picks.filter((_, i) => pickedBy(d, i) === 0).length, PICKS_EACH);
    assert.ok(M.isValidDeck(draftDeck(d)));
    assert.ok(!pick(d, 'Xe'), 'no picks once full');
    decks.add(JSON.stringify(Object.entries(draftDeck(d)).sort()));
  }
  assert.equal(starts.size, 2);
  assert.ok(decks.size > 50, `only ${decks.size} different drafts`);
});

test('stats account for every point of damage, Shield and healing, and never change the fight', () => {
  const sum = (s: Stats, k: 'damage' | 'shield' | 'absorbed' | 'heal') => Object.values(s).reduce((a, x) => a + x[k], 0);
  for (const a of PRESETS) for (const b of PRESETS) {
    const table = (d: M.Deck) => M.deckList(d).filter((_, i) => i % 2 === 0).slice(0, 7);
    const f = new Fight(table(a.deck), table(b.deck), 200), quiet = new Fight(table(a.deck), table(b.deck), 200, false).run();
    const seen = { damage: [0, 0], shield: [0, 0], heal: [0, 0] };
    while (!f.over) for (const e of f.step()) if (e.kind === 'damage' || e.kind === 'shield' || e.kind === 'heal') seen[e.kind][e.side] += e.amount;
    assert.deepEqual([quiet.winner, quiet.ticks, quiet.sides[0].hp, quiet.sides[1].hp], [f.winner, f.ticks, f.sides[0].hp, f.sides[1].hp]);
    for (const s of [0, 1]) {
      for (const k of ['damage', 'shield', 'heal'] as const) assert.ok(Math.abs(sum(f.stats[s], k) - seen[k][s]) < 1e-6, `${a.id} v ${b.id} ${k}: ${sum(f.stats[s], k)} vs ${seen[k][s]}`);
      for (const x of Object.values(f.stats[s])) assert.ok(x.absorbed <= x.shield + 1e-6);
    }
  }
});

test('Burn is credited to whoever applied it', () => {
  const f = new Fight(['Mg', 'P'], [null], 5000);
  until(f, 25);
  const { Mg, P } = f.stats[0];
  assert.equal(Mg.uses, 6);
  assert.equal(P.uses, 5);
  assert.ok(P.damage > Mg.damage && Mg.damage > 0);
});

test('the intro is lost without sodium and won by the explosion with it', () => {
  const [lost, won] = [introFight(false), introFight(true)];
  assert.equal(lost.winner, 1);
  assert.equal(won.winner, 0);
  assert.ok(lost.ticks < 150 && won.ticks < 150, 'both are short');
  const events = until(new Fight(introTable(true), INTRO_FOE, INTRO_HP), 20);
  const flood = events.find((e) => e.kind === 'flood')!, blast = events.find((e) => e.kind === 'explode')!;
  assert.ok(blast.t - flood.t >= 2, 'the water is up long enough to notice');
  assert.equal(blast.t * 10, won.ticks, 'the explosion is what wins it');
  assert.ok(until(new Fight(introTable(false), INTRO_FOE, INTRO_HP), 20).some((e) => e.kind === 'flood'));
});
