import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { restrictToPrFiles } from './follow-up';

// The restriction over REAL `git diff` output: which section git writes for a revert, a rename it
// guessed or a mode change is git's choice, and a hand-written fixture only repeats our guess of it.
let repo: string;
const git = (...args: string[]): string =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_EMAIL: 't@t', GIT_AUTHOR_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
const write = (p: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
  fs.writeFileSync(path.join(repo, p), text);
};
const commit = (message: string): string => {
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', message);
  return git('rev-parse', 'HEAD').trim();
};
const lines = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('');
// The three compares a follow-up run reads, restricted.
const restricted = (since: string): ReturnType<typeof restrictToPrFiles> =>
  restrictToPrFiles(git('diff', `${since}...pr`), git('diff', 'main...pr'), git('diff', `main...${since}`));

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-follow-up-git-'));
  git('init', '-q', '-b', 'main');
  write('src/util.ts', 'export const one = 1;\n');
  write('src/main.ts', 'export const main = (): number => 1;\n');
  write('src/name.ts', lines(1, 30));
  write('dir b/run.sh', '#!/bin/sh\necho run\n');
  commit('base');
  git('checkout', '-q', '-b', 'pr');
});
afterEach(() => fs.rmSync(repo, { force: true, recursive: true }));

describe("restrictToPrFiles over real git output — a fix that takes a file out of the PR's head diff", () => {
  it('a revert to the base content and a deleted new file are the author`s work, and both are reviewed', () => {
    write('src/util.ts', 'export const one = 1;\nexport const helper = (): number => 2;\n');
    write('src/main.ts', "import { helper } from './util';\nexport const main = (): number => helper();\n");
    write('migrations/0042.sql', 'ALTER TABLE t ADD COLUMN c int;\n');
    const since = commit('work');
    git('checkout', '-q', 'main', '--', 'src/util.ts');
    git('rm', '-q', 'migrations/0042.sql');
    fs.appendFileSync(path.join(repo, 'src/main.ts'), '// still calls helper()\n');
    commit('fix');

    expect(git('diff', '--name-only', 'main...pr').trim()).toBe('src/main.ts'); // what the head diff alone knows
    const r = restricted(since);
    expect(r.kept).toEqual(['migrations/0042.sql', 'src/main.ts', 'src/util.ts']);
    expect(r.dropped).toEqual([]);
    expect(r.diff).toContain('-export const helper');
    expect(r.diff).toContain('-ALTER TABLE t');
  });

  it('a rename the fix undoes', () => {
    git('mv', 'src/name.ts', 'src/renamed.ts');
    const since = commit('rename');
    git('mv', 'src/renamed.ts', 'src/name.ts');
    commit('undo it');
    expect(git('diff', 'main...pr')).toBe('');
    expect(restricted(since).kept).toEqual(['src/name.ts']);
  });

  it('a file only the base merge brought in is still dropped', () => {
    write('src/main.ts', 'export const main = (): number => 2;\n');
    const since = commit('work');
    git('checkout', '-q', 'main');
    write('src/util.ts', 'export const one = 11;\n');
    write('vendor/new.ts', 'export {};\n');
    commit('base moves');
    git('checkout', '-q', 'pr');
    git('merge', '-q', '--no-edit', 'main');
    write('src/main.ts', 'export const main = (): number => 3;\n');
    commit('fix');
    expect(restricted(since)).toMatchObject({ dropped: ['src/util.ts', 'vendor/new.ts'], kept: ['src/main.ts'] });
  });

  // git pairs the deleted file with a similar new one, so the deletion has no section of its own.
  it('a deleted PR file that git shows as a rename into a file from the base merge', () => {
    write('src/draft.ts', lines(100, 160));
    const since = commit('work');
    git('checkout', '-q', 'main');
    write('vendor/similar.ts', `${lines(100, 160)}// from the base\n`);
    commit('base adds a similar file');
    git('checkout', '-q', 'pr');
    git('merge', '-q', '--no-edit', 'main');
    git('rm', '-q', 'src/draft.ts');
    commit('drop the draft');
    const r = restricted(since);
    expect(r.diff).toContain('rename from src/draft.ts\nrename to vendor/similar.ts\n');
    expect(r.dropped).toEqual([]);
  });
});

describe('restrictToPrFiles over real git output — a file name that starts or ends with a space', () => {
  // A text section's path is read trimmed (diff.ts pathOfSection), so the header-only path must be too.
  it('a mode change alone keeps the file the PR edited', () => {
    write('src/run ', '#!/bin/sh\necho run\n');
    write(' lead.sh', '#!/bin/sh\necho lead\n');
    const since = commit('work');
    for (const name of ['src/run ', ' lead.sh']) {
      git('update-index', '--chmod=+x', name);
      fs.chmodSync(path.join(repo, name), 0o755);
    }
    commit('fix');
    expect(git('diff', `${since}...pr`)).not.toMatch(/^(?:---|\+\+\+) /m);
    expect(restricted(since)).toMatchObject({ dropped: [], kept: ['lead.sh', 'src/run'] });
  });
});

describe('restrictToPrFiles over real git output — a directory whose name holds ` b/`', () => {
  it('a section with no ---/+++ line (mode, empty file, binary) still names its own path', () => {
    write('dir b/run.sh', '#!/bin/sh\necho run\necho more\n');
    write('dir b/logo.bin', '\0\x01');
    const since = commit('work');
    git('checkout', '-q', 'main');
    write('dir b/base.bin', '\0\x07');
    commit('base adds a binary');
    git('checkout', '-q', 'pr');
    git('merge', '-q', '--no-edit', 'main');
    git('update-index', '--chmod=+x', 'dir b/run.sh');
    fs.chmodSync(path.join(repo, 'dir b/run.sh'), 0o755);
    write('dir b/logo.bin', '\0\x02');
    write('dir b/empty.txt', '');
    commit('fix');
    const range = git('diff', `${since}...pr`);
    expect(range).toContain('diff --git a/dir b/run.sh b/dir b/run.sh\nold mode 100644\nnew mode 100755\n');
    expect(range).not.toMatch(/^(?:---|\+\+\+) /m);
    expect(restricted(since)).toMatchObject({ dropped: ['dir b/base.bin'], kept: ['dir b/empty.txt', 'dir b/logo.bin', 'dir b/run.sh'] });
  });
});
