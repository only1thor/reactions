/**
 * Past games. Fights are deterministic, so a replay is just the two tables fought again.
 * The outcome is stored too, to notice when card changes since then make a replay differ.
 */
import { Fight, type Side, type Table } from './fight.ts';
import { roundHp } from './match.ts';

export const HISTORY_MAX = 30;

export interface RoundRecord {
  round: number;
  maxHp: number;
  tables: [Table, Table];
  winner: Side | null;
  hp: [number, number];
  ticks: number;
}
export interface GameRecord {
  started: number;
  foe: string;
  /** Set for matches against a friend. */
  friend?: string;
  level: string;
  /** null while the match is being played, 'left' if it was abandoned. */
  result: Side | 'draw' | 'left' | null;
  rounds: RoundRecord[];
}

export function recordRound(round: number, tables: [Table, Table]): RoundRecord {
  const maxHp = roundHp(round);
  const f = new Fight(tables[0], tables[1], maxHp, false).run();
  return {
    round, maxHp, tables: [[...tables[0]], [...tables[1]]],
    winner: f.winner, hp: [f.sides[0].hp, f.sides[1].hp], ticks: f.ticks,
  };
}

export const replayFight = (r: RoundRecord) => new Fight(r.tables[0], r.tables[1], r.maxHp);

/** False when the cards have changed in a way that alters this fight. */
export function stillAccurate(r: RoundRecord): boolean {
  const f = new Fight(r.tables[0], r.tables[1], r.maxHp, false).run();
  return f.winner === r.winner && f.ticks === r.ticks && f.sides[0].hp === r.hp[0] && f.sides[1].hp === r.hp[1];
}

/** Rounds won by each side. */
export const tally = (g: Pick<GameRecord, 'rounds'>): [number, number] =>
  [g.rounds.filter((r) => r.winner === 0).length, g.rounds.filter((r) => r.winner === 1).length];

/** Newest first. Games without a single fight are not worth keeping. */
export function archive(history: GameRecord[], game: GameRecord | null, result: GameRecord['result']): GameRecord[] {
  if (!game?.rounds.length) return history;
  return [{ ...game, result }, ...history].slice(0, HISTORY_MAX);
}
