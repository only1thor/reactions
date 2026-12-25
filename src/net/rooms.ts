/**
 * Matches with friends: invites, encryption, saving and syncing. Based on daily-dungeon-dive.
 * A room's key travels only in the invite link, after the #, which browsers never send to a server.
 * Every message is encrypted with it, so relays see scrambled data from keys made for that match alone.
 */
import { finalizeEvent, generateSecretKey, getPublicKey, verifyEvent, type NostrEvent } from 'nostr-tools/pure';
import * as nip44 from 'nostr-tools/nip44';
import { DRAFT_SIZE } from '../game/draft.ts';
import type { Op } from '../game/match.ts';
import { act, commitTo, derive, isPayload, lockIn, RULES, type Message, type Payload, type Room, type State } from './protocol.ts';
import type { Relays } from './relay.ts';
import { bytesToHex, decode64, encode64, hexToBytes, isHex, randomHex } from './util.ts';

/** A regular nostr event kind, so relays store it. */
export const KIND = 4763;
/** Relays may delete messages after this. Each device keeps its own copy. */
const EXPIRY_DAYS = 90;
const ENDED_DAYS = 30;
export const DEFAULT_RELAYS = [
  'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://nostr.mom', 'wss://relay.snort.social',
];

export interface Invite { id: string; key: string; host: string; name: string; relays: string[]; created: number }
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const ROOMS = 'reactions:rooms';
const eventsKey = (id: string) => `reactions:events:${id}`;

