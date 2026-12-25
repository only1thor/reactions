import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARD_IDS, type CardId } from '../src/game/cards.ts';
import { PRESETS } from '../src/game/decks.ts';
import { Fight, type Table } from '../src/game/fight.ts';
import * as M from '../src/game/match.ts';
import { next, shuffle } from '../src/game/rng.ts';
import { commitTo, derive, lockIn, RULES, saltFor, sealOf, type Message, type Payload, type Room, type State } from '../src/net/protocol.ts';
import type { Relays, Sub } from '../src/net/relay.ts';
import { DEFAULT_RELAYS, readInvite, Rooms } from '../src/net/rooms.ts';
import { digest } from '../src/net/util.ts';

const rng = { state: 42 };
const randomTable = (): Table => shuffle(rng, [...CARD_IDS, ...CARD_IDS, null, null, null, null]).slice(0, 7) as Table;

test('a fight gives the same result whichever side you see it from', () => {
  for (let i = 0; i < 400; i++) {
    const a = randomTable(), b = randomTable(), hp = M.roundHp(1 + (i % 9));
    const f = new Fight(a, b, hp).run(), g = new Fight(b, a, hp).run();
    assert.deepEqual([f.ticks, f.sides[0].hp, f.sides[1].hp], [g.ticks, g.sides[1].hp, g.sides[0].hp], `${a} vs ${b}`);
    assert.equal(f.winner === null ? null : 1 - f.winner, g.winner);
  }
});

test('RULES was raised if fights or match rules changed', () => {
  const r = { state: 7 };
  const tables = Array.from({ length: 60 }, () => shuffle(r, [...CARD_IDS, ...CARD_IDS]).slice(0, 7));
  const fights = tables.map((t, i) => { const f = new Fight(t, tables[(i + 1) % 60], M.roundHp(1 + (i % 7)), false).run(); return [f.ticks, f.sides[0].hp, f.sides[1].hp]; });
  const p = M.newPlayer(PRESETS[0].deck, r);
  const shops = Array.from({ length: 9 }, () => { M.beginRound(p, r); M.redraw(p, r); for (let i = 0; i < 5; i++) if (M.buy(p, i)) M.place(p, 0, i); return structuredClone(p); });
  const limits = [M.DECK_MAX, M.MAX_COPIES, M.HAND_MAX, M.WINS_NEEDED, M.MAX_ROUNDS];
  // Players on different rules would get different results. If this fails because you changed a rule
  // on purpose: raise RULES in src/net/protocol.ts, then update both values here.
  assert.deepEqual([RULES, digest(fights, shops, limits).slice(0, 16)], [2, '6b4ed6d7f5076695']);
});

// --- Two players over an in-memory relay ---------------------------------------

class Wire {
  log: any[] = [];
  subs = new Set<Sub>();
  online = new Set<Sub>();
  relays(): Relays {
    const wire = this;
    return {
      setRelays() {},
      subscribe(sub) { wire.subs.add(sub); for (const e of [...wire.log]) sub.onEvent(e, 'w'); sub.onSynced('w'); return { close: () => wire.subs.delete(sub) }; },
      publish(e) { wire.log.push(e); for (const s of [...wire.subs]) s.onEvent(e, 'w'); },
      publishTo(_, e) { if (!wire.log.some((x) => x.id === e.id)) this.publish(e); },
    };
  }
}
const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const BASE = 'https://example.test/reactions/';

