import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import { aiTurn } from './game/ai.ts';
import { CARD_IDS, CARDS, type CardId } from './game/cards.ts';
import { PRESETS } from './game/decks.ts';
import { canFlood, draftDeck, explodes, fits, newDraft, offerCards, pick as addPick, pickedBy, PICKS_EACH, rivalPick, turn, type Draft } from './game/draft.ts';
import { DECAY_START, Fight, type Side } from './game/fight.ts';
import { archive, recordRound, replayFight, stillAccurate, tally, type GameRecord, type RoundRecord } from './game/history.ts';
import { INTRO_CARD, INTRO_SLOT, introFight, introTable } from './game/intro.ts';
import * as M from './game/match.ts';
import { playFight } from './ui/fight-view.ts';
import type { State } from './net/protocol.ts';
import { Pool } from './net/relay.ts';
import { DEFAULT_RELAYS, readInvite, Rooms, type Invite } from './net/rooms.ts';
import { Trail } from './ui/navigation.ts';
import { breakdown, cardLine, headline } from './ui/stats.ts';
import { atom, colorOf, details, LOGO, tile } from './ui/tile.ts';

type Zone = 'draw' | 'hand' | 'table' | 'foe';
type Level = 'easy' | 'normal';
type Theme = 'auto' | 'light' | 'dark';
interface Save { deck: M.Deck; match: M.Match | null; foe: string; level: Level; speed: number; beaten: string[]; seenHelp: boolean; game: GameRecord | null; history: GameRecord[]; draft: Draft | null; name: string; introDone: boolean; theme: Theme }

const KEY = 'elements-v1';
const fresh: Save = { deck: { ...PRESETS[0].deck }, match: null, foe: 'steel', level: 'easy', speed: 1, beaten: [], seenHelp: false, game: null, history: [], draft: null, name: '', introDone: false, theme: 'auto' };
let save: Save = fresh;
try { save = { ...fresh, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { /* unreadable save: start over */ }
// Drafts saved before there were offers.
if (save.draft && !save.draft.offer) save.draft.offer = turn(save.draft) === null ? [] : offerCards(save.draft.rng, save.draft.picks);
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(save)); } catch { /* private mode: play without saving */ } };

/** index.html does the same before the first paint, so the page never flashes in the wrong colours. */
const prefersDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = save.theme === 'dark' || (save.theme === 'auto' && prefersDark.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector<HTMLMetaElement>('meta[name=theme-color]')!.content = dark ? '#0f1a20' : '#e6ece8';
}
prefersDark.addEventListener('change', applyTheme);
applyTheme();

const app = document.getElementById('app')!;
/** Names come from other players, so they must never be used as HTML as they are. */
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let connected = 0, relayCount = 0;
const relays = new Pool((open, total) => {
  connected = open; relayCount = total;
  const el = document.querySelector('.net');
  if (el) el.textContent = netLine();
});
const netLine = () => (!relayCount ? '' : connected ? `Connected to ${connected} of ${relayCount} relays` : 'Not connected. Moves are sent when you are back online.');
/** Other relays can be set for testing. They travel along in invites. */
const ownRelays = localStorage.getItem('reactions:relays')?.split(',') ?? DEFAULT_RELAYS;
const rooms = new Rooms(localStorage, relays, ownRelays);
/** The easy opponent gets this much less budget per round. */
const EASY_INCOME = M.BUDGET - 2;

type Screen = 'home' | 'invite' | 'join' | 'room' | 'menu' | 'deck' | 'opponent' | 'shop' | 'history' | 'draft' | 'intro';
let screen: Screen = 'home';
/** The match with a friend being looked at, on the 'room' screen. */
let roomId: string | null = null;
let invite: Invite | null = null;
let notice = '';
let deckPick: CardId | null = null;
let pick: { zone: Zone; i: number } | null = null;
let onLeaveFight: (() => void) | null = null;
/** Whether the fight on screen counts and hasn't finished yet. */
let mustFinish = false;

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
    <header class="top"><button class="plain" data-do="menu">Back to menu</button></header>
    <h2>Practice with your own deck</h2>
    <p class="lead">Build a deck of ${M.DECK_MIN} to ${M.DECK_MAX} cards, up to ${M.MAX_COPIES} of each. A small deck finds its combos sooner. A big one never runs out of options.</p>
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

interface DraftView { picks: CardId[]; offer: CardId[] | null; mine: (i: number) => boolean; myTurn: boolean; done: boolean; foe: string; head: string; lead: string; top: string; extra?: string; dock?: string }

/** Why a card might be a good pick, given what is already in. */
function hint(id: CardId, picks: CardId[]): string {
  const { complete, partial } = fits(id, picks);
  if (explodes(id) && canFlood(picks)) return 'Explodes on the water this deck can make';
  const names = (needs: M.Deck) => Object.keys(needs).filter((k) => k !== id).map((k) => CARDS[k as CardId].name.toLowerCase()).join(' and ');
  if (complete.length) return `Makes ${complete[0].name} with the ${names(complete[0].needs)} already in`;
  if (partial.length) return `One step closer to ${partial[0].name}`;
  return '';
}

