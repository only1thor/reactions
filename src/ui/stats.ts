import { CARDS, RECIPES, type CardId } from '../game/cards.ts';
import { impact, nameOf, ranking, type Stat, type Stats } from '../game/stats.ts';
import { atom } from './tile.ts';

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** What a card or reaction achieved, as a phrase: "24 damage and 12 Shield (9 used)". */
export function achieved(s: Stat): string {
  const n = Math.round;
  return list([
    n(s.damage) && `${n(s.damage)} damage`,
    s.shield && `${s.shield} Shield (${n(s.absorbed)} used)`,
    s.heal && `${s.heal} healed`,
    s.dissolved && `${s.dissolved} enemy Shield dissolved`,
    s.cleansed && `${s.cleansed} Burn and Poison removed`,
    s.flooded && `water raised ${times(s.flooded)}`,
    s.smothered && `enemy smothered ${times(s.smothered)}`,
    n(s.advanced) && `${n(s.advanced)}s of cooldown skipped`,
    s.triggered && `${s.triggered} extra ${s.triggered === 1 ? 'activation' : 'activations'}`,
  ].filter(Boolean) as string[]);
}

/** One line for the card panel, or '' if the card wasn't on the table. */
export function cardLine(id: CardId, stats: Stats, copies: number, whose = 'your'): string {
  const s = stats[id];
  if (!copies) return '';
  const who = `${whose} ${copies > 1 ? `${copies} ` : ''}${CARDS[id].name}`;
  if (!s?.uses) return `<p class="did"><b>Last round</b> ${who} never activated.</p>`;
  const joined = Object.entries(s.joined).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${nameOf(r)} ${times(n)}`);
  return `<p class="did"><b>Last round</b> ${who} activated ${times(s.uses)}: ${achieved(s) || 'no effect'}.${joined.length ? ` Helped make ${list(joined)}.` : ''}</p>`;
}

export function headline(stats: Stats): string {
  const [best] = ranking(stats, impact);
  if (!best) return 'Nothing had much effect';
  const { damage, absorbed, heal } = best.stat;
  const what = damage >= absorbed && damage >= heal ? `${Math.round(damage)} damage`
    : absorbed >= heal ? `${Math.round(absorbed)} damage blocked` : `${heal} healed`;
  return `${nameOf(best.key)} did the most: ${what}`;
}

const badge = (key: string) => {
  const r = RECIPES.find((x) => x.id === key);
  return `<span class="atoms">${r ? (Object.entries(r.needs) as [CardId, number][]).map(([a, n]) => atom(a, n)).join('') : atom(key as CardId)}</span>`;
};

/** Ranked bars per kind of effect, then the helpers that have no number to compare. */
export function breakdown(stats: Stats): string {
  const group = (title: string, note: string, by: (s: Stat) => number, full: (s: Stat) => number = by) => {
    const rows = ranking(stats, full);
    if (!rows.length) return '';
    const top = rows[0].value, total = rows.reduce((a, r) => a + by(r.stat), 0);
    return `<section><h3>${title} <span>${Math.round(total)}</span></h3>${note ? `<p>${note}</p>` : ''}${rows.map(({ key, stat, value }) => `
      <div class="did-row">${badge(key)}<span>${nameOf(key)} <small>×${stat.uses}</small></span><b>${Math.round(by(stat))}${full === by ? '' : `<small> of ${Math.round(value)}</small>`}</b>
        <i class="meter"><i class="all" style="--w:${value / top}"></i><i style="--w:${by(stat) / top}"></i></i></div>`).join('')}</section>`;
  };
  const helpers = Object.entries(stats).map(([key, s]) => ({ key, uses: s.uses, text: achieved({ ...s, damage: 0, shield: 0, heal: 0 }) })).filter((x) => x.text);
  return group('Damage', '', (s) => s.damage)
    + group('Shield', 'How much of the Shield gained actually stopped damage.', (s) => s.absorbed, (s) => s.shield)
    + group('Healing', '', (s) => s.heal)
    + (helpers.length ? `<section><h3>Support</h3>${helpers.map((h) => `<div class="did-row">${badge(h.key)}<span>${nameOf(h.key)} <small>×${h.uses}</small><br>${h.text}</span></div>`).join('')}</section>` : '');
}
