/**
 * Every card and reaction: numbers, rules text and behaviour in one place.
 * Rules text is built from the same numbers the engine uses, so they cannot drift apart.
 * After changing a number, run `npm run balance`.
 */
import type { Fight, Side } from './fight.ts';

export type CardId =
  | 'H' | 'He' | 'C' | 'N' | 'O' | 'Ne' | 'Na' | 'Mg' | 'Al' | 'Si'
  | 'P' | 'S' | 'Cl' | 'Ar' | 'K' | 'Ti' | 'Fe' | 'Xe' | 'Au' | 'U';
export type Family = 'nonmetal' | 'alkali' | 'metal' | 'metalloid' | 'halogen' | 'noble' | 'actinide';

export interface Card {
  id: CardId;
  name: string;
  number: number;
  family: Family;
  cost: number;
  /** Seconds between activations. 0 means the card never activates. */
  cooldown: number;
  /** Whether activating leaves an atom in the beaker. */
  atom: boolean;
  text: string;
  run?: (f: Fight, me: Side, slot: number) => void;
}

/** Damage of an explosion by water level (index 0 = dry). */
export const BLAST = [0, 16, 38, 66];
export const POTASSIUM_BLAST = 1.35;
export const GOLD_BONUS = 1;
export const MAX_FLOOD = 3;
export const FLOOD_SLOW = 0.06;

const blastAt = (level: number, scale: number) => Math.round(BLAST[level] * scale);
const blasts = (scale: number) => [1, 2, 3].map((l) => blastAt(l, scale)).join(', ').replace(/, (\d+)$/, ' or $1');
const other = (s: Side): Side => (s === 0 ? 1 : 0);

function reactive(f: Fight, me: Side, slot: number, scale: number, dry: number, name: string) {
  const foe = other(me);
  const level = f.sides[foe].flood;
  if (level > 0) f.explode(me, slot, blastAt(level, scale), name);
  else f.damage(me, foe, dry, name, slot);
}

const isNoble = (id: CardId) => CARDS[id].family === 'noble';
const otherNobles = (f: Fight, me: Side, slot: number) =>
  f.sides[me].cards.filter((c, i) => c && i !== slot && isNoble(c.id)).length;

function define(c: Omit<Card, 'atom'> & { atom?: boolean }): Card {
  return { atom: c.family !== 'noble' && c.cooldown > 0, ...c };
}

