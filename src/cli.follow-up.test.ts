import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewModeResult } from './modes/review';
import type { WorktreeSession } from './modes/review/worktree-run';

// `review --since` at the CLI seam (cli.pr-conversation.test.ts's harness): the engine, the claude
// layer and the worktree are mocked and every `gh` call is scripted. Under test: which reads happen,
// what the seats are handed, and that every failure is one line and exit 3, never a whole-PR review.
const VOICES = vi.hoisted(() => {
  const p = `${process.env.TMPDIR ?? '/tmp'}/ensemble-cli-follow-up-${process.pid}-voices.json`;
  process.env.ENSEMBLE_VOICES_FILE = p;
  return p;
});
vi.mock('./modes/review', () => ({ runReviewMode: vi.fn() }));
vi.mock('./modes/review/worktree-run', () => ({ openWorktree: vi.fn() }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('./modes/review/self-contained', async (importActual) => ({
  ...(await importActual<typeof import('./modes/review/self-contained')>()),
  runClaudeProducer: vi.fn(async () => null),
  runClaudeReviewLayer: vi.fn(),
  runIntegrationStage: vi.fn(async () => null),
}));

import { execFileSync } from 'node:child_process';

import { main } from './cli';
import { runReviewMode } from './modes/review';
import { FOLLOW_UP_NO_RECEIPT, SINCE_NEEDS_PR_URL } from './modes/review/follow-up';
import { runClaudeProducer, runClaudeReviewLayer, runIntegrationStage } from './modes/review/self-contained';
import { openWorktree } from './modes/review/worktree-run';

const mockRun = vi.mocked(runReviewMode);
const mockExec = vi.mocked(execFileSync);
const mockLayer = vi.mocked(runClaudeReviewLayer);

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const SINCE = 'c'.repeat(40);
const URL = 'https://github.com/octo/widgets/pull/7';
const FOLLOW_UP = { hasMerge: false, sinceSha: SINCE };

const section = (p: string, at: number): string => `diff --git a/${p} b/${p}\nindex 1111111..2222222 100644\n--- a/${p}\n+++ b/${p}\n@@ -${at} +${at} @@\n-old\n+new\n`;
const PR_DIFF = section('src/a.ts', 10) + section('src/b.ts', 3);
const FIX = section('src/a.ts', 20);

const answer = (over: Record<string, unknown> = {}): string => JSON.stringify({ base: SINCE, parents: [1], status: 'ahead', ...over });
// What the scripted `gh` answers; each test bends one of them.
let gh: { compare: () => string; meta: () => string; range: () => string };

const verdict = (over: Record<string, unknown>): Record<string, unknown> => ({
  anchorSide: 'new', effectiveVerdict: 'agree', file: 'src/a.ts', postableBody: 'The value is stale.', postableClass: 'bug', postableFix: 'keep', postableStatus: 'postable',
  postableSuggestion: null, rawVerdict: 'agree', reason: 'grounded', rescoredSeverity: null, resolved: true, reviewer: 'codex', severity: 'medium', title: 'Stale value', tldr: null, ...over,
});
const synthesis = { agreements: [], bottomLine: 'ok', by: 'claude', degraded: false, disagreements: [], ok: true, raw: null, summary: 's' };
const engineResult = {
  acquired: {
    baseRef: null, baseSha: null, canonicalDigest: 'sha256:x',
    coverage: { files: [], includedBytes: 0, includedFiles: 0, omittedFiles: 0, totalBytes: 0, totalFiles: 0 },
    diff: '', files: [], headSha: HEAD, mode: 'pr', rawDiff: '', repoId: 'octo/widgets',
  },
  blocked: false,
  pinnedDiff: FIX,
  prompt: 'PACKET PROMPT',
  receiptError: FOLLOW_UP_NO_RECEIPT,
  reviews: [
    { findings: [], packet: { complete: true, manifest: [] }, reviewer: { effort: 'high', model: 'm', vendor: 'v' }, reviewerId: 'codex', runId: 'r', summary: 's', terminalState: 'reviewed' },
  ],
  secretScan: { blocked: false, inlineSecrets: [], inlineSecretsAllowlisted: [], inlineSecretsOmitted: [], overridden: false, sensitivePaths: [], sensitivePathsTracked: [] },
} as unknown as ReviewModeResult;

const ghCalls = (): string[] => mockExec.mock.calls.map((c) => ((c[1] ?? []) as string[]).join(' '));
const errors = (): string[] => vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
const printed = (): string => vi.mocked(console.log).mock.calls.join('\n');
let staged: string[];

let out: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-cli-follow-up-'));
  gh = { compare: () => answer(), meta: () => JSON.stringify({ base: BASE, baseRef: 'main', head: HEAD }), range: () => FIX };
  staged = [];
  vi.mocked(runClaudeProducer).mockClear();
  vi.mocked(runIntegrationStage).mockClear();
  mockRun.mockReset().mockResolvedValue(engineResult);
  mockLayer.mockReset().mockResolvedValue({
    claudeReview: { findings: [], ok: true, summary: 's', voiceId: 'claude' }, claudeSpawned: true, gateSpawned: true, gateTrailWritten: true, gateVerdicts: [], modelLabel: 'opus', synthesis,
  } as unknown as Awaited<ReturnType<typeof runClaudeReviewLayer>>);
  mockExec.mockReset().mockImplementation(((cmd: string, args: readonly string[] = [], opts: { input?: string } = {}) => {
    const a = args.join(' ');
    if (cmd !== 'gh') throw new Error(`unexpected exec: ${cmd} ${a}`);
    if (a.includes(`/compare/${BASE}...${HEAD}`)) return PR_DIFF;
    if (a.includes('/compare/')) return a.includes('--jq') ? gh.compare() : gh.range();
    if (args[1] === 'graphql') return JSON.stringify({ data: { repository: { pullRequest: null } } });
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ body: 'b', title: 't' });
    if (a.includes('/check-runs')) return JSON.stringify({ check_runs: [] });
    if (a.includes('/status')) return JSON.stringify({ statuses: [] });
    if (a.includes('/reviews') && a.includes('POST')) return staged.push(String(opts.input)), JSON.stringify({ html_url: `${URL}#staged`, id: 1 });
    if (a.includes('/reviews')) return '[]';
    if (a.includes('.head.sha') && !a.includes('baseRef')) return HEAD;
    if (a.includes('/pulls/')) return gh.meta();
    throw new Error(`unexpected gh: ${a}`);
  }) as unknown as typeof execFileSync);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(out, { force: true, recursive: true });
  fs.rmSync(VOICES, { force: true });
  vi.restoreAllMocks();
});
const review = (...args: string[]): Promise<number> => main(['review', ...args, '--out', out]);