function draftView(v: DraftView) {
  const deck: M.Deck = {};
  for (const id of v.picks) deck[id] = (deck[id] ?? 0) + 1;
  const last = v.picks.length - 1;
  const row = (mine: boolean, name: string) => {
    const cards = v.picks.map((id, i) => ({ id, i })).filter((x) => v.mine(x.i) === mine);
    return `<div class="picks"><span>${name}</span>${Array.from({ length: PICKS_EACH }, (_, k) => cards[k]
      ? `<i class="${cards[k].i === last ? 'new' : ''}">${atom(cards[k].id)}</i>` : '<i></i>').join('')}</div>`;
  };
  const full = deckPick && (deck[deckPick] ?? 0) >= M.MAX_COPIES;
  const dock = v.dock ?? (!v.myTurn ? `<span class="hint">Waiting for ${v.foe} to pick</span>`
    : v.offer && !v.offer.includes(deckPick!) ? '<span class="hint">Choose one of the three cards</span>'
    : deckPick ? `<span></span><button class="go" data-do="draft-pick"${full ? ' disabled' : ''}>${full ? `Already ${M.MAX_COPIES} in` : `Add ${CARDS[deckPick].name}`}</button>`
      : '<span class="hint">Tap a card to see what it does</span>');
  const entries = (ids: CardId[]) => `<div class="collection">${ids.map((id) => {
    const n = deck[id] ?? 0;
    return `<div class="entry${n ? '' : ' none'}">${tile(id, { cost: true, selected: deckPick === id, attrs: `data-do="inspect" data-id="${id}"`, label: ` ${n} in the shared deck.` })}
      <div class="count">${n} of ${M.MAX_COPIES}</div></div>`;
  }).join('')}</div>`;
  const choices = v.offer && v.myTurn ? `<div class="choices">${v.offer.map((id) => {
    const why = hint(id, v.picks), n = deck[id] ?? 0;
    return `<div class="choice${deckPick === id ? ' chosen' : ''}" data-do="inspect" data-id="${id}">${tile(id, { cost: true, selected: deckPick === id, attrs: `data-do="inspect" data-id="${id}"` })}
      <div><b>${CARDS[id].name}</b><p>${CARDS[id].text}</p>${why ? `<p class="why">${why}</p>` : ''}${n ? `<p class="count">${n} of ${M.MAX_COPIES} already in</p>` : ''}</div></div>`;
  }).join('')}</div>` : '';
  // Matches from before there were offers choose from every card.
  const cards = !v.offer ? entries(CARD_IDS)
    : choices + (v.picks.length ? `<h2>The deck so far</h2>${entries(CARD_IDS.filter((id) => deck[id]))}` : '');
  app.innerHTML = `<div class="page draft">
    <header class="top">${v.top}</header>
    <h2>${v.head}</h2>
    <p class="lead" aria-live="polite">${v.lead}</p>
    <div class="pickrows">${row(true, 'You')}${row(false, v.foe)}</div>
    ${v.extra ?? ''}
    ${cards}
    <footer class="dock">${deckPick ? `<div class="info">${details(deckPick, v.picks)}</div>` : ''}
      <div class="dockrow">${dock}</div></footer></div>`;
}

const DRAFT_TIP = 'Whatever you add, they get too, so pick cards you can use better.';

function draftScreen() {
  const d = save.draft!, done = turn(d) === null;
  const theirs = d.picks.filter((_, i) => pickedBy(d, i) === 1).at(-1);
  const said = theirs ? `The rival added ${CARDS[theirs].name}.` : d.first === 0 ? 'You go first.' : '';
  draftView({
    picks: d.picks, offer: d.offer, mine: (i) => pickedBy(d, i) === 0, myTurn: !done, done, foe: 'Rival',
    head: done ? 'Your shared deck' : `Your pick, ${d.picks.filter((_, i) => pickedBy(d, i) === 0).length + 1} of ${PICKS_EACH}`,
    lead: `${said} ${done ? 'You each get your own copy, shuffled separately.' : DRAFT_TIP}`,
    top: `<button class="plain" data-do="menu">Back to menu</button><button class="plain" data-do="redraft"${d.picks.length > 1 ? '' : ' disabled'}>Start over</button>`,
    extra: levelToggle(),
    dock: done ? '<span class="hint">All 20 cards are in</span><button class="go" data-do="start-shared">Start match</button>' : undefined,
  });
}

const seed = () => crypto.getRandomValues(new Int32Array(1))[0];

function startDraft() {
  save.draft = newDraft(seed());
  if (turn(save.draft) === 1) addPick(save.draft, rivalPick(save.draft));
  persist(); go('draft');
}

function startMatch(foeId: string, decks: [M.Deck, M.Deck]) {
  save.history = archive(save.history, save.game, 'left');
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
const foeOf = (g: GameRecord) => (g.friend ? esc(g.friend) : foeNamed(g.foe).name);
const roundButtons = (rounds: RoundRecord[], key: string) => rounds.map((r, i) => {
  const res = r.winner === 0 ? 'won' : r.winner === 1 ? 'lost' : 'tied';
  return `<button class="${res}" data-do="replay" data-id="${key}.${i}" aria-label="Watch round ${r.round}, ${res}">Round ${r.round}<small>${res}</small></button>`;
}).join('');

function historyScreen() {
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const outcome = (g: GameRecord) => ({ 0: 'Won', 1: 'Lost', draw: 'Draw', left: 'Left' })[g.result ?? 'left'];
  app.innerHTML = `<div class="page">
    <header class="top"><button class="plain" data-do="menu">Back to menu</button></header>
    <h2>Past games</h2>
    ${save.history.length ? '' : '<p class="lead">No games yet. Matches you play are kept here so you can watch every round again.</p>'}
    <div class="games">${save.history.map((g, gi) => {
      const [a, b] = tally(g);
      return `<section class="game"><h3>${outcome(g)} ${a}–${b} <span>vs ${foeOf(g)}${g.friend ? '' : `, ${g.level === 'easy' ? 'Easy' : 'Normal'}${g.foe === SHARED ? ', shared deck' : ''}`}</span></h3>
        <time>${date.format(g.started)}</time>
        <div class="rounds">${roundButtons(g.rounds, `${gi}`)}</div></section>`;
    }).join('')}</div></div>`;
}

/** Plays a recorded round, then hands over to `done`. */
function watch(r: RoundRecord, name: string, done: (fight: Fight) => void, counts = false) {
  const fight = replayFight(r);
  document.body.classList.add('lights-off');
  onLeaveFight?.();
  let live = true;
  onLeaveFight = () => { live = false; mustFinish = false; };
  mustFinish = counts;
  playFight(app, fight, name, r.round, save.speed, (s) => { save.speed = s; persist(); }, () => { if (live) { mustFinish = false; done(fight); } });
}

function replay(key: string, ri: number) {
  const live = key === 'live';
  const rounds = live ? table()?.rounds : save.history[Number(key)]?.rounds, r = rounds?.[ri];
  if (!rounds || !r) return;
  watch(r, live ? table()!.foe : foeOf(save.history[Number(key)]), (fight) => {
    const next = rounds[ri + 1];
    sheet(`Round ${r.round}: ${r.winner === 0 ? 'you won' : r.winner === 1 ? 'you lost' : 'an exact tie'}`,
      stillAccurate(r) ? verdict(fight) : 'The cards or rules have changed since this game, so the replay no longer matches how it was played.',
      fight, `<button data-do="${live ? 'next' : 'history'}">${live ? 'Back to match' : 'Past games'}</button><button data-do="replay" data-id="${key}.${ri}">Replay</button>
        ${next ? `<button class="go" data-do="replay" data-id="${key}.${ri + 1}">Round ${next.round}</button>` : ''}`);
  });
}

// --- Shop -------------------------------------------------------------------

/** What the shop needs to know, for a match against the computer or a friend. */
interface Table { player: M.Player; round: number; wins: [number, number]; foe: string; rounds: RoundRecord[]; act: (op: M.Op) => boolean }

function table(): Table | null {
  if (screen === 'room' && roomId) {
    const s = rooms.state(roomId), id = roomId;
    if (!s?.player) return null;
    return { player: s.player, round: s.round, wins: s.wins, foe: esc(s.foe!.name), rounds: s.results, act: (op) => rooms.act(id, op) };
  }
  const m = save.match;
  if (!m) return null;
  return {
    player: m.players[0], round: m.round, wins: m.wins, foe: foe().name, rounds: save.game?.rounds ?? [],
    act: (op) => { const ok = M.applyOp(m.players[0], m.rng, op); persist(); return ok; },
  };
}

/** The last fight of this match, run again to get its stats. */
let lastFight: { of: RoundRecord; fight: Fight } | null = null;
function lastRound(): { record: RoundRecord; fight: Fight } | null {
  const record = table()?.rounds.at(-1);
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
      `<button data-side="${s}" aria-pressed="${s === side}">${s === 0 ? 'You' : table()!.foe}</button>`).join('')}</div>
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