function pair() {
  const wire = new Wire();
  const stores = [memory(), memory()];
  const host = new Rooms(stores[0], wire.relays()), guest = new Rooms(stores[1], wire.relays());
  const room = host.create('Ann');
  const link = host.link(room, `${BASE}#/old`);
  guest.join(readInvite(link)!, 'Bo');
  return { wire, stores, host, guest, id: room.id, link };
}
function draft(a: Rooms, b: Rooms, id: string) {
  for (let guard = 0; guard < 40; guard++) {
    const who = [a, b].find((x) => x.state(id)!.phase === 'draft' && x.state(id)!.myTurn);
    if (!who) return;
    const s = [a, b].map((x) => x.state(id)!);
    assert.deepEqual(s[0].offer, s[1].offer);
    assert.equal(new Set(s[0].offer).size, 3);
    who.pick(id, shuffle(rng, [...s[0].offer!])[0]);
  }
}
/** Shops at random, but only through legal moves. */
function shop(x: Rooms, id: string) {
  for (let k = 0; k < 12; k++) {
    const p = x.state(id)!.player!;
    const roll = next(rng);
    if (p.hand.length) x.act(id, ['place', 0, p.table.includes(null) ? p.table.indexOf(null) : Math.floor(next(rng) * 7)]);
    else if (roll < 0.15) x.act(id, ['reroll']);
    else x.act(id, ['buy', Math.floor(next(rng) * 5)]);
  }
  if (!x.state(id)!.player!.table.some(Boolean)) { x.act(id, ['buy', [0, 1, 2, 3, 4].find((i) => M.canBuy(x.state(id)!.player!, i))!]); x.act(id, ['place', 0, 0]); }
}
function finish(a: Rooms, b: Rooms, id: string) {
  for (let guard = 0; guard < 12 && a.state(id)!.phase !== 'over'; guard++) {
    for (const x of next(rng) < 0.5 ? [a, b] : [b, a]) { shop(x, id); x.lock(id); }
  }
}

test('whole matches: both sides agree on everything, and the final check passes', () => {
  for (let i = 0; i < 6; i++) {
    const { host, guest, id } = pair();
    assert.equal(host.state(id)!.foe!.name, 'Bo');
    assert.equal(guest.state(id)!.foe!.name, 'Ann');
    draft(host, guest, id);
    finish(host, guest, id);
    const h = host.state(id)!, g = guest.state(id)!;
    assert.equal(h.phase, 'over'); assert.equal(g.phase, 'over');
    assert.deepEqual(h.wins, [g.wins[1], g.wins[0]]);
    assert.deepEqual(h.results.map((r) => r.tables[0]), g.results.map((r) => r.tables[1]));
    assert.deepEqual([h.cheats, g.cheats, h.verified, g.verified], [[], [], true, true]);
  }
});

test('one at a time: each player closes the app between turns and carries on from storage', () => {
  const { wire, stores, id } = pair();
  // Only one app is ever running. Each turn starts from storage and catches up from the relay.
  let turns = 0;
  const open = (who: number) => { wire.subs.clear(); return new Rooms(stores[who], wire.relays()); };
  for (let done = 0; done < 2 && turns < 80; turns++) {
    const x = open(turns % 2), s = x.state(id)!;
    done = s.phase === 'over' ? done + 1 : 0;
    if (s.phase === 'draft' && s.myTurn) x.pick(id, s.offer![0]);
    if (s.phase === 'shop') { shop(x, id); x.lock(id); }
  }
  // Sealing must not cost extra visits: 20 picks, then about one visit each per round.
  assert.ok(turns < 20 + 2 * M.MAX_ROUNDS + 6, `${turns} visits`);
  open(0); const g = open(1).state(id)!, h = open(0).state(id)!;
  assert.deepEqual([h.phase, h.cheats, h.verified, g.cheats, g.verified], ['over', [], true, [], true]);
});

test('invites: private, single seat, and only valid ones are read', () => {
  const { wire, host, guest, id, link } = pair();
  assert.ok(link.startsWith(`${BASE}#/join/`));
  assert.deepEqual(readInvite(link)!.relays, DEFAULT_RELAYS);
  for (const bad of ['', 'https://example.test/', `${BASE}#/join/abc`, `${BASE}#/join/${btoa('{"v":1}')}`]) assert.equal(readInvite(bad), null);
  // Nothing readable reaches the relay.
  const seen = JSON.stringify(wire.log);
  for (const word of ['Ann', 'Bo', 'commit', host.get(id)!.key]) assert.ok(!seen.includes(`"${word}"`), word);
  // A third person with the same link is told the seat is gone, and doesn't disturb the match.
  const late = new Rooms(memory(), wire.relays());
  late.join(readInvite(link)!, 'Cy');
  assert.equal(late.state(id)!.phase, 'taken');
  assert.equal(host.state(id)!.foe!.name, 'Bo');
  // Opening the link again changes nothing.
  const before = wire.log.length;
  guest.join(readInvite(link)!, 'Bo again');
  assert.equal(wire.log.length, before);
});

