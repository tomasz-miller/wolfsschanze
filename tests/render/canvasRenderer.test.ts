import { afterEach, describe, expect, it, vi } from 'vitest';
import { bakeLighting } from '../../src/render/bake';
import { CanvasRenderer } from '../../src/render/canvasRenderer';
import { DEFAULT_LOADOUT, createWorld } from '../../src/sim/world';
import { levelOf } from './helpers';

// The real bake, counted.
vi.mock('../../src/render/bake', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/render/bake')>();
  return { ...real, bakeLighting: vi.fn(real.bakeLighting) };
});
const bakeMock = vi.mocked(bakeLighting);

afterEach(() => void vi.unstubAllGlobals());

/** A canvas with the little of a 2D context the renderer uses. */
function stubCanvas() {
  const putImageData = vi.fn();
  const canvas = { width: 0, height: 0, getContext: () => ({ imageSmoothingEnabled: true, putImageData }) };
  return { canvas: canvas as unknown as HTMLCanvasElement, putImageData };
}

describe('CanvasRenderer', () => {
  it('prepare bakes the level, and its world frames do not bake it again', () => {
    vi.stubGlobal('ImageData', class {});
    const { canvas, putImageData } = stubCanvas();
    const renderer = new CanvasRenderer(canvas);
    const level = levelOf(['#####', '#...#', '#...#', '#####'], [{ x: 1.12, y: 1.5 }]);
    expect(bakeMock).not.toHaveBeenCalled();
    renderer.prepare(level);
    expect(bakeMock.mock.calls).toEqual([[level]]);
    const world = createWorld(level, 1, DEFAULT_LOADOUT);
    renderer.render(world, 0);
    renderer.render(world, 0.1);
    expect(putImageData).toHaveBeenCalledTimes(2);
    expect(bakeMock).toHaveBeenCalledTimes(1);
  });
});
