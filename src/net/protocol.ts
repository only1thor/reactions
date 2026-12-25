/**
 * The rules of a two player match over messages, with no networking in it.
 * Each app works out the whole match from the messages it has, in `derive`.
 *
 * How a match goes:
 *  1. host:  { host, commit }           commit is the fingerprint of a private secret
 *  2. guest: { join, commit, nonce }    may start drafting at once; the guest picks first
 *  3. host:  { seat, pk, nonce }        sent by itself; the first guest gets the seat
 *  4. pick 0..19, alternating, each one of three cards that both apps work out the same way
 *  5. each round: whoever is ready first sends { lock }, a fingerprint of their table.
 *     The other can then send { open } right away, and the first app opens in turn.
 *  6. after the match both apps send { proof }: the secret and every shop action.
 *
 * Luck: a player's shuffles come from their own secret, the other's nonce, and the salt the other
 * revealed last round. So nobody can choose their luck, see the other's draws, or look ahead past
 * the current round. With the proof, the other app can replay every draw and purchase.
 */
import { CARDS, type CardId } from '../game/cards.ts';
import { DRAFT_SIZE, offerCards } from '../game/draft.ts';
import type { Side, Table } from '../game/fight.ts';
import { recordRound, type RoundRecord } from '../game/history.ts';
import * as M from '../game/match.ts';
import { shuffle, type Rng } from '../game/rng.ts';
import { digest, isHex } from './util.ts';

/**
 * Both apps run the fights themselves, so they must agree on the rules. Raise this whenever a change
 * to cards, fights or match rules could alter a result. A test fails if you forget.
 */
export const RULES = 2;
/** The oldest version whose fights and shop still give the same results as this one. */
const SAME_FIGHTS_SINCE = 1;
/** From this version on, each pick is one of three cards. Older matches chose from all of them. */
const OFFERS_SINCE = 2;

export type Payload =
  | { t: 'host'; name: string; commit: string }
  | { t: 'join'; name: string; commit: string; nonce: string }
  | { t: 'seat'; pk: string; nonce: string }
  | { t: 'pick'; n: number; id: CardId }
  | { t: 'lock'; r: number; seal: string }
  | { t: 'open'; r: number; table: Table; salt: string }
  | { t: 'proof'; secret: string; log: M.Op[][] }
  | { t: 'leave' }
  /** Sent in a finished match: another room for the same two players, hosted by the sender. */
  | { t: 'rematch'; id: string; key: string; host: string; same: boolean };
export interface Message { from: string; v: number; p: Payload }

/** One match as kept on this device. `secret` and `log` stay private until the match is over. */
export interface Room {
  id: string;
  key: string;
  host: string;
  relays: string[];
  created: number;
  /** Signing key and public key, made for this match only. */
  sk: string;
  pk: string;
  name: string;
  secret: string;
  nonce: string;
  /** My shop actions, one list per round. */
  log: M.Op[][];
  /** Finished rounds, kept so later card changes can't rewrite them. My side is always first. */
  results: RoundRecord[];
  /** How many of those I have watched. */
  watched: number;
  archived?: boolean;
  /** For a rematch with the same deck: all 20 cards, so there is no draft. */
  deck?: CardId[];
  /** For a rematch: who it is against, known before they accept. */
  rival?: string;
}

export type Phase = 'waiting' | 'taken' | 'draft' | 'seating' | 'shop' | 'sealed' | 'over' | 'left';
export interface State {
  phase: Phase;
  foe: { pk: string; name: string } | null;
  /** Whether I host. The guest makes the first pick. */
  hosting: boolean;
  picks: CardId[];
  myTurn: boolean;
  /** Cards to choose from for the next pick, or null in matches from before there were offers. */
  offer: CardId[] | null;
  round: number;
  wins: [number, number];
  results: RoundRecord[];
  result: Side | 'draw' | null;
  player: M.Player | null;
  rng: Rng | null;
  leftByMe: boolean;
  /** Reasons to believe the other player cheated. */
  cheats: string[];
  /** Whether the other player's whole match has been replayed and found honest. */
  verified: boolean;
  /** Someone has played with other rules, so results may differ and checks are off. */
  mixedRules: boolean;
  /** A rematch one of us has asked for. */
  rematch: { mine: boolean; id: string; key: string; host: string; same: boolean } | null;
  /** Messages this app should send now, without asking. */
  auto: Payload[];
}

