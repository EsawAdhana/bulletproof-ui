// Compares the before and after screenshots of one page and cuts out what changed.
//
// Inserting a line near the top of a page pushes everything below it down. A plain
// pixel diff calls the whole rest of the page changed, and the old code then cropped
// the first 2,400px of it and silently dropped the rest. Instead, rows are lined up
// first (patience diff on row hashes, the way git lines up text), so content that
// only moved is not a change. What is left is cut into parts small enough for the
// judge to see at full resolution, and every part is either judged or listed as not
// checked.
import pixelmatch from 'pixelmatch';
import sharp from 'sharp';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A banded screenshot: PNG files top to bottom, each BAND rows except the last. */
export interface Tall {
  bands: string[];
  width: number;
  height: number;
}

/** A row range that differs: before rows [a0, a1) became after rows [b0, b1). */
export interface Hunk {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

export interface Part {
  /** before crop with the changes outlined, or a strip marking where content was added. */
  before: string;
  after: string;
  /** before | after, for people (the review page). */
  side: string;
  /** Rows of the after page this part shows. */
  top: number;
  bottom: number;
  /** Rows of the before page this part shows. */
  beforeTop: number;
  beforeBottom: number;
  kind: 'changed' | 'added' | 'removed';
}

export interface PairDiff {
  /** Share of the after page's rows that changed, 0 to 1. */
  ratio: number;
  hunks: Hunk[];
  parts: Part[];
  /** Changed parts that were cut because the page had more than maxParts of them. */
  overflow: { count: number; fromRow: number } | null;
  /** How far content below the last change moved, in pixels (positive: down). 0 when nothing moved. */
  shift: number;
}

const PAD = 80;
/** Join hunks closer than this into one part. */
const JOIN_GAP = 240;

/** Tallest part image that the model sees without downscaling: about 1.15 megapixels and 1568px on the long side. */
export function maxPartHeight(width: number): number {
  return Math.max(200, Math.min(1568, Math.floor(1_150_000 / width)));
}

/** Rows [y0, y1) of a banded screenshot as raw RGBA, padded with white to `width`. */
export async function readRows(img: Tall, width: number, y0: number, y1: number, band: number): Promise<Buffer> {
  const out = Buffer.alloc(Math.max(0, y1 - y0) * width * 4, 0xff);
  for (let i = Math.floor(y0 / band); i < img.bands.length && i * band < y1; i++) {
    const top = i * band;
    const from = Math.max(y0, top);
    const meta = await sharp(img.bands[i]).metadata();
    const to = Math.min(y1, top + meta.height!);
    if (to <= from) continue;
    const w = Math.min(meta.width!, width);
    const raw = await sharp(img.bands[i]).ensureAlpha().extract({ left: 0, top: from - top, width: w, height: to - from }).raw().toBuffer();
    for (let r = 0; r < to - from; r++) raw.copy(out, ((from - y0 + r) * width) * 4, r * w * 4, (r + 1) * w * 4);
  }
  return out;
}

/** One 53-bit hash per row, read band by band so a 90,000px page never sits in memory whole. */
export async function rowHashes(img: Tall, width: number, band: number): Promise<number[]> {
  const out: number[] = [];
  for (let y = 0; y < img.height; y += band) {
    const rows = await readRows(img, width, y, Math.min(img.height, y + band), band);
    const words = new Uint32Array(rows.buffer, rows.byteOffset, rows.length / 4);
    for (let r = 0; r * width < words.length; r++) {
      let h1 = 0x811c9dc5;
      let h2 = 0x01000193;
      for (let i = r * width, end = i + width; i < end; i++) {
        const v = words[i];
        h1 = Math.imul(h1 ^ v, 16777619);
        h2 = Math.imul(h2 ^ (v >>> 7), 2246822519);
      }
      out.push((h1 >>> 0) * 2097152 + (h2 >>> 11));
    }
  }
  return out;
}

/**
 * Lines up two pages' rows and returns the row ranges that do not line up.
 *
 * A run of identical rows (a solid card, a blank gap) becomes one token, so a block
 * that repeats its row many times can still anchor the alignment; without this a page
 * of solid blocks has no unique rows and every change on it merges into one hunk.
 * A run that only got longer or shorter counts as just the extra rows.
 */
export function alignRows(a: number[], b: number[]): Hunk[] {
  const ra = runs(a);
  const rb = runs(b);
  const out: Hunk[] = [];
  for (const h of alignTokens(ra.keys, rb.keys)) {
    let [a0, a1, b0, b1] = [ra.start[h.a0], ra.start[h.a1], rb.start[h.b0], rb.start[h.b1]];
    // Runs at a hunk's edges may only differ in length (the blank gap above a new
    // line is shorter than the one it replaced), so trim matching rows one by one.
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) a0++, b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) a1--, b1--;
    if (a0 < a1 || b0 < b1) out.push({ a0, a1, b0, b1 });
  }
  return mergeTouching(out);
}

