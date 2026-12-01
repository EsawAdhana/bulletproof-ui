#!/usr/bin/env node
// Stands in for the agent CLI in tests. Reads the stream-json message Bulletproof
// sends on stdin (prompt text plus two images per part) and answers like
// `claude -p --input-format stream-json --output-format stream-json --json-schema` would.
//   FAKE_JUDGE=pass   (default) no findings
//   FAKE_JUDGE=block  one confident problem on the first part
//   FAKE_JUDGE=crash  exits non-zero with no output
//   FAKE_JUDGE=auth   answers the way the CLI does when it is logged out
// FAKE_JUDGE_LOG=<file> appends one JSON line per call: the part ids and image count.
import { appendFileSync, readFileSync } from 'node:fs';

const input = readFileSync(0, 'utf8');
const msg = JSON.parse(input.split('\n').find((l) => l.trim()) ?? '{}');
const content = msg.message?.content ?? [];
const prompt = content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const ids = [...prompt.matchAll(/^- id: (\S+) \(/gm)].map((m) => m[1]);
const images = content.filter((c) => c.type === 'image').length;
const mode = process.env.FAKE_JUDGE ?? 'pass';
if (process.env.FAKE_JUDGE_LOG) appendFileSync(process.env.FAKE_JUDGE_LOG, JSON.stringify({ ids, images, lastRound: prompt.includes('## Last round') }) + '\n');

if (mode === 'crash') {
  process.stderr.write('fake judge crashed\n');
  process.exit(1);
}
const line = (o) => process.stdout.write(JSON.stringify(o) + '\n');
line({ type: 'system', subtype: 'init' });
if (mode === 'auth') {
  line({ type: 'result', subtype: 'success', is_error: true, total_cost_usd: 0, result: 'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}' });
  process.exit(1);
}
const findings = mode === 'block' && ids.length ? [{ shot: ids[0], severity: 'block', problem: 'The new element overlaps the title.', fix: 'Give it its own line.' }] : [];
const structured_output = { reviewed: ids, findings, summary: `fake judge (${mode})` };
line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, result: JSON.stringify(structured_output), structured_output });
