import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { alignRows, diffPair, maxPartHeight, type Tall } from '../src/pixeldiff.ts';

// Rows as numbers stand in for row hashes: equal numbers are identical pixel rows.
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe('alignRows', () => {
  it('finds nothing when the rows are the same', () => {
    expect(alignRows(range(0, 100), range(0, 100))).toEqual([]);
  });

  it('sees an insertion as added rows, not as everything below changing', () => {
    const before = range(0, 1000);
    const after = [...range(0, 10), 5000, 5001, 5002, ...range(10, 1000)];
    expect(alignRows(before, after)).toEqual([{ a0: 10, a1: 10, b0: 10, b1: 13 }]);
  });

  it('sees a removal as removed rows', () => {
    const before = range(0, 1000);
    const after = [...range(0, 500), ...range(520, 1000)];
    expect(alignRows(before, after)).toEqual([{ a0: 500, a1: 520, b0: 500, b1: 500 }]);
  });

  it('keeps two far-apart edits apart even when the page also got longer', () => {
    const before = range(0, 1000);
    const after = [...range(0, 100), 9000, ...range(101, 900), 9001, 9002, ...range(900, 1000)];
    expect(alignRows(before, after)).toEqual([
      { a0: 100, a1: 101, b0: 100, b1: 101 },
      { a0: 900, a1: 900, b0: 900, b1: 902 },
    ]);
  });

  it('lines up blank rows that repeat many times (not unique, so not anchors)', () => {
    // A page is mostly white rows; only the text rows are unique.
    const page = (lines: number[]) => lines.flatMap((n) => [n, n + 0.5, -1, -1, -1, -1]);
    const before = page(range(1, 200));
    const after = page([1, 2, 3, 777, ...range(4, 200)]);
    const hunks = alignRows(before, after);
    const added = hunks.reduce((s, h) => s + (h.b1 - h.b0) - (h.a1 - h.a0), 0);
    expect(added).toBe(6);
    expect(hunks.every((h) => h.b0 >= 18 && h.b1 <= 24 + 6)).toBe(true);
  });

  it('calls the whole range changed when nothing lines up', () => {
    expect(alignRows([1, 2, 3], [4, 5, 6])).toEqual([{ a0: 0, a1: 3, b0: 0, b1: 3 }]);
  });
});

describe('maxPartHeight', () => {
  it('keeps a part at or under what the model sees without downscaling', () => {
    expect(maxPartHeight(390)).toBe(1568);
    expect(maxPartHeight(1280)).toBe(898);
    expect(maxPartHeight(1280) * 1280).toBeLessThanOrEqual(1_150_000);
  });
});

// Real images: rows of distinct gray stripes, so every 10-row block hashes differently.
const dir = mkdtempSync(join(tmpdir(), 'bp-pixeldiff-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function stripes(name: string, width: number, blocks: number[], band = 4000): Promise<Tall> {
  const height = blocks.length * 10;
  const raw = Buffer.alloc(width * height * 4, 255);
  blocks.forEach((v, k) => {
    for (let y = k * 10; y < k * 10 + 10; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        // Two channels from the block value make each block unique; a white row between blocks repeats like a real page.
        if (y % 10 === 9) continue;
        raw[i] = v % 251;
        raw[i + 1] = Math.floor(v / 251) % 251;
        raw[i + 2] = (x * 7 + v) % 256;
      }
    }
  });
  mkdirSync(join(dir, name), { recursive: true });
  const bands: string[] = [];
  for (let y = 0, k = 0; y < height; y += band, k++) {
    const h = Math.min(band, height - y);
    const file = join(dir, name, `${k}.png`);
    await sharp(raw.subarray(y * width * 4, (y + h) * width * 4), { raw: { width, height: h, channels: 4 } }).png().toFile(file);
    bands.push(file);
  }
  return { bands, width, height };
}

describe('diffPair', () => {
  it('cuts one small part for an insertion near the top of a tall page and reports the shift', async () => {
    const before = await stripes('ins-b', 100, range(0, 1500));
    const after = await stripes('ins-a', 100, [...range(0, 5), 9000, 9001, ...range(5, 1500)]);
    const d = await diffPair(before, after, join(dir, 'ins'), 4000);
    expect(d.parts).toHaveLength(1);
    expect(d.parts[0].kind).toBe('added');
    expect(d.parts[0].bottom - d.parts[0].top).toBeLessThan(400);
    expect(d.shift).toBe(20);
    expect(d.overflow).toBeNull();
  });

  it('finds a change at the very bottom of a page taller than one band', async () => {
    const blocks = range(0, 1500);
    const before = await stripes('bot-b', 100, blocks, 4000);
    const after = await stripes('bot-a', 100, [...blocks.slice(0, -1), 99999], 4000);
    const d = await diffPair(before, after, join(dir, 'bot'), 4000);
    expect(d.parts).toHaveLength(1);
    expect(d.parts[0].bottom).toBe(15000);
    expect(d.parts[0].top).toBeGreaterThan(14000);
  });

  it('keeps two far-apart edits on a blank page as two parts, even when no rows line up', async () => {
    // Every block the same before, so no row or run is unique and nothing anchors the alignment.
    const blank = Array<number>(1500).fill(0);
    const edited = blank.map((v, k) => (k === 50 || k === 1400 ? 7 : v));
    const d = await diffPair(await stripes('blank-b', 100, blank), await stripes('blank-a', 100, edited), join(dir, 'blank'), 4000);
    expect(d.parts).toHaveLength(2);
    expect(d.parts[0].bottom).toBeLessThan(1000);
    expect(d.parts[1].top).toBeGreaterThan(13000);
  });

  it('lists the parts over the limit instead of dropping them', async () => {
    const blocks = range(0, 1500);
    const changed = blocks.map((v, k) => (k % 100 === 50 ? v + 100000 : v));
    const d = await diffPair(await stripes('many-b', 100, blocks), await stripes('many-a', 100, changed), join(dir, 'many'), 4000, 8);
    expect(d.parts).toHaveLength(8);
    expect(d.overflow?.count).toBe(7);
  });
});
