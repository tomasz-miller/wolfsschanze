import { describe, expect, it } from 'vitest';
import { DT } from '../../src/core/fixedStep';
import { loadSave, writeSave, type SaveData } from '../../src/game/save';
import { createSession } from '../../src/game/session';
import type { LevelSource } from '../../src/level/types';
import { memoryStore } from '../../src/platform/storage';
import { damageEnemy } from '../../src/sim/ai/combat';
import type { Loadout } from '../../src/sim/types';
import { DEFAULT_LOADOUT, IDLE, step } from '../../src/sim/world';

/** Player at (1.5, 1.5) facing a pushwall at (2, 1); a guard in the row below; a brass key under the player. */
const LEVEL_A: LevelSource = {
  id: 'a',
  name: 'A',
  grid: ['######', '#.P..#', '#....#', '######'],
  objects: [
    { type: 'enemy', kind: 'guard', x: 4.5, y: 2.5, facing: 'E' },
    { type: 'pickup', kind: 'brassKey', x: 1.5, y: 1.5 },
  ],
  player: { x: 1, y: 1, facing: 'E' },
};

const LEVEL_B: LevelSource = {
  id: 'b',
  name: 'B',
  grid: ['#####', '#...E', '#####'],
  objects: [],
  player: { x: 1, y: 1, facing: 'E' },
};

const LEVELS = [LEVEL_A, LEVEL_B];

const GIVE: Loadout = { health: 100, ammo: 99, weapons: ['knife', 'pistol', 'lmg', 'hmg'], current: 'pistol' };

function loadoutOf(s: ReturnType<typeof createSession>): Loadout {
  const p = s.world.player;
  return { health: p.health, ammo: p.ammo, weapons: p.weapons.slice(), current: p.current };
}