/** Runs of equal rows as tokens ("hash:length"), with each token's first row; start has one extra entry, the row count. */
function runs(rows: number[]): { keys: string[]; start: number[] } {
  const keys: string[] = [];
  const start: number[] = [];
  for (let i = 0; i < rows.length; ) {
    let j = i + 1;
    while (j < rows.length && rows[j] === rows[i]) j++;
    keys.push(`${rows[i]}:${j - i}`);
    start.push(i);
    i = j;
  }
  start.push(rows.length);
  return { keys, start };
}

/**
 * Patience diff: tokens that appear exactly once on each side anchor the alignment,
 * the longest increasing run of anchors is kept, and the gaps between them are diffed
 * again the same way.
 */
function alignTokens<T>(a: T[], b: T[]): Hunk[] {
  const hunks: Hunk[] = [];
  const walk = (a0: number, a1: number, b0: number, b1: number, depth: number) => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) a0++, b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) a1--, b1--;
    if (a0 === a1 && b0 === b1) return;
    if (a0 === a1 || b0 === b1 || depth > 8) return void hunks.push({ a0, a1, b0, b1 });
    const count = new Map<T, [number, number, number]>(); // token -> [count in a, count in b, index in a]
    for (let i = a0; i < a1; i++) {
      const c = count.get(a[i]) ?? [0, 0, i];
      c[0]++;
      count.set(a[i], c);
    }
    const pairs: [number, number][] = [];
    for (let j = b0; j < b1; j++) {
      const c = count.get(b[j]);
      if (c) c[1]++;
    }
    for (let j = b0; j < b1; j++) {
      const c = count.get(b[j]);
      if (c && c[0] === 1 && c[1] === 1) pairs.push([c[2], j]);
    }
    const chain = longestIncreasing(pairs.sort((p, q) => p[0] - q[0]));
    if (!chain.length) return void hunks.push({ a0, a1, b0, b1 });
    let pa = a0;
    let pb = b0;
    for (const [i, j] of chain) {
      walk(pa, i, pb, j, depth + 1);
      pa = i + 1;
      pb = j + 1;
    }
    walk(pa, a1, pb, b1, depth + 1);
  };
  walk(0, a.length, 0, b.length, 0);
  return mergeTouching(hunks.sort((p, q) => p.b0 - q.b0 || p.a0 - q.a0));
}

/** Longest chain of pairs increasing in both coordinates (patience sorting), pairs already sorted by the first. */
function longestIncreasing(pairs: [number, number][]): [number, number][] {
  const tails: number[] = [];
  const prev = new Array<number>(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < pairs[k][1]) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const out: [number, number][] = [];
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) out.push(pairs[k]);
  return out.reverse();
}

function mergeTouching(hunks: Hunk[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of hunks) {
    const last = out[out.length - 1];
    if (last && h.a0 <= last.a1 && h.b0 <= last.b1) {
      last.a1 = Math.max(last.a1, h.a1);
      last.b1 = Math.max(last.b1, h.b1);
    } else out.push({ ...h });
  }
  return out;
}

const DIFF_COLOR: [number, number, number] = [255, 0, 0];

