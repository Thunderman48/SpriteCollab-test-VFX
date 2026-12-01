// High-resolution effects layer: a second canvas over the arena, drawn at the screen's real resolution with
// smooth shapes, gradients and additive glow (the arena canvas itself stays pixel art). New effects that should
// look modern rather than retro go here. Coordinates are arena pixels (640 × 360), like everything else.

const W = 640;
const H = 360;

export const HD = { canvas: null, ctx: null, list: [], scale: 1 };

export function initHD(canvas) {
  HD.canvas = canvas;
  HD.ctx = canvas.getContext('2d');
}

export function addHD(fx) {
  HD.list.push(fx);
  return fx;
}

export function clearHD() {
  HD.list = [];
}

export function updateHD(dt) {
  for (const f of HD.list) f.update(dt);
  HD.list = HD.list.filter((f) => !f.dead);
}

/** Draw every HD effect; (sx, sy) is the screen shake of this frame, in arena pixels. */
export function renderHD(sx = 0, sy = 0) {
  const cv = HD.canvas;
  if (!cv) return;
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const w = Math.round(cv.clientWidth * dpr);
  const h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const ctx = HD.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!HD.list.length) return;
  HD.scale = w / W;
  ctx.setTransform(HD.scale, 0, 0, h / H, sx * HD.scale, sy * HD.scale);
  ctx.imageSmoothingEnabled = true;
  for (const f of HD.list) {
    ctx.save();
    f.draw(ctx);
    ctx.restore();
  }
}

// ---------- building blocks ----------

