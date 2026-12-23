/** Particle layer drawn over the fight. Purely decorative: it never affects the game. */
interface Particle { x: number; y: number; vx: number; vy: number; life: number; max: number; size: number; color: string; gravity: number }
interface Shot { x: number; y: number; tx: number; ty: number; t: number; dur: number; color: string; size: number; label?: string }

const canvas = document.getElementById('fx') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
let particles: Particle[] = [];
let shots: Shot[] = [];
export const calm = matchMedia('(prefers-reduced-motion: reduce)');

function resize() {
  const d = Math.min(devicePixelRatio, 2);
  canvas.width = innerWidth * d; canvas.height = innerHeight * d;
  ctx.setTransform(d, 0, 0, d, 0, 0);
}
addEventListener('resize', resize); resize();

export const centre = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

export function burst(x: number, y: number, color: string | string[], count: number, power: number, gravity = 300) {
  if (calm.matches) return;
  for (let i = 0; i < count && particles.length < 600; i++) {
    const a = Math.random() * Math.PI * 2, v = power * (0.25 + Math.random() * 0.75);
    const max = 0.35 + Math.random() * 0.5;
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: max, max, gravity,
      size: 2 + Math.random() * 3.5, color: Array.isArray(color) ? color[i % color.length] : color });
  }
}

/** Something travelling from one element to another. With a label it is drawn as an atom. */
export function shoot(from: Element, to: Element, color: string, size = 5, label?: string) {
  if (calm.matches) return;
  const a = centre(from), b = centre(to);
  shots.push({ x: a.x, y: a.y, tx: b.x, ty: b.y, t: 0, dur: label ? 0.35 : 0.22, color, size, label });
}

export function drawFx(dt: number) {
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  shots = shots.filter((s) => {
    s.t += dt / s.dur;
    const k = Math.min(1, s.t), e = k * k * (3 - 2 * k);
    const x = s.x + (s.tx - s.x) * e, y = s.y + (s.ty - s.y) * e - Math.sin(k * Math.PI) * (s.label ? 18 : 0);
    ctx.fillStyle = s.color;
    ctx.beginPath(); ctx.arc(x, y, s.size, 0, 7); ctx.fill();
    if (s.label) {
      ctx.fillStyle = '#14232b'; ctx.font = '700 11px "Archivo Variable", sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.label, x, y + 0.5);
    }
    return s.t < 1;
  });
  particles = particles.filter((p) => {
    p.life -= dt; p.vy += p.gravity * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.life <= 0) return false;
    ctx.globalAlpha = p.life / p.max; ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    return true;
  });
  ctx.globalAlpha = 1;
}
export function clearFx() { particles = []; shots = []; ctx.clearRect(0, 0, innerWidth, innerHeight); }
