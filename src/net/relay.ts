/**
 * A small nostr relay pool, adapted from daily-dungeon-dive. It is written to be polite to public relays:
 *  - messages are rate limited per relay, with short bursts allowed
 *  - reconnects back off exponentially, with jitter
 *  - "rate-limited" replies pause a relay, and outright refusals stop publishing to it for this run
 *  - after the first full sync, reconnects only ask for recent events
 */
import type { NostrEvent } from 'nostr-tools/pure';

const RATE = 2;
const BURST = 6;
const MAX_QUEUE = 300;
const STABLE_MS = 30_000;
const MIN_BACKOFF = 3_000;
const MAX_BACKOFF = 5 * 60_000;
const LINGER = 15_000;
const RATE_LIMIT_PAUSE = 90_000;
/** Covers clocks that disagree between phones. */
const SINCE_MARGIN = 15 * 60;

type Timer = ReturnType<typeof setTimeout> | undefined;
interface Conn {
  url: string; ws: WebSocket | null; open: boolean; closed: boolean; queue: NostrEvent[]; tokens: number; refilled: number;
  retry: number; pausedUntil: number; blocked: string | null; lastSeen: number; synced: Set<string>;
  retryTimer?: Timer; drainTimer?: Timer; stableTimer?: Timer;
}
export interface Sub { filter: object; onEvent: (e: NostrEvent, url: string) => void; onSynced: (url: string) => void }
/** What the rest of the app needs from a pool. Tests use a fake one. */
export interface Relays {
  setRelays(urls: string[]): void;
  subscribe(sub: Sub): { close(): void };
  publish(e: NostrEvent): void;
  publishTo(url: string, e: NostrEvent): void;
}

export class Pool implements Relays {
  private conns = new Map<string, Conn>();
  private subs = new Map<string, Sub>();
  private nextId = 1;
  private onStatus: (open: number, total: number) => void;

  constructor(onStatus: (open: number, total: number) => void = () => {}) { this.onStatus = onStatus; }

  setRelays(urls: string[]) {
    const want = new Set(urls);
    for (const [url, c] of this.conns) if (!want.has(url)) {
      c.closed = true;
      clearTimeout(c.retryTimer); clearTimeout(c.stableTimer);
      // Whatever is still queued, such as the last message of a match, gets a moment to go out.
      setTimeout(() => { clearTimeout(c.drainTimer); c.ws?.close(); }, LINGER);
      this.conns.delete(url);
    }
    for (const url of want) if (!this.conns.has(url)) {
      const c: Conn = {
        url, ws: null, open: false, closed: false, queue: [], tokens: BURST, refilled: Date.now(),
        retry: 0, pausedUntil: 0, blocked: null, lastSeen: 0, synced: new Set(),
      };
      this.conns.set(url, c);
      this.connect(c);
    }
    this.status();
  }

  /** Reconnect now, for when the app comes back to the foreground or online. */
  wake() {
    for (const c of this.conns.values()) if (!c.ws && !c.closed) { clearTimeout(c.retryTimer); c.retry = 0; this.connect(c); }
  }

  private connect(c: Conn) {
    if (c.closed || c.ws) return;
    let ws: WebSocket;
    try { ws = new WebSocket(c.url); } catch { this.retryLater(c); return; }
    c.ws = ws;
    ws.onopen = () => {
      c.open = true;
      c.stableTimer = setTimeout(() => { c.retry = 0; }, STABLE_MS);
      this.status();
      for (const id of this.subs.keys()) this.request(c, id);
      this.drain(c);
    };
    ws.onmessage = (m) => {
      let d: any;
      try { d = JSON.parse(String(m.data)); } catch { return; }
      if (!Array.isArray(d)) return;
      const sub = this.subs.get(d[1]);
      if (d[0] === 'EVENT' && sub && d[2]) {
        if (typeof d[2].created_at === 'number') c.lastSeen = Math.max(c.lastSeen, d[2].created_at);
        sub.onEvent(d[2], c.url);
      } else if (d[0] === 'EOSE' && sub) {
        const first = !c.synced.has(d[1]);
        c.synced.add(d[1]);
        if (first) sub.onSynced(c.url);
      } else if (d[0] === 'OK' && d[2] === false) this.refused(c, String(d[3] ?? ''));
      else if (d[0] === 'CLOSED') {
        const why = String(d[2] ?? '');
        if (/^rate-limited/.test(why) && sub) setTimeout(() => this.request(c, d[1]), RATE_LIMIT_PAUSE);
        else if (/^(blocked|restricted|auth-required)/.test(why)) c.blocked = why;
      }
    };
    ws.onclose = () => {
      if (c.ws !== ws) return;
      clearTimeout(c.stableTimer);
      c.open = false; c.ws = null;
      this.status();
      this.retryLater(c);
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  private refused(c: Conn, why: string) {
    if (/^duplicate/.test(why)) return;
    console.warn('[relay]', c.url, 'refused an event:', why);
    if (/^rate-limited/.test(why)) c.pausedUntil = Date.now() + RATE_LIMIT_PAUSE;
    else if (/^(blocked|restricted|auth-required|pow)/.test(why)) { c.blocked = why; c.queue = []; }
  }

  private retryLater(c: Conn) {
    if (c.closed) return;
    const wait = Math.min(MAX_BACKOFF, MIN_BACKOFF * 2 ** c.retry++) * (0.5 + Math.random());
    clearTimeout(c.retryTimer);
    c.retryTimer = setTimeout(() => this.connect(c), wait);
  }

  private request(c: Conn, id: string) {
    const sub = this.subs.get(id);
    if (!sub || !c.open) return;
    const filter = c.synced.has(id) && c.lastSeen ? { ...sub.filter, since: c.lastSeen - SINCE_MARGIN } : sub.filter;
    c.ws!.send(JSON.stringify(['REQ', id, filter]));
  }

  private enqueue(c: Conn, e: NostrEvent) {
    if (c.blocked || c.queue.some((q) => q.id === e.id)) return;
    c.queue.push(e);
    if (c.queue.length > MAX_QUEUE) c.queue.shift();
    this.drain(c);
  }

  private drain(c: Conn) {
    clearTimeout(c.drainTimer);
    if (!c.open || c.blocked || !c.queue.length) return;
    const now = Date.now();
    if (now < c.pausedUntil) { c.drainTimer = setTimeout(() => this.drain(c), c.pausedUntil - now); return; }
    c.tokens = Math.min(BURST, c.tokens + ((now - c.refilled) / 1000) * RATE);
    c.refilled = now;
    while (c.tokens >= 1 && c.queue.length && c.ws?.readyState === 1) {
      c.ws.send(JSON.stringify(['EVENT', c.queue.shift()]));
      c.tokens--;
    }
    if (c.queue.length) c.drainTimer = setTimeout(() => this.drain(c), 1000 / RATE);
  }

  publish(e: NostrEvent) { for (const c of this.conns.values()) this.enqueue(c, e); }
  publishTo(url: string, e: NostrEvent) { const c = this.conns.get(url); if (c) this.enqueue(c, e); }

  subscribe(sub: Sub) {
    const id = `rx${this.nextId++}`;
    this.subs.set(id, sub);
    for (const c of this.conns.values()) this.request(c, id);
    return {
      close: () => {
        this.subs.delete(id);
        for (const c of this.conns.values()) { c.synced.delete(id); if (c.open) c.ws!.send(JSON.stringify(['CLOSE', id])); }
      },
    };
  }

  private status() { this.onStatus([...this.conns.values()].filter((c) => c.open).length, this.conns.size); }
}