/** A water droplet: glossy ball that flies out, falls a little and fades. */
export class Droplet {
  constructor(x, y, vx, vy, r = 1.6, life = 0.5, color = [90, 190, 255]) {
    Object.assign(this, { x, y, vx, vy, r, life, color, t: 0, dead: false });
  }
  update(dt) {
    this.t += dt;
    this.x += this.vx * dt;
    this.y += this.vy * dt;
    this.vy += 140 * dt; // gravity
    this.vx *= Math.exp(-dt * 2);
    if (this.t >= this.life) this.dead = true;
  }
  draw(ctx) {
    const k = 1 - this.t / this.life;
    const [r, g, b] = this.color;
    const rad = this.r * (0.6 + 0.4 * k);
    const grd = ctx.createRadialGradient(this.x - rad * 0.35, this.y - rad * 0.35, 0, this.x, this.y, rad);
    grd.addColorStop(0, `rgba(255,255,255,${0.95 * k})`);
    grd.addColorStop(0.35, `rgba(${r},${g},${b},${0.85 * k})`);
    grd.addColorStop(1, `rgba(${r * 0.4},${g * 0.5},${b * 0.8},0)`);
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(this.x, this.y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** An expanding ring on the ground (flattened for the top-down view). */
export class Ring {
  constructor(x, y, r0, r1, life = 0.4, color = [120, 210, 255], width = 2) {
    Object.assign(this, { x, y, r0, r1, life, color, width, t: 0, dead: false });
  }
  update(dt) {
    this.t += dt;
    if (this.t >= this.life) this.dead = true;
  }
  draw(ctx) {
    const k = this.t / this.life;
    const e = 1 - (1 - k) * (1 - k);
    const r = this.r0 + (this.r1 - this.r0) * e;
    const [cr, cg, cb] = this.color;
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = `rgba(${cr},${cg},${cb},${0.9 * (1 - k)})`;
    ctx.lineWidth = this.width * (1 - k * 0.6);
    ctx.shadowColor = `rgba(${cr},${cg},${cb},0.9)`;
    ctx.shadowBlur = 6 * HD.scale;
    ctx.beginPath();
    ctx.ellipse(this.x, this.y, r, r * 0.55, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

/** A soft flash of light. */
export class Glow {
  constructor(x, y, r, life = 0.3, color = [140, 220, 255]) {
    Object.assign(this, { x, y, r, life, color, t: 0, dead: false });
  }
  update(dt) {
    this.t += dt;
    if (this.t >= this.life) this.dead = true;
  }
  draw(ctx) {
    const k = 1 - this.t / this.life;
    const [r, g, b] = this.color;
    ctx.globalCompositeOperation = 'lighter';
    const grd = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, this.r * (1.2 - 0.2 * k));
    grd.addColorStop(0, `rgba(255,255,255,${0.8 * k})`);
    grd.addColorStop(0.3, `rgba(${r},${g},${b},${0.55 * k})`);
    grd.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.r * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** A splash: glow, a ring of water and droplets thrown outwards. */
export function splash(x, y, size = 1) {
  addHD(new Glow(x, y, 16 * size, 0.28));
  addHD(new Ring(x, y + 4, 4 * size, 26 * size, 0.45, [120, 210, 255], 2.2 * size));
  const n = Math.round(10 + 10 * size);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const v = (60 + Math.random() * 110) * size;
    addHD(new Droplet(x, y, Math.cos(a) * v, Math.sin(a) * v * 0.7 - 50 * size, (1.1 + Math.random() * 1.4) * Math.sqrt(size), 0.35 + Math.random() * 0.35));
  }
}

// ---------- Water Shuriken ----------

let STAR = null;
/**
 * Smooth water shuriken art (made once, 256 px): four swept blades of water with a deep-blue rim,
 * a bright cyan body, glossy highlights and a ring-shaped core.
 */
export function shurikenArt() {
  if (STAR) return STAR;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.translate(S / 2, S / 2);
  const R = S * 0.44;
  const blades = (r, w, sweep = 0.55) => {
    g.beginPath();
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const p = (ang, rad) => [Math.cos(ang) * rad, Math.sin(ang) * rad];
      const [x0, y0] = p(a - 0.95, w);
      const [tx, ty] = p(a + sweep * 0.35, r);
      const [x1, y1] = p(a + 0.8, w);
      if (k === 0) g.moveTo(x0, y0);
      else g.lineTo(x0, y0);
      const [c1x, c1y] = p(a - 0.25, r * 0.72);
      const [c2x, c2y] = p(a + 0.45, r * 0.42);
      g.quadraticCurveTo(c1x, c1y, tx, ty);
      g.quadraticCurveTo(c2x, c2y, x1, y1);
    }
    g.closePath();
  };
  // Outer glow + rim
  g.shadowColor = 'rgba(80,190,255,0.9)';
  g.shadowBlur = S * 0.06;
  blades(R, R * 0.36);
  g.fillStyle = '#1550a8';
  g.fill();
  g.shadowBlur = 0;
  // Body: cyan water with a radial gradient
  blades(R * 0.93, R * 0.31);
  const body = g.createRadialGradient(0, 0, R * 0.1, 0, 0, R);
  body.addColorStop(0, '#e8fbff');
  body.addColorStop(0.3, '#7fd8ff');
  body.addColorStop(0.75, '#2f9cf0');
  body.addColorStop(1, '#1d6fd0');
  g.fillStyle = body;
  g.fill();
  // Glossy streaks along each blade
  g.globalCompositeOperation = 'lighter';
  blades(R * 0.7, R * 0.12, 0.9);
  g.fillStyle = 'rgba(200,245,255,0.45)';
  g.fill();
  g.globalCompositeOperation = 'source-over';
  // Ring-shaped core
  g.beginPath();
  g.arc(0, 0, R * 0.17, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  g.beginPath();
  g.arc(0, 0, R * 0.08, 0, Math.PI * 2);
  g.fillStyle = '#2a86e8';
  g.fill();
  return (STAR = c);
}

/** Draw the shuriken art spinning at (x, y) with the given radius (arena px). */
export function drawShuriken(ctx, x, y, radius, spin, alpha = 1, glow = 0) {
  const img = shurikenArt();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(spin);
  ctx.globalAlpha *= alpha;
  ctx.imageSmoothingEnabled = true;
  if (glow) {
    ctx.shadowColor = 'rgba(110,210,255,0.95)';
    ctx.shadowBlur = glow;
  }
  ctx.drawImage(img, -radius, -radius, radius * 2, radius * 2);
  ctx.restore();
}

/**
 * A flying Water Shuriken (follows its projectile): spinning water star with a glowing halo, a trail of
 * droplets and mist, and a splash where it lands. Ash-Greninja's are about twice as big.
 */
export class ShurikenShot {
  constructor(proj, big) {
    Object.assign(this, { proj, big, t: 0, dropT: 0, dead: false, x: proj.x, y: proj.y });
    this.radius = big ? 17 : 9;
  }
  update(dt) {
    this.t += dt;
    const p = this.proj;
    this.x = p.x;
    this.y = p.y;
    // trail: droplets + mist puffs behind it
    this.dropT -= dt;
    if (this.dropT <= 0 && !p.dead) {
      this.dropT = this.big ? 0.012 : 0.03;
      const back = p.angle + Math.PI;
      for (let i = 0; i < (this.big ? 2 : 1); i++) {
        const a = back + (Math.random() - 0.5) * 1.4;
        const v = 30 + Math.random() * 50;
        addHD(new Droplet(this.x + Math.cos(a) * this.radius * 0.6, this.y + Math.sin(a) * this.radius * 0.6, Math.cos(a) * v, Math.sin(a) * v - 10, this.big ? 1.6 : 1.1, 0.3 + Math.random() * 0.2));
      }
    }
    if (p.dead) {
      this.dead = true;
      splash(this.x, this.y, this.big ? 1.5 : 0.8);
    }
  }
  draw(ctx) {
    const r = this.radius;
    // halo
    ctx.globalCompositeOperation = 'lighter';
    const halo = ctx.createRadialGradient(this.x, this.y, r * 0.2, this.x, this.y, r * 1.7);
    halo.addColorStop(0, 'rgba(150,225,255,0.55)');
    halo.addColorStop(1, 'rgba(60,150,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(this.x, this.y, r * 1.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    // motion blur: two faded copies behind it
    const back = this.proj.angle + Math.PI;
    const spin = this.t * (this.big ? 16 : 20);
    for (const [d, a] of [[r * 0.9, 0.18], [r * 0.45, 0.35]]) drawShuriken(ctx, this.x + Math.cos(back) * d, this.y + Math.sin(back) * d, r, spin - d * 0.05, a);
    drawShuriken(ctx, this.x, this.y, r, spin, 1, (this.big ? 10 : 6) * HD.scale);
  }
}