export const CARDS: Record<CardId, Card> = {
  H: define({
    id: 'H', name: 'Hydrogen', number: 1, family: 'nonmetal', cost: 1, cooldown: 2,
    text: 'Deal 2 damage.',
    run: (f, me, s) => f.damage(me, other(me), 2, 'Hydrogen', s),
  }),
  He: define({
    id: 'He', name: 'Helium', number: 2, family: 'noble', cost: 2, cooldown: 4,
    text: 'Advance both neighbours by 1.5s.',
    run: (f, me, s) => { f.advance(me, s - 1, 1.5); f.advance(me, s + 1, 1.5); },
  }),
  C: define({
    id: 'C', name: 'Carbon', number: 6, family: 'nonmetal', cost: 1, cooldown: 4,
    text: 'Gain 5 Shield.',
    run: (f, me, s) => f.shield(me, 5, s),
  }),
  N: define({
    id: 'N', name: 'Nitrogen', number: 7, family: 'nonmetal', cost: 2, cooldown: 4,
    text: 'Heal 7 and remove 1 Poison from yourself.',
    run: (f, me, s) => { f.heal(me, 7, s); f.cleanse(me, 0, 1); },
  }),
  O: define({
    id: 'O', name: 'Oxygen', number: 8, family: 'nonmetal', cost: 1, cooldown: 3,
    text: 'Heal 3.',
    run: (f, me, s) => f.heal(me, 3, s),
  }),
  Ne: define({
    id: 'Ne', name: 'Neon', number: 10, family: 'noble', cost: 2, cooldown: 4,
    text: 'Deal 8 damage, plus 2 for each other noble gas on your table.',
    run: (f, me, s) => f.damage(me, other(me), 8 + 2 * otherNobles(f, me, s), 'Neon', s),
  }),
  Na: define({
    id: 'Na', name: 'Sodium', number: 11, family: 'alkali', cost: 2, cooldown: 4,
    text: `Deal 5 damage. If the enemy is flooded, explode instead for ${blasts(1)} by water level.`,
    run: (f, me, s) => reactive(f, me, s, 1, 5, 'Sodium'),
  }),
  Mg: define({
    id: 'Mg', name: 'Magnesium', number: 12, family: 'alkali', cost: 2, cooldown: 4,
    text: 'Apply 3 Burn.',
    run: (f, me, s) => f.burn(me, 3, s),
  }),
  Al: define({
    id: 'Al', name: 'Aluminium', number: 13, family: 'metal', cost: 2, cooldown: 4,
    text: 'Deal 3 damage and gain 4 Shield.',
    run: (f, me, s) => { f.damage(me, other(me), 3, 'Aluminium', s); f.shield(me, 4, s); },
  }),
  Si: define({
    id: 'Si', name: 'Silicon', number: 14, family: 'metalloid', cost: 2, cooldown: 5,
    text: 'Gain 5 Shield. Advance your slowest card by 1s.',
    run: (f, me, s) => { f.shield(me, 5, s); f.advance(me, f.slowest(me, s), 1); },
  }),
  P: define({
    id: 'P', name: 'Phosphorus', number: 15, family: 'nonmetal', cost: 3, cooldown: 5,
    text: 'Apply 5 Burn.',
    run: (f, me, s) => f.burn(me, 5, s),
  }),
  S: define({
    id: 'S', name: 'Sulfur', number: 16, family: 'nonmetal', cost: 2, cooldown: 4,
    text: 'Apply 1 Poison and 2 Burn.',
    run: (f, me, s) => { f.poison(me, 1, s); f.burn(me, 2, s); },
  }),
  Cl: define({
    id: 'Cl', name: 'Chlorine', number: 17, family: 'halogen', cost: 2, cooldown: 5,
    text: 'Apply 2 Poison.',
    run: (f, me, s) => f.poison(me, 2, s),
  }),
  Ar: define({
    id: 'Ar', name: 'Argon', number: 18, family: 'noble', cost: 2, cooldown: 5,
    text: 'Gain 7 Shield. Remove all Burn and 1 Poison from yourself.',
    run: (f, me, s) => { f.shield(me, 7, s); f.cleanse(me, Infinity, 1); },
  }),
  K: define({
    id: 'K', name: 'Potassium', number: 19, family: 'alkali', cost: 3, cooldown: 7,
    text: `Deal 9 damage. If the enemy is flooded, explode instead for ${blasts(POTASSIUM_BLAST)} by water level.`,
    run: (f, me, s) => reactive(f, me, s, POTASSIUM_BLAST, 9, 'Potassium'),
  }),
  Ti: define({
    id: 'Ti', name: 'Titanium', number: 22, family: 'metal', cost: 3, cooldown: 5,
    text: 'Deal damage equal to 50% of your Shield.',
    run: (f, me, s) => f.damage(me, other(me), Math.round(f.sides[me].shield * 0.5), 'Titanium', s),
  }),
  Fe: define({
    id: 'Fe', name: 'Iron', number: 26, family: 'metal', cost: 2, cooldown: 5,
    text: 'Gain 10 Shield. Rusts: only 5 while your side is flooded.',
    run: (f, me, s) => f.shield(me, f.wet[me] ? 5 : 10, s),
  }),
  Xe: define({
    id: 'Xe', name: 'Xenon', number: 54, family: 'noble', cost: 4, cooldown: 7,
    text: 'Activate the card to its right (not another Xenon).',
    run: (f, me, s) => { if (f.sides[me].cards[s + 1]?.id !== 'Xe') f.activate(me, s + 1); },
  }),
  Au: define({
    id: 'Au', name: 'Gold', number: 79, family: 'metal', cost: 3, cooldown: 5, atom: false,
    text: `Deal 6 damage and gain 6 Shield. While on your table, get ${GOLD_BONUS} extra budget each round.`,
    run: (f, me, s) => { f.damage(me, other(me), 6, 'Gold', s); f.shield(me, 6, s); },
  }),
  U: define({
    id: 'U', name: 'Uranium', number: 92, family: 'actinide', cost: 4, cooldown: 7,
    text: 'Deal 12 damage. Chain reaction: all your Uranium deals 5 more for the rest of the fight.',
    run: (f, me, s) => {
      const side = f.sides[me];
      f.damage(me, other(me), 12 + side.chain, 'Uranium', s);
      side.chain += 5;
    },
  }),
};
export const CARD_IDS = Object.keys(CARDS) as CardId[];

