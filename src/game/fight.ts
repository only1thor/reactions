/**
 * The fight engine. Deterministic, and free of any UI: call step() until `over`.
 * The UI steps it in real time and draws the events; the AI and balance tools run it flat out.
 */
import { CARDS, FLOOD_SLOW, MAX_FLOOD, RECIPES, type CardId, type Recipe } from './cards.ts';
import { Pool, statFor, type Amount, type Stats } from './stats.ts';

export type Side = 0 | 1;
export type Table = (CardId | null)[];
export const TICK = 0.1;
/** From this second on, both sides take rising damage, so every fight ends. */
export const DECAY_START = 30;
export const SMOTHER_SLOW = 0.3;
const ATOM_CAP = 4;
const RECIPE_LIST = RECIPES.map((r) => ({ r, needs: Object.entries(r.needs) as [CardId, number][] }));

export interface LiveCard { id: CardId; progress: number; cooldown: number }
export interface SideState {
  hp: number; maxHp: number; shield: number; burn: number; poison: number;
  /** Water level on this side, raised by the opponent. */
  flood: number;
  smothered: number;
  chain: number;
  beaker: Partial<Record<CardId, number>>;
  cards: (LiveCard | null)[];
  /** Damage this side has dealt, by source name. */
  dealt: Record<string, number>;
}

export type FightEvent =
  | { kind: 'activate'; side: Side; slot: number; card: CardId }
  | { kind: 'atom'; side: Side; card: CardId; slot: number }
  | { kind: 'reaction'; side: Side; recipe: Recipe }
  | { kind: 'damage'; side: Side; target: Side; amount: number; source: string; slot?: number }
  | { kind: 'explode'; side: Side; slot: number; amount: number; level: number }
  | { kind: 'shield' | 'heal' | 'burn' | 'poison' | 'dissolve'; side: Side; target: Side; amount: number; slot?: number }
  | { kind: 'flood'; side: Side; target: Side; level: number }
  | { kind: 'smother'; side: Side; target: Side }
  | { kind: 'decay' };

function newSide(table: Table, hp: number): SideState {
  return {
    hp, maxHp: hp, shield: 0, burn: 0, poison: 0, flood: 0, smothered: 0, chain: 0,
    beaker: {}, dealt: {},
    cards: table.map((id) => (id ? { id, progress: 0, cooldown: CARDS[id].cooldown } : null)),
  };
}

export class Fight {
  sides: [SideState, SideState];
  ticks = 0;
  over = false;
  /** null while running, or for an exact tie. */
  winner: Side | null = null;
  events: FightEvent[] = [];
  /** Effects per card and reaction for each side. Only kept when recording. */
  stats: [Stats, Stats] = [{}, {}];
  /** Which sides were flooded when this tick began. */
  wet: [boolean, boolean] = [false, false];
  private record: boolean;
  private acting = false;
  /** Card or recipe id whose effect is running, to credit it. */
  private source: string | null = null;
  /** Who contributed to the Shield, Burn and Poison on each side. */
  private pools = [0, 1].map(() => ({ shield: new Pool(), burn: new Pool(), poison: new Pool() }));
  private landing: (() => void)[] = [];

  constructor(a: Table, b: Table, hp: number, record = true) {
    this.sides = [newSide(a, hp), newSide(b, hp)];
    this.record = record;
  }

  get time() { return this.ticks * TICK; }

  /** Advance one tick and return what happened in it. */
  step(): FightEvent[] {
    if (this.record) this.events = [];
    if (this.over) return this.events;
    this.ticks++;
    // Both sides act at once: everything aimed at the opponent lands after both have acted,
    // so neither side gains from being processed first.
    const gains = [TICK * this.speed(0), TICK * this.speed(1)];
    this.wet = [this.sides[0].flood > 0, this.sides[1].flood > 0];
    this.acting = true;
    this.runCards(0, gains[0]);
    this.runCards(1, gains[1]);
    this.acting = false;
    for (const land of this.landing) land();
    this.landing.length = 0;
    for (const s of this.sides) if (s.smothered > 0) s.smothered -= TICK;
    if (this.ticks % 10 === 0) this.everySecond();
    const [a, b] = this.sides;
    if (a.hp <= 0 || b.hp <= 0) {
      this.over = true;
      // If both fall in the same tick, the one with more health left (less overkill) wins.
      this.winner = a.hp > b.hp ? 0 : b.hp > a.hp ? 1 : null;
    }
    return this.events;
  }

  run(): this {
    while (!this.over) this.step();
    return this;
  }