/** Changed boxes inside two same-size row blocks, or [] when the difference is only anti-aliasing noise. */
function changedBoxes(before: Buffer, after: Buffer, width: number, height: number): Box[] {
  const out = Buffer.alloc(width * height * 4);
  const n = pixelmatch(before, after, out, width, height, { threshold: 0.1, includeAA: false, diffColor: DIFF_COLOR, diffColorAlt: DIFF_COLOR, aaColor: [255, 255, 0] });
  return n ? regionsFrom(out, width, height) : [];
}

export async function diffPair(beforeImg: Tall, afterImg: Tall, outBase: string, band: number, maxParts = 8): Promise<PairDiff> {
  const width = Math.max(beforeImg.width, afterImg.width);
  const [ha, hb] = await Promise.all([rowHashes(beforeImg, width, band), rowHashes(afterImg, width, band)]);
  const all = alignRows(ha, hb);
  // Content below a change often moves by a fraction of a pixel (one 22.5px line), so
  // some gaps round down and others up: a run of identical rows one row longer or
  // shorter. Nobody can see that, and without this every gap below is a change.
  const roundingOnly = (h: Hunk) =>
    (h.a0 === h.a1 && h.b1 - h.b0 === 1 && (hb[h.b0] === hb[h.b0 - 1] || hb[h.b0] === hb[h.b1])) ||
    (h.b0 === h.b1 && h.a1 - h.a0 === 1 && (ha[h.a0] === ha[h.a0 - 1] || ha[h.a0] === ha[h.a1]));
  const raw = all.filter((h) => !roundingOnly(h));

  // Same-height hunks may differ only by anti-aliasing; pixelmatch decides, and finds the boxes.
  type Marked = Hunk & { boxesA: Box[]; boxesB: Box[]; kind: Part['kind'] };
  const marked: Marked[] = [];
  for (const h of raw) {
    const ra = h.a1 - h.a0;
    const rb = h.b1 - h.b0;
    if (ra === rb) {
      const boxes: Box[] = [];
      for (let y = 0; y < ra; y += band) {
        const hgt = Math.min(band, ra - y);
        const [ba, bb] = await Promise.all([readRows(beforeImg, width, h.a0 + y, h.a0 + y + hgt, band), readRows(afterImg, width, h.b0 + y, h.b0 + y + hgt, band)]);
        for (const bx of changedBoxes(ba, bb, width, hgt)) boxes.push({ ...bx, y: bx.y + y });
      }
      // Tighten the hunk to the rows that really changed, one hunk per cluster of
      // boxes, so two edits far apart are not shown as everything between them.
      boxes.sort((p, q) => p.y - q.y);
      for (let i = 0; i < boxes.length; ) {
        const top = boxes[i].y;
        let bottom = top + boxes[i].h;
        let j = i + 1;
        while (j < boxes.length && boxes[j].y - bottom < JOIN_GAP) bottom = Math.max(bottom, boxes[j].y + boxes[j++].h);
        const cluster = boxes.slice(i, j).map((x) => ({ ...x, y: x.y - top }));
        marked.push({ a0: h.a0 + top, a1: h.a0 + bottom, b0: h.b0 + top, b1: h.b0 + bottom, kind: 'changed', boxesA: cluster, boxesB: cluster });
        i = j;
      }
    } else {
      const kind = ra === 0 ? 'added' : rb === 0 ? 'removed' : 'changed';
      marked.push({ ...h, kind, boxesA: ra ? [{ x: 0, y: 0, w: width, h: ra }] : [], boxesB: rb ? [{ x: 0, y: 0, w: width, h: rb }] : [] });
    }
  }

  const changedRows = marked.reduce((n, h) => n + Math.max(h.b1 - h.b0, h.a1 - h.a0), 0);
  const ratio = afterImg.height ? Math.min(1, changedRows / Math.max(afterImg.height, beforeImg.height)) : 0;
  const lastDone = all[all.length - 1];
  const shift = lastDone ? lastDone.b1 - lastDone.a1 : 0;
  if (!marked.length) return { ratio: 0, hunks: [], parts: [], overflow: null, shift: 0 };

  // Group nearby hunks, then cut each group into windows no taller than the model sees at full size.
  const maxH = maxPartHeight(width);
  const windows: { a0: number; a1: number; b0: number; b1: number; hunks: Marked[] }[] = [];
  for (const h of marked) {
    const last = windows[windows.length - 1];
    if (last && h.b0 - last.b1 < JOIN_GAP && Math.max(h.b1, last.b1) - last.b0 + 2 * PAD <= maxH) {
      last.a1 = Math.max(last.a1, h.a1);
      last.b1 = Math.max(last.b1, h.b1);
      last.hunks.push(h);
      continue;
    }
    // A hunk taller than one window is shown as consecutive windows.
    const tall = Math.max(h.b1 - h.b0, h.a1 - h.a0);
    const step = maxH - 2 * PAD;
    for (let off = 0; off < Math.max(1, tall); off += step) {
      const sub: Marked = {
        ...h,
        a0: Math.min(h.a1, h.a0 + off),
        a1: Math.min(h.a1, h.a0 + off + step),
        b0: Math.min(h.b1, h.b0 + off),
        b1: Math.min(h.b1, h.b0 + off + step),
        boxesA: clipBoxes(h.boxesA, off, step),
        boxesB: clipBoxes(h.boxesB, off, step),
      };
      windows.push({ a0: sub.a0, a1: sub.a1, b0: sub.b0, b1: sub.b1, hunks: [sub] });
    }
  }

  const shown = windows.slice(0, maxParts);
  const parts: Part[] = [];
  for (let k = 0; k < shown.length; k++) {
    const w = shown[k];
    const bTop = Math.max(0, w.b0 - PAD);
    const bBot = Math.min(afterImg.height, Math.max(w.b1, w.b0 + 1) + PAD);
    const aTop = Math.max(0, w.a0 - PAD);
    const aBot = Math.min(beforeImg.height, Math.max(w.a1, w.a0 + 1) + PAD);
    const boxesB = w.hunks.flatMap((h) => h.boxesB.map((x) => ({ ...x, y: x.y + h.b0 - bTop })));
    const boxesA = w.hunks.flatMap((h) => h.boxesA.map((x) => ({ ...x, y: x.y + h.a0 - aTop })));
    // Where content was added, the before side gets a line at the spot it went in.
    const marksA = w.hunks.filter((h) => h.a1 === h.a0).map((h) => h.a0 - aTop);
    const marksB = w.hunks.filter((h) => h.b1 === h.b0).map((h) => h.b0 - bTop);
    const [before, after] = await Promise.all([
      cropWithBoxes(beforeImg, width, aTop, aBot, boxesA, marksA, `${outBase}.${k + 1}.before.png`, band),
      cropWithBoxes(afterImg, width, bTop, bBot, boxesB, marksB, `${outBase}.${k + 1}.after.png`, band),
    ]);
    const side = `${outBase}.${k + 1}.side.png`;
    await sideBySide(before, after, side);
    const kinds = new Set(w.hunks.map((h) => h.kind));
    parts.push({ before, after, side, top: bTop, bottom: bBot, beforeTop: aTop, beforeBottom: aBot, kind: kinds.size === 1 ? [...kinds][0] : 'changed' });
  }
  const overflow = windows.length > maxParts ? { count: windows.length - maxParts, fromRow: windows[maxParts].b0 } : null;
  return { ratio, hunks: marked.map(({ a0, a1, b0, b1 }) => ({ a0, a1, b0, b1 })), parts, overflow, shift };
}

