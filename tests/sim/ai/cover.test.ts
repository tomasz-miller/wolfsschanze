import { describe, expect, it } from 'vitest';
import type { Vec2 } from '../../../src/core/math';
import { parseLevel } from '../../../src/level/parse';
import type { LevelObject } from '../../../src/level/types';
import { coverSpot } from '../../../src/sim/ai/cover';
import { setState } from '../../../src/sim/ai/state';
import { hashWorld } from '../../../src/sim/hash';
import { COVER_STEPS, ENEMY_ATTACK_RANGE } from '../../../src/sim/tuning';
import type { AiState, World } from '../../../src/sim/types';
import { DEFAULT_LOADOUT, createWorld } from '../../../src/sim/world';

// A room (x 1..8, y 1..5) with a pillar at (5,3). Seen from (7.5,3.5) the pillar hides x 1..4, y 2..4.
const PILLAR = ['##########', '#........#', '#........#', '#....#...#', '#........#', '#........#', '##########'];
// The same room without the pillar.
const OPEN = ['##########', '#........#', '#........#', '#........#', '#........#', '#........#', '##########'];
// A wall at x 4 (rows 2..4) with a door at (4,3); row 1 is open above it.
const DOOR = ['##########', '#........#', '#...#....#', '#...D....#', '#...#....#', '##########'];
// Two pillars at (4,3) and (6,3) with a gap at (5,3) between them.
const GAP = ['###########', '#.........#', '#.........#', '#...#.#...#', '#.........#', '#.........#', '###########'];
// A long hall with a pillar at (11,3): the far west end lies beyond ENEMY_ATTACK_RANGE of (15.5,3.5).
const HALL = ['##################', '#................#', '#................#', '#..........#.....#', '#................#', '##################'];
// A long hall with a pillar at (7,3) that hides (5,3) from the east end of row 2.
const RANGE = ['##################', '#................#', '#................#', '#......#.........#', '#................#', '##################'];
// Two closed doors touching diagonally: (2,1) and (1,2) both block the diagonal from (1,1) to (2,2).
const DIAGONAL_DOORS = ['#####', '#.D.#', '#D.##', '#.###', '#####'];

const SEEN = { x: 7.5, y: 3.5 };

function mk(grid: string[], objects: LevelObject[] = [], player: Vec2 = { x: 1.5, y: 5.5 }): World {
  const level = parseLevel({ id: 't', name: 'T', grid, objects, player: { ...player, facing: 'W' } });
  return createWorld(level, 5, DEFAULT_LOADOUT);
}

const guard = (x: number, y: number): LevelObject => ({ type: 'enemy', kind: 'guard', x, y, facing: 'E' });
const barrel = (x: number, y: number): LevelObject => ({ type: 'decor', sprite: 'barrel', x, y, solid: true });
const c = (x: number, y: number): Vec2 => ({ x: x + 0.5, y: y + 0.5 });

