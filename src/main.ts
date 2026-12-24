import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import { aiTurn } from './game/ai.ts';
import { CARD_IDS, CARDS, type CardId } from './game/cards.ts';
import { PRESETS } from './game/decks.ts';
import { draftDeck, newDraft, pick as addPick, pickedBy, PICKS_EACH, rivalPick, turn, type Draft } from './game/draft.ts';
import { DECAY_START, Fight, type Side } from './game/fight.ts';
import { archive, recordRound, replayFight, stillAccurate, tally, type GameRecord, type RoundRecord } from './game/history.ts';
import * as M from './game/match.ts';
import { playFight } from './ui/fight-view.ts';
import { breakdown, cardLine, headline } from './ui/stats.ts';
import { atom, details, LOGO, tile } from './ui/tile.ts';

type Zone = 'draw' | 'hand' | 'table' | 'foe';
type Level = 'easy' | 'normal';
interface Save { deck: M.Deck; match: M.Match | null; foe: string; level: Level; speed: number; beaten: string[]; seenHelp: boolean; game: GameRecord | null; history: GameRecord[]; draft: Draft | null }

const KEY = 'elements-v1';
const fresh: Save = { deck: { ...PRESETS[0].deck }, match: null, foe: 'steel', level: 'easy', speed: 1, beaten: [], seenHelp: false, game: null, history: [], draft: null };
let save: Save = fresh;
try { save = { ...fresh, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { /* unreadable save: start over */ }
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch { /* private mode: play without saving */ } };

const app = document.getElementById('app')!;
/** The easy opponent gets this much less budget per round. */
const EASY_INCOME = M.BUDGET - 2;

let screen: 'deck' | 'opponent' | 'shop' | 'history' | 'draft' = save.match ? 'shop' : 'deck';
let deckPick: CardId | null = null;
let pick: { zone: Zone; i: number } | null = null;
let onLeaveFight: (() => void) | null = null;

/** Opponent id for shared deck matches, where the deck comes from the draft. */
const SHARED = 'shared';
const foeNamed = (id: string): { id: string; name: string } =>
  id === SHARED ? { id, name: 'Rival' } : PRESETS.find((p) => p.id === id) ?? PRESETS[0];
const foe = () => foeNamed(save.foe);
const newGame = (): GameRecord => ({ started: Date.now(), foe: save.foe, level: save.level, result: null, rounds: [] });

// --- Deck builder -----------------------------------------------------------

function deckScreen() {
  const size = M.deckSize(save.deck);
  const problem = size < M.DECK_MIN ? `Add ${M.DECK_MIN - size} more` : size > M.DECK_MAX ? `Remove ${size - M.DECK_MAX}` : '';
  app.innerHTML = `<div class="page deck">
    <header class="top title">${LOGO}<nav><button class="plain" data-do="history">Past games</button><button class="plain" data-do="help">How to play</button></nav></header>
    <p class="lead">Build a deck of ${M.DECK_MIN} to ${M.DECK_MAX} cards, up to ${M.MAX_COPIES} of each. A small deck finds its combos sooner. A big one never runs out of options.</p>
    <button class="foe shared" data-do="draft"><span><b>${save.draft ? 'Continue your shared deck draft' : 'Play a shared deck match'}</b>Take turns with a rival adding cards, ${PICKS_EACH} each. Then you both play the same deck.</span>${save.beaten.some((b) => b.startsWith(SHARED)) ? '<em>Beaten</em>' : ''}</button>
    <h2>Or build your own</h2>
    <div class="starters"><span>Start from</span>${PRESETS.map((p) => `<button data-do="preset" data-id="${p.id}">${p.name}</button>`).join('')}<button data-do="clear">Empty</button></div>
    <div class="collection">${CARD_IDS.map((id) => {
      const n = save.deck[id] ?? 0;
      return `<div class="entry${n ? '' : ' none'}">${tile(id, { cost: true, selected: deckPick === id, attrs: `data-do="inspect" data-id="${id}"`, label: ` ${n} in deck.` })}
        <div class="step"><button data-do="less" data-id="${id}" aria-label="Remove one ${CARDS[id].name}"${n ? '' : ' disabled'}>−</button><b>${n}</b>
        <button data-do="more" data-id="${id}" aria-label="Add one ${CARDS[id].name}"${n >= M.MAX_COPIES || size >= M.DECK_MAX ? ' disabled' : ''}>+</button></div></div>`;
    }).join('')}</div>
    <footer class="dock">${deckPick ? `<div class="info">${details(deckPick, CARD_IDS.filter((c) => save.deck[c]))}</div>` : ''}
      <div class="dockrow"><div class="gauge" style="--n:${size / M.DECK_MAX};--min:${M.DECK_MIN / M.DECK_MAX}"><i></i><span>${size} cards</span></div>
      <button class="go" data-do="opponents"${problem ? ' disabled' : ''}>${problem || 'Choose opponent'}</button></div></footer></div>`;
}

const levelToggle = () => `<div class="toggle" role="group" aria-label="Difficulty">
  ${(['easy', 'normal'] as Level[]).map((l) => `<button data-do="level" data-id="${l}" aria-pressed="${save.level === l}">${l === 'easy' ? 'Easy' : 'Normal'}</button>`).join('')}
  <span>${save.level === 'easy' ? `Opponent gets ${EASY_INCOME} budget a round to your ${M.BUDGET}.` : 'Same budget for both of you.'}</span></div>`;

// --- Shared deck draft ------------------------------------------------------

function draftScreen() {
  const d = save.draft!, deck = draftDeck(d), done = turn(d) === null;
  const mine = d.picks.filter((_, i) => pickedBy(d, i) === 0).length;
  const last = d.picks.length - 1;
  const row = (s: Side, name: string) => {
    const cards = d.picks.map((id, i) => ({ id, i })).filter((x) => pickedBy(d, x.i) === s);
    return `<div class="picks"><span>${name}</span>${Array.from({ length: PICKS_EACH }, (_, k) => cards[k]
      ? `<i class="${s === 1 && cards[k].i >= last - 1 && !done || cards[k].i === last ? 'new' : ''}">${atom(cards[k].id)}</i>` : '<i></i>').join('')}</div>`;
  };
  const theirs = d.picks.filter((_, i) => pickedBy(d, i) === 1).at(-1);
  const said = theirs ? `Your rival added ${CARDS[theirs].name}.` : d.first === 0 ? 'You go first.' : '';
  app.innerHTML = `<div class="page draft">
    <header class="top"><button class="plain" data-do="to-deck">Back</button><button class="plain" data-do="redraft"${d.picks.length > 1 ? '' : ' disabled'}>Start over</button></header>
    <h2>${done ? 'Your shared deck' : `Your pick, ${mine + 1} of ${PICKS_EACH}`}</h2>
    <p class="lead" aria-live="polite">${said} ${done ? 'You each get your own copy, shuffled separately.' : 'Whatever you add, your rival gets too, so pick cards you can use better.'}</p>
    <div class="pickrows">${row(0, 'You')}${row(1, 'Rival')}</div>
    ${levelToggle()}
    <div class="collection">${CARD_IDS.map((id) => {
      const n = deck[id] ?? 0;
      return `<div class="entry${n ? '' : ' none'}">${tile(id, { cost: true, selected: deckPick === id, attrs: `data-do="inspect" data-id="${id}"`, label: ` ${n} in the shared deck.` })}
        <div class="count">${n} of ${M.MAX_COPIES}</div></div>`;
    }).join('')}</div>
    <footer class="dock">${deckPick ? `<div class="info">${details(deckPick, d.picks)}</div>` : ''}
      <div class="dockrow">${done ? '<span class="hint">All 20 cards are in</span><button class="go" data-do="start-shared">Start match</button>'
        : deckPick ? `<span></span><button class="go" data-do="draft-pick"${(deck[deckPick] ?? 0) >= M.MAX_COPIES ? ' disabled' : ''}>${(deck[deckPick] ?? 0) >= M.MAX_COPIES ? `Already ${M.MAX_COPIES} in` : `Add ${CARDS[deckPick].name}`}</button>`
        : '<span class="hint">Tap a card to see what it does</span>'}</div></footer></div>`;
}

const seed = () => crypto.getRandomValues(new Int32Array(1))[0];

function startDraft() {
  save.draft = newDraft(seed());
  if (turn(save.draft) === 1) addPick(save.draft, rivalPick(save.draft));
  persist(); go('draft');
}

function startMatch(foeId: string, decks: [M.Deck, M.Deck]) {
  save.foe = foeId;
  save.match = M.newMatch(decks, seed(), [M.BUDGET, save.level === 'easy' ? EASY_INCOME : M.BUDGET]);
  save.game = newGame();
  persist(); go('shop');
}

function opponentScreen() {
  app.innerHTML = `<div class="page">
    <header class="top"><button class="plain" data-do="to-deck">Back to deck</button></header>
    <h2>Choose an opponent</h2>
    ${levelToggle()}
    <div class="foes">${PRESETS.map((p) => `<button class="foe" data-do="start" data-id="${p.id}">
      <span class="minis">${(Object.entries(p.deck) as [CardId, number][]).filter(([, n]) => n > 1).slice(0, 4).map(([id]) => atom(id)).join('')}</span>
      <span><b>${p.name}</b>${p.blurb}</span>${save.beaten.includes(`${p.id}:${save.level}`) ? '<em>Beaten</em>' : ''}</button>`).join('')}</div></div>`;
}

// --- Past games -------------------------------------------------------------

/** One button per recorded round. `key` is an index into the history, or 'live' for the current match. */
const roundButtons = (g: GameRecord, key: string) => g.rounds.map((r, i) => {
  const res = r.winner === 0 ? 'won' : r.winner === 1 ? 'lost' : 'tied';
  return `<button class="${res}" data-do="replay" data-id="${key}.${i}" aria-label="Watch round ${r.round}, ${res}">Round ${r.round}<small>${res}</small></button>`;
}).join('');

function historyScreen() {
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const outcome = (g: GameRecord) => ({ 0: 'Won', 1: 'Lost', draw: 'Draw', left: 'Left' })[g.result ?? 'left'];
  app.innerHTML = `<div class="page">
    <header class="top"><button class="plain" data-do="to-deck">Back to deck</button></header>
    <h2>Past games</h2>
    ${save.history.length ? '' : '<p class="lead">No games yet. Matches you play are kept here so you can watch every round again.</p>'}
    <div class="games">${save.history.map((g, gi) => {
      const [a, b] = tally(g);
      return `<section class="game"><h3>${outcome(g)} ${a}–${b} <span>vs ${foeNamed(g.foe).name}, ${g.level === 'easy' ? 'Easy' : 'Normal'}${g.foe === SHARED ? ', shared deck' : ''}</span></h3>
        <time>${date.format(g.started)}</time>
        <div class="rounds">${roundButtons(g, `${gi}`)}</div></section>`;
    }).join('')}</div></div>`;
}

/** Plays a recorded round, then hands over to `done`. */
function watch(r: RoundRecord, name: string, done: (fight: Fight) => void) {
  const fight = replayFight(r);
  document.body.classList.add('lights-off');
  onLeaveFight?.();
  let live = true;
  onLeaveFight = () => { live = false; };
  playFight(app, fight, name, r.round, save.speed, (s) => { save.speed = s; persist(); }, () => live && done(fight));
}

function replay(key: string, ri: number) {
  const live = key === 'live';
  const g = live ? save.game : save.history[Number(key)], r = g?.rounds[ri];
  if (!g || !r) return;
  watch(r, foeNamed(g.foe).name, (fight) => {
    const next = g.rounds[ri + 1];
    sheet(`Round ${r.round}: ${r.winner === 0 ? 'you won' : r.winner === 1 ? 'you lost' : 'an exact tie'}`,
      stillAccurate(r) ? verdict(fight) : 'The cards or rules have changed since this game, so the replay no longer matches how it was played.',
      fight, `<button data-do="${live ? 'next' : 'history'}">${live ? 'Back to match' : 'Past games'}</button><button data-do="replay" data-id="${key}.${ri}">Replay</button>
        ${next ? `<button class="go" data-do="replay" data-id="${key}.${ri + 1}">Round ${next.round}</button>` : ''}`);
  });
}

// --- Shop -------------------------------------------------------------------

/** The last fight of this match, run again to get its stats. */
let lastFight: { of: RoundRecord; fight: Fight } | null = null;
function lastRound(): { record: RoundRecord; fight: Fight } | null {
  const record = save.game?.rounds.at(-1);
  if (!record) return null;
  if (lastFight?.of !== record) lastFight = { of: record, fight: replayFight(record).run() };
  return { record, fight: lastFight.fight };
}

function statsDialog(side: Side = 0) {
  const last = lastRound();
  if (!last) return;
  document.querySelector('dialog.stats')?.remove();
  const d = document.createElement('dialog');
  d.className = 'sheet stats';
  d.innerHTML = `<h2 tabindex="-1" autofocus>Round ${last.record.round}</h2>
    <div class="toggle" role="group" aria-label="Whose stats">${([0, 1] as Side[]).map((s) =>
      `<button data-side="${s}" aria-pressed="${s === side}">${s === 0 ? 'You' : foe().name}</button>`).join('')}</div>
    <p><b>${headline(last.fight.stats[side])}.</b></p>
    ${breakdown(last.fight.stats[side])}
    <div class="poolfoot"><div class="dockrow"><button class="go" data-close>Close</button></div></div>`;
  d.addEventListener('click', (e) => {
    const t = e.target as HTMLElement, s = t.closest<HTMLElement>('[data-side]');
    if (s) statsDialog(Number(s.dataset.side) as Side);
    else if (t === d || t.closest('[data-close]')) d.close();
  });
  d.addEventListener('close', () => d.remove());
  app.append(d);
  d.showModal();
}

function shopScreen() {
  const m = save.match!, p = m.players[0];
  const at = pick && ({ draw: p.draw, hand: p.hand, table: p.table, foe: m.seen[1] }[pick.zone][pick.i] ?? null);
  if (!at) pick = null;
  const sel = (zone: Zone, i: number) => pick?.zone === zone && pick.i === i;
  const attrs = (zone: Zone, i: number) => `data-do="pick" data-zone="${zone}" data-i="${i}"`;
  const target = pick?.zone === 'hand' || pick?.zone === 'table';
  const slots = p.table.map((id, i) => id
    ? tile(id, { small: true, selected: sel('table', i), attrs: attrs('table', i), label: ` Slot ${i + 1}.` })
    : `<button class="slot${target ? ' open' : ''}" ${attrs('table', i)} aria-label="Empty slot ${i + 1}"></button>`).join('');
  const last = lastRound();
  const side: Side = pick?.zone === 'foe' ? 1 : 0;
  const did = at && last ? cardLine(at, last.fight.stats[side], last.record.tables[side].filter((c) => c === at).length, side ? 'their' : 'your') : '';
  const scouted = m.seen[1].some(Boolean);

  let action = '';
  if (pick?.zone === 'draw') {
    const id = at!, ok = M.canBuy(p, pick.i);
    action = `<button class="go" data-do="buy"${ok ? '' : ' disabled'}>${p.hand.length >= M.HAND_MAX ? 'Hand is full' : CARDS[id].cost > p.budget ? `Costs ${CARDS[id].cost}` : `Buy for ${CARDS[id].cost}`}</button>`;
  } else if (pick?.zone === 'hand') {
    action = `<span class="hint">Tap a slot to place it</span><button data-do="recycle">Return to deck${M.refund(at!) ? ` for ${M.refund(at!)}` : ''}</button>`;
  } else if (pick?.zone === 'table') {
    action = `<span class="hint">Tap another slot to swap</span><button data-do="pickup"${p.hand.length >= M.HAND_MAX ? ' disabled' : ''}>Take back to hand</button>`;
  }

  app.innerHTML = `<div class="page shop">
    <header class="top"><div><b>Round ${m.round}</b> vs ${foe().name}</div><div class="score" aria-label="You ${m.wins[0]}, opponent ${m.wins[1]}, first to ${M.WINS_NEEDED}">
      ${m.wins[0]}<small>–</small>${m.wins[1]}</div><button class="plain" data-do="quit">Leave</button></header>
    ${save.game?.rounds.length ? `<section><h2>Rewatch</h2><div class="rounds strip">${roundButtons(save.game, 'live')}</div>
      <button class="best" data-do="stats"><span>${headline(last!.fight.stats[0])}</span><u>Round stats</u></button></section>` : ''}
    <section><h2>${scouted ? 'Their table last round' : 'Their table'}</h2>
      ${scouted ? `<div class="row">${m.seen[1].map((id, i) => id ? tile(id, { small: true, selected: sel('foe', i), attrs: attrs('foe', i) }) : '<div class="slot"></div>').join('')}</div>`
        : '<p class="empty">You see it after the first fight.</p>'}</section>
    <section class="market"><h2><span class="budget"><b>${p.budget}</b> to spend</span>
      <button data-do="pool">Deck</button><button data-do="reroll"${p.budget < M.REROLL_COST ? ' disabled' : ''}>New draw for ${M.REROLL_COST}</button></h2>
      <div class="draw">${p.draw.map((id, i) => id ? tile(id, { cost: true, selected: sel('draw', i), disabled: CARDS[id].cost > p.budget, attrs: attrs('draw', i) }) : '<div class="slot sold"></div>').join('')}</div></section>
    <section><h2>Your table</h2><div class="row mine">${slots}</div></section>
    <section><h2>Hand <small>${p.hand.length} of ${M.HAND_MAX}</small></h2>
      <div class="row hand">${p.hand.map((id, i) => tile(id, { small: true, selected: sel('hand', i), attrs: attrs('hand', i) })).join('') || '<p class="empty">Cards you buy land here.</p>'}</div></section>
    <footer class="dock">${at ? `<div class="info">${details(at, p.table, did)}</div>` : ''}
      <div class="dockrow">${action || '<span class="hint">Tap a card to see what it does</span>'}
      <button class="go fightgo" data-do="fight"${p.table.some(Boolean) ? '' : ' disabled'}>Fight</button></div></footer></div>`;
}

/** What is left in the deck, to weigh up a new draw. Never reveals the order. */
function pool() {
  const p = save.match!.players[0];
  const { possible, later } = M.nextDraw(p);
  const count = (cards: (CardId | null)[]) => [...new Set(cards.filter((c) => c !== null))]
    .map((id) => ({ id, count: cards.filter((c) => c === id).length, chance: 0 }));
  const inPlay = count([...p.table, ...p.hand]);
  const percent = (x: number) => (x === 1 ? 'Certain' : x > 0.99 ? '99%' : `${Math.max(1, Math.round(x * 100))}%`);
  const group = (title: string, note: string, cards: M.PoolEntry[], odds = false) => cards.length ? `<section><h3>${title}</h3><p>${note}</p>
    <div class="poolgrid">${cards.map((c) => `<div>${tile(c.id, { small: true, attrs: `data-look="${c.id}"`, label: ` ${c.count} here.${odds ? ` ${percent(c.chance)} chance.` : ''}` })}${c.count > 1 ? `<span class="many">×${c.count}</span>` : ''}${odds ? `<b>${percent(c.chance)}</b>` : ''}</div>`).join('')}</div></section>` : '';
  const d = document.createElement('dialog');
  d.className = 'sheet pool';
  d.innerHTML = `<h2 tabindex="-1" autofocus>Your deck</h2>
    ${group('Next draw', p.pile.length < M.DRAW
      ? 'The deck is running out, so everything not in play gets shuffled back in. Chance of seeing each card:'
      : `${M.DRAW} of these ${p.pile.length} cards. Chance of seeing each one:`, possible, true)
      || '<p>Every card you have is in play, so there is nothing left to draw.</p>'}
    ${group('Not yet', 'Already offered, including the cards on offer now. They return when the deck runs out.', later)}
    ${group('In play', 'On your table or in your hand.', inPlay)}
    <div class="poolfoot"><div class="info" hidden></div><div class="dockrow"><button data-close>Close</button>
      <button class="go" data-do="reroll"${p.budget < M.REROLL_COST || !possible.length ? ' disabled' : ''}>New draw for ${M.REROLL_COST}</button></div></div>`;
  d.addEventListener('click', (e) => {
    const t = e.target as HTMLElement, look = t.closest<HTMLElement>('[data-look]');
    if (t === d || t.closest('[data-close]')) d.close();
    if (look) {
      const info = d.querySelector<HTMLElement>('.info')!;
      info.hidden = false;
      info.innerHTML = details(look.dataset.look as CardId, p.table);
    }
  });
  d.addEventListener('close', () => d.remove());
  app.append(d);
  d.showModal();
}

function choose(zone: Zone, i: number) {
  const p = save.match!.players[0];
  if (zone === 'table' && pick?.zone === 'hand') { M.place(p, pick.i, i); pick = null; persist(); return; }
  if (zone === 'table' && pick?.zone === 'table' && pick.i !== i) { M.swapSlots(p, pick.i, i); pick = null; persist(); return; }
  pick = pick?.zone === zone && pick.i === i ? null : { zone, i };
}

// --- Fight and results ------------------------------------------------------

function startFight() {
  const m = save.match!;
  aiTurn(m, 1);
  const record = recordRound(m.round, [m.players[0].table, m.players[1].table]);
  pick = null;
  watch(record, foe().name, (fight) => results(record, fight));
}

function results(record: RoundRecord, fight: Fight) {
  const m = save.match!, w = record.winner;
  const opponent = foe();
  M.score(m, w);
  const end = M.matchResult(m);
  // A match started before past games existed has no record yet.
  (save.game ??= newGame()).rounds.push(record);
  if (end === null) M.nextRound(m);
  else {
    if (end === 0) save.beaten = [...new Set([...save.beaten, `${opponent.id}:${save.level}`])];
    save.history = archive(save.history, save.game, end);
    save.match = save.game = null;
  }
  persist();
  const title = end === 0 ? 'You won the match' : end === 1 ? 'You lost the match' : end === 'draw' ? 'The match is a draw'
    : w === 0 ? 'You won the round' : w === 1 ? 'You lost the round' : 'An exact tie';
  const show = (f: Fight) => {
    const el = sheet(title, `${m.wins[0]}–${m.wins[1]}, first to ${M.WINS_NEEDED}. ${verdict(f)}`, f,
      `<button data-watch>Watch again</button>${end === null ? '<button class="go" data-do="next">Next round</button>'
        : `<button data-do="to-deck">${opponent.id === SHARED ? 'Home' : 'Change deck'}</button><button class="go" data-do="${opponent.id === SHARED ? 'draft' : 'opponents'}">${opponent.id === SHARED ? 'New draft' : 'Play again'}</button>`}`);
    el.querySelector('[data-watch]')!.addEventListener('click', () => watch(record, opponent.name, show));
  };
  show(fight);
}

/** How the fight ended, including why someone won when both fell. */
function verdict(f: Fight): string {
  const took = `The fight took ${Math.round(f.time)}s.`, gap = f.sides[0].hp - f.sides[1].hp;
  if (Math.max(f.sides[0].hp, f.sides[1].hp) > 0) return took;
  return `${took} You both fell at once${gap ? `, and ${gap > 0 ? 'you were' : 'they were'} ${Math.abs(gap)} health ahead` : ' with exactly equal health'}.`;
}

/** Result panel over a finished fight: title, one line, damage by source, buttons. */
function sheet(title: string, line: string, fight: Fight, buttons: string): HTMLElement {
  const table = (s: Side) => {
    const rows = Object.entries(fight.sides[s].dealt).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const top = Math.max(1, ...([0, 1] as Side[]).flatMap((x) => Object.values(fight.sides[x].dealt)));
    return `<div><h3>${s === 0 ? 'Your damage' : 'Their damage'}</h3>${rows.map(([k, v]) => `<div class="bar"><i style="--w:${v / top}"></i><span>${k}</span><b>${v}</b></div>`).join('') || '<p>None</p>'}</div>`;
  };
  const el = document.createElement('div');
  el.className = 'over';
  el.innerHTML = `<div class="sheet" role="dialog" aria-label="${title}"><h2>${title}</h2><p>${line}</p>
    <div class="tallies">${table(0)}${table(1)}</div><div class="dockrow">${buttons}</div></div>`;
  app.append(el);
  (el.querySelector<HTMLElement>('.go') ?? el.querySelector('button'))!.focus();
  return el;
}

function help() {
  const d = document.createElement('dialog');
  d.className = 'sheet help';
  d.innerHTML = `<h2 tabindex="-1" autofocus>How to play</h2>
    <ol><li><b>Buy.</b> Each round you draw ${M.DRAW} cards from your deck and get ${M.BUDGET} budget. Up to ${M.CARRY_MAX} unspent budget carries over.</li>
    <li><b>Arrange.</b> Place up to ${M.SLOTS} cards on your table. They stay there between rounds. Helium and xenon act on the cards next to them, so order matters.</li>
    <li><b>Fight.</b> Cards activate by themselves on their cooldowns. First to win ${M.WINS_NEEDED} rounds takes the match.</li></ol>
    <h3>Reactions</h3><p>Every time a card activates it conjures its element into your beaker. As soon as the beaker holds a recipe, it reacts and uses those atoms up. Noble gases never react.</p>
    <h3>Water and sodium</h3><p>Hydrogen and oxygen flood the enemy side, up to level 3, which slows their cards. Sodium or potassium landing on a flooded enemy explodes and uses up all the water. The higher the water, the bigger the blast.</p>
    <h3>Shield, Burn and Poison</h3><p><b>Shield</b> absorbs damage. <b>Burn</b> hurts every second and fades; Shield blocks it and water puts it out. <b>Poison</b> hurts every second, doesn't fade and ignores Shield.</p>
    <p>After ${DECAY_START} seconds both sides decay, so every fight ends. If you both fall at once, whoever has more health left wins the round.</p>
    <h3>Shared deck</h3><p>You and a rival take turns adding cards, ${PICKS_EACH} each, up to ${M.MAX_COPIES} of a kind. Then you both play your own copy of that deck.</p>
    <form method="dialog"><button class="go">Got it</button></form>`;
  document.body.append(d);
  d.addEventListener('close', () => { d.remove(); save.seenHelp = true; persist(); });
  d.showModal();
}

// --- Wiring -----------------------------------------------------------------

function render() {
  onLeaveFight?.(); onLeaveFight = null;
  document.body.classList.remove('lights-off');
  if (screen === 'shop' && !save.match) screen = 'deck';
  const y = scrollY;
  ({ deck: deckScreen, opponent: opponentScreen, shop: shopScreen, history: historyScreen, draft: draftScreen })[screen]();
  scrollTo(0, y);
}

function go(to: typeof screen) { screen = to; pick = null; deckPick = null; render(); scrollTo(0, 0); }

const actions: Record<string, (el: HTMLElement) => void> = {
  help,
  preset: (el) => { save.deck = { ...PRESETS.find((p) => p.id === el.dataset.id)!.deck }; persist(); render(); },
  clear: () => { save.deck = {}; persist(); render(); },
  inspect: (el) => { const id = el.dataset.id as CardId; deckPick = deckPick === id ? null : id; render(); },
  more: (el) => changeDeck(el.dataset.id as CardId, 1),
  less: (el) => changeDeck(el.dataset.id as CardId, -1),
  opponents: () => go('opponent'),
  'to-deck': () => go('deck'),
  history: () => go('history'),
  replay: (el) => { const [key, round] = el.dataset.id!.split('.'); replay(key, Number(round)); },
  level: (el) => { save.level = el.dataset.id as Level; persist(); render(); },
  start: (el) => {
    const rival = PRESETS.find((p) => p.id === el.dataset.id)!;
    startMatch(rival.id, [save.deck, rival.deck]);
  },
  draft: () => (save.draft ? go('draft') : startDraft()),
  redraft: startDraft,
  'draft-pick': () => {
    const d = save.draft!;
    if (!deckPick || !addPick(d, deckPick)) return;
    if (turn(d) === 1) addPick(d, rivalPick(d));
    deckPick = null;
    persist(); render(); scrollTo(0, 0);
  },
  'start-shared': () => {
    const deck = draftDeck(save.draft!);
    save.draft = null;
    startMatch(SHARED, [deck, deck]);
  },
  pick: (el) => { choose(el.dataset.zone as Zone, Number(el.dataset.i)); render(); },
  buy: () => {
    const p = save.match!.players[0];
    // Select the bought card straight away, so the next tap on a slot places it.
    if (pick && M.buy(p, pick.i)) pick = { zone: 'hand', i: p.hand.length - 1 };
    persist(); render();
  },
  recycle: () => { if (pick) M.recycleFromHand(save.match!.players[0], pick.i); pick = null; persist(); render(); },
  pickup: () => { if (pick) M.pickUp(save.match!.players[0], pick.i); pick = null; persist(); render(); },
  reroll: () => { M.reroll(save.match!, 0); pick = null; persist(); render(); },
  pool,
  stats: () => statsDialog(),
  fight: startFight,
  next: () => go('shop'),
  quit: () => { if (confirm('Leave this match? It counts as neither a win nor a loss, but you can still rewatch its rounds.')) {
    save.history = archive(save.history, save.game, 'left');
    save.match = save.game = null; persist(); go('deck');
  } },
};

function changeDeck(id: CardId, by: number) {
  save.deck[id] = Math.max(0, Math.min(M.MAX_COPIES, (save.deck[id] ?? 0) + by));
  if (!save.deck[id]) delete save.deck[id];
  deckPick = id;
  persist(); render();
}

app.addEventListener('click', (e) => {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-do]');
  if (!el || (el as HTMLButtonElement).disabled) return;
  const again = `[data-do="${el.dataset.do}"]${el.dataset.id ? `[data-id="${el.dataset.id}"]` : ''}${el.dataset.zone ? `[data-zone="${el.dataset.zone}"][data-i="${el.dataset.i}"]` : ''}`;
  actions[el.dataset.do!]?.(el);
  // Screens are redrawn on each change, so put keyboard focus back where it was.
  if (!app.contains(document.activeElement)) app.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
});

render();
if (!save.seenHelp) help();
if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
