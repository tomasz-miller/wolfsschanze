import type { Vec2 } from '../core/math';

export type Tile =
  | 'empty'
  | 'wall'
  | 'door'
  | 'brassDoor'
  | 'ironDoor'
  | 'pushwall'
  | 'elevator'
  | 'alarmSwitch';

export type WallTex =
  | 'concrete'
  | 'concreteSecret'
  | 'wood'
  | 'steel'
  | 'door'
  | 'brassDoor'
  | 'ironDoor'
  | 'elevator'
  | 'alarmSwitch';

export type Facing = 'N' | 'E' | 'S' | 'W';
export type EnemyKind = 'guard' | 'soldier' | 'dog' | 'officer';
/** The bosses. A new one also needs a row in BOSS_TRAITS (sim/bossTraits.ts) and in BOSS_UPDATE (sim/ai/bosses). */
export type BossId = 'ratzenhuber';
export type PickupKind = 'medkit' | 'ration' | 'ammo' | 'lmg' | 'hmg' | 'brassKey' | 'ironKey';
export type DecorSprite = 'table' | 'barrel' | 'locker' | 'bunk';

export type LevelObject =
  | { type: 'enemy'; kind: EnemyKind; x: number; y: number; facing: Facing; patrol?: Vec2[] }
  | {
      type: 'boss';
      id: BossId;
      x: number;
      y: number;
      facing: Facing;
      arena: { x0: number; y0: number; x1: number; y1: number };
    }
  | {
      type: 'light';
      x: number;
      y: number;
      color: 'warm' | 'red';
      mode: 'steady' | 'flicker' | 'broken';
      alarmOnly?: boolean;
    }
  | { type: 'pickup'; kind: PickupKind; x: number; y: number }
  | {
      type: 'decor';
      sprite: DecorSprite;
      x: number;
      y: number;
      solid: boolean;
      /** The direction the object's front faces; turns its view and its footprint (decorFootprint.ts). Defaults to 'S'. */
      facing?: Facing;
    };

export interface LevelSource {
  id: string;
  name: string;
  grid: string[];
  objects: LevelObject[];
  player: { x: number; y: number; facing: Facing };
}
