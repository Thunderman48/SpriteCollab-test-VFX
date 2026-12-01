// Battle effects adapted to real time: stat stages as timed buffs, status conditions,
// weather, move side effects (secondary chances, drain, recoil...) and abilities.
// Data: data/moves.json (original effects from @pkmn/dex), data/movefx.json `extra`
// (this game's extra properties) and data/abilityfx.json (ability texts).
import { DB, effectiveness, LEVEL, HP_FX, STAGE_DIV, statsFor } from './combat.js';
import { MOVEFX } from './moves.js';
import { Effect, FloatText } from './vfx.js';
import { t } from './i18n.js';
import { checkPrimal } from './mega.js';

export const BUFF_TIME = Infinity; // stat changes last until the Pokémon leaves the field (as in the games)
export const STATUS_TIME = { brn: 8, psn: 8, tox: 8, par: 8, slp: 2.5, frz: 1.5 };
const IMMUNE_AFTER = 3; // no new status for a moment after one ends (no stun-locks)
const CONFUSE_TIME = 4;
const WEATHER_TIME = 20;
export const STAT_KEYS = ['atk', 'def', 'spa', 'spd', 'spe', 'crit'];

// Abilities that Neutralizing Gas can't switch off.
const UNSUPPRESSED = ['neutralizinggas', 'multitype', 'stancechange', 'zerotohero', 'zenmode', 'disguise', 'commander', 'terashift'];
/** One-hit KO moves. */
export const OHKO = ['sheercold', 'fissure', 'guillotine', 'horndrill'];
/** Neutralizing Gas: while one is out, every other Pokémon's ability stops working. */
const gassed = (f) => !UNSUPPRESSED.includes(f.ability) && !!f.game?.fighters?.some((o) => o !== f && !o.ko && o.ability === 'neutralizinggas');
export const ab = (f, id) => !!f && f.ability === id && !gassed(f) && !(f.gastroT > 0 && !UNSUPPRESSED.includes(id));
/** Mold Breaker / Turboblaze: the attacker ignores the target's ability. */
// The move landing the current hit (Sunsteel Strike / Moongeist Beam ignore the target's ability).
let hitMove = null;
export const setHitMove = (m) => {
  hitMove = m;
};
const breaks = (att) => (ab(att, 'myceliummight') && hitMove?.category === 'Status') || ab(att, 'moldbreaker') || ab(att, 'turboblaze') || ab(att, 'teravolt') || !!hitMove?.ignoreAbility;
const HP_TYPES = ['Fighting', 'Flying', 'Poison', 'Ground', 'Rock', 'Bug', 'Ghost', 'Steel', 'Fire', 'Water', 'Grass', 'Electric', 'Psychic', 'Ice', 'Dragon', 'Dark'];
/** Hidden Power: a type of its own, fixed for each species. */
export const hiddenPowerType = (f) => HP_TYPES[[...(f.data?.key || '')].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 9973, 7) % HP_TYPES.length];
const STOMPS = ['steamroller', 'stomp', 'bodyslam', 'heavyslam', 'heatcrash', 'dragonrush', 'flyingpress', 'steamroller'];
const AREA = ['burst', 'targetArea', 'delayed'];
const PLEDGES = ['grasspledge', 'waterpledge', 'firepledge'];
const PLEDGE_FIELD = { 'firepledge+grasspledge': ['seaoffire', 'foe', 'seaOfFire'], 'firepledge+waterpledge': ['rainbow', 'own', 'rainbow'], 'grasspledge+waterpledge': ['swamp', 'foe', 'swamp'] };
const PROTECTS = ['burningbulwark', 'protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'obstruct', 'silktrap'];
/** The defender's ability, unless the attacker ignores it. */
const defAb = (att, def, id) => !breaks(att) && ab(def, id);
/** A move's type for this user (Pixilate turns Normal moves into Fairy moves). */
export function moveType(f, m) {
  if (ab(f, 'normalize') && m.category !== 'Status' && m.id !== 'struggle') return 'Normal'; // Normalize
  // Weather Ball takes the weather's type; Aura Wheel turns Dark when Morpeko is hangry.
  if (m.id === 'weatherball') return { sunnyday: 'Fire', raindance: 'Water', sandstorm: 'Rock', snowscape: 'Ice' }[weatherNow(f.game)] || 'Normal';
  if (m.id === 'aurawheel' && f.hangry) return 'Dark';
  if (m.id === 'terablast') return f.types[0];
  if (m.id === 'hiddenpower') return hiddenPowerType(f);
  if (m.id === 'judgment') return f.types[0]; // Arceus: its plate's type
  if (m.id === 'multiattack' && /^silvally./.test(f.data?.key || '')) return f.types[0]; // Silvally: its Memory's type
  if (m.id === 'ivycudgel') return { ogerponwellspring: 'Water', ogerponhearthflame: 'Fire', ogerponcornerstone: 'Rock' }[f.data?.key] || 'Grass'; // Ogerpon's mask
  if (m.id === 'technoblast') return { genesectdouse: 'Water', genesectshock: 'Electric', genesectburn: 'Fire', genesectchill: 'Ice' }[f.data?.key] || 'Normal'; // Genesect's Drive
  if (m.id === 'terrainpulse') return { electric: 'Electric', grassy: 'Grass', misty: 'Fairy', psychic: 'Psychic' }[f.game?.terrain?.id] || 'Normal'; // Tera Blast: the user's (Tera) type
  if (m.id === 'revelationdance') return f.types[0];
  if (m.type === 'Normal' && ab(f, 'pixilate')) return 'Fairy';
  if (m.type === 'Normal' && ab(f, 'refrigerate')) return 'Ice';
  if (m.type === 'Normal' && ab(f, 'galvanize')) return 'Electric'; // Galvanize
  if (m.id === 'ragingbull' && /^taurospaldea/.test(f.data?.key || '')) return { taurospaldeacombat: 'Fighting', taurospaldeablaze: 'Fire', taurospaldeaaqua: 'Water' }[f.data.key];
  if (m.flags?.includes('sound') && ab(f, 'liquidvoice')) return 'Water';
  return m.type;
}

/** Priority (faster wind-up): the move's own priority, or Gale Wings on Flying moves at full HP. */
export const hasPriority = (f, m) =>
  m.priority > 0 ||
  (m.id === 'grassyglide' && f.game?.terrain?.id === 'grassy') || (ab(f, 'triage') && (TRIAGE.includes(m.id) || !!m.heal || !!m.drain)) || (!!f.quickDrawRoll && m.category !== 'Status') || (ab(f, 'galewings') && m.type === 'Flying' && f.hp >= f.maxHp) || (ab(f, 'prankster') && m.category === 'Status');
const TRIAGE = ['floralhealing', 'healpulse', 'wish', 'lifedew', 'junglehealing', 'synthesis', 'moonlight', 'morningsun', 'roost', 'recover', 'softboiled', 'milkdrink', 'shoreup', 'rest'];
/** Grounded (not flying / Levitate): affected by terrain. */
const grounded = (f) => f.smackT > 0 || f.game?.gravity?.t > 0 || (!(f.magnetT > 0) && !f.data.flying && !ab(f, 'levitate') && !ab(f, 'eelevate'));
export const isGrounded = grounded;
/** Arena Trap (grounded foes) / Magnet Pull (Steel foes): their dodge recharges slower. */
export const trapped = (game, f) =>
  game.enemiesOf?.(f).some((e) => (ab(e, 'arenatrap') && grounded(f)) || (ab(e, 'magnetpull') && f.types.includes('Steel')));
const allies = (game, f) => game.fighters.filter((o) => o !== f && o.alive && o.team === f.team);
/** Terrain (Grassy Surge): 'grassy' or null. */
export const terrainNow = (game) => game.terrain?.id || null;
const TERRAIN_SAY = { grassy: 'terrainGrassy', electric: 'terrainElectric', psychic: 'terrainPsychic', misty: 'terrainMisty' };
export function setTerrain(game, id) {
  game.terrain = { id, t: WEATHER_TIME };
  say(game, TERRAIN_SAY[id]);
}
/** Message when a terrain ends. */
export const terrainEndKey = (id) => ({ grassy: 'terrainEnd', electric: 'terrainEndElectric', psychic: 'terrainEndPsychic', misty: 'terrainEndMisty' })[id];

// ---------- team / field effects (Tailwind, Reflect, Light Screen, Trick Room) ----------
const SIDE_TIME = { tailwind: 12, reflect: 12, lightscreen: 12, auroraveil: 12, safeguard: 12 };
/** Time left on a team effect for f's team (0 = off). */
export const sideOn = (game, team, id) => game.sides?.[team]?.[id] > 0;
function setSide(game, c, id) {
  game.sides ||= [{}, {}];
  game.sides[c.team][id] = SIDE_TIME[id];
  say(game, 'side_' + id, { who: game.who(c) });
}
/** Trick Room: for 10 s slower Pokémon move and recharge faster. Using it again ends it. */
export const trickRoom = (game) => game.room?.id === 'trickroom';
// Stat stages at half strength: +1 = ×1.25 (games ×1.5), +6 = ×2.5; −1 = ×0.8, −6 = ×0.4.
// Dogfight halves them again (STAGE_DIV 8): +1 = ×1.125, +6 = ×1.75.
export const stageMul = (n) => (n >= 0 ? (STAGE_DIV + n) / STAGE_DIV : STAGE_DIV / (STAGE_DIV - n));
const chance = (pct) => Math.random() * 100 < pct;
const say = (game, key, vars) => game.ui?.log(t(key, vars));
const float = (game, f, text, color, big = false) => game.addEffect(new FloatText(text, f.x + (Math.random() - 0.5) * 8, f.y - 30, color, big));
const fxAt = (game, def, f, opts = {}) => def && game.addEffect(new Effect(def, f.x, f.y + (opts.dy ?? -6), opts));

// ---------- weather ----------
/** Active weather id ('raindance' | 'sunnyday' | 'sandstorm') or null (Air Lock cancels it). */
export function weatherNow(game) {
  if (!game.weather) return null;
  if (game.fighters.some((f) => f.alive && (ab(f, 'airlock') || ab(f, 'cloudnine')))) return null;
  return game.weather.id;
}

/** Primal weather (Primordial Sea / Desolate Land / Delta Stream) holds while its Pokémon is on the field. */
const primalHolds = (game) => !!game.weather?.primal && !!game.weather.by?.alive && game.fighters.includes(game.weather.by);
export function setWeather(game, id, by) {
  if (primalHolds(game)) return say(game, 'weatherHolds');
  game.weather = { id, t: WEATHER_TIME };
  say(game, 'w_' + id);
  game.sfx?.('charge');
  if (by) game.ui?.buildHUD?.();
}

// ---------- stat stages ----------
export const stageOf = (f, k) => f.boosts?.[k]?.n || 0;

/**
 * Change stat stages: boosts = { atk: 2, spe: 1 }. source = the Pokémon causing it
 * (an enemy source is blocked by Clear Body).
 */
export function boost(game, f, boosts, source = null, bounced = false) {
  if (!f.alive) return;
  const enemy = source && source.team !== f.team;
  let up = false;
  let down = false;
  for (let [k, raw] of Object.entries(boosts)) {
    if (!raw || !STAT_KEYS.includes(k)) continue;
    if (ab(f, 'contrary')) raw = -raw; // Contrary: reversed
    if (ab(f, 'simple')) raw *= 2; // Simple: doubled
    // Flower Veil: Grass-type Pokémon on its team keep their stats.
    const veiled = f.types.includes('Grass') && f.game?.fighters?.some((o) => o.alive && o.team === f.team && ab(o, 'flowerveil'));
    const guarded = ab(f, 'clearbody') || ab(f, 'whitesmoke') || ab(f, 'fullmetalbody') || (k === 'atk' && ab(f, 'hypercutter')) || (k === 'def' && ab(f, 'bigpecks')) || veiled;
    if (raw < 0 && enemy && sideOn(game, f.team, 'mist')) continue; // Mist
    if (raw < 0 && enemy && guarded) {
      ability(game, f);
      continue;
    }
    // Mirror Armor: the drop bounces back to the one who caused it.
    if (raw < 0 && enemy && ab(f, 'mirrorarmor') && !bounced) {
      ability(game, f);
      boost(game, source, { [k]: raw }, f, true);
      continue;
    }
    const cur = f.boosts[k] || { n: 0, t: 0 };
    const n = Math.max(-6, Math.min(6, cur.n + raw));
    if (n === cur.n) continue;
    f.boosts[k] = { n, t: BUFF_TIME };
    if (n === 0) delete f.boosts[k];
    const sharp = Math.abs(raw) >= 2;
    say(game, raw > 0 ? (sharp ? 'statUp2' : 'statUp') : sharp ? 'statDown2' : 'statDown', { who: game.who(f), stat: t('s_' + k) });
    float(game, f, `${t('sh_' + k)}${(raw > 0 ? '↑' : '↓').repeat(Math.min(3, Math.abs(raw)))}`, raw > 0 ? '#f87858' : '#58a8f8');
    if (raw > 0) up = true;
    else down = true;
  }
  if (up) statFx(game, f, true);
  if (down) statFx(game, f, false);
  if (up || down) game.sfx?.(up ? 'go' : 'tick');
  if (down && enemy && ab(f, 'competitive')) {
    ability(game, f);
    boost(game, f, { spa: 2 }, f);
  }
  if (down && enemy && ab(f, 'defiant')) {
    ability(game, f);
    boost(game, f, { atk: 2 }, f);
  }
}

/** PMD-style stat change: streaks rising (raised) or falling (lowered) around the Pokémon + a ring. */
function statFx(game, f, up) {
  const def = MOVEFX.status[up ? 'statUp' : 'statDown'];
  for (let i = 0; i < 7; i++) {
    game.after(i * 0.05, () => {
      const x = f.x + (Math.random() - 0.5) * f.radius * 1.8;
      const y = f.y + (up ? 6 : -30) - Math.random() * 10;
      game.addEffect(new Effect(def, x, y, { vy: up ? -90 : 90, layer: 'over' }));
    }, null);
  }
  game.addEffect(new Effect(MOVEFX.status[up ? 'statUpRing' : 'statDownRing'], f.x, f.y + 6, { layer: 'under' }));
}

function ability(game, f) {
  const name = f.abilityName();
  game.addEffect(new FloatText(name, f.x, f.y - 44, '#f8e048'));
}

// ---------- status conditions ----------
/** Why a status can't be given (null = it can). */
export function statusBlock(game, f, id, source) {
  if (!f.alive) return 'ko';
  if (id === 'confusion') return f.confusedT > 0 ? 'has' : ab(f, 'owntempo') ? 'type' : null;
  if (f.status) return 'has';
  if (f.statusImmune > 0) return 'immune';
  if (id === 'slp' && (game.fightTime || 0) < (game.uproarUntil || 0)) return 'immune'; // Uproar
  if ((id === 'psn' || id === 'tox') && [f, ...allies(game, f)].some((o) => ab(o, 'pastelveil'))) return 'immune'; // Pastel Veil
  const types = f.types;
  if (id === 'brn' && types.includes('Fire')) return 'type';
  if (id === 'par' && (types.includes('Electric') || ab(f, 'limber'))) return 'type';
  // Corrosion: it can poison even Poison and Steel types.
  if ((id === 'psn' || id === 'tox') && (types.includes('Poison') || types.includes('Steel')) && !ab(source, 'corrosion')) return 'type';
  if ((id === 'psn' || id === 'tox') && ab(f, 'immunity')) return 'type';
  if (id === 'frz' && (types.includes('Ice') || weatherNow(game) === 'sunnyday')) return 'type';
  if (f.protectT > 0 && source && source !== f) return 'protect';
  if (id === 'slp' && (ab(f, 'vitalspirit') || (terrainNow(game) === 'electric' && grounded(f)))) return 'type';
  if (id === 'slp' && [f, ...allies(game, f)].some((o) => ab(o, 'sweetveil'))) return 'type';
  if (id === 'brn' && (ab(f, 'thermalexchange') || ab(f, 'waterbubble'))) return 'type';
  if (id === 'slp' && ab(f, 'insomnia')) return 'type';
  if (id === 'frz' && ab(f, 'magmaarmor')) return 'type';
  if (terrainNow(game) === 'misty' && grounded(f)) return 'type'; // Misty Terrain: no status on the ground
  if (sideOn(game, f.team, 'safeguard') && source && source.team !== f.team) return 'type'; // Safeguard
  if (ab(f, 'comatose')) return 'type'; // Komala is always half asleep
  if (ab(f, 'shieldsdown') && f.hp >= f.maxHp / 2) return 'type'; // Minior's Meteor Form
  if (id === 'brn' && ab(f, 'waterveil')) return 'type';
  if (ab(f, 'purifyingsalt') || (ab(f, 'leafguard') && weatherNow(game) === 'sunnyday')) return 'type';
  return null;
}

export function inflict(game, f, id, source = null, { force = false } = {}) {
  if (id === 'confusion') return confuse(game, f);
  if (!force && statusBlock(game, f, id, source)) return false;
  f.status = { id, t: STATUS_TIME[id] * (id === 'slp' && ab(f, 'earlybird') ? 0.5 : 1), tick: 0, n: 0 };
  if (f.cast && (id === 'slp' || id === 'frz')) game.cancelCast(f);
  say(game, 'st_' + id, { who: game.who(f) });
  float(game, f, t('stn_' + id), '#f8b8f8');
  fxAt(game, MOVEFX.status[id], f, { follow: f });
  game.sfx?.('hit');
  // Poison Puppeteer: its poison also confuses.
  if (source && ab(source, 'poisonpuppeteer') && (id === 'psn' || id === 'tox')) confuse(game, f);
  // Synchronize: the one who gave it a burn/poison/paralysis gets the same.
  if (ab(f, 'synchronize') && source && source !== f && ['brn', 'psn', 'tox', 'par'].includes(id)) {
    ability(game, f);
    inflict(game, source, id === 'tox' ? 'psn' : id, f);
  }
  return true;
}

function confuse(game, f) {
  if (!f.alive || f.confusedT > 0 || ab(f, 'owntempo')) return false;
  f.confusedT = CONFUSE_TIME;
  say(game, 'st_confusion', { who: game.who(f) });
  float(game, f, t('stn_confusion'), '#f8b8f8');
  return true;
}

export function cureStatus(game, f) {
  if (!f.status) return;
  if (f.status.id === 'slp') say(game, 'wokeUp', { who: game.who(f) });
  if (f.status.id === 'frz') say(game, 'thawed', { who: game.who(f) });
  f.status = null;
  f.statusImmune = IMMUNE_AFTER;
}

function flinch(game, f, source) {
  if (!f.alive || ab(f, 'innerfocus')) return;
  // Only matters while winding up: the attack is interrupted (it stays ready).
  if (!f.cast || f.cast.released) return;
  game.cancelCast(f);
  f.castGap = 0.5;
  say(game, 'st_flinch', { who: game.who(f) });
  float(game, f, t('stn_flinch'), '#f8f8f8');
  fxAt(game, MOVEFX.status.flinch, f, { dy: -30 });
  if (ab(f, 'steadfast')) {
    ability(game, f);
    boost(game, f, { spe: 1 }, f);
  }
}

/** Loses HP outside of attacks (burn, poison, sand...). Magic Guard is immune. */
function hurt(game, f, frac, color = '#c878f8') {
  if (ab(f, 'magicguard') || !f.alive) return;
  const dmg = Math.max(1, Math.round(f.maxHp * frac * HP_FX)); // HP-based effects are halved
  f.hp = Math.max(0, f.hp - dmg);
  game.addEffect(new FloatText(String(dmg), f.x + 6, f.y - 18, color));
  if (f.hp <= 0) f.faint();
}

// ---------- per-frame ----------
export function tickGame(game, dt) {
  if (game.terrain && (game.terrain.t -= dt) <= 0) {
    say(game, terrainEndKey(game.terrain.id));
    game.terrain = null;
  }
  if (game.gravity && (game.gravity.t -= dt) <= 0) {
    say(game, 'gravityEnd');
    game.gravity = null;
  }
  if (game.room && (game.room.t -= dt) <= 0) {
    say(game, 'roomEnd');
    game.room = null;
  }
  for (const [team, side] of (game.sides || []).entries()) {
    for (const k of Object.keys(side)) {
      if ((side[k] -= dt) > 0) continue;
      delete side[k];
      const endMsg = t('sideEnd_' + k, { team: team + 1 });
      if (endMsg) game.ui?.log(endMsg);
    }
    // Tailwind: streaks of wind behind the team.
    if (side.tailwind > 0 && Math.random() < dt * 6) {
      const f = game.fighters.find((o) => o.team === team && o.alive);
      if (f) game.addEffect(new Effect(MOVEFX.status.tailwind, f.x - 20 + Math.random() * 40, f.y - 10 + Math.random() * 16, { layer: 'over', alpha: 0.6 }));
    }
  }
  if (game.weather?.primal && !primalHolds(game)) {
    say(game, 'w_end_' + game.weather.primal);
    game.weather = null;
  }
  if (game.weather && (game.weather.t -= dt) <= 0) {
    say(game, 'w_end_' + game.weather.id);
    game.weather = null;
  }
  const w = weatherNow(game);
  if (!w) return;
  // Weather particles over the arena.
  game.weatherFxT = (game.weatherFxT || 0) - dt;
  if (game.weatherFxT <= 0) {
    const b = game.bounds;
    const def = MOVEFX.status[{ raindance: 'rain', sunnyday: 'sun', sandstorm: 'sand', snowscape: 'snow', strongwinds: 'tailwind' }[w]];
    const n = w === 'sunnyday' ? 1 : w === 'snowscape' ? 6 : 3;
    for (let i = 0; i < (def ? n : 0); i++) {
      const x = b.x0 + Math.random() * (b.x1 - b.x0);
      // Sun glints drift along the top of the arena (they were placed above it, out of view).
      const y = w === 'sunnyday' ? b.y0 + 10 + Math.random() * 40 : b.y0 + Math.random() * (b.y1 - b.y0);
      game.addEffect(new Effect(def, x, y, { layer: 'over', alpha: w === 'sunnyday' ? 0.8 : 0.7 }));
    }
    game.weatherFxT = w === 'sunnyday' ? 0.5 : 0.06;
  }
}

/** Screen colour for the current weather (drawn over the arena floor). */
export function weatherTint(game) {
  const w = weatherNow(game);
  if (!w && terrainNow(game) === 'grassy') return 'rgba(60,200,60,0.1)';
  if (!w && terrainNow(game) === 'electric') return 'rgba(250,230,80,0.1)';
  if (!w && terrainNow(game) === 'psychic') return 'rgba(230,110,230,0.12)';
  if (!w && terrainNow(game) === 'misty') return 'rgba(255,190,235,0.14)';
  if (!w && trickRoom(game)) return 'rgba(170,90,255,0.12)';
  return { strongwinds: 'rgba(200,220,240,0.12)', raindance: 'rgba(40,70,140,0.18)', sunnyday: 'rgba(255,190,60,0.13)', sandstorm: 'rgba(170,130,60,0.2)', snowscape: 'rgba(220,235,255,0.2)' }[w] || null;
}

export function tickFighter(game, f, dt) {
  // Stat stage timers
  // Stat changes have no timer: they stay until the Pokémon switches out (or Haze / Clear Smog...).
  f.statusImmune = Math.max(0, f.statusImmune - dt);
  f.chillT = Math.max(0, f.chillT - dt);
  f.roostT = Math.max(0, f.roostT - dt);
  f.protectT = Math.max(0, f.protectT - dt);
  f.rechargeT = Math.max(0, f.rechargeT - dt);
  f.stunT = Math.max(0, (f.stunT || 0) - dt);
  f.anticipateT = Math.max(0, (f.anticipateT || 0) - dt);
  if (f.bladeT > 0 && (f.bladeT -= dt) <= 0) formChange(game, f, false); // Stance Change: back to Shield Forme
  f.glaiveT = Math.max(0, (f.glaiveT || 0) - dt);
  f.tauntT = Math.max(0, (f.tauntT || 0) - dt);
  f.gastroT = Math.max(0, (f.gastroT || 0) - dt);
  f.healBlockT = Math.max(0, (f.healBlockT || 0) - dt);
  f.helpT = Math.max(0, (f.helpT || 0) - dt);
  f.throatT = Math.max(0, (f.throatT || 0) - dt);
  f.loveT = Math.max(0, (f.loveT || 0) - dt);
  f.tormentT = Math.max(0, (f.tormentT || 0) - dt);
  f.focusT = Math.max(0, (f.focusT || 0) - dt);
  f.rageT = Math.max(0, (f.rageT || 0) - dt);
  f.teleT = Math.max(0, (f.teleT || 0) - dt);
  f.coatT = Math.max(0, (f.coatT || 0) - dt);
  f.embargoT = Math.max(0, (f.embargoT || 0) - dt);
  if (f.nightmare && f.status?.id !== 'slp') f.nightmare = false;
  f.imprisonT = Math.max(0, (f.imprisonT || 0) - dt);
  f.scentT = Math.max(0, (f.scentT || 0) - dt);
  f.lockOnT = Math.max(0, (f.lockOnT || 0) - dt);
  f.minT = Math.max(0, (f.minT || 0) - dt);
  if (f.decoys > 0 && (f.decoyT -= dt) <= 0) f.decoys = 0;
  if (f.mimic && (f.mimic.t -= dt) <= 0) {
    // Mimic wears off: the copied skill turns back into Mimic.
    f.moves = f.moves.map((x) => (x === f.mimic.id ? 'mimic' : x));
    f.cd.mimic = 2;
    f.mimic = null;
    f._cantHurt = undefined;
  }
  if (f.disabled && (f.disabled.t -= dt) <= 0) f.disabled = null;
  f.powderT = Math.max(0, (f.powderT || 0) - dt);
  // Commander: Tatsugiri dives into its Dondozo partner's mouth.
  if (ab(f, 'commander') && !f.commanding && !f.commandDone && f.alive) {
    const dz = allies(game, f).find((o) => o.data.key === 'dondozo' && !o.commandedBy);
    if (dz) {
      f.commanding = dz;
      f.commandDone = true;
      dz.commandedBy = f;
      if (f.cast) game.cancelCast(f);
      ability(game, f);
      say(game, 'commanderIn', { who: game.who(f), foe: game.who(dz) });
      boost(game, dz, { atk: 2, def: 2, spa: 2, spd: 2, spe: 2 }, dz);
      for (const k of ['atk', 'def', 'spa', 'spd', 'spe']) if (dz.boosts[k]) dz.boosts[k].t = 999;
    }
  }
  f.magnetT = Math.max(0, (f.magnetT || 0) - dt);
  f.followT = Math.max(0, (f.followT || 0) - dt);
  // Perish Body: a countdown to fainting (switching out clears it).
  if (f.perishT > 0) {
    const before = Math.ceil(f.perishT);
    f.perishT -= dt;
    if (Math.ceil(f.perishT) !== before && f.perishT > 0) float(game, f, String(Math.ceil(f.perishT)), '#c878f8', true);
    if (f.perishT <= 0 && f.alive) {
      say(game, 'perished', { who: game.who(f) });
      f.hp = 0;
      f.faint();
      return;
    }
  }
  // Yawn: drowsy now, asleep in a moment.
  if (f.yawnT > 0 && (f.yawnT -= dt) <= 0) inflict(game, f, 'slp', f.yawnBy);
  f.bondT = Math.max(0, (f.bondT || 0) - dt);
  f.smackT = Math.max(0, (f.smackT || 0) - dt);
  f.trapT = Math.max(0, (f.trapT || 0) - dt);
  f.syrupT = Math.max(0, (f.syrupT || 0) - dt);
  if (f.slowT > 0 && (f.slowT -= dt) <= 0) say(game, 'slowStartEnd', { who: game.who(f) });
  if (f.encore && (f.encore.t -= dt) <= 0) f.encore = null;
  if (f.stance && (f.stance.t -= dt) <= 0) {
    // Bide: the stored-up energy is unleashed when the wait is over.
    if (f.stance.bide) game.bideRelease?.(f, f.stance);
    f.stance = null;
  }
  f.inkT = Math.max(0, (f.inkT || 0) - dt);
  f.endureT = Math.max(0, (f.endureT || 0) - dt);
  if (f.inkT > 0 && f.fxT <= 0) {
    f.fxT = 0.5;
    fxAt(game, MOVEFX.status.ink, f, { dy: -14 });
  }
  // Power Construct: once, below half HP, Zygarde becomes Complete Forme and recovers.
  if (ab(f, 'powerconstruct') && !f.complete && f.alive && f.hp < f.maxHp / 2) {
    f.complete = true;
    ability(game, f);
    say(game, 'completeForme', { who: game.who(f) });
    healText(game, f, f.heal(f.maxHp * 0.4));
  }
  // Zen Mode: below half HP Darmanitan turns Fire/Psychic and its Attack and Sp. Atk swap.
  if (ab(f, 'zenmode') && !f.zen && f.alive && f.hp < f.maxHp / 2) {
    f.zen = true;
    ability(game, f);
    say(game, 'zenMode', { who: game.who(f) });
    fxAt(game, MOVEFX.status.statUpRing, f, { dy: 6, layer: 'under' });
  }
  if (f.confusedT > 0) f.confusedT = Math.max(0, f.confusedT - dt);
  f.fxT = (f.fxT || 0) - dt;
  const w = weatherNow(game);
  f.sec = (f.sec || 0) + dt;
  const perSecond = f.sec >= 1;
  if (perSecond) f.sec -= 1;

  const s = f.status;
  if (s) {
    s.t -= dt * (ab(f, 'naturalcure') ? 2 : 1);
    if (perSecond) {
      s.n++;
      if (s.id === 'brn') hurt(game, f, 0.02, '#f89858');
      const poisoned = s.id === 'psn' || s.id === 'tox';
      if (poisoned && ab(f, 'poisonheal')) f.heal(f.maxHp * 0.025);
      else if (s.id === 'psn') hurt(game, f, 0.025);
      else if (s.id === 'tox') hurt(game, f, Math.min(0.06, 0.012 * s.n));
    }
    if (f.fxT <= 0 && f.alive) {
      f.fxT = s.id === 'slp' ? 0.8 : s.id === 'frz' ? 0.35 : 0.7;
      fxAt(game, MOVEFX.status[s.id], f, { dy: s.id === 'slp' ? -26 : -8, layer: 'over' });
    }
    if (w === 'raindance' && ab(f, 'hydration')) {
      ability(game, f);
      cureStatus(game, f);
    } else if (f.status && f.status.t <= 0) cureStatus(game, f);
  } else if (f.confusedT > 0 && f.fxT <= 0) {
    f.fxT = 0.9;
    fxAt(game, MOVEFX.status.confusion, f, { dy: -30 });
  } else if (f.chillT > 0 && f.fxT <= 0) {
    f.fxT = 0.4;
    fxAt(game, MOVEFX.status.chill, f, { dy: -4 });
  }

  // Leech Seed / Salt Cure: lose HP every second for a while.
  if (f.seed && perSecond && f.alive) {
    const by = f.seed.by;
    const before = f.hp;
    hurt(game, f, 0.02, '#78c850');
    if (by?.alive && f.hp < before) {
      const h = by.heal(before - f.hp);
      if (h > 0) game.addEffect(new FloatText(`+${Math.round(h)}`, by.x, by.y - 24, '#78f878'));
    }
    fxAt(game, MOVEFX.status.seed, f, { dy: -10 });
    if ((f.seed.t -= 1) <= 0) f.seed = null;
  }
  // Syrup Bomb: sticky syrup slows it down a little more every second.
  if (f.syrupBomb > 0 && perSecond && f.alive) {
    f.syrupBomb -= 1;
    boost(game, f, { spe: -1 }, f.syrupBy);
  }
  // Fire + Grass Pledge: a sea of fire burns the team caught in it (not Fire types).
  if (sideOn(game, f.team, 'seaoffire') && perSecond && f.alive && !f.types.includes('Fire') && !ab(f, 'magicguard')) {
    hurt(game, f, 0.03, '#f88830');
    fxAt(game, MOVEFX.status.burnGround || MOVEFX.status.brn, f, { layer: 'under' });
  }
  if (f.nightmare && perSecond && f.alive && !ab(f, 'magicguard')) hurt(game, f, 0.06, '#a058f8'); // Nightmare
  if (f.cursed && perSecond && f.alive) {
    hurt(game, f, 0.025, '#a058f8');
    fxAt(game, MOVEFX.status.curse, f, { dy: -20 });
    if ((f.cursed.t -= 1) <= 0) f.cursed = null;
  }
  // Octolock: Defense and Sp. Def keep dropping while it's held.
  if (f.octo && perSecond && f.alive) {
    boost(game, f, { def: -1, spd: -1 }, f.octo.by);
    if ((f.octo.t -= 1) <= 0) f.octo = null;
  }
  // Aqua Ring / Ingrain: slowly heal.
  if (f.ringT > 0 && perSecond && f.alive) {
    f.heal(f.maxHp * 0.02);
    fxAt(game, MOVEFX.status[f.ringKind] || MOVEFX.status.heal, f, { dy: 4, layer: 'under' });
    f.ringT -= 1;
  }
  if (f.salt && perSecond && f.alive) {
    hurt(game, f, f.types.some((x) => x === 'Water' || x === 'Steel') ? 0.03 : 0.015, '#e8e8f8');
    fxAt(game, MOVEFX.status.salt, f, { dy: -8 });
    if ((f.salt.t -= 1) <= 0) f.salt = null;
  }
  if (perSecond && f.alive) {
    if (ab(f, 'shedskin') && f.status && chance(10)) {
      ability(game, f);
      cureStatus(game, f);
    }
    if (ab(f, 'icebody') && w === 'snowscape') f.heal(f.maxHp * 0.01);
    // Ice Face comes back in snow.
    if (ab(f, 'iceface') && f.faceBroken && w === 'snowscape') {
      f.faceBroken = false;
      ability(game, f);
    }
    // Symbiosis: hands its item to a partner who used theirs up.
    if (ab(f, 'symbiosis') && f.item && !f.itemSpent) {
      const mate = allies(game, f).find((o) => o.itemSpent && !o.itemPassed);
      if (mate) {
        mate.itemPassed = true;
        game.passItem?.(f, mate);
      }
    }
    // Moody: every 8 s one stat sharply rises and another falls.
    if (ab(f, 'moody') && (f.moodyT = (f.moodyT ?? 8) - 1) <= 0) {
      f.moodyT = 8;
      const ks = ['atk', 'def', 'spa', 'spd', 'spe'].sort(() => Math.random() - 0.5);
      ability(game, f);
      boost(game, f, { [ks[0]]: 2, [ks[1]]: -1 }, f);
    }
    // Honey Gather: now and then it finds honey and eats it.
    if (ab(f, 'honeygather') && (f.honeyT = (f.honeyT ?? 8) - 1) <= 0) {
      f.honeyT = 8;
      ability(game, f);
      healText(game, f, f.heal(f.maxHp * 0.04));
    }
    // Healer: now and then cures its partner's status.
    if (ab(f, 'healer') && (f.healerT = (f.healerT ?? 6) - 1) <= 0) {
      f.healerT = 6;
      const sick = allies(game, f).find((o) => o.status);
      if (sick) {
        ability(game, f);
        cureStatus(game, sick);
      }
    }
    // Harvest: a used berry may grow back (always in sun).
    if (ab(f, 'harvest') && f.item && f.itemSpent && /berry/.test(f.item.id) && (f.harvestT = (f.harvestT ?? 5) - 1) <= 0) {
      f.harvestT = 5;
      if (w === 'sunnyday' || chance(50)) {
        f.itemSpent = false;
        ability(game, f);
        say(game, 'harvested', { who: game.who(f), item: f.itemLabel() });
      }
    }
    const sandProof = ['sandveil', 'sandrush', 'sandforce', 'overcoat'].some((a) => ab(f, a));
    if (ab(f, 'dryskin') && w === 'raindance') f.heal(f.maxHp * 0.01);
    if (ab(f, 'dryskin') && w === 'sunnyday') hurt(game, f, 0.01, '#f8d858');
    if (w === 'sandstorm' && !f.types.some((x) => ['Rock', 'Ground', 'Steel'].includes(x)) && !sandProof) hurt(game, f, 0.01, '#d8b878');
    if (ab(f, 'regenerator') && game.mode?.party === 1 && f.still && !f.cast) f.heal(f.maxHp * 0.005);
    if (terrainNow(game) === 'grassy' && grounded(f)) f.heal(f.maxHp * 0.01);
    if (w === 'raindance' && ab(f, 'raindish')) f.heal(f.maxHp * 0.01);
    if (w === 'sunnyday' && ab(f, 'solarpower')) hurt(game, f, 0.01, '#f8d858');
    // Bad Dreams: sleeping foes lose HP.
    if (ab(f, 'baddreams')) for (const e of game.enemiesOf(f)) if (e.status?.id === 'slp') hurt(game, e, 0.04, '#a058f8');
  }
  // Outrage lock ends if the foe stays out of reach.
  if (f.lock && !f.cast && (f.lock.idle = (f.lock.idle || 0) + dt) > 3) {
    f.lock = null;
    confuse(game, f);
  }
  if (f.lock && f.cast) f.lock.idle = 0;
  if (ab(f, 'speedboost')) {
    f.speedBoostT = (f.speedBoostT ?? 8) - dt;
    if (f.speedBoostT <= 0) {
      f.speedBoostT = 8;
      ability(game, f);
      boost(game, f, { spe: 1 }, f);
    }
  }
}

// ---------- entering the field ----------
export function onEntry(game, f) {
  checkPrimal(game, f); // Kyogre / Groudon with their orb: Primal Reversion first
  const foes = game.enemiesOf(f);
  f.enteredAt = game.fightTime || 0; // Fake Out works only right after entering
  f.usedMoves = new Set(); // Last Resort counts again
  const primal = ab(f, 'primordialsea') ? ['raindance', 'heavyrain'] : ab(f, 'desolateland') ? ['sunnyday', 'harshsun'] : ab(f, 'deltastream') ? ['strongwinds', 'strongwinds'] : null;
  if (primal) {
    ability(game, f);
    game.weather = { id: primal[0], t: 999, primal: primal[1], by: f };
    say(game, 'w_' + primal[1]);
  }
  if (ab(f, 'curiousmedicine')) for (const o of allies(game, f)) if (Object.keys(o.boosts).length) {
    ability(game, f);
    o.boosts = {};
    say(game, 'boostsCleared', { who: game.who(o) });
  }
  if (ab(f, 'screencleaner') && (game.sides || []).some((sd) => sd.reflect || sd.lightscreen || sd.auroraveil)) {
    ability(game, f);
    for (const sd of game.sides) for (const k of ['reflect', 'lightscreen', 'auroraveil']) delete sd[k];
    say(game, 'screensCleared');
  }
  if (ab(f, 'terashift') && !f.tera) {
    // Tera Shift: Terapagos shifts into its Terastal Form (its ability becomes Tera Shell).
    f.tera = true;
    ability(game, f);
    f.ability = 'terashell';
    say(game, 'teraShift', { who: game.who(f) });
    fxAt(game, MOVEFX.status.statUpRing, f, { dy: 6, layer: 'under' });
  }
  if (ab(f, 'trace')) {
    const near = game.nearestEnemy(f);
    const copy = near && !['trace', 'illusion', ...UNSUPPRESSED].includes(near.ability) ? near.ability : null;
    if (copy) {
      ability(game, f);
      f.ability = copy;
      game.ui?.log(t('traced', { who: game.who(f), ability: f.abilityName() }));
    }
  }
  if (ab(f, 'intimidate')) {
    ability(game, f);
    for (const e of foes) {
      if (['innerfocus', 'clearbody', 'oblivious', 'owntempo'].some((a) => ab(e, a))) continue;
      boost(game, e, { atk: -1 }, f);
    }
  }
  if (ab(f, 'sandstream')) setWeather(game, 'sandstorm', f);
  if (ab(f, 'drought')) setWeather(game, 'sunnyday', f);
  if (ab(f, 'drizzle')) setWeather(game, 'raindance', f);
  if (ab(f, 'grassysurge')) setTerrain(game, 'grassy');
  if (ab(f, 'snowwarning')) setWeather(game, 'snowscape', f);
  if (ab(f, 'psychicsurge')) setTerrain(game, 'psychic');
  // Hospitality: pours its partner a cup of tea.
  if (ab(f, 'hospitality')) for (const mate of allies(game, f)) if (mate.hp < mate.maxHp) {
    ability(game, f);
    healText(game, mate, mate.heal(mate.maxHp * 0.25));
  }
  // Pickup: empty-handed, it may find a Sitrus Berry.
  if (ab(f, 'pickup') && !f.item && !f.pickedUp && Math.random() < 0.5) {
    f.pickedUp = true;
    game.giveItem?.(f, 'berry_sitrus');
  }
  // Imposter: transforms into the foe right away.
  if (ab(f, 'imposter') && !f.transformed) {
    const near = game.nearestEnemy(f);
    if (near) game.after(0.3, () => f.alive && near.alive && !f.transformed && transform(game, f, near), null);
  }
  // Forewarn: reveals the foe's strongest skill.
  if (ab(f, 'forewarn')) {
    const best = foes.flatMap((e) => e.moves.map((id) => [e, DB.moves[id]])).sort((a, b) => (b[1].power || 0) - (a[1].power || 0))[0];
    if (best) game.ui?.log(t('forewarned', { who: game.who(f), foe: game.who(best[0]), move: best[1].name }));
  }
  if (game.healWish?.[f.slot]) {
    // Healing Wish: the next Pokémon in comes in fully healed.
    game.healWish[f.slot] = false;
    f.status = null;
    healText(game, f, f.heal(f.maxHp));
  }
  if (ab(f, 'mistysurge')) setTerrain(game, 'misty');
  if (ab(f, 'slowstart')) {
    ability(game, f);
    f.slowT = 5;
    say(game, 'slowStart', { who: game.who(f) });
  }
  if (ab(f, 'supersweetsyrup') && !f.syrupDone) {
    f.syrupDone = true;
    ability(game, f);
    for (const e of foes) e.syrupT = 10;
  }
  if (ab(f, 'neutralizinggas')) {
    ability(game, f);
    say(game, 'gasOut');
  }
  if (ab(f, 'dauntlessshield') && !f.dauntlessDone) {
    f.dauntlessDone = true;
    ability(game, f);
    boost(game, f, { def: 1 }, f);
  }
  // Download: raises Attack or Sp. Atk, whichever the foes defend worse against.
  if (ab(f, 'download') && foes.length) {
    const def = foes.reduce((s2, e) => s2 + e.statVal('def'), 0);
    const spd = foes.reduce((s2, e) => s2 + e.statVal('spd'), 0);
    ability(game, f);
    boost(game, f, def < spd ? { atk: 1 } : { spa: 1 }, f);
  }
  if (f.hero && !f.heroShown) {
    f.heroShown = true;
    ability(game, f);
    say(game, 'heroForm', { who: game.who(f) });
  }
  if (ab(f, 'electricsurge')) setTerrain(game, 'electric');
  if (ab(f, 'orichalcumpulse')) {
    ability(game, f);
    setWeather(game, 'sunnyday', f);
  }
  if (ab(f, 'intrepidsword') && !f.intrepidDone) {
    f.intrepidDone = true;
    ability(game, f);
    boost(game, f, { atk: 1 }, f);
  }
  if (ab(f, 'frisk')) {
    for (const e of foes) if (e.item && !e.itemSpent) game.ui?.log(t('frisked', { who: game.who(f), foe: game.who(e), item: e.itemLabel() }));
  }
  // Illusion: looks like the nearest foe until it's hit.
  if (ab(f, 'illusion') && !f.illusionBroken) {
    const near = game.nearestEnemy(f);
    if (near) f.setIllusion(near.art);
  }
}

/** Switching out (Trio): Regenerator heals, Natural Cure cures. */
export function onSwitchOut(game, f) {
  if (ab(f, 'regenerator') && f.alive) f.heal(f.maxHp / 3);
  if (ab(f, 'naturalcure') && f.status) {
    f.status = null;
    f.statusImmune = 0;
  }
  if (ab(f, 'zerotohero') && f.alive) f.hero = true; // comes back in as Hero Palafin
  f.seed = null; // switching out shakes off Leech Seed
  f.perishT = 0;
  f.glaiveT = 0;
}

/** Final damage tweaks: Disguise blocks the first hit. */
export function adjustDamage(game, att, def, dmg) {
  if (dmg > 0 && hitMove && OHKO.includes(hitMove.id)) dmg = Math.ceil(def.hp);
  if (dmg > 0 && hitMove?.id === 'endeavor') dmg = Math.max(0, Math.ceil(def.hp - att.hp)); // down to the user's HP
  if (hitMove?.id === 'falseswipe' && dmg >= def.hp && def.hp > 1) return Math.ceil(def.hp) - 1; // always leaves 1 HP // one-hit KO: all of it, whatever the hit's share
  if (def.endureT > 0 && dmg >= def.hp) {
    // Endure: hangs on with 1 HP.
    game.ui?.log(t('enduredHit', { who: game.who(def) }));
    return Math.max(0, def.hp - 1);
  }
  if (dmg >= def.hp && def.hp >= def.maxHp && defAb(att, def, 'sturdy')) {
    ability(game, def);
    game.ui?.log(t('enduredHit', { who: game.who(def) }));
    return def.hp - 1;
  }
  if (dmg > 0 && defAb(att, def, 'disguise') && !def.disguiseBroken) {
    def.disguiseBroken = true;
    ability(game, def);
    game.ui?.log(t('disguiseBusted', { who: game.who(def) }));
    return Math.floor((def.maxHp / 8) * HP_FX);
  }
  return dmg;
}

// ---------- casting ----------
/** Paralysis may stop a cast; confusion may make it hit itself. Returns false if the cast is lost. */
/** Last Resort: every other move has been used since it came in. */
const lastResortReady = (f) => f.moves.every((x) => x === 'lastresort' || f.usedMoves?.has(x));
export function beforeCast(game, f, target, id) {
  if (f.status?.id === 'par' && Math.random() < 0.2) {
    say(game, 'fullPara', { who: game.who(f) });
    float(game, f, t('stn_par'), '#f8e048');
    fxAt(game, MOVEFX.status.par, f);
    f.castGap = 0.8;
    return false;
  }
  f.quickDrawRoll = ab(f, 'quickdraw') && Math.random() < 0.3; // Quick Draw
  if (f.loveT > 0 && Math.random() < 0.5) {
    say(game, 'immobilizedLove', { who: game.who(f) });
    fxAt(game, MOVEFX.moves.attract?.hit, f, { dy: -14 });
    f.castGap = 0.8;
    return false;
  }
  if (id === 'lastresort' && !lastResortReady(f)) {
    say(game, 'lastResortFail', { who: game.who(f) });
    float(game, f, t('failed'), '#c8c8c8');
    f.cd[id] = 2;
    f.castGap = 0.5;
    return false;
  }
  if (f.powderT > 0 && DB.moves[id]?.category !== 'Status' && moveType(f, DB.moves[id]) === 'Fire') {
    // Powder: the Fire move ignites the powder and fails.
    f.powderT = 0;
    say(game, 'powderBlew', { who: game.who(f) });
    fxAt(game, MOVEFX.common.hitBig || MOVEFX.status.brn, f);
    game.addEffect(new Effect({ fx: 'Explosion.None', fps: 30, scale: 1.1 }, f.x, f.y - 6));
    if (!ab(f, 'magicguard')) hurt(game, f, 0.25, '#f8a858');
    f.cd[id] = DB.moves[id].cooldown;
    f.castGap = 0.8;
    return false;
  }
  if (f.confusedT > 0 && Math.random() < 0.25) {
    say(game, 'hitSelf');
    const dmg = Math.max(1, Math.floor((Math.floor((22 * 40 * f.stats.atk) / f.stats.def) / 50 + 2) * (0.85 + Math.random() * 0.15)));
    f.takeHit(dmg, f.facing + Math.PI);
    game.addEffect(new FloatText(String(dmg), f.x, f.y - 20, '#f8f8f8'));
    f.castGap = 0.8;
    return false;
  }
  // Anticipation: a super-effective wind-up aimed at it recharges its dodge.
  if (target && ab(target, 'anticipation') && target.anticipateT <= 0) {
    const mv = DB.moves[id];
    if (mv.category !== 'Status' && effectiveness(mv.type, target.types) > 1) {
      target.anticipateT = 8;
      target.dodgeCd = 0;
      ability(game, target);
    }
  }
  return true;
}

/** Is the attacker allowed to land a hit through the defender's dodge? (No Guard) */
export const noGuard = (att, def) => ab(att, 'noguard') || ab(def, 'noguard') || att?.lockOnT > 0 || def?.scentT > 0 || def?.teleT > 0; // Sweet Scent: can't dodge // Lock-On: sure to hit

const SELF_BUFF = (m) => m.category === 'Status' && m.target === 'self' && m.boosts;
// Healing skills (Moonlight / Synthesis heal by weather, so the data has no fixed fraction).
const WEATHER_HEAL = ['moonlight', 'synthesis', 'morningsun'];
const isHeal = (m) => !!m.heal || WEATHER_HEAL.includes(m.id);

/** Smart auto-cast: skip skills that would be wasted right now. */
export function wantsMove(game, f, id, foe) {
  const m = DB.moves[id];
  const fx = MOVEFX.moves[id];
  if (!m || !fx) return false;
  const w = weatherNow(game);
  if (fx.behavior === 'hazard') return !!foe?.alive && (game.hazardCount?.(f, id) ?? 0) < (fx.max || 6) - 1;
  if (f.tauntT > 0 && m.category === 'Status') return false; // Taunt
  if (f.disabled?.id === id) return false; // Disable
  if (f.tormentT > 0 && f.lastMove === id) return false; // Torment
  if (game.enemiesOf(f).some((e) => e.imprisonT > 0 && e.moves.includes(id))) return false; // Imprison
  if (f.throatT > 0 && m.flags?.includes('sound')) return false; // Throat Chop
  if (fx.stance && !fx.stance.bide) return threatenedBy(game, f, fx.stance.cat);
  if (fx.behavior === 'self') {
    if (id === 'auroraveil') return w === 'snowscape' && !sideOn(game, f.team, id);
    if (SIDE_TIME[id]) return !sideOn(game, f.team, id);
    if (id === 'sleeptalk') return f.status?.id === 'slp';
    if (id === 'splash') return f.moves.every((x) => x === 'splash' || (f.cd[x] || 0) > 0); // only when it has nothing better to do
    if (id === 'charge') return !f.charged && f.moves.some((x) => DB.moves[x]?.type === 'Electric' && DB.moves[x].category !== 'Status');
    if (id === 'autotomize') return stageOf(f, 'spe') < 3;
    if (id === 'shoreup') return f.hp < f.maxHp * 0.6;
    if (id === 'electricterrain' || id === 'grassyterrain') return terrainNow(game) !== id.replace('terrain', '');
    if (id === 'lunardance') return f.hp < f.maxHp * 0.3 && (game.benchOf?.(f.slot) || []).some((o) => o.hp < o.maxHp * 0.7);
    if (id === 'filletaway') return f.hp > f.maxHp * 0.6 && stageOf(f, 'atk') < 2;
    if (id === 'stuffcheeks') return !!f.item && !f.itemSpent && !!f.mods.sitrus && f.hp < f.maxHp * 0.7;
    if (id === 'decorate') return allies(game, f).some((o) => stageOf(o, 'atk') < 3);
    if (id === 'shedtail') return f.hp > f.maxHp * 0.55 && (game.benchOf?.(f.slot) || []).length > 0;
    if (id === 'stockpile') return (f.stock || 0) < 3;
    if (id === 'swallow') return (f.stock || 0) > 0 && f.hp < f.maxHp * 0.6;
    if (id === 'batonpass') return Object.values(f.boosts).reduce((n, b) => n + b.n, 0) >= 2 && (game.benchOf?.(f.slot) || []).length > 0;
    if (id === 'mirrormove' || id === 'copycat') return !!foe?.lastMove && (game.fightTime || 0) - (foe.lastMoveAt || 0) < 2 && !!MOVEFX.moves[foe.lastMove] && !['mirrormove', 'copycat', 'transform', 'sketch'].includes(foe.lastMove) && f.distTo(foe) < (MOVEFX.moves[foe.lastMove].range || 200);
    if (id === 'conversion') return !f.colorType;
    if (id === 'endure') return f.hp < f.maxHp * 0.3 && threatened(game, f);
    if (id === 'laserfocus') return !(f.focusT > 0);
    if (id === 'magiccoat') return game.enemiesOf(f).some((e) => e.cast && !e.cast.released && e.cast.move.category === 'Status' && MOVEFX.moves[e.cast.id]?.behavior !== 'self');
    if (id === 'craftyshield') return [f, ...allies(game, f)].some((o) => game.enemiesOf(o).some((e) => e.cast && !e.cast.released && e.cast.move.category === 'Status' && MOVEFX.moves[e.cast.id]?.behavior !== 'self'));
    if (id === 'refresh') return ['brn', 'psn', 'tox', 'par'].includes(f.status?.id);
    if (id === 'mudsport') return !!foe && (game.fightTime || 0) > (game.mudSportUntil || 0) && foe.moves.some((x) => DB.moves[x]?.type === 'Electric' && DB.moves[x].category !== 'Status');
    if (id === 'watersport') return !!foe && (game.fightTime || 0) > (game.waterSportUntil || 0) && foe.moves.some((x) => DB.moves[x]?.type === 'Fire' && DB.moves[x].category !== 'Status');
    if (id === 'celebrate') return f.moves.every((x) => x === 'celebrate' || (f.cd[x] || 0) > 0);
    if (id === 'aromaticmist') return allies(game, f).some((o) => stageOf(o, 'spd') < 3);
    if (id === 'imprison') return !(f.imprisonT > 0) && !!foe && foe.moves.some((x) => x !== 'imprison' && f.moves.includes(x));
    if (id === 'recycle') return !!f.item && f.itemSpent;
    if (id === 'afteryou') return allies(game, f).some((o) => Object.values(o.cd).some((v) => v > 1.5));
    if (id === 'acupressure') return ['atk', 'def', 'spa', 'spd', 'spe'].some((k) => stageOf(f, k) < 4);
    if (id === 'takeheart') return !!f.status || stageOf(f, 'spa') < 3;
    if (id === 'magneticflux') return [f, ...allies(game, f)].some((o) => (ab(o, 'plus') || ab(o, 'minus')) && stageOf(o, 'def') < 3);
    if (id === 'lunarblessing') return [f, ...allies(game, f)].some((o) => o.hp < o.maxHp * 0.7 || o.status);
    if (id === 'chillyreception') return w !== 'snowscape';
    if (id === 'clangoroussoul') return f.hp > f.maxHp * 0.5 && stageOf(f, 'atk') < 3;
    if (id === 'revivalblessing') return (game.parties?.[f.slot]?.members || []).some((o) => o !== f && o.ko);
    if (id === 'courtchange') return game.objects.some((o) => o.hazard && !o.dead && o.owner?.team !== f.team) || Object.keys(game.sides?.[1 - f.team] || {}).length > Object.keys(game.sides?.[f.team] || {}).length;
    if (id === 'fairylock') return (game.mode?.party || 1) > 1 && !!foe && foe.hp < foe.maxHp * 0.4 && (game.fightTime || 0) > (game.fairyLockUntil || 0);
    if (id === 'teatime') return !!f.item && !f.itemSpent && !!f.mods.sitrus && f.hp < f.maxHp * 0.7;
    if (id === 'doubleteam') return !(f.decoys > 0);
    if (id === 'minimize') return !(f.minT > 0) && !game.enemiesOf(f).some((e) => e.moves.some((x) => STOMPS.includes(x)));
    if (id === 'quickguard') return game.enemiesOf(f).some((e) => e.cast && !e.cast.released && e.cast.move.category !== 'Status' && hasPriority(e, e.cast.move));
    if (id === 'wideguard') return game.enemiesOf(f).some((e) => e.cast && !e.cast.released && e.cast.move.category !== 'Status' && AREA.includes(MOVEFX.moves[e.cast.id]?.behavior));
    if (id === 'mist') return !sideOn(game, f.team, 'mist') && game.enemiesOf(f).some((e) => ab(e, 'intimidate') || e.moves.some((x) => Object.values(DB.moves[x]?.boosts || {}).some((v) => v < 0)));
    if (id === 'lockon') return !(f.lockOnT > 0) && (f.moves.some((x) => OHKO.includes(x) || ['zapcannon', 'dynamicpunch', 'inferno'].includes(x)) || !!foe?.decoys || foe?.minT > 0);
    if (id === 'allyswitch') return allies(game, f).some((o) => !o.commanding && threatenedBy(game, o, 'any')) || (threatened(game, f) && allies(game, f).length > 0);
    if (id === 'wonderroom') return !game.room && !!foe && (foe.statVal('atk') > foe.statVal('spa') ? f.statVal('spd') > f.statVal('def') * 1.2 : f.statVal('def') > f.statVal('spd') * 1.2);
    if (id === 'perishsong') return !!foe && !game.fighters.some((o) => o.alive && o.perishT > 0) && (foe.trapT > 0 || f.hp / f.maxHp < 0.35) && foe.hp / foe.maxHp > f.hp / f.maxHp;
    if (id === 'helpinghand') return allies(game, f).some((o) => !(o.helpT > 0) && !o.commanding);
    if (id === 'floralhealing') return (allies(game, f).length ? allies(game, f) : [f]).some((o) => o.hp < o.maxHp * 0.6 && !(o.healBlockT > 0));
    if (id === 'ragepowder') return allies(game, f).length > 0 && !(f.followT > 0);
    if (id === 'howl') return [f, ...allies(game, f)].some((o) => stageOf(o, 'atk') < 3);
    if (id === 'gearup') return [f, ...allies(game, f)].some((o) => (ab(o, 'plus') || ab(o, 'minus')) && stageOf(o, 'atk') < 3);
    if (id === 'dragoncheer') return allies(game, f).some((o) => stageOf(o, 'crit') < 2);
    if (id === 'naturepower') return !!foe?.alive && f.distTo(foe) < 320;
    if (id === 'healpulse') return allies(game, f).some((o) => o.hp < o.maxHp * 0.6);
    if (id === 'bide') return threatened(game, f) && f.hp > f.maxHp * 0.4;
    if (id === 'coaching') return allies(game, f).length > 0 && allies(game, f).some((o) => stageOf(o, 'atk') < 3);
    if (id === 'lifedew' || id === 'junglehealing') return [f, ...allies(game, f)].some((o) => o.hp < o.maxHp * 0.7 || (id === 'junglehealing' && o.status));
    if (id === 'transform') return !!foe && !f.transformed && foe.data.key !== 'ditto';
    if (id === 'metronome') return !!foe && f.distTo(foe) < 260;
    if (id === 'curse') return f.types.includes('Ghost') ? !!foe && !foe.cursed && f.hp > f.maxHp * 0.5 : stageOf(f, 'atk') < 4;
    if (id === 'wish') return f.hp < f.maxHp * 0.7;
    if (id === 'healingwish') return f.hp < f.maxHp * 0.3 && (game.benchOf?.(f.slot) || []).some((o) => o.hp < o.maxHp * 0.7);
    if (id === 'aromatherapy' || id === 'healbell') return [...(game.parties[f.slot]?.members || []), ...allies(game, f)].some((o) => o.status && !o.ko);
    if (id === 'substitute') return !f.sub && f.hp > f.maxHp * 0.5;
    if (id === 'gravity') return !(game.gravity?.t > 0) && !!foe && foe.dodgeCd <= 0;
    if (id === 'magnetrise') return !(f.magnetT > 0) && !!foe && foe.moves.some((x) => DB.moves[x]?.type === 'Ground');
    if (id === 'aquaring' || id === 'ingrain') return !(f.ringT > 0) && f.hp < f.maxHp * 0.85;
    if (id === 'followme') return allies(game, f).length > 0 && !(f.followT > 0);
    if (id === 'powertrick') return !f.powerTrick && f.stats.def > f.stats.atk;
    if (id === 'teleport') return f.hp < f.maxHp * 0.35 && !!foe && f.distTo(foe) < 90;
    if (id === 'trickroom') return !trickRoom(game) && foe && foe.statVal('spe') > f.statVal('spe');
    if (id === 'psychicterrain' || id === 'mistyterrain') return terrainNow(game) !== id.replace('terrain', '');
    if (id === 'haze') return !!foe && Object.values(foe.boosts).reduce((n, b) => n + b.n, 0) >= 2;
    if (id === 'destinybond') return f.hp < f.maxHp * 0.3 && threatened(game, f);
    if (id === 'tidyup') return Object.values(f.boosts).some(() => true) ? stageOf(f, 'atk') < 3 : true;
    if (m.weather) return game.weather?.id !== m.weather;
    if (PROTECTS.includes(id)) return threatened(game, f);
    if (id === 'bellydrum') return f.hp > f.maxHp * 0.6 && stageOf(f, 'atk') < 4;
    if (isHeal(m) || id === 'rest') return f.hp < f.maxHp * (id === 'rest' ? 0.5 : 0.6) && !(id === 'rest' && f.status);
    if (id === 'focusenergy') return stageOf(f, 'crit') < 2;
    if (SELF_BUFF(m)) return Object.entries(m.boosts).some(([k, v]) => v > 0 && stageOf(f, k) < 4);
    return true;
  }
  if (!foe || !foe.alive) return false;
  if (f.distTo(foe) > fx.range + foe.radius) return false;
  if (!breaks(f) && wontAffect(f, foe, m)) return false;
  if (m.category === 'Status') {
    if (ab(foe, 'magicbounce')) return false;
    if (m.flags?.includes('powder') && foe.types.includes('Grass')) return false;
    if (m.status) return !statusBlock(game, foe, m.status, f) && !(m.status === 'par' && effectiveness('Electric', foe.types) === 0);
    if (m.volatile === 'confusion') return foe.confusedT <= 0;
    if (m.volatile === 'leechseed') return !foe.seed && !foe.types.includes('Grass');
    if (m.volatile === 'yawn') return !foe.status && !(foe.yawnT > 0) && !statusBlock(game, foe, 'slp', f);
    if (m.volatile === 'octolock') return !foe.octo;
    if (m.volatile === 'gastroacid') return !(foe.gastroT > 0) && !UNSUPPRESSED.includes(foe.ability);
    if (id === 'painsplit') return f.hp / f.maxHp < foe.hp / foe.maxHp - 0.2;
    if (id === 'trick' || id === 'switcheroo') return !!(f.item && !f.itemSpent) !== !!(foe.item && !foe.itemSpent) || Math.random() < 0.1;
    if (id === 'topsyturvy') return Object.values(foe.boosts).reduce((n, b) => n + b.n, 0) >= 2;
    if (id === 'psychup') return Object.values(foe.boosts).reduce((n, b) => n + b.n, 0) >= 2;
    if (id === 'skillswap') return !UNSUPPRESSED.includes(foe.ability) && Math.random() < 0.3;
    if (id === 'partingshot') return true;
    if (id === 'psychoshift') return !!f.status && !foe.status && !statusBlock(game, foe, f.status.id, f);
    if (id === 'spicyextract') return stageOf(foe, 'def') > -4 && foe.moves.every((x) => DB.moves[x]?.category !== 'Physical');
    if (id === 'teeterdance') return foe.confusedT <= 0 && f.distTo(foe) < 120;
    if (id === 'telekinesis') return !(foe.teleT > 0);
    if (id === 'embargo') return !!foe.item && !foe.itemSpent && !(foe.embargoT > 0);
    if (id === 'nightmare') return foe.status?.id === 'slp' && !foe.nightmare;
    if (id === 'venomdrench') return foe.status?.id === 'psn' || foe.status?.id === 'tox';
    if (id === 'reflecttype') return foe.types.join() !== f.types.join() && Math.random() < 0.2;
    if (id === 'flash') return !(foe.inkT > 0);
    if (id === 'torment') return !(foe.tormentT > 0);
    if (id === 'block') return (game.mode?.party || 1) > 1 && !(foe.trapT > 0);
    if (id === 'sweetscent') return foe.decoys > 0 || foe.minT > 0 || (f.distTo(foe) < 110 && !(foe.scentT > 0));
    if (id === 'entrainment') return foe.ability !== f.ability && !UNSUPPRESSED.includes(foe.ability) && !UNSUPPRESSED.includes(f.ability) && (['truant', 'slowstart', 'defeatist', 'klutz', 'stall', 'simple'].includes(f.ability) || Math.random() < 0.1);
    if (id === 'simplebeam') return foe.ability !== 'simple' && !UNSUPPRESSED.includes(foe.ability) && (Object.values(foe.boosts).some((b) => b.n < 0) || Math.random() < 0.15);
    if (id === 'heartswap') return Object.values(foe.boosts).reduce((n, b) => n + b.n, 0) > Object.values(f.boosts).reduce((n, b) => n + b.n, 0) + 1;
    if (id === 'forestscurse') return !foe.types.includes('Grass') && f.moves.some((x) => ['Fire', 'Ice', 'Flying', 'Poison', 'Bug'].includes(DB.moves[x]?.type) && DB.moves[x].category !== 'Status');
    if (id === 'attract') return !(foe.loveT > 0) && !ab(foe, 'oblivious');
    if (id === 'mimic') return !!foe.lastMove && !f.moves.includes(foe.lastMove) && !!MOVEFX.moves[foe.lastMove] && !['mimic', 'sketch', 'transform', 'struggle'].includes(foe.lastMove);
    if (id === 'powerswap') return stageOf(foe, 'atk') + stageOf(foe, 'spa') > stageOf(f, 'atk') + stageOf(f, 'spa') + 1;
    if (id === 'guardswap') return stageOf(foe, 'def') + stageOf(foe, 'spd') > stageOf(f, 'def') + stageOf(f, 'spd') + 1;
    if (id === 'speedswap') return foe.stats.spe > f.stats.spe * 1.2;
    if (id === 'powersplit') return foe.stats.atk + foe.stats.spa > (f.stats.atk + f.stats.spa) * 1.2;
    if (id === 'guardsplit') return foe.stats.def + foe.stats.spd > (f.stats.def + f.stats.spd) * 1.2;
    if (id === 'quash') return !!foe.cast && !foe.cast.released;
    if (id === 'sandattack') return !(foe.inkT > 0);
    if (id === 'whirlwind') return f.distTo(foe) < 200;
    if (id === 'worryseed') return !['insomnia', 'truant', ...UNSUPPRESSED].includes(foe.ability) && (foe.moves.includes('rest') || foe.status?.id === 'slp' || Math.random() < 0.2);
    if (id === 'roleplay') return foe.ability !== f.ability && !UNSUPPRESSED.includes(foe.ability) && !['wonderguard', 'illusion', 'trace'].includes(foe.ability) && Math.random() < 0.3;
    if (id === 'meanlook') return (game.mode?.party || 1) > 1 && !(foe.trapT > 0);
    if (id === 'disable') return !!foe.lastMove && !foe.disabled && (game.fightTime || 0) - (foe.lastMoveAt || 0) < 4;
    if (id === 'soak') return !(foe.types.length === 1 && foe.types[0] === 'Water');
    if (id === 'memento') return f.hp < f.maxHp * 0.25;
    if (id === 'defog') return game.objects.some((o) => o.hazard && !o.dead) || ['reflect', 'lightscreen', 'auroraveil', 'safeguard'].some((k) => sideOn(game, foe.team, k));
    if (id === 'roar') return f.distTo(foe) < 100;
    if (id === 'whirlwind') return f.distTo(foe) < 200;
    if (id === 'smokescreen') return !(foe.inkT > 0);
    if (id === 'powder') return !(foe.powderT > 0) && foe.moves.some((x) => DB.moves[x]?.type === 'Fire' && DB.moves[x].category !== 'Status');
    if (id === 'spite') return !!foe.lastMove && (foe.cd[foe.lastMove] || 0) < 1;
    if (id === 'swagger' || id === 'flatter') return foe.confusedT <= 0;
    if (id === 'sketch') return !!foe.lastMove && !f.moves.includes(foe.lastMove) && !!MOVEFX.moves[foe.lastMove];
    if (m.volatile === 'taunt') return !(foe.tauntT > 0) && foe.moves.some((x) => DB.moves[x]?.category === 'Status');
    if (m.volatile === 'encore') return !!foe.lastMove && !foe.encore && (game.fightTime || 0) - (foe.lastMoveAt || 0) < 3;
    if (id === 'strengthsap') return f.hp < f.maxHp * 0.7;
    return true;
  }
  // Damaging: never waste a move the target is immune to (or absorbs).
  const type = moveType(f, m);
  const scrappy = (ab(f, 'scrappy') || ab(f, 'mindseye')) && (type === 'Normal' || type === 'Fighting');
  const arrows = id === 'thousandarrows';
  if (effectiveness(type, scrappy || arrows ? foe.types.filter((x) => x !== (arrows ? 'Flying' : 'Ghost')) : foe.types) === 0) return false;
  if (!breaks(f) && immuneAbility(foe, type) && id !== 'thousandarrows') return false;
  if (id === 'solarbeam' && w === 'raindance') return Math.random() < 0.02;
  if (id === 'lastresort') return lastResortReady(f);
  if (id === 'endeavor') return foe.hp - f.hp > foe.maxHp * 0.25;
  if (id === 'steelbeam') return f.hp > f.maxHp * 0.55 || foe.hp < foe.maxHp * 0.3;
  if (id === 'synchronoise') return foe.types.some((x) => f.types.includes(x));
  if (id === 'wakeupslap') return foe.status?.id === 'slp' || Math.random() < 0.5;
  if (id === 'thunderclap') return !!foe.cast && !foe.cast.released;
  if (id === 'upperhand') return !!foe.cast && !foe.cast.released;
  if (OHKO.includes(id)) return !(ab(foe, 'sturdy') && !breaks(f)) && !(id === 'sheercold' && foe.types.includes('Ice'));
  if (id === 'fakeout' || id === 'firstimpression') return (game.fightTime || 0) - (f.enteredAt || 0) < 4;
  if (id === 'focuspunch') return !threatened(game, f); // don't tighten focus with an attack coming
  if (id === 'mindblown') return f.hp > f.maxHp * 0.55 || foe.hp < foe.maxHp * 0.3;
  if (id === 'saltcure' && foe.salt) return Math.random() < 0.3;
  if (id === 'explosion' || id === 'selfdestruct') return !game.fighters.some((o) => o.alive && ab(o, 'damp')) && (f.hp < f.maxHp * 0.25 || ((game.benchOf?.(f.slot) || []).length > 0 && f.hp < f.maxHp * 0.5)) && f.distTo(foe) < 90;
  if (id === 'poltergeist') return !!foe.item && !foe.itemSpent;
  if (id === 'fling') return !!f.item && !f.itemSpent;
  if (id === 'snore') return f.status?.id === 'slp';
  if (id === 'belch') return !!f.ateBerry;
  if (id === 'finalgambit') return f.hp >= foe.hp * 0.8 && f.distTo(foe) < 200;
  if (id === 'psychicnoise') return true;
  if (id === 'dreameater') return foe.status?.id === 'slp' || ab(foe, 'comatose');
  if (id === 'spitup') return (f.stock || 0) > 0;
  if (id === 'burnup') return f.types.includes('Fire');
  if (id === 'steelroller') return !!game.terrain;
  if (id === 'comeuppance') return (game.fightTime || 0) - (f.lastHurtAt ?? -99) < 3 && (f.lastHurtDmg || 0) > 0;
  if (id === 'mistyexplosion') return (f.hp < f.maxHp * 0.25 || ((game.benchOf?.(f.slot) || []).length > 0 && f.hp < f.maxHp * 0.5)) && f.distTo(foe) < 90;
  if (id === 'chloroblast') return f.hp > f.maxHp * 0.6 || foe.hp < foe.maxHp * 0.25;
  if (id === 'doubleshock') return f.types.includes('Electric');
  if (m.category !== 'Status' && foe.magnetT > 0 && type === 'Ground') return false;
  if (m.category !== 'Status' && ab(foe, 'wonderguard') && !breaks(f) && effectiveness(type, foe.types) <= 1) return false;
  return true;
}

/** Abilities that make a move do nothing (Bulletproof, Soundproof, Overcoat, Good as Gold, Prankster vs Dark). */
function wontAffect(f, foe, m) {
  if (ab(foe, 'bulletproof') && m.flags?.includes('bullet')) return true;
  if (ab(foe, 'soundproof') && m.flags?.includes('sound')) return true;
  if (ab(foe, 'overcoat') && m.flags?.includes('powder')) return true;
  if (m.category === 'Status' && (ab(foe, 'goodasgold') || (ab(f, 'prankster') && foe.types.includes('Dark')))) return true;
  return false;
}

/** Is something about to hit f? (for Protect) */
export function threatened(game, f) {
  for (const e of game.enemiesOf(f)) {
    if (e.cast && !e.cast.released && f.distTo(e) < MOVEFX.moves[e.cast.id].range + f.radius) return true;
  }
  for (const o of game.objects) {
    if (o.speed && o.owner && o.owner.team !== f.team) {
      const dx = f.x - o.x;
      const dy = f.y - o.y;
      const d = Math.hypot(dx, dy);
      if (d < 90 && (dx * Math.cos(o.angle) + dy * Math.sin(o.angle)) / (d || 1) > 0.8) return true;
    } else if (o.radius && o.time && Math.hypot(f.x - o.x, f.y - o.y) < o.radius + f.radius) return true;
  }
  return false;
}

/** Is an attack of this category (Physical / Special / any) about to hit f? (Counter, Mirror Coat, Shell Trap) */
export function threatenedBy(game, f, cat) {
  const okCat = (m) => !!m && m.category !== 'Status' && (cat === 'any' || m.category === cat);
  for (const e of game.enemiesOf(f)) {
    if (e.cast && !e.cast.released && okCat(e.cast.move) && f.distTo(e) < MOVEFX.moves[e.cast.id].range + f.radius) return true;
  }
  for (const o of game.objects) {
    if (!o.speed || !o.owner || o.owner.team === f.team || !okCat(o.move)) continue;
    const dx = f.x - o.x;
    const dy = f.y - o.y;
    const d = Math.hypot(dx, dy);
    if (d < 110 && (dx * Math.cos(o.angle) + dy * Math.sin(o.angle)) / (d || 1) > 0.8) return true;
  }
  return false;
}

/** Counter / Mirror Coat / Shell Trap: the stance answers the hit it was waiting for. */
export function stanceAnswer(game, def, att, m, dmg) {
  const st = def.stance;
  if (!st || !def.alive || !att.alive || att === def || m.category === 'Status') return;
  if (st.bide) {
    st.stored += dmg; // Bide: soaks it up for now
    return;
  }
  if (st.cat !== 'any' && m.category !== st.cat) return;
  def.stance = null;
  const fx = MOVEFX.moves[st.id];
  game.after(0.08, () => {
    if (!def.alive || !att.alive) return;
    if (fx.stance.burst) return game.stanceBurst?.(def, st);
    // Counter / Mirror Coat: double the damage straight back.
    const back = Math.max(1, Math.round(dmg * (fx.stance.mul || 2))); // Counter ×2, Metal Burst ×1.5
    game.addEffect(new Effect(fx.hit, att.x, att.y - 6));
    att.takeHit(back, def.angleTo(att), 1.6);
    game.addEffect(new FloatText(String(back), att.x, att.y - 20, '#f8f800', true));
    say(game, 'countered', { who: game.who(def), foe: game.who(att) });
    game.shake(6, 0.25);
    game.sfx?.('hitBig');
    if (att.ko) onKnockOut(game, def, DB.moves[st.id], att);
  }, null);
}

// Abilities that make a Pokémon immune to a type (and what they do when hit by it).
const IMMUNE = {
  waterabsorb: 'Water', flashfire: 'Fire', lightningrod: 'Electric', voltabsorb: 'Electric', sapsipper: 'Grass', levitate: 'Ground',
  motordrive: 'Electric', dryskin: 'Water', stormdrain: 'Water', wellbakedbody: 'Fire', eelevate: 'Ground', eartheater: 'Ground',
};
const immuneAbility = (f, type) => IMMUNE[f?.ability] === type;

// ---------- hits ----------
/**
 * Before damage: Protect, absorbing abilities, evasion (Hustle / Telepathy / Sand Veil).
 * Returns true when the hit is stopped.
 */
export function preHit(game, att, def, cast) {
  const r = preHitInner(game, att, def, cast);
  if (r) att.failAt = game.fightTime || 0; // Stomping Tantrum remembers a blocked / missed attack
  return r;
}

function preHitInner(game, att, def, cast) {
  const m = cast.move;
  const x = MOVEFX.moves[m.id]?.extra || {};
  const throughProtect = ab(att, 'infiltrator') || m.noProtect || ((ab(att, 'unseenfist') || ab(att, 'piercingdrill')) && m.flags?.includes('contact'));
  if (def.protectT > 0 && !throughProtect) {
    if (x.breakProtect) {
      // Raging Bull smashes through.
      def.protectT = 0;
      float(game, def, t('shieldBroken'), '#f8a048', true);
      say(game, 'brokeProtect', { who: game.who(def) });
    } else {
      float(game, def, t('protected'), '#88f8f8');
      fxAt(game, MOVEFX.status[def.protectKind] || MOVEFX.status.protect, def, { follow: def });
      if (m.flags?.includes('contact') && att.alive && att !== def && !ab(att, 'longreach')) {
        if (def.protectKind === 'spikyshield') hurt(game, att, 0.125, '#78c850');
        if (def.protectKind === 'kingsshield') boost(game, att, { atk: -1 }, def);
        if (def.protectKind === 'obstruct') boost(game, att, { def: -2 }, def);
        if (def.protectKind === 'silktrap') boost(game, att, { spe: -1 }, def);
        if (def.protectKind === 'banefulbunker') inflict(game, att, 'psn', def);
        if (def.protectKind === 'burningbulwark') inflict(game, att, 'brn', def);
      }
      return true;
    }
  }
  const nope = () => {
    ability(game, def);
    game.ui?.log(t('noEffect', { who: game.who(def) }));
    return true;
  };
  if (att.team !== def.team) {
    if (defAb(att, def, 'bulletproof') && m.flags?.includes('bullet')) return nope();
    if (defAb(att, def, 'soundproof') && m.flags?.includes('sound')) return nope();
    if (defAb(att, def, 'overcoat') && m.flags?.includes('powder')) return nope();
    if (defAb(att, def, 'goodasgold') && m.category === 'Status') return nope();
    // Psychic Terrain: grounded Pokémon can't be hit by priority moves.
    if (hasPriority(att, m) && m.category !== 'Status' && terrainNow(game) === 'psychic' && grounded(def)) {
      game.ui?.log(t('psychicProtected', { who: game.who(def) }));
      return true;
    }
    if (m.id === 'brickbreak' && ['reflect', 'lightscreen', 'auroraveil'].some((k) => sideOn(game, def.team, k))) {
      for (const k of ['reflect', 'lightscreen', 'auroraveil']) delete game.sides[def.team][k];
      say(game, 'screensBroke', { team: def.team + 1 });
    }
    if (m.category === 'Status' && sideOn(game, def.team, 'craftyshield')) {
      say(game, 'guarded', { who: game.who(def) });
      return true;
    }
    if (m.id === 'synchronoise' && !def.types.some((x) => att.types.includes(x))) return nope();
    if (def.teleT > 0 && m.category !== 'Status' && moveType(att, m) === 'Ground') return nope(); // lifted by Telekinesis
    if (m.category !== 'Status' && game.weather?.primal === 'heavyrain' && moveType(att, m) === 'Fire') {
      say(game, 'fizzledRain');
      return true;
    }
    if (m.category !== 'Status' && game.weather?.primal === 'harshsun' && moveType(att, m) === 'Water') {
      say(game, 'fizzledSun');
      return true;
    }
    if (m.category !== 'Status' && sideOn(game, def.team, 'quickguard') && hasPriority(att, m)) {
      say(game, 'guarded', { who: game.who(def) });
      return true;
    }
    if (m.category !== 'Status' && sideOn(game, def.team, 'wideguard') && AREA.includes(MOVEFX.moves[m.id]?.behavior)) {
      say(game, 'guarded', { who: game.who(def) });
      return true;
    }
    if (m.category !== 'Status' && def.decoys > 0 && !noGuard(att, def) && Math.random() < 0.5) {
      // Double Team: the hit lands on an illusory copy.
      def.decoys--;
      float(game, def, t('missed'), '#c8c8c8');
      say(game, 'decoyHit', { who: game.who(def) });
      return true;
    }
    if (m.category !== 'Status' && def.minT > 0 && !STOMPS.includes(m.id) && !noGuard(att, def) && Math.random() < 0.3) return miss(game, att, def);
    if (OHKO.includes(m.id)) {
      // One-hit KO: Sturdy holds, Ice types ignore Sheer Cold, and most of the time it just misses.
      if (defAb(att, def, 'sturdy') || (m.id === 'sheercold' && def.types.includes('Ice'))) return nope();
      // One roll per use (a multi-contact animation doesn't get extra tries).
      cast.ohkoHit ??= Math.random() < (m.id === 'sheercold' && !att.types.includes('Ice') ? 0.2 : 0.3);
      if (effectiveness(moveType(att, m), def.types) > 0 && !cast.ohkoHit) return miss(game, att, def);
    }
    if (m.id === 'endeavor' && def.hp <= att.hp) {
      float(game, def, t('failed'), '#c8c8c8');
      return true;
    }
    if ((m.id === 'upperhand' || m.id === 'thunderclap') && !(def.cast && !def.cast.released)) {
      float(game, def, t('failed'), '#c8c8c8');
      return true;
    }
    if (m.flags?.includes('wind') && defAb(att, def, 'windrider')) {
      boost(game, def, { atk: 1 }, def);
      return nope();
    }
    if (m.category === 'Status' && defAb(att, def, 'wonderskin') && Math.random() < 0.5) return nope();
    // Queenly Majesty / Dazzling / Armor Tail: foes' priority moves can't touch it (or its partner).
    if (hasPriority(att, m) && [def, ...allies(game, def)].some((o) => ['queenlymajesty', 'dazzling', 'armortail'].some((a2) => defAb(att, o, a2)))) return nope();
    if (m.id === 'present' && att.presentPower === 0) {
      // Present: sometimes it's a gift that heals the target instead.
      healText(game, def, def.heal(def.maxHp * 0.08));
      say(game, 'presentHeal', { who: game.who(def) });
      return true;
    }
    if (m.id === 'dreameater' && def.status?.id !== 'slp' && !ab(def, 'comatose')) {
      float(game, def, t('failed'), '#c8c8c8');
      return true;
    }
    if (m.id === 'poltergeist' && (!def.item || def.itemSpent)) {
      float(game, def, t('failed'), '#c8c8c8');
      return true;
    }
    if (m.category !== 'Status' && def.magnetT > 0 && moveType(att, m) === 'Ground' && !(game.gravity?.t > 0)) {
      game.ui?.log(t('noEffect', { who: game.who(def) }));
      return true;
    }
    // Wonder Guard: only super-effective hits get through.
    if (m.category !== 'Status' && defAb(att, def, 'wonderguard') && m.id !== 'struggle' && effectiveness(moveType(att, m), def.types) <= 1) return nope();
    if (m.category === 'Status' && ab(att, 'prankster') && def.types.includes('Dark')) {
      game.ui?.log(t('noEffect', { who: game.who(def) }));
      return true;
    }
  }
  if (m.category !== 'Status' && !breaks(att) && immuneAbility(def, moveType(att, m)) && m.id !== 'thousandarrows') {
    ability(game, def);
    if (ab(def, 'waterabsorb') || ab(def, 'voltabsorb') || ab(def, 'eartheater')) def.heal(def.maxHp * 0.25);
    if (ab(def, 'flashfire') && !def.flashFire) def.flashFire = true;
    if (ab(def, 'lightningrod') || ab(def, 'stormdrain')) boost(game, def, { spa: 1 }, def);
    if (ab(def, 'sapsipper')) boost(game, def, { atk: 1 }, def);
    if (ab(def, 'motordrive')) boost(game, def, { spe: 1 }, def);
    if (ab(def, 'wellbakedbody')) boost(game, def, { def: 2 }, def);
    if (ab(def, 'dryskin')) def.heal(def.maxHp * 0.25);
    game.ui?.log(t('noEffect', { who: game.who(def) }));
    return true;
  }
  if (m.category === 'Physical' && ab(att, 'hustle') && Math.random() < 0.2) return miss(game, att, def);
  const sharpEyed = ab(att, 'keeneye') || ab(att, 'mindseye') || ab(att, 'illuminate') || ab(att, 'compoundeyes') || victoryStar(game, att);
  if (m.category !== 'Status' && !noGuard(att, def) && !sharpEyed) {
    if (defAb(att, def, 'snowcloak') && weatherNow(game) === 'snowscape' && Math.random() < 0.2) return miss(game, att, def);
    if (defAb(att, def, 'telepathy') && Math.random() < 0.1) return miss(game, att, def);
    if (defAb(att, def, 'tangledfeet') && def.confusedT > 0 && Math.random() < 0.3) return miss(game, att, def);
    if (defAb(att, def, 'sandveil') && weatherNow(game) === 'sandstorm' && Math.random() < 0.2) return miss(game, att, def);
  }
  // Spectral Thief: steals the target's stat boosts before it strikes.
  if (m.id === 'spectralthief') {
    const up = Object.fromEntries(Object.entries(def.boosts).filter(([, b]) => b.n > 0).map(([k, b]) => [k, b.n]));
    if (Object.keys(up).length) {
      for (const k of Object.keys(up)) delete def.boosts[k];
      say(game, 'stoleBoosts', { who: game.who(att), foe: game.who(def) });
      boost(game, att, up, att);
    }
  }
  return false;
}

/** Victory Star: it and its partner's attacks ignore evasion, effect chances ×1.2. */
const victoryStar = (game, f) => [f, ...allies(game, f)].some((o) => ab(o, 'victorystar'));

function miss(game, att, def) {
  float(game, def, t('missed'), '#c8c8c8');
  say(game, 'avoided', { who: game.who(def) });
  return true;
}

/** Damage multipliers from abilities, weather, status, extra properties (see computeDamage). */
export function damageMods(game, att, def, cast) {
  const m = cast.move;
  const x = MOVEFX.moves[m.id]?.extra || {};
  let mul = 1;
  let power = m.id === 'watershuriken' && att.ash === true ? 20 : m.power; // Ash-Greninja's Water Shuriken
  const type = moveType(att, m);
  const pinch = att.hp <= att.maxHp / 3;
  const PINCH = { blaze: 'Fire', overgrow: 'Grass', torrent: 'Water', swarm: 'Bug' };
  if (pinch && PINCH[att.ability] === type) mul *= 1.5;
  if (type !== m.type) mul *= 1.2; // Pixilate
  if (ab(att, 'sharpness') && m.flags?.includes('slicing')) mul *= 1.5;
  if (ab(att, 'analytic') && (def.cast || def.castGap > 0)) mul *= 1.3;
  if (ab(att, 'rivalry') && def.types.some((ty) => att.types.includes(ty))) mul *= 1.25;
  if (ab(att, 'sheerforce') && m.secondary) mul *= 1.3;
  if (terrainNow(game) === 'grassy') {
    if (type === 'Grass' && grounded(att)) mul *= 1.3;
    if (m.id === 'earthquake' && grounded(def)) mul *= 0.5;
  }
  if (terrainNow(game) === 'electric' && type === 'Electric' && grounded(att)) mul *= 1.3;
  if (x.superOn && def.types.includes(x.superOn)) mul *= 4; // Freeze-Dry hits Water super effectively
  if (ab(att, 'reckless') && (m.recoil || MOVEFX.moves[m.id]?.crash)) mul *= 1.2;
  const aura = { Fairy: 'fairyaura', Dark: 'darkaura' }[type];
  if (aura && game.fighters.some((f) => f.alive && ab(f, aura))) mul *= game.fighters.some((f) => f.alive && ab(f, 'aurabreak')) ? 0.75 : 4 / 3;
  if (m.flags?.includes('sound')) {
    if (ab(att, 'punkrock')) mul *= 1.3;
    if (defAb(att, def, 'punkrock')) mul *= 0.5;
  }
  if (defAb(att, def, 'dryskin') && type === 'Fire') mul *= 1.25;
  if (ab(def, 'shadowshield') && def.hp >= def.maxHp) mul *= 0.5; // can't be broken
  if (m.id === 'collisioncourse' && effectiveness(type, def.types) > 1) mul *= 4 / 3;
  if (ab(att, 'technician') && power <= 60) mul *= 1.5;
  if (ab(att, 'ironfist') && m.flags?.includes('punch')) mul *= 1.2;
  if (att.flashFire && type === 'Fire') mul *= 1.5;
  if (defAb(att, def, 'multiscale') && def.hp >= def.maxHp) mul *= 0.5;
  if (defAb(att, def, 'thickfat') && (type === 'Fire' || type === 'Ice')) mul *= 0.5;
  if (defAb(att, def, 'damp') && MOVEFX.moves[m.id]?.behavior === 'burst') mul *= 0.75;
  if (m.category === 'Physical' && att.status?.id === 'brn' && !ab(att, 'guts') && m.id !== 'facade') mul *= 0.5;
  const w = weatherNow(game);
  if (w === 'raindance') mul *= type === 'Water' ? 1.5 : type === 'Fire' ? 0.5 : 1;
  if (w === 'sunnyday') mul *= type === 'Fire' || m.id === 'hydrosteam' ? 1.5 : type === 'Water' ? 0.5 : 1;
  if (w === 'sandstorm' && ab(att, 'sandforce') && ['Rock', 'Ground', 'Steel'].includes(type)) mul *= 1.3;
  if (x.hpPower) power = Math.max(1, Math.floor((power * att.hp) / att.maxHp)); // Eruption
  if (m.id === 'knockoff' && def.item && !def.itemSpent) power *= 1.5;
  if (m.id === 'heavyslam') {
    const r = ((att.data.weightkg || 1) * (att.weightMul || 1)) / ((def.data.weightkg || 1) * (def.weightMul || 1));
    power = r >= 5 ? 120 : r >= 4 ? 100 : r >= 3 ? 80 : r >= 2 ? 60 : 40;
  }
  if (m.id === 'acrobatics' && (!att.item || att.itemSpent)) power *= 2;
  if ((m.id === 'hex' || m.id === 'infernalparade') && (def.status || ab(def, 'comatose'))) power *= 2;
  if (type !== m.type && m.type === 'Normal' && ab(att, 'galvanize')) mul *= 1.2;
  if (ab(att, 'normalize')) mul *= 1.2;
  if (allies(game, att).some((o) => ab(o, 'powerspot'))) mul *= 1.3; // Power Spot
  if (m.category === 'Special' && game.fighters.some((o) => o.alive && o !== att && ab(o, 'vesselofruin'))) mul *= 0.75; // Vessel of Ruin
  if (m.id === 'ragefist') power = Math.min(350, 50 + 50 * (att.timesHit || 0));
  // Gyro Ball: stronger the slower the user is. Electro Ball: stronger the faster it is.
  if (m.id === 'gyroball') power = Math.max(1, Math.min(150, Math.floor((25 * def.statVal('spe')) / att.statVal('spe')) + 1));
  if (m.id === 'electroball') {
    const r = att.statVal('spe') / Math.max(1, def.statVal('spe'));
    power = r >= 4 ? 150 : r >= 3 ? 120 : r >= 2 ? 80 : r >= 1 ? 60 : 40;
  }
  // Type match after Scrappy (Normal / Fighting moves hit Ghosts) / Thousand Arrows (hits flying foes).
  const scrappy = ((ab(att, 'scrappy') || ab(att, 'mindseye')) && (type === 'Normal' || type === 'Fighting') && def.types.includes('Ghost')) || (m.id === 'thousandarrows' && def.types.includes('Flying'));
  const typeless = m.id === 'struggle'; // Struggle has no type: it hits everything for neutral damage
  const eff = typeless ? 1 : effectiveness(type, scrappy ? def.types.filter((x) => x !== 'Ghost' && !(m.id === 'thousandarrows' && x === 'Flying')) : def.types);
  if (m.id === 'lastrespects') power = 50 + 50 * (game.parties?.[att.slot]?.members.filter((o) => o !== att && o.ko).length || 0);
  if (STOMPS.includes(m.id) && def.minT > 0) power *= 2;
  if (m.id === 'return') power = 102;
  if (m.id === 'revenge' && (game.fightTime || 0) - (att.lastHurtAt ?? -99) < 2) power *= 2;
  if (m.id === 'wakeupslap' && def.status?.id === 'slp') power *= 2;
  if (m.id === 'smellingsalts' && def.status?.id === 'par') power *= 2;
  if (m.id === 'punishment') power = Math.min(200, 60 + 20 * Object.values(def.boosts).reduce((n, b) => n + Math.max(0, b.n), 0));
  if (m.id === 'wringout') power = Math.max(1, Math.floor((120 * def.hp) / def.maxHp));
  if (m.id === 'trumpcard') power = [40, 50, 60, 80, 200][Math.min(4, (att.trumpN || 1) - 1)];
  if (m.id === 'magnitude') power = cast.magnitude || 70;
  if (m.id === 'pursuit' && def.moving && Math.cos(def.facing - att.angleTo(def)) > 0.3) power *= 2; // running away
  if (type === 'Electric' && (game.fightTime || 0) < (game.mudSportUntil || 0)) mul *= 0.33;
  if (type === 'Fire' && (game.fightTime || 0) < (game.waterSportUntil || 0)) mul *= 0.33;
  if (m.id === 'terrainpulse' && terrainNow(game) && grounded(att)) power *= 2;
  if ((m.id === 'rollout' || m.id === 'iceball') && att.curled) power *= 2; // after Defense Curl // stomping a Minimized target
  if (m.category === 'Special' && allies(game, att).some((o) => ab(o, 'battery'))) mul *= 1.3; // Battery
  if (m.id === 'brine' && def.hp <= def.maxHp / 2) power *= 2;
  if (m.id === 'assurance' && (game.fightTime || 0) - (def.lastHurtAt ?? -99) < 1.5) power *= 2;
  if (m.id === 'lowkick' || m.id === 'grassknot') {
    const kg = (def.data.weightkg || 50) * (def.weightMul || 1);
    power = kg < 10 ? 20 : kg < 25 ? 40 : kg < 50 ? 60 : kg < 100 ? 80 : kg < 200 ? 100 : 120;
  }
  if (PLEDGES.includes(m.id) && (game.fightTime || 0) - (att.pledgeComboAt ?? -99) < 1.5) power *= 2; // combined Pledge
  if (m.id === 'powertrip') power = 20 + 20 * Object.values(att.boosts).reduce((n, b) => n + Math.max(0, b.n), 0);
  if (m.id === 'hardpress') power = Math.max(1, Math.floor((100 * def.hp) / def.maxHp));
  if (m.id === 'temperflare' && (game.fightTime || 0) - (att.failAt ?? -99) < 4) power *= 2;
  // Helping Hand: the partner's next attack is ×1.5.
  if (att.helpT > 0 || cast.helped) {
    cast.helped = true;
    att.helpT = 0;
    mul *= 1.5;
  }
  // Round: a duet — doubled right after its partner sang.
  if (m.id === 'round' && game.lastRound && game.lastRound.team === att.team && game.lastRound.by !== att && (game.fightTime || 0) - game.lastRound.at < 2) power *= 2;
  if (m.id === 'storedpower') power = 20 + 20 * Object.values(att.boosts).reduce((n, b) => n + Math.max(0, b.n), 0);
  if (m.id === 'crushgrip') power = Math.max(1, Math.floor((120 * def.hp) / def.maxHp));
  if (m.id === 'weatherball' && weatherNow(game)) power *= 2;
  if (m.id === 'facade' && att.status) power *= 2;
  if (m.id === 'venoshock' && (def.status?.id === 'psn' || def.status?.id === 'tox')) power *= 2;
  if (m.id === 'stompingtantrum' && (game.fightTime || 0) - (att.failAt ?? -99) < 4) power *= 2;
  if (m.id === 'retaliate' && (game.fightTime || 0) - (game.lastFaint?.[att.team] ?? -99) < 6) power *= 2;
  // Fusion Flare / Fusion Bolt: stronger right after the other one.
  if ((m.id === 'fusionflare' || m.id === 'fusionbolt') && game.lastFusion && game.lastFusion.id !== m.id && (game.fightTime || 0) - game.lastFusion.at < 3) power *= 2;
  if (ab(att, 'defeatist') && att.hp < att.maxHp / 2) mul *= 0.5;
  if (m.id === 'barbbarrage' && (def.status?.id === 'psn' || def.status?.id === 'tox')) power *= 2;
  if (m.id === 'gravapple' && game.gravity?.t > 0) power *= 1.5;
  if (type === 'Rock' && ab(att, 'rockypayload')) mul *= 1.5;
  if (type === 'Steel' && [att, ...allies(game, att)].some((o) => ab(o, 'steelyspirit'))) mul *= 1.5;
  if (m.id === 'furycutter') power = Math.min(160, 40 * 2 ** ((att.streak?.id === 'furycutter' ? att.streak.n : 1) - 1));
  if (m.id === 'echoedvoice') power = Math.min(200, 40 * (att.streak?.id === 'echoedvoice' ? att.streak.n : 1));
  if (m.id === 'spitup') power = 100 * (att.spitStock || 1);
  if (m.id === 'reversal' || m.id === 'flail') {
    const r = att.hp / att.maxHp;
    power = r <= 0.04 ? 200 : r <= 0.1 ? 150 : r <= 0.2 ? 100 : r <= 0.35 ? 80 : r <= 0.69 ? 40 : 20;
  }
  if (m.id === 'lashout' && Object.values(att.boosts).some((b) => b.n < 0)) power *= 2;
  if (m.id === 'beatup') power = 50;
  if (m.id === 'fling') power = 80;
  if (m.id === 'mistyexplosion' && terrainNow(game) === 'misty') power *= 1.5;
  // Wind Power: charged by wind, its next Electric move is doubled.
  if (att.charged && type === 'Electric') {
    power *= 2;
    att.charged = false;
  }
  if (m.id === 'avalanche' && (game.fightTime || 0) - (att.lastHurtAt ?? -99) < 2) power *= 2; // hit back harder
  if (m.id === 'risingvoltage' && terrainNow(game) === 'electric' && grounded(def)) power *= 2;
  if (m.id === 'heatcrash') {
    const r = (att.data.weightkg || 1) / (def.data.weightkg || 1);
    power = r >= 5 ? 120 : r >= 4 ? 100 : r >= 3 ? 80 : r >= 2 ? 60 : 40;
  }
  if (m.id === 'present') power = att.presentPower || 40;
  if (m.flags?.includes('contact') && ab(att, 'toughclaws')) mul *= 1.3;
  if (m.category === 'Special' && defAb(att, def, 'icescales')) mul *= 0.5;
  // Beads of Ruin: everyone else's Sp. Def is lowered.
  if (m.category === 'Special' && game.fighters.some((o) => o.alive && o !== def && ab(o, 'beadsofruin'))) mul *= 4 / 3;
  if (type !== m.type && ab(att, 'refrigerate')) mul *= 1;
  // Bolt Beak / Fishious Rend: double power if the target hasn't attacked in the last 2 s.
  if (x.firstStrike && (game.fightTime || 0) - (def.lastMoveAt ?? -99) > 2) mul *= 2;
  if (m.id === 'ficklebeam' && Math.random() < 0.3) {
    power *= 2;
    say(game, 'fickle');
  }
  if (m.id === 'expandingforce' && terrainNow(game) === 'psychic') power *= 1.5;
  if (m.id === 'psyblade' && terrainNow(game) === 'electric') power *= 1.5;
  if (terrainNow(game) === 'psychic' && type === 'Psychic' && grounded(att)) mul *= 1.3;
  if (terrainNow(game) === 'misty' && type === 'Dragon' && grounded(def)) mul *= 0.5;
  if ((sideOn(game, def.team, m.category === 'Physical' ? 'reflect' : 'lightscreen') || sideOn(game, def.team, 'auroraveil')) && m.category !== 'Status') mul *= 0.5;
  if (type === 'Steel' && ab(att, 'steelworker')) mul *= 1.5;
  if (type === 'Dragon' && ab(att, 'dragonsmaw')) mul *= 1.5;
  if (m.flags?.includes('bite') && ab(att, 'strongjaw')) mul *= 1.5;
  if (type === 'Water' && ab(att, 'waterbubble')) mul *= 2;
  if (type === 'Fire' && (defAb(att, def, 'waterbubble') || defAb(att, def, 'heatproof'))) mul *= 0.5;
  if (defAb(att, def, 'fluffy')) mul *= (m.flags?.includes('contact') ? 0.5 : 1) * (type === 'Fire' ? 2 : 1);
  if (ab(att, 'stakeout') && (game.fightTime || 0) - (def.enteredAt || 0) < 3) mul *= 2;
  // Friend Guard: its partner takes less damage.
  if (allies(game, def).some((o) => ab(o, 'friendguard'))) mul *= 0.75;
  if (eff > 0 && eff < 1 && ab(att, 'tintedlens')) mul *= 2;
  if (eff > 1 && ab(att, 'neuroforce')) mul *= 1.25; // Neuroforce
  if (def.protectT > 0 && ab(att, 'piercingdrill') && m.flags?.includes('contact')) mul *= 0.25; // drilled through Protect
  if (eff > 1 && (defAb(att, def, 'solidrock') || defAb(att, def, 'filter') || ab(def, 'prismarmor'))) mul *= 0.75;
  if (type === 'Electric' && ab(att, 'transistor')) mul *= 1.3;
  if (m.flags?.includes('pulse') && ab(att, 'megalauncher')) mul *= 1.5;
  if (type === 'Ghost' && defAb(att, def, 'purifyingsalt')) mul *= 0.5;
  if (def.glaiveT > 0) mul *= 2; // Glaive Rush leaves the user wide open
  // Protosynthesis: in sun its best stat is ×1.3 (handled in statVal); Photon Geyser hits with its better attack.
  let offStat = m.offStat;
  let defStat = m.defStat;
  if (((m.id === 'photongeyser' || m.id === 'terablast' || m.id === 'terastarstorm') && att.statVal('atk') > att.statVal('spa')) || (m.id === 'shellsidearm' && att.statVal('atk') / def.statVal('def') > att.statVal('spa') / def.statVal('spd'))) {
    offStat = 'atk';
    defStat = 'def';
  }
  if (x.punish && def.cast) mul *= x.punish; // Sucker Punch
  const stab = ab(att, 'protean') || ab(att, 'libero') || att.types.includes(type) ? (ab(att, 'adaptability') ? 2 : 1.5) : 1;
  if (att.focusT > 0 || cast.laser) {
    cast.laser = true;
    att.focusT = 0;
  }
  const critStage = cast.laser || m.willCrit || (ab(att, 'merciless') && (def.status?.id === 'psn' || def.status?.id === 'tox')) ? 3 : (m.critRatio ? m.critRatio - 1 : 0) + stageOf(att, 'crit') + (ab(att, 'superluck') ? 1 : 0);
  return {
    mul, power, stab, critStage, type,
    offStat, // Body Press attacks with Defense
    defStat, // Psyshock hits Defense
    // Tera Shell: at full HP, every hit is not very effective.
    // Delta Stream: strong winds take away the Flying type's weaknesses.
    eff: weatherNow(game) === 'strongwinds' && def.types.includes('Flying') && effectiveness(type, ['Flying']) > 1 ? effectiveness(type, def.types) / 2 : m.id === 'flyingpress' ? effectiveness('Fighting', def.types) * effectiveness('Flying', def.types) : defAb(att, def, 'terashell') && def.hp >= def.maxHp && eff > 0 && !typeless ? ((def.shellPop = true), 0.5) : scrappy || typeless ? eff : undefined,
    offFrom: m.id === 'foulplay' ? 'def' : null, // Foul Play uses the target's Attack
    // Seismic Toss: damage equal to the user's level. Ruination: 1/8 of the target's current HP.
    fixed: m.id === 'sonicboom' ? 20 : m.id === 'psywave' ? Math.round(LEVEL * (0.5 + Math.random())) : m.id === 'naturesmadness' ? Math.max(1, Math.floor((def.hp / 2) * HP_FX)) : m.id === 'endeavor' ? Math.max(1, Math.ceil(def.hp - att.hp)) : m.id === 'dragonrage' ? 40 : OHKO.includes(m.id) ? Math.max(1, Math.ceil(def.hp)) : m.id === 'finalgambit' ? Math.max(1, Math.round(att.hp)) : m.id === 'seismictoss' || m.id === 'nightshade' ? LEVEL : m.id === 'ruination' || m.id === 'superfang' ? Math.max(1, Math.floor((def.hp / 2) * HP_FX)) : m.id === 'comeuppance' ? Math.max(1, Math.round((att.lastHurtDmg || 0) * 1.5)) : 0,
    noCrit: defAb(att, def, 'shellarmor') || defAb(att, def, 'battlearmor'),
    critMul: ab(att, 'sniper') ? 2.25 : 1.5,
    noKnock: ab(def, 'stalwart'),
    ignoreAtkStages: defAb(att, def, 'unaware'), // the defender ignores the attacker's boosts
    ignoreDefStages: ab(att, 'unaware') || !!m.ignoreStages || !!x.ignoreStages,
  };
}

/** After a hit landed: original secondary effects + this game's extra properties + contact abilities. */
export function afterHit(game, att, def, cast, dmg, { angle = 0, crit = false } = {}) {
  const m = cast.move;
  const x = MOVEFX.moves[m.id]?.extra || {};
  const once = (cast.effected ||= new Set());
  const first = !once.has(def);
  once.add(def);
  const sg = (sideOn(game, att.team, 'rainbow') ? 2 : 1) * (ab(att, 'serenegrace') ? 2 : 1) * (ab(att, 'compoundeyes') ? 1.3 : 1) * (victoryStar(game, att) ? 1.2 : 1);

  if (dmg > 0 && def.stance) stanceAnswer(game, def, att, m, dmg);
  if (dmg > 0) {
    if (m.drain && att.alive && ab(def, 'liquidooze')) {
      ability(game, def);
      game.recoil(att, Math.max(1, Math.round(dmg * m.drain)), 'ooze', false);
    } else if (m.drain && att.alive) {
      const h = att.heal(Math.max(1, Math.round(dmg * m.drain)));
      if (h > 0) game.addEffect(new FloatText(`+${Math.round(h)}`, att.x, att.y - 24, '#78f878'));
    }
    if (m.recoil && !ab(att, 'rockhead')) game.recoil(att, Math.floor(dmg * m.recoil));
    if (def.status?.id === 'frz' && m.type === 'Fire') cureStatus(game, def);
  }
  if (first && def.alive) {
    for (const s of ab(att, 'sheerforce') || (ab(def, 'shielddust') && !s_selfOnly(m)) ? [] : m.secondary || []) {
      if (!chance(s.chance * sg)) continue;
      if (s.status) inflict(game, def, s.status, att);
      if (s.volatile === 'flinch') flinch(game, def, att);
      if (s.volatile === 'confusion') confuse(game, def);
      if (s.boosts) boost(game, def, s.boosts, att);
      if (s.selfBoosts) afterAttack(game, att, () => att.alive && boost(game, att, s.selfBoosts, att), cast); // Torch Song: after the whole attack
      if (s.volatile === 'saltcure') salt(game, def, att);
    }
    if (m.id === 'thousandarrows' && !grounded(def)) {
      def.smackT = 8;
      say(game, 'smackedDown', { who: game.who(def) });
    }
    if (x.trap) {
      def.trapT = x.trap;
      def.chillT = Math.max(def.chillT, x.trap);
      say(game, 'trappedLog', { who: game.who(def) });
    }
    if ((m.id === 'thief' || m.id === 'covet') && dmg > 0 && (!att.item || att.itemSpent) && def.item && !def.itemSpent && !ab(def, 'stickyhold')) game.stealItem?.(att, def);
    if (m.id === 'burningjealousy' && Object.values(def.boosts).some((b) => b.n > 0)) inflict(game, def, 'brn', att);
    if (ab(att, 'toxicchain') && dmg > 0 && chance(30)) {
      ability(game, att);
      inflict(game, def, 'tox', att);
    }
    if (m.flags?.includes('contact') && ab(def, 'perishbody') && att.alive && !(att.perishT > 0)) {
      ability(game, def);
      att.perishT = 6;
      if (!(def.perishT > 0)) def.perishT = 6.1; // the one that touched it goes down first
      say(game, 'perishBody');
    }
    if (m.flags?.includes('wind') && ab(def, 'windpower') && def.alive && !def.charged) {
      ability(game, def);
      def.charged = true;
    }
    if (x.jawlock && def.alive) {
      def.trapT = Math.max(def.trapT || 0, 6);
      att.trapT = Math.max(att.trapT || 0, 6);
      say(game, 'jawLocked');
    }
    // Color Change: becomes the type of the move that hit it.
    if (ab(def, 'colorchange') && dmg > 0 && def.alive && !def.types.includes(moveType(att, m))) {
      ability(game, def);
      def.colorType = moveType(att, m);
    }
    // Gulp Missile: spits out its catch at whoever hits it.
    if (def.gulp && dmg > 0 && def.alive && att.alive) {
      def.gulp = false;
      ability(game, def);
      hurt(game, att, 0.12, '#58a8f8');
      boost(game, att, { def: -1 }, def);
    }
    if (ab(def, 'berserk') && def.alive && def.hp < def.maxHp / 2 && def.hp + dmg >= def.maxHp / 2) {
      ability(game, def);
      boost(game, def, { spa: 1 }, def);
    }
    if (m.flags?.includes('contact') && ab(def, 'wanderingspirit') && att.alive && def.alive && !UNSUPPRESSED.includes(att.ability)) {
      ability(game, def);
      [att.ability, def.ability] = [def.ability, att.ability];
    }
    if (ab(def, 'rattled') && ['Bug', 'Ghost', 'Dark'].includes(moveType(att, m)) && def.alive) {
      ability(game, def);
      boost(game, def, { spe: 1 }, def);
    }
    if (m.id === 'incinerate' && def.alive && def.item && !def.itemSpent && def.mods?.sitrus && !ab(def, 'stickyhold')) {
      say(game, 'incinerated', { who: game.who(def) });
      def.loseItem();
    }
    if (m.id === 'throatchop' && def.alive) {
      def.throatT = 4;
      say(game, 'throatChopped', { who: game.who(def) });
    }
    if (def.rageT > 0 && dmg > 0 && def.alive && att !== def) boost(game, def, { atk: 1 }, def); // Rage
    if (ab(def, 'steamengine') && ['Fire', 'Water'].includes(moveType(att, m)) && def.alive) {
      ability(game, def);
      boost(game, def, { spe: 6 }, def);
    }
    if ((m.id === 'wakeupslap' && def.status?.id === 'slp') || (m.id === 'smellingsalts' && def.status?.id === 'par')) cureStatus(game, def);
    if (m.id === 'flameburst' && first) for (const o of allies(game, def)) if (o.distTo(def) < 80 && !ab(o, 'magicguard')) hurt(game, o, 0.06, '#f88830');
    if (m.id === 'coreenforcer' && def.alive && (game.fightTime || 0) - (def.lastMoveAt ?? -99) < 3 && !UNSUPPRESSED.includes(def.ability)) {
      def.gastroT = 10;
      say(game, 'gastroLog', { who: game.who(def) });
    }
    if (m.id === 'secretpower' && def.alive && chance(30 * sg)) {
      const tr = terrainNow(game);
      if (tr === 'grassy') inflict(game, def, 'slp', att);
      else if (tr === 'misty' && chance(50)) boost(game, def, { spa: -1 }, att); // stat drops: half as likely
      else if (tr === 'psychic' && chance(50)) boost(game, def, { spe: -1 }, att);
    }
    if (m.id === 'eeriespell' && def.alive && def.lastMove && def.cd[def.lastMove] !== undefined) {
      def.cd[def.lastMove] = Math.max(def.cd[def.lastMove], 0) + 3;
      say(game, 'eerieSpelled', { who: game.who(def), move: DB.moves[def.lastMove].name });
    }
    if (m.id === 'ceaselessedge' && first) for (let i = 0; i < 2; i++) game.placeHazard?.(att, 'spikes', def.x + (Math.random() - 0.5) * 60, def.y + (Math.random() - 0.5) * 36);
    if (m.id === 'triplearrows' && first && def.alive) {
      if (chance(25 * sg)) boost(game, def, { def: -1 }, att); // 50% → 25% (stat changes halved)
      if (chance(30 * sg)) flinch(game, def, att);
    }
    if (def.shellPop) {
      def.shellPop = false;
      ability(game, def);
    }
    if (OHKO.includes(m.id) && def.ko) say(game, 'ohko');
    if (m.id === 'alluringvoice' && def.alive && Object.values(def.boosts).some((b) => b.n > 0)) confuse(game, def);
    if (m.id === 'orderup' && att.alive && allies(game, att).some((o) => o.commanding === att)) boost(game, att, halfBoost({ atk: 1 }), att);
    if (m.id === 'psychicnoise' && def.alive) {
      def.healBlockT = 4;
      say(game, 'healBlocked', { who: game.who(def) });
    }
    if (m.id === 'smackdown' && def.alive && !grounded(def)) {
      def.smackT = 8;
      say(game, 'smackedDown', { who: game.who(def) });
    }
    // Bug Bite / Pluck: eats the target's berry.
    if ((m.id === 'bugbite' || m.id === 'pluck') && def.item && !def.itemSpent && def.mods?.sitrus && !ab(def, 'stickyhold')) {
      const h = att.heal(Math.round(att.maxHp * def.mods.sitrus));
      say(game, 'ateBerry', { who: game.who(att), foe: game.who(def) });
      att.ateBerry = true;
      healText(game, att, h);
      def.loseItem();
    }
    if (ab(def, 'cottondown') && dmg > 0) {
      ability(game, def);
      for (const o of game.fighters) if (o !== def && o.alive) boost(game, o, { spe: -1 }, def);
    }
    if (ab(def, 'watercompaction') && moveType(att, m) === 'Water' && def.alive) {
      ability(game, def);
      boost(game, def, { def: 2 }, def);
    }
    // Mummy / Lingering Aroma: touching it rubs off its ability.
    if (m.flags?.includes('contact') && (ab(def, 'mummy') || ab(def, 'lingeringaroma')) && att.alive && !UNSUPPRESSED.includes(att.ability) && att.ability !== def.ability) {
      ability(game, def);
      att.ability = def.ability;
    }
    if (m.id === 'syrupbomb' && def.alive && !(def.syrupBomb > 0)) {
      def.syrupBomb = 3;
      def.syrupBy = att;
      say(game, 'syruped', { who: game.who(def) });
    }
    if (m.id === 'direclaw' && def.alive && chance(50 * sg)) inflict(game, def, ['psn', 'par', 'slp'][Math.floor(Math.random() * 3)], att);
    if (dmg > 0 && def.alive && ab(def, 'seedsower') && terrainNow(game) !== 'grassy') {
      ability(game, def);
      setTerrain(game, 'grassy');
    }
    if (dmg > 0 && def.alive && ab(def, 'sandspit') && weatherNow(game) !== 'sandstorm') {
      ability(game, def);
      setWeather(game, 'sandstorm', def);
    }
    if (dmg > 0 && def.alive && ab(def, 'electromorphosis') && !def.charged) {
      ability(game, def);
      def.charged = true;
    }
    if ((m.id === 'mudslap' || (m.id === 'leaftornado' && chance(50 * sg)) || (m.id === 'nightdaze' && chance(40 * sg))) && def.alive) {
      def.inkT = 3; // can't aim well
      say(game, 'blinded', { who: game.who(def) });
    }
    if (m.id === 'octazooka' && def.alive) {
      def.inkT = 4;
      say(game, 'inked', { who: game.who(def) });
    }
    if (ab(def, 'stamina') && dmg > 0 && def.alive) {
      ability(game, def);
      boost(game, def, { def: 1 }, def);
    }
    // Toxic Debris: hit by a physical move, it scatters poison spikes.
    if (ab(def, 'toxicdebris') && m.category === 'Physical' && def.alive && (game.hazardCount?.(def, 'toxicspikes') ?? 9) < 4) {
      ability(game, def);
      game.placeHazard?.(def, 'toxicspikes', att.x + (Math.random() - 0.5) * 30, att.y + (Math.random() - 0.5) * 20);
    }
    // Stench: its attacks may make the target flinch.
    if (ab(att, 'stench') && dmg > 0 && !(m.secondary || []).some((s) => s.volatile === 'flinch') && chance(10)) flinch(game, def, att);
    // Stone Axe: leaves sharp rocks (Stealth Rock) around the target.
    if (x.rocks && dmg > 0) {
      for (let i = 0; i < x.rocks; i++) {
        const a = Math.random() * Math.PI * 2;
        game.placeHazard?.(att, 'stealthrock', def.x + Math.cos(a) * 34, def.y + Math.sin(a) * 24);
      }
    }
    if (m.id === 'clearsmog' && Object.keys(def.boosts).length) {
      def.boosts = {};
      say(game, 'boostsCleared', { who: game.who(def) });
    }
    if (m.type === 'Fire' && dmg > 0 && ab(def, 'thermalexchange') && def.alive) {
      ability(game, def);
      boost(game, def, { atk: 1 }, def);
    }
    // Emergency Exit: dropping below half HP, it flees (Trio switches it out).
    if (ab(def, 'wimpout') && def.alive && def.hp < def.maxHp / 2 && def.hp + dmg >= def.maxHp / 2) {
      ability(game, def);
      if ((game.mode?.party || 1) > 1 && (game.benchOf?.(def.slot) || []).length) game.after(0.2, () => game.uturn?.(def), null);
      else boost(game, def, { spe: 2 }, def);
    }
    // Beak Blast: touching the heated beak while it charges burns.
    if (m.flags?.includes('contact') && def.cast?.id === 'beakblast' && !def.cast.released && att.alive && att !== def) inflict(game, att, 'brn', def);
    if (ab(def, 'emergencyexit') && def.alive && def.hp < def.maxHp / 2 && def.hp + dmg >= def.maxHp / 2) {
      ability(game, def);
      game.after(0.2, () => game.uturn?.(def), null);
    }
    if (x.chill) {
      def.chillT = x.chill;
      fxAt(game, MOVEFX.status.chill, def);
    }
    if (m.id === 'knockoff' && def.item && !def.item.mega && !def.itemSpent && !ab(def, 'stickyhold')) {
      say(game, 'knockedOff', { who: game.who(def), item: def.itemLabel() });
      def.loseItem();
    }
    // Contact abilities of the one that got hit.
    if (crit && ab(def, 'angerpoint') && def.alive) {
      ability(game, def);
      boost(game, def, { atk: 12 }, def);
    }
    if (m.category === 'Physical' && ab(def, 'weakarmor') && def.alive) {
      ability(game, def);
      boost(game, def, { def: -1, spe: 2 }, def);
    }
    if (dmg > 0 && ab(att, 'magician') && !att.item && def.item && !def.item.mega && !def.itemSpent && def.alive && !ab(def, 'stickyhold')) {
      ability(game, att);
      say(game, 'knockedOff', { who: game.who(def), item: def.itemLabel() });
      def.loseItem();
    }
    if (m.flags?.includes('contact') && att.alive && !ab(att, 'longreach')) {
      if (ab(att, 'poisontouch') && chance(30) && !statusBlock(game, def, 'psn', att)) {
        ability(game, att);
        inflict(game, def, 'psn', att);
      }
      if (ab(def, 'poisonpoint') && chance(30)) {
        ability(game, def);
        inflict(game, att, 'psn', def);
      }
      if (ab(def, 'effectspore') && chance(30) && !att.types.includes('Grass')) {
        ability(game, def);
        inflict(game, att, ['psn', 'par', 'slp'][Math.floor(Math.random() * 3)], def);
      }
      if (ab(def, 'static') && chance(30)) {
        ability(game, def);
        inflict(game, att, 'par', def);
      }
      if (ab(def, 'roughskin') || ab(def, 'ironbarbs')) {
        ability(game, def);
        hurt(game, att, 0.06, '#f8a858');
      }
      if (ab(def, 'flamebody') && chance(30)) {
        ability(game, def);
        inflict(game, att, 'brn', def);
      }
      if (ab(def, 'cutecharm') && chance(30) && !ab(att, 'oblivious')) {
        ability(game, def);
        confuse(game, att);
      }
      if (ab(def, 'gooey') || ab(def, 'tanglinghair')) {
        ability(game, def);
        boost(game, att, { spe: -1 }, def);
      }
      if (ab(def, 'pickpocket') && att.item && !att.item.mega && !att.itemSpent) {
        ability(game, def);
        say(game, 'knockedOff', { who: game.who(att), item: att.itemLabel() });
        att.loseItem();
      }
    }
    if (ab(def, 'cursedbody') && chance(30) && att.cd[m.id] !== undefined) {
      ability(game, def);
      att.cd[m.id] = m.cooldown;
    }
    if (ab(def, 'justified') && m.type === 'Dark') {
      ability(game, def);
      boost(game, def, { atk: 1 }, def);
    }
  }
  // Status moves aimed at a foe (Will-O-Wisp, Thunder Wave, Toxic, Confuse Ray, Dark Void).
  if (m.category === 'Status' && first) {
    let ok = false;
    if ((ab(def, 'magicbounce') || def.coatT > 0) && att.alive && att !== def) {
      // Bounced back at the user.
      ability(game, def);
      if (m.status) inflict(game, att, m.status, def);
      else if (m.volatile === 'confusion') confuse(game, att);
      return;
    }
    if (m.status) {
      if (m.status === 'par' && effectiveness('Electric', def.types) === 0) ok = false;
      else if (m.flags?.includes('powder') && def.types.includes('Grass')) ok = false; // Spore: Grass types are immune
      else ok = inflict(game, def, m.status, att);
      if (m.id === 'toxicthread') {
        boost(game, def, { spe: -1 }, att); // Toxic Thread: also slows it
        ok = true;
      }
    } else if (m.volatile === 'confusion' && m.id !== 'swagger' && m.id !== 'flatter') ok = confuse(game, def);
    else if (m.volatile === 'leechseed') ok = seed(game, def, att);
    else if (m.volatile === 'taunt') {
      ok = !(def.tauntT > 0) && !ab(def, 'oblivious') && ![def, ...allies(game, def)].some((o) => ab(o, 'aromaveil'));
      if (ok) {
        def.tauntT = 6;
        say(game, 'taunted', { who: game.who(def) });
      }
    } else if (m.volatile === 'encore') {
      ok = !!def.lastMove && !def.encore && def.moves.includes(def.lastMove) && ![def, ...allies(game, def)].some((o) => ab(o, 'aromaveil'));
      if (ok) {
        def.encore = { id: def.lastMove, t: 5 };
        say(game, 'encored', { who: game.who(def) });
      }
    } else if (m.volatile === 'yawn') {
      ok = !def.status && !(def.yawnT > 0) && !statusBlock(game, def, 'slp', att);
      if (ok) {
        def.yawnT = 2.5;
        def.yawnBy = att;
        say(game, 'yawned', { who: game.who(def) });
      }
    } else if (m.volatile === 'octolock') {
      ok = !def.octo;
      if (ok) {
        def.octo = { by: att, t: 6 };
        def.trapT = Math.max(def.trapT || 0, 6);
        say(game, 'octolocked', { who: game.who(def) });
      }
    } else if (m.volatile === 'gastroacid') {
      ok = !UNSUPPRESSED.includes(def.ability);
      if (ok) {
        def.gastroT = 10;
        say(game, 'gastroLog', { who: game.who(def) });
      }
    } else if (m.id === 'painsplit') {
      ok = def.alive && att.alive;
      if (ok) {
        // Pain Split: share the HP evenly (by fraction of max HP).
        const k = (att.hp / att.maxHp + def.hp / def.maxHp) / 2;
        att.hp = Math.max(1, Math.round(att.maxHp * k));
        def.hp = Math.max(1, Math.round(def.maxHp * k));
        say(game, 'painSplit');
      }
    } else if (m.id === 'trick' || m.id === 'switcheroo') {
      ok = (att.item && !att.itemSpent) || (def.item && !def.itemSpent);
      if (ok && !ab(def, 'stickyhold')) {
        game.swapItems?.(att, def);
        say(game, 'tricked', { who: game.who(att) });
      }
    } else if (m.id === 'topsyturvy') {
      ok = Object.keys(def.boosts).length > 0;
      for (const b of Object.values(def.boosts)) b.n = -b.n;
      if (ok) say(game, 'topsy', { who: game.who(def) });
    } else if (m.id === 'psychup') {
      ok = true;
      att.boosts = JSON.parse(JSON.stringify(def.boosts));
      say(game, 'psychedUp', { who: game.who(att), foe: game.who(def) });
    } else if (m.id === 'skillswap') {
      ok = !UNSUPPRESSED.includes(def.ability) && !UNSUPPRESSED.includes(att.ability);
      if (ok) {
        [att.ability, def.ability] = [def.ability, att.ability];
        say(game, 'skillSwapped', { who: game.who(att) });
      }
    } else if (m.id === 'psychoshift') {
      ok = !!att.status && !def.status;
      if (ok) {
        const st = att.status.id;
        cureStatus(game, att);
        inflict(game, def, st, att, { force: true });
      }
    } else if (m.id === 'spite') {
      ok = !!def.lastMove && def.cd[def.lastMove] !== undefined;
      if (ok) {
        def.cd[def.lastMove] = DB.moves[def.lastMove].cooldown * 1.5;
        say(game, 'spited', { who: game.who(def), move: DB.moves[def.lastMove].name });
      }
    } else if (m.id === 'swagger' || m.id === 'flatter') {
      ok = true;
      boost(game, def, m.id === 'swagger' ? { atk: 2 } : { spa: 1 }, att);
      confuse(game, def);
    } else if (m.id === 'sketch') {
      // Sketch: copies the foe's last skill for good.
      const id2 = def.lastMove;
      ok = !!id2 && id2 !== 'sketch' && !att.moves.includes(id2) && !!MOVEFX.moves[id2];
      if (ok) {
        att.moves = att.moves.map((x2) => (x2 === 'sketch' ? id2 : x2));
        att.cd[id2] = 0.5;
        att._cantHurt = undefined;
        say(game, 'sketched', { who: game.who(att), move: DB.moves[id2].name });
      }
    } else if (m.id === 'telekinesis') {
      ok = !(def.teleT > 0);
      if (ok) {
        def.teleT = 3;
        say(game, 'lifted', { who: game.who(def) });
      }
    } else if (m.id === 'embargo') {
      ok = !(def.embargoT > 0);
      if (ok) {
        def.embargoT = 5;
        say(game, 'embargoed', { who: game.who(def) });
      }
    } else if (m.id === 'nightmare') {
      ok = def.status?.id === 'slp' && !def.nightmare;
      if (ok) {
        def.nightmare = true;
        say(game, 'nightmared', { who: game.who(def) });
      }
    } else if (m.id === 'venomdrench') {
      ok = def.status?.id === 'psn' || def.status?.id === 'tox';
      if (ok) boost(game, def, { atk: -1, spa: -1, spe: -1 }, att);
    } else if (m.id === 'reflecttype') {
      ok = true;
      att.reflectTypes = [...def.types];
      say(game, 'typeReflected', { who: game.who(att), foe: game.who(def) });
    } else if (m.id === 'torment') {
      ok = !(def.tormentT > 0);
      if (ok) {
        def.tormentT = 6;
        say(game, 'tormented', { who: game.who(def) });
      }
    } else if (m.id === 'block') {
      ok = true;
      def.trapT = Math.max(def.trapT || 0, 8);
      say(game, 'blocked', { who: game.who(def) });
    } else if (m.id === 'sweetscent') {
      ok = true;
      def.decoys = 0;
      def.minT = 0;
      def.scentT = 4;
      say(game, 'scented', { who: game.who(def) });
    } else if (m.id === 'entrainment' || m.id === 'simplebeam') {
      const to = m.id === 'simplebeam' ? 'simple' : att.ability;
      ok = def.ability !== to && !UNSUPPRESSED.includes(def.ability) && !UNSUPPRESSED.includes(to) && def.ability !== 'truant';
      if (ok) {
        def.ability = to;
        say(game, m.id === 'simplebeam' ? 'simpleBeamed' : 'entrained', { who: game.who(def) });
      }
    } else if (m.id === 'heartswap') {
      ok = true;
      [att.boosts, def.boosts] = [def.boosts, att.boosts];
      say(game, 'powerSwapped', { who: game.who(att), foe: game.who(def) });
    } else if (m.id === 'forestscurse') {
      ok = !def.types.includes('Grass');
      if (ok) {
        def.addType = 'Grass';
        say(game, 'grassAdded', { who: game.who(def) });
      }
    } else if (m.id === 'attract') {
      ok = !(def.loveT > 0) && !ab(def, 'oblivious');
      if (ok) {
        def.loveT = 4;
        say(game, 'infatuated', { who: game.who(def) });
      }
    } else if (m.id === 'mimic') {
      const id2 = def.lastMove;
      ok = !!id2 && !att.moves.includes(id2) && !!MOVEFX.moves[id2] && !['mimic', 'sketch', 'transform', 'struggle'].includes(id2) && att.moves.includes('mimic');
      if (ok) {
        att.moves = att.moves.map((x) => (x === 'mimic' ? id2 : x));
        att.mimic = { id: id2, t: 20 };
        att.cd[id2] = 0.5;
        att._cantHurt = undefined;
        say(game, 'mimicked', { who: game.who(att), move: DB.moves[id2].name });
      }
    } else if (m.id === 'powerswap' || m.id === 'guardswap') {
      ok = true;
      for (const k of m.id === 'powerswap' ? ['atk', 'spa'] : ['def', 'spd']) [att.boosts[k], def.boosts[k]] = [def.boosts[k], att.boosts[k]];
      for (const f of [att, def]) for (const k of Object.keys(f.boosts)) if (!f.boosts[k]) delete f.boosts[k];
      say(game, 'powerSwapped', { who: game.who(att), foe: game.who(def) });
    } else if (m.id === 'speedswap') {
      ok = true;
      [att.stats.spe, def.stats.spe] = [def.stats.spe, att.stats.spe];
      say(game, 'speedSwapped', { who: game.who(att), foe: game.who(def) });
    } else if (m.id === 'powersplit' || m.id === 'guardsplit') {
      ok = true;
      for (const k of m.id === 'powersplit' ? ['atk', 'spa'] : ['def', 'spd']) att.stats[k] = def.stats[k] = Math.round((att.stats[k] + def.stats[k]) / 2);
      say(game, 'shared', { who: game.who(att), foe: game.who(def) });
    } else if (m.id === 'quash') {
      ok = true;
      if (def.cast && !def.cast.released) game.cancelCast(def);
      def.castGap = Math.max(def.castGap || 0, 1.5);
      say(game, 'quashed', { who: game.who(def) });
    } else if (m.id === 'worryseed') {
      ok = !['insomnia', 'truant', ...UNSUPPRESSED].includes(def.ability);
      if (ok) {
        def.ability = 'insomnia';
        if (def.status?.id === 'slp') cureStatus(game, def);
        say(game, 'worrySeed', { who: game.who(def) });
      }
    } else if (m.id === 'roleplay') {
      ok = def.ability !== att.ability && !UNSUPPRESSED.includes(def.ability) && !['wonderguard', 'illusion', 'trace'].includes(def.ability);
      if (ok) {
        att.ability = def.ability;
        say(game, 'rolePlay', { who: game.who(att), foe: game.who(def) });
      }
    } else if (m.id === 'meanlook') {
      ok = true;
      def.trapT = Math.max(def.trapT || 0, 8);
      say(game, 'meanLook', { who: game.who(def) });
    } else if (m.id === 'disable') {
      ok = !!def.lastMove && !def.disabled;
      if (ok) {
        def.disabled = { id: def.lastMove, t: 5 };
        if (def.cast?.id === def.lastMove && !def.cast.released) game.cancelCast(def);
        say(game, 'disabled', { who: game.who(def), move: DB.moves[def.lastMove].name });
      }
    } else if (m.id === 'soak') {
      ok = !(def.types.length === 1 && def.types[0] === 'Water') && !ab(def, 'multitype');
      if (ok) {
        def.colorType = 'Water';
        say(game, 'soaked', { who: game.who(def) });
      }
    } else if (m.id === 'roar' || m.id === 'whirlwind') {
      ok = true;
      if ((game.mode?.party || 1) > 1 && (game.benchOf?.(def.slot) || []).length && !ab(def, 'suctioncups')) game.dragOut?.(def);
      else if (!ab(def, 'suctioncups')) def.takeHit(0, att.angleTo(def), 4);
    } else if (m.id === 'defog') {
      ok = true;
      game.clearAllHazards?.();
      for (const k of ['reflect', 'lightscreen', 'auroraveil', 'safeguard']) if (game.sides?.[def.team]) delete game.sides[def.team][k];
      say(game, 'defogged');
    } else if (m.id === 'smokescreen' || m.id === 'sandattack' || m.id === 'flash') {
      ok = true;
      def.inkT = 3;
      say(game, 'blinded', { who: game.who(def) });
    } else if (m.id === 'powder') {
      ok = !def.types.includes('Grass') && !ab(def, 'overcoat');
      if (ok) {
        def.powderT = 4;
        say(game, 'powdered', { who: game.who(def) });
      }
    } else if (m.id === 'partingshot') {
      ok = true;
      boost(game, def, { atk: -1, spa: -1 }, att);
    } else if (m.boosts && m.target !== 'self') {
      ok = true;
      boost(game, def, m.boosts, att); // Parting Shot
    } else if (m.id === 'strengthsap') {
      ok = def.alive;
      if (ok) {
        healText(game, att, att.heal(Math.min(att.maxHp * 0.5, def.statVal('atk') * 5)));
        boost(game, def, { atk: -1 }, att);
      }
    }
    if (!ok) float(game, def, t('failed'), '#c8c8c8');
  }
}

/**
 * Damage budget of one cast against one target, in original hits: what the move deals in the games when
 * every hit lands. Pieces (flames, fireballs, meteors, ticks...) can't add up to more than this.
 */
const ESCALATING = { triplekick: 6, tripleaxel: 6, rollout: 15, iceball: 15 }; // 1+2+3 / 1+2+4+8 shares
export function hitBudget(m) {
  if (ESCALATING[m.id]) return ESCALATING[m.id];
  return Array.isArray(m.multihit) ? m.multihit[1] : m.multihit || 1;
}

/** Effects that, as in the games, come after the attack has landed (Overheat's Sp. Atk drop, Burn Up...). */
function afterAttack(game, c, fn, cast = c.cast) {
  if (!cast || cast.move?.category === 'Status') return void game.after(0.3, fn, null);
  (cast.afterAttack ||= []).push(fn);
  game.after(3, () => flushAfterAttack(game, cast), null); // it missed: apply anyway
}
export function flushAfterAttack(game, cast, delay = 0) {
  if (!cast.afterAttack || cast.afterFlushing) return;
  cast.afterFlushing = true;
  // A short delay lets the rest of a multi-piece move (Draco Meteor's meteors) land at full power.
  game.after(delay, () => {
    const list = cast.afterAttack || [];
    cast.afterAttack = null;
    for (const fn of list) fn();
  }, null);
}

/**
 * Real-time balance: an attacking skill's stat changes are half as likely, or half as big.
 * - A chance is halved (Psychic: 10% Sp. Def −1 → 5%; Diamond Storm: 50% → 25%).
 * - A sure change is halved (Draco Meteor −2 → −1); an odd stage left over becomes a 50% roll per stat
 *   (Snarl / Close Combat / Power-Up Punch: −1 / +1 → 50% chance). Status ("change") skills keep theirs.
 * Applied once to the move data at load, so the editor's descriptions show the same numbers.
 */
export function halveStatEffects(moves) {
  const split = (b) => {
    const sure = {};
    const half = {};
    for (const [k, v] of Object.entries(b)) {
      const n = Math.trunc(v / 2);
      if (n) sure[k] = n;
      if (v % 2) half[k] = Math.sign(v);
    }
    return { sure, half };
  };
  const empty = (o) => !Object.keys(o).length;
  for (const m of Object.values(moves)) {
    if (m.category === 'Status' || m.statsHalved) continue;
    m.statsHalved = true;
    const out = [];
    for (const s of m.secondary || []) {
      if (!s.boosts && !s.selfBoosts) {
        out.push(s);
        continue;
      }
      if (s.chance < 100) {
        out.push({ ...s, chance: s.chance / 2 });
        continue;
      }
      for (const key of ['boosts', 'selfBoosts']) {
        if (!s[key]) continue;
        const { sure, half } = split(s[key]);
        if (!empty(sure)) out.push({ chance: 100, [key]: sure });
        for (const [k, v] of Object.entries(half)) out.push({ chance: 50, [key]: { [k]: v } });
      }
    }
    if (m.secondary) m.secondary = out;
    if (m.selfBoosts) {
      if (m.selfChance) m.selfChance /= 2;
      else {
        const { sure, half } = split(m.selfBoosts);
        if (empty(sure)) delete m.selfBoosts;
        else m.selfBoosts = sure;
        if (!empty(half)) m.selfHalf = half; // each stat rolled at 50% (Serene Grace / Sheer Force don't touch it)
      }
    }
  }
}

/** Hand-coded stat changes of attacking skills (Skull Bash, Meteor Beam, Fell Stinger...): half as big, odd stage = 50%. */
export function halfBoost(b) {
  const out = {};
  for (const [k, v] of Object.entries(b)) {
    const n = Math.trunc(v / 2) + (v % 2 && Math.random() < 0.5 ? Math.sign(v) : 0);
    if (n) out[k] = n;
  }
  return out;
}

/** Once per cast, when the move is used: self stat changes (Close Combat, Draco Meteor...), Outrage lock. */
export function onMoveUsed(game, c, id) {
  const m = DB.moves[id];
  // Diamond Storm: its self boost only happens half the time.
  if (m.selfBoosts && (!m.selfChance || chance(m.selfChance * (ab(c, 'serenegrace') ? 2 : 1)))) afterAttack(game, c, () => c.alive && boost(game, c, m.selfBoosts, c));
  if (m.selfHalf) {
    // Halved sure changes: each odd stage is a 50% roll (Close Combat's Def −1 and Sp. Def −1 separately).
    const rolled = Object.fromEntries(Object.entries(m.selfHalf).filter(() => Math.random() < 0.5));
    if (Object.keys(rolled).length) afterAttack(game, c, () => c.alive && boost(game, c, rolled, c));
  }
  if (id === 'glaiverush') c.glaiveT = 2;
  c.lastMove = id;
  c.lastMoveAt = game.fightTime || 0;
  if (m.category !== 'Status' && !MOVEFX.moves[id]?.stance) c.lastAttackAt = game.fightTime || 0;
  if (id === 'mortalspin') game.clearHazards?.(c);
  if (id === 'aurawheel' && ab(c, 'hungerswitch')) c.hangry = !c.hangry; // Hunger Switch
  if (id === 'doubleshock') afterAttack(game, c, () => (c.lostElectric = true));
  if (id === 'fusionflare' || id === 'fusionbolt') game.after(0.3, () => (game.lastFusion = { id, at: game.fightTime || 0 }), null);
  if (id === 'finalgambit') game.after(0.7, () => c.alive && (c.hp = 0, c.faint()), null);
  // Dancer: copies any dance it sees.
  if (m.flags?.includes('dance') && !c.dancing) {
    for (const f of game.fighters) {
      if (f === c || !f.alive || !ab(f, 'dancer') || f.cast || !MOVEFX.moves[id]) continue;
      const tgt = game.nearestEnemy(f);
      if (!tgt) continue;
      game.after(0.4, () => {
        if (!f.alive || f.cast) return;
        ability(game, f);
        f.dancing = true;
        game.forceCast?.(f, tgt, id);
        game.after(0.1, () => (f.dancing = false), null);
      }, null);
    }
  }
  // Fury Cutter / Echoed Voice: using it again within 3 s builds a streak.
  if (id === 'furycutter' || id === 'echoedvoice') {
    const now = game.fightTime || 0;
    c.streak = c.streak?.id === id && now - c.streak.at < 3 ? { id, n: c.streak.n + 1, at: now } : { id, n: 1, at: now };
  }
  if (id === 'spitup' || id === 'swallow') {
    // The stockpile is used up (its defenses go back down).
    c.spitStock = c.stock || 0;
    game.after(0.6, () => {
      if (c.stock) boost(game, c, { def: -c.stock, spd: -c.stock }, c);
      c.stock = 0;
    }, null);
  }
  if (id === 'burnup') afterAttack(game, c, () => (c.lostFire = true));
  if (id === 'steelroller' && game.terrain) {
    say(game, terrainEndKey(game.terrain.id));
    game.terrain = null;
  }
  if (id === 'chloroblast' && !ab(c, 'magicguard')) game.after(0.5, () => game.recoil(c, Math.ceil((c.maxHp / 2) * HP_FX)), null);
  if (id === 'mistyexplosion') {
    const d2 = MOVEFX.moves[id];
    game.after((d2.delay || 0.5) + 0.05, () => {
      if (!c.alive) return;
      c.hp = 0;
      c.faint();
    }, null);
  }
  // Truant: after attacking it loafs around for a moment.
  if (ab(c, 'truant') && m.category !== 'Status') {
    c.loafT = 1.4;
    game.after(0.5, () => c.alive && say(game, 'loafing', { who: game.who(c) }), null);
  }
  if (id === 'tailwind') for (const f of game.fighters) if (f.alive && f.team === c.team && ab(f, 'windpower')) f.charged = true;
  if (id === 'tailwind') for (const f of game.fighters) if (f.alive && f.team === c.team && ab(f, 'windrider')) boost(game, f, { atk: 1 }, f); // Wind Rider
  if ((id === 'surf' || id === 'dive') && ab(c, 'gulpmissile')) c.gulp = true;
  if (id === 'present') {
    const r = Math.random();
    c.presentPower = r < 0.4 ? 40 : r < 0.7 ? 80 : r < 0.8 ? 120 : 0; // 0 = it heals the target
  }
  if (id === 'rage') c.rageT = 3;
  if (id === 'skullbash') boost(game, c, halfBoost({ def: 1 }), c);
  if (id === 'trumpcard') c.trumpN = (c.trumpN || 0) + 1;
  if (id === 'magnitude') {
    // Magnitude: rolls its strength when it goes off.
    const r = Math.random();
    const [n, pow] = r < 0.05 ? [4, 10] : r < 0.15 ? [5, 30] : r < 0.35 ? [6, 50] : r < 0.65 ? [7, 70] : r < 0.85 ? [8, 90] : r < 0.95 ? [9, 110] : [10, 150];
    if (c.cast) c.cast.magnitude = pow;
    say(game, 'magnitudeLog', { n });
  }
  if (id === 'vitalthrow') c.lockOnT = Math.max(c.lockOnT || 0, 1);
  if (id === 'shockwave' || id === 'falsesurrender') c.lockOnT = Math.max(c.lockOnT || 0, 1); // can't be dodged
  if (id === 'defensecurl') c.curled = true;
  if (id === 'uproar') {
    game.uproarUntil = (game.fightTime || 0) + 4;
    for (const f of game.fighters) if (f.alive && f.status?.id === 'slp') cureStatus(game, f);
    say(game, 'uproarLog');
  }
  if (id === 'explosion' || id === 'selfdestruct') {
    // Explosion: the user faints when it goes off.
    const d = MOVEFX.moves[id];
    game.after((d.delay || 0.5) + 0.05, () => {
      if (!c.alive) return;
      c.hp = 0;
      c.faint();
    }, null);
  }
  if (id === 'struggle') game.after(0.4, () => game.recoil(c, Math.ceil(c.maxHp * 0.025 * HP_FX)), null);
  (c.usedMoves ||= new Set()).add(id);
  if (PLEDGES.includes(id)) {
    // Pledges: a partner's different Pledge just before combines with this one.
    const now = game.fightTime || 0;
    const lp = game.lastPledge;
    const field = lp && lp.team === c.team && lp.by !== c && lp.id !== id && now - lp.at < 2.5 && PLEDGE_FIELD[[lp.id, id].sort().join('+')];
    if (field) {
      const [key, who, msg] = field;
      game.sides ||= [{}, {}];
      game.sides[who === 'own' ? c.team : 1 - c.team][key] = 8;
      c.pledgeComboAt = now;
      game.lastPledge = null;
      say(game, msg);
      game.shake(5, 0.3);
    } else game.lastPledge = { id, team: c.team, by: c, at: now };
  }
  if (id === 'memento') game.after(0.6, () => c.alive && (c.hp = 0, c.faint()), null);
  if (id === 'steelbeam' && !ab(c, 'magicguard')) game.recoil(c, Math.ceil((c.maxHp / 2) * HP_FX), 'steelbeam', false);
  if (id === 'round') game.lastRound = { team: c.team, by: c, at: game.fightTime || 0 };
  if (id === 'electroshot' || id === 'meteorbeam') boost(game, c, halfBoost({ spa: 1 }), c);
  const xs = MOVEFX.moves[id]?.extra;
  if (xs?.afterBoost) game.after(0.6, () => c.alive && boost(game, c, halfBoost(xs.afterBoost), c), null); // Scale Shot
  // Relic Song: Meloetta switches between Aria and Pirouette Forme.
  if (id === 'relicsong' && c.data.key === 'meloetta') {
    afterAttack(game, c, () => {
      c.pirouette = !c.pirouette; // after the song, as in the games (the song itself uses the current forme)
      say(game, c.pirouette ? 'pirouette' : 'aria', { who: game.who(c) });
    });
  }
  if (id === 'mindblown' && !ab(c, 'magicguard')) {
    // Mind Blown: costs half its max HP.
    say(game, 'mindBlown', { who: game.who(c) });
    game.recoil(c, Math.ceil((c.maxHp / 2) * HP_FX), 'mindblown', false);
  }
  if (id === 'rapidspin') game.clearHazards?.(c);
  if (id === 'icespinner' && game.terrain) {
    say(game, game.terrain.id === 'electric' ? 'terrainEndElectric' : 'terrainEnd');
    game.terrain = null;
  }
  if (m.recharge) c.pendingRecharge = 1.2;
  if (m.locked) {
    // Outrage: keeps raging for 2 more uses, then becomes confused.
    if (!c.lock) c.lock = { id, left: 2 };
    else if (--c.lock.left <= 0) {
      c.lock = null;
      game.after(0.5, () => confuse(game, c), null);
    }
    if (c.lock) c.cd[id] = 0.9;
  }
  if (m.selfSwitch && id !== 'revivalblessing') game.after(0.45, () => game.uturn?.(c), null);
  // Stance Change: attacking turns Aegislash into Blade Forme.
  if (ab(c, 'stancechange') && m.category !== 'Status') {
    if (!(c.bladeT > 0)) formChange(game, c, true);
    c.bladeT = 5;
  }
}

/** Skills with the `self` behaviour: buffs, heals, Protect, weather, Rest. */
export function selfMove(game, c, cast) {
  const m = cast.move;
  const w = weatherNow(game);
  if (m.weather) return setWeather(game, m.weather, c);
  if (PROTECTS.includes(m.id)) {
    c.protectT = 0.8;
    c.protectKind = m.id;
    if (m.id === 'kingsshield' && c.bladeT > 0) formChange(game, c, false);
    say(game, 'protectLog', { who: game.who(c) });
    game.addEffect(new Effect(MOVEFX.status[m.id] || MOVEFX.status.protect, c.x, c.y - 6, { follow: c, life: 0.8, loop: true }));
    return;
  }
  if (m.id === 'bellydrum') {
    const cost = Math.floor((c.maxHp / 2) * HP_FX);
    if (c.hp <= cost || stageOf(c, 'atk') >= 6) return float(game, c, t('failed'), '#c8c8c8');
    c.hp -= cost;
    game.addEffect(new FloatText(String(cost), c.x + 6, c.y - 18, '#f8a858'));
    say(game, 'bellyDrum', { who: game.who(c) });
    return boost(game, c, { atk: 12 }, c);
  }
  if (m.id === 'rest') {
    const h = c.heal(c.maxHp);
    healText(game, c, h);
    c.status = null;
    c.statusImmune = 0;
    inflict(game, c, 'slp', c, { force: true });
    return;
  }
  if (m.id === 'focusenergy') return boost(game, c, { crit: 2 }, c);
  if (SIDE_TIME[m.id]) return setSide(game, c, m.id);
  const foe = game.nearestEnemy(c);
  if (m.id === 'transform') return foe ? transform(game, c, foe) : null;
  if (m.id === 'metronome') {
    // Waggles a finger: a random attacking skill comes out.
    const pool = Object.keys(MOVEFX.moves).filter((k) => DB.moves[k]?.category !== 'Status' && !['struggle', 'metronome', 'explosion'].includes(k));
    const pick = pool[Math.floor(Math.random() * pool.length)];
    game.ui?.log(t('metronomeLog', { move: DB.moves[pick].name }));
    if (foe) game.after(0.18, () => c.alive && !c.cast && foe.alive && game.forceCast?.(c, foe, pick), null);
    return;
  }
  if (m.id === 'curse') {
    if (c.types.includes('Ghost')) {
      // Ghost Curse: cuts its own HP to lay a curse on the foe.
      if (!foe || foe.cursed) return float(game, c, t('failed'), '#c8c8c8');
      const cost = Math.floor((c.maxHp / 4) * HP_FX);
      c.hp = Math.max(1, c.hp - cost);
      game.addEffect(new FloatText(String(cost), c.x + 6, c.y - 18, '#a058f8'));
      foe.cursed = { by: c, t: 10 };
      fxAt(game, MOVEFX.status.curse, foe, { dy: -20 });
      return say(game, 'cursedLog', { who: game.who(c), foe: game.who(foe) });
    }
    return boost(game, c, { spe: -1, atk: 1, def: 1 }, c);
  }
  if (m.id === 'sleeptalk') {
    // Sleep Talk: a random skill of its own, while still asleep.
    const pool = c.moves.filter((x) => x !== 'sleeptalk' && MOVEFX.moves[x] && DB.moves[x].category !== 'Status');
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick && foe) game.after(0.18, () => c.alive && !c.cast && foe.alive && game.forceCast?.(c, foe, pick), null);
    return;
  }
  if (m.id === 'charge') {
    c.charged = true;
    say(game, 'chargedUp', { who: game.who(c) });
    return boost(game, c, { spd: 1 }, c);
  }
  if (m.id === 'autotomize') {
    c.weightMul = (c.weightMul || 1) / 2;
    return boost(game, c, { spe: 2 }, c);
  }
  if (m.id === 'shoreup') return healText(game, c, c.heal(c.maxHp * (w === 'sandstorm' ? 2 / 3 : 0.5)));
  if (m.id === 'electricterrain') return setTerrain(game, 'electric');
  if (m.id === 'grassyterrain') return setTerrain(game, 'grassy');
  if (m.id === 'lunardance') {
    game.healWish ||= {};
    game.healWish[c.slot] = true;
    say(game, 'healingWishLog', { who: game.who(c) });
    c.hp = 0;
    c.faint();
    return;
  }
  if (m.id === 'filletaway') {
    const cost = Math.floor((c.maxHp / 2) * HP_FX);
    if (c.hp <= cost) return float(game, c, t('failed'), '#c8c8c8');
    c.hp -= cost;
    game.addEffect(new FloatText(String(cost), c.x + 6, c.y - 18, '#f8a858'));
    return boost(game, c, { atk: 2, spa: 2, spe: 2 }, c);
  }
  if (m.id === 'stuffcheeks') {
    // Eats its berry on the spot, then Defense +2.
    if (!c.item || c.itemSpent || !c.mods.sitrus) return float(game, c, t('failed'), '#c8c8c8');
    const h = c.heal(Math.round(c.maxHp * c.mods.sitrus * (ab(c, 'ripen') ? 2 : 1)));
    c.useItem(t('sitrus', { who: game.who(c), item: c.itemLabel(), n: Math.round(h) }));
    return boost(game, c, { def: 2 }, c);
  }
  if (m.id === 'decorate') {
    const mates = allies(game, c);
    if (!mates.length) return float(game, c, t('failed'), '#c8c8c8');
    for (const f of mates) boost(game, f, { atk: 2, spa: 2 }, c);
    return;
  }
  if (m.id === 'shedtail') {
    // Pays half its HP to leave a substitute for the teammate coming in (Trio).
    const cost = Math.floor((c.maxHp / 2) * HP_FX);
    if (c.hp <= cost) return float(game, c, t('failed'), '#c8c8c8');
    c.hp -= cost;
    c.passSub = true;
    return say(game, 'shedTail', { who: game.who(c) });
  }
  if (m.id === 'stockpile') {
    if ((c.stock || 0) >= 3) return float(game, c, t('failed'), '#c8c8c8');
    c.stock = (c.stock || 0) + 1;
    say(game, 'stockpiled', { who: game.who(c), n: c.stock });
    return boost(game, c, { def: 1, spd: 1 }, c);
  }
  if (m.id === 'swallow') {
    const k = [0, 0.25, 0.5, 1][c.spitStock || 0];
    return healText(game, c, c.heal(c.maxHp * k));
  }
  if (m.id === 'batonpass') {
    c.passBoosts = JSON.parse(JSON.stringify(c.boosts));
    return say(game, 'batonPass', { who: game.who(c) });
  }
  if (m.id === 'mirrormove' || m.id === 'copycat') {
    // Copies the skill the foe just used.
    const id2 = foe?.lastMove;
    if (!id2 || !MOVEFX.moves[id2] || ['mirrormove', 'copycat', 'transform', 'sketch'].includes(id2)) return float(game, c, t('failed'), '#c8c8c8');
    game.after(0.18, () => c.alive && !c.cast && foe.alive && game.forceCast?.(c, foe, id2), null);
    return;
  }
  if (m.id === 'conversion') {
    c.colorType = DB.moves[c.moves[0]].type;
    return say(game, 'converted', { who: game.who(c), type: c.colorType });
  }
  if (m.id === 'endure') {
    c.endureT = 0.8;
    return say(game, 'protectLog', { who: game.who(c) });
  }
  if (m.id === 'laserfocus') {
    c.focusT = 4;
    return say(game, 'focusing', { who: game.who(c) });
  }
  if (m.id === 'magiccoat') {
    c.coatT = 1.2;
    return say(game, 'coated', { who: game.who(c) });
  }
  if (m.id === 'craftyshield') {
    game.sides ||= [{}, {}];
    game.sides[c.team].craftyshield = 1.2;
    return say(game, 'side_craftyshield', { team: c.team + 1 });
  }
  if (m.id === 'refresh') {
    if (!['brn', 'psn', 'tox', 'par'].includes(c.status?.id)) return float(game, c, t('failed'), '#c8c8c8');
    return cureStatus(game, c);
  }
  if (m.id === 'mudsport' || m.id === 'watersport') {
    game[m.id === 'mudsport' ? 'mudSportUntil' : 'waterSportUntil'] = (game.fightTime || 0) + 5;
    return say(game, m.id === 'mudsport' ? 'mudSport' : 'waterSport');
  }
  if (m.id === 'celebrate') {
    game.addEffect(new FloatText('♪', c.x, c.y - 26, '#f8e048'));
    return say(game, 'celebrateLog');
  }
  if (m.id === 'aromaticmist') {
    const mates = allies(game, c);
    if (!mates.length) return float(game, c, t('failed'), '#c8c8c8');
    for (const f of mates) boost(game, f, { spd: 1 }, c);
    return;
  }
  if (m.id === 'imprison') {
    c.imprisonT = 10;
    return say(game, 'imprisoned', { who: game.who(c) });
  }
  if (m.id === 'recycle') {
    if (!c.item || !c.itemSpent) return float(game, c, t('failed'), '#c8c8c8');
    c.itemSpent = false;
    return say(game, 'recycled', { who: game.who(c), item: c.itemLabel() });
  }
  if (m.id === 'afteryou') {
    const mate = allies(game, c).find((o) => !o.commanding);
    if (!mate) return float(game, c, t('failed'), '#c8c8c8');
    for (const k of Object.keys(mate.cd)) mate.cd[k] = Math.max(0, mate.cd[k] - 1.5);
    mate.castGap = 0;
    return say(game, 'afterYou', { who: game.who(c) });
  }
  if (m.id === 'acupressure') {
    const opts = ['atk', 'def', 'spa', 'spd', 'spe'].filter((k) => stageOf(c, k) < 6);
    if (!opts.length) return float(game, c, t('failed'), '#c8c8c8');
    return boost(game, c, { [opts[Math.floor(Math.random() * opts.length)]]: 2 }, c);
  }
  if (m.id === 'takeheart') {
    if (c.status) cureStatus(game, c);
    return boost(game, c, { spa: 1, spd: 1 }, c);
  }
  if (m.id === 'magneticflux') {
    const geared = [c, ...allies(game, c)].filter((o) => ab(o, 'plus') || ab(o, 'minus'));
    if (!geared.length) return float(game, c, t('failed'), '#c8c8c8');
    for (const f of geared) boost(game, f, { def: 1, spd: 1 }, c);
    return;
  }
  if (m.id === 'lunarblessing') {
    for (const f of [c, ...allies(game, c)]) {
      healText(game, f, f.heal(f.maxHp * 0.25));
      if (f.status) cureStatus(game, f);
    }
    return;
  }
  if (m.id === 'chillyreception') return setWeather(game, 'snowscape', c);
  if (m.id === 'clangoroussoul') {
    const cost = Math.floor((c.maxHp / 3) * HP_FX);
    if (c.hp <= cost) return float(game, c, t('failed'), '#c8c8c8');
    c.hp -= cost;
    game.addEffect(new FloatText(String(cost), c.x + 6, c.y - 18, '#f8a858'));
    return boost(game, c, { atk: 1, def: 1, spa: 1, spd: 1, spe: 1 }, c);
  }
  if (m.id === 'revivalblessing') {
    // Brings a fainted teammate back (Trio).
    const dead = (game.parties?.[c.slot]?.members || []).find((o) => o !== c && o.ko);
    if (!dead) return float(game, c, t('failed'), '#c8c8c8');
    dead.ko = false;
    dead.koT = 0;
    dead.hp = Math.round(dead.maxHp / 2);
    dead.status = null;
    dead.boosts = {};
    dead.perishT = 0;
    dead.sprite.play('Idle', { loop: true, restart: true });
    return say(game, 'blessedRevive', { who: game.who(dead) });
  }
  if (m.id === 'courtchange') {
    game.sides ||= [{}, {}];
    [game.sides[0], game.sides[1]] = [game.sides[1], game.sides[0]];
    for (const o of game.objects) if (o.hazard && !o.dead && o.owner) o.owner = game.fighters.find((f) => f.team !== o.owner.team) || o.owner;
    return say(game, 'courtChanged', { who: game.who(c) });
  }
  if (m.id === 'fairylock') {
    game.fairyLockUntil = (game.fightTime || 0) + 5;
    return say(game, 'fairyLocked');
  }
  if (m.id === 'teatime') {
    for (const f of game.fighters) if (f.alive && f.item && !f.itemSpent && f.mods?.sitrus) {
      const h = f.heal(Math.round(f.maxHp * f.mods.sitrus * (ab(f, 'ripen') ? 2 : 1)));
      f.useItem(t('sitrus', { who: game.who(f), item: f.itemLabel(), n: Math.round(h) }));
    }
    return say(game, 'teaTime');
  }
  if (m.id === 'doubleteam') {
    c.decoys = 2;
    c.decoyT = 10;
    return;
  }
  if (m.id === 'minimize') {
    c.minT = 10;
    return say(game, 'minimized', { who: game.who(c) });
  }
  if (m.id === 'quickguard' || m.id === 'wideguard') {
    game.sides ||= [{}, {}];
    game.sides[c.team][m.id] = 1.2;
    return say(game, 'side_' + m.id, { team: c.team + 1 });
  }
  if (m.id === 'mist') {
    game.sides ||= [{}, {}];
    game.sides[c.team].mist = 10;
    return say(game, 'side_mist', { team: c.team + 1 });
  }
  if (m.id === 'lockon') {
    c.lockOnT = 4;
    return say(game, 'lockedOn', { who: game.who(c) });
  }
  if (m.id === 'allyswitch') {
    const mate = allies(game, c).find((o) => !o.commanding);
    if (!mate) return float(game, c, t('failed'), '#c8c8c8');
    [c.x, c.y, mate.x, mate.y] = [mate.x, mate.y, c.x, c.y];
    c.invuln = Math.max(c.invuln, 0.35);
    mate.invuln = Math.max(mate.invuln, 0.35);
    fxAt(game, MOVEFX.common.dodge, c, { scale: 1.3 });
    fxAt(game, MOVEFX.common.dodge, mate, { scale: 1.3 });
    return say(game, 'allySwitch', { who: game.who(c) });
  }
  if (m.id === 'wonderroom') {
    if (game.room?.id === 'wonderroom') {
      game.room = null;
      return say(game, 'roomEnd');
    }
    game.room = { id: 'wonderroom', t: 10 };
    return say(game, 'wonderRoom');
  }
  if (m.id === 'perishsong') {
    // Everyone who hears it (the user too) faints in 6 s unless it switches out.
    for (const f of game.fighters) if (f.alive && !(f.perishT > 0) && !ab(f, 'soundproof')) f.perishT = f === c ? 6 : 6.1;
    return say(game, 'perishSong');
  }
  if (m.id === 'splash') {
    game.addEffect(new FloatText('...', c.x, c.y - 26, '#c8c8c8'));
    return say(game, 'nothingHappened');
  }
  if (m.id === 'helpinghand') {
    const mate = allies(game, c).find((o) => !o.commanding);
    if (!mate) return float(game, c, t('failed'), '#c8c8c8');
    mate.helpT = 4;
    fxAt(game, MOVEFX.moves.helpinghand.over, mate);
    return say(game, 'helpingHand', { who: game.who(c), foe: game.who(mate) });
  }
  if (m.id === 'floralhealing') {
    // Heals its partner (or itself, alone); more in Grassy Terrain.
    const mates = allies(game, c).filter((o) => !o.commanding);
    const tgt = (mates.length ? mates : [c]).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
    fxAt(game, MOVEFX.moves.floralhealing.over, tgt);
    return healText(game, tgt, tgt.heal(tgt.maxHp * (terrainNow(game) === 'grassy' ? 2 / 3 : 0.5)));
  }
  if (m.id === 'ragepowder') {
    c.followT = 5;
    c.followKind = 'ragepowder';
    return say(game, 'followMe', { who: game.who(c) });
  }
  if (m.id === 'howl') {
    for (const f of [c, ...allies(game, c)]) if (!f.commanding) boost(game, f, { atk: 1 }, c);
    return;
  }
  if (m.id === 'gearup') {
    const geared = [c, ...allies(game, c)].filter((o) => ab(o, 'plus') || ab(o, 'minus'));
    if (!geared.length) return float(game, c, t('failed'), '#c8c8c8');
    for (const f of geared) boost(game, f, { atk: 1, spa: 1 }, c);
    return;
  }
  if (m.id === 'dragoncheer') {
    const mates = allies(game, c);
    if (!mates.length) return float(game, c, t('failed'), '#c8c8c8');
    for (const f of mates) {
      say(game, 'cheered', { who: game.who(f) });
      boost(game, f, { crit: f.types.includes('Dragon') ? 2 : 1 }, c);
    }
    return;
  }
  if (m.id === 'naturepower') {
    // Nature Power: the move depends on the terrain.
    const pick = { electric: 'thunderbolt', grassy: 'energyball', misty: 'moonblast', psychic: 'psychic' }[terrainNow(game)] || 'triattack';
    const foe2 = game.nearestEnemy(c);
    game.ui?.log(t('naturePowerLog', { move: DB.moves[pick].name }));
    if (foe2) game.after(0.15, () => c.alive && !c.cast && foe2.alive && game.forceCast?.(c, foe2, pick), null);
    return;
  }
  if (m.id === 'healpulse') {
    const mate = allies(game, c).sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
    if (!mate) return float(game, c, t('failed'), '#c8c8c8');
    return healText(game, mate, mate.heal(mate.maxHp * 0.5));
  }
  const stb = MOVEFX.moves[m.id]?.stance;
  if (stb?.bide) {
    c.stance = { id: m.id, cat: 'any', t: stb.time || 1.6, cast, bide: true, stored: 0 };
    return say(game, 'bideLog', { who: game.who(c) });
  }
  if (m.id === 'coaching') {
    const mates = allies(game, c);
    if (!mates.length) return float(game, c, t('failed'), '#c8c8c8');
    for (const f of mates) boost(game, f, { atk: 1, def: 1 }, c);
    return;
  }
  if (m.id === 'lifedew' || m.id === 'junglehealing') {
    for (const f of [c, ...allies(game, c)]) {
      healText(game, f, f.heal(f.maxHp * 0.25));
      if (m.id === 'junglehealing' && f.status) cureStatus(game, f);
    }
    return;
  }
  if (m.id === 'growth') return boost(game, c, w === 'sunnyday' ? { atk: 2, spa: 2 } : { atk: 1, spa: 1 }, c);
  if (m.id === 'wish') {
    say(game, 'wishMade', { who: game.who(c) });
    const slot = c.slot;
    game.after(2, () => {
      const f = game.activeOf(slot);
      if (f?.alive) {
        say(game, 'wishCame', { who: game.who(f) });
        healText(game, f, f.heal(f.maxHp / 2));
      }
    }, null);
    return;
  }
  if (m.id === 'healingwish') {
    game.healWish ||= {};
    game.healWish[c.slot] = true;
    say(game, 'healingWishLog', { who: game.who(c) });
    c.hp = 0;
    c.faint();
    return;
  }
  if (m.id === 'aromatherapy' || m.id === 'healbell') {
    for (const f of game.parties[c.slot]?.members || [c]) if (f.status && !f.ko) cureStatus(game, f);
    for (const f of allies(game, c)) if (f.status) cureStatus(game, f);
    return say(game, 'teamCured', { who: game.who(c) });
  }
  if (m.id === 'substitute') {
    const cost = Math.floor((c.maxHp / 4) * HP_FX);
    if (c.hp <= cost || c.sub) return float(game, c, t('failed'), '#c8c8c8');
    c.hp -= cost;
    c.sub = { hp: cost };
    game.addEffect(new FloatText(String(cost), c.x + 6, c.y - 18, '#f8a858'));
    return say(game, 'subMade', { who: game.who(c) });
  }
  if (m.id === 'gravity') {
    game.gravity = { t: 8 };
    return say(game, 'gravityLog');
  }
  if (m.id === 'magnetrise') {
    c.magnetT = 8;
    return say(game, 'magnetRose', { who: game.who(c) });
  }
  if (m.id === 'aquaring' || m.id === 'ingrain') {
    c.ringT = m.id === 'ingrain' ? 20 : 15;
    c.ringKind = m.id;
    if (m.id === 'ingrain') c.trapT = Math.max(c.trapT || 0, 20);
    return say(game, m.id === 'ingrain' ? 'ingrainLog' : 'aquaRingLog', { who: game.who(c) });
  }
  if (m.id === 'followme') {
    c.followT = 5;
    c.followKind = m.id;
    return say(game, 'followMe', { who: game.who(c) });
  }
  if (m.id === 'powertrick') {
    c.powerTrick = !c.powerTrick;
    return say(game, 'powerTrickLog', { who: game.who(c) });
  }
  if (m.id === 'teleport') {
    // Blinks away to the spot farthest from the foes (in Trio it then switches out).
    const b = game.bounds;
    const spots = [[b.x0 + 30, b.y0 + 20], [b.x1 - 30, b.y0 + 20], [b.x0 + 30, b.y1 - 20], [b.x1 - 30, b.y1 - 20]];
    const far = spots.sort((p, q) => Math.hypot(q[0] - (foe?.x || 0), q[1] - (foe?.y || 0)) - Math.hypot(p[0] - (foe?.x || 0), p[1] - (foe?.y || 0)))[0];
    fxAt(game, MOVEFX.common.dodge, c, { scale: 1.3 });
    c.x = far[0];
    c.y = far[1];
    fxAt(game, MOVEFX.common.spawn, c);
    return;
  }
  if (m.id === 'trickroom') {
    if (trickRoom(game)) {
      game.room = null;
      return say(game, 'roomEnd');
    }
    game.room = { id: 'trickroom', t: 10 };
    return say(game, 'roomStart', { who: game.who(c) });
  }
  if (m.id === 'psychicterrain') return setTerrain(game, 'psychic');
  if (m.id === 'mistyterrain') return setTerrain(game, 'misty');
  if (m.id === 'haze') {
    for (const f of game.fighters) f.boosts = {};
    return say(game, 'hazed');
  }
  if (m.id === 'tidyup') {
    game.clearAllHazards?.();
    say(game, 'tidiedUp', { who: game.who(c) });
    return boost(game, c, { atk: 1, spe: 1 }, c);
  }
  if (m.id === 'destinybond') {
    c.bondT = 3;
    return say(game, 'bondLog', { who: game.who(c) });
  }
  // Counter / Mirror Coat / Shell Trap: a stance that answers the next hit.
  const st = MOVEFX.moves[m.id]?.stance;
  if (st && !st.bide) {
    c.stance = { id: m.id, cat: st.cat, t: st.time || 1, cast };
    if (st.fx) game.addEffect(new Effect(st.fx, c.x, c.y - 6, { follow: c, oy: -6, loop: true, life: st.time || 1, layer: 'over', alpha: 0.75 }));
    return say(game, 'stanceLog', { who: game.who(c) });
  }
  if (isHeal(m)) {
    let frac = m.heal || 0.5;
    if (WEATHER_HEAL.includes(m.id)) frac = w === 'sunnyday' ? 2 / 3 : w ? 0.25 : 0.5;
    healText(game, c, c.heal(c.maxHp * frac));
    if (m.id === 'roost' && c.data.types.includes('Flying')) c.roostT = 3;
    return;
  }
  if (m.boosts) boost(game, c, m.boosts, c);
}