/**
 * A page with no before (new in this change, or broken before it): the whole page is
 * new content, cut into parts the model sees at full size. BEFORE is a blank strip.
 */
export async function newPageParts(afterImg: Tall, outBase: string, band: number, maxParts = 8): Promise<PairDiff> {
  const { width, height } = afterImg;
  if (!height) return { ratio: 0, hunks: [], parts: [], overflow: null, shift: 0 };
  const step = maxPartHeight(width);
  const blank = `${outBase}.blank.png`;
  await sharp({ create: { width, height: 16, channels: 4, background: { r: 224, g: 224, b: 224, alpha: 1 } } }).png().toFile(blank);
  const parts: Part[] = [];
  const windows = Math.ceil(height / step);
  for (let k = 0; k < Math.min(windows, maxParts); k++) {
    const top = k * step;
    const bottom = Math.min(height, top + step);
    const after = await cropWithBoxes(afterImg, width, top, bottom, [], [], `${outBase}.${k + 1}.after.png`, band);
    const side = `${outBase}.${k + 1}.side.png`;
    await sideBySide(blank, after, side);
    parts.push({ before: blank, after, side, top, bottom, beforeTop: 0, beforeBottom: 0, kind: 'added' });
  }
  const overflow = windows > maxParts ? { count: windows - maxParts, fromRow: maxParts * step } : null;
  return { ratio: 1, hunks: [{ a0: 0, a1: 0, b0: 0, b1: height }], parts, overflow, shift: 0 };
}