export const commitTo = (secret: string) => digest('commit', secret);
export const saltFor = (secret: string, round: number) => digest('salt', secret, round);
export const sealOf = (round: number, table: Table, salt: string) => digest('table', round, table, salt);
const seedFor = (secret: string, nonce: string, round: number, theirSalt: string) =>
  parseInt(digest('draws', secret, nonce, round, theirSalt).slice(0, 8), 16) | 0;

const offerFor = (room: string, guest: { commit: string }, n: number, picks: CardId[]) =>
  offerCards({ state: parseInt(digest('offer', room, guest.commit, n).slice(0, 8), 16) | 0 }, picks);

const isCard = (id: unknown): id is CardId => typeof id === 'string' && Object.hasOwn(CARDS, id);
const isTable = (t: unknown): t is Table => Array.isArray(t) && t.length === M.SLOTS && t.every((c) => c === null || isCard(c));
const cleanName = (n: unknown) => (typeof n === 'string' && n.trim().slice(0, 20)) || 'Someone';

/** Drops anything malformed, so the rest of the code can trust the shape of a payload. */
export function isPayload(p: any): p is Payload {
  if (!p || typeof p !== 'object') return false;
  const round = Number.isInteger(p.r) && p.r >= 1 && p.r <= M.MAX_ROUNDS;
  switch (p.t) {
    case 'host': return isHex(p.commit, 64);
    case 'join': return isHex(p.commit, 64) && isHex(p.nonce, 64);
    case 'seat': return isHex(p.pk, 64) && isHex(p.nonce, 64);
    case 'pick': return Number.isInteger(p.n) && p.n >= 0 && p.n < DRAFT_SIZE && isCard(p.id);
    case 'lock': return round && isHex(p.seal, 64);
    case 'open': return round && isHex(p.salt, 64) && isTable(p.table);
    case 'proof': return isHex(p.secret, 64) && Array.isArray(p.log) && p.log.length <= M.MAX_ROUNDS
      && p.log.every((ops: unknown) => Array.isArray(ops) && ops.length <= 2000 && ops.every(Array.isArray));
    case 'leave': return true;
    case 'rematch': return isHex(p.id, 32) && isHex(p.key, 64) && isHex(p.host, 64) && typeof p.same === 'boolean';
    default: return false;
  }
}

/**
 * Plays a side's shop from its secret and log. Stops at the first illegal action.
 * `theirSalts[r - 1]` is what the other side revealed in round r.
 */
export function replayShop(deck: M.Deck, secret: string, nonce: string, theirSalts: string[], log: M.Op[][], rounds: number) {
  const rng: Rng = { state: 0 };
  const player = M.newPlayer(deck, rng);
  const tables: Table[] = [];
  for (let r = 1; r <= rounds; r++) {
    rng.state = seedFor(secret, nonce, r, r > 1 ? theirSalts[r - 2] : '');
    // Reshuffled every round, so knowing your own secret doesn't show later rounds.
    player.pile = shuffle(rng, [...player.pile].sort());
    M.beginRound(player, rng);
    for (const op of log[r - 1] ?? []) if (!M.applyOp(player, rng, op)) return { player, rng, tables, illegal: r };
    tables.push([...player.table]);
  }
  return { player, rng, tables, illegal: 0 };
}