function healText(game, c, h) {
  game.addEffect(new FloatText(`+${Math.round(h)}`, c.x, c.y - 26, '#78f878', true));
  game.addEffect(new Effect(MOVEFX.status.heal, c.x, c.y - 10, { follow: c, oy: -10 }));
  say(game, 'healLog', { who: game.who(c) });
}

/** Stance Change (Aegislash): Blade Forme swaps its attack and defense stats. */
function formChange(game, f, blade) {
  f.bladeT = blade ? 5 : 0;
  if (!f.alive) return;
  ability(game, f);
  say(game, blade ? 'bladeForme' : 'shieldForme', { who: game.who(f) });
  fxAt(game, MOVEFX.status[blade ? 'statUpRing' : 'statDownRing'], f, { dy: 6, layer: 'under' });
}

/** A Pokémon was knocked out by an attack from `killer`. */
export function onKnockOut(game, killer, move = null, victim = null) {
  // Aftermath: knocked out by a contact move, it hurts the attacker.
  if (victim && ab(victim, 'aftermath') && killer?.alive && move?.flags?.includes('contact')) {
    ability(game, victim);
    hurt(game, killer, 0.12, '#f8a858');
  }
  // Receiver: takes over the ability of a partner who fainted.
  if (victim) for (const f of allies(game, victim)) if ((ab(f, 'receiver') || ab(f, 'powerofalchemy')) && !UNSUPPRESSED.includes(victim.ability)) {
    ability(game, f);
    f.ability = victim.ability;
  }
  // Soul-Heart: any Pokémon fainting raises its Sp. Atk.
  for (const f of game.fighters) if (f.alive && ab(f, 'soulheart')) boost(game, f, { spa: 1 }, f);
  if (!killer?.alive) return;
  // Destiny Bond: the one who knocked it out goes down with it.
  if (victim?.bondT > 0 && killer.team !== victim.team) {
    say(game, 'bondTook', { who: game.who(killer) });
    killer.hp = 0;
    killer.faint();
    return;
  }
  if (ab(killer, 'chillingneigh')) {
    ability(game, killer);
    boost(game, killer, { atk: 1 }, killer);
  }
  if (move?.id === 'fellstinger') boost(game, killer, halfBoost({ atk: 3 }), killer); // +3 → +1, 50% +2
  if (ab(killer, 'grimneigh')) {
    ability(game, killer);
    boost(game, killer, { spa: 1 }, killer);
  }
  if (victim && ab(victim, 'innardsout') && killer?.alive && killer !== victim && victim.lastHurtDmg > 0) {
    ability(game, victim);
    game.recoil(killer, Math.round(victim.lastHurtDmg), 'innards', false);
  }
  if (ab(killer, 'beastboost') || ab(killer, 'eelevate')) {
    // Beast Boost: raises its highest stat.
    const best = ['atk', 'def', 'spa', 'spd', 'spe'].reduce((b, k) => (killer.stats[k] > killer.stats[b] ? k : b), 'atk');
    ability(game, killer);
    boost(game, killer, { [best]: 1 }, killer);
  }
  if (ab(killer, 'moxie')) {
    ability(game, killer);
    boost(game, killer, { atk: 1 }, killer);
  }
  if (ab(killer, 'battlebond')) {
    ability(game, killer);
    // Greninja: the Bond Phenomenon turns it into Ash-Greninja (Gen 7). Anyone else: Atk / Sp. Atk / Speed +1 (Gen 9).
    if (killer.data.key === 'greninja') {
      if (!killer.ash) bondPhenomenon(game, killer);
    } else boost(game, killer, { atk: 1, spa: 1, spe: 1 }, killer);
  }
}

