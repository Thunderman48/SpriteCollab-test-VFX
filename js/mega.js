// Mega Evolution and Primal Reversion, as in the main games:
// - A Pokémon holding its Mega Stone can Mega Evolve once, mid-battle, with the Mega button
//   (Rayquaza needs to know Dragon Ascent instead). Only one Mega Evolution per player per battle.
// - Kyogre / Groudon holding the Blue / Red Orb undergo Primal Reversion as soon as they enter battle.
// Mega and Primal formes are no longer picked as separate Pokémon. Data: data/megas.json.

import { DB, statsFor } from './combat.js';
import { RULES } from './modes.js';
import { ITEMS, setItems } from './items.js';
import { SpriteAnimator } from './sprite.js';
import { Effect, FloatText } from './vfx.js';
import { t } from './i18n.js';
import * as FXE from './effects.js';

export const MEGA = { list: [], byMega: {}, byBase: {}, byStone: {} };

/** Register the Mega / Primal formes and add their stones and orbs to the item list. */
export function setMegas(list) {
  MEGA.list = list;
  for (const e of list) {
    MEGA.byMega[e.mega] = e;
    (MEGA.byBase[e.base] ||= []).push(e);
    if (e.stone) MEGA.byStone[e.stone] = e;
  }
  // Lookups for builds.js / modes.js: a forme's base + stone, a stone's species, a species' stones.
  // Names as the games show them: "Mega Charizard X", "Primal Kyogre".
  for (const e of list) {
    const d = DB.pokedex[e.mega];
    if (!d || d.name.startsWith('Mega ') || d.name.startsWith('Primal ')) continue;
    const m = d.name.match(/^(.*)-(Mega|Primal)(?:-([XY]))?$/);
    if (m) d.name = `${m[2]} ${m[1]}${m[3] ? ' ' + m[3] : ''}`;
  }
  DB.formeBase = Object.fromEntries(list.map((e) => [e.mega, { base: e.base, stone: e.stone || null }]));
  DB.stoneOf = Object.fromEntries(list.filter((e) => e.stone).map((e) => [e.stone, e.base]));
  DB.stonesFor = {};
  for (const e of list) if (e.stone) (DB.stonesFor[e.base] ||= []).push(e.stone);
  const stones = list
    .filter((e) => e.stone)
    .map((e) => ({
      id: e.stone,
      name: e.name,
      nameKo: e.nameKo,
      sprite: e.stone.replace(/^mega_/, 'Mega_').replace(/^orb_/, 'Orb_'),
      mega: e.mega,
      forSpecies: e.base,
      forSpeciesName: DB.pokedex[e.base]?.name,
      desc:
        e.kind === 'primal'
          ? 'Held by {mon}: Primal Reversion the moment it enters battle.'
          : 'Held by {mon}: press Mega to Mega Evolve once in battle (one Mega Evolution per player). It can\'t be knocked off or stolen.',
      descKo:
        e.kind === 'primal'
          ? '{mon}에게 지니게 하면 배틀에 나오자마자 원시회귀한다.'
          : '{mon}에게 지니게 하면 배틀 중 메가 버튼으로 한 번 메가진화할 수 있다 (플레이어당 한 번). 떨어뜨리거나 빼앗을 수 없다.',
      effect: {},
    }));
  setItems([...ITEMS.list.filter((it) => !it.mega), ...stones]);
}

/** Battle-only formes (Megas, Primals) are not in the Pokémon list. */
export const isBattleForme = (key) => !!MEGA.byMega[key];

/** Stones / orbs that only one species can use. */
export const itemFits = (it, species) => !it?.mega || it.forSpecies === species;

/** Stones and orbs can't be knocked off, stolen, flung or passed on. */
export const lockedItem = (f) => !!f?.item?.mega;

/** The Mega forme this fighter can turn into right now (or null). */
export function megaOf(f) {
  if (!f || f.mega || f.transformed || f.ko) return null;
  for (const e of MEGA.byBase[f.data.key] || []) {
    if (e.kind !== 'mega') continue;
    if (e.move ? f.moves.includes(e.move) : f.item?.id === e.stone && !f.itemGone) return e;
  }
  return null;
}

function primalOf(f) {
  if (!f || f.mega || f.transformed) return null;
  return (MEGA.byBase[f.data.key] || []).find((e) => e.kind === 'primal' && f.item?.id === e.stone && !f.itemGone) || null;
}

/** Species whose art must be loaded for a party member (its Mega / Primal forme). */
export function formesFor(m) {
  return (MEGA.byBase[m.species] || []).filter((e) => (e.move ? m.moves?.includes(e.move) : m.item === e.stone)).map((e) => e.mega);
}

