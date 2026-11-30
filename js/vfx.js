// Visual effects: animated particle sheets, beams, warning circles and floating text.
import { angleToDir } from './sprite.js';

/** Registry of loaded particle sheets / beams, filled by main.js. */
export const FX = { particles: {}, beams: {} };

// Light Ball sheets are white orbs with a thin coloured rim: tint them with their own colour.
// Earthquake_Ranger is a fiery-looking ring: recolour it as dust for ground moves.
const AUTO_TINT = { Earthquake_Ranger: '#b88848', Light_Ball_Green: '#48d030', Light_Ball_Blue: '#4898f8', Light_Ball_Pink: '#f870c0', Light_Ball_Purple: '#a050e8', Light_Ball_Yellow: '#f8d830', Light_Pink: '#f8a8d0', Light_Yellow: '#f8e040', Ice_Shard_Hit: '#a8dcff', Mud_Bomb_Hit: '#a07040', Smoke_Purple: '#9a50c8', Sludge: '#a050d0', Shadow_Force_Hit_Dark: '#8058c8', Thief_Hit_Dark: '#7a5090' };
const AUTO_ALPHA = { 'Protect.None': 0.55, 'Protect_Yellow.None': 0.55, 'Protect_Pink.None': 0.55, 'Protect_Blue.None': 0.55, 'Psycho_Cut.None': 0.7, 'Psycho_Cut_Hole.None': 0.6, 'Psycho_Boost_Front.None': 0.8, 'Dark_Pulse_Back.None': 0.75, 'Gunk_Shot_Hit.None': 0.8 };
// Sheets whose last frames are a grey smoke puff that reads as a grey square on the grass: stop before it.
const AUTO_FRAMES = { 'Fire_Fang_Hit.None': 4, 'Psycho_Shift_Hit.None': 21, 'Hit_Super_Effective.None': 5, 'Materialize.None': 7 };
const tintCache = new Map();
/** A recoloured copy of a particle sheet: white / grey pixels take the colour, shading is kept. */
function tintedSheet(sheet, color, amt) {
  const key = `${sheet.img.src || sheet.img.dataset?.k}|${color}|${amt}`;
  let t = tintCache.get(key);
  if (t) return t;
  const cv = document.createElement('canvas');
  cv.width = sheet.img.width;
  cv.height = sheet.img.height;
  const c = cv.getContext('2d');
  c.drawImage(sheet.img, 0, 0);
  // Colorize: each pixel keeps its brightness but takes the colour; the brightest cores stay white-hot.
  const n = parseInt(color.slice(1), 16);
  const cr = (n >> 16) & 255;
  const cg = (n >> 8) & 255;
  const cb = n & 255;
  const img = c.getImageData(0, 0, cv.width, cv.height);
  const d = img.data;
  // Dim sheets (a green dome) are stretched so their brightest pixels reach full colour.
  let top = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 128) top = Math.max(top, 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]);
  const gain = top ? Math.min(255 / top, 2) : 1;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const l = Math.min(((0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]) / 255) * gain, 1);
    const k = Math.min(1.25 * l, 1);
    const hot = l > 0.85 ? ((l - 0.85) / 0.15) * 0.6 : 0;
    const r = cr * k + (255 - cr * k) * hot;
    const g = cg * k + (255 - cg * k) * hot;
    const bl = cb * k + (255 - cb * k) * hot;
    d[i] = d[i] * (1 - amt) + r * amt;
    d[i + 1] = d[i + 1] * (1 - amt) + g * amt;
    d[i + 2] = d[i + 2] * (1 - amt) + bl * amt;
  }
  c.putImageData(img, 0, 0);
  t = { ...sheet, img: cv };
  tintCache.set(key, t);
  return t;
}

/**
 * One playing particle animation.
 * def: { fx, fps, scale, loop, alpha, blend, rotate, rotOffset, dirRows, spin }
 */
