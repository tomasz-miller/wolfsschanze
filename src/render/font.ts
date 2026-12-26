import type { Framebuffer } from './framebuffer';

/** Glyph cell: 5 px wide, 7 px from cap height to baseline; g j p q y and the comma hang one row below it (GLYPH_H + 1 rows). */
export const GLYPH_W = 5;
export const GLYPH_H = 7;
/** Horizontal step per character: the glyph plus 1 px letter spacing. */
export const GLYPH_ADVANCE = GLYPH_W + 1;

/**
 * Printable ASCII 33..126 in order. Each glyph is two hex digits per row, top row first; bit 0x10 is the leftmost
 * column. Seven rows, an eighth for descenders. Space and any other character draw nothing.
 */
const DATA = [
  '04040404040004', '0a0a0000000000', '0a0a1f0a1f0a0a', '040f140e051e04', // ! " # $
  '18190204081303', '0c12140815120d', '04040800000000', '02040808080402', // % & ' (
  '08040202020408', '0004150e150400', '0004041f040400', '00000000000c0408', // ) * + ,
  '0000000e000000', '00000000000c0c', '00010204081000', '0e11111111110e', // - . / 0
  '040c040404040e', '0e11010204081f', '1f02040201110e', '02060a121f0202', // 1 2 3 4
  '1f101e0101110e', '0608101e11110e', '1f010204080808', '0e11110e11110e', // 5 6 7 8
  '0e11110f01020c', '000c0c000c0c00', '000c0c000c0408', '02040810080402', // 9 : ; <
  '00001f001f0000', '08040201020408', '0e110102040004', '0e11010d15150e', // = > ? @
  '0e1111111f1111', '1e11111e11111e', '0e11101010110e', '1c12111111121c', // A B C D
  '1f10101e10101f', '1f10101e101010', '0e11101711110f', '1111111f111111', // E F G H
  '0e04040404040e', '0702020202120c', '11121418141211', '1010101010101f', // I J K L
  '111b1515111111', '11111915131111', '0e11111111110e', '1e11111e101010', // M N O P
  '0e11111115120d', '1e11111e141211', '0f10100e01011e', '1f040404040404', // Q R S T
  '1111111111110e', '11111111110a04', '1111111515150a', '11110a040a1111', // U V W X
  '1111110a040404', '1f01020408101f', '0e08080808080e', '00100804020100', // Y Z [ \
  '0e02020202020e', '040a1100000000', '0000000000001f', '08040200000000', // ] ^ _ `
  '00000e010f110f', '1010161911111e', '00000e1010110e', '01010d1311110f', // a b c d
  '00000e111f100e', '0609081c080808', '00000f11110f010e', '10101619111111', // e f g h
  '04000c0404040e', '020006020202120c', '10101214181412', '0c04040404040e', // i j k l
  '00001a15151111', '00001619111111', '00000e1111110e', '00001e11111e1010', // m n o p
  '00000f11110f0101', '00001619101010', '00000f100e011e', '08081c08080906', // q r s t
  '0000111111130d', '00001111110a04', '0000111115150a', '0000110a040a11', // u v w x
  '00001111110f010e', '00001f0204081f', '02040408040402', '04040404040404', // y z { |
  '08040402040408', '00000815020000', // } ~
];

/** Row bit masks per character code (index = code - 33). */
const GLYPHS: readonly (readonly number[])[] = DATA.map((s) => {
  const rows: number[] = [];
  for (let i = 0; i < s.length; i += 2) rows.push(parseInt(s.slice(i, i + 2), 16));
  return rows;
});

/**
 * Glyphs outside ASCII, by character code, in the same row format. Only the two the texts need: "ą" (the hero, Dąb) is
 * the "a" with an ogonek in the descender row, "ó" (the Janów Forests) the "o" with an acute in the two rows above it.
 */
const EXTRA: Readonly<Record<number, readonly number[]>> = {
  0x105: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f, 0x02],
  0xf3: [0x02, 0x04, 0x0e, 0x11, 0x11, 0x11, 0x0e],
};

/** Width in pixels of `s` drawn at `scale`: the advance of every character less the trailing letter space. */
export function textWidth(s: string, scale = 1): number {
  return s.length === 0 ? 0 : (s.length * GLYPH_ADVANCE - 1) * scale;
}

/**
 * Draws `s` with its top-left at (x, y) straight into the packed `fb.out`, after postProcess: every set glyph pixel
 * becomes a `scale` x `scale` block of `abgr`, or `abgr` blended at `alpha` over what is there. Clipped to the
 * framebuffer; unknown characters leave a blank advance (outside ASCII only "ą" and "ó" have a glyph).
 */
export function drawText(
  fb: Framebuffer,
  x: number,
  y: number,
  s: string,
  abgr: number,
  scale = 1,
  alpha = 1,
): void {
  const { w, h, out } = fb;
  const k = 1 - alpha;
  const r = (abgr & 255) * alpha;
  const g = ((abgr >>> 8) & 255) * alpha;
  const b = ((abgr >>> 16) & 255) * alpha;
  for (let n = 0; n < s.length; n++) {
    const code = s.charCodeAt(n);
    const rows = GLYPHS[code - 33] ?? EXTRA[code];
    if (!rows) continue;
    const gx = x + n * GLYPH_ADVANCE * scale;
    for (let row = 0; row < rows.length; row++) {
      const bits = rows[row]!;
      for (let col = 0; col < GLYPH_W; col++) {
        if (!(bits & (0x10 >> col))) continue;
        for (let sy = 0; sy < scale; sy++) {
          const py = y + row * scale + sy;
          if (py < 0 || py >= h) continue;
          for (let sx = 0; sx < scale; sx++) {
            const px = gx + col * scale + sx;
            if (px < 0 || px >= w) continue;
            const i = py * w + px;
            if (alpha >= 1) {
              out[i] = abgr >>> 0;
              continue;
            }
            const v = out[i]!;
            const nr = Math.round((v & 255) * k + r);
            const ng = Math.round(((v >>> 8) & 255) * k + g);
            const nb = Math.round(((v >>> 16) & 255) * k + b);
            out[i] = (0xff000000 | (nb << 16) | (ng << 8) | nr) >>> 0;
          }
        }
      }
    }
  }
}