export interface Recipe {
  id: string;
  name: string;
  formula: string;
  needs: Partial<Record<CardId, number>>;
  text: string;
  run: (f: Fight, me: Side) => void;
}

/** Checked in this order whenever an atom lands, so bigger recipes get first claim. */
export const RECIPES: Recipe[] = [
  {
    id: 'ammonia', name: 'Ammonia', formula: 'N + 3H', needs: { N: 1, H: 3 },
    text: 'Heal 16 and remove 3 Poison from yourself.',
    run: (f, me) => { f.heal(me, 16); f.cleanse(me, 0, 3); },
  },
  {
    id: 'gunpowder', name: 'Gunpowder', formula: 'K + S + C', needs: { K: 1, S: 1, C: 1 },
    text: 'Deal 38 damage.',
    run: (f, me) => f.damage(me, other(me), 38, 'Gunpowder'),
  },
  {
    id: 'thermite', name: 'Thermite', formula: 'Al + Fe + O', needs: { Al: 1, Fe: 1, O: 1 },
    text: 'Deal 10 damage and apply 5 Burn.',
    run: (f, me) => { f.damage(me, other(me), 10, 'Thermite'); f.burn(me, 5); },
  },
  {
    id: 'water', name: 'Water', formula: '2H + O', needs: { H: 2, O: 1 },
    text: 'Raise the water on the enemy side by 1 level (max 3) and put out their Burn.',
    run: (f, me) => f.flood(me),
  },
  {
    id: 'sulfide', name: 'Hydrogen sulfide', formula: '2H + S', needs: { H: 2, S: 1 },
    text: 'Apply 2 Poison.',
    run: (f, me) => f.poison(me, 2),
  },
  {
    id: 'co2', name: 'Carbon dioxide', formula: 'C + 2O', needs: { C: 1, O: 2 },
    text: 'Smother: all enemy cards run 30% slower for 3s.',
    run: (f, me) => f.smother(me, 3),
  },
  {
    id: 'quartz', name: 'Quartz', formula: 'Si + 2O', needs: { Si: 1, O: 2 },
    text: 'Gain 16 Shield.',
    run: (f, me) => f.shield(me, 16),
  },
  {
    id: 'acid', name: 'Hydrochloric acid', formula: 'H + Cl', needs: { H: 1, Cl: 1 },
    text: 'Dissolve 14 enemy Shield, then deal 5 damage.',
    run: (f, me) => { f.dissolve(me, 14); f.damage(me, other(me), 5, 'Acid'); },
  },
  {
    id: 'salt', name: 'Salt', formula: 'Na + Cl', needs: { Na: 1, Cl: 1 },
    text: 'Gain 12 Shield.',
    run: (f, me) => f.shield(me, 12),
  },
  {
    id: 'steel', name: 'Steel', formula: 'Fe + C', needs: { Fe: 1, C: 1 },
    text: 'Gain 16 Shield.',
    run: (f, me) => f.shield(me, 16),
  },
  {
    id: 'flare', name: 'Magnesium flare', formula: 'Mg + O', needs: { Mg: 1, O: 1 },
    text: 'Apply 3 Burn.',
    run: (f, me) => f.burn(me, 3),
  },
];

export const recipesFor = (id: CardId): Recipe[] => RECIPES.filter((r) => r.needs[id]);
