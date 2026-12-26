import type { ParsedLevel } from '../level/parse';
import { bakeLighting, type Baked } from './bake';

/**
 * The light bake of the level being drawn, made once per ParsedLevel object, so a restart reuses it. Only the last level
 * is kept: baking another one replaces it, so the levels already played do not stay in memory.
 */
export class BakeCache {
  private last: { level: ParsedLevel; baked: Baked } | null = null;
  /** The level whose bake threw in `prepare`; not tried ahead of time again. */
  private failed: ParsedLevel | null = null;

  constructor(private readonly bake: (l: ParsedLevel) => Baked = bakeLighting) {}

  /** The bake of `level`, made now if it is not the one kept. */
  get(level: ParsedLevel): Baked {
    if (this.last?.level !== level) this.last = { level, baked: this.bake(level) };
    return this.last.baked;
  }

  /**
   * Bakes `level` ahead of its first world frame. It never throws and tries a level that fails only once, so the screen
   * shown meanwhile goes on; the error then comes from `get`, on the first world frame.
   */
  prepare(level: ParsedLevel): void {
    if (level === this.failed) return;
    try {
      this.get(level);
    } catch {
      this.failed = level;
    }
  }
}
