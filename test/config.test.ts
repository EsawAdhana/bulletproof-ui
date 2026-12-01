import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { shotId, statesFor } from '../src/capture.ts';
import { describeStep, loadConfig, stateSlug } from '../src/config.ts';
import { findRepo } from '../src/repo.ts';
import { makeRepo } from './helpers.ts';

const made: string[] = [];
afterAll(() => made.forEach((r) => rmSync(r, { recursive: true, force: true })));

function configWith(states: unknown) {
  const root = makeRepo({ 'bulletproof.config.json': JSON.stringify({ states }) });
  made.push(root);
  return () => loadConfig(findRepo(root)!);
}

describe('clicked-into states in the config', () => {
  it('reads states with their steps and defaults', () => {
    const cfg = configWith({ '/': [{ name: 'Menu open', steps: [{ click: '#menu' }, { fill: 'input[name=q]', value: 'zz' }, { press: 'Escape' }] }] })();
    expect(cfg.states['/'][0]).toEqual({ name: 'Menu open', steps: [{ click: '#menu' }, { fill: 'input[name=q]', value: 'zz' }, { press: 'Escape' }], block: [], viewports: [] });
  });

  it('refuses a state that does nothing, so it never duplicates the page', () => {
    expect(configWith({ '/': [{ name: 'empty' }] })).toThrow(/"empty" state of \/ has no steps and blocks nothing/);
  });

  it('refuses two states whose names give the same screenshot id', () => {
    expect(configWith({ '/': [{ name: 'Menu open', steps: [{ click: '#a' }] }, { name: 'menu-open', steps: [{ click: '#b' }] }] })).toThrow(/two states named "menu-open"/);
  });

  it('refuses a viewport that is not configured, instead of never shooting the state', () => {
    expect(configWith({ '/': [{ name: 'menu', steps: [{ click: '#a' }], viewports: ['tablet'] }] })).toThrow(/lists viewport "tablet", which is not in viewports \(phone, desktop\)/);
  });

  it('refuses a misspelled step instead of silently skipping it', () => {
    expect(configWith({ '/': [{ name: 'menu', steps: [{ clik: '#a' }] }] })).toThrow();
    expect(configWith({ '/': [{ name: 'menu', steps: [{ click: '#a', value: 'x' }] }] })).toThrow();
  });

  it('shoots a state only at its viewports', () => {
    const cfg = configWith({ '/': [{ name: 'menu', steps: [{ click: '#a' }], viewports: ['phone'] }, { name: 'dialog', steps: [{ click: '#b' }] }] })();
    expect(statesFor(cfg, '/', 'phone').map((s) => s.name)).toEqual(['menu', 'dialog']);
    expect(statesFor(cfg, '/', 'desktop').map((s) => s.name)).toEqual(['dialog']);
    expect(statesFor(cfg, '/about', 'phone')).toEqual([]);
  });

  it('names screenshots and steps in plain words', () => {
    expect(shotId('/courses/[code]', 'phone', 'dark', 'Filters: none match!')).toBe('courses-code@filters-none-match.phone.dark');
    expect(shotId('/', 'phone', 'light')).toBe('home.phone.light');
    expect(stateSlug('***')).toBe('state');
    expect(describeStep({ fill: '#q', value: 'zz' })).toBe('fill "#q" with "zz"');
    expect(describeStep({ wait: 300 })).toBe('wait 300ms');
  });
});
