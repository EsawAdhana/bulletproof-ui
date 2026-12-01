// Plain-code checks on the lines the session added. No model involved: new UI
// code must use the app's theme values and its own components.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, matchesGlob } from 'node:path';
import type { Config } from './config.ts';
import { tryGit } from './repo.ts';

export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

export interface CodeFinding {
  rule: string;
  /** block: deterministic and wrong. warn: passed to the judge as context. */
  severity: 'block' | 'warn';
  file: string;
  line: number;
  text: string;
  problem: string;
  fix: string;
}

/** Walks a unified diff. Header lines are only read outside hunks, so a removed "-- comment" is not taken for a "--- a/file" header. */
function walkDiff(diff: string, onLine: (kind: '+' | '-', file: string, line: number, text: string) => void): void {
  let file = '';
  let line = 0;
  let inHunk = false;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff ')) {
      inHunk = false;
    } else if (!inHunk && raw.startsWith('+++ ')) {
      const p = raw.slice(4).trim();
      file = p === '/dev/null' ? '' : p.replace(/^b\//, '');
    } else if (!inHunk && raw.startsWith('--- ')) {
      // The old name; the new one on the +++ line is what we key on.
    } else if (raw.startsWith('@@')) {
      const m = /\+(\d+)/.exec(raw);
      line = m ? Number(m[1]) : 0;
      inHunk = true;
    } else if (inHunk && raw.startsWith('+') && file) {
      onLine('+', file, line, raw.slice(1));
      line++;
    } else if (inHunk && raw.startsWith('-') && file) {
      onLine('-', file, line, raw.slice(1));
    } else if (inHunk && raw.startsWith(' ')) {
      line++;
    }
  }
}

export function addedLines(diff: string): AddedLine[] {
  const out: AddedLine[] = [];
  walkDiff(diff, (kind, file, line, text) => kind === '+' && out.push({ file, line, text }));
  return out;
}

/** Removed lines per file, so code that was only moved or re-wrapped is not blamed as new. */
export function removedText(diff: string): Map<string, string> {
  const out = new Map<string, string>();
  walkDiff(diff, (kind, file, _line, text) => kind === '-' && out.set(file, (out.get(file) ?? '') + text + '\n'));
  return out;
}

/** True when index falls inside a quoted string or template literal on this line. */
function insideString(code: string, index: number): boolean {
  let quote: string | null = null;
  for (let i = 0; i < index; i++) {
    const c = code[i];
    if (c === '\\') {
      i++;
    } else if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
    }
  }
  return quote !== null;
}

export function isUiFile(file: string, cfg: Config): boolean {
  if (!cfg.uiExtensions.includes(extname(file))) return false;
  return !cfg.uiExclude.some((p) => matchesGlob(file, p));
}

