// Battle modes and the editable team setup. Party members are plain data:
// { species, item, moves[4], nature, ability, sp{hp,atk,def,spa,spd,spe} } (see builds.js).
import { DB } from './combat.js';
import { defaultBuild, savedBuild, randomBuild, sanitize } from './builds.js';

export const MODES = {
  showdown: { id: 'showdown', name: 'Showdown', short: '1 vs 1', slots: 2, party: 1, teams: [[0], [1]], suddenDeath: 90,
    desc: 'One Pokémon each. Last one standing wins.' },
  trio: { id: 'trio', name: 'Trio', short: '3 vs 3', slots: 2, party: 3, teams: [[0], [1]], suddenDeath: 200,
    desc: 'Parties of three. When one faints the next is sent out. You can switch.' },
  duo: { id: 'duo', name: '2vs2 Showdown', short: '2 vs 2', slots: 4, party: 1, teams: [[0, 2], [1, 3]], suddenDeath: 100,
    desc: 'Four players in two teams. Knock out both opponents.' },
  // Full battles: six Pokémon a side. 1vs1 with parties of six, or 2vs2 where each partner brings three.
  six: { id: 'six', name: 'Full Battle', short: '6 vs 6', slots: 2, party: 6, teams: [[0], [1]], suddenDeath: 420,
    desc: 'Parties of six, one on the field at a time. You can switch.' },
  sixduo: { id: 'sixduo', name: 'Full 2vs2', short: '6 vs 6 · 2 vs 2', slots: 4, party: 3, teams: [[0, 2], [1, 3]], suddenDeath: 320,
    desc: 'Two partners per team, three Pokémon each: six a side, two on the field.' },
};
export const MODE_ORDER = ['showdown', 'trio', 'duo', 'six', 'sixduo'];
export const MAX_PARTY = 6; // every player keeps six members; a mode uses the first `party` of them

export const PLAYER_COUNT = 4;
export const TEAM_NAMES = ['Blue team', 'Pink team'];

export const teamOf = (mode, slot) => (MODES[mode].teams[0].includes(slot) ? 0 : 1);

/** A party member: the last build saved for this species, or the default build. */
export function makeMember(species, item = null) {
  return savedBuild(species) || defaultBuild(species, item);
}

const DEFAULT_PARTIES = [
  ['rayquaza', 'lucario', 'charizard', 'greninja', 'scizor', 'togekiss'],
  ['mewtwo', 'garchomp', 'blastoise', 'venusaur', 'gyarados', 'alakazam'],
  ['pikachu', 'gardevoir', 'tyranitar', 'infernape', 'milotic', 'salamence'],
  ['gengar', 'metagross', 'dragonite', 'umbreon', 'heracross', 'arcanine'],
];

// Each default party has one Pokémon holding its Mega Stone (one Mega Evolution per player).
const DEFAULT_STONES = { lucario: 'mega_lucariomega', alakazam: 'mega_alakazammega', gardevoir: 'mega_gardevoirmega', gengar: 'mega_gengarmega' };

/** Older saved teams had three members each: top them up to six (with default members not already there). */
export function padParties(setup) {
  setup.players.forEach((p, i) => {
    p.party = p.party.map((m) => (DB.formeBase?.[m.species] ? sanitize(m) : m)); // old Mega picks → base + stone
    for (const s of DEFAULT_PARTIES[i]) {
      if (p.party.length >= MAX_PARTY) break;
      if (!p.party.some((m) => m.species === s)) p.party.push(makeMember(s));
    }
  });
  return setup;
}

export function defaultSetup() {
  return {
    mode: 'showdown',
    rule: 'standard',
    players: DEFAULT_PARTIES.map((p, i) => ({ human: i === 0, party: p.map((s) => makeMember(s, DEFAULT_STONES[s] || null)) })),
  };
}

/** Members actually used in a mode (party size may be 1 or 3). */
export const partyFor = (setup, slot) => setup.players[slot].party.slice(0, MODES[setup.mode].party);

// ---------- Rules (picked under "Rules" in the mode dropdown) ----------
export const RULE_ORDER = ['standard', 'balanced', 'legend', 'random', 'mirror'];
export const RULES = {
  standard: { id: 'standard', limitLegend: true },
  balanced: { id: 'balanced', limitLegend: true, bst: 600 }, // every Pokémon (legendaries and Mega / Primal formes too) scaled to a 600 base stat total
  legend: { id: 'legend', limitLegend: false, onlyLegend: true },
  random: { id: 'random', limitLegend: true, randomTeams: true },
  mirror: { id: 'mirror', limitLegend: true, mirror: true }, // the Pink team copies the Blue team
};