/** Swap the fighter to the new forme: species data, art, types, ability and stats (HP stays). */
function changeForme(game, f, e) {
  const d = DB.pokedex[e.mega];
  const baseD = DB.pokedex[e.base];
  f.data = d;
  f.art = game.arts[e.mega];
  f.sprite = new SpriteAnimator(f.art);
  f.radius = d.hurtRadius;
  // Balanced rule: the forme gets the same scaling as its base Pokémon (so Megas keep their +100).
  const rule = RULES[game.rule] || RULES.standard;
  const k = rule.bst && !baseD.legendary ? rule.bst / baseD.bst : 1;
  const base = Object.fromEntries(Object.entries(d.baseStats).map(([s, v]) => [s, Math.round(v * k)]));
  const ns = statsFor(base, f.member);
  for (const s of ['atk', 'def', 'spa', 'spd', 'spe']) f.stats[s] += ns[s] - f.rawStats[s]; // keep item modifiers
  f.rawStats = { ...ns, hp: f.rawStats.hp };
  f.ability = d.abilities[0];
  f.mega = e.kind;
  f.refreshSpeed();
  // Its new ability takes effect now (Drought, Intimidate...), but it hasn't "just entered" (Fake Out).
  const { enteredAt, usedMoves } = f;
  FXE.onEntry(game, f);
  Object.assign(f, { enteredAt, usedMoves });
  game.ui?.buildHUD?.();
}

/**
 * Mega Evolution (anime style): the Key Stone and the Mega Stone link with beams of light, a rainbow
 * sphere of energy wraps the Pokémon, then shatters to reveal the Mega forme under the Mega symbol.
 */
export function megaEvolve(game, f, e) {
  const was = game.who(f);
  f.megaT = 0.9; // can't act while it changes
  f.invuln = Math.max(f.invuln, 1.0);
  game.sfx?.('charge');
  game.backdrop?.('rgba(20,10,40,0.55)', 1.5);
  const at = (def, opts = {}) => game.addEffect(new Effect(def, f.x, f.y, { follow: f, ...opts }));
  // Beams of light converge on it from all sides (the Key Stone link).
  const rainbow = ['#f85858', '#f8a030', '#f8e048', '#58d858', '#58b8f8', '#a070f8'];
  rainbow.forEach((c, i) => {
    const a = (i / rainbow.length) * Math.PI * 2;
    game.after(i * 0.04, () => {
      // Each light starts out wide and flies into the Pokémon.
      const sx = f.x + Math.cos(a) * 60;
      const sy = f.y - 8 + Math.sin(a) * 36;
      game.addEffect(new Effect({ fx: 'Wave_Circle_White.Dir5', fps: 20, scale: 0.9, tint: c }, sx, sy, { vx: (f.x - sx) / 0.45, vy: (f.y - 8 - sy) / 0.45, life: 0.45 }));
    }, null);
  });
  game.after(0.15, () => at({ fx: 'Mega_Background_White.None', fps: 18, scale: 1.2 }, { oy: -10 }), null);
  game.after(0.3, () => at({ fx: 'Aqua_Ring.None', fps: 20, scale: 1.6, tint: '#f8d8ff' }, { layer: 'under', loop: true, life: 0.55 }), null);
  game.after(0.85, () => {
    if (f.ko) return;
    changeForme(game, f, e);
    game.tint('rgba(255,255,255,0.7)', 0.3);
    game.shake(5, 0.3);
    at({ fx: 'Wave_Circle_White.Dir5', fps: 18, scale: 3.2, tint: '#f8c0f8' }, { layer: 'under' });
    at({ fx: 'Mega_Background_Yellow.None', fps: 18, scale: 1.0 }, { oy: -12 });
    f.megaMark = game.time; // the Mega symbol shows above it for a moment
    game.ui?.log(t('megaEvolved', { who: was, mega: game.who(f) }));
    game.addEffect(new FloatText(t('megaEvolution'), f.x, f.y - 46, '#f8a0f8'));
  }, null);
}

/** Primal Reversion: instant, the moment Kyogre / Groudon enters with its orb. */
export function checkPrimal(game, f) {
  const e = primalOf(f);
  if (!e) return false;
  const was = game.who(f);
  const color = e.mega === 'kyogreprimal' ? '#4890f8' : '#f85030';
  game.tint(e.mega === 'kyogreprimal' ? 'rgba(80,140,255,0.5)' : 'rgba(255,90,40,0.5)', 0.35);
  game.shake(6, 0.35);
  game.addEffect(new Effect({ fx: 'Wave_Circle_White.Dir5', fps: 18, scale: 3.4, tint: color }, f.x, f.y, { follow: f, layer: 'under' }));
  game.addEffect(new Effect({ fx: e.mega === 'kyogreprimal' ? 'Mega_Background_Light_Blue.None' : 'Mega_Background_Red.None', fps: 18, scale: 1.1 }, f.x, f.y - 12, { follow: f }));
  const d = DB.pokedex[e.mega];
  f.data = d;
  f.art = game.arts[e.mega];
  f.sprite = new SpriteAnimator(f.art);
  f.radius = d.hurtRadius;
  const baseD = DB.pokedex[e.base];
  const rule = RULES[game.rule] || RULES.standard;
  const k = rule.bst && !baseD.legendary ? rule.bst / baseD.bst : 1;
  const ns = statsFor(Object.fromEntries(Object.entries(d.baseStats).map(([s, v]) => [s, Math.round(v * k)])), f.member);
  for (const s of ['atk', 'def', 'spa', 'spd', 'spe']) f.stats[s] += ns[s] - f.rawStats[s];
  f.rawStats = { ...ns, hp: f.rawStats.hp };
  f.ability = d.abilities[0];
  f.mega = 'primal';
  f.refreshSpeed();
  game.ui?.log(t('primalReversion', { who: was }));
  game.ui?.buildHUD?.();
  return true;
}