export class Effect {
  constructor(def, x, y, opts = {}) {
    this.def = def;
    this.sheet = FX.particles[def.fx];
    const tint = def.tint || AUTO_TINT[String(def.fx).split('.')[0]];
    if (this.sheet && tint) this.sheet = tintedSheet(this.sheet, tint, def.tintAmt ?? 1);
    this.x = x;
    this.y = y;
    this.vx = opts.vx || 0;
    this.vy = opts.vy || 0;
    this.follow = opts.follow || null; // entity with x,y
    this.ox = opts.ox || 0;
    this.oy = opts.oy || 0;
    this.layer = opts.layer || def.layer || 'over';
    this.scale = (opts.scale ?? 1) * (def.scale ?? 1);
    this.angle = opts.angle ?? 0;
    this.rot = 0;
    this.fps = def.fps || 20;
    this.loop = opts.loop ?? def.loop ?? false;
    this.life = opts.life ?? Infinity;
    // Solid sheets (the Protect dome, Psycho Cut's dark portal) are see-through unless the def says otherwise.
    this.alpha = opts.alpha ?? def.alpha ?? AUTO_ALPHA[def.fx] ?? 1;
    this.fadeOut = opts.fadeOut || 0;
    this.blend = def.blend || opts.blend || null;
    this.flipX = !!opts.flipX;
    this.t = 0;
    this.dead = !this.sheet;
    if (!this.sheet) console.warn('Missing particle', def.fx);
    // A one-frame sheet (a footprint, a fist print, the moon) played once would last a single tick: hold it, then fade.
    else if (this.sheet.frames <= 1 && !this.loop && this.life === Infinity) {
      this.loop = true;
      this.life = def.hold ?? 0.45;
      this.fadeOut = this.fadeOut || 0.2;
    }
  }

  /** Frames to play: `frames` in the def keeps only the first ones (Light Ball sheets grow into a flash). */
  get frameCount() {
    const cap = this.def.frames || AUTO_FRAMES[this.def.fx];
    return cap ? Math.min(cap, this.sheet.frames) : this.sheet.frames;
  }

  update(dt) {
    this.t += dt;
    if (this.follow) {
      this.x = this.follow.x + this.ox;
      this.y = this.follow.y + this.oy;
    } else {
      this.x += this.vx * dt;
      this.y += this.vy * dt;
    }
    if (this.def.spin) this.rot += this.def.spin * dt;
    if (this.t >= this.life) this.dead = true;
    if (!this.loop && this.t * this.fps >= this.frameCount) this.dead = true;
  }

  draw(ctx) {
    const s = this.sheet;
    let frame = Math.floor(this.t * this.fps);
    const n = this.frameCount;
    frame = this.loop ? frame % n : Math.min(frame, n - 1);
    let row = 0;
    let mirror = this.flipX;
    if (s.rows > 1 && this.def.dirRows !== false) {
      const dir = angleToDir(this.angle);
      if (s.rows >= 8) row = dir;
      else if (s.rows === 5) {
        // Dir5 sheets store Down..Up; the left-facing ones are mirrors.
        if (dir <= 4) row = dir;
        else {
          row = 8 - dir;
          mirror = !mirror;
        }
      }
    }
    let a = this.alpha;
    if (this.fadeOut && this.life !== Infinity) a *= Math.min(1, (this.life - this.t) / this.fadeOut);
    ctx.save();
    ctx.globalAlpha *= Math.max(0, a);
    if (this.blend) ctx.globalCompositeOperation = this.blend;
    ctx.translate(Math.round(this.x), Math.round(this.y));
    let r = this.rot;
    if (this.def.rotate) r += this.angle + ((this.def.rotOffset || 0) * Math.PI) / 180;
    if (r) ctx.rotate(r);
    if (mirror) ctx.scale(-1, 1);
    const w = s.fw * this.scale;
    const h = s.fh * this.scale;
    // anchor "bottom": the sheet's bottom edge sits on the effect's point (rising effects).
    const top = this.def.anchor === 'bottom' ? -h + (this.def.anchorPad || 0) * this.scale : -h / 2;
    ctx.drawImage(s.img, frame * s.fw, row * s.fh, s.fw, s.fh, -w / 2, top, w, h);
    ctx.restore();
  }
}

