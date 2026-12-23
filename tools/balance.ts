/**
 * Balance report: AI against AI, using the real rules.
 *   node tools/balance.ts [matches per pairing]     preset round robin
 *   node tools/balance.ts search [seconds]          hunt for decks that beat the field, then for counters to them
 *   node tools/balance.ts shared [drafts]           shared deck mode: AI drafts, then plays itself
 */
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { aiTurn } from '../src/game/ai.ts';
import { CARD_IDS, type CardId } from '../src/game/cards.ts';
import { PRESETS } from '../src/game/decks.ts';
import { draftDeck, newDraft, newTaste, pick as add, rivalPick, turn } from '../src/game/draft.ts';
import { Fight } from '../src/game/fight.ts';
import { DECK_MAX, DECK_MIN, MAX_COPIES, deckSize, matchResult, newMatch, nextRound, roundHp, score, type Deck } from '../src/game/match.ts';
import { next, type Rng } from '../src/game/rng.ts';

interface Job { a: Deck; b: Deck; games: number; seed: number }
interface Result { points: number; rounds: number; seconds: number; fights: number; ties: number; used: Partial<Record<CardId, [number, number]>> }

function play(job: Job): Result {
  const r: Result = { points: 0, rounds: 0, seconds: 0, fights: 0, ties: 0, used: {} };
  for (let g = 0; g < job.games; g++) {
    const m = newMatch([job.a, job.b], job.seed + g * 7919);
    let result = null;
    while (true) {
      aiTurn(m, 0); aiTurn(m, 1);
      const f = new Fight(m.players[0].table, m.players[1].table, roundHp(m.round), false).run();
      r.seconds += f.time; r.fights++;
      if (f.winner === null) r.ties++;
      score(m, f.winner);
      result = matchResult(m);
      if (result !== null) break;
      nextRound(m);
    }
    r.rounds += m.round;
    const pts = result === 0 ? 1 : result === 'draw' ? 0.5 : 0;
    r.points += pts;
    for (const s of [0, 1] as const) for (const c of new Set(m.players[s].table)) if (c) {
      const u = (r.used[c] ??= [0, 0]);
      u[0]++; u[1] += s === 0 ? pts : 1 - pts;
    }
  }
  return r;
}

