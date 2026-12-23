import type { Deck } from './match.ts';

export interface PresetDeck { id: string; name: string; title: string; blurb: string; deck: Deck }

/** Used as opponents, as starter decks for the player, and by the balance tool. */
export const PRESETS: PresetDeck[] = [
  { id: 'flood', name: 'Deep Water', title: 'Flood and explode',
    blurb: 'Raises the water, then drops sodium in it.',
    deck: { H: 3, O: 3, Na: 3, K: 2, He: 1, N: 1 } },
  { id: 'burn', name: 'Open Flame', title: 'Stack Burn',
    blurb: 'Magnesium and phosphorus. Fast, hot and hard to put out.',
    deck: { Mg: 3, O: 3, P: 3, S: 2, C: 1, He: 1 } },
  { id: 'toxic', name: 'Bad Air', title: 'Poison through armour',
    blurb: 'Poison ignores Shield, and acid eats what is left.',
    deck: { H: 3, S: 3, Cl: 3, N: 2, C: 1, He: 1 } },
  { id: 'steel', name: 'Foundry', title: 'Shield, then slam',
    blurb: 'Builds a wall of steel and hits you with it.',
    deck: { Fe: 3, C: 3, Ti: 3, Si: 2, O: 1, Ar: 1 } },
  { id: 'noble', name: 'Neon Sign', title: 'Noble gases',
    blurb: 'No reactions at all. The gases power each other.',
    deck: { Ne: 3, He: 3, Ar: 3, Xe: 2, Au: 1 } },
  { id: 'nuclear', name: 'Critical Mass', title: 'Survive, then uranium',
    blurb: 'Slow to start. Every uranium hit is bigger than the last.',
    deck: { U: 3, Si: 3, O: 3, Xe: 1, Ar: 1, C: 1, Au: 1 } },
  { id: 'thermite', name: 'Thermite Crew', title: 'Metal and fire',
    blurb: 'Aluminium, iron and oxygen do a bit of everything.',
    deck: { Al: 3, Fe: 3, O: 3, Mg: 2, P: 1, C: 1 } },
  { id: 'powder', name: 'Powder Keg', title: 'Gunpowder',
    blurb: 'Potassium, sulfur and charcoal. Three slots, one big bang.',
    deck: { K: 3, S: 3, C: 3, He: 2, N: 1, Cl: 1 } },
];