describe('coverSpot (AI stage B Task 1)', () => {
  it('picks the nearest tile hidden from lastSeen behind a pillar, with a peek tile that sees it', () => {
    const w = mk(PILLAR, [guard(6.5, 1.5)]);
    // (4,2) is the only hidden tile 3 steps away; its first neighbour that sees (7.5,3.5) is E (5,2).
    expect(coverSpot(w, w.enemies[0]!, SEEN)).toEqual({ tile: c(4, 2), peek: c(5, 2) });
  });

  it('returns undefined in an open room', () => {
    const w = mk(OPEN, [guard(6.5, 1.5)]);
    expect(coverSpot(w, w.enemies[0]!, SEEN)).toBeUndefined();
  });

  it('returns undefined beyond COVER_STEPS', () => {
    expect(COVER_STEPS).toBe(4);
    // From (7,1) the cover (4,2) is exactly COVER_STEPS away; from (8,1) one step more and nothing else is nearer.
    const near = mk(PILLAR, [guard(7.5, 1.5)]);
    expect(coverSpot(near, near.enemies[0]!, SEEN)).toEqual({ tile: c(4, 2), peek: c(5, 2) });
    const far = mk(PILLAR, [guard(8.5, 1.5)]);
    expect(coverSpot(far, far.enemies[0]!, SEEN)).toBeUndefined();
  });

  it('never picks the lastSeen tile, a tile with another living enemy, or another enemy\'s cover tile or peek', () => {
    // lastSeen tile: (1,1) is hidden from (2.5,2.5) by the corner rule; its only neighbour that sees it is the lastSeen
    // tile (2,2) itself (SE, both orthogonals are walkable doors).
    const doors = mk(DIAGONAL_DOORS, [guard(1.5, 1.5)], { x: 1.5, y: 3.5 });
    expect(coverSpot(doors, doors.enemies[0]!, c(2, 2))).toBeUndefined();

    // Another living enemy on the cover tile: the next hidden tile 4 steps away, (3,2) (y before (4,3)), peeks N.
    const onTile = mk(PILLAR, [guard(6.5, 1.5), guard(4.5, 2.5)]);
    expect(coverSpot(onTile, onTile.enemies[0]!, SEEN)).toEqual({ tile: c(3, 2), peek: c(3, 1) });

    // Another living enemy on the peek tile: (4,2) peeks N (4,1) instead of E (5,2).
    const onPeek = mk(PILLAR, [guard(6.5, 1.5), guard(5.5, 2.5)]);
    expect(coverSpot(onPeek, onPeek.enemies[0]!, SEEN)).toEqual({ tile: c(4, 2), peek: c(4, 1) });

    // Another enemy's cover tile, and another enemy's peek, standing far away.
    const coverTile = mk(PILLAR, [guard(6.5, 1.5), guard(8.5, 5.5)]);
    coverTile.enemies[1]!.cover = { tile: c(4, 2), peek: c(5, 2) };
    expect(coverSpot(coverTile, coverTile.enemies[0]!, SEEN)).toEqual({ tile: c(3, 2), peek: c(3, 1) });
    const coverPeek = mk(PILLAR, [guard(6.5, 1.5), guard(8.5, 5.5)]);
    coverPeek.enemies[1]!.cover = { tile: c(1, 5), peek: c(5, 2) };
    expect(coverSpot(coverPeek, coverPeek.enemies[0]!, SEEN)).toEqual({ tile: c(4, 2), peek: c(4, 1) });

    // A dead enemy excludes nothing: neither its tile nor its cover.
    const dead = mk(PILLAR, [guard(6.5, 1.5), guard(4.5, 2.5)]);
    dead.enemies[1]!.cover = { tile: c(4, 2), peek: c(5, 2) };
    dead.enemies[1]!.state = 'dead';
    expect(coverSpot(dead, dead.enemies[0]!, SEEN)).toEqual({ tile: c(4, 2), peek: c(5, 2) });
  });

  it('ignores decor: a solid barrel between the tile and lastSeen is no cover', () => {
    const w = mk(OPEN, [guard(6.5, 1.5), barrel(5.5, 3.5)]);
    expect(coverSpot(w, w.enemies[0]!, SEEN)).toBeUndefined();
  });

  it('a closed door hides; the same door open does not', () => {
    const seen = { x: 6.5, y: 3.5 };
    // Closed: the whole west room is hidden and only (4,1), 4 steps away, has a peek that sees round the wall (E).
    const closed = mk(DOOR, [guard(2.5, 3.5)], { x: 8.5, y: 4.5 });
    expect(coverSpot(closed, closed.enemies[0]!, seen)).toEqual({ tile: c(4, 1), peek: c(5, 1) });
    // Open: row 3 sees through the door, so the guard's own tile is no cover and (2,2) peeks S into the doorway's line.
    const open = mk(DOOR, [guard(2.5, 3.5)], { x: 8.5, y: 4.5 });
    open.doors[0]!.open = 1;
    open.doors[0]!.state = 'open';
    expect(coverSpot(open, open.enemies[0]!, seen)).toEqual({ tile: c(2, 2), peek: c(2, 3) });
  });

  it('peek needs both orthogonal neighbours walkable for a diagonal', () => {
    // Seen from (8.5,1.5) the pillar hides (4,4) and its four neighbours; SE (5,5) and NW (3,3) see it.
    const seen = { x: 8.5, y: 1.5 };
    const free = mk(PILLAR, [guard(4.5, 4.5)]);
    expect(coverSpot(free, free.enemies[0]!, seen)).toEqual({ tile: c(4, 4), peek: c(5, 5) });
    // A barrel on (5,4) (E of the tile) rules SE out; NW is next in order.
    const oneBarrel = mk(PILLAR, [guard(4.5, 4.5), barrel(5.5, 4.5)]);
    expect(coverSpot(oneBarrel, oneBarrel.enemies[0]!, seen)).toEqual({ tile: c(4, 4), peek: c(3, 3) });
    // A second barrel on (4,3) (N of the tile) rules NW out too: (4,4) has no peek, so the cover is W (3,4), peeking N.
    const twoBarrels = mk(PILLAR, [guard(4.5, 4.5), barrel(5.5, 4.5), barrel(4.5, 3.5)]);
    expect(coverSpot(twoBarrels, twoBarrels.enemies[0]!, seen)).toEqual({ tile: c(3, 4), peek: c(3, 3) });
  });

  it('peek must be within ENEMY_ATTACK_RANGE of lastSeen', () => {
    // (3,2) and its neighbours 1 step away peek only at tiles farther than 10 from (15.5,3.5); (5,2) peeks NE (6,1).
    const w = mk(HALL, [guard(3.5, 2.5)], { x: 16.5, y: 1.5 });
    expect(coverSpot(w, w.enemies[0]!, { x: 15.5, y: 3.5 })).toEqual({ tile: c(5, 2), peek: c(6, 1) });
  });

  it('a peek exactly ENEMY_ATTACK_RANGE from lastSeen is allowed, one just beyond is not', () => {
    expect(ENEMY_ATTACK_RANGE).toBe(10);
    // The guard's own tile (5,3) is hidden behind the pillar. E and W are hidden too and S (5,4) sees it but lies
    // sqrt(104) away, so N (5,2) is the first peek: exactly 10 from (15.5,2.5).
    const at = mk(RANGE, [guard(5.5, 3.5)], { x: 16.5, y: 4.5 });
    expect(coverSpot(at, at.enemies[0]!, { x: 15.5, y: 2.5 })).toEqual({ tile: c(5, 3), peek: c(5, 2) });
    // A hair farther and N is out of range too; the first diagonal, SE (6,4), sees it 9.23 away.
    const beyond = mk(RANGE, [guard(5.5, 3.5)], { x: 16.5, y: 4.5 });
    expect(coverSpot(beyond, beyond.enemies[0]!, { x: 15.51, y: 2.5 })).toEqual({ tile: c(5, 3), peek: c(6, 4) });
  });

  it('ties go to smaller y, then x', () => {
    // From (5,4), seen from (5.5,1.5) through the gap: (4,4) and (6,4) are both hidden 1 step away; x decides.
    const gap = mk(GAP, [guard(5.5, 4.5)]);
    expect(coverSpot(gap, gap.enemies[0]!, { x: 5.5, y: 1.5 })).toEqual({ tile: c(4, 4), peek: c(5, 4) });
    // (3,2) and (4,3) are both 4 steps away when (4,2) is taken; y decides.
    const pillar = mk(PILLAR, [guard(6.5, 1.5), guard(4.5, 2.5)]);
    expect(coverSpot(pillar, pillar.enemies[0]!, SEEN)?.tile).toEqual(c(3, 2));
  });

  it('same world, same result', () => {
    const w = mk(PILLAR, [guard(6.5, 1.5)]);
    const rng = w.rng.getState();
    const hash = hashWorld(w);
    const a = coverSpot(w, w.enemies[0]!, SEEN);
    const b = coverSpot(w, w.enemies[0]!, SEEN);
    expect(b).toEqual(a);
    expect(w.rng.getState()).toBe(rng);
    expect(hashWorld(w)).toBe(hash);
  });

  it('setState keeps cover in chase, attack and pain and deletes it otherwise', () => {
    const w = mk(PILLAR, [guard(6.5, 1.5)]);
    const e = w.enemies[0]!;
    const cover = { tile: c(4, 2), peek: c(5, 2) };
    for (const s of ['chase', 'attack', 'pain'] as AiState[]) {
      e.cover = cover;
      setState(e, s);
      expect(e.cover).toBe(cover);
    }
    for (const s of ['stand', 'patrol', 'alerted', 'search', 'runToAlarm', 'return', 'investigate', 'dead'] as AiState[]) {
      e.cover = cover;
      setState(e, s);
      expect('cover' in e).toBe(false);
    }
  });
});