test('messages missing from a relay are sent again on the next start, including the final proof', () => {
  const { wire, stores, host, guest, id } = pair();
  draft(host, guest, id);
  finish(host, guest, id);
  assert.equal(guest.state(id)!.phase, 'over');
  wire.subs.clear();
  wire.log.length = 0; // the relay forgot everything
  new Rooms(stores[0], wire.relays());
  new Rooms(stores[1], wire.relays());
  assert.ok(wire.log.length > 25);
});

test('leaving is shown to the other player', () => {
  const { host, guest, id } = pair();
  guest.leave(id);
  assert.deepEqual([host.state(id)!.phase, host.state(id)!.leftByMe, guest.state(id)!.leftByMe], ['left', false, true]);
});

// --- Cheating ------------------------------------------------------------------

/** Plays a match as bare messages, with one chance to tamper. `victim` is what the honest player's app concludes. */
function tampered(change: { payload?: (p: Payload, cheat: Room, s: State) => Payload | Payload[]; before?: (cheat: Room) => void; v?: number; first?: boolean }) {
  const mk = (pk: string, host: string, tag: string): Room => ({
    id: 'r', key: '', host, relays: [], created: 0, sk: '', pk, name: tag, secret: digest(tag, next(rng)), nonce: digest(tag, 'n'), log: [], results: [], watched: 0,
  });
  const A = 'a'.repeat(64), B = 'b'.repeat(64);
  const honest = mk(A, A, 'honest'), cheat = mk(B, A, 'cheat');
  const log: Message[] = [];
  const say = (room: Room, p: Payload, s?: State) => {
    const out = room === cheat && change.payload && s ? [change.payload(p, cheat, s)].flat() : [p];
    for (const q of out) log.push({ from: room.pk, v: room === cheat ? change.v ?? RULES : RULES, p: q });
  };
  say(honest, { t: 'host', name: 'h', commit: commitTo(honest.secret) });
  say(cheat, { t: 'join', name: 'c', commit: commitTo(cheat.secret), nonce: cheat.nonce });
  change.before?.(cheat);
  for (let guard = 0; guard < 200; guard++) {
    let quiet = true;
    for (const room of change.first ? [cheat, honest] : [honest, cheat]) {
      const s = derive(room, log);
      if (s.auto.length) { say(room, s.auto[0], s); quiet = false; continue; }
      if (s.phase === 'draft' && s.myTurn) { say(room, { t: 'pick', n: s.picks.length, id: (s.offer ?? CARD_IDS.filter((c) => s.picks.filter((x) => x === c).length < 3))[0] }, s); quiet = false; }
      else if (s.phase === 'shop') {
        while (room.log.length < s.round) room.log.push([]);
        for (let i = 0; i < 5; i++) for (const op of [['buy', i], ['place', 0, i]] as M.Op[]) if (M.applyOp(s.player!, s.rng!, op)) room.log[s.round - 1].push(op);
        say(room, lockIn(room, s, log), s);
        quiet = false;
      }
    }
    if (quiet) break;
  }
  return derive(honest, log);
}
/** More of one card than any deck can hold twice over, so it is never a fair table. */
const strong: Table = ['C', 'C', 'C', 'C', 'C', 'C', 'C'];

test('an honest match raises no alarm', () => {
  const s = tampered({});
  assert.deepEqual([s.phase, s.cheats, s.verified], ['over', [], true]);
});