/**
 * Beam made of Tail (at the caster), stretched Body, and Head (far end).
 * RawAsset beam strips point down (+y), so we rotate by angle - 90deg.
 */
export class Beam {
  constructor(def, x, y, angle, opts = {}) {
    this.def = def;
    this.beam = FX.beams[def.set];
    // tint: recolour the whole beam (head, body, tail); tintAmt < 1 keeps a lighter core.
    if (this.beam && def.tint) {
      const b = this.beam;
      const amt = def.tintAmt ?? 0.8;
      this.beam = { ...b, head: tintedSheet(b.head, def.tint, amt), body: tintedSheet(b.body, def.tint, amt), tail: tintedSheet(b.tail, def.tint, amt) };
    }
    this.x = x;
    this.y = y;
    this.angle = angle;
    this.length = def.length;
    this.time = def.time;
    this.t = 0;
    this.layer = 'over';
    this.follow = opts.follow || null;
    this.ox = opts.ox || 0;
    this.oy = opts.oy || 0;
    this.dead = !this.beam;
  }

  update(dt) {
    this.t += dt;
    if (this.follow) {
      this.x = this.follow.x + this.ox;
      this.y = this.follow.y + this.oy;
    }
    if (this.t >= this.time) this.dead = true;
  }

  /** Current half-width in arena px, used for hit tests too. */
  get halfWidth() {
    const b = this.beam;
    return (b.body.fw * this.widthScale) / 2;
  }

  get widthScale() {
    const d = this.def;
    if (d.frameDriven) return d.width;
    const g = d.growTime || 0.1;
    const k = Math.min(1, this.t / g, (this.time - this.t) / g);
    return d.width * Math.max(0, k);
  }

  draw(ctx) {
    const b = this.beam;
    const d = this.def;
    const frame = d.frameDriven
      ? Math.min(b.frames - 1, Math.floor((this.t / this.time) * b.frames))
      : Math.floor(this.t * (d.fps || 20)) % b.frames;
    const ws = d.frameDriven ? d.width : this.widthScale;
    if (ws <= 0) return;
    ctx.save();
    ctx.translate(Math.round(this.x), Math.round(this.y));
    ctx.rotate(this.angle - Math.PI / 2);
    const { head, body, tail } = b;
    const L = this.length;
    const bw = body.fw * ws;
    if (d.tile) {
      // Repeat the body strip along the beam (e.g. Lightning's 128px segments).
      for (let y = 0; y < L; y += body.fh) {
        const h = Math.min(body.fh, L - y);
        ctx.drawImage(body.img, frame * body.fw, 0, body.fw, h, -bw / 2, y, bw, h);
      }
    } else {
      ctx.drawImage(body.img, frame * body.fw, 0, body.fw, body.fh, -bw / 2, 0, bw, L);
    }
    if (tail.fw > 2) {
      const tw = tail.fw * ws;
      const th = tail.fh * ws;
      ctx.drawImage(tail.img, frame * tail.fw, 0, tail.fw, tail.fh, -tw / 2, -th / 2, tw, th);
    }
    const hw = head.fw * ws;
    const hh = head.fh * Math.max(0.6, ws);
    ctx.drawImage(head.img, frame * head.fw, 0, head.fw, head.fh, -hw / 2, L - 1, hw, hh);
    ctx.restore();
  }
}