// Arbitrary Tailwind values that stand in for a theme value: sizes, spacing and colors.
// Layout expressions like grid-cols-[1fr_auto] or w-[calc(...)] are left alone.
const ARBITRARY = /(?<![\w-])(?:[a-z0-9]+:)*!?-?[a-z][a-z0-9-]*-\[(?:-?\d*\.?\d+(?:px|rem|em|pt|vh|vw|%)?|#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch)\([^\]]*\))\]/g;
const HEX = /(?<![\w&/#-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;
const COLOR_FN = /\b(?:rgb|rgba|hsl|hsla|oklch)\(\s*\d/;
const INLINE_STYLE = /style=\{\{[^}]*?:\s*(?:['"`][^'"`$]*['"`]|-?\d)/;
const IMPORTANT_CSS = /!important/;
// Tailwind's important prefix (!text-red-500, md:!p-0). Only counted inside a string,
// because the same shape outside one is JavaScript's "not" (!hasOpenSeat(...)).
const IMPORTANT_TW = /(?<=^|[\s"'`])(?:[a-z0-9-]+:)*!-?[a-z][\w-]*/g;
const SUPPRESS = /eslint-disable|@ts-ignore|@ts-expect-error|stylelint-disable|biome-ignore/;
// A color class from Tailwind's default palette (bg-blue-500, dark:text-sky-400/50).
const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const DEFAULT_COLOR = new RegExp(
  `(?<![\\w-])(?:[a-z0-9-]+:)*!?(?:bg|text|border(?:-[xytrbl])?|ring(?:-offset)?|outline|decoration|divide|from|via|to|fill|stroke|shadow|accent|caret|placeholder)-(${PALETTE})-(?:50|[1-9]00|950)(?:/\\d+)?(?![\\w-])`,
  'g',
);
const BUILT_IN = new Set(['white', 'black', 'transparent', 'current', 'inherit', 'currentColor']);

/** Plain HTML elements the app already wraps, keyed by the primitive's file name. */
const PRIMITIVES: Record<string, string[]> = {
  button: ['button'],
  input: ['input'],
  select: ['select'],
  textarea: ['textarea'],
  dialog: ['dialog'],
  checkbox: ['input type="checkbox"'],
};

export function availablePrimitives(root: string, cfg: Config): Map<string, string> {
  const found = new Map<string, string>(); // element -> import path
  if (!cfg.componentsDir) return found;
  const dir = join(root, cfg.componentsDir);
  if (!existsSync(dir)) return found;
  for (const f of readdirSync(dir)) {
    const name = basename(f, extname(f));
    for (const el of PRIMITIVES[name] ?? []) {
      found.set(el.split(' ')[0], `${cfg.componentsDir}/${name}`);
    }
  }
  return found;
}

export interface AppColors {
  /** Color names the app's theme defines (brand, cardinal-red, primary). */
  own: string[];
  /** Default palettes the theme redefines, so they are the app's own (blue when it sets --color-blue-500). */
  redefined: Set<string>;
  /** Default palettes the app's code already uses, not counting the lines this change added. */
  used: Set<string>;
}

/** Top-level keys of every `colors: { ... }` object in a Tailwind config. */
function configColorKeys(text: string): string[] {
  const keys: string[] = [];
  for (const m of text.matchAll(/\bcolors\s*:\s*\{/g)) {
    let depth = 1;
    let top = '';
    let quote: string | null = null;
    for (let i = m.index + m[0].length; i < text.length && depth > 0; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
      if (depth === 1 && c !== '}') top += c;
    }
    for (const k of top.matchAll(/(?:^|[,{\s])(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$-]*))\s*:/g)) keys.push(k[1] ?? k[2] ?? k[3]);
  }
  return keys;
}

/** What the app's own theme says about colors. Null when it defines none, so the default palette is its palette. */
export function appColors(root: string, cfg: Config, added: AddedLine[] = []): AppColors | null {
  const files = (tryGit(root, ['ls-files', '-co', '--exclude-standard']) ?? '').split('\n').filter(Boolean);
  const read = (f: string) => {
    try {
      return statSync(join(root, f)).size < 512_000 ? readFileSync(join(root, f), 'utf8') : '';
    } catch {
      return '';
    }
  };
  const names = new Set<string>();
  for (const f of files.filter((f) => cfg.themeFiles.some((p) => matchesGlob(f, p)))) {
    const text = read(f);
    if (/\.(s?css)$/.test(f)) for (const m of text.matchAll(/--color-([\w-]+)\s*:/g)) names.add(m[1]);
    else for (const k of configColorKeys(text)) names.add(k);
  }
  const family = new RegExp(`^(${PALETTE})(?:-\\d+)?$`);
  const redefined = new Set([...names].map((n) => family.exec(n)?.[1]).filter((x): x is string => !!x));
  const own = [...names].filter((n) => !family.test(n) && !BUILT_IN.has(n) && n !== '*' && n !== 'DEFAULT');
  if (!own.length) return null;

  const addedHere = new Map<string, Set<string>>();
  for (const l of added) addedHere.set(l.file, (addedHere.get(l.file) ?? new Set()).add(l.text.trim()));
  const used = new Set<string>();
  const code = (f: string) => (isUiFile(f, cfg) || /\.(m?[jt]s)$/.test(f)) && !cfg.uiExclude.some((p) => matchesGlob(f, p));
  for (const f of files.filter(code)) {
    const text = read(f);
    if (!DEFAULT_COLOR.test(text)) continue;
    DEFAULT_COLOR.lastIndex = 0;
    const mine = addedHere.get(f);
    for (const line of text.split('\n')) {
      if (mine?.has(line.trim())) continue;
      for (const m of line.matchAll(DEFAULT_COLOR)) used.add(m[1]);
    }
  }
  DEFAULT_COLOR.lastIndex = 0;
  return { own, redefined, used };
}

export function fastChecks(lines: AddedLine[], root: string, cfg: Config, removed: Map<string, string> = new Map()): CodeFinding[] {
  const primitives = availablePrimitives(root, cfg);
  const findings: CodeFinding[] = [];
  const push = (l: AddedLine, f: Omit<CodeFinding, 'file' | 'line' | 'text'>) =>
    findings.push({ ...f, file: l.file, line: l.line, text: l.text.trim().slice(0, 200) });
  const inTheme = (file: string) => cfg.themeFiles.some((p) => matchesGlob(file, p));
  // A static site's build can inline its theme CSS into every page's <style>. Those
  // copies are the theme's own lines, not new raw values on the page.
  const themeAdded = new Set(lines.filter((l) => inTheme(l.file)).map((l) => l.text.trim()).filter(Boolean));
  let colors: AppColors | null | undefined;

  for (const l of lines) {
    if (!isUiFile(l.file, cfg)) continue;
    const isTheme = inTheme(l.file) || (extname(l.file) === '.html' && themeAdded.has(l.text.trim()));
    const isPrimitive = !!cfg.componentsDir && l.file.startsWith(cfg.componentsDir + '/');
    const isCss = /\.(s?css)$/.test(l.file);
    // A snippet that was also on a removed line of the same file was moved, not added.
    const wasThere = (snippet: string) => removed.get(l.file)?.includes(snippet) ?? false;
    const code = l.text;

    if (SUPPRESS.test(code)) {
      push(l, {
        rule: 'suppression',
        severity: 'warn',
        problem: 'Adds a comment that silences a check.',
        fix: 'Fix the cause instead of silencing it, or explain why the check is wrong here.',
      });
    }
    if (isTheme) continue;

    const twImportant = isCss ? [] : [...code.matchAll(IMPORTANT_TW)].filter((m) => insideString(code, m.index) && !wasThere(m[0]));
    const cssImportant = IMPORTANT_CSS.test(code) && !wasThere('!important');
    if (twImportant.length || cssImportant) {
      push(l, {
        rule: 'important',
        severity: 'block',
        problem: 'Forces a style with !important, which hides the real conflict.',
        fix: 'Remove the override and fix the class or component that conflicts.',
      });
    }
    if (isPrimitive) continue;

    const palette = [...code.matchAll(DEFAULT_COLOR)].filter((m) => (isCss ? /@apply\b/.test(code) : insideString(code, m.index)) && !wasThere(m[0]));
    if (palette.length) {
      colors ??= appColors(root, cfg, lines);
      const strays = colors ? palette.filter((m) => !colors!.redefined.has(m[1]) && !colors!.used.has(m[1])) : [];
      if (strays.length) {
        const fams = [...new Set(strays.map((m) => m[1]))];
        push(l, {
          rule: 'default-palette',
          severity: 'block',
          problem: `${strays.map((m) => `\`${m[0]}\``).join(', ')} ${strays.length > 1 ? 'are' : 'is'} from Tailwind's default palette. This app has its own colors and uses no ${fams.join(' or ')} anywhere else.`,
          fix: `Use one of the theme's colors instead (${colors!.own.slice(0, 8).join(', ')}), or add this color to the theme.`,
        });
      }
    }

    for (const m of code.matchAll(ARBITRARY)) {
      if (wasThere(m[0])) continue;
      push(l, {
        rule: 'one-off-value',
        severity: 'block',
        problem: `\`${m[0]}\` is a one-off value instead of one from the theme.`,
        fix: 'Use the nearest theme class (for example text-sm instead of text-[14px]) or add the value to the theme.',
      });
    }
    const hexes = [...code.matchAll(HEX)].filter((m) => !code.includes(`-[${m[0]}`) && !wasThere(m[0]));
    const colorFn = COLOR_FN.exec(code);
    ARBITRARY.lastIndex = 0;
    if (hexes.length || (colorFn && !ARBITRARY.test(code) && !wasThere(colorFn[0]))) {
      ARBITRARY.lastIndex = 0;
      push(l, {
        rule: 'hard-coded-color',
        severity: 'block',
        problem: `Hard-coded color${hexes.length ? ` ${hexes.map((m) => m[0]).join(', ')}` : ''}.`,
        fix: 'Use a theme color class or CSS variable so it follows light and dark mode.',
      });
    }
    const inline = isCss ? null : INLINE_STYLE.exec(code);
    if (inline && !wasThere(inline[0])) {
      push(l, {
        rule: 'inline-style',
        severity: 'block',
        problem: 'Inline style with a fixed value.',
        fix: 'Use theme classes. Inline styles are for values computed at runtime only.',
      });
    }
    if (!isCss) {
      for (const [el, importPath] of primitives) {
        const tag = new RegExp(`<${el}(?=[\\s>/])[^>]*`).exec(code);
        if (tag && !wasThere(tag[0])) {
          push(l, {
            rule: 'plain-element',
            severity: 'block',
            problem: `Plain <${el}> where the app has its own component.`,
            fix: `Use the component from ${importPath}.`,
          });
        }
      }
    }
  }
  return findings;
}