export const isLegendary = (species) => !!DB.pokedex[species]?.legendary;
/** Every Pokémon you can pick (Mega / Primal formes are mid-battle changes, not picks). */
export const pickable = () => Object.keys(DB.pokedex).filter((k) => !DB.formeBase?.[k]);
export const legendaries = () => pickable().filter(isLegendary);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** Base stats after the rule: Balanced scales non-legendaries to a 600 total (same proportions). */
export function effectiveBase(rule, species) {
  const d = DB.pokedex[species];
  const r = RULES[rule] || RULES.standard;
  if (!r.bst) return { ...d.baseStats };
  const k = r.bst / d.bst;
  const out = {};
  for (const [s, v] of Object.entries(d.baseStats)) out[s] = Math.round(v * k);
  // Fix rounding so the total is exactly the target.
  const diff = r.bst - Object.values(out).reduce((a, b) => a + b, 0);
  const top = Object.keys(out).sort((a, b) => out[b] - out[a])[0];
  out[top] += diff;
  return out;
}

/** Slots on a team in the current mode (e.g. [0, 2] for the Blue team in 2vs2). */
export const teamSlots = (setup, team) => MODES[setup.mode].teams[team];

/** Every party member a team uses, with where it lives. */
function teamMembers(setup, team) {
  return teamSlots(setup, team).flatMap((slot) => partyFor(setup, slot).map((m, idx) => ({ slot, idx, m })));
}

/** Can this species go into (slot, idx)? Enforces the one-legendary-per-team limit. */
export function canPick(setup, slot, idx, species) {
  const rule = RULES[setup.rule];
  if (rule.onlyLegend) return isLegendary(species);
  if (!rule.limitLegend || !isLegendary(species)) return true;
  const team = teamOf(setup.mode, slot);
  return !teamMembers(setup, team).some((e) => !(e.slot === slot && e.idx === idx) && isLegendary(e.m.species));
}

/** Random party for a slot that respects the rule and the rest of the team. */
export function randomParty(setup, slot, items = []) {
  const rule = RULES[setup.rule];
  const team = teamOf(setup.mode, slot);
  const others = teamMembers(setup, team).filter((e) => e.slot !== slot);
  let legendLeft = rule.limitLegend ? (others.some((e) => isLegendary(e.m.species)) ? 0 : 1) : 99;
  const party = [];
  const all = pickable();
  const plain = items.filter((it) => !it.mega);
  for (let i = 0; i < MAX_PARTY; i++) {
    let pool = rule.onlyLegend ? legendaries() : all.filter((k) => legendLeft > 0 || !isLegendary(k));
    const fresh = pool.filter((k) => !party.some((m) => m.species === k));
    if (fresh.length) pool = fresh;
    const species = pick(pool);
    if (isLegendary(species)) legendLeft--;
    // Pokémon that can Mega Evolve (or revert) get their stone half the time.
    const stones = (DB.stonesFor?.[species] || []).filter((id) => items.some((it) => it.id === id));
    const item = stones.length && Math.random() < 0.5 ? pick(stones) : plain.length && Math.random() < 0.85 ? pick(plain).id : null;
    party.push(rule.randomTeams ? randomBuild(species, item) : makeMember(species, item));
  }
  setup.players[slot].party = party;
}

/** Make a setup legal for its rule: fix extra legendaries, fill All Legendary, copy Mirror teams. */
export function enforceRules(setup) {
  const rule = RULES[setup.rule];
  // Members without a full build (older data) get one; Mega formes become their base + stone.
  for (const p of setup.players) p.party = p.party.map((m) => (m.sp && m.nature && m.ability && !DB.formeBase?.[m.species] ? m : sanitize(m)));
  for (const team of [0, 1]) {
    let seen = 0;
    for (const { slot, idx, m } of teamMembers(setup, team)) {
      const party = setup.players[slot].party;
      if (rule.onlyLegend && !isLegendary(m.species)) {
        const fresh = legendaries().filter((k) => !party.some((x) => x.species === k));
        party[idx] = makeMember(pick(fresh.length ? fresh : legendaries()), m.item);
      } else if (rule.limitLegend && isLegendary(m.species) && seen++ >= 1) {
        const used = new Set(teamMembers(setup, team).map((e) => e.m.species));
        const pool = pickable().filter((k) => !isLegendary(k) && !used.has(k));
        party[idx] = makeMember(pick(pool), m.item);
      }
    }
  }
  if (rule.mirror) {
    const pairs = MODES[setup.mode].teams[0].map((s, i) => [s, MODES[setup.mode].teams[1][i]]);
    for (const [from, to] of pairs) setup.players[to].party = JSON.parse(JSON.stringify(setup.players[from].party));
  }
  return setup;
}

/** The setup actually used for a battle (Random Battle rolls new teams every time). */
export function battleSetup(setup, items) {
  const s = JSON.parse(JSON.stringify(setup));
  if (RULES[s.rule].randomTeams) {
    for (const p of s.players) p.party = [];
    for (let slot = 0; slot < MODES[s.mode].slots; slot++) randomParty(s, slot, items);
  }
  return enforceRules(s);
}

export const isMirrorCopy = (setup, slot) => RULES[setup.rule].mirror && teamOf(setup.mode, slot) === 1;
