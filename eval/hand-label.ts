// Checks the eval's labels by hand: a fixed random sample of findings, shown one
// at a time without which judge wrote it or how it was labeled, then how often the
// hand labels agree with labels.json.
//
//   node eval/hand-label.ts serve [--dir eval/results/<name>] [--n 20] [--port 8455]
//   node eval/hand-label.ts score [--dir ...] [--n 20]
//
// Hand labels go to labels-human.json in the same shape as labels.json.
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const EVAL = join(fileURLToPath(import.meta.url), '..');
type Label = { label: 'real' | 'false' | 'unsure'; why: string };
type Finding = { id: string; problem: string; fix?: string };
type Item = { key: string; request: string; diff: string | null; wholePage: string | null; changedParts: string[]; findings: Finding[] };
type Pick = { item: Item; finding: Finding };

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { dir: { type: 'string', default: join(EVAL, 'results', '2026-11-30') }, n: { type: 'string', default: '20' }, port: { type: 'string', default: '8455' } },
});
const dir = resolve(values.dir);
const n = Number(values.n);
const items: Item[] = JSON.parse(readFileSync(join(dir, 'labeling.json'), 'utf8'));
const given: Record<string, Label> = JSON.parse(readFileSync(join(dir, 'labels.json'), 'utf8'));
const outPath = join(dir, 'labels-human.json');
const readHuman = (): Record<string, Label> => (existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : {});

/** Small seeded generator, so the sample is the same on every run. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** n findings with the same share of "real" and "false" labels as the whole set, in a shuffled order. */
function sample(): Pick[] {
  const rand = seeded(146);
  const shuffle = <T>(list: T[]): T[] => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const all = items.flatMap((item) => item.findings.map((finding) => ({ item, finding })));
  const real = shuffle(all.filter((p) => given[p.finding.id]?.label === 'real'));
  const falses = shuffle(all.filter((p) => given[p.finding.id]?.label === 'false'));
  const nReal = Math.round((n * real.length) / (real.length + falses.length));
  return shuffle([...real.slice(0, nReal), ...falses.slice(0, n - nReal)]);
}

const picks = sample();

if (positionals[0] === 'score') score();
else serve();

function score() {
  const human = readHuman();
  const done = picks.filter((p) => human[p.finding.id]);
  if (done.length < picks.length) console.log(`${picks.length - done.length} of ${picks.length} findings are not labeled yet.`);
  const agree = done.filter((p) => human[p.finding.id].label === given[p.finding.id].label);
  console.log(`Hand labels agree with labels.json on ${agree.length} of ${done.length} findings.`);
  for (const want of ['real', 'false'] as const) {
    const these = done.filter((p) => given[p.finding.id].label === want);
    const same = these.filter((p) => human[p.finding.id].label === want);
    console.log(`  labeled ${want} in labels.json: ${same.length} of ${these.length} also ${want} by hand`);
  }
  for (const p of done.filter((q) => !agree.includes(q))) {
    const h = human[p.finding.id];
    console.log(`\n${p.finding.id} (${p.item.key}): labels.json ${given[p.finding.id].label}, by hand ${h.label}`);
    console.log(`  finding: ${p.finding.problem}`);
    if (h.why) console.log(`  why: ${h.why}`);
  }
}

function serve() {
  const allowed = (path: string | null): path is string => typeof path === 'string' && resolve(path).startsWith(EVAL + sep) && existsSync(path);
  const data = () => ({
    labels: readHuman(),
    picks: picks.map(({ item, finding }) => ({
      id: finding.id,
      request: item.request,
      problem: finding.problem,
      fix: finding.fix ?? '',
      diff: allowed(item.diff) ? readFileSync(item.diff, 'utf8').slice(0, 30000) : '',
      parts: item.changedParts.filter(allowed),
      wholePage: allowed(item.wholePage) ? item.wholePage : '',
    })),
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/data') return send(res, 200, 'application/json', JSON.stringify(data()));
    if (url.pathname === '/img') {
      const path = url.searchParams.get('p') ?? '';
      if (!allowed(path) || extname(path) !== '.png') return send(res, 404, 'text/plain', 'not found');
      return send(res, 200, 'image/png', readFileSync(path));
    }
    if (url.pathname === '/label' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { id, label, why } = JSON.parse(body) as { id: string } & Label;
        if (!picks.some((p) => p.finding.id === id) || !['real', 'false', 'unsure'].includes(label)) return send(res, 400, 'text/plain', 'bad label');
        const human = readHuman();
        human[id] = { label, why: why ?? '' };
        writeFileSync(outPath, JSON.stringify(human, null, 2) + '\n');
        send(res, 200, 'application/json', '{"ok":true}');
      });
      return;
    }
    if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', PAGE);
    send(res, 404, 'text/plain', 'not found');
  });
  server.listen(Number(values.port), '127.0.0.1', () => console.log(`Label ${picks.length} findings at http://127.0.0.1:${values.port}/ (saves to ${outPath})`));
}