test('cheating: every way of lying is noticed', () => {
  const cases: [string, RegExp, Parameters<typeof tampered>[0]][] = [
    ['swapping the table after sealing it', /not the one they locked in/, { first: true, payload: (p) => (p.t === 'open' && p.r === 1 ? { ...p, table: strong } : p) }],
    ['a table from cards never drawn or paid for', /doesn't follow from the cards/, {
      payload: (p, room) => (p.t === 'open' ? { ...p, table: strong } : p.t === 'lock' ? { ...p, seal: sealOf(p.r, strong, saltFor(room.secret, p.r)) } : p) }],
    ['cards that are not in the deck', /not in the deck/, {
      payload: (p, room) => { const t = ['U', 'U', 'U', 'Xe', 'Xe', 'Xe', 'Ti'] as CardId[]; return p.t === 'open' ? { ...p, table: t } : p.t === 'lock' ? { ...p, seal: sealOf(p.r, t, saltFor(room.secret, p.r)) } : p; } }],
    ['shuffling with another secret than promised', /swapped the secret/, { before: (room) => { room.secret = digest('luckier'); } }],
    ['feeding the other player chosen randomness', /tampered with the randomness/, {
      payload: (p) => (p.t === 'open' ? { ...p, salt: digest('mine') } : p.t === 'lock' ? { ...p, seal: digest('x') } : p) }],
    ['sending two different answers', /changed/, { payload: (p) => (p.t === 'open' ? [p, { ...p, table: strong }] : p) }],
    ['adding a card that was not offered', /weren't offered/, {
      payload: (p, _, s) => (p.t === 'pick' && p.n === 4 ? { ...p, id: CARD_IDS.find((c) => !s.offer!.includes(c) && !s.picks.includes(c))! } : p) }],
    ['a made up log of purchases', /doesn't follow|illegal/, { payload: (p) => (p.t === 'proof' ? { ...p, log: p.log.map(() => [['buy', 0], ['buy', 0]] as M.Op[]) } : p) }],
  ];
  for (const [what, reason, change] of cases) {
    const s = tampered(change);
    assert.ok(s.cheats.length, `${what}: not noticed`);
    assert.ok(!s.verified);
    if (what !== 'feeding the other player chosen randomness') assert.match(s.cheats.join(' '), reason, what);
  }
});

test('an honest player on other rules is not accused', () => {
  const s = tampered({ v: RULES + 1, payload: (p) => (p.t === 'proof' ? { ...p, log: [] } : p) });
  assert.deepEqual([s.mixedRules, s.cheats, s.verified], [true, [], false]);
});

test('a match started before there were offers can still be finished', () => {
  // The guest joined with version 1 and picked cards freely, then both updated.
  const s = tampered({ v: 1 });
  assert.deepEqual([s.phase, s.offer, s.mixedRules, s.cheats, s.verified], ['over', null, false, [], true]);
});

test('rematch: with the same deck or a new draft, straight from the finished match', () => {
  for (const same of [true, false]) {
    const { wire, host, guest, id } = pair();
    draft(host, guest, id);
    finish(host, guest, id);
    const deck = guest.state(id)!.picks;
    // The guest asks this time, so the roles are swapped.
    const room = guest.rematch(id, same)!;
    assert.equal(guest.state(room.id)!.phase, 'waiting');
    assert.equal(guest.rematch(id, same), null, 'only once');
    assert.deepEqual([host.state(id)!.rematch!.mine, host.state(id)!.rematch!.same, host.get(room.id)], [false, same, undefined]);
    assert.equal(host.acceptRematch(id)!.id, room.id);
    assert.ok(!JSON.stringify(wire.log).includes(room.key), 'the new key is not readable');
    if (same) assert.deepEqual([host.state(room.id)!.picks, host.state(room.id)!.phase], [deck, 'shop']);
    else draft(host, guest, room.id);
    finish(host, guest, room.id);
    for (const x of [host, guest]) { const s = x.state(room.id)!; assert.deepEqual([s.phase, s.cheats, s.verified], ['over', [], true]); }
  }
});

test('rematch: if both ask at the same moment, they end up in one match', () => {
  const { wire, host, guest, id } = pair();
  draft(host, guest, id);
  finish(host, guest, id);
  // Neither hears the other until both have asked.
  const subs = [...wire.subs];
  wire.subs.clear();
  const before = wire.log.length;
  host.rematch(id, true); guest.rematch(id, false);
  for (const e of wire.log.slice(before)) for (const s of [...new Set([...subs, ...wire.subs])]) s.onEvent(e, 'w');
  const [a, b] = [host, guest].map((x) => x.list.filter((r) => r.id !== id));
  assert.deepEqual([a.length, b.length, a[0].id, a[0].deck], [1, 1, b[0].id, b[0].deck]);
  assert.ok(host.state(a[0].id)!.foe && guest.state(a[0].id)!.foe);
});

test('rematch: a request that was taken back is shown as such to whoever accepts it', () => {
  const { host, guest, id } = pair();
  draft(host, guest, id);
  finish(host, guest, id);
  host.remove(host.rematch(id, true)!.id);
  assert.equal(guest.state(guest.acceptRematch(id)!.id)!.phase, 'left');
});