describe('session', () => {
  it('a new session starts the first level with DEFAULT_LOADOUT and saves it', () => {
    const store = memoryStore();
    const s = createSession(LEVELS, store, null, 1);
    expect(s.levelIndex).toBe(0);
    expect(s.world.level.source).toBe(LEVEL_A);
    expect(s.startLoadout).toEqual(DEFAULT_LOADOUT);
    expect(loadoutOf(s)).toEqual(DEFAULT_LOADOUT);
    expect(loadSave(store, LEVELS.length)).toEqual({ version: 1, levelIndex: 0, loadout: DEFAULT_LOADOUT });
  });

  it('boots from a save', () => {
    const from: SaveData = {
      version: 1,
      levelIndex: 1,
      loadout: { health: 40, ammo: 30, weapons: ['knife', 'pistol', 'lmg'], current: 'lmg' },
    };
    const s = createSession(LEVELS, memoryStore(), from, 1);
    expect(s.levelIndex).toBe(1);
    expect(s.world.level.source).toBe(LEVEL_B);
    expect(s.startLoadout).toEqual(from.loadout);
    expect(loadoutOf(s)).toEqual(from.loadout);
  });

  it('a save for a level that does not exist starts a new game', () => {
    const from: SaveData = { version: 1, levelIndex: 5, loadout: GIVE };
    const s = createSession(LEVELS, memoryStore(), from, 1);
    expect(s.levelIndex).toBe(0);
    expect(s.startLoadout).toEqual(DEFAULT_LOADOUT);
  });

  it('restart restores start loadout', () => {
    const s = createSession(LEVELS, memoryStore(), null, 1);
    const first = s.world;
    const p = s.world.player;
    p.health = 12;
    p.ammo = 0;
    p.weapons.push('hmg');
    p.current = 'knife';
    s.world.status = 'dead';
    s.restartLevel();
    expect(s.world).not.toBe(first);
    expect(s.world.status).toBe('playing');
    expect(s.levelIndex).toBe(0);
    expect(loadoutOf(s)).toEqual(DEFAULT_LOADOUT);
    expect(s.startLoadout).toEqual(DEFAULT_LOADOUT);
    // The renderer's bake cache is keyed by the parsed level: a restart must reuse it.
    expect(s.world.level).toBe(first.level);
  });

  it('keys reset on restart', () => {
    const s = createSession(LEVELS, memoryStore(), null, 1);
    step(s.world, IDLE); // takes the brass key under the player
    expect(s.world.player.keys.brass).toBe(true);
    s.restartLevel();
    expect(s.world.player.keys).toEqual({ brass: false, iron: false });
    expect(s.world.pickups[0]!.taken).toBe(false);
  });

  it('stats count secrets and kills', () => {
    const s = createSession(LEVELS, memoryStore(), null, 1);
    expect(s.world.stats).toEqual({ kills: 0, enemies: 1, secrets: 0, secretsTotal: 1 });
    step(s.world, { ...IDLE, use: true }); // pushes the secret wall in front of the player
    damageEnemy(s.world, 0, 1000);
    expect(s.world.stats).toEqual({ kills: 1, enemies: 1, secrets: 1, secretsTotal: 1 });
    s.restartLevel();
    expect(s.world.stats).toEqual({ kills: 0, enemies: 1, secrets: 0, secretsTotal: 1 });
  });

  it('levelTimeSec counts the ticks of the current level', () => {
    const s = createSession(LEVELS, memoryStore(), null, 1);
    expect(s.levelTimeSec).toBe(0);
    for (let i = 0; i < 90; i++) step(s.world, IDLE);
    expect(s.levelTimeSec).toBeCloseTo(90 * DT, 9);
    s.restartLevel();
    expect(s.levelTimeSec).toBe(0);
  });

  it('next level saves', () => {
    const store = memoryStore();
    const s = createSession(LEVELS, store, null, 1);
    step(s.world, IDLE); // brass key
    const p = s.world.player;
    p.health = 64;
    p.ammo = 33;
    p.weapons.push('lmg');
    p.current = 'lmg';
    s.world.status = 'complete';
    const carried: Loadout = { health: 64, ammo: 33, weapons: ['knife', 'pistol', 'lmg'], current: 'lmg' };

    s.nextLevel();
    expect(s.levelIndex).toBe(1);
    expect(s.world.level.source).toBe(LEVEL_B);
    expect(s.world.status).toBe('playing');
    expect(loadSave(store, LEVELS.length)).toEqual({ version: 1, levelIndex: 1, loadout: carried });
    expect(s.startLoadout).toEqual(carried);
    expect(loadoutOf(s)).toEqual(carried);
    expect(s.world.player.keys).toEqual({ brass: false, iron: false });
    expect(s.levelTimeSec).toBe(0);

    // Restarting level 2 restores what the player carried into it.
    s.world.player.health = 5;
    s.restartLevel();
    expect(loadoutOf(s)).toEqual(carried);
    expect(s.levelIndex).toBe(1);
  });

  it('1 health and 0 ammo become 50 and 16, in the save too', () => {
    const store = memoryStore();
    const s = createSession(LEVELS, store, null, 1);
    s.world.player.health = 1;
    s.world.player.ammo = 0;
    s.nextLevel();
    const floored: Loadout = { ...DEFAULT_LOADOUT, health: 50, ammo: 16 };
    expect(loadoutOf(s)).toEqual(floored);
    expect(s.startLoadout).toEqual(floored);
    expect(loadSave(store, LEVELS.length)).toEqual({ version: 1, levelIndex: 1, loadout: floored });
    s.world.player.health = 3;
    s.restartLevel();
    expect(loadoutOf(s)).toEqual(floored);
  });

  it('more than the floor is carried unchanged', () => {
    for (const [health, ammo] of [[51, 17], [50, 16], [100, 99]] as const) {
      const s = createSession(LEVELS, memoryStore(), null, 1);
      s.world.player.health = health;
      s.world.player.ammo = ammo;
      s.nextLevel();
      expect(loadoutOf(s)).toMatchObject({ health, ammo });
    }
    // Each value has its own floor.
    const s = createSession(LEVELS, memoryStore(), null, 1);
    s.world.player.health = 80;
    s.world.player.ammo = 2;
    s.nextLevel();
    expect(loadoutOf(s)).toMatchObject({ health: 80, ammo: 16 });
  });

  it('a save below the floor loads as it is, and a restart keeps it', () => {
    const store = memoryStore();
    const old: Loadout = { health: 7, ammo: 0, weapons: ['knife', 'pistol'], current: 'knife' };
    writeSave(store, { version: 1, levelIndex: 1, loadout: old });
    const s = createSession(LEVELS, store, loadSave(store, LEVELS.length), 1);
    expect(s.levelIndex).toBe(1);
    expect(loadoutOf(s)).toEqual(old);
    s.restartLevel();
    expect(loadoutOf(s)).toEqual(old);
    expect(loadSave(store, LEVELS.length)).toEqual({ version: 1, levelIndex: 1, loadout: old });
  });

  it('finishing the last level clears the save and starts nothing', () => {
    const store = memoryStore();
    const s = createSession(LEVELS, store, null, 1);
    s.nextLevel();
    s.world.status = 'complete';
    const last = s.world;
    s.nextLevel();
    expect(loadSave(store, LEVELS.length)).toBeNull();
    expect(s.world).toBe(last);
    expect(s.world.status).toBe('complete');
    expect(s.levelIndex).toBe(1);
    // A restart does not bring the save back.
    s.restartLevel();
    expect(loadSave(store, LEVELS.length)).toBeNull();
  });

  it('a single-level campaign ends after its level', () => {
    const store = memoryStore();
    writeSave(store, { version: 1, levelIndex: 0, loadout: GIVE });
    const s = createSession([LEVEL_A], store, loadSave(store, 1), 1);
    const only = s.world;
    s.nextLevel();
    expect(s.levelIndex).toBe(0);
    expect(s.world).toBe(only);
    expect(loadSave(store, 1)).toBeNull();
  });

  it('a dev loadout replaces the start loadout of the first level and of every restart', () => {
    const s = createSession(LEVELS, memoryStore(), null, 1, { devLoadout: GIVE });
    expect(loadoutOf(s)).toEqual(GIVE);
    s.world.player.ammo = 1;
    s.nextLevel();
    expect(loadoutOf(s).ammo).toBe(16); // raised to the floor (CARRY_MIN)
    s.restartLevel();
    expect(loadoutOf(s)).toEqual(GIVE);
  });

  it('the start loadout is not changed by play', () => {
    const s = createSession(LEVELS, memoryStore(), null, 1);
    s.world.player.weapons.push('hmg');
    expect(s.startLoadout.weapons).toEqual(['knife', 'pistol']);
    expect(DEFAULT_LOADOUT.weapons).toEqual(['knife', 'pistol']);
  });
});
