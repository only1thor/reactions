/** The playable introduction: one fight lost by a whisker, then won by adding sodium. A test guards both results. */
import type { CardId } from './cards.ts';
import type { Table } from './fight.ts';
import { recordRound, type RoundRecord } from './history.ts';

export const INTRO_HP = 28;
export const INTRO_FOE: Table = [null, null, 'Ne', null, 'Ne', null, null];
export const INTRO_TABLE: Table = [null, null, null, 'H', 'O', null, null];
/** Left of the hydrogen, so the sodium lands a moment after the water has risen, not in the same instant. */
export const INTRO_SLOT = 2;
export const INTRO_CARD: CardId = 'Na';

export const introTable = (placed: boolean): Table => INTRO_TABLE.map((c, i) => (placed && i === INTRO_SLOT ? INTRO_CARD : c));
export const introFight = (placed: boolean): RoundRecord => recordRound(1, [introTable(placed), INTRO_FOE], INTRO_HP);