/** Where the card details were open last time, so they only slide in when they appear. */
let boxAt = '';
/** Details beside a block in the element's colour. Always the same size, so it is as easy to spot for every card. */
function infoBox(id: CardId, owned: (CardId | null)[], did: string, slide: string, close = '') {
  return `<div class="info framed ${slide}" style="--c:${colorOf(id)}"><div class="mark" aria-hidden="true"><small>${CARDS[id].number}</small>${id}</div>
    <div class="body">${close}${details(id, owned, did)}</div></div>`;
}

function shopScreen() {
  const m = table()!, p = m.player;
  const online = screen === 'room', sealed = online && rooms.state(roomId!)!.phase === 'sealed';
  const seen = m.rounds.at(-1)?.tables[1] ?? [];
  const at = pick && ({ draw: p.draw, hand: p.hand, table: p.table, foe: seen }[pick.zone][pick.i] ?? null);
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
  const scouted = seen.some(Boolean);

  let action = '';
  if (pick?.zone === 'draw') {
    const id = at!, ok = M.canBuy(p, pick.i);
    action = `<button class="go" data-do="buy"${ok ? '' : ' disabled'}>${p.hand.length >= M.HAND_MAX ? 'Hand is full' : CARDS[id].cost > p.budget ? `Costs ${CARDS[id].cost}` : `Buy for ${CARDS[id].cost}`}</button>`;
  } else if (pick?.zone === 'hand') {
    action = `<span class="hint">${p.table.includes(null) ? 'Tap a slot to place it' : 'Tap a card on your table to swap it in'}</span><button data-do="recycle">Return to deck${M.refund(at!) ? ` for ${M.refund(at!)}` : ''}</button>`;
  } else if (pick?.zone === 'table') {
    action = `<span class="hint">Tap another slot to swap</span><button data-do="pickup"${p.hand.length >= M.HAND_MAX ? ' disabled' : ''}>Take back to hand</button>`;
  }

  // Details stay clear of the cards being handled: above them for your own, below for the opponent's.
  const above = at && pick!.zone !== 'foe';
  const where = !at ? '' : above ? 'top' : 'bottom', slide = where !== boxAt ? `from-${where}` : '';
  boxAt = where;
  app.innerHTML = `<div class="page shop">
    <div class="peek">${above ? infoBox(at, p.table, did, slide, '<button class="plain" data-do="unpick" aria-label="Close card details">Close</button>') : ''}</div>
    <div class="overview"><header class="top"><div><b>Round ${m.round}</b> vs ${m.foe}</div><div class="score" aria-label="You ${m.wins[0]}, opponent ${m.wins[1]}, first to ${M.WINS_NEEDED}">
      ${m.wins[0]}<small>–</small>${m.wins[1]}</div><button class="plain" data-do="${online ? 'home' : 'quit'}">${online ? 'Home' : 'Leave'}</button></header>
    ${online ? alerts(rooms.state(roomId!)!) : ''}
    ${sealed ? `<p class="waiting"><b>Your table is locked in.</b> The fight starts when ${m.foe} is ready. You can close the app and come back later.</p>` : ''}
    ${m.rounds.length ? `<section><h2>Rewatch</h2><div class="rounds strip">${roundButtons(m.rounds, 'live')}</div>
      <button class="best" data-do="stats"><span>${headline(last!.fight.stats[0])}</span><u>Round stats</u></button></section>` : ''}
    <section><h2>${scouted ? 'Their table last round' : 'Their table'}</h2>
      ${scouted ? `<div class="row">${seen.map((id, i) => id ? tile(id, { small: true, selected: sel('foe', i), attrs: attrs('foe', i) }) : '<div class="slot"></div>').join('')}</div>`
        : '<p class="empty">You see it after the first fight.</p>'}</section></div>
    ${sealed ? '' : `<section class="market"><h2><span class="budget"><b>${p.budget}</b> to spend</span>
      <button data-do="pool">Deck</button><button data-do="reroll"${p.budget < M.REROLL_COST ? ' disabled' : ''}>New draw for ${M.REROLL_COST}</button></h2>
      <div class="draw">${p.draw.map((id, i) => id ? tile(id, { cost: true, selected: sel('draw', i), disabled: CARDS[id].cost > p.budget, attrs: attrs('draw', i) }) : '<div class="slot sold"></div>').join('')}</div></section>`}
    <section class="own"><h2>Your table</h2><div class="row mine">${slots}</div></section>
    <section><h2>Hand <small>${p.hand.length} of ${M.HAND_MAX}</small></h2>
      <div class="row hand">${p.hand.map((id, i) => tile(id, { small: true, selected: sel('hand', i), attrs: attrs('hand', i) })).join('') || '<p class="empty">Cards you buy when your table is full land here.</p>'}</div></section>
    ${online ? '<button class="plain small" data-do="leave-room">Give up this match</button>' : ''}
    <footer class="dock">${at && !above ? infoBox(at, p.table, did, slide) : ''}
      <div class="dockrow">${action || '<span class="hint">Tap a card to see what it does</span>'}
      ${sealed ? '' : `<button class="go fightgo" data-do="${online ? 'lock' : 'fight'}"${p.table.some(Boolean) ? '' : ' disabled'}>${online ? 'Lock in' : 'Fight'}</button>`}</div></footer></div>`;
  if (sealed) app.querySelectorAll('.dockrow button').forEach((b) => b.remove());
}