export function derive(room: Room, messages: Message[]): State {
  const me = room.pk, hosting = room.host === me;
  const cheats: string[] = [];
  const s: State = {
    phase: 'waiting', foe: null, hosting, picks: [], myTurn: false, offer: null, round: 0, wins: [0, 0], results: [], result: null,
    player: null, rng: null, leftByMe: false, cheats, verified: false, mixedRules: false, rematch: null, auto: [],
  };
  type Of<T extends Payload['t']> = Extract<Payload, { t: T }>;
  const find = <T extends Payload['t']>(from: string | undefined, t: T, same: (p: Of<T>) => boolean = () => true) =>
    messages.filter((m) => m.from === from && m.p.t === t && same(m.p as Of<T>)).map((m) => m.p as Of<T>);

  // --- Who is playing
  const seat = find(room.host, 'seat')[0];
  if (!hosting && seat && seat.pk !== me) return { ...s, phase: 'taken' };
  const guests = messages.filter((m) => m.p.t === 'join' && m.from !== room.host);
  if (hosting && !seat && guests.length) s.auto.push({ t: 'seat', pk: guests[0].from, nonce: room.nonce });
  const guest = seat?.pk ?? (hosting ? undefined : me);
  const foePk = hosting ? guest : room.host;
  if (!foePk || !guest) return s;
  const hello = hosting ? find(foePk, 'join')[0] : find(foePk, 'host')[0];
  s.foe = { pk: foePk, name: cleanName(hello?.name) };
  const joined = messages.find((m) => m.from === guest && m.p.t === 'join');
  const offers = (joined?.v ?? RULES) >= OFFERS_SINCE;
  const oldest = offers ? OFFERS_SINCE : SAME_FIGHTS_SINCE;
  s.mixedRules = messages.some((m) => (m.from === me || m.from === foePk) && m.p.t !== 'host' && (m.v > RULES || (m.v < oldest && m.p.t !== 'seat')));

  /** A side's answer for one step. Sending two different ones is cheating. */
  const only = <T extends Payload['t']>(from: string, t: T, what: string, same?: (p: Of<T>) => boolean): Of<T> | undefined => {
    const all = find(from, t, same);
    if (from === foePk && all.some((p) => JSON.stringify(p) !== JSON.stringify(all[0]))) cheats.push(`They changed ${what} after sending it.`);
    return all[0];
  };

  // --- Draft
  const counts: M.Deck = {};
  if (room.deck) for (const id of room.deck) { counts[id] = (counts[id] ?? 0) + 1; s.picks.push(id); }
  for (let n = s.picks.length; n < DRAFT_SIZE; n++) {
    const by = n % 2 === 0 ? guest : room.host;
    // Known to both as soon as the guest joins, and the same for both, since it's one deck.
    s.offer = offers && joined ? offerFor(room.id, joined.p as Of<'join'>, n, s.picks) : null;
    const p = only(by, 'pick', `pick ${n + 1}`, (x) => x.n === n);
    if (!p) break;
    if ((counts[p.id] ?? 0) >= M.MAX_COPIES) { if (by === foePk) cheats.push('They added a card that was already at the limit.'); break; }
    if (s.offer && !s.offer.includes(p.id) && by === foePk && !s.mixedRules) cheats.push(`They added a card they weren't offered, as pick ${n + 1}.`);
    counts[p.id] = (counts[p.id] ?? 0) + 1;
    s.picks.push(p.id);
  }

  // If both asked at the same moment, both apps settle on the same one: the lowest id.
  s.rematch = [me, foePk].flatMap((from) => find(from, 'rematch', (p) => !p.same || s.picks.length === DRAFT_SIZE)
    .map(({ id, key, host, same }) => ({ mine: from === me, id, key, host, same }))).sort((a, b) => (a.id < b.id ? -1 : 1))[0] ?? null;

  const leaver = messages.find((m) => m.p.t === 'leave' && (m.from === me || m.from === foePk));

  if (s.picks.length < DRAFT_SIZE) {
    s.phase = 'draft';
    s.myTurn = (s.picks.length % 2 === 0) !== hosting;
    if (leaver) Object.assign(s, { phase: 'left', leftByMe: leaver.from === me, auto: [] });
    return s;
  }

  // --- Rounds
  // The nonce that goes into my shuffles is the one the other side sent.
  const theirNonce = hosting ? find(foePk, 'join')[0]?.nonce : seat?.nonce;
  if (!theirNonce || !hello) { s.phase = leaver ? 'left' : 'seating'; s.leftByMe = leaver?.from === me; return s; }
  const mySalts: string[] = [], theirSalts: string[] = [];
  const theirTables: Table[] = [];
  let r = 1;
  for (; ; r++) {
    const forRound = (p: { r: number }) => p.r === r;
    const myLock = find(me, 'lock', forRound)[0], myOpen = find(me, 'open', forRound)[0];
    const lock = only(foePk, 'lock', `their round ${r} table`, forRound), open = only(foePk, 'open', `their round ${r} table`, forRound);
    const mine = replayShop(counts, room.secret, theirNonce, theirSalts, room.log, r);
    s.player = mine.player;
    s.rng = mine.rng;
    s.round = r;
    if (myLock && !myOpen && (lock || open)) {
      s.auto.push({ t: 'open', r, table: [...mine.player.table], salt: saltFor(room.secret, r) });
    }
    if (!myOpen || !open) { s.phase = myLock || myOpen ? 'sealed' : 'shop'; break; }

    if (lock ? lock.seal !== sealOf(r, open.table, open.salt) : !myLock) {
      cheats.push(`Their round ${r} table is not the one they locked in.`);
    }
    if (Object.entries(M.tableCounts(open.table)).some(([id, n]) => n > (counts[id as CardId] ?? 0))) {
      cheats.push(`Their round ${r} table had cards that are not in the deck.`);
    }
    mySalts.push(myOpen.salt);
    theirSalts.push(open.salt);
    theirTables.push(open.table);
    const record = room.results[r - 1] ?? recordRound(r, [myOpen.table, open.table]);
    s.results.push(record);
    if (record.winner !== null) s.wins[record.winner]++;
    s.result = M.matchResult({ wins: s.wins, round: r });
    if (s.result !== null) { s.phase = 'over'; break; }
  }

  if (s.phase === 'over') {
    if (!find(me, 'proof').length) s.auto.push({ t: 'proof', secret: room.secret, log: room.log });
    const proof = only(foePk, 'proof', 'their proof');
    if (proof && !s.mixedRules) {
      const before = cheats.length;
      const myNonce = room.nonce;
      if (commitTo(proof.secret) !== hello.commit) cheats.push('They swapped the secret their shuffles come from.');
      else if (theirSalts.some((salt, i) => salt !== saltFor(proof.secret, i + 1))) cheats.push('They tampered with the randomness for your shuffles.');
      else {
        const theirs = replayShop(counts, proof.secret, myNonce, mySalts, proof.log, r);
        const wrong = theirTables.findIndex((t, i) => JSON.stringify(t) !== JSON.stringify(theirs.tables[i]));
        if (wrong >= 0) cheats.push(`Their round ${wrong + 1} table doesn't follow from the cards they drew and could afford.`);
      }
      s.verified = cheats.length === 0 && before === 0;
    }
  } else if (leaver) Object.assign(s, { phase: 'left', leftByMe: leaver.from === me, auto: [] });
  return s;
}

/** Checks and records a shop action. Returns whether it was legal. */
export function act(room: Room, s: State, op: M.Op): boolean {
  if (s.phase !== 'shop' || !s.player || !s.rng || !M.applyOp(s.player, s.rng, op)) return false;
  while (room.log.length < s.round) room.log.push([]);
  room.log[s.round - 1].push(op);
  return true;
}

/** What to send when I'm done shopping: a seal if I'm first, the table itself if they are already locked in. */
export function lockIn(room: Room, s: State, messages: Message[]): Payload {
  const table = [...s.player!.table], salt = saltFor(room.secret, s.round), r = s.round;
  const theyLocked = messages.some((m) => m.from === s.foe!.pk && m.p.t === 'lock' && m.p.r === r);
  return theyLocked ? { t: 'open', r, table, salt } : { t: 'lock', r, seal: sealOf(r, table, salt) };
}
