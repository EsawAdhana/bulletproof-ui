#!/usr/bin/env node
// bulletproof-ui init | check | hook <event> | cursor-hook <event>
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { login, loginFile } from './auth.ts';
import { runCheck } from './check.ts';
import { configPaths, loadConfig } from './config.ts';
import { cursorHooksInstalled, emptyAnswer, handleCursorHook, installCursorHooks, type CursorInput } from './cursor.ts';
import { handleHook, type HookInput } from './hooks.ts';
import { findRepo, git, tryGit } from './repo.ts';
import { changedSince, takeSnapshot } from './snapshot.ts';

const CLI = fileURLToPath(import.meta.url);
const PKG_ROOT = resolve(dirname(CLI), '..');

const HOOK_EVENTS = {
  SessionStart: { event: 'session-start' },
  UserPromptSubmit: { event: 'user-prompt-submit' },
  // Shell commands are bracketed so edits made with sed, python, codegen etc. are recorded too.
  PreToolUse: { event: 'pre-tool-use', matcher: 'Bash' },
  PostToolUse: { event: 'post-tool-use', matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash' },
  Stop: { event: 'stop', timeout: 600 },
} as const;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'hook':
      return hook(rest[0]);
    case 'cursor-hook':
      return cursorHook(rest[0]);
    case 'init':
      return init(rest);
    case 'check':
      return check(rest);
    case 'login':
      return loginCmd(rest);
    default:
      process.stdout.write(`Usage:
  bulletproof-ui init [--repo <path>] [--agent claude|cursor]
                                            install the agent's hooks for one repo (not committed)
  bulletproof-ui check [--base <ref>]       check the working tree's UI changes by hand (default: since the last pass, else HEAD)
  bulletproof-ui login [--path <page>] [--url <url>]
                                            sign in once in a browser window; every check then loads that session
  bulletproof-ui hook <event>               called by Claude Code's hooks
  bulletproof-ui cursor-hook <event>        called by Cursor's hooks
`);
      return cmd ? 2 : 0;
  }
}