/** If the page is scrolled so far that the details cover the cards in use, scroll back just enough. */
function uncover() {
  const box = app.querySelector('.peek .info'), cards = app.querySelector(pick?.zone === 'draw' ? '.market' : '.own');
  if (!box || !cards) return;
  const hidden = box.getBoundingClientRect().bottom + 8 - cards.getBoundingClientRect().top;
  if (hidden > 0) scrollBy(0, -hidden);
}

/** What is left in the deck, to weigh up a new draw. Never reveals the order. */
function pool() {
  const p = table()!.player;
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
  const t = table()!, locked = screen === 'room' && rooms.state(roomId!)!.phase !== 'shop';
  if (!locked && zone === 'table' && pick?.zone === 'hand') { t.act(['place', pick.i, i]); pick = null; return; }
  if (!locked && zone === 'table' && pick?.zone === 'table' && pick.i !== i) { t.act(['swap', pick.i, i]); pick = null; return; }
  pick = pick?.zone === zone && pick.i === i ? null : { zone, i };
}

// --- Fight and results ------------------------------------------------------

function startFight() {
  const m = save.match!;
  aiTurn(m, 1);
  const record = recordRound(m.round, [m.players[0].table, m.players[1].table]);
  pick = null;
  watch(record, foe().name, (fight) => results(record, fight), true);
}

