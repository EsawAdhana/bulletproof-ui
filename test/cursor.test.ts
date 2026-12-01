import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { handleCursorHook, installCursorHooks } from '../src/cursor.ts';
import { findRepo } from '../src/repo.ts';
import { editedFiles, loadSession, saveSession } from '../src/session.ts';
import { makeRepo, ROOT, write } from './helpers.ts';

const CLI = join(ROOT, 'src', 'cli.ts');

function run(args: string[], input: string, env: NodeJS.ProcessEnv = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b));
    child.stderr.on('data', (b) => (stderr += b));
    child.on('exit', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    child.stdin.end(input);
  });
}

// What Cursor 3.32 sends every hook, plus the event's own fields.
const common = (root: string, id = 'conv-1') => ({ conversation_id: id, generation_id: 'gen-1', cursor_version: '3.32.4', workspace_roots: [root] });

describe('Cursor hooks', () => {
  it("records files the agent edits, with Cursor's edit hook and through the shell, and never answers for a shell command's permission", async () => {
    const root = makeRepo({ 'a.html': '<p>a</p>\n' });
    expect(await handleCursorHook('sessionStart', { ...common(root), hook_event_name: 'sessionStart' })).toEqual({});
    write(root, { 'a.html': '<p>edited</p>\n' });
    expect(await handleCursorHook('afterFileEdit', { ...common(root), file_path: join(root, 'a.html') })).toEqual({});

    const shell = { ...common(root), command: "sed -i '' s/b/B/ b.html", cwd: root, tool_use_id: 'tool-1' };
    const before = await handleCursorHook('beforeShellExecution', shell);
    // An answer with "permission" would approve or deny the command for the developer.
    expect(before).toEqual({});
    write(root, { 'b.html': '<p>B</p>\n' });
    expect(await handleCursorHook('afterShellExecution', shell)).toEqual({});

    expect(editedFiles(findRepo(root)!, 'conv-1')).toEqual(['a.html', 'b.html']);
  });

  it('gives the agent fresh rounds for a new message from the developer, but not for its own follow-up', async () => {
    const root = makeRepo({ 'a.html': '<p>a</p>\n' });
    const repo = findRepo(root)!;
    await handleCursorHook('sessionStart', common(root));
    saveSession(repo, { ...loadSession(repo, 'conv-1')!, rounds: 2 });

    expect(await handleCursorHook('beforeSubmitPrompt', { ...common(root), prompt: 'Make the header blue' })).toEqual({ continue: true });
    expect(loadSession(repo, 'conv-1')).toMatchObject({ rounds: 0, requests: ['Make the header blue'] });

    const followup = 'Bulletproof checked your UI change and found problems the developer would send back (round 1 of 3).';
    saveSession(repo, { ...loadSession(repo, 'conv-1')!, rounds: 1, followup: createHash('sha256').update(followup).digest('hex').slice(0, 16) });
    await handleCursorHook('beforeSubmitPrompt', { ...common(root), prompt: followup });
    expect(loadSession(repo, 'conv-1')).toMatchObject({ rounds: 1, requests: ['Make the header blue'] });
  });

  it('lets an aborted or failed turn end without a check', async () => {
    const root = makeRepo({ 'a.html': '<p>a</p>\n' });
    await handleCursorHook('sessionStart', common(root));
    write(root, { 'a.html': '<p>edited</p>\n' });
    await handleCursorHook('afterFileEdit', { ...common(root), file_path: join(root, 'a.html') });
    for (const status of ['aborted', 'error']) {
      expect(await handleCursorHook('stop', { ...common(root), status, loop_count: 0 })).toEqual({});
    }
    expect(loadSession(findRepo(root)!, 'conv-1')?.runs).toEqual([]);
  });

  it('answers Cursor in its own shape when it crashes, instead of breaking the agent', async () => {
    const stop = await run(['cursor-hook', 'stop'], 'not json');
    expect(stop.code).toBe(0);
    expect(JSON.parse(stop.stdout)).toEqual({});
    expect(stop.stderr).toMatch(/not checked/);
    const prompt = await run(['cursor-hook', 'beforeSubmitPrompt'], 'not json');
    expect(JSON.parse(prompt.stdout)).toEqual({ continue: true });
  });

  it("steps aside in Claude Code's hooks when Cursor runs them and its own Bulletproof hooks are installed", async () => {
    const root = makeRepo({ 'a.html': '<p>a</p>\n' });
    const repo = findRepo(root)!;
    const post = (file: string, env: NodeJS.ProcessEnv) =>
      run(['hook', 'post-tool-use'], JSON.stringify({ session_id: 'both', cwd: root, tool_name: 'Write', tool_input: { file_path: join(root, file) } }), env);
    await run(['hook', 'session-start'], JSON.stringify({ session_id: 'both', cwd: root }));

    // Only Claude Code hooks: Cursor running them is the only way Bulletproof sees the edit.
    await post('one.html', { CURSOR_VERSION: '3.32.4' });
    installCursorHooks(root, CLI);
    await post('two.html', { CURSOR_VERSION: '3.32.4' });
    await post('three.html', { CURSOR_VERSION: '' });
    expect(editedFiles(repo, 'both')).toEqual(['one.html', 'three.html']);
  });

  it("installs its hooks next to the developer's own, and only once", () => {
    const root = makeRepo({ 'a.html': '<p>a</p>\n' });
    write(root, { '.cursor/hooks.json': JSON.stringify({ version: 1, hooks: { stop: [{ command: './mine.sh' }], afterFileEdit: [{ command: './format.sh' }] } }) });
    installCursorHooks(root, CLI);
    const file = installCursorHooks(root, CLI);
    const config = JSON.parse(readFileSync(file, 'utf8'));
    expect(config.version).toBe(1);
    expect(Object.keys(config.hooks).sort()).toEqual(['afterFileEdit', 'afterShellExecution', 'beforeShellExecution', 'beforeSubmitPrompt', 'sessionStart', 'stop']);
    expect(config.hooks.stop).toEqual([{ command: './mine.sh' }, { command: `node "${CLI}" cursor-hook stop`, timeout: 600, loop_limit: 5 }]);
    expect(config.hooks.afterFileEdit.map((h: any) => h.command)).toEqual(['./format.sh', `node "${CLI}" cursor-hook afterFileEdit`]);
  });

  it('does nothing without a conversation id or outside a git repo', async () => {
    expect(await handleCursorHook('stop', { status: 'completed' })).toEqual({});
    const notRepo = join(ROOT, '..', 'bp-no-such-dir');
    expect(await handleCursorHook('stop', { conversation_id: 'x', workspace_roots: [notRepo], status: 'completed' })).toEqual({});
  });
});
