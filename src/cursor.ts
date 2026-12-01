// Cursor adapter: turns Cursor's agent hooks (.cursor/hooks.json, version 1) into the
// Claude Code handlers in hooks.ts, and their answers back into Cursor's shape.
//
// Field names come from Cursor 3.32's own code, not its docs (cursor.com/docs now
// redirects elsewhere): every hook gets conversation_id, generation_id,
// hook_event_name, cursor_version and workspace_roots; afterFileEdit adds file_path
// and edits; before/afterShellExecution add command, cwd and tool_use_id;
// beforeSubmitPrompt adds prompt; stop adds status and loop_count and may answer
// {followup_message}, which Cursor sends to the agent as the next user message.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join } from 'node:path';
import { handleHook, type HookInput } from './hooks.ts';
import { findRepo, type Repo } from './repo.ts';
import { loadSession, saveSession } from './session.ts';

export const CURSOR_EVENTS = {
  sessionStart: { timeout: 30 },
  beforeSubmitPrompt: { timeout: 30 },
  afterFileEdit: { timeout: 30 },
  beforeShellExecution: { timeout: 30 },
  afterShellExecution: { timeout: 30 },
  // A check takes up to timeoutMs (5 minutes by default). Cursor stops looping after
  // loop_limit follow-ups; maxRounds (3) plus one pass notice stays under it.
  stop: { timeout: 600, loop_limit: 5 },
} as const;

export interface CursorInput {
  conversation_id?: string;
  session_id?: string;
  generation_id?: string;
  hook_event_name?: string;
  workspace_roots?: string[];
  file_path?: string;
  command?: string;
  cwd?: string;
  tool_use_id?: string;
  prompt?: string;
  status?: string;
  loop_count?: number;
}

/** The answer Cursor gets for each event when Bulletproof has nothing to say. */
export function emptyAnswer(event: string): Record<string, unknown> {
  // Never answer "permission": allow for a shell command; that would skip the developer's own approval.
  return event === 'beforeSubmitPrompt' ? { continue: true } : {};
}

export async function handleCursorHook(event: string, input: CursorInput): Promise<Record<string, unknown>> {
  const session_id = input.conversation_id ?? input.session_id;
  if (!session_id) return emptyAnswer(event);
  const roots = (input.workspace_roots?.length ? input.workspace_roots : [process.env.CURSOR_PROJECT_DIR || process.cwd()]).filter(Boolean);
  const base: HookInput = { session_id, cwd: roots[0] };
  switch (event) {
    case 'sessionStart':
      for (const cwd of roots) await handleHook('session-start', { ...base, cwd });
      return emptyAnswer(event);
    case 'beforeSubmitPrompt':
      for (const cwd of roots) {
        const repo = findRepo(cwd);
        // Cursor may send our own follow-up through this hook; it is not the developer talking.
        if (repo && isOwnFollowup(repo, session_id, input.prompt)) continue;
        await handleHook('user-prompt-submit', { ...base, cwd });
        if (repo && input.prompt?.trim()) rememberRequest(repo, session_id, input.prompt);
      }
      return emptyAnswer(event);
    case 'afterFileEdit': {
      if (!input.file_path) return emptyAnswer(event);
      // The file's own folder finds its repo, also in a workspace with several roots.
      const dir = dirname(input.file_path);
      const cwd = isAbsolute(input.file_path) && existsSync(dir) ? dir : roots[0];
      await handleHook('post-tool-use', { ...base, cwd, tool_name: 'Write', tool_input: { file_path: input.file_path } });
      return emptyAnswer(event);
    }
    case 'beforeShellExecution':
    case 'afterShellExecution': {
      const tool_use_id = input.tool_use_id || (input.generation_id && input.command ? hash(`${input.generation_id}:${input.command}`) : undefined);
      if (!tool_use_id) return emptyAnswer(event);
      for (const cwd of roots) {
        await handleHook(event === 'beforeShellExecution' ? 'pre-tool-use' : 'post-tool-use', { ...base, cwd, tool_name: 'Bash', tool_use_id, tool_input: { command: input.command } });
      }
      return emptyAnswer(event);
    }
    case 'stop': {
      // An aborted or failed turn is not "done"; checking it would only get in the way.
      if (input.status && input.status !== 'completed') return emptyAnswer(event);
      const followups: string[] = [];
      for (const cwd of roots) {
        const repo = findRepo(cwd);
        if (!repo) continue;
        const out = await handleHook('stop', { ...base, cwd, stop_hook_active: (input.loop_count ?? 0) > 0, request: requestFor(repo, session_id) });
        // Cursor has no place to show a message to the developer from a stop hook; its hook log shows stderr.
        if (out?.systemMessage) process.stderr.write(`${out.systemMessage}\n`);
        if (out?.decision === 'block' && typeof out.reason === 'string') followups.push(out.reason);
      }
      if (!followups.length) return emptyAnswer(event);
      const message = followups.join('\n\n');
      for (const cwd of roots) {
        const repo = findRepo(cwd);
        const s = repo && loadSession(repo, session_id);
        if (repo && s) saveSession(repo, { ...s, followup: hash(message.trim()) });
      }
      return { followup_message: message };
    }
    default:
      return emptyAnswer(event);
  }
}

/** Writes <root>/.cursor/hooks.json, keeping any hooks there that are not Bulletproof's. */
export function installCursorHooks(root: string, cli: string): string {
  const file = join(root, '.cursor', 'hooks.json');
  mkdirSync(dirname(file), { recursive: true });
  const config = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  config.version ??= 1;
  config.hooks ??= {};
  for (const [event, spec] of Object.entries(CURSOR_EVENTS)) {
    const kept = (config.hooks[event] ?? []).filter((h: any) => !String(h.command).includes(' cursor-hook '));
    config.hooks[event] = [...kept, { command: `node "${cli}" cursor-hook ${event}`, ...spec }];
  }
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  return file;
}

/** True when this repo's .cursor/hooks.json runs Bulletproof's Cursor adapter. */
export function cursorHooksInstalled(root: string): boolean {
  const file = join(root, '.cursor', 'hooks.json');
  return existsSync(file) && readFileSync(file, 'utf8').includes(' cursor-hook ');
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 16);
}

function isOwnFollowup(repo: Repo, sessionId: string, prompt: string | undefined): boolean {
  if (!prompt) return false;
  // Same rule readRequest uses for Claude Code transcripts, in case Cursor reflows the text.
  if (prompt.includes('Bulletproof checked')) return true;
  const s = loadSession(repo, sessionId);
  return !!s?.followup && hash(prompt.trim()) === s.followup;
}

function rememberRequest(repo: Repo, sessionId: string, prompt: string): void {
  const s = loadSession(repo, sessionId);
  if (s) saveSession(repo, { ...s, requests: [...s.requests, prompt.trim()].slice(-3) });
}

/** The developer's last few messages, the way readRequest lays out a Claude Code transcript. */
function requestFor(repo: Repo, sessionId: string): string | undefined {
  const recent = loadSession(repo, sessionId)?.requests ?? [];
  if (!recent.length) return undefined;
  return recent.map((p, i) => (i === recent.length - 1 ? `Latest message:\n${p}` : `Earlier message:\n${p}`)).join('\n\n');
}
