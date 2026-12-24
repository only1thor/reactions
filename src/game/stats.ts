/**
 * Who did what in a fight. Every effect is credited to the card or reaction that caused it.
 * A reaction gets its own entry; its ingredients only record how often they took part.
 */
import { CARDS, RECIPES, type CardId } from './cards.ts';

export interface Stat {
  /** Activations for a card, times it happened for a reaction. */
  uses: number;
  /** Before Shield, so blocked damage counts. Burn and Poison are included. */
  damage: number;
  shield: number;
  /** The part of that Shield that stopped damage. */
  absorbed: number;
  heal: number;
  dissolved: number;
  cleansed: number;
  flooded: number;
  smothered: number;
  /** Seconds of cooldown given to other cards. */
  advanced: number;
  /** Extra activations given to other cards. */
  triggered: number;
  /** Recipe id to how many times this card's element went into it. */
  joined: Record<string, number>;
}
/** Keyed by card id or recipe id. Copies of a card share an entry. */
export type Stats = Record<string, Stat>;
export type Amount = Exclude<keyof Stat, 'joined'>;

export const statFor = (all: Stats, key: string): Stat => (all[key] ??= {
  uses: 0, damage: 0, shield: 0, absorbed: 0, heal: 0, dissolved: 0, cleansed: 0,
  flooded: 0, smothered: 0, advanced: 0, triggered: 0, joined: {},
});

/** Remembers who contributed to a shared amount, such as the Burn on one side. */
export class Pool {
  private parts: Record<string, number> = {};
  private total = 0;
  add(key: string, n: number) { this.parts[key] = (this.parts[key] ?? 0) + n; this.total += n; }
  /** Everyone's share of `n`, in proportion to what they put in. */
  split(n: number, each: (key: string, share: number) => void) {
    if (this.total > 0) for (const k in this.parts) each(k, (n * this.parts[k]) / this.total);
  }
  take(n: number) {
    const keep = this.total > n ? 1 - n / this.total : 0;
    for (const k in this.parts) this.parts[k] *= keep;
    this.total *= keep;
  }
}

export const nameOf = (key: string): string => CARDS[key as CardId]?.name ?? RECIPES.find((r) => r.id === key)?.name ?? key;

/** Health swing: damage dealt, damage stopped and health restored all count the same. */
export const impact = (s: Stat) => s.damage + s.absorbed + s.heal;

export function ranking(all: Stats, by: (s: Stat) => number): { key: string; stat: Stat; value: number }[] {
  return Object.entries(all).map(([key, stat]) => ({ key, stat, value: by(stat) }))
    .filter((x) => Math.round(x.value) > 0).sort((a, b) => b.value - a.value);
}