if (!isMainThread) {
  parentPort!.on('message', ({ i, job }) => parentPort!.postMessage({ i, result: play(job) }));
} else {
  const workers = Array.from({ length: availableParallelism() }, () => new Worker(fileURLToPath(import.meta.url)));
  const runAll = (jobs: Job[]) => new Promise<Result[]>((resolve) => {
    const out: Result[] = []; let sent = 0, done = 0;
    for (const w of workers) {
      w.removeAllListeners('message');
      const feed = () => { if (sent < jobs.length) { w.postMessage({ i: sent, job: jobs[sent] }); sent++; } };
      w.on('message', ({ i, result }) => { out[i] = result; if (++done === jobs.length) resolve(out); else feed(); });
      feed();
    }
  });
  const pct = (x: number) => `${Math.round(x * 100)}`.padStart(4);

  if (process.argv[2] === 'shared') {
    const drafts = Number(process.argv[3] ?? 200);
    const jobs = Array.from({ length: drafts }, (_, i): Job => {
      const d = newDraft(i * 7717 + 1), other = newTaste(d.rng);
      for (let who = turn(d); who !== null; who = turn(d)) add(d, rivalPick(d, who === 1 ? d.taste : other));
      return { a: draftDeck(d), b: draftDeck(d), games: 4, seed: i * 1000 };
    });
    const res = await runAll(jobs);
    const sum = (k: 'points' | 'rounds' | 'seconds' | 'fights' | 'ties') => res.reduce((a, r) => a + r[k], 0);
    console.log(`${drafts} drafts, 4 matches each. First side scores ${pct(sum('points') / drafts / 4)}% (50 is fair)`);
    console.log(`${pct(sum('ties') / sum('fights'))}% tied rounds, ${(sum('rounds') / drafts / 4).toFixed(1)} rounds per match, ${(sum('seconds') / sum('fights')).toFixed(1)}s per fight`);
    console.log(`${new Set(jobs.map((j) => JSON.stringify(Object.entries(j.a).sort()))).size} different decks`);
    const copies = CARD_IDS.map((c) => `${c} ${(jobs.reduce((a, j) => a + (j.a[c] ?? 0), 0) / drafts).toFixed(1)}`);
    console.log('Average copies: ' + copies.join('  '));
  } else if (process.argv[2] !== 'search') {
    const games = Number(process.argv[2] ?? 60);
    const n = PRESETS.length;
    const pairs = PRESETS.flatMap((_, i) => PRESETS.slice(i + 1).map((_, k) => [i, i + 1 + k] as const));
    const results = await runAll(pairs.map(([i, j]) => ({ a: PRESETS[i].deck, b: PRESETS[j].deck, games, seed: i * 1000 + j })));
    const grid = PRESETS.map(() => Array<number>(n).fill(NaN));
    const used: Record<string, [number, number]> = {};
    let rounds = 0, seconds = 0, fights = 0;
    results.forEach((r, k) => {
      const [i, j] = pairs[k];
      grid[i][j] = r.points / games; grid[j][i] = 1 - r.points / games;
      rounds += r.rounds; seconds += r.seconds; fights += r.fights;
      for (const [c, [a, b]] of Object.entries(r.used) as [string, [number, number]][]) { const u = (used[c] ??= [0, 0]); u[0] += a; u[1] += b; }
    });
    console.log(`Row's win % against column (${games} matches each)\n`);
    console.log(' '.repeat(10) + PRESETS.map((p) => p.id.slice(0, 5).padStart(6)).join('') + '   avg  best counter');
    grid.forEach((row, i) => {
      const vs = row.filter((x) => !Number.isNaN(x));
      const low = Math.min(...vs);
      console.log(PRESETS[i].id.padEnd(10) + row.map((x) => (Number.isNaN(x) ? '-'.padStart(6) : pct(x).padStart(6))).join('')
        + '  ' + pct(vs.reduce((a, b) => a + b) / vs.length) + `  ${PRESETS[row.indexOf(low)].id}`);
    });
    console.log(`\n${(rounds / games / pairs.length).toFixed(1)} rounds per match, ${(seconds / fights).toFixed(1)}s per fight`);
    console.log('\nWin % of matches where a card was on the final table (count)');
    console.log(CARD_IDS.map((c) => { const [a, b] = used[c] ?? [0, 0]; return `${c.padEnd(2)} ${a ? pct(b / a) : '   -'} (${a})`; })
      .map((s, i) => s.padEnd(16) + (i % 5 === 4 ? '\n' : '')).join(''));
  } else {
    const budget = Number(process.argv[3] ?? 55) * 1000;
    // Hill climb from random decks and presets against the whole field, then see whether anything beats the winner.
    const rng: Rng = { state: 12345 };
    const pick = <T,>(xs: T[]) => xs[Math.floor(next(rng) * xs.length)];
    const show = (d: Deck) => Object.entries(d).filter(([, k]) => k).map(([c, k]) => `${k}${c}`).join(' ');
    const mutate = (d: Deck): Deck => {
      const out = { ...d };
      for (let k = 0; k < 1 + Math.floor(next(rng) * 3); k++) {
        const drop = pick(CARD_IDS.filter((c) => out[c]));
        const add = pick(CARD_IDS.filter((c) => (out[c] ?? 0) < MAX_COPIES && c !== drop));
        const roll = next(rng);
        if (roll > 0.15 || deckSize(out) >= DECK_MAX) out[drop]!--;
        if (roll < 0.85 || deckSize(out) < DECK_MIN) out[add] = (out[add] ?? 0) + 1;
      }
      return out;
    };
    const random = (): Deck => { let d: Deck = {}; while (deckSize(d) < DECK_MIN) { const c = pick(CARD_IDS); d[c] = Math.min(MAX_COPIES, (d[c] ?? 0) + 1 + Math.floor(next(rng) * 2)); } return d; };
    const versus = async (decks: Deck[], field: Deck[], g: number, seed: number) => {
      const res = await runAll(decks.flatMap((a) => field.map((b, k) => ({ a, b, games: g, seed: seed + k * 101 }))));
      return decks.map((_, i) => field.map((_, k) => res[i * field.length + k].points / g));
    };
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b) / xs.length;
    const climb = async (field: Deck[], label: string, share: number) => {
      const deadline = Date.now() + budget * share * 0.8;
      let gen = 0;
      let pop = [...PRESETS.map((p) => p.deck), ...Array.from({ length: 16 }, random)];
      const g = Math.max(2, Math.round(12 / field.length));
      for (; Date.now() < deadline; gen++) {
        const s = await versus(pop, field, g, 9000 + gen * 5000);
        const ranked = pop.map((d, i) => ({ d, v: mean(s[i]) })).sort((x, y) => y.v - x.v).slice(0, 6).map((x) => x.d);
        pop = [...ranked, ...ranked.flatMap((d) => [mutate(d), mutate(d), mutate(d)])];
      }
      const final = await versus(pop.slice(0, 6), field, field.length > 1 ? 16 : 60, 777777);
      const top = pop.slice(0, 6).map((d, i) => ({ d, row: final[i], v: mean(final[i]) })).sort((x, y) => y.v - x.v);
      console.log(`\n${label} (${gen} generations)`);
      for (const t of top.slice(0, 3)) console.log(`${pct(t.v)}%  ${show(t.d)}` + (field.length > 1 ? `   worst: ${pct(Math.min(...t.row))}%` : ''));
      return top[0].d;
    };
    const field = PRESETS.map((p) => p.deck);
    const meta = await climb(field, 'Best decks found against the presets', 0.6);
    let target = meta;
    for (let i = 1; i <= 2; i++) target = await climb([target], `Best counters to that winner (step ${i})`, 0.2);
  }
  for (const w of workers) w.terminate();
}