/** Ground warning circle for area attacks. */
export class Telegraph {
  constructor(x, y, radius, time, color = '255,70,70') {
    Object.assign(this, { x, y, radius, time, color, t: 0, layer: 'ground', dead: false });
  }
  update(dt) {
    this.t += dt;
    if (this.t >= this.time) this.dead = true;
  }
  draw(ctx) {
    const k = Math.min(1, this.t / this.time);
    const pulse = 0.55 + 0.45 * Math.sin(this.t * 22);
    ctx.save();
    ctx.translate(this.x, this.y);
    ctx.scale(1, 0.6);
    ctx.fillStyle = `rgba(${this.color},${0.12 + 0.18 * k})`;
    ctx.beginPath();
    ctx.arc(0, 0, this.radius * k, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = `rgba(${this.color},${0.5 + 0.4 * pulse})`;
    ctx.beginPath();
    ctx.arc(0, 0, this.radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

/** Damage numbers etc. in the PMD text font (12px = one line of PMD text). */
export class FloatText {
  constructor(text, x, y, color = '#f8f8f8', big = false) {
    Object.assign(this, { text, x, y, color, big, t: 0, time: 0.9, layer: 'text', dead: false });
  }
  update(dt) {
    this.t += dt;
    if (this.t > 0.15) this.y -= 20 * dt;
    if (this.t >= this.time) this.dead = true;
  }
  draw(ctx) {
    const a = Math.min(1, (this.time - this.t) / 0.25);
    const size = this.big ? 24 : 12;
    const px = size / 12;
    const hop = this.t < 0.15 ? -Math.sin((this.t / 0.15) * Math.PI) * 4 : 0;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.font = `${size}px PMD, Galmuri11`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const w = ctx.measureText(this.text).width;
    const x = Math.round(this.x - w / 2);
    const y = Math.round(this.y + hop);
    ctx.fillStyle = '#000';
    ctx.fillText(this.text, x + px, y);
    ctx.fillText(this.text, x, y + px);
    ctx.fillText(this.text, x + px, y + px);
    ctx.fillStyle = this.color;
    ctx.fillText(this.text, x, y);
    ctx.restore();
  }
}

/** PMD: Origins banner font (assets/ui/banner.png + banner.json, built by tools/build-ui.py). */
export class BannerFont {
  constructor(img, meta) {
    this.img = img;
    this.meta = meta;
    // Black copy for the drop shadow.
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = '#000';
    g.fillRect(0, 0, c.width, c.height);
    this.shadow = c;
  }

  width(text) {
    let w = 0;
    for (const ch of text) w += ch === ' ' ? this.meta.space : (this.meta.glyphs[ch]?.[1] ?? this.meta.space) + 1;
    return w;
  }

  /** Draw centred on (cx, cy) in the current canvas transform. */
  draw(ctx, text, cx, cy, scale = 1, alpha = 1) {
    const h = this.meta.height;
    let x = Math.round(cx - (this.width(text) * scale) / 2);
    const y = Math.round(cy - (h * scale) / 2);
    ctx.save();
    ctx.globalAlpha = alpha;
    for (const ch of text) {
      const g = this.meta.glyphs[ch];
      if (!g) {
        x += this.meta.space * scale;
        continue;
      }
      const [sx, w, gh] = g;
      ctx.drawImage(this.shadow, sx, 0, w, gh, x + scale, y + scale, w * scale, gh * scale);
      ctx.drawImage(this.img, sx, 0, w, gh, x, y, w * scale, gh * scale);
      x += (w + 1) * scale;
    }
    ctx.restore();
  }

  /** Render text into a <canvas> element sized in CSS game pixels (--u), optionally scaled up. */
  toCanvas(cv, text, scale = 1) {
    cv.width = this.width(text) + 2;
    cv.height = this.meta.height + 2;
    const ctx = cv.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    this.draw(ctx, text, (cv.width - 1) / 2, (cv.height - 1) / 2);
    cv.style.width = `calc(${cv.width * scale} * var(--u))`;
    cv.style.height = `calc(${cv.height * scale} * var(--u))`;
  }
}