/** Accepts a whole invite link or just its #/join/ part. Returns null for anything else. */
export function readInvite(text: string): Invite | null {
  const code = /#\/join\/([A-Za-z0-9_-]+)/.exec(text)?.[1];
  if (!code) return null;
  try {
    const d = JSON.parse(decode64(code));
    if (d.g !== 'reactions' || !isHex(d.i, 32) || !isHex(d.k, 64) || !isHex(d.h, 64)) return null;
    const relays = Array.isArray(d.r) ? d.r.filter((u: unknown) => typeof u === 'string' && /^wss?:\/\//.test(u)).slice(0, 8) : [];
    return { id: d.i, key: d.k, host: d.h, name: String(d.n ?? '').trim().slice(0, 20) || 'A friend', relays: relays.length ? relays : DEFAULT_RELAYS, created: Number(d.c) * 1000 || Date.now() };
  } catch { return null; }
}

export class Rooms {
  list: Room[] = [];
  private events = new Map<string, NostrEvent[]>();
  private messages = new Map<string, Message[]>();
  private states = new Map<string, State>();
  private listeners = new Set<(id: string) => void>();
  private sub: { close(): void } | null = null;
  private subscribed = '';
  private seenOn = new Map<string, Set<string>>();
  private repaired = new Set<string>();
  private store: Store;
  private relays: Relays;
  private defaults: string[];

  constructor(store: Store, relays: Relays, defaults = DEFAULT_RELAYS) {
    this.store = store;
    this.relays = relays;
    this.defaults = defaults;
    this.reload();
  }

  /** Read everything from storage again, for instance after another tab changed it. */
  reload() {
    try { this.list = JSON.parse(this.store.getItem(ROOMS) ?? '[]'); } catch { this.list = []; }
    this.events.clear(); this.messages.clear(); this.states.clear();
    for (const room of this.list) {
      let saved: NostrEvent[] = [];
      try { saved = JSON.parse(this.store.getItem(eventsKey(room.id)) ?? '[]'); } catch { /* fetched again from relays */ }
      for (const e of saved) this.take(e);
    }
    for (const room of this.list) this.settle(room.id);
    this.sync();
  }

  onChange(f: (id: string) => void) { this.listeners.add(f); }
  get(id: string) { return this.list.find((r) => r.id === id); }
  private save() { this.store.setItem(ROOMS, JSON.stringify(this.list)); }

  state(id: string): State | null {
    const room = this.get(id);
    if (!room) return null;
    let s = this.states.get(id);
    if (!s) this.states.set(id, (s = derive(room, this.messages.get(id) ?? [])));
    return s;
  }

  // --- Starting and leaving

  private add(at: Pick<Room, 'id' | 'key' | 'relays' | 'created' | 'deck' | 'rival'> & { host?: string }, name: string): Room {
    const sk = generateSecretKey(), pk = getPublicKey(sk);
    const room: Room = {
      ...at, host: at.host ?? pk, sk: bytesToHex(sk), pk, name: name.trim().slice(0, 20) || 'Someone',
      secret: randomHex(32), nonce: randomHex(32), log: [], results: [], watched: 0,
    };
    this.list.unshift(room);
    this.save();
    this.sync();
    return room;
  }

  create(name: string): Room {
    const room = this.add({ id: randomHex(16), key: randomHex(32), relays: this.defaults, created: Date.now() }, name);
    this.send(room.id, { t: 'host', name: room.name, commit: commitTo(room.secret) });
    return room;
  }

  join(invite: Invite, name: string, extra: Pick<Room, 'deck' | 'rival'> = {}): Room {
    const known = this.get(invite.id);
    if (known) return known;
    const { id, key, host, relays, created } = invite;
    const room = this.add({ id, key, host, relays, created, ...extra }, name);
    this.send(id, { t: 'join', name: room.name, commit: commitTo(room.secret), nonce: room.nonce });
    return room;
  }

  /** Whether the other player's app still listens to this finished match, so a rematch request would arrive. */
  canRematch(id: string) {
    const s = this.state(id);
    return !!s?.foe && (s.phase === 'over' || s.phase === 'left') && !s.rematch && this.active().some((r) => r.id === id);
  }

  /** Ask for a rematch: opens a new room and hands its key over inside the finished match. */
  rematch(id: string, same: boolean): Room | null {
    const old = this.get(id)!, s = this.state(id)!;
    if (!this.canRematch(id) || (same && s.picks.length !== DRAFT_SIZE)) return null;
    const room = this.add({
      id: randomHex(16), key: randomHex(32), relays: old.relays, created: Date.now(), rival: s.foe!.name, ...(same && { deck: s.picks }),
    }, old.name);
    this.send(room.id, { t: 'host', name: room.name, commit: commitTo(room.secret) });
    this.send(id, { t: 'rematch', id: room.id, key: room.key, host: room.pk, same });
    return room;
  }

  acceptRematch(id: string): Room | null {
    const old = this.get(id)!, s = this.state(id)!, r = s.rematch;
    if (!r || r.mine) return null;
    return this.join({ id: r.id, key: r.key, host: r.host, name: s.foe!.name, relays: old.relays, created: Date.now() }, old.name,
      { rival: s.foe!.name, ...(r.same && { deck: s.picks }) });
  }

  link(room: Room, base: string): string {
    const custom = room.relays.join() !== DEFAULT_RELAYS.join();
    const data = { g: 'reactions', i: room.id, k: room.key, h: room.host, n: room.name, c: Math.floor(room.created / 1000), ...(custom && { r: room.relays }) };
    return `${base.replace(/#.*$/, '')}#/join/${encode64(JSON.stringify(data))}`;
  }

  /** Forget a room on this device and ask relays to delete what this player sent. */
  remove(id: string) {
    const room = this.get(id);
    if (!room) return;
    const mine = (this.events.get(id) ?? []).filter((e) => e.pubkey === room.pk);
    const s = this.state(id)!;
    // A rematch request can't be taken back, but whoever accepts it is told.
    if (room.rival && s.phase === 'waiting') this.relays.publish(this.event(room, { t: 'leave' }));
    // Leave the messages up while the other player may still need them.
    if (mine.length && s.phase === 'waiting' && !room.rival) {
      this.relays.publish(finalizeEvent({
        kind: 5, created_at: Math.floor(Date.now() / 1000), content: '',
        tags: [...mine.map((e) => ['e', e.id]), ['k', String(KIND)]],
      }, hexToBytes(room.sk)));
    }
    this.list = this.list.filter((r) => r.id !== id);
    this.save();
    this.store.removeItem(eventsKey(id));
    this.events.delete(id); this.messages.delete(id); this.states.delete(id);
    this.sync();
  }

  // --- Playing

  pick(id: string, card: Extract<Payload, { t: 'pick' }>['id']) {
    const s = this.state(id);
    if (s?.phase === 'draft' && s.myTurn && (!s.offer || s.offer.includes(card))) this.send(id, { t: 'pick', n: s.picks.length, id: card });
  }

  act(id: string, op: Op): boolean {
    const room = this.get(id)!;
    const ok = act(room, this.state(id)!, op);
    if (ok) this.save();
    return ok;
  }

  lock(id: string) {
    const room = this.get(id)!, s = this.state(id)!;
    if (s.phase === 'shop' && s.player!.table.some(Boolean)) this.send(id, lockIn(room, s, this.messages.get(id)!));
  }

  leave(id: string) { this.send(id, { t: 'leave' }); }

  update(id: string, change: Partial<Pick<Room, 'watched' | 'archived'>>) {
    Object.assign(this.get(id)!, change);
    this.save();
  }

  // --- Messages

  private send(id: string, p: Payload) {
    const e = this.event(this.get(id)!, p);
    this.receive(e);
    this.relays.publish(e);
  }

  private event(room: Room, p: Payload): NostrEvent {
    const now = Math.floor(Date.now() / 1000);
    return finalizeEvent({
      kind: KIND, created_at: now,
      content: nip44.v2.encrypt(JSON.stringify({ ...p, sid: room.id, v: RULES }), hexToBytes(room.key)),
      tags: [['s', room.id], ['expiration', String(now + EXPIRY_DAYS * 86400)], ['alt', 'Encrypted move in a private card game']],
    }, hexToBytes(room.sk));
  }

  /** Check, decrypt and keep an event. Returns the room id if it was new. */
  private take(e: NostrEvent): string | null {
    if (e?.kind !== KIND || !Array.isArray(e.tags)) return null;
    const room = this.get(e.tags.find((t) => t[0] === 's')?.[1] ?? '');
    if (!room) return null;
    const events = this.events.get(room.id) ?? [];
    if (events.some((x) => x.id === e.id)) return null;
    try {
      if (!verifyEvent(e)) return null;
      const { sid, v, ...p } = JSON.parse(nip44.v2.decrypt(e.content, hexToBytes(room.key)));
      if (sid !== room.id || !isPayload(p)) return null;
      this.events.set(room.id, [...events, e]);
      this.messages.set(room.id, [...(this.messages.get(room.id) ?? []), { from: e.pubkey, v, p }]);
      this.states.delete(room.id);
      return room.id;
    } catch { return null; }
  }

  receive(e: NostrEvent) {
    const id = this.take(e);
    if (!id) return;
    this.store.setItem(eventsKey(id), JSON.stringify(this.events.get(id)));
    this.settle(id);
    this.sync();
    for (const f of this.listeners) f(id);
  }

  /** Keep new round results, and send whatever the protocol wants sent by itself. */
  private settle(id: string) {
    const room = this.get(id)!, s = this.state(id)!;
    if (s.results.length > room.results.length) { room.results = s.results; this.save(); }
    const [next] = s.auto;
    if (next) return this.send(id, next);
    // We both asked at once and theirs was chosen. I clearly want one, so join theirs and drop mine.
    const r = s.rematch;
    if (r && !r.mine && !this.get(r.id)) {
      const asked = (this.messages.get(id) ?? []).find((m) => m.from === room.pk && m.p.t === 'rematch')?.p as { id: string } | undefined;
      if (asked && this.state(asked.id)?.phase === 'waiting') { this.remove(asked.id); this.acceptRematch(id); }
    }
  }

  // --- Syncing

  /** Matches that can still change. Ended ones stay a few days, so both players get the last messages. */
  private active() {
    return this.list.filter((r) => {
      const { phase } = this.state(r.id)!;
      if (phase === 'taken') return false;
      const last = Math.max(r.created / 1000, ...(this.events.get(r.id) ?? []).map((e) => e.created_at));
      const days = (Date.now() / 1000 - last) / 86400;
      return days < (phase === 'over' || phase === 'left' ? ENDED_DAYS : EXPIRY_DAYS);
    });
  }

  private sync() {
    const rooms = this.active();
    const key = rooms.map((r) => r.id).join();
    if (key === this.subscribed) return;
    this.subscribed = key;
    this.sub?.close();
    this.sub = null;
    this.relays.setRelays([...new Set(rooms.flatMap((r) => r.relays))]);
    if (!rooms.length) return;
    this.repaired.clear();
    this.sub = this.relays.subscribe({
      filter: { kinds: [KIND], '#s': rooms.map((r) => r.id) },
      onEvent: (e, url) => {
        const seen = this.seenOn.get(e.id) ?? new Set();
        this.seenOn.set(e.id, seen.add(url));
        this.receive(e);
      },
      onSynced: (url) => this.repair(url),
    });
  }

  /** Once a relay has sent all it has, give it the events it is missing. */
  private repair(url: string) {
    if (this.repaired.has(url)) return;
    this.repaired.add(url);
    for (const room of this.active()) for (const e of this.events.get(room.id) ?? []) {
      if (!this.seenOn.get(e.id)?.has(url)) this.relays.publishTo(url, e);
    }
  }
}