/**
 * Bond Phenomenon (anime) / Battle Bond (Sun & Moon): a turbulent veil of water swallows Greninja, then bursts —
 * it comes out as Ash-Greninja, with Ash's colours and a huge Water Shuriken on its back.
 * Ash-Greninja's base stats (72/145/67/153/71/132); its Water Shuriken always hits 3 times at 20 power.
 */
const ASH_BASE = { hp: 72, atk: 145, def: 67, spa: 153, spd: 71, spe: 132 };
function bondPhenomenon(game, f) {
  f.ash = 'forming';
  f.invuln = Math.max(f.invuln, 1.1); // the water veil shields it while it changes
  f.castGap = Math.max(f.castGap || 0, 1.2);
  game.backdrop?.('rgba(0,25,70,0.55)', 1.9);
  game.sfx?.('charge');
  const fx = (def, opts = {}) => game.addEffect(new Effect(def, f.x, f.y, { follow: f, ...opts }));
  fx({ fx: 'Wave_Circle_Blue.Dir5', fps: 16, scale: 2.6 }, { layer: 'under' });
  fx({ fx: 'Aqua_Ring.None', fps: 20, scale: 2.0 }, { layer: 'under', loop: true, life: 1.0 });
  // The veil: columns of water spiral up around it.
  for (let k = 0; k < 6; k++) {
    game.after(k * 0.13, () => {
      if (f.ko) return;
      const a = (k / 6) * Math.PI * 2;
      fx({ fx: 'Water_Spout_Up.None', fps: 20, scale: 1.1 }, { ox: Math.cos(a) * 16, oy: Math.sin(a) * 9 - 6 });
    }, null);
  }
  game.after(0.15, () => !f.ko && fx({ fx: 'Water_Column_Ranger.None', fps: 16, scale: 1.3, anchor: 'bottom', anchorPad: 6 }, { loop: true, life: 0.75, oy: 4 }), null);
  game.after(0.9, () => {
    if (f.ko) return;
    // The veil bursts.
    game.tint('rgba(150,210,255,0.6)', 0.35);
    game.shake(6, 0.3);
    fx({ fx: 'Water_Spout_Splash.None', fps: 24, scale: 2.2 });
    fx({ fx: 'Wave_Circle_Blue.Dir5', fps: 18, scale: 3.0 }, { layer: 'under' });
    game.addEffect(new Effect({ fx: 'Mega_Background_Light_Blue.None', fps: 20, scale: 1.1 }, f.x, f.y - 16));
    f.ash = true;
    const scale = game.rule === 'balanced' ? 600 / 640 : 1; // Balanced: same 600 total as the other non-legendaries
    const base = Object.fromEntries(Object.entries(ASH_BASE).map(([k, v]) => [k, Math.round(v * scale)]));
    const hp = f.rawStats.hp; // HP stays (same max HP as before the change)
    const ash = statsFor(base, f.member);
    for (const k of ['atk', 'def', 'spa', 'spd', 'spe']) f.stats[k] += ash[k] - f.rawStats[k]; // keep item mods
    f.rawStats = { ...ash, hp };
    f.refreshSpeed?.();
    const was = game.who(f);
    f.formName = t('ashGreninja');
    f.art = { ...f.art, portraits: { Normal: 'assets/portraits/0658/0001/Normal.png' } };
    game.ui?.buildHUD?.();
    say(game, 'bondPhenomenon', { who: was });
    game.addEffect(new FloatText(t('ashGreninja'), f.x, f.y - 44, '#58c8f8'));
  }, null);
}