async function hook(event: string | undefined): Promise<number> {
  let input: HookInput | null = null;
  try {
    input = JSON.parse(readFileSync(0, 'utf8')) as HookInput;
    // Cursor also runs a repo's Claude Code hooks. Where its own Bulletproof hooks are
    // installed too, let those do the work so a change is not checked twice.
    if (process.env.CURSOR_VERSION) {
      const repo = findRepo(input.cwd ?? process.env.CURSOR_PROJECT_DIR ?? process.cwd());
      if (repo && cursorHooksInstalled(repo.root)) return 0;
    }
    const out = await handleHook(event ?? '', input);
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (e: any) {
    // Never break the agent. Say plainly that nothing was checked.
    if (event === 'stop') process.stdout.write(JSON.stringify({ systemMessage: `Bulletproof could not check this change (not checked): ${String(e?.message ?? e).split('\n')[0]}` }));
    else process.stderr.write(`bulletproof: ${String(e?.message ?? e)}\n`);
  }
  return 0;
}

function init(args: string[]): number {
  const { values } = parseArgs({ args, options: { repo: { type: 'string' }, agent: { type: 'string', default: 'claude' } } });
  const repo = findRepo(resolve(values.repo ?? process.cwd()));
  if (!repo) throw new Error('Not inside a git repository.');
  if (values.agent !== 'claude' && values.agent !== 'cursor') throw new Error(`--agent must be claude or cursor, not ${values.agent}.`);
  const hooksFile = values.agent === 'cursor' ? installCursorHooks(repo.root, CLI) : installClaudeHooks(repo.root);

  // Keep the hook file out of commits even if the repo doesn't ignore it.
  if (tryGit(repo.root, ['check-ignore', '-q', hooksFile]) === null) {
    // stateDir is <git-common-dir>/bulletproof, so its parent is the common dir.
    const exclude = join(dirname(repo.stateDir), 'info', 'exclude');
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `\n${hooksFile.slice(repo.root.length + 1)}\n`);
  }

  const cfgFile = configPaths(repo).find((p) => existsSync(p));
  if (!cfgFile) {
    const cfg = loadConfig(repo);
    writeFileSync(join(repo.stateDir, 'config.json'), JSON.stringify({ componentsDir: cfg.componentsDir, routes: {}, mask: [] }, null, 2) + '\n');
  }

  execFileSync(process.execPath, [join(PKG_ROOT, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { stdio: 'inherit' });
  process.stdout.write(`Bulletproof hooks installed in ${hooksFile}
Config: ${cfgFile ?? join(repo.stateDir, 'config.json')}
Add a sample URL for each dynamic route under "routes", e.g. {"/[code]": "/CS106A"}.
`);
  return 0;
}

function installClaudeHooks(root: string): string {
  const settingsFile = join(root, '.claude', 'settings.local.json');
  mkdirSync(dirname(settingsFile), { recursive: true });
  const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
  settings.hooks ??= {};
  const command = (event: string) => `node "${CLI}" hook ${event}`;
  for (const [name, spec] of Object.entries(HOOK_EVENTS)) {
    const kept = (settings.hooks[name] ?? []).filter((g: any) => !(g.hooks ?? []).some((h: any) => String(h.command).includes(' hook ') && String(h.command).includes('cli.ts')));
    const entry: any = { hooks: [{ type: 'command', command: command(spec.event), ...('timeout' in spec ? { timeout: spec.timeout } : {}) }] };
    if ('matcher' in spec) entry.matcher = spec.matcher;
    settings.hooks[name] = [...kept, entry];
  }
  writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  return settingsFile;
}

async function cursorHook(event: string | undefined): Promise<number> {
  let answer: Record<string, unknown> = emptyAnswer(event ?? '');
  try {
    answer = await handleCursorHook(event ?? '', JSON.parse(readFileSync(0, 'utf8')) as CursorInput);
  } catch (e: any) {
    // Never break the agent. Cursor shows a hook's stderr in its hook log.
    process.stderr.write(`Bulletproof could not check this change (not checked): ${String(e?.message ?? e).split('\n')[0]}\n`);
  }
  process.stdout.write(JSON.stringify(answer) + '\n');
  return 0;
}

const LAST_PASS = 'refs/bulletproof/last-pass';

/**
 * What "before" is for a check run by hand. --base auto (the default) compares with
 * the working tree as it was at the last check that passed here, as long as nothing
 * was committed since, so an agent checking as it goes never has to commit to get a
 * clean baseline. Otherwise HEAD.
 */
export function resolveBase(root: string, base: string): { commit: string; label: string } {
  if (base !== 'auto') return { commit: git(root, ['rev-parse', '--verify', base]), label: base };
  const head = tryGit(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  if (!head) throw new Error('The repository has no commits yet, so there is nothing to compare with. Commit once, or pass --base.');
  const last = tryGit(root, ['rev-parse', '--verify', '-q', LAST_PASS]);
  // A snapshot's parent is the HEAD it was taken on; after a commit or checkout it is stale.
  if (last && tryGit(root, ['rev-parse', '--verify', '-q', `${last}^`]) === head) {
    const when = new Date(Number(git(root, ['show', '-s', '--format=%ct', last])) * 1000);
    return { commit: last, label: `the last passing check (${when.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })})` };
  }
  return { commit: head, label: 'HEAD' };
}

async function check(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { repo: { type: 'string' }, base: { type: 'string', default: 'auto' }, request: { type: 'string', default: '' }, keep: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } },
  });
  const repo = findRepo(resolve(values.repo ?? process.cwd()));
  if (!repo) throw new Error('Not inside a git repository.');
  const base = resolveBase(repo.root, values.base!);
  const tracked = git(repo.root, ['diff', '--name-only', base.commit]).split('\n').filter(Boolean);
  const untracked = git(repo.root, ['ls-files', '-o', '--exclude-standard']).split('\n').filter(Boolean);
  const files = changedSince(repo, base.commit, [...new Set([...tracked, ...untracked])]);
  // The tree as checked, taken before the check so later edits are not credited.
  const checked = takeSnapshot(repo, 'last-check');
  const r = await runCheck({ repo, cfg: loadConfig(repo), snapshot: base.commit, files, request: values.request!, keepCopies: values.keep });
  // Only a full pass becomes the new baseline: what a partial check left unchecked must be checked next time.
  if (r.status === 'pass') git(repo.root, ['update-ref', LAST_PASS, checked]);
  if (values.json) {
    process.stdout.write(JSON.stringify({ base: base.label, ...r }, null, 2) + '\n');
    return r.status === 'block' ? 1 : 0;
  }
  const out = (line: string) => process.stdout.write(line + '\n');
  const parts = r.shots.reduce((n, s) => n + s.parts.length, 0);
  out(`${r.status.toUpperCase()} in ${Math.round(r.ms / 1000)}s, compared with ${base.label}: ${r.uiFiles.length} UI file(s), ${r.routes.length} page(s), ${r.shots.length} screenshot pair(s), ${parts} changed part(s)`);
  for (const f of r.hardFailures) out(`  problem: ${f.problem} Fix: ${f.fix}`);
  for (const f of r.codeFindings) out(`  code (${f.severity === 'block' ? 'problem' : 'note'}): ${f.file}:${f.line} ${f.problem} Fix: ${f.fix}`);
  for (const f of r.judge?.findings ?? []) out(`  judge (${f.severity === 'block' ? 'problem' : 'question'}): [${f.shot}] ${f.problem} Fix: ${f.fix}`);
  if (r.judge?.error) out(`  judge error: ${r.judge.error}`);
  for (const n of r.notChecked) out(`  not checked: ${n}`);
  if (r.judge) out(`  judge: ${r.judge.calls} call(s), ${r.judge.reviewed.length} part(s) seen, ${r.judge.costUsd != null ? `$${r.judge.costUsd.toFixed(3)}` : 'cost unknown'}, ${Math.round(r.judge.ms / 1000)}s`);
  out(`  timings: ${Object.entries(r.timings).map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}s`).join(', ')}`);
  if (r.reviewPath) out(`  review: ${pathToFileURL(r.reviewPath).href}`);
  if (r.status === 'block') out('Next: fix each problem above, then run this command again.');
  else if (r.status === 'partial') out('Next: nothing to fix, but say what was not checked when you report this change. The next check still compares with the same base, so it covers what this one missed.');
  else if (r.status === 'pass') out('Next: nothing to fix. Later checks compare with this state.');
  else out('Nothing to check: no UI file changed since the base.');
  return r.status === 'block' ? 1 : 0;
}

async function loginCmd(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { repo: { type: 'string' }, path: { type: 'string' }, url: { type: 'string' } } });
  const repo = findRepo(resolve(values.repo ?? process.cwd()));
  if (!repo) throw new Error('Not inside a git repository.');
  mkdirSync(repo.stateDir, { recursive: true });
  const saved = await login(repo, loadConfig(repo), { url: values.url, path: values.path, say: (l) => process.stdout.write(l + '\n') });
  process.stdout.write(
    `Saved the login in ${loginFile(repo)} (it holds your session: it stays in .git and is never committed; delete it to sign out).` +
      (saved.loginPath ? ` A page that sends a check to ${saved.loginPath} is listed as not checked.` : ' The page did not redirect to a sign-in page, so set auth.loginPath in the config to catch an expired login.') +
      '\n',
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    process.stderr.write(`bulletproof: ${e?.message ?? e}\n`);
    process.exit(2);
  },
);
