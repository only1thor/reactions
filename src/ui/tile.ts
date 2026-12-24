import { CARDS, recipesFor, type CardId, type Family } from '../game/cards.ts';

/** Nonmetals get their own colours: they are the most common cards, and must be told apart at a glance. */
const FAMILY: Record<Family, string> = {
  nonmetal: '#f4d35e', alkali: '#f0866f', metal: '#a3bdd1', metalloid: '#7cc6b0',
  halogen: '#b7db5b', noble: '#c9aef0', actinide: '#ff9f43',
};
const OWN: Partial<Record<CardId, string>> = {
  H: '#fbf6e4', C: '#95a1a5', N: '#8fc4f2', O: '#f7b3c2', P: '#f5bd84', S: '#f2dc4b', Au: '#e0b23c',
};
export const colorOf = (id: CardId) => OWN[id] ?? FAMILY[CARDS[id].family];
export const atom = (id: CardId, n = 1, missing = false) =>
  `<span class="atom${missing ? ' missing' : ''}" style="--c:${colorOf(id)}">${n > 1 ? n : ''}${id}</span>`;

/** The name spelled in real elements: rhenium, actinium, titanium, oxygen, nitrogen, sulfur. */
export const LOGO = `<h1 class="logo" aria-label="Reactions">${([
  ['Re', 75, FAMILY.metal], ['Ac', 89, FAMILY.actinide], ['Ti', 22, FAMILY.metal],
  ['O', 8, OWN.O], ['N', 7, OWN.N], ['S', 16, OWN.S],
] as const).map(([sym, n, c]) => `<span style="--c:${c}" aria-hidden="true"><small>${n}</small>${sym}</span>`).join('')}</h1>`;

export interface TileOptions { attrs?: string; selected?: boolean; disabled?: boolean; cost?: boolean; extra?: string; small?: boolean; label?: string }

export function tile(id: CardId, o: TileOptions = {}): string {
  const c = CARDS[id];
  const label = `${c.name}, costs ${c.cost}. ${c.text}${o.label ?? ''}`;
  return `<button class="tile${o.small ? ' small' : ''}${o.selected ? ' selected' : ''}${o.disabled ? ' dim' : ''}"
    style="--c:${colorOf(id)}" ${o.attrs ?? ''} aria-label="${label}"${o.selected ? ' aria-pressed="true"' : ''}>
    <span class="num">${c.number}</span>${o.cost ? `<span class="cost">${c.cost}</span>` : ''}
    <span class="sym">${c.id}</span><span class="name">${c.name}</span>${o.extra ?? ''}</button>`;
}

/** Rules for one card. `owned` marks ingredients already on the table, `did` is extra HTML after its own text. */
export function details(id: CardId, owned: (CardId | null)[] = [], did = ''): string {
  const c = CARDS[id];
  const recipes = recipesFor(id).map((r) => {
    const atoms = (Object.entries(r.needs) as [CardId, number][]).map(([a, n]) => atom(a, n, !owned.includes(a))).join('');
    return `<li><span class="atoms">${atoms}</span><span><b>${r.name}.</b> ${r.text}</span></li>`;
  }).join('');
  return `<h3>${c.name}<small>${c.cooldown ? `every ${c.cooldown}s` : 'passive'}, costs ${c.cost}</small></h3>
    <p>${c.text}</p>${did}${recipes ? `<ul class="recipes">${recipes}</ul>` : ''}`;
}
