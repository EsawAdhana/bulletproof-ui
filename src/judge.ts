// The judge: a fresh, read-only, headless session of the developer's own agent
// CLI that looks at the changed screenshots and says what a picky developer
// would send back. It is never the agent that did the work.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { CodeFinding } from './checks.ts';
import type { Config } from './config.ts';

export const JudgeFinding = z.object({
  shot: z.string().describe('Part id the problem is in, or "code" for a problem only visible in the diff.'),
  severity: z.enum(['block', 'unsure']),
  problem: z.string(),
  fix: z.string(),
});
export type JudgeFinding = z.infer<typeof JudgeFinding>;

export const JudgeOutput = z.object({
  reviewed: z.array(z.string()).describe('Ids of every part looked at.'),
  findings: z.array(JudgeFinding),
  summary: z.string(),
});
export type JudgeOutput = z.infer<typeof JudgeOutput>;

export interface JudgePart {
  /** Screenshot id plus part number, e.g. home.phone.light#2. */
  id: string;
  route: string;
  viewport: string;
  scheme: string;
  before: string;
  after: string;
  /** Plain-words context, e.g. that content below only moved. */
  note: string;
}

export interface JudgeInput {
  request: string;
  diff: string;
  codeFindings: CodeFinding[];
  parts: JudgePart[];
  components: string[];
  themeFiles: string[];
  taste: string;
  /** Round 2 and later: what the judge said last round and what the agent replied. */
  previous: { findings: string[]; agentReply: string } | null;
}

export interface JudgeResult {
  output: JudgeOutput | null;
  /** Parts a failed call should have judged, with why. Empty when every call worked. */
  failed: { ids: string[]; error: string }[];
  error: string | null;
  costUsd: number | null;
  ms: number;
}

const MAX_DIFF = 40_000;

export function buildPrompt(input: JudgeInput, parts: JudgePart[]): string {
  const diff = input.diff.length > MAX_DIFF ? input.diff.slice(0, MAX_DIFF) + '\n[diff truncated]' : input.diff;
  const previous = input.previous
    ? `
## Last round
You sent these problems back last round:
${input.previous.findings.map((f) => `- ${f}`).join('\n') || '(none)'}

The agent then said (its claim, not evidence; check it against the BEFORE images):
${input.previous.agentReply || '(nothing)'}

If the agent says a problem was already there before this change, look at the BEFORE image: if it is there too, it is not this change's problem, so do not report it again.
`
    : '';
  return `You are reviewing a UI change a coding agent just made, before the developer sees it. Decide whether the developer would accept it or send it back.

## What the developer asked for
${input.request || '(The request was not available. Judge the change on its own.)'}

## How to judge
1. Every changed part of every page is attached below as two images: BEFORE, then AFTER. Changes are outlined in red. A dashed red line on one side marks where content was added on the other side. Look at every image.
   Each page is shot top to bottom. Fixed elements (headers, bottom bars, floating buttons) are drawn once: ones fixed near the top of the screen at the top of the page, ones fixed near the bottom at the very bottom of the page, where a user sees them once scrolled to the end. Content scrolls under them, so a fixed bar over content is only a problem at the very end of the page.
2. Anything the developer asked for is expected to change. Anything else that looks different is a problem. Content that only moved down or up because something was added above it is fine and is not shown.
3. New work must look like the rest of the app: same spacing, type sizes, colors, radius and components as the surrounding UI. Compare against the BEFORE side and the app's existing components.
4. Look for what a user would hit: text cut off or overlapping, things too small to tap on a phone, low contrast (especially in dark mode), broken alignment, layout that only works at one width.
5. Use "block" only when you are confident the developer would send it back. Use "unsure" when it is a judgment call they should make. Something wrong in AFTER that no line of the diff could have caused, such as text blanked out in a section the change did not touch, is often a screenshot glitch: use "unsure" for it. Do not report things that are fine, and do not report anything that looks the same in BEFORE.
6. Each finding names the part id, the problem in one plain sentence, and the fix in one plain sentence.
${previous}
## Code problems already found by plain checks (already reported; do not repeat them)
${input.codeFindings.length ? input.codeFindings.map((f) => `- ${f.file}:${f.line} ${f.problem}`).join('\n') : '(none)'}

## The app's own components
${input.components.length ? input.components.join(', ') : '(none found)'}
Theme files: ${input.themeFiles.join(', ') || '(none found)'}

## The developer's saved taste rules
${input.taste || '(none yet)'}

## The diff
\`\`\`diff
${diff}
\`\`\`

## Changed parts (${parts.length})
${parts.map((p) => `- id: ${p.id} (page ${p.route}, ${p.viewport}, ${p.scheme} mode)${p.note ? `: ${p.note}` : ''}`).join('\n')}

List in "reviewed" the id of every part you looked at.`;
}

/** The judge's whole input as one stream-json user message: the prompt, then each part's two images. */
export function buildMessage(input: JudgeInput, parts: JudgePart[]): string {
  const img = (file: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: readFileSync(file).toString('base64') } });
  const content: unknown[] = [{ type: 'text', text: buildPrompt(input, parts) }];
  for (const p of parts) {
    content.push({ type: 'text', text: `Part ${p.id} BEFORE:` }, img(p.before), { type: 'text', text: `Part ${p.id} AFTER:` }, img(p.after));
  }
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}