function send(res: import('node:http').ServerResponse, status: number, type: string, body: string | Buffer) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Label judge findings</title>
<style>
body { font: 15px/1.5 -apple-system, BlinkMacSystemFont, sans-serif; margin: 0; color: #111; background: #fafafa; }
header { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #ddd; padding: 12px 24px; display: flex; gap: 16px; align-items: center; z-index: 1; }
header .count { font-weight: 600; }
header .rule { color: #555; font-size: 13px; flex: 1; }
main { max-width: 1100px; margin: 0 auto; padding: 20px 24px 80px; }
.card { background: #fff; border: 1px solid #ddd; border-radius: 8px; padding: 16px 20px; margin-bottom: 16px; }
.label { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #666; margin: 0 0 4px; }
.problem { font-size: 17px; }
.buttons { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.buttons button { font: 600 14px -apple-system, sans-serif; padding: 8px 16px; border: 1px solid #bbb; border-radius: 6px; background: #fff; cursor: pointer; }
.buttons button.on { background: #111; color: #fff; border-color: #111; }
.buttons input { flex: 1; min-width: 240px; font: 14px -apple-system, sans-serif; padding: 8px; border: 1px solid #bbb; border-radius: 6px; }
.nav button { font: 14px -apple-system, sans-serif; padding: 6px 12px; cursor: pointer; }
img { max-width: 100%; border: 1px solid #ccc; display: block; margin: 8px 0; }
pre { white-space: pre-wrap; font-size: 12px; max-height: 400px; overflow: auto; background: #f4f4f4; padding: 8px; }
.saved { color: #0a7d32; font-size: 13px; }
</style></head><body>
<header><span class="count" id="count"></span><span class="rule">Real: a picky developer would send the change back for it. False: a misread, not in the screenshot, or not a problem. Keys: R, F, U, and the arrow keys.</span>
<span class="nav"><button id="prev">Back</button> <button id="next">Next</button></span></header>
<main id="main"></main>
<script>
let picks = [], labels = {}, at = 0;
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
async function load() {
  const d = await (await fetch('/data')).json();
  picks = d.picks; labels = d.labels;
  const first = picks.findIndex((p) => !labels[p.id]);
  at = first < 0 ? 0 : first;
  draw();
}
function draw() {
  const p = picks[at], l = labels[p.id] || {};
  const done = picks.filter((q) => labels[q.id]).length;
  $('#count').textContent = 'Finding ' + (at + 1) + ' of ' + picks.length + ' (' + done + ' labeled)';
  $('#main').innerHTML =
    '<div class="card"><p class="label">What was asked</p><div>' + esc(p.request) + '</div></div>' +
    '<div class="card"><p class="label">The finding</p><div class="problem">' + esc(p.problem) + '</div>' +
    (p.fix ? '<p class="label" style="margin-top:12px">Suggested fix</p><div>' + esc(p.fix) + '</div>' : '') + '</div>' +
    '<div class="card"><div class="buttons">' +
    ['real', 'false', 'unsure'].map((k) => '<button data-k="' + k + '" class="' + (l.label === k ? 'on' : '') + '">' + k[0].toUpperCase() + k.slice(1) + '</button>').join('') +
    '<input id="why" placeholder="Why (optional)" value="' + esc(l.why || '') + '"><span class="saved" id="saved">' + (l.label ? 'Saved' : '') + '</span></div></div>' +
    '<div class="card"><p class="label">Changed areas, before on the left and after on the right</p>' +
    (p.parts.length ? p.parts.map((src) => '<img loading="lazy" src="/img?p=' + encodeURIComponent(src) + '">').join('') : '<div>' + (p.wholePage ? 'No cropped areas for this screenshot. Use the whole page below.' : 'This finding is about the code, so there is no screenshot. Open the code diff below.') + '</div>') + '</div>' +
    (p.wholePage ? '<details class="card"><summary>Whole page, before and after</summary><img loading="lazy" src="/img?p=' + encodeURIComponent(p.wholePage) + '"></details>' : '') +
    (p.diff ? '<details class="card"><summary>Code diff</summary><pre>' + esc(p.diff) + '</pre></details>' : '');
  document.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => save(b.dataset.k));
  $('#why').onchange = () => labels[p.id] && save(labels[p.id].label);
  window.scrollTo(0, 0);
}
async function save(k) {
  const p = picks[at];
  labels[p.id] = { label: k, why: $('#why').value };
  const r = await fetch('/label', { method: 'POST', body: JSON.stringify({ id: p.id, ...labels[p.id] }) });
  if (!r.ok) { alert('Could not save that label.'); return; }
  draw();
  $('#saved').textContent = 'Saved';
}
function go(d) { at = Math.max(0, Math.min(picks.length - 1, at + d)); draw(); }
$('#prev').onclick = () => go(-1);
$('#next').onclick = () => go(1);
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const k = { r: 'real', f: 'false', u: 'unsure' }[e.key.toLowerCase()];
  if (k) save(k);
  else if (e.key === 'ArrowRight') go(1);
  else if (e.key === 'ArrowLeft') go(-1);
});
load();
</script></body></html>`;