/** Burning ground left by Fire Blast. */
export function burnGround(game, att, x, y, r, time) {
  let tt = 0;
  let life = 0;
  game.addUpdater((dt) => {
    life += dt;
    tt -= dt;
    if (tt <= 0) {
      tt = 0.25;
      const a = Math.random() * Math.PI * 2;
      const rr = Math.random() * r;
      game.addEffect(new Effect(MOVEFX.status.burnGround, x + Math.cos(a) * rr, y + Math.sin(a) * rr * 0.6, { layer: 'under', scale: 0.8 }));
      for (const e of game.enemiesOf(att)) {
        if (Math.hypot(e.x - x, (e.y - y) / 0.7) > r + e.radius || e.invuln > 0) continue;
        hurt(game, e, 0.012, '#f89858');
        if (chance(8)) inflict(game, e, 'brn', att);
      }
    }
    return life >= time;
  });
}

/** Leech Seed: the target loses a little HP every second for 8 s and the user drinks it. */
function seed(game, f, by) {
  if (!f.alive || f.seed || f.types.includes('Grass')) return false;
  f.seed = { by, t: 8 };
  say(game, 'seeded', { who: game.who(f) });
  fxAt(game, MOVEFX.status.seed, f, { dy: -10 });
  return true;
}

/** Salt Cure: salt eats away at the target for 8 s (twice as fast on Water / Steel types). */
function salt(game, f, by) {
  if (!f.alive || f.salt) return;
  f.salt = { by, t: 8 };
  say(game, 'salted', { who: game.who(f) });
}

/** Focus Punch: getting hit while tightening focus loses it (the punch goes on cooldown). */
export function loseFocus(game, f) {
  const cast = f.cast;
  if (!cast?.focusing) return;
  cast.focusing = false;
  cast.release();
  game.cancelCast(f);
  f.castGap = 0.6;
  say(game, 'lostFocus', { who: game.who(f) });
  float(game, f, t('stn_flinch'), '#f8f8f8');
}

/** Secondary effects that only touch the user (Shield Dust doesn't stop them). */
const s_selfOnly = (m) => (m.secondary || []).every((s2) => s2.selfBoosts && !s2.boosts && !s2.status && !s2.volatile);

/** Transform / Imposter: becomes a copy of the foe (look, types, stats except HP, skills, ability, stat changes). */
export function transform(game, f, foe) {
  if (f.transformed || !foe?.alive) return;
  game.addEffect(new Effect(MOVEFX.status.transform, f.x, f.y - 6, { scale: 1.4 }));
  f.transformInto(foe);
  say(game, 'transformed', { who: game.who(f), foe: game.who(foe) });
  game.ui?.buildHUD?.();
}
