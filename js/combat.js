// Stats + damage, loosely following the main-series formulas at level 50.

export const LEVEL = 50;
// Battle pace. Normal: HP is the main-series value ×2 (damage keeps the original formula), heals and every
// max-HP-based effect (chip damage, hazards, HP costs, Super Fang...) are halved. Dogfight doubles that again:
// HP ×4, heals, HP-based effects and stat-stage strength ×¼ of the games'. These are live bindings: setPace() switches them for the next battle.
export const PACES = {
  normal: { id: 'normal', hp: 2, heal: 0.5, fx: 0.5, stage: 4 }, // +1 = ×(4+1)/4 = ×1.25
  dogfight: { id: 'dogfight', hp: 4, heal: 0.25, fx: 0.25, stage: 8 }, // +1 = ×(8+1)/8 = ×1.125
};
export const PACE_ORDER = ['normal', 'dogfight'];
export let HP_SCALE = 2;
export let HEAL_MUL = 0.5;
export let HP_FX = 0.5;
export let STAGE_DIV = 4; // stat stages: +n = ×(D+n)/D, −n = ×D/(D+n)
export function setPace(id) {
  const p = PACES[id] || PACES.normal;
  HP_SCALE = p.hp;
  HEAL_MUL = p.heal;
  HP_FX = p.fx;
  STAGE_DIV = p.stage;
  return p.id;
}
export const DB = { pokedex: {}, moves: {}, typechart: {}, natures: {}, abilities: {} };

/** Nature multiplier for a stat (×1.1 raised, ×0.9 lowered). */
export function natureMul(natureId, stat) {
  const n = DB.natures[natureId];
  return !n ? 1 : n.plus === stat && n.minus !== stat ? 1.1 : n.minus === stat && n.plus !== stat ? 0.9 : 1;
}

/**
 * Level-50 stats with max IVs, a nature and Stat Points (Pokémon Champions style:
 * 1 SP = +1 to that stat).
 */
export function statsFor(base, build = {}) {
  const sp = build.sp || {};
  const core = (b) => Math.floor(((2 * b + 31) * LEVEL) / 100);
  const other = (k) => Math.floor((core(base[k]) + 5 + (sp[k] || 0)) * natureMul(build.nature, k));
  return {
    hp: core(base.hp) + LEVEL + 10 + (sp.hp || 0),
    atk: other('atk'),
    def: other('def'),
    spa: other('spa'),
    spd: other('spd'),
    spe: other('spe'),
  };
}

/** The games' rounding: .5 rounds down, anything above rounds up. */
const pokeRound = (v) => (v % 1 > 0.5 ? Math.ceil(v) : Math.floor(v));

export function effectiveness(moveType, defTypes) {
  return defTypes.reduce((m, t) => m * (DB.typechart[moveType]?.[t] ?? 1), 1);
}

const CRIT_CHANCE = [1 / 24, 1 / 8, 1 / 2, 1];

/**
 * factor scales the result (multi-hit pieces, meteor shards...).
 * x = modifiers from effects.damageMods (abilities, weather, burn, STAB, crit stage, power).
 */
export function computeDamage(attacker, defender, move, factor = 1, x = {}) {
  const physical = move.category === 'Physical';
  const am = attacker.mods || {};
  const dm = defender.mods || {};
  const stage = (am.crit > 1 / 24 ? 1 : 0) + (x.critStage || 0);
  const crit = !x.noCrit && Math.random() < CRIT_CHANCE[Math.max(0, Math.min(3, stage))];
  // Stat stages count, except that crits ignore the attacker's drops and the defender's raises.
  // Foul Play: the target's own Attack is used against it.
  const src = x.offFrom === 'def' && defender.statVal ? defender : attacker;
  const A = src.statVal ? src.statVal(x.offStat || (physical ? 'atk' : 'spa'), crit ? 'atk' : null, x.ignoreAtkStages) : physical ? attacker.stats.atk : attacker.stats.spa;
  const D = defender.statVal ? defender.statVal(x.defStat || (physical ? 'def' : 'spd'), crit ? 'def' : null, x.ignoreDefStages) : physical ? defender.stats.def : defender.stats.spd;
  const power = x.power ?? move.power;
  const base = Math.floor(Math.floor((Math.floor((2 * LEVEL) / 5 + 2) * power * A) / D) / 50) + 2;
  const type = x.type || move.type; // Pixilate can change it
  const atkTypes = attacker.types || attacker.data.types;
  const stab = x.stab ?? (atkTypes.includes(type) ? 1.5 : 1);
  const eff = x.eff ?? effectiveness(type, defender.types || defender.data.types); // Scrappy hits Ghosts
  // Held items: type booster, Life Orb, Expert Belt, Metronome streak, Iron Ball.
  const items =
    (am.typeBoost?.[type] ?? 1) *
    (am.dmgMul ?? 1) *
    (eff > 1 ? am.superMul ?? 1 : 1) *
    (1 + Math.min(0.5, (attacker.metroStacks || 0) * (am.metronome || 0))) *
    (dm.takenMul ?? 1);
  // Seismic Toss: a fixed amount (only type immunity matters).
  if (x.fixed) return { dmg: eff === 0 ? 0 : Math.round(x.fixed * factor * (dm.takenMul ?? 1)), eff: eff === 0 ? 0 : 1, crit: false };
  if (eff === 0) return { dmg: 0, eff, crit };
  // Main-series order and rounding: crit (floor), random 85-100% (floor), STAB (round half down), type (floor),
  // then burn / abilities / items / this game's extras.
  let d = crit ? Math.floor(base * (x.critMul || 1.5)) : base;
  d = Math.floor((d * (85 + Math.floor(Math.random() * 16))) / 100);
  d = pokeRound(d * stab);
  d = Math.floor(d * eff);
  const dmg = Math.max(1, Math.floor(d * factor * items * (x.mul ?? 1)));
  return { dmg, eff, crit };
}

export const TYPE_COLORS = {
  Normal: '#a8a77a', Fire: '#ee8130', Water: '#6390f0', Electric: '#f7d02c', Grass: '#7ac74c',
  Ice: '#96d9d6', Fighting: '#c22e28', Poison: '#a33ea1', Ground: '#e2bf65', Flying: '#a98ff3',
  Psychic: '#f95587', Bug: '#a6b91a', Rock: '#b6a136', Ghost: '#735797', Dragon: '#6f35fc',
  Dark: '#705746', Steel: '#b7b7ce', Fairy: '#d685ad',
};
