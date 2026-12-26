import { cos, sin } from '../core/trig';
import { switchAlarmOff } from './alarm';
import { USE_RANGE } from './tuning';
import { doorAt, openDoor } from './doors';
import { noticeDoor } from './noise';
import { isTileFreeForPushwall } from './pushwalls';
import type { World } from './types';

/** First non-empty tile the ray from the player centre enters within USE_RANGE (start tile excluded). */
function findTarget(world: World): { x: number; y: number } | undefined {
  const { pos, angle } = world.player;
  const dx = cos(angle);
  const dy = sin(angle);
  let tx = Math.floor(pos.x);
  let ty = Math.floor(pos.y);
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const deltaX = dx === 0 ? Infinity : Math.abs(1 / dx);
  const deltaY = dy === 0 ? Infinity : Math.abs(1 / dy);
  let tMaxX = dx === 0 ? Infinity : ((dx > 0 ? tx + 1 - pos.x : pos.x - tx) * deltaX);
  let tMaxY = dy === 0 ? Infinity : ((dy > 0 ? ty + 1 - pos.y : pos.y - ty) * deltaY);
  for (;;) {
    let dist: number;
    if (tMaxX < tMaxY) {
      dist = tMaxX;
      tx += stepX;
      tMaxX += deltaX;
    } else {
      dist = tMaxY;
      ty += stepY;
      tMaxY += deltaY;
    }
    if (dist > USE_RANGE) return undefined;
    if (world.grid.tile(tx, ty) !== 'empty') return { x: tx, y: ty };
  }
}

/**
 * Handles the `use` command: opens doors (a closed one is noticed, see noticeDoor), pushes secret walls, switches the
 * alarm off (see switchAlarmOff), calls the elevator. Only while playing. The elevator is locked (one `exitLocked`)
 * while a boss is alive (R16f).
 */
export function tryUse(world: World): void {
  // A player killed earlier this tick (by an enemy) can no longer use anything, the elevator included.
  if (world.status !== 'playing') return;
  const target = findTarget(world);
  if (!target) return;
  const { x, y } = target;
  const tile = world.grid.tile(x, y);

  if (tile === 'door' || tile === 'brassDoor' || tile === 'ironDoor') {
    const d = doorAt(world, x, y);
    if (!d) return;
    if (d.state === 'closed' && d.lock !== 'none' && !world.player.keys[d.lock]) {
      world.events.push({ t: 'locked', key: d.lock });
      return;
    }
    // Only a door the player starts opening from closed is noticed (AI stage A Task 4); reopening a closing door or
    // holding an open one is not.
    const wasClosed = d.state === 'closed';
    openDoor(world, d);
    if (wasClosed) noticeDoor(world, d);
    return;
  }

  if (tile === 'pushwall') {
    const pw = world.pushwalls.find((p) => p.x === x && p.y === y && !p.active && !p.done);
    if (!pw) return;
    const vx = x + 0.5 - world.player.pos.x;
    const vy = y + 0.5 - world.player.pos.y;
    const dir = Math.abs(vx) >= Math.abs(vy) ? { x: Math.sign(vx), y: 0 } : { x: 0, y: Math.sign(vy) };
    if (!isTileFreeForPushwall(world, x + dir.x, y + dir.y)) return;
    pw.dir = dir;
    pw.active = true;
    world.grid.setTile(x, y, 'empty');
    world.stats.secrets++;
    world.events.push({ t: 'pushwall', x, y });
    return;
  }

  if (tile === 'alarmSwitch') {
    switchAlarmOff(world);
    return;
  }

  if (tile === 'elevator') {
    if (world.enemies.some((e) => e.kind === 'boss' && e.state !== 'dead')) {
      world.events.push({ t: 'exitLocked' });
      return;
    }
    world.status = 'complete';
    world.events.push({ t: 'levelComplete' });
  }
}