/**
 * Judges every part: batches of judge.batchSize, judge.parallel calls at a time.
 * The images go inside the message, so the model sees each one; there is no
 * "did not open it" any more.
 */
export async function runJudge(input: JudgeInput, cfg: Config, runDir: string): Promise<JudgeResult> {
  const started = Date.now();
  const batches: JudgePart[][] = [];
  for (let i = 0; i < input.parts.length; i += cfg.judge.batchSize) batches.push(input.parts.slice(i, i + cfg.judge.batchSize));
  if (!batches.length) batches.push([]);
  writeFileSync(join(runDir, 'judge-prompt.md'), buildPrompt(input, input.parts));
  const results: CallResult[] = new Array(batches.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(cfg.judge.parallel, batches.length) }, async () => {
      for (let k = next++; k < batches.length; k = next++) results[k] = await callJudge(input, batches[k], cfg, runDir, k);
    }),
  );
  const ok = results.filter((r) => r.output);
  const failed = results.flatMap((r, k) => (r.output ? [] : [{ ids: batches[k].map((p) => p.id), error: r.error! }]));
  const costs = results.map((r) => r.costUsd).filter((c): c is number => c != null);
  const output: JudgeOutput | null = ok.length
    ? {
        reviewed: ok.flatMap((r) => r.output!.reviewed),
        findings: ok.flatMap((r) => r.output!.findings),
        summary: ok.map((r) => r.output!.summary).filter(Boolean).join(' '),
      }
    : null;
  return { output, failed, error: failed.length ? failed[0].error : null, costUsd: costs.length ? costs.reduce((a, b) => a + b, 0) : null, ms: Date.now() - started };
}

interface CallResult {
  output: JudgeOutput | null;
  error: string | null;
  costUsd: number | null;
}

function callJudge(input: JudgeInput, parts: JudgePart[], cfg: Config, runDir: string, k: number): Promise<CallResult> {
  // The CLI's validator doesn't know the draft 2020-12 meta-schema URL, so leave it out.
  const { $schema: _, ...schemaBody } = z.toJSONSchema(JudgeOutput) as Record<string, unknown>;
  const [cmd, ...lead] = cfg.judge.command;
  const args = [
    ...lead,
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(schemaBody),
    '--tools',
    '',
    '--setting-sources',
    '',
    '--no-session-persistence',
    '--strict-mcp-config',
    '--model',
    cfg.judge.model,
  ];
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      {
        cwd: runDir,
        // The flag makes Bulletproof's own hooks skip the judge's session.
        env: { ...process.env, BULLETPROOF_JUDGE: '1' },
        timeout: cfg.judge.timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        writeFileSync(join(runDir, `judge-raw-${k + 1}.jsonl`), stdout || '');
        const result = resultLine(stdout);
        if (!result) {
          const why = err?.killed
            ? `timed out after ${Math.round(cfg.judge.timeoutMs / 1000)}s`
            : (stderr || err?.message || stdout || 'no output').trim().split('\n').slice(-3).join(' ');
          return resolve({ output: null, error: `Judge failed: ${why}`, costUsd: null });
        }
        const costUsd = typeof result.total_cost_usd === 'number' ? result.total_cost_usd : null;
        if (result.is_error) return resolve({ output: null, error: `Judge failed: ${explain(String(result.result ?? result.subtype ?? 'error'))}`, costUsd });
        const parsed = JudgeOutput.safeParse(result.structured_output ?? safeJson(result.result));
        if (!parsed.success) return resolve({ output: null, error: `Judge returned an unexpected shape: ${String(result.result ?? '').slice(0, 300)}`, costUsd });
        // Every part sent was inside the model's input, so a call that answered saw all of them.
        resolve({ output: { ...parsed.data, reviewed: parts.map((p) => p.id) }, error: null, costUsd });
      },
    );
    child.stdin?.end(buildMessage(input, parts));
  });
}

/** The final "result" event of a stream-json run. */
function resultLine(stdout: string): Record<string, any> | null {
  for (const line of stdout.split('\n').reverse()) {
    if (!line.trim()) continue;
    const d = safeJson(line) as Record<string, any> | null;
    if (d && d.type === 'result') return d;
  }
  return null;
}

/** Turns the CLI's login failure into the one thing the developer needs to do. */
export function explain(error: string): string {
  if (/auth|log ?in|credential|401|api key/i.test(error)) return `the judge's Claude CLI is not logged in. Run \`claude auth login\` in a terminal, then check again. (${error.slice(0, 160)})`;
  return error.slice(0, 300);
}

function safeJson(s: unknown): unknown {
  if (typeof s !== 'string') return s;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** Taste rules the developer saved. The alpha only reads them; writing them is the final milestone. */
export function readTaste(stateDir: string, root: string): string {
  return [join(root, '.bulletproof', 'taste.md'), join(stateDir, 'taste.md')]
    .filter((p) => existsSync(p))
    .map((p) => readFileSync(p, 'utf8').trim())
    .join('\n\n');
}
