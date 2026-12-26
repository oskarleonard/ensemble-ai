import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReviewModeResult } from './modes/review';
import type { WorktreeSession } from './modes/review/worktree-run';

// The PR DISCUSSION at the CLI seam (cli.ci-evidence.test.ts's harness): the engine, the claude layer,
// the worktree and the re-judging commands are mocked, and every `gh` call is scripted. Under test is the
// wiring: who is handed the discussion, who never is, and what a failed fetch does.
const VOICES = vi.hoisted(() => {
  const p = `${process.env.TMPDIR ?? '/tmp'}/ensemble-cli-conversation-${process.pid}-voices.json`;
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
}));
vi.mock('./modes/review/regate', async (importActual) => ({
  ...(await importActual<typeof import('./modes/review/regate')>()),
  runRegate: vi.fn(),
}));
vi.mock('./modes/review/reseat', async (importActual) => ({
  ...(await importActual<typeof import('./modes/review/reseat')>()),
  checkReseat: vi.fn(() => ({ headSha: 'a'.repeat(40), split: { baseSha: null } })),
  runReseat: vi.fn(),
}));
vi.mock('./modes/review/reparse-seat', async (importActual) => ({
  ...(await importActual<typeof import('./modes/review/reparse-seat')>()),
  checkReparse: vi.fn(() => ({ findings: [] })),
  runReparseSeat: vi.fn(),
}));

import { execFileSync } from 'node:child_process';

import { main } from './cli';
import { runReviewMode } from './modes/review';
import { persistGatePacket } from './modes/review/gate-hunks';
import { runRegate } from './modes/review/regate';
import { runReparseSeat } from './modes/review/reparse-seat';
import { runReseat } from './modes/review/reseat';
import { runClaudeProducer, runClaudeReviewLayer } from './modes/review/self-contained';
import { openWorktree } from './modes/review/worktree-run';

const mockRun = vi.mocked(runReviewMode);
const mockExec = vi.mocked(execFileSync);
const mockLayer = vi.mocked(runClaudeReviewLayer);

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const TIP = 'c'.repeat(40);
const URL = 'https://github.com/octo/widgets/pull/7';
const DIFF = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+y\n';
const SAID = 'The retry has no upper bound.';

const synthesis = { agreements: [], bottomLine: 'ok', by: 'claude', degraded: false, disagreements: [], ok: true, raw: null, summary: 's' };
const engineResult = {
  acquired: {
    baseRef: null, baseSha: null, canonicalDigest: 'sha256:x',
    coverage: { files: [], includedBytes: 0, includedFiles: 0, omittedFiles: 0, totalBytes: 0, totalFiles: 0 },
    diff: '', files: [], headSha: HEAD, mode: 'pr', rawDiff: '', repoId: 'octo/widgets',
  },
  blocked: false,
  pinnedDiff: DIFF,
  prompt: 'PACKET PROMPT',
  reviews: [
    {
      findings: [], packet: { complete: true, manifest: [] }, reviewer: { effort: 'high', model: 'm', vendor: 'v' }, reviewerId: 'codex', runId: 'r', summary: 's',
      terminalState: 'reviewed',
    },
  ],
  secretScan: { blocked: false, inlineSecrets: [], inlineSecretsAllowlisted: [], inlineSecretsOmitted: [], overridden: false, sensitivePaths: [], sensitivePathsTracked: [] },
} as unknown as ReviewModeResult;

const DISCUSSION = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        author: { login: 'alice' },
        comments: { nodes: [{ author: { login: 'bob' }, body: SAID, url: `${URL}#issuecomment-1` }], totalCount: 1 },
        reviews: { nodes: [], totalCount: 0 },
        reviewThreads: { nodes: [], totalCount: 0 },
        url: URL,
      },
    },
  },
});
let discussion: () => string;
const ghCalls = (): string[] => mockExec.mock.calls.map((c) => ((c[1] ?? []) as string[]).join(' '));
const graphqlCalls = (): string[] => ghCalls().filter((c) => c.startsWith('api graphql'));
const errors = (): string[] => vi.mocked(console.error).mock.calls.map((c) => String(c[0]));
const discussionLines = (): string[] => errors().filter((l) => l.includes('PR discussion:'));

let out: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-cli-conversation-'));
  discussion = () => DISCUSSION;
  vi.mocked(runClaudeProducer).mockClear();
  mockRun.mockReset().mockResolvedValue(engineResult);
  mockLayer.mockReset().mockResolvedValue({
    claudeReview: { findings: [], ok: true, summary: 's', voiceId: 'claude' }, claudeSpawned: true, gateSpawned: true, gateTrailWritten: true, gateVerdicts: [], modelLabel: 'opus', synthesis,
  } as unknown as Awaited<ReturnType<typeof runClaudeReviewLayer>>);
  mockExec.mockReset().mockImplementation(((cmd: string, args: readonly string[] = []) => {
    const a = args.join(' ');
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'graphql') return discussion();
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return a.includes('headRefOid') ? JSON.stringify({ headRefOid: HEAD }) : JSON.stringify({ body: 'b', title: 't' });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') return 'octo/widgets\n';
    if (cmd === 'gh' && a.includes('/check-runs')) return JSON.stringify({ check_runs: [] });
    if (cmd === 'gh' && a.includes('/status')) return JSON.stringify({ statuses: [] });
    if (cmd === 'gh' && a.includes('/pulls/')) return JSON.stringify({ base: BASE, head: HEAD });
    if (cmd === 'gh' && a.includes('/compare/')) return DIFF;
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'diff') return DIFF;
    throw new Error(`unexpected exec: ${cmd} ${a}`);
  }) as unknown as typeof execFileSync);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  fs.rmSync(out, { force: true, recursive: true });
  fs.rmSync(VOICES, { force: true });
  vi.restoreAllMocks();
});

