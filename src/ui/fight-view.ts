/** Plays a Fight in real time: steps the engine and draws each event it reports. */
import type { CardId } from '../game/cards.ts';
import { DECAY_START, Fight, TICK, type FightEvent, type Side } from '../game/fight.ts';
import { burst, calm, centre, clearFx, drawFx, shoot } from './fx.ts';
import { atom, colorOf, tile } from './tile.ts';


export function playFight(root: HTMLElement, fight: Fight, foeName: string, round: number, speed: number,
  onSpeed: (s: number) => void, onDone: () => void) {
  const sideHtml = (s: Side, name: string) => {
    const vitals = `<div class="vitals"><div class="who">${name}</div>
      <div class="status"></div>
      <div class="hp"><i class="lag"></i><i class="fill"></i><i class="shield"></i><span></span></div></div>`;
    const row = `<div class="row">${fight.sides[s].cards.map((c, i) => c
      ? tile(c.id, { small: true, attrs: `data-slot="${i}" tabindex="-1"`, extra: '<i class="cool"></i>' })
      : '<div class="slot"></div>').join('')}<div class="water"></div></div>`;
    const beaker = '<div class="beaker" aria-label="Beaker"></div>';
    return `<section class="side s${s}" data-side="${s}">${s === 1 ? vitals + row + beaker : beaker + row + vitals}</section>`;
  };
  root.innerHTML = `<div class="fight">
    <header class="fight-head"><b>Round ${round}</b><span class="clock">0s</span>
      <div class="speeds" role="group" aria-label="Speed">
        ${[0, 1, 2, 4].map((v) => `<button data-speed="${v}">${v === 0 ? 'Pause' : v + '×'}</button>`).join('')}
        <button data-skip>Skip</button></div></header>
    ${sideHtml(1, foeName)}
    <div class="arena"><div class="callout" aria-live="polite"></div></div>
    ${sideHtml(0, 'You')}</div>`;

  const $ = <T extends HTMLElement>(sel: string, from: ParentNode = root) => from.querySelector<T>(sel)!;
  const stage = $('.fight'), callout = $('.callout'), clock = $('.clock');
  const ui = ([0, 1] as Side[]).map((s) => {
    const el = $(`.s${s}`);
    return {
      el, hp: $('.hp', el), fill: $('.fill', el), lag: $('.lag', el), shield: $('.shield', el), text: $('.hp span', el),
      status: $('.status', el), water: $('.water', el), beaker: $('.beaker', el), row: $('.row', el),
      tiles: fight.sides[s].cards.map((_, i) => el.querySelector<HTMLElement>(`[data-slot="${i}"]`)),
      statusKey: '', beakerKey: '',
    };
  });

  const slotEl = (s: Side, slot?: number) => (slot !== undefined && ui[s].tiles[slot]) || ui[s].beaker;

  /** A number that drifts up and fades. */
  function float(s: Side, text: string, kind: string) {
    const el = document.createElement('span');
    el.className = `float ${kind}`; el.textContent = text;
    el.style.left = `${12 + Math.random() * 70}%`;
    ui[s].row.append(el);
    setTimeout(() => el.remove(), 900);
  }
  function call(name: string, sub: string, side: Side) {
    const el = document.createElement('div');
    el.className = `call from${side}`;
    el.innerHTML = `<b>${name}</b><span>${sub}</span>`;
    callout.append(el);
    while (callout.children.length > 3) callout.firstElementChild!.remove();
    setTimeout(() => el.remove(), 1900 / Math.max(1, speed) + 300);
  }
  function pulse(el: Element, name: string) {
    el.classList.remove(name); void (el as HTMLElement).offsetWidth; el.classList.add(name);
  }

  function show(e: FightEvent) {
    switch (e.kind) {
      case 'activate': pulse(slotEl(e.side, e.slot), 'fire'); break;
      case 'atom': shoot(slotEl(e.side, e.slot), ui[e.side].beaker, colorOf(e.card), 10, e.card); break;
      case 'reaction': {
        call(e.recipe.name, e.recipe.formula, e.side);
        const p = centre(ui[e.side].beaker);
        burst(p.x, p.y, Object.keys(e.recipe.needs).map((k) => colorOf(k as CardId)), 26, 190);
        break;
      }
      case 'damage':
        if (e.source !== 'Poison' && e.source !== 'Burn') {
          const color = e.slot !== undefined && fight.sides[e.side].cards[e.slot] ? colorOf(fight.sides[e.side].cards[e.slot]!.id) : '#fff';
          shoot(slotEl(e.side, e.slot), ui[e.target].hp, color, Math.min(12, 3 + e.amount / 5));
        }
        float(e.target, `${e.amount}`, `hit ${e.source.toLowerCase().split(' ')[0]}${e.amount >= 20 ? ' big' : ''}`);
        break;
      case 'explode': {
        call('Explosion', `${e.amount} damage at water level ${e.level}`, e.side);
        const target = e.side === 0 ? 1 : 0;
        const p = centre(ui[target].row);
        burst(p.x, p.y, ['#fff3c4', '#ffb03a', '#f0603f', '#6fc3ee'], 60 + e.level * 60, 260 + e.level * 130);
        if (!calm.matches) { pulse(stage, 'shake'); pulse(ui[target].row, 'flash'); }
        break;
      }
      case 'shield': float(e.side, `+${e.amount}`, 'gain-shield'); pulse(ui[e.side].hp, 'guard'); break;
      case 'heal': float(e.side, `+${e.amount}`, 'gain-heal'); break;
      case 'burn': { shoot(slotEl(e.side, e.slot), ui[e.target].row, '#ff7a3d', 6); break; }
      case 'poison': { shoot(slotEl(e.side, e.slot), ui[e.target].row, '#9ad14b', 6); break; }
      case 'dissolve': { float(e.target, `−${e.amount} Shield`, 'dissolved'); break; }
      case 'flood': { const p = centre(ui[e.target].row); burst(p.x, p.y, ['#3d9bd1', '#8fd3f5'], 40, 220, 500); break; }
      case 'smother': pulse(ui[e.target].row, 'smoke'); break;
      case 'decay': call('Decay', 'Both sides now take rising damage', 0); break;
    }
  }

  let lag = [1, 1];
  function paint(frac: number, dt: number) {
    clock.textContent = `${Math.floor(fight.time)}s`;
    clock.classList.toggle('late', fight.time >= DECAY_START);
    for (const s of [0, 1] as Side[]) {
      const st = fight.sides[s], u = ui[s];
      const hp = Math.max(0, st.hp) / st.maxHp;
      lag[s] = Math.max(hp, lag[s] - dt * 0.35);
      u.fill.style.transform = `scaleX(${hp})`;
      u.lag.style.transform = `scaleX(${lag[s]})`;
      u.shield.style.transform = `scaleX(${Math.min(1, st.shield / st.maxHp)})`;
      u.text.textContent = `${Math.max(0, st.hp)}${st.shield ? ` + ${st.shield} Shield` : ''}`;
      const status = [st.burn && ['burn', `Burn ${st.burn}`], st.poison && ['poison', `Poison ${st.poison}`],
        st.flood && ['flood', `Water ${st.flood}`], st.smothered > 0 && ['smother', 'Smothered']].filter(Boolean) as string[][];
      const key = status.join();
      if (key !== u.statusKey) { u.statusKey = key; u.status.innerHTML = status.map(([c, t]) => `<span class="chip ${c}">${t}</span>`).join(''); }
      u.water.style.transform = `translateY(${100 - st.flood * 28}%)`;
      const atoms = (Object.entries(st.beaker) as [CardId, number][]).filter(([, n]) => n > 0);
      const bkey = atoms.join();
      if (bkey !== u.beakerKey) {
        u.beakerKey = bkey;
        u.beaker.innerHTML = atoms.map(([id, n]) => atom(id, n)).join('');
      }
      const gain = fight.over ? 0 : frac * TICK * fight.speed(s);
      st.cards.forEach((c, i) => {
        if (c?.cooldown) ($('.cool', u.tiles[i]!)).style.transform = `scaleY(${1 - Math.min(1, (c.progress + gain) / c.cooldown)})`;
      });
    }
  }

  let last = performance.now(), acc = 0, ended = 0, stopped = false;
  const finish = () => { if (stopped) return; stopped = true; clearFx(); onDone(); };
  function setSpeed(v: number) {
    speed = v;
    root.querySelectorAll('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', String(Number((b as HTMLElement).dataset.speed) === v)));
  }
  setSpeed(speed);
  stage.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.dataset.speed) { setSpeed(Number(b.dataset.speed)); if (speed) onSpeed(speed); }
    if ('skip' in b.dataset) { fight.run(); finish(); }
  });

  function frame(now: number) {
    if (stopped) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!fight.over) {
      acc += dt * speed;
      while (acc >= TICK && !fight.over) { acc -= TICK; for (const e of fight.step()) show(e); }
    } else if ((ended += dt) > 1.3) return finish();
    paint(acc / TICK, dt);
    drawFx(dt);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