function clipBoxes(boxes: Box[], off: number, step: number): Box[] {
  return boxes
    .map((b) => ({ ...b, y: Math.max(b.y, off) - off, h: Math.min(b.y + b.h, off + step) - Math.max(b.y, off) }))
    .filter((b) => b.h > 0);
}

async function cropWithBoxes(img: Tall, width: number, top: number, bottom: number, boxes: Box[], marks: number[], file: string, band: number): Promise<string> {
  const h = Math.max(1, bottom - top);
  const raw = await readRows(img, width, top, top + h, band);
  const rects = boxes.map((b) => `<rect x="${b.x + 1.5}" y="${b.y + 1.5}" width="${Math.max(1, b.w - 3)}" height="${Math.max(1, b.h - 3)}" fill="none" stroke="#ff2d55" stroke-width="3"/>`);
  const lines = marks.map((y) => `<line x1="0" x2="${width}" y1="${y}" y2="${y}" stroke="#ff2d55" stroke-width="4" stroke-dasharray="12 6"/>`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}">${rects.join('')}${lines.join('')}</svg>`;
  await sharp(raw, { raw: { width, height: h, channels: 4 } })
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toFile(file);
  return file;
}

async function sideBySide(beforeFile: string, afterFile: string, out: string): Promise<void> {
  const [bm, am] = await Promise.all([sharp(beforeFile).metadata(), sharp(afterFile).metadata()]);
  const gap = 16;
  await sharp({ create: { width: bm.width! + am.width! + gap, height: Math.max(bm.height!, am.height!), channels: 4, background: { r: 128, g: 128, b: 128, alpha: 1 } } })
    .composite([
      { input: beforeFile, left: 0, top: 0 },
      { input: afterFile, left: bm.width! + gap, top: 0 },
    ])
    .png()
    .toFile(out);
}

/** Groups changed pixels into boxes: mark changed grid cells, then join touching cells. */
const CELL = 24;
export function regionsFrom(diff: Buffer, width: number, height: number): Box[] {
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const hot = new Uint8Array(cols * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      // Counted differences are painted pure red; anti-aliasing is yellow and the rest faded gray.
      if (diff[i] === 255 && diff[i + 1] === 0 && diff[i + 2] === 0) hot[Math.floor(y / CELL) * cols + Math.floor(x / CELL)] = 1;
    }
  }
  const seen = new Uint8Array(cols * rows);
  const boxes: Box[] = [];
  for (let start = 0; start < hot.length; start++) {
    if (!hot[start] || seen[start]) continue;
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % cols, cy = Math.floor(c / cols);
      minX = Math.min(minX, cx); maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const n = ny * cols + nx;
          if (hot[n] && !seen[n]) {
            seen[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    boxes.push({
      x: minX * CELL,
      y: minY * CELL,
      w: Math.min(width, (maxX + 1) * CELL) - minX * CELL,
      h: Math.min(height, (maxY + 1) * CELL) - minY * CELL,
    });
  }
  return boxes.sort((p, q) => p.y - q.y || p.x - q.x);
}