  /** Current speed of a side's cards, where 1 is normal. */
  speed(side: Side): number {
    const s = this.sides[side];
    return (1 - FLOOD_SLOW * s.flood) * (s.smothered > 0 ? 1 - SMOTHER_SLOW : 1);
  }

  private runCards(side: Side, gain: number) {
    const s = this.sides[side];
    for (let i = 0; i < s.cards.length; i++) {
      const c = s.cards[i];
      if (!c || c.cooldown === 0) continue;
      c.progress += gain;
      if (c.progress >= c.cooldown - 1e-9) {
        c.progress -= c.cooldown;
        this.activate(side, i);
      }
    }
  }

  private everySecond() {
    for (const target of [0, 1] as Side[]) {
      const s = this.sides[target];
      const foe: Side = target === 0 ? 1 : 0;
      if (s.burn > 0) {
        this.pools[target].burn.split(s.burn, (key, share) => this.credit(foe, 'damage', share, key));
        this.damage(foe, target, s.burn, 'Burn');
        const fade = Math.min(s.burn, Math.max(1, Math.round(s.burn * 0.15)));
        s.burn -= fade;
        this.pools[target].burn.take(fade);
      }
      if (s.poison > 0) {
        this.pools[target].poison.split(s.poison, (key, share) => this.credit(foe, 'damage', share, key));
        this.damage(foe, target, s.poison, 'Poison', undefined, true);
      }
    }
    const late = this.time - DECAY_START;
    if (late >= 0) {
      if (late < 0.5 && this.record) this.events.push({ kind: 'decay' });
      const amount = 2 + Math.round(late) * 2;
      for (const s of this.sides) s.hp -= amount;
    }
  }


  private credit(side: Side, what: Amount, amount: number, key = this.source) {
    if (this.record && key) statFor(this.stats[side], key)[what] += amount;
  }

  /** Queue an effect for after both sides have acted, still credited to its source. */
  private later(effect: () => void) {
    const source = this.source;
    this.landing.push(() => { this.source = source; effect(); this.source = null; });
  }

  // --- Actions used by cards and recipes. `me` is always the side acting. ---

  activate(me: Side, slot: number) {
    const c = this.sides[me].cards[slot];
    const card = c && CARDS[c.id];
    if (!card?.run) return;
    if (this.record) this.events.push({ kind: 'activate', side: me, slot, card: card.id });
    // Sodium and potassium are used up by an explosion instead of landing in the beaker.
    this.spent = false;
    const outer = this.source;
    if (outer) this.credit(me, 'triggered', 1);
    this.source = card.id;
    this.credit(me, 'uses', 1);
    card.run(this, me, slot);
    if (card.atom && !this.spent) this.addAtom(me, card.id, slot);
    this.spent = false;
    this.source = outer;
  }
  private spent = false;

  private addAtom(me: Side, id: CardId, slot: number) {
    const b = this.sides[me].beaker;
    b[id] = Math.min(ATOM_CAP, (b[id] ?? 0) + 1);
    if (this.record) this.events.push({ kind: 'atom', side: me, card: id, slot });
    this.react(me);
  }

  private react(me: Side): void {
    const b = this.sides[me].beaker;
    for (const { r, needs } of RECIPE_LIST) {
      if (needs.some(([k, n]) => (b[k] ?? 0) < n)) continue;
      for (const [k, n] of needs) {
        b[k]! -= n;
        if (this.record) { const { joined } = statFor(this.stats[me], k); joined[r.id] = (joined[r.id] ?? 0) + 1; }
      }
      const outer = this.source;
      this.source = r.id;
      this.credit(me, 'uses', 1);
      if (this.record) this.events.push({ kind: 'reaction', side: me, recipe: r });
      r.run(this, me);
      this.source = outer;
      return this.react(me);
    }
  }

  damage(me: Side, target: Side, amount: number, source: string, slot?: number, pierce = false) {
    if (amount <= 0) return;
    if (this.acting) { this.later(() => this.damage(me, target, amount, source, slot, pierce)); return; }
    const t = this.sides[target];
    const blocked = pierce ? 0 : Math.min(t.shield, amount);
    t.shield -= blocked;
    this.credit(me, 'damage', amount);
    if (this.record && blocked) {
      const pool = this.pools[target].shield;
      pool.split(blocked, (key, share) => this.credit(target, 'absorbed', share, key));
      pool.take(blocked);
    }
    t.hp -= amount - blocked;
    const dealt = this.sides[me].dealt;
    dealt[source] = (dealt[source] ?? 0) + amount;
    if (this.record) this.events.push({ kind: 'damage', side: me, target, amount, source, slot });
  }