/** The deck of the shared deck match that just ended, for playing it again. */
let lastShared: M.Deck | null = null;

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
    // Every card is always somewhere, so together they are the deck.
    const p = m.players[0];
    if (opponent.id === SHARED) lastShared = M.tableCounts([...p.pile, ...p.discard, ...p.draw, ...p.hand, ...p.table]);
    save.match = save.game = null;
  }
  persist();
  const title = end === 0 ? 'You won the match' : end === 1 ? 'You lost the match' : end === 'draw' ? 'The match is a draw'
    : w === 0 ? 'You won the round' : w === 1 ? 'You lost the round' : 'An exact tie';
  const show = (f: Fight) => {
    const el = sheet(title, `${m.wins[0]}–${m.wins[1]}, first to ${M.WINS_NEEDED}. ${verdict(f)}`, f,
      `<button data-watch>Watch again</button>${end === null ? '<button class="go" data-do="next">Next round</button>'
        : `<button data-do="${opponent.id === SHARED ? 'menu' : 'to-deck'}">${opponent.id === SHARED ? 'Menu' : 'Change deck'}</button><button class="go" data-do="${opponent.id === SHARED ? 'draft' : 'opponents'}">${opponent.id === SHARED ? 'New draft' : 'Play again'}</button>${opponent.id === SHARED ? '<button data-do="same-deck">Same deck again</button>' : ''}`}`);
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

// --- Playing a friend ---------------------------------------------------------

const alerts = (s: State) => {
  const who = esc(s.foe?.name ?? 'The other player');
  return (s.cheats.length ? `<div class="alert"><b>${who} may have cheated</b><ul>${s.cheats.map((c) => `<li>${c}</li>`).join('')}</ul></div>` : '')
    + (s.mixedRules ? `<div class="alert mild"><b>Different versions</b><p>You and ${who} have played with different versions of the game, so you might not see the same results. Both of you should close the app and open it again.</p></div>` : '');
};

/** Whether it's up to me, and what to say in the list of games. Never gives away an unwatched result. */
function status(id: string): { mine: boolean; text: string } {
  const room = rooms.get(id)!, s = rooms.state(id)!, who = esc(s.foe?.name ?? '');
  if (s.results.length > room.watched) return { mine: true, text: `Round ${room.watched + 1} is ready to watch` };
  if (s.rematch && !s.rematch.mine && !rooms.get(s.rematch.id)) return { mine: true, text: `${who} wants a rematch` };
  switch (s.phase) {
    case 'waiting': return room.rival ? { mine: false, text: `Waiting for ${esc(room.rival)} to accept the rematch` } : { mine: false, text: 'Waiting for someone to use your invite' };
    case 'taken': return { mine: false, text: 'Someone else took the seat' };
    case 'draft': return s.myTurn ? { mine: true, text: `Your pick, card ${s.picks.length + 1} of ${PICKS_EACH * 2}` } : { mine: false, text: `Waiting for ${who} to pick` };
    case 'seating': return { mine: false, text: `Waiting for ${who} to open the game` };
    case 'shop': return { mine: true, text: `Round ${s.round}: your turn to buy` };
    case 'sealed': return { mine: false, text: `Round ${s.round}: waiting for ${who}` };
    case 'over': return { mine: false, text: `${s.result === 0 ? 'You won' : s.result === 1 ? 'You lost' : 'A draw,'} ${s.wins[0]}–${s.wins[1]}` };
    case 'left': return { mine: false, text: s.leftByMe ? 'You gave up' : `${who} gave up` };
  }
}

function homeScreen() {
  const games = rooms.list.map((room) => ({ room, s: rooms.state(room.id)!, at: status(room.id) })).sort((a, b) => Number(b.at.mine) - Number(a.at.mine));
  app.innerHTML = `<div class="page home">
    <header class="top title">${LOGO}<nav><button class="plain" data-do="menu">Menu</button></nav></header>
    <p class="lead">Build a deck together with a friend, one card at a time. Then you both play it, and the better chemist wins.</p>
    <button class="go wide" data-do="new-game">Invite a friend</button>
    ${save.introDone ? '' : '<button class="wide" data-do="intro">First time? See how it works</button>'}
    ${notice ? `<div class="alert mild"><p>${notice}</p></div>` : ''}
    ${games.length ? `<section><h2>Your games</h2><div class="games-list">${games.map(({ room, s, at }) => `<div class="game-row${at.mine ? ' mine' : ''}">
      <button data-do="open-room" data-id="${room.id}"><b>${s.foe ? esc(s.foe.name) : room.rival ? esc(room.rival) : 'New game'}</b><span>${at.text}</span>${s.cheats.length ? '<em>Possible cheating</em>' : ''}</button>
      ${['over', 'left', 'taken', 'waiting'].includes(s.phase) && !(s.results.length > room.watched) ? `<button class="plain" data-do="forget" data-id="${room.id}" aria-label="Remove this game">Remove</button>` : ''}</div>`).join('')}</div></section>` : ''}
    <section class="paste"><label for="link">Got an invite link?</label><div class="dockrow"><input id="link" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Paste it here" /><button data-do="paste">Join</button></div></section>
    <p class="net">${netLine()}</p></div>`;
  notice = '';
}

const nameField = () => `<label for="name">Your name</label><input id="name" type="text" maxlength="20" autocomplete="nickname" value="${esc(save.name)}" placeholder="What your friend will see" />`;

function inviteScreen() {
  app.innerHTML = `<form class="page narrow" data-form="create"><header class="top"><button type="button" class="plain" data-do="home">Back</button></header>
    <h2>Invite a friend</h2>${nameField()}
    <p class="lead">You get a private link to send. Take turns whenever it suits you, there is no clock.</p>
    <button class="go wide">Create invite</button></form>`;
  app.querySelector('input')!.focus();
}

function joinScreen() {
  app.innerHTML = `<form class="page narrow" data-form="join"><header class="top"><button type="button" class="plain" data-do="home">Not now</button></header>
    <h2>${esc(invite!.name)} invited you to a game</h2>${nameField()}
    <p class="lead">You build a deck together, one card each in turn, then both play it. Take your turns whenever it suits you.</p>
    <button class="go wide">Join the game</button>
    ${save.introDone ? '' : '<button type="button" class="wide" data-do="intro">First time? See how it works</button>'}
    <p class="lead">The game is saved in this browser, so come back here for your next turn.</p></form>`;
  app.querySelector('input')!.focus();
}

function openInvite(text: string, swap = false): boolean {
  const found = readInvite(text);
  if (!found) return false;
  invite = found;
  if (rooms.get(found.id)) { roomId = found.id; go('room', swap); } else go('join', swap);
  return true;
}

function submit(form: string) {
  save.name = app.querySelector<HTMLInputElement>('#name')!.value.trim();
  if (!save.name) { app.querySelector<HTMLInputElement>('#name')!.focus(); return; }
  persist();
  try {
    roomId = (form === 'create' ? rooms.create(save.name) : rooms.join(invite!, save.name)).id;
    go('room');
  } catch { alert('This browser is not allowing the game to save, so it can\'t keep a match. Private browsing is a common cause.'); }
}

function roomScreen() {
  const id = roomId!, room = rooms.get(id), s = room && rooms.state(id);
  if (!room || !s) return;
  const who = esc(s.foe?.name ?? ''), at = status(id);
  const page = (title: string, body: string) => {
    app.innerHTML = `<div class="page narrow"><header class="top"><button class="plain" data-do="home">Home</button></header>${alerts(s)}<h2>${title}</h2>${body}<p class="net">${netLine()}</p></div>`;
  };
  if (s.results.length > room.watched) {
    const n = room.watched + 1;
    return page(`Round ${n} against ${who}`, `<p class="lead">You are both locked in. Time to see what happens.</p><button class="go wide" data-do="watch-next">Watch round ${n}</button>`);
  }
  if (s.phase === 'draft') {
    const theirs = s.picks.filter((_, i) => (i % 2 === 0) === s.hosting).at(-1), mine = s.picks.length - s.picks.filter((_, i) => (i % 2 === 0) === s.hosting).length;
    return draftView({
      picks: s.picks, offer: s.offer, mine: (i) => (i % 2 === 0) !== s.hosting, myTurn: s.myTurn, done: false, foe: who,
      head: s.myTurn ? `Your pick, ${mine + 1} of ${PICKS_EACH}` : `Waiting for ${who}`,
      lead: `${theirs ? `${who} added ${CARDS[theirs].name}.` : s.hosting ? `${who} picks first.` : 'You pick first.'} ${s.myTurn ? DRAFT_TIP : 'You can close the app and come back later.'}`,
      top: '<button class="plain" data-do="home">Home</button><button class="plain" data-do="leave-room">Give up</button>', extra: alerts(s),
    });
  }
  if (s.phase === 'shop' || s.phase === 'sealed') return shopScreen();
  if (s.phase === 'waiting' && room.rival) {
    return page(`You asked ${esc(room.rival)} for a rematch`, `<p class="lead">${room.deck ? 'You will both play the same deck as last time.' : 'You will draft a new deck together.'} They see your request the next time they open the game. You can close the app while you wait.</p>`);
  }
  if (s.phase === 'waiting') {
    return page('Send this invite to a friend', `<button class="go wide" data-do="share">Share invite link</button>
      <div class="dockrow"><button data-do="copy">Copy link</button><button data-do="qr" aria-expanded="false">Show QR code</button></div><div class="qr" hidden></div>
      <p class="lead">Only people with the link can join or see the game, and the first one to open it gets the seat. You can close the app while you wait.</p>`);
  }
  if (s.phase === 'over') {
    const check = s.cheats.length || s.mixedRules ? '' : s.verified ? `Fair play checked: every card ${who} drew and bought adds up.` : `${who}'s draws and purchases will be checked when they next open the game.`;
    return page(s.result === 0 ? `You beat ${who}` : s.result === 1 ? `${who} beat you` : `You and ${who} drew`,
      `<p class="lead">${s.wins[0]}–${s.wins[1]} after ${s.results.length} rounds. ${check}</p><div class="rounds">${roundButtons(s.results, 'live')}</div>${rematchButtons(id, s)}`);
  }
  return page(at.text, `<p class="lead">${s.phase === 'taken' ? 'This invite was already used by someone else. Ask for a new one.' : s.phase === 'seating' ? 'The deck is ready. Come back later to start buying.' : 'This match is finished.'}</p>
    ${s.results.length ? `<div class="rounds">${roundButtons(s.results, 'live')}</div>` : ''}${s.phase === 'left' ? rematchButtons(id, s) : ''}`);
}

/** What to do after a match with a friend. */
function rematchButtons(id: string, s: State): string {
  const r = s.rematch, who = esc(s.foe!.name), other = '<button class="plain" data-do="new-game">Invite someone else</button>';
  if (r && rooms.get(r.id)) return `<button class="go wide" data-do="open-room" data-id="${r.id}">Go to the rematch</button>${other}`;
  if (r && !r.mine) {
    return `<p class="alert mild"><b>${who} wants a rematch</b><br>${r.same ? 'With the same deck, so there is no draft.' : 'With a new draft. You pick first.'}</p>
      <button class="go wide" data-do="accept">Accept rematch</button>${other}`;
  }
  if (!rooms.canRematch(id)) return '<button class="go wide" data-do="new-game">Start a new game</button>';
  return `${s.picks.length === PICKS_EACH * 2 ? '<button class="go wide" data-do="rematch" data-id="same">Rematch with the same deck</button>' : ''}
    <button class="wide" data-do="rematch" data-id="draft">Rematch with a new draft</button>${other}`;
}

function watchNext() {
  const id = roomId!, room = rooms.get(id)!, s = rooms.state(id)!, record = s.results[room.watched];
  const [a, b] = tally({ rounds: s.results.slice(0, room.watched + 1) }), last = s.phase === 'over' && record === s.results.at(-1);
  const show = (f: Fight) => {
    const title = last ? (s.result === 0 ? 'You won the match' : s.result === 1 ? 'You lost the match' : 'The match is a draw')
      : record.winner === 0 ? 'You won the round' : record.winner === 1 ? 'You lost the round' : 'An exact tie';
    const el = sheet(title, `${a}–${b}, first to ${M.WINS_NEEDED}. ${verdict(f)}`, f, '<button data-watch>Watch again</button><button class="go" data-do="next">Continue</button>');
    el.querySelector('[data-watch]')!.addEventListener('click', () => watch(record, esc(s.foe!.name), show));
  };
  watch(record, esc(s.foe!.name), (f) => {
    rooms.update(id, { watched: record.round });
    if (last && !room.archived) {
      save.history = archive(save.history, { started: room.created, foe: 'friend', friend: s.foe!.name, level: 'friend', result: s.result, rounds: s.results }, s.result);
      persist();
      rooms.update(id, { archived: true });
    }
    show(f);
  }, true);
}

// --- The optional introduction ---------------------------------------------------

let introStep: 'start' | 'sodium' | 'ready' | 'done' = 'start';

function introScreen() {
  const placed = introStep === 'ready';
  const row = `<div class="row mine intro-row">${introTable(placed).map((id, i) => (id ? tile(id, { small: true, attrs: 'tabindex="-1"' })
    : i === INTRO_SLOT && introStep === 'sodium' ? '<button class="slot here" data-do="intro-place" aria-label="Place sodium here"></button>' : '<div class="slot"></div>')).join('')}</div>`;
  const page = (title: string, body: string) => {
    app.innerHTML = `<div class="page narrow intro"><header class="top"><button class="plain" data-do="intro-leave">${introStep === 'done' ? 'Back' : 'Skip'}</button></header><h2 aria-live="polite">${title}</h2>${body}</div>`;
  };
  if (introStep === 'start') {
    return page('This is your table', `${row}<p class="lead">Cards play by themselves. Yours make hydrogen and oxygen, which react into <b>water</b> and flood your rival.</p>
      <button class="go wide" data-do="intro-fight">Start the fight</button>`);
  }
  if (introStep === 'sodium') {
    return page('So close! You need something that hates water', `<div class="gift">${tile(INTRO_CARD, { attrs: 'data-do="intro-place"' })}<p><b>Sodium</b> explodes when it lands on water. Tap it to put it on your table.</p></div>${row}`);
  }
  if (introStep === 'ready') {
    return page('Now try that again', `${row}<p class="lead">Same rival, one more card. Wait for the water to rise.</p><button class="go wide" data-do="intro-fight">Fight again</button>`);
  }
  page('That\'s a reaction', `<p class="lead">In a real game you and a friend build one deck together, picking from three cards at a time. Then each round you both buy cards from it, arrange your tables and watch them fight. First to ${M.WINS_NEEDED} rounds wins.</p>
    ${invite ? `<button class="go wide" data-do="intro-leave">Join ${esc(invite.name)}'s game</button>` : '<button class="go wide" data-do="new-game">Invite a friend</button>'}
    <button class="wide" data-do="draft">Practice against the computer</button>`);
}

function introFightNow() {
  const placed = introStep === 'ready';
  watch(introFight(placed), 'Rival', () => {
    introStep = placed ? 'done' : 'sodium';
    if (placed) { save.introDone = true; persist(); }
    go('intro');
  });
}

function menuScreen() {
  const item = (act: string, title: string, text: string) => `<button class="foe" data-do="${act}"><span><b>${title}</b>${text}</span></button>`;
  app.innerHTML = `<div class="page narrow"><header class="top"><button class="plain" data-do="home">Home</button></header>
    <h2>Practice against the computer</h2><div class="foes">
    ${save.match ? item('next', 'Continue your match', `Round ${save.match.round} against ${foe().name}, ${save.match.wins[0]}–${save.match.wins[1]}`) : ''}
    ${item('draft', save.draft ? 'Continue your shared deck draft' : 'Shared deck', `Draft with a computer rival, ${PICKS_EACH} cards each, then both play the same deck.`)}
    ${item('to-deck', 'Your own deck', 'Build any deck you like and take on one of 8 opponents.')}</div>
    <h2>More</h2><div class="foes">${item('intro', 'See how it works', 'Two short fights that show the idea. Takes a minute.')}${item('history', 'Past games', 'Watch any round again.')}${item('help', 'How to play', 'The rules, reactions and effects.')}</div>
    <h2>Appearance</h2><div class="toggle" role="group" aria-label="Appearance">${([['auto', 'Same as device'], ['light', 'Light'], ['dark', 'Dark']] as const)
      .map(([id, name]) => `<button data-do="theme" data-id="${id}" aria-pressed="${save.theme === id}">${name}</button>`).join('')}</div></div>`;
}

function help() {
  const d = document.createElement('dialog');
  d.className = 'sheet help';
  d.innerHTML = `<h2 tabindex="-1" autofocus>How to play</h2>
    <ol><li><b>Buy.</b> Each round you draw ${M.DRAW} cards from your deck and get ${M.BUDGET} budget. Up to ${M.CARRY_MAX} unspent budget carries over.</li>
    <li><b>Arrange.</b> Bought cards go straight to your table, which holds ${M.SLOTS}. Once it is full they go to your hand, and you choose what to swap out. Cards stay between rounds. Helium and xenon act on the cards next to them, so order matters.</li>
    <li><b>Fight.</b> Cards activate by themselves on their cooldowns. First to win ${M.WINS_NEEDED} rounds takes the match.</li></ol>
    <h3>Reactions</h3><p>Every time a card activates it conjures its element into your beaker. As soon as the beaker holds a recipe, it reacts and uses those atoms up. Noble gases never react.</p>
    <h3>Water and sodium</h3><p>Hydrogen and oxygen flood the enemy side, up to level 3, which slows their cards. Sodium or potassium landing on a flooded enemy explodes and uses up all the water. The higher the water, the bigger the blast.</p>
    <h3>Shield, Burn and Poison</h3><p><b>Shield</b> absorbs damage. <b>Burn</b> hurts every second and fades; Shield blocks it and water puts it out. <b>Poison</b> hurts every second, doesn't fade and ignores Shield.</p>
    <p>After ${DECAY_START} seconds both sides decay, so every fight ends. If you both fall at once, whoever has more health left wins the round.</p>
    <h3>Shared deck</h3><p>You and a friend take turns adding cards, ${PICKS_EACH} each, choosing from three at a time, up to ${M.MAX_COPIES} of a kind. Then you both play your own copy of that deck.</p>
    <h3>Playing a friend</h3><p>Take your turns whenever you like. Tables stay secret until you have both locked in. Matches are encrypted, so only the two of you can read them. At the end each app checks the other player's draws and purchases, and tells you if something doesn't add up.</p>
    <form method="dialog"><button class="go">Got it</button></form>`;
  document.body.append(d);
  d.addEventListener('close', () => { d.remove(); save.seenHelp = true; persist(); });
  d.showModal();
}

// --- Wiring -----------------------------------------------------------------

function render() {
  onLeaveFight?.(); onLeaveFight = null;
  document.body.classList.remove('lights-off');
  // A step back can lead to something that is over by now.
  if ((screen === 'shop' && !save.match) || (screen === 'draft' && !save.draft)) return go('menu');
  if ((screen === 'join' && !invite) || (screen === 'room' && !(roomId && rooms.get(roomId)))) return go('home');
  if (screen !== 'room') roomId = null;
  const y = scrollY;
  ({ home: homeScreen, invite: inviteScreen, join: joinScreen, room: roomScreen, menu: menuScreen, deck: deckScreen, opponent: opponentScreen, shop: shopScreen, history: historyScreen, draft: draftScreen, intro: introScreen })[screen]();
  scrollTo(0, y);
}

function go(to: Screen, swap = false) {
  const place = { screen: to, ...(to === 'room' && { room: roomId! }) };
  if (swap) trail.swap(place); else trail.go(place);
  show(to);
}
function show(to: Screen) { screen = to; pick = null; deckPick = null; render(); scrollTo(0, 0); }

/** For the back button: closes a dialog, fight or card details first, if there is one. */
function closeTop(): boolean {
  const dialog = document.querySelector('dialog');
  if (dialog) dialog.close();
  // Leaving a fight that counts would be a way out of losing it, so go to the result instead.
  else if (mustFinish) app.querySelector<HTMLElement>('[data-skip]')!.click();
  else if (document.body.classList.contains('lights-off')) render();
  else if (pick || deckPick) { pick = deckPick = null; render(); }
  else return false;
  return true;
}

const trail = new Trail<Screen>('home', (to) => { roomId = to.room ?? null; show(to.screen); }, closeTop);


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
    if (screen === 'room') {
      const card = deckPick;
      deckPick = null;
      if (card) rooms.pick(roomId!, card);
      render(); scrollTo(0, 0);
      return;
    }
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
  pick: (el) => { choose(el.dataset.zone as Zone, Number(el.dataset.i)); render(); uncover(); },
  theme: (el) => { save.theme = el.dataset.id as Theme; persist(); applyTheme(); render(); },
  unpick: () => { pick = null; render(); },
  buy: () => {
    const t = table()!;
    if (!pick || !t.act(['buy', pick.i])) return;
    const { hand, table: slots } = table()!.player;
    const slot = slots.indexOf(null);
    if (slot >= 0) {
      t.act(['place', hand.length - 1, slot]);
      pick = null;
      render();
      app.querySelectorAll('.mine > *')[slot].classList.add('landed');
    } else {
      // No room: keep it in hand, selected, so tapping a card on the table swaps it in.
      pick = { zone: 'hand', i: hand.length - 1 };
      render(); uncover();
    }
  },
  recycle: () => { if (pick) table()!.act(['recycle', pick.i]); pick = null; render(); },
  pickup: () => { if (pick) table()!.act(['pickup', pick.i]); pick = null; render(); },
  reroll: () => { table()!.act(['reroll']); pick = null; render(); },
  pool,
  stats: () => statsDialog(),
  fight: startFight,
  next: () => go(roomId ? 'room' : 'shop'),
  intro: () => {
    // Keep a name typed on the join page, and only lead back to an invite if that's where this started.
    const name = app.querySelector<HTMLInputElement>('#name')?.value.trim();
    if (name) { save.name = name; persist(); }
    if (screen !== 'join') invite = null;
    introStep = 'start';
    go('intro');
  },
  'intro-fight': introFightNow,
  'intro-place': () => { introStep = 'ready'; render(); app.querySelectorAll('.intro-row > *')[INTRO_SLOT].classList.add('landed'); },
  'intro-leave': () => go(invite ? 'join' : 'home'),
  home: () => go('home'),
  menu: () => go('menu'),
  'new-game': () => go('invite'),
  'open-room': (el) => { roomId = el.dataset.id!; go('room'); },
  forget: (el) => {
    const id = el.dataset.id!, waiting = rooms.state(id)!.phase === 'waiting';
    if (!waiting || confirm(rooms.get(id)!.rival ? 'Take back your rematch request?' : 'Remove this game? The invite link will stop working.')) { rooms.remove(id); render(); }
  },
  paste: () => {
    if (!openInvite(app.querySelector<HTMLInputElement>('#link')!.value)) { notice = 'That is not a Reactions invite link. Copy the whole link and try again.'; render(); }
  },
  share: async () => {
    const url = rooms.link(rooms.get(roomId!)!, location.href);
    if (!navigator.share) return copyLink(url);
    try { await navigator.share({ title: 'Reactions', text: `${save.name} invites you to a game of Reactions`, url }); } catch { /* closed the share sheet */ }
  },
  copy: () => copyLink(rooms.link(rooms.get(roomId!)!, location.href)),
  qr: async (el) => {
    const box = app.querySelector<HTMLElement>('.qr')!, open = box.hidden;
    box.hidden = !open;
    el.textContent = open ? 'Hide QR code' : 'Show QR code';
    el.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const url = rooms.link(rooms.get(roomId!)!, location.href);
    const { default: QR } = await import('qrcode');
    box.innerHTML = await QR.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'L' });
  },
  rematch: (el) => { const room = rooms.rematch(roomId!, el.dataset.id === 'same'); if (room) { roomId = room.id; go('room'); } },
  accept: () => { const room = rooms.acceptRematch(roomId!); if (room) { roomId = room.id; go('room'); } },
  'same-deck': () => { if (lastShared) startMatch(SHARED, [lastShared, lastShared]); },
  'watch-next': watchNext,
  lock: () => { pick = null; rooms.lock(roomId!); render(); scrollTo(0, 0); },
  'leave-room': () => { if (confirm('Give up this match? The other player will be told.')) { rooms.leave(roomId!); go('home'); } },
  quit: () => { if (confirm('Leave this match? It counts as neither a win nor a loss, but you can still rewatch its rounds.')) {
    save.history = archive(save.history, save.game, 'left');
    save.match = save.game = null; persist(); go('menu');
  } },
};

async function copyLink(url: string) {
  const say = (t: string) => { const b = app.querySelector('[data-do="copy"]'); if (b) b.textContent = t; };
  try { await navigator.clipboard.writeText(url); say('Copied'); } catch { prompt('Copy this link:', url); }
}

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

app.addEventListener('submit', (e) => { e.preventDefault(); submit((e.target as HTMLElement).dataset.form!); });

/** Shows in the tab title how many games are waiting for you. */
function countTurns() {
  const n = rooms.list.filter((room) => status(room.id).mine).length;
  document.title = n ? `(${n}) Reactions` : 'Reactions';
}
rooms.onChange((id) => {
  countTurns();
  // Don't pull the page away from a fight, an open dialog or half-typed text.
  const busy = document.body.classList.contains('lights-off') || document.querySelector('dialog') || document.activeElement?.tagName === 'INPUT';
  if (!busy && (screen === 'home' || (screen === 'room' && roomId === id))) render();
});
addEventListener('storage', (e) => { if (e.key?.startsWith('reactions:')) { rooms.reload(); countTurns(); if (screen === 'home' || screen === 'room') render(); } });
addEventListener('online', () => relays.wake());
document.addEventListener('visibilitychange', () => { if (!document.hidden) relays.wake(); });

/** Opens an invite from the address bar, then takes it out again: the link holds the key to the game. */
function fromAddress(running = false): boolean {
  if (!location.hash.startsWith('#/join/')) return false;
  const { hash } = location;
  const clean = location.pathname + location.search;
  if (running) trail.added(clean); else history.replaceState(history.state, '', clean);
  if (openInvite(hash, running)) return true;
  notice = 'That invite link is incomplete. Ask your friend to send it again.';
  return false;
}
addEventListener('hashchange', () => { if (!fromAddress(true) && notice) go('home'); });

roomId = trail.here.room ?? null;
screen = trail.here.screen;
if (!fromAddress()) render();
countTurns();
if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
