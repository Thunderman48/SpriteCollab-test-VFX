// Input for up to 4 players: keyboard layouts, gamepads (controller N = player N) and
// touch (screen split into halves for 1-2 humans, quarters for 3-4).

export const KEYMAP = [
  { name: 'WASD', up: ['KeyW'], down: ['KeyS'], left: ['KeyA'], right: ['KeyD'], dodge: ['Space', 'KeyF'], swap: ['KeyE'], mega: ['KeyQ'], dodgeLabel: 'Space', swapLabel: 'E', megaLabel: 'Q' },
  { name: '←↑→↓', up: ['ArrowUp'], down: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'], dodge: ['Enter', 'Slash'], swap: ['ShiftRight', 'Period'], mega: ['ControlRight', 'Comma'], dodgeLabel: 'Enter', swapLabel: 'Right Shift', megaLabel: 'Right Ctrl' },
  { name: 'IJKL', up: ['KeyI'], down: ['KeyK'], left: ['KeyJ'], right: ['KeyL'], dodge: ['KeyO'], swap: ['KeyU'], mega: ['KeyH'], dodgeLabel: 'O', swapLabel: 'U', megaLabel: 'H' },
  { name: 'Num 8456', up: ['Numpad8'], down: ['Numpad5', 'Numpad2'], left: ['Numpad4'], right: ['Numpad6'], dodge: ['Numpad0'], swap: ['NumpadDecimal'], mega: ['NumpadAdd'], dodgeLabel: 'Num 0', swapLabel: 'Num .', megaLabel: 'Num +' },
];

const JOY_RADIUS = 46; // CSS px from the joystick's centre for full deflection (scaled with the joystick)
const DEAD = 0.25;

export class Input {
  constructor(root) {
    this.root = root;
    this.down = new Set();
    this.players = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, _dodge: false, _swap: false, _mega: false, touch: null, pad: null }));
    this.listeners = [];
    this.touchMode = matchMedia('(pointer: coarse)').matches;
    this.humans = [0, 1];
    this.padPrev = {};

    addEventListener('keydown', (e) => {
      // Typing in a text box (the Pokémon search) isn't game input; Escape / Enter leave the box.
      if (e.target?.tagName === 'INPUT') {
        if (e.code === 'Escape' || e.code === 'Enter') e.target.blur();
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Tab'].includes(e.code)) e.preventDefault();
      if (!this.down.has(e.code)) this.listeners.forEach((fn) => fn(e.code));
      this.down.add(e.code);
      if (e.repeat) return;
      KEYMAP.forEach((m, i) => {
        if (m.dodge.includes(e.code)) this.players[i]._dodge = true;
        if (m.swap.includes(e.code)) this.players[i]._swap = true;
        if (m.mega.includes(e.code)) this.players[i]._mega = true;
      });
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());

    this.setupTouch(root);
  }

  onKey(fn) {
    this.listeners.push(fn);
  }

  // ---------- touch ----------
  setupTouch(root) {
    this.zone = root.querySelector('.touch-zone');
    this.joyEls = [0, 1, 2, 3].map((i) => {
      const base = document.createElement('div');
      base.className = `joy joy-p${i + 1}`;
      base.innerHTML = '<div class="knob"></div>';
      root.appendChild(base);
      return base;
    });
    const mkBtn = (i, kind) => {
      const b = document.createElement('button');
      b.className = `touch-btn ${kind}-btn`;
      // Round button: pixel icon + small label (icons from tools/build-ui.py).
      const ico = { dodge: 'icon-dash', swap: 'icon-switch-blue', mega: 'icon-mega' }[kind];
      b.innerHTML = `<img class="tb-ico" src="assets/ui/${ico}.png" alt=""><span class="tb-label">${{ dodge: 'Dodge', swap: 'Switch', mega: 'Mega' }[kind]}</span>`;
      b.setAttribute('aria-label', `Player ${i + 1} ${kind}`);
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.players[i]['_' + kind] = true;
        b.classList.add('pressed');
        setTimeout(() => b.classList.remove('pressed'), 120);
      });
      root.appendChild(b);
      return b;
    };
    this.btns = [0, 1, 2, 3].map((i) => ({ dodge: mkBtn(i, 'dodge'), swap: mkBtn(i, 'swap'), mega: mkBtn(i, 'mega') }));
    this.megaReady = [false, false, false, false];
    this.safe = document.createElement('div');
    this.safe.className = 'safe-probe';
    root.appendChild(this.safe);
    addEventListener('resize', () => this.layout());

    const lastTap = [0, 0, 0, 0];
    this.zone.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      this.touchMode = true;
      document.body.classList.add('touch');
      const i = this.slotAt(e.clientX, e.clientY);
      if (i == null) return;
      const p = this.players[i];
      if (p.touch) return;
      const now = performance.now();
      if (now - lastTap[i] < 280) p._dodge = true; // double-tap = dodge
      lastTap[i] = now;
      // The joystick stays where it is: touching anywhere in your area steers from its centre.
      const r = this.joyEls[i].getBoundingClientRect();
      p.touch = { id: e.pointerId, ox: r.left + r.width / 2, oy: r.top + r.height / 2, rad: r.width * 0.38 || JOY_RADIUS };
      this.zone.setPointerCapture?.(e.pointerId);
      this.steer(i, e.clientX, e.clientY);
      e.preventDefault();
    });
    this.zone.addEventListener('pointermove', (e) => {
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (!p.touch || p.touch.id !== e.pointerId) continue;
        this.steer(i, e.clientX, e.clientY);
      }
      e.preventDefault();
    });
    const end = (e) => {
      for (let i = 0; i < 4; i++) {
        const p = this.players[i];
        if (p.touch && p.touch.id === e.pointerId) {
          p.touch = null;
          p.x = 0;
          p.y = 0;
          this.joyEls[i].classList.remove('active');
          this.joyEls[i].firstChild.style.transform = '';
        }
      }
    };
    this.zone.addEventListener('pointerup', end);
    this.zone.addEventListener('pointercancel', end);
  }

  /**
   * Which human player owns a screen point: the whole screen for 1 human, halves for 2,
   * quarters for 3-4 (order: bottom-left, bottom-right, top-left, top-right).
   */
  slotAt(x, y) {
    const h = this.humans;
    if (h.length === 1) return h[0]; // one human: the whole screen is theirs
    const left = x < innerWidth / 2;
    if (h.length <= 2) return left ? h[0] : h[1] ?? null;
    const top = y < innerHeight / 2;
    return h[(top ? 2 : 0) + (left ? 0 : 1)] ?? null;
  }

  setLabels(dodge, swap, mega = 'Mega') {
    this.btns.forEach((b) => {
      b.dodge.lastChild.textContent = dodge;
      b.swap.lastChild.textContent = swap;
      b.mega.lastChild.textContent = mega;
    });
  }

  /** The Mega button shows only while that player's Pokémon on the field can Mega Evolve. */
  setMegaReady(i, on) {
    if (this.megaReady[i] === on) return;
    this.megaReady[i] = on;
    this.btns[i].mega.hidden = !on || !this.humans.includes(i);
  }

  /** Called when a battle starts: which slots are humans, and whether Switch is used. */
  setHumans(slots, teams, canSwitch) {
    this.humans = slots;
    const quad = slots.length > 2;
    document.body.dataset.touchLayout = quad ? 'quad' : slots.length === 1 ? 'single' : 'half';
    this.btns.forEach((b, i) => {
      const k = slots.indexOf(i);
      const on = k >= 0;
      const pos = quad ? ['bl', 'br', 'tl', 'tr'][k] : ['l', 'r'][k];
      const joy = this.joyEls[i];
      joy.dataset.pos = on ? pos : '';
      joy.classList.toggle('t0', teams[i] === 0);
      joy.classList.toggle('t1', teams[i] === 1);
      joy.classList.remove('active');
      joy.firstChild.style.transform = '';
      for (const [kind, el] of Object.entries(b)) {
        el.hidden = !on || (kind === 'swap' && !canSwitch) || (kind === 'mega' && !this.megaReady[i]);
        el.dataset.pos = pos || '';
        el.classList.toggle('t0', teams[i] === 0);
        el.classList.toggle('t1', teams[i] === 1);
        if (kind === 'swap') el.firstChild.src = `assets/ui/icon-switch-${teams[i] === 1 ? 'pink' : 'blue'}.png`;
      }
    });
    this.layout();
  }

  /**
   * Place the touch controls. Each human gets an area (whole screen / half / quarter). The joystick (150 px) sits
   * in the area's outer corner; the Dodge button (84 px) on the other side — the screen's bottom-right corner
   * with one player, the inner edge of the area otherwise — with Switch and Mega (56 px) fanned around it,
   * towards the middle of the area. Top players' controls hang just under the HUD and fan downwards.
   */
  layout() {
    const slots = this.humans || [];
    if (!slots.length) return;
    const quad = slots.length > 2;
    const s = quad ? 0.7 : 1;
    const J = 150 * s;
    const D = 84 * s;
    const B = 56 * s;
    const cs = getComputedStyle(this.safe);
    const inset = (k) => parseFloat(cs[k]) || 0;
    const L = Math.max(16, inset('paddingLeft'));
    const R = Math.max(16, inset('paddingRight'));
    const Bm = Math.max(12, inset('paddingBottom'));
    const vw = innerWidth;
    const vh = innerHeight;
    const hud = document.getElementById('hud');
    const hudBottom = hud ? hud.getBoundingClientRect().bottom : 70;
    const place = (el, cx, cy, size) => {
      Object.assign(el.style, { left: `${Math.round(cx - size / 2)}px`, top: `${Math.round(cy - size / 2)}px`, width: `${Math.round(size)}px`, height: `${Math.round(size)}px` });
      el.style.setProperty('--s', String(s));
    };
    slots.forEach((i, k) => {
      const left = quad ? k % 2 === 0 : k === 0; // which side of the screen this player's area is on
      const top = quad && k >= 2;
      const x0 = left ? 0 : vw / 2;
      const x1 = slots.length === 1 ? vw : left ? vw / 2 : vw;
      // joystick: outer corner
      const jx = left ? L + J / 2 : vw - R - J / 2;
      const jy = top ? hudBottom + 6 + J / 2 : (quad && !top ? vh : vh) - Bm - J / 2;
      place(this.joyEls[i], jx, jy, J);
      // Dodge: far side of the area
      const solo = slots.length === 1;
      const dx = solo ? vw - R - 24 - D / 2 : left ? x1 - 34 * s - D / 2 : x0 + 34 * s + D / 2;
      const dy = top ? jy + (J - D) * 0.3 : solo ? vh - Bm - 14 - D / 2 : jy + (J - D) * 0.3;
      const b = this.btns[i];
      place(b.dodge, dx, dy, D);
      // Switch and Mega: around Dodge, towards the middle of the area and away from the screen edge
      const hs = dx > (x0 + x1) / 2 ? -1 : 1;
      const vs = top ? 1 : -1;
      const d = D / 2 + B / 2 + 10 * s;
      const at = (deg) => [dx + hs * d * Math.cos((deg * Math.PI) / 180), dy + vs * d * Math.sin((deg * Math.PI) / 180)];
      const [sx, sy] = at(18);
      const [mx, my] = at(78);
      place(b.swap, sx, sy, B);
      place(b.mega, mx, my, B);
    });
  }

  /** Direction from the fixed joystick's centre to the finger (full speed beyond its radius). */
  steer(i, x, y) {
    const p = this.players[i];
    const R = p.touch.rad;
    let dx = x - p.touch.ox;
    let dy = y - p.touch.oy;
    const len = Math.hypot(dx, dy);
    if (len > R) {
      dx = (dx / len) * R;
      dy = (dy / len) * R;
    }
    // A tiny dead zone so a tap on the knob doesn't twitch the Pokémon.
    const k = len < R * 0.15 ? 0 : 1;
    p.x = (dx / R) * k;
    p.y = (dy / R) * k;
    const el = this.joyEls[i];
    el.classList.add('active');
    el.firstChild.style.transform = `translate(${dx}px, ${dy}px)`;
  }

  // ---------- gamepads ----------
  /** Poll controllers every frame: menu keys for the UI, and movement/buttons for fights. */
  pollPads() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < 4; i++) {
      const gp = pads[i];
      const p = this.players[i];
      if (!gp) {
        p.pad = null;
        continue;
      }
      const btn = (n) => !!gp.buttons[n]?.pressed;
      let x = gp.axes[0] || 0;
      let y = gp.axes[1] || 0;
      if (Math.hypot(x, y) < DEAD) x = y = 0;
      if (btn(14)) x = -1;
      if (btn(15)) x = 1;
      if (btn(12)) y = -1;
      if (btn(13)) y = 1;
      p.pad = { x, y };
      const prev = this.padPrev[i] || {};
      const now = { a: btn(0), b: btn(1), x: btn(2), y: btn(3), lb: btn(4), rb: btn(5), start: btn(9), up: y < -0.6, down: y > 0.6, left: x < -0.6, right: x > 0.6 };
      const edge = (k) => now[k] && !prev[k];
      if (edge('a') || edge('rb')) p._dodge = true;
      if (edge('y') || edge('lb')) p._swap = true;
      if (edge('x')) p._mega = true;
      // Menu navigation with any controller.
      const emit = (code) => this.listeners.forEach((fn) => fn(code));
      if (edge('up')) emit('ArrowUp');
      if (edge('down')) emit('ArrowDown');
      if (edge('left')) emit('ArrowLeft');
      if (edge('right')) emit('ArrowRight');
      if (edge('a')) emit('PadConfirm');
      if (edge('b')) emit('Escape');
      if (edge('start')) emit('KeyP');
      this.padPrev[i] = now;
    }
  }

  /** Snapshot of player i's controls for this frame. */
  read(i) {
    const p = this.players[i];
    const m = KEYMAP[i];
    let x = 0;
    let y = 0;
    if (p.touch) {
      x = p.x;
      y = p.y;
    } else {
      const k = (codes) => codes.some((c) => this.down.has(c));
      x = (k(m.right) ? 1 : 0) - (k(m.left) ? 1 : 0);
      y = (k(m.down) ? 1 : 0) - (k(m.up) ? 1 : 0);
      if (x && y) {
        x *= Math.SQRT1_2;
        y *= Math.SQRT1_2;
      }
      if (!x && !y && p.pad) {
        x = p.pad.x;
        y = p.pad.y;
      }
    }
    const out = { x, y, dodgePressed: p._dodge, switchPressed: p._swap, megaPressed: p._mega };
    p._dodge = false;
    p._swap = false;
    p._mega = false;
    return out;
  }

  clearPresses() {
    this.players.forEach((p) => {
      p._dodge = false;
      p._swap = false;
      p._mega = false;
    });
  }
}