  explode(me: Side, slot: number, amount: number, source: string) {
    const foe: Side = me === 0 ? 1 : 0;
    if (this.record) this.events.push({ kind: 'explode', side: me, slot, amount, level: this.sides[foe].flood });
    this.sides[foe].flood = 0;
    this.damage(me, foe, amount, `${source} explosion`, slot);
    // 2Na + 2H2O -> 2NaOH + H2: the hydrogen comes back.
    this.addAtom(me, 'H', slot);
    this.spent = true;
  }

  shield(me: Side, amount: number, slot?: number) {
    this.sides[me].shield += amount;
    this.credit(me, 'shield', amount);
    if (this.record && this.source) this.pools[me].shield.add(this.source, amount);
    if (this.record) this.events.push({ kind: 'shield', side: me, target: me, amount, slot });
  }

  heal(me: Side, amount: number, slot?: number) {
    const s = this.sides[me];
    const healed = Math.min(amount, s.maxHp - s.hp);
    if (healed <= 0) return;
    s.hp += healed;
    this.credit(me, 'heal', healed);
    if (this.record) this.events.push({ kind: 'heal', side: me, target: me, amount: healed, slot });
  }

  cleanse(me: Side, burn: number, poison: number) {
    const s = this.sides[me];
    const b = Math.min(s.burn, burn), p = Math.min(s.poison, poison);
    s.burn -= b;
    s.poison -= p;
    this.pools[me].burn.take(b);
    this.pools[me].poison.take(p);
    this.credit(me, 'cleansed', b + p);
  }

  burn(me: Side, amount: number, slot?: number) {
    if (this.acting) { this.later(() => this.burn(me, amount, slot)); return; }
    const target: Side = me === 0 ? 1 : 0;
    this.sides[target].burn += amount;
    if (this.record && this.source) this.pools[target].burn.add(this.source, amount);
    if (this.record) this.events.push({ kind: 'burn', side: me, target, amount, slot });
  }

  poison(me: Side, amount: number, slot?: number) {
    if (this.acting) { this.later(() => this.poison(me, amount, slot)); return; }
    const target: Side = me === 0 ? 1 : 0;
    this.sides[target].poison += amount;
    if (this.record && this.source) this.pools[target].poison.add(this.source, amount);
    if (this.record) this.events.push({ kind: 'poison', side: me, target, amount, slot });
  }

  dissolve(me: Side, amount: number) {
    if (this.acting) { this.later(() => this.dissolve(me, amount)); return; }
    const target: Side = me === 0 ? 1 : 0;
    const t = this.sides[target];
    const gone = Math.min(t.shield, amount);
    t.shield -= gone;
    this.pools[target].shield.take(gone);
    this.credit(me, 'dissolved', gone);
    if (gone > 0 && this.record) this.events.push({ kind: 'dissolve', side: me, target, amount: gone });
  }

  flood(me: Side) {
    const target: Side = me === 0 ? 1 : 0;
    const t = this.sides[target];
    t.flood = Math.min(MAX_FLOOD, t.flood + 1);
    t.burn = 0;
    this.pools[target].burn.take(Infinity);
    this.credit(me, 'flooded', 1);
    if (this.record) this.events.push({ kind: 'flood', side: me, target, level: t.flood });
  }

  smother(me: Side, seconds: number) {
    if (this.acting) { this.later(() => this.smother(me, seconds)); return; }
    const target: Side = me === 0 ? 1 : 0;
    this.sides[target].smothered = Math.max(this.sides[target].smothered, seconds);
    this.credit(me, 'smothered', 1);
    if (this.record) this.events.push({ kind: 'smother', side: me, target });
  }

  advance(me: Side, slot: number, seconds: number) {
    const c = this.sides[me].cards[slot];
    // Stops at full, so it activates on its next tick rather than recursing here.
    if (!c || c.cooldown === 0) return;
    const gain = Math.min(seconds, c.cooldown - c.progress);
    c.progress += gain;
    this.credit(me, 'advanced', gain);
  }

  /** Slot of the card with the longest cooldown, other than `except`. */
  slowest(me: Side, except: number): number {
    let best = -1;
    this.sides[me].cards.forEach((c, i) => {
      if (c && i !== except && (best < 0 || c.cooldown > this.sides[me].cards[best]!.cooldown)) best = i;
    });
    return best;
  }
}
