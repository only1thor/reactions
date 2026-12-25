/**
 * Keeps the browser's history in step with the screens, so a phone's back button moves around in the
 * game. The trail is the way up from the current screen to home, with one history entry per step.
 */
export interface Place<S extends string> { screen: S; room?: string }

/** Screens that open others below themselves. Any other change of screen takes the place of the current one. */
const OPENS: Record<string, (to: string) => boolean> = {
  home: () => true, menu: () => true, deck: (to) => to === 'opponent', join: (to) => to === 'intro',
};

export class Trail<S extends string> {
  private trail: Place<S>[];
  /** Moving through history takes a moment. Until then, further changes wait their turn. */
  private queue: (() => void)[] = [];
  private moving: ReturnType<typeof setTimeout> | undefined;
  private held = false;
  private onMove: (to: Place<S>) => void;
  private closeTop: () => boolean;

  /** `closeTop` closes whatever lies on top of the screen, and says whether there was anything. */
  constructor(root: S, onMove: (to: Place<S>) => void, closeTop: () => boolean) {
    this.onMove = onMove;
    this.closeTop = closeTop;
    const saved = history.state?.trail;
    this.trail = Array.isArray(saved) && saved.length ? saved : [{ screen: root }];
    history.replaceState({ trail: this.trail }, '');
    history.scrollRestoration = 'manual';
    addEventListener('popstate', (e) => this.moved(e.state?.trail));
  }

  get here(): Place<S> { return this.trail.at(-1)!; }

  go(to: Place<S>) {
    const same = (p: Place<S>) => p.screen === to.screen && p.room === to.room;
    const at = this.trail.findIndex(same), up = this.trail.length - 1 - at;
    if (at >= 0) {
      if (!up) return;
      this.trail = this.trail.slice(0, at + 1);
      this.run(() => this.move(-up));
    } else if (OPENS[this.here.screen]?.(to.screen)) {
      const trail = (this.trail = [...this.trail, to]);
      this.run(() => history.pushState({ trail }, ''));
    } else this.swap(to);
  }

  /** Puts another screen in place of this one. */
  swap(to: Place<S>) {
    const trail = (this.trail = [...this.trail.slice(0, -1), to]);
    this.run(() => history.replaceState({ trail }, ''));
  }

  /** The browser added an entry by itself, because a link was opened in this page. */
  added(url: string) {
    this.trail = [...this.trail, this.here];
    history.replaceState({ trail: this.trail }, '', url);
  }

  private run(step: () => void) { this.queue.push(step); this.flush(); }
  private flush() { while (!this.held && !this.moving && this.queue.length) this.queue.shift()!(); }
  private move(by: number) {
    // The timer is for a browser that never reports the move.
    this.moving = setTimeout(() => this.settle(), 1000);
    history.go(by);
  }
  private settle() { clearTimeout(this.moving); this.moving = undefined; this.flush(); }

  private moved(trail: Place<S>[] | undefined) {
    if (this.moving) return this.settle();
    if (!trail) return; // a link opened in this page, see added()
    // Return to the entry we were on rather than adding a new one: browsers skip entries made without a tap.
    // Closing something can itself change the screen, as after a finished match, so that has to wait for the return.
    const down = this.trail.length - trail.length;
    this.held = true;
    const closed = down > 0 && this.closeTop();
    this.held = false;
    if (closed) { this.queue.unshift(() => this.move(down)); return this.flush(); }
    this.trail = trail;
    this.onMove(this.here);
  }
}