describe('review --since — the reviewed diff', () => {
  it('resolves a short SHA once and hands the engine the range, cut to the PR files', async () => {
    gh.range = () => FIX + section('vendor/from-base.ts', 1);
    expect(await review(URL, '--since', 'CCCCCCC')).toBe(0);
    const compares = ghCalls().filter((c) => c.includes('/compare/'));
    expect(compares).toHaveLength(3); // the PR's own diff, the one JSON read, the range diff
    expect(compares.filter((c) => c.includes('--jq'))).toEqual([expect.stringContaining(`/compare/ccccccc...${HEAD}`)]);
    expect(compares.at(-1)).toContain(`/compare/${SINCE}...${HEAD}`);
    expect(mockRun.mock.calls[0][0]).toMatchObject({ diffMode: 'pr', diffText: FIX, followUp: FOLLOW_UP, headShaOverride: HEAD });
    expect(errors()).toContainEqual(expect.stringMatching(/1 file\(s\) in the range are not in the pull request's diff and are NOT reviewed: vendor\/from-base\.ts/));
  });

  it('a merge in the range reaches the prompts', async () => {
    gh.compare = () => answer({ parents: [1, 2] });
    expect(await review(URL, '--since', SINCE)).toBe(0);
    expect(mockRun.mock.calls[0][0].followUp).toEqual({ hasMerge: true, sinceSha: SINCE });
  });

  it('everything else stays bound to the PR: worktree, conventions, producer base, layer base', async () => {
    const session: WorktreeSession = {
      baseRef: 'main', baseSha: BASE, baseTip: null, dir: path.join(out, 'head'), headFetchedBySha: false, headSha: HEAD, readableSurface: () => [], reap: () => {}, strippedInstructionFiles: [],
    };
    vi.mocked(openWorktree).mockReturnValue(session);
    mockRun.mockImplementation(async (opts) => {
      opts.onPacketsReady?.({ headSha: HEAD, lensHandoff: { diff: FIX, scope: 'scope' }, parts: [], pinnedDiff: FIX, prompt: 'P', skeleton: 'skeleton' });
      return { ...engineResult, evidence: { egressDenials: [], fallbacks: [], intended: {}, realized: {}, sandboxProfiles: {} } } as unknown as ReviewModeResult;
    });
    expect(await review(URL, '--since', SINCE, '--repo', out, '--run-id', 'r1')).toBe(0);
    expect(vi.mocked(openWorktree).mock.calls[0][0]).toMatchObject({ baseRef: 'main', baseSha: BASE, headSha: HEAD });
    expect(mockRun.mock.calls[0][0]).toMatchObject({ followUp: FOLLOW_UP, worktree: { baseSha: BASE, headSha: HEAD } });
    const reader = mockRun.mock.calls[0][0].conventionReader;
    await reader?.read('CLAUDE.md');
    expect(ghCalls().some((c) => c.includes(`contents/CLAUDE.md?ref=${BASE}`))).toBe(true);
    for (const seat of [vi.mocked(runClaudeProducer), vi.mocked(runIntegrationStage), mockLayer]) expect(seat.mock.calls[0][0]).toMatchObject({ baseSha: BASE, followUp: FOLLOW_UP });
    expect(JSON.parse(fs.readFileSync(path.join(out, 'r1', 'evidence-manifest.json'), 'utf8'))).toMatchObject({ headSha: HEAD, sinceSha: SINCE });
  });

  it('without the flag there is no extra read and no follow-up anywhere', async () => {
    expect(await review(URL)).toBe(0);
    expect(ghCalls().filter((c) => c.includes('/compare/'))).toHaveLength(1);
    expect(mockRun.mock.calls[0][0].diffText).toBe(PR_DIFF);
    for (const args of [mockRun.mock.calls[0][0], mockLayer.mock.calls[0][0]]) expect(args).not.toHaveProperty('followUp');
    expect(printed()).not.toContain('  since:');
  });
});

describe('review --since — the printed summary', () => {
  it('one line names both short SHAs', async () => {
    expect(await review(URL, '--since', SINCE)).toBe(0);
    expect(printed().split('\n').filter((l) => l.startsWith('  since:'))).toEqual([expect.stringMatching(/FOLLOW-UP review.*ccccccc\.\.\.aaaaaaa/)]);
  });
});

describe('review --since — refusals: exit 3, one line, no review', () => {
  const refused = async (args: string[], message: RegExp | string): Promise<void> => {
    expect(await main(['review', ...args, '--out', out])).toBe(3);
    expect(errors()).toEqual([typeof message === 'string' ? expect.stringContaining(message) : expect.stringMatching(message)]);
    expect(mockRun).not.toHaveBeenCalled();
    expect(ghCalls().some((c) => c.startsWith('pr diff'))).toBe(false);
  };

  it.each([
    ['a bare PR number', ['--pr', '7']],
    ['a diff file', ['--diff-file', 'x.diff']],
    ['staged changes', ['--staged']],
    ['the working tree', ['--working-tree']],
    ['a commit range', ['--base', 'main']],
    ['no source at all', []],
  ])('%s has no PR head to compare with', async (_name, source) => {
    await refused([...source, '--since', SINCE], SINCE_NEEDS_PR_URL);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('a piped stdin is never read: a CI shell can hold one open that nothing writes to', async () => {
    const read = vi.spyOn(fs, 'readFileSync');
    await refused(['--since', SINCE], SINCE_NEEDS_PR_URL);
    expect(read.mock.calls.filter((c) => c[0] === 0)).toEqual([]);
  });

  it.each([
    ['a branch name', ['--since', 'main'], /7 to 40 hex/],
    ['an empty value', ['--since', ''], /7 to 40 hex/],
    ['--holistic', ['--since', SINCE, '--holistic'], /--holistic/],
    ['--product-docs', ['--since', SINCE, '--product-docs', 'docs.md'], /--product-docs/],
  ])('%s is refused before any read', async (_name, flags, message) => {
    await refused([URL, ...flags], message);
    expect(mockExec).not.toHaveBeenCalled();
  });

  it('--product-docs with --no-product runs no product seat, so it is allowed', async () => {
    fs.writeFileSync(path.join(out, 'docs.md'), 'x');
    expect(await review(URL, '--since', SINCE, '--product-docs', path.join(out, 'docs.md'), '--no-product')).toBe(0);
  });

  const failing = (stderr: string) => () => {
    throw Object.assign(new Error('gh failed'), { stderr });
  };
  it.each<[string, () => void, RegExp]>([
    ['identical', () => (gh.compare = () => answer({ parents: [], status: 'identical' })), /nothing new since ccccccc$/],
    ['diverged', () => (gh.compare = () => answer({ status: 'diverged' })), /history was rewritten since ccccccc.*full review/],
    ['behind', () => (gh.compare = () => answer({ status: 'behind' })), /history was rewritten since ccccccc.*full review/],
    ['an unreadable compare', () => (gh.compare = () => '<html>'), /compare answer since ccccccc is not JSON/],
    ['a failed compare', () => (gh.compare = failing('gh: Not Found (HTTP 404)')), /compare\/ccccccc\.\.\.aaaaaaa` failed: gh: Not Found \(HTTP 404\)/],
    ['a failed range diff', () => (gh.range = failing('gh: HTTP 502')), /failed: gh: HTTP 502/],
    ['only base-merge files in the range', () => (gh.range = () => section('vendor/from-base.ts', 1)), /no author changes since ccccccc \(the range holds only commits merged from the base branch\)/],
    ['an empty range diff', () => (gh.range = () => ''), /no author changes since ccccccc/],
    ['unresolved PR SHAs, which without --since fall back to `gh pr diff`', () => (gh.meta = failing('gh: HTTP 500')), /--since needs the PR's base and head SHAs.*HTTP 500/],
  ])('%s', async (_name, arrange, message) => {
    arrange();
    await refused([URL, '--since', SINCE], message);
  });

  it('security refuses it', async () => {
    expect(await main(['security', URL, '--since', SINCE])).toBe(3);
    expect(errors()).toEqual([expect.stringMatching(/`review` only/)]);
  });
  it.each(['probe', 'diff'])('%s does not know the flag', async (cmd) => {
    expect(await main([cmd, URL, '--since', SINCE])).toBe(3);
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('review --help documents it', async () => {
    expect(await main(['review', '--help'])).toBe(0);
    expect(printed()).toContain('--since <sha>');
  });
});

describe('review --since --stage', () => {
  // Line 20 is in the follow-up range but not in the PR's diff: the fix put it back to the base.
  it("anchors inline only on the PR's own diff, and the JSON line records sinceSha", async () => {
    mockLayer.mockResolvedValue({
      claudeReview: { findings: [], ok: true, summary: 's', voiceId: 'claude' }, claudeSpawned: true, gateSpawned: true, gateTrailWritten: true,
      gateVerdicts: [verdict({ findingId: 'codex#1', line: 10 }), verdict({ findingId: 'codex#2', line: 20 })], modelLabel: 'opus', synthesis,
    } as unknown as Awaited<ReturnType<typeof runClaudeReviewLayer>>);
    await review(URL, '--since', SINCE, '--stage');
    expect(staged).toHaveLength(1);
    const payload = JSON.parse(staged[0]) as { body: string; comments: { line: number; path: string }[]; commit_id: string };
    expect(payload.commit_id).toBe(HEAD);
    expect(payload.comments.map((c) => [c.path, c.line])).toEqual([['src/a.ts', 10]]);
    expect(payload.body).toContain('src/a.ts:20');
    const line = JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0])) as Record<string, unknown>;
    expect(line).toMatchObject({ counts: { inline: 1, unanchored: 1 }, headSha: HEAD, receipt: { digest: null, path: null }, sinceSha: SINCE });
  });
});