describe('review — the discussion reaches the gate and nobody else', () => {
  it('fetches it once, hands it to the claude layer, and keeps it from the packet and the producer', async () => {
    expect(await main(['review', URL, '--out', out])).toBe(0);
    expect(graphqlCalls()).toHaveLength(1);
    expect(mockLayer.mock.calls[0][0].conversation).toMatchObject({ author: 'alice', items: [{ key: 'C1', text: SAID }], pr: 7, repoSlug: 'octo/widgets' });
    expect(discussionLines()).toEqual([expect.stringContaining('1 PR comment(s)')]);
    expect(JSON.stringify(mockRun.mock.calls)).not.toContain(SAID);
    expect(JSON.stringify(vi.mocked(runClaudeProducer).mock.calls)).not.toContain(SAID);
  });

  it('a bare --pr resolves the repo from the cwd', async () => {
    expect(await main(['review', '--pr', '7', '--out', out])).toBe(0);
    expect(graphqlCalls()[0]).toContain('owner=octo');
    expect(mockLayer.mock.calls[0][0].conversation).toBeDefined();
  });

  it.each([
    ['--no-pr-conversation', ['review', URL, '--no-pr-conversation']],
    ['a source that is not a PR', ['review', '--working-tree']],
    ['--no-claude, which runs no gate', ['review', URL, '--no-claude']],
  ])('%s fetches nothing and says nothing', async (_name, args) => {
    await main([...args, '--out', out]);
    expect(graphqlCalls()).toEqual([]);
    expect(discussionLines()).toEqual([]);
    for (const c of mockLayer.mock.calls) expect(c[0].conversation).toBeUndefined();
  });

  it('a failed fetch is ONE loud line: no clause, same exit code', async () => {
    discussion = () => {
      throw Object.assign(new Error('gh failed'), { stderr: 'gh: HTTP 403 — forbidden' });
    };
    expect(await main(['review', URL, '--out', out])).toBe(0);
    expect(mockLayer.mock.calls[0][0].conversation).toBeUndefined();
    expect(discussionLines()).toEqual([expect.stringMatching(/unavailable \(gh: HTTP 403.*no finding can be marked as already raised/)]);
  });

  it('the layer also gets the base facts: the settler control run needs the branch point the gate computes from them', async () => {
    const session: WorktreeSession = {
      baseRef: 'main', baseSha: BASE, baseTip: TIP, dir: path.join(out, 'head'), headFetchedBySha: false, headSha: HEAD, readableSurface: () => [], reap: () => {},
      strippedInstructionFiles: [],
    };
    vi.mocked(openWorktree).mockReturnValue(session);
    await main(['review', URL, '--repo', out, '--out', path.join(out, 'trail')]);
    expect(mockLayer.mock.calls[0][0]).toMatchObject({ base: { ref: 'main', sha: BASE, tip: TIP }, worktree: session.dir });
  });

  it.each(['review', 'security', 'regate', 'reseat'])('%s --help documents --no-pr-conversation', async (cmd) => {
    expect(await main([cmd, '--help'])).toBe(0);
    expect(vi.mocked(console.log).mock.calls.join('\n')).toContain('--no-pr-conversation');
  });
});

describe('regate and reseat judge with the inputs the review had', () => {
  const REGATE = { headSha: HEAD, ok: true, reviews: 1, synthesis, verdicts: [] };
  const HEALED = { egressDenials: [], evidenceDowngraded: false, fallbackReason: null, gate: REGATE, ok: true, realized: 'packet', review: { findings: [], ok: true, summary: 's', voiceId: 'claude' }, stampWritten: true };
  const commands: [string, string[], { mock: { calls: unknown[][] } }][] = [
    ['regate', ['regate', URL], vi.mocked(runRegate)],
    ['reseat --seat codex', ['reseat', URL, '--seat', 'codex'], vi.mocked(runReseat)],
    ['reseat --seat claude', ['reseat', URL, '--seat', 'claude'], vi.mocked(runReparseSeat)],
  ];
  beforeEach(() => {
    persistGatePacket(out, 'r1', { diff: DIFF, headSha: HEAD });
    vi.mocked(runRegate).mockReset().mockResolvedValue(REGATE as unknown as Awaited<ReturnType<typeof runRegate>>);
    vi.mocked(runReseat).mockReset().mockResolvedValue(HEALED as unknown as Awaited<ReturnType<typeof runReseat>>);
    vi.mocked(runReparseSeat).mockReset().mockResolvedValue(HEALED as unknown as Awaited<ReturnType<typeof runReparseSeat>>);
  });

  it.each(commands)('%s fetches the description and the discussion again', async (_name, args, fn) => {
    expect(await main([...args, '--out', out, '--run-id', 'r1'])).toBe(0);
    expect(fn.mock.calls[0][0]).toMatchObject({ conversation: { items: [{ text: SAID }] }, directive: 't\n\nb' });
  });

  it.each(commands)('%s --no-pr-conversation leaves the description alone', async (_name, args, fn) => {
    expect(await main([...args, '--out', out, '--run-id', 'r1', '--no-pr-conversation'])).toBe(0);
    expect(fn.mock.calls[0][0]).toMatchObject({ directive: 't\n\nb' });
    expect(fn.mock.calls[0][0]).not.toHaveProperty('conversation');
    expect(graphqlCalls()).toEqual([]);
  });
});
