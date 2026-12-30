import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { persistReview, reviewDir } from '../../core/artifacts';
import type { ReviewerId, StoredReview } from '../../core/types';
import type { ReviewPacket, ReviewerConfig } from '../../core/types';
import type { ResolvedVoiceConfig, VoiceConfig } from '../brainstorm/types';
import type { VoiceRunResult } from '../brainstorm/voices';

import { persistGatePacket } from './gate-hunks';
import type { VoiceReview } from './synthesis';
import {
  CLAUDE_WORKTREE_REVIEW_TIMEOUT_MS,
  GATE_WORKTREE_TIMEOUT_MS,
  HOLISTIC_WORKTREE_TIMEOUT_MS,
  claudeLayerHasHigh,
  loadVoiceReviewsFromTrail,
  renderClaudeLayer,
  resolveReviewRoster,
  runClaudeReviewLayer,
  storedToVoiceReview,
  runClaudeProducer,
  runHolisticStage,
  runIntegrationStage,
  runProductStage,
} from './self-contained';
import { PRODUCT_DOCS } from './product-fixture';

const CFG: ResolvedVoiceConfig = { cmd: 'claude', effort: 'default', id: 'claude', model: 'default', vendor: 'anthropic' };
const HEAD = 'HEADSHA1';

const okRun = (raw: string): VoiceRunResult => ({ ok: true, raw, stderrTail: '', timedOut: false });

const CLAUDE_REVIEW = JSON.stringify({
  findings: [
    { body: 'b', confidence: 'high', evidence: { file: 'src/x.ts', line: 3 }, severity: 'medium', title: 'claude bug' },
  ],
  summary: 'claude read',
});
// The composite gate envelope (schemaVersion + synthesis prose + per-finding verdicts).
const GATE = JSON.stringify({
  schemaVersion: 1,
  synthesis: {
    agreements: [{ point: 'shared bug', voices: ['codex', 'claude'] }],
    bottomLine: 'fix then merge',
    disagreements: [],
  },
  verdicts: [
    { findingId: 'codex#1', reason: 'confirmed', verdict: 'agree' },
    { findingId: 'grok#1', reason: 'overstated', verdict: 'partial' },
    { findingId: 'claude#1', reason: 'could not ground', verdict: 'unverified' },
  ],
});

// The pinned covered diff the gate reads back; line 3 (new-side) is a unique, ≥16-non-ws line.
const GATE_DIFF = `diff --git a/src/x.ts b/src/x.ts
index 111..222 100644
--- a/src/x.ts
+++ b/src/x.ts
@@ -1,4 +1,5 @@
 export function x() {
   const a = compute();
+  const veryUniqueGroundingLineHere = a.value.length;
   return a;
 }
`;

// A stub claude runner that branches on the round (the gate prompt says "VERIFIED GATE").
function makeRunner(opts: {
  onGate?: () => VoiceRunResult | Promise<VoiceRunResult>;
  onReview?: () => VoiceRunResult | Promise<VoiceRunResult>;
} = {}) {
  const calls: Array<{ prompt: string; round: 'gate' | 'review' }> = [];
  const run = async (prompt: string): Promise<VoiceRunResult> => {
    const round = prompt.includes('VERIFIED GATE') ? 'gate' : 'review';
    calls.push({ prompt, round });
    if (round === 'gate') return (await opts.onGate?.()) ?? okRun(GATE);
    return (await opts.onReview?.()) ?? okRun(CLAUDE_REVIEW);
  };
  return { calls, run };
}

const PACKET: ReviewPacket = { complete: true, objective: 'o', pr: 0, repo: 'r', sections: [] };

function stored(id: ReviewerId, over: Partial<StoredReview> = {}): StoredReview {
  return {
    findings: [
      { body: 'b', confidence: 'high', evidence: { file: 'src/x.ts', line: 3 }, id: 'f1', severity: 'high', title: 'shared bug' },
    ],
    packet: { complete: true, manifest: [] },
    reviewer: { effort: 'high', model: 'm', vendor: id },
    reviewerId: id,
    runId: 'r',
    summary: `${id} summary`,
    terminalState: 'reviewed',
    ...over,
  };
}

// Write the core reviews + the pinned gate packet the way runReviewMode does, so the layer's
// gate can read them BACK from disk (the real contract: the core is persisted first).
function seedCoreTrail(baseDir: string, runId: string, reviews: StoredReview[]): void {
  for (const r of reviews) {
    const reviewer: ReviewerConfig = {
      cmd: (r.reviewerId ?? 'codex') as string,
      effort: r.reviewer.effort,
      id: (r.reviewerId ?? 'codex') as ReviewerId,
      model: r.reviewer.model,
      vendor: r.reviewer.vendor,
    };
    persistReview(baseDir, {
      findings: r.findings,
      packet: PACKET,
      prompt: 'PINNED PROMPT',
      raw: JSON.stringify({ findings: r.findings, summary: r.summary }),
      reviewer,
      runId,
      summary: r.summary,
      terminalState: r.terminalState,
    });
  }
  persistGatePacket(baseDir, runId, { diff: GATE_DIFF, headSha: HEAD });
}

function tmpTrail(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-sc-'));
}

afterEach(() => vi.restoreAllMocks());

describe('resolveReviewRoster — claude default-on, --no-claude opts out, --reviewers subsets', () => {
  it('no --reviewers → full core; claude on unless --no-claude', () => {
    expect(resolveReviewRoster(undefined, false)).toEqual({ claude: true, core: ['codex', 'grok'] });
    expect(resolveReviewRoster(undefined, true)).toEqual({ claude: false, core: ['codex', 'grok'] });
  });

  it('--reviewers subsets the roster; "claude" is a valid id', () => {
    expect(resolveReviewRoster(['codex'], false)).toEqual({ claude: false, core: ['codex'] });
    expect(resolveReviewRoster(['codex', 'claude'], false)).toEqual({ claude: true, core: ['codex'] });
    expect(resolveReviewRoster(['grok', 'claude'], false)).toEqual({ claude: true, core: ['grok'] });
  });

  it('--no-claude forces the Opus voice off even if "claude" is listed', () => {
    expect(resolveReviewRoster(['codex', 'claude'], true)).toEqual({ claude: false, core: ['codex'] });
  });

  it('fails closed on a typo', () => {
    expect(resolveReviewRoster(['codex', 'grokk'], false)).toMatchObject({ error: expect.stringContaining('grokk') });
  });

  it('"claude" alone is the claude-only roster: no core seat, the Opus layer on (2026-10-02)', () => {
    expect(resolveReviewRoster(['claude'], false)).toEqual({ claude: true, core: [] });
  });

  it('refuses a roster on which nothing would run (claude only + --no-claude)', () => {
    expect(resolveReviewRoster(['claude'], true)).toMatchObject({ error: expect.stringContaining('nothing would run') });
  });
});

describe('storedToVoiceReview', () => {
  it('maps terminalState → ok and carries findings/summary/voiceId', () => {
    expect(storedToVoiceReview(stored('codex'))).toMatchObject({ ok: true, voiceId: 'codex' });
    expect(storedToVoiceReview(stored('grok', { terminalState: 'failed-reviewer' })).ok).toBe(false);
  });
});

describe('runClaudeReviewLayer — 3-reviewer default, per-reviewer files, gate verdicts', () => {
  it('runs the Opus reviewer, writes every review.<id>.md, then gates the trail files', async () => {
    const base = tmpTrail();
    const runId = 'run1';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { calls, run } = makeRunner();
    const res = await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD,
      includeClaudeReviewer: true,
      reviewPrompt: 'REVIEW PROMPT PAYLOAD',
      run,
      runId,
    });
    expect(res.claudeReview?.ok).toBe(true);
    expect(res.claudeReview?.findings[0].title).toBe('claude bug');
    expect(res.synthesis.degraded).toBe(false);
    // one review call + one gate call
    expect(calls.map((c) => c.round)).toEqual(['review', 'gate']);
    // per-reviewer files + the pinned packet + the gate-verdicts trail all exist
    const dir = reviewDir(base, runId);
    for (const name of ['review.codex.md', 'review.grok.md', 'review.claude.md', 'review.claude.json', 'findings.claude.json', 'packet.gate.json', 'gate-verdicts.json']) {
      expect(fs.existsSync(path.join(dir, name)), name).toBe(true);
    }
    // the gate read all THREE voices back from disk → one verdict per finding, stable ids
    expect(res.gateTrailWritten).toBe(true);
    expect(res.gateVerdicts.map((v) => v.findingId).sort()).toEqual(['claude#1', 'codex#1', 'grok#1']);
    expect(res.synthesis.agreements[0].voices).toEqual(['codex', 'claude']);
    // per-reviewer review files are byte-identical before/after the gate pass (DC3)
    const codexJson = fs.readFileSync(path.join(dir, 'review.codex.json'), 'utf8');
    expect(JSON.parse(codexJson).findings[0].title).toBe('shared bug');
    // The producer SPAWNED, so the run may attest that it read the worktree.
    expect(res.claudeSpawned).toBe(true);
  });

  it('review.claude.json records the seat\'s stated advisor — "off" vs absent (inherit) — and the gate prompt never sees it', async () => {
    const readSeat = (base: string, runId: string) =>
      JSON.parse(fs.readFileSync(path.join(reviewDir(base, runId), 'review.claude.json'), 'utf8'));
    for (const [advisor, expected] of [['off', 'off'], [undefined, undefined]] as const) {
      const base = tmpTrail();
      const runId = 'run1';
      seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
      const { calls, run } = makeRunner();
      const res = await runClaudeReviewLayer({
        baseDir: base,
        claudeConfig: advisor === undefined ? CFG : { ...CFG, advisor },
        coreReviews: [stored('codex'), stored('grok')],
        expectedHeadSha: HEAD,
        includeClaudeReviewer: true,
        reviewPrompt: 'REVIEW PROMPT PAYLOAD',
        run,
        runId,
      });
      const seat = readSeat(base, runId);
      if (expected === undefined) expect(seat).not.toHaveProperty('advisor');
      else expect(seat.advisor).toBe(expected);
      expect(res.claudeReview?.advisor).toBe(expected);
      expect(calls.find((c) => c.round === 'gate')?.prompt).not.toContain('"advisor"');
    }
  });

  // `claudeSpawned` is what the run's REALIZED evidence for the `claude` seat is derived from, the
  // same way `gateSpawned` drives the `gate` seat's. A producer whose SPAWN threw (claude is not
  // installed; the capability fence refused an unfenceable read root) read NOTHING — attesting it
  // `worktree` would put a whole-project evidence claim in the posted footer and the evidence
  // manifest for a seat that never opened the tree. A seat that RAN and then timed out or replied
  // unparseably did reach the tree, so it stays honest at `worktree`.
  describe('claudeSpawned — fact, not intent', () => {
    const spawnedFor = async (
      onReview: () => VoiceRunResult | Promise<VoiceRunResult>
    ): Promise<boolean | undefined> => {
      const base = tmpTrail();
      const runId = 'spawn';
      seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
      const { run } = makeRunner({ onReview });
      const res = await runClaudeReviewLayer({
        baseDir: base,
        claudeConfig: CFG,
        coreReviews: [stored('codex'), stored('grok')],
        expectedHeadSha: HEAD,
        includeClaudeReviewer: true,
        reviewPrompt: 'REVIEW PROMPT PAYLOAD',
        run,
        runId,
        worktree: '/tmp/some-worktree',
      });
      return res.claudeSpawned;
    };

    it('false when the producer spawn THREW — the seat never existed', async () => {
      expect(
        await spawnedFor(() => {
          throw new Error('claude: command not found');
        })
      ).toBe(false);
    });

    it('true when the producer RAN but timed out or produced nothing usable', async () => {
      expect(await spawnedFor(() => ({ ok: false, raw: null, stderrTail: '', timedOut: true }))).toBe(true);
      expect(await spawnedFor(() => okRun('not json at all'))).toBe(true);
    });
  });

  // THE PRODUCER PROMPT under worktree evidence. `/code-review` hard-codes a structural-quality
  // lens, so handing it to a `security` run would silently drop the security-auditor objective
  // while still counting the seat as a completed reviewer.
  describe('the worktree producer prompt respects the review PROFILE', () => {
    // `extra` is how a CI-evidence test reaches the producer prompt: the layer is the ONLY path
    // from the CLI's gathered text to `renderCodeReviewSeatPrompt`, so it is the seam to pin.
    const producerPromptFor = async (
      profile: 'code' | 'security',
      extra: Partial<Parameters<typeof runClaudeReviewLayer>[0]> = {}
    ): Promise<string> => {
      const base = tmpTrail();
      const runId = `p-${profile}-${Object.keys(extra).join('-') || 'plain'}`;
      seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
      const { calls, run } = makeRunner();
      await runClaudeReviewLayer({
        baseDir: base,
        baseSha: 'b'.repeat(40),
        claudeConfig: CFG,
        ...extra,
        coreReviews: [stored('codex'), stored('grok')],
        expectedHeadSha: HEAD,
        includeClaudeReviewer: true,
        // The capability fence removed Bash, so the engine HANDS the seat the change.
        pinnedDiff: 'PINNED DIFF BODY',
        profile,
        reviewPrompt: 'SECURITY AUDITOR OBJECTIVE PAYLOAD',
        run,
        runId,
        worktree: '/tmp/some-worktree',
      });
      return calls.find((c) => c.round === 'review')?.prompt ?? '';
    };

    it('`code` takes the cold single-pass peer prompt over the whole project, diff materialized', async () => {
      const prompt = await producerPromptFor('code');
      expect(prompt).toContain('cold peer reviewer: ONE single-conversation review pass');
      expect(prompt.startsWith('/')).toBe(false);
      expect(prompt).toContain('/tmp/some-worktree');
      expect(prompt).toContain('PINNED DIFF BODY');
      // It is TOLD the range, but never asked to compute it — it has no shell.
      expect(prompt).toContain(`git diff ${'b'.repeat(40)}...${HEAD}`);
      expect(prompt).toMatch(/NO shell and NO network/);
    });

    it('`security` KEEPS its own objective and merely learns about the worktree', async () => {
      const prompt = await producerPromptFor('security');
      expect(prompt).not.toContain('/code-review');
      expect(prompt).toContain('SECURITY AUDITOR OBJECTIVE PAYLOAD');
      // It still gets whole-project evidence — just under the objective it was asked for.
      expect(prompt).toContain('/tmp/some-worktree');
      // Its packet prompt already carries the diff, so the suffix adds the tree, not a git command.
      expect(prompt).toMatch(/NOT your working directory/);
      expect(prompt).not.toMatch(/Run that command/);
    });

    // THE CI-EVIDENCE THREAD (incident 2026-08-10). This producer does not read the packet prompt,
    // so the packet's CI section reaches it only through this layer. Every hop below the renderer
    // is unit-tested; this pins the hop the renderer cannot see — that the layer actually hands
    // its argument on, rather than dropping it one call short of the prompt.
    it('hands the gathered CI evidence down into the producer prompt', async () => {
      const prompt = await producerPromptFor('code', { ciEvidence: 'CI-MARKER-TEXT' });
      expect(prompt).toContain('CI-MARKER-TEXT');
      expect(prompt).toContain('## CI evidence (checks + annotations at the PR head)');
    });

    it('hands a FAILED fetch down as the loud unavailable note, not as silence', async () => {
      const prompt = await producerPromptFor('code', {
        ciEvidenceUnavailable: 'CI-UNAVAILABLE-MARKER',
      });
      expect(prompt).toContain('CI-UNAVAILABLE-MARKER');
      expect(prompt).toContain('CI evidence UNAVAILABLE');
    });

    // THE ONE BOTH-FIELDS RULE (ci-evidence.resolveCiEvidence) is applied at THIS hop too, not
    // only inside the renderer: the layer must hand the producer the same account of the head the
    // packet seats were given, or the two arbitrations can differ and one seat reads evidence the
    // engine had already decided not to trust.
    it('a caller that passes BOTH reaches the producer as UNAVAILABLE, with no evidence body', async () => {
      const prompt = await producerPromptFor('code', {
        ciEvidence: 'CI-MARKER-TEXT',
        ciEvidenceUnavailable: 'CI-UNAVAILABLE-MARKER',
      });
      expect(prompt).not.toContain('CI-MARKER-TEXT');
      expect(prompt).toContain(
        'CI evidence UNAVAILABLE: caller supplied both CI evidence and an unavailability reason — treated as unavailable'
      );
    });

    it('`code` WITHOUT the pinned diff keeps the packet prompt — never a blind skill run', async () => {
      const base = tmpTrail();
      const runId = 'p-code-nodiff';
      seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
      const { calls, run } = makeRunner();
      await runClaudeReviewLayer({
        baseDir: base,
        baseSha: 'b'.repeat(40),
        claudeConfig: CFG,
        coreReviews: [stored('codex'), stored('grok')],
        expectedHeadSha: HEAD,
        includeClaudeReviewer: true,
        profile: 'code',
        reviewPrompt: 'PACKET PROMPT WITH ITS OWN DIFF',
        run,
        runId,
        worktree: '/tmp/some-worktree',
      });
      const prompt = calls.find((c) => c.round === 'review')?.prompt ?? '';
      expect(prompt).not.toContain('/code-review');
      expect(prompt).toContain('PACKET PROMPT WITH ITS OWN DIFF');
    });
  });

  it('a failed Opus reviewer degrades to ok:false but the gate still runs over codex+grok', async () => {
    const base = tmpTrail();
    const runId = 'run2';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner({ onReview: () => { throw new Error('cli missing'); } });
    const res = await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD,
      includeClaudeReviewer: true,
      reviewPrompt: 'REVIEW PROMPT PAYLOAD',
      run,
      runId,
    });
    expect(res.claudeReview?.ok).toBe(false);
    expect(res.synthesis.degraded).toBe(false); // codex+grok still gated from the trail
  });

  it('skips the Opus reviewer when not in the roster (claudeReview=null, --no-claude)', async () => {
    const base = tmpTrail();
    const runId = 'run3';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { calls, run } = makeRunner();
    const res = await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD,
      includeClaudeReviewer: false,
      reviewPrompt: 'REVIEW PROMPT PAYLOAD',
      run,
      runId,
    });
    expect(res.claudeReview).toBeNull();
    expect(calls.map((c) => c.round)).toEqual(['gate']);
    expect(fs.existsSync(path.join(reviewDir(base, runId), 'review.claude.md'))).toBe(false);
  });

  it('surfaces a claude reviewer PARSE failure as failed, not a masked model summary', async () => {
    const base = tmpTrail();
    const runId = 'runPF';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    // A reply with a summary but NO findings array is not a conforming review → parseError.
    const { run } = makeRunner({ onReview: () => okRun(JSON.stringify({ summary: 'looks fine to me' })) });
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'P', run, runId,
    });
    expect(res.claudeReview?.ok).toBe(false);
    expect(res.claudeReview?.summary).toMatch(/not parseable/i);
  });

  it('reports the Opus reviewer INCOMPLETE (ok:false) when its findings FAIL to persist', async () => {
    const base = tmpTrail();
    const runId = 'runP';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const dir = reviewDir(base, runId);
    fs.chmodSync(dir, 0o500);
    try {
      const { run } = makeRunner();
      const res = await runClaudeReviewLayer({
        baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex'), stored('grok')],
        expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'P', run, runId,
      });
      expect(res.claudeReview?.ok).toBe(false);
      expect(res.claudeReview?.summary).toMatch(/failed to persist/i);
    } finally {
      fs.chmodSync(dir, 0o700); // restore for tmp cleanup
    }
  });

  it('carries the ACTUAL configured claude model (not a hardcoded opus) into the output', async () => {
    const base = tmpTrail();
    const runId = 'runM';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner();
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: { ...CFG, model: 'sonnet' },
      coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'P', run, runId,
    });
    expect(res.modelLabel).toBe('sonnet');
    expect(renderClaudeLayer(res).join('\n')).toContain('claude [anthropic/sonnet]');
  });
});

describe('loadVoiceReviewsFromTrail — gate input is read from the injected review files', () => {
  it('reads codex+grok+claude back from disk into the VoiceReview set', () => {
    const base = tmpTrail();
    const runId = 'runL';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    fs.writeFileSync(
      path.join(reviewDir(base, runId), 'review.claude.json'),
      JSON.stringify({ findings: [], ok: true, summary: 'claude read', voiceId: 'claude' })
    );
    const voices = loadVoiceReviewsFromTrail(base, runId);
    expect(voices.map((v) => v.voiceId).sort()).toEqual(['claude', 'codex', 'grok']);
  });
});

describe('claudeLayerHasHigh — the Opus voice feeds the SAME exit gate (unchanged in Phase 1)', () => {
  it('true only for a completed Opus review carrying a HIGH', () => {
    const high: VoiceReview = { findings: [{ body: 'b', confidence: 'high', evidence: {}, id: 'f1', severity: 'high', title: 't' }], ok: true, summary: '', voiceId: 'claude' };
    const shell = { gateTrailWritten: true, gateVerdicts: [], modelLabel: 'opus', synthesis: {} as never };
    expect(claudeLayerHasHigh({ ...shell, claudeReview: high })).toBe(true);
    expect(claudeLayerHasHigh({ ...shell, claudeReview: { ...high, ok: false } })).toBe(false);
    expect(claudeLayerHasHigh(null)).toBe(false);
    expect(claudeLayerHasHigh({ ...shell, claudeReview: null })).toBe(false);
  });
});

describe('renderClaudeLayer — grouped, scannable stdout block', () => {
  it('renders the Opus review + the synthesis + the gate verdict tags', async () => {
    const base = tmpTrail();
    const runId = 'runR';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner();
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'P', run, runId,
    });
    const text = renderClaudeLayer(res).join('\n');
    expect(text).toContain('claude [anthropic/opus]');
    expect(text).toContain('Gate synthesis');
    expect(text).toContain('bottom line');
    // the gate block: per-finding tags + the summary counts line
    expect(text).toContain('gate — grounded verdicts');
    expect(text).toMatch(/\[agree\] codex#1/);
    expect(text).toMatch(/gate — \d+ agree · \d+ partial · \d+ false \(dismissed\) · \d+ unverified/);
  });
});

// THE OPT-IN PREMISE PASS end-to-end (spec §4, --premise): with the flag on and a cross-vendor
// cluster (codex + grok both on src/x.ts), the gate PROMPT carries the fenced paragraph and the
// rendered OUTPUT carries the advisory `simplify` line; with the flag off, neither does (DC7).
describe('runClaudeReviewLayer — the premise pass (--premise)', () => {
  const GATE_WITH_SIMPLIFY = JSON.stringify({
    schemaVersion: 1,
    synthesis: {
      agreements: [],
      bottomLine: 'fix then merge',
      disagreements: [],
      simplify: 'The findings all circle the shared lock; delete it — one repo per review moots the cluster.',
    },
    verdicts: [
      { findingId: 'codex#1', reason: 'confirmed', verdict: 'agree' },
      { findingId: 'grok#1', reason: 'confirmed', verdict: 'agree' },
    ],
  });

  it('FLAG ON + a cross-vendor cluster ⇒ the gate prompt carries the paragraph AND the output shows the simplify line', async () => {
    const base = tmpTrail();
    const runId = 'runP';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { calls, run } = makeRunner({ onGate: () => okRun(GATE_WITH_SIMPLIFY) });
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD, includeClaudeReviewer: false, premise: true, reviewPrompt: 'P', run, runId,
    });
    const gatePrompt = calls.find((c) => c.round === 'gate')?.prompt ?? '';
    expect(gatePrompt).toContain('Premise pass');
    // Assert against the CLAUSE, not the whole prompt: the findings block above already carries the
    // reviewer path, so `toContain('src/x.ts')` on the whole prompt was vacuous AND implied the
    // opposite of the rule — the clause names clusters by HOST-OWNED ids and must NEVER carry the
    // reviewer path (claude#f3; mirrors the injection check in gate-prompt.test.ts).
    const clause = gatePrompt.slice(gatePrompt.indexOf('## Premise pass'));
    expect(clause).toContain('codex#1 + grok#1');
    expect(clause).not.toContain('src/x.ts');
    const text = renderClaudeLayer(res).join('\n');
    expect(text).toContain('simplify (premise pass');
    expect(text).toContain('delete it');
  });

  it('FLAG OFF ⇒ no premise paragraph in the prompt and no simplify line in the output (byte-identical)', async () => {
    const base = tmpTrail();
    const runId = 'runQ';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { calls, run } = makeRunner({ onGate: () => okRun(GATE_WITH_SIMPLIFY) });
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD, includeClaudeReviewer: false, reviewPrompt: 'P', run, runId,
    });
    const gatePrompt = calls.find((c) => c.round === 'gate')?.prompt ?? '';
    expect(gatePrompt).not.toContain('Premise pass');
    expect(renderClaudeLayer(res).join('\n')).not.toContain('simplify (premise pass');
  });
});

describe('REVIEW-ONLY — the layer writes ONLY to the trail dir', () => {
  it('makes zero writes to a sentinel repo dir; every new file is under the trail', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-repo-'));
    const tracked = path.join(repo, 'src.ts');
    fs.writeFileSync(tracked, 'export const x = 1;\n');
    const before = fs.readFileSync(tracked, 'utf8');
    const repoListBefore = fs.readdirSync(repo).sort();

    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-trail-'));
    const runId = 'runW';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner();
    await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'P', run, runId,
    });

    // the sentinel repo is byte-identical + no files added
    expect(fs.readFileSync(tracked, 'utf8')).toBe(before);
    expect(fs.readdirSync(repo).sort()).toEqual(repoListBefore);
    // every file the layer created lives under the run's trail dir
    const trail = reviewDir(base, runId);
    expect(fs.readdirSync(base)).toEqual([path.basename(trail)]);
  });
});

// claude joined REVIEWER_IDS (the registry, for library consumers) — these pin that the
// CLI pipeline's roster semantics did NOT move with it (the double-claude fence).
describe('roster · claude in REVIEWER_IDS never leaks into the CLI core', () => {
  it('default roster core stays the cross-vendor pair', () => {
    const r = resolveReviewRoster(undefined, false);
    expect(r).toEqual({ claude: true, core: ['codex', 'grok'] });
  });

  it("an explicit ['codex','claude'] request runs claude ONCE (layer), never as core", () => {
    const r = resolveReviewRoster(['codex', 'claude'], false);
    expect(r).toEqual({ claude: true, core: ['codex'] });
  });

  it('a claude-only request runs claude ONCE (layer) with an EMPTY core — never claude as core', () => {
    const r = resolveReviewRoster(['claude'], false);
    expect(r).toEqual({ claude: true, core: [] });
  });
});

// The producer's watchdog: a worktree /code-review pass gets the 25-min budget; packet mode
// and an explicit caller value stay untouched (run 2026-07-23-17-00-50 died at the shared
// 12-min default with zero output while every other seat finished).
describe('runClaudeReviewLayer — worktree producer timeout default', () => {
  async function producerTimeoutFor(opts: { timeoutMs?: number; worktree?: string }): Promise<number | undefined> {
    const base = tmpTrail();
    const runId = 'timeout-probe';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const seen: Array<number | undefined> = [];
    const run = async (
      prompt: string,
      _c: VoiceConfig,
      o?: { timeoutMs?: number }
    ): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) return okRun(GATE);
      seen.push(o?.timeoutMs);
      return okRun(CLAUDE_REVIEW);
    };
    await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD,
      includeClaudeReviewer: true,
      reviewPrompt: 'REVIEW PROMPT PAYLOAD',
      run,
      runId,
      ...(opts.worktree ? { worktree: opts.worktree } : {}),
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    });
    return seen[0];
  }

  it('worktree + no explicit timeout ⇒ the 25-min producer watchdog', async () => {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-wt-'));
    expect(await producerTimeoutFor({ worktree: wt })).toBe(CLAUDE_WORKTREE_REVIEW_TIMEOUT_MS);
  });

  it('packet mode keeps the shared default (undefined ⇒ REVIEW_TIMEOUT_MS at the spawn layer)', async () => {
    expect(await producerTimeoutFor({})).toBeUndefined();
  });

  it('an explicit caller timeout beats the worktree default', async () => {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-wt-'));
    expect(await producerTimeoutFor({ timeoutMs: 123_000, worktree: wt })).toBe(123_000);
  });

  it('worktree run: holistic and the gate get their own generous watchdogs too', async () => {
    const base = tmpTrail();
    const runId = 'timeout-probe-2';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-wt-'));
    const nonGate: Array<number | undefined> = [];
    let gateTimeout: number | undefined;
    const run = async (
      prompt: string,
      _c: VoiceConfig,
      o?: { timeoutMs?: number }
    ): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) {
        gateTimeout = o?.timeoutMs;
        return okRun(GATE);
      }
      nonGate.push(o?.timeoutMs);
      return okRun(CLAUDE_REVIEW);
    };
    await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex'), stored('grok')],
      expectedHeadSha: HEAD,
      holistic: { baseSha: 'BASESHA1', config: CFG },
      includeClaudeReviewer: true,
      pinnedDiff: GATE_DIFF,
      reviewPrompt: 'REVIEW PROMPT PAYLOAD',
      run,
      runId,
      worktree: wt,
    });
    // Spawn order: producer → holistic → gate.
    expect(nonGate[0]).toBe(CLAUDE_WORKTREE_REVIEW_TIMEOUT_MS);
    expect(nonGate[1]).toBe(HOLISTIC_WORKTREE_TIMEOUT_MS);
    expect(gateTimeout).toBe(GATE_WORKTREE_TIMEOUT_MS);
  });
});

describe('the holistic request without a resolved seat config', () => {
  const layer = (runId: string, worktree?: string) => {
    const base = tmpTrail();
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const prompts: string[] = [];
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      prompts.push(prompt);
      return okRun(prompt.includes('VERIFIED GATE') ? GATE : CLAUDE_REVIEW);
    };
    return {
      prompts,
      result: runClaudeReviewLayer({
        baseDir: base,
        claudeConfig: CFG,
        coreReviews: [stored('codex'), stored('grok')],
        expectedHeadSha: HEAD,
        holistic: { baseSha: 'BASESHA1' },
        includeClaudeReviewer: true,
        pinnedDiff: GATE_DIFF,
        reviewPrompt: 'REVIEW PROMPT PAYLOAD',
        run,
        runId,
        ...(worktree ? { worktree } : {}),
      }),
    };
  };

  it('packet mode: the request alone renders the loud skip — the lens never needed a seat', async () => {
    const r = await layer('holistic-no-config-packet').result;
    expect(r.holisticReview).toBeNull();
    expect(r.holisticSkipped).toMatch(/NO worktree evidence/);
  });

  it('worktree mode: a caller that did not resolve the seat is refused before the lens spawns', async () => {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-wt-'));
    const { prompts, result } = layer('holistic-no-config-worktree', wt);
    await expect(result).rejects.toThrow(/needs the resolved lens seat/);
    expect(prompts.filter((p) => p.includes('HOLISTIC / ARCHITECTURE lens'))).toEqual([]);
  });
});

// ── The execution settler in the layer — default ON, worktree-gated, loud skip ─────────

describe('the execution settler stage — gate-tagged findings settled by running', () => {
  const GATE_TAGGED = JSON.stringify({
    schemaVersion: 1,
    synthesis: { agreements: [], bottomLine: 'settle first', disagreements: [] },
    verdicts: [
      { findingId: 'codex#1', reason: 'execution-decidable: only a scratch-DB replay decides this', verdict: 'unverified' },
      { findingId: 'grok#1', reason: 'overstated', verdict: 'partial' },
      { findingId: 'claude#1', reason: 'could not ground', verdict: 'unverified' },
    ],
  });
  const SETTLED =
    '```json\n' +
    JSON.stringify({
      settlements: [
        { command: 'docker run --rm postgres:16 …', findingId: 'codex#1', outcome: 'confirmed', reason: 'replay failed exactly as claimed', receipt: 'pq: functions in index predicate must be marked IMMUTABLE' },
      ],
    }) +
    '\n```';

  const layerOpts = (base: string, runId: string, run: (p: string) => Promise<VoiceRunResult>) => ({
    baseDir: base,
    claudeConfig: CFG,
    coreReviews: [stored('codex'), stored('grok')],
    expectedHeadSha: HEAD,
    includeClaudeReviewer: true,
    reviewPrompt: 'REVIEW PROMPT PAYLOAD',
    run,
    runId,
  });

  it('runs on a tagged finding with worktree evidence: receipts attach to the records AND the trail', async () => {
    const base = tmpTrail();
    const runId = 'settle-on';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner({ onGate: () => okRun(GATE_TAGGED) });
    const settlerPrompts: string[] = [];
    const res = await runClaudeReviewLayer({
      ...layerOpts(base, runId, run),
      settlerRun: async (prompt) => {
        settlerPrompts.push(prompt);
        return okRun(SETTLED);
      },
      worktree: '/tmp/wt-settle',
    });
    // only the TAGGED finding entered the settler (claude#1's plain unverified did not)
    expect(settlerPrompts).toHaveLength(1);
    expect(settlerPrompts[0]).toContain('codex#1');
    expect(settlerPrompts[0]).not.toContain('claude#1');
    expect(res.settlerSpawned).toBe(true);
    expect(res.settlerSkipped).toBeNull();
    expect(res.settlements?.map((s) => `${s.findingId}:${s.outcome}`)).toEqual(['codex#1:confirmed']);
    // attached to the record; the reading-verdict is UNCHANGED (advisory receipts)
    const settled = res.gateVerdicts.find((v) => v.findingId === 'codex#1');
    expect(settled?.settlement?.receipt).toContain('IMMUTABLE');
    expect(settled?.effectiveVerdict).toBe('unverified');
    // the durable trail was rewritten with the settlement riding the record
    const trail = JSON.parse(fs.readFileSync(path.join(reviewDir(base, runId), 'gate-verdicts.json'), 'utf8'));
    expect(trail.verdicts.find((v: { findingId: string }) => v.findingId === 'codex#1').settlement.outcome).toBe('confirmed');
    // and the stdout render carries the receipts block
    const out = renderClaudeLayer(res).join('\n');
    expect(out).toContain('settled by RUNNING them');
    expect(out).toContain('[confirmed] codex#1');
  });

  it('points the control run at the BRANCH POINT, not at the base tip, and hands the gate alone the PR discussion', async () => {
    // A real repo, because the branch point is git's own answer: main moved on after the branch was cut.
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-settle-repo-'));
    const git = (...args: string[]): string =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'branch point');
    const branchPoint = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'topic');
    git('commit', '-q', '--allow-empty', '-m', 'the change');
    const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'main moved on');
    const tip = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach', head);

    const base = tmpTrail();
    const runId = 'settle-control';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    persistGatePacket(base, runId, { diff: GATE_DIFF, headSha: head });
    const gatePrompts: string[] = [];
    const producerPrompts: string[] = [];
    const { run } = makeRunner({ onGate: () => okRun(GATE_TAGGED) });
    const settlerPrompts: string[] = [];
    const conversation = { author: 'alice', items: [{ authored: [{ by: 'bob', text: 'The retry has no upper bound.' }], by: 'bob', key: 'C1', kind: 'comment' as const, text: 'The retry has no upper bound.', url: null }], omitted: [], pr: 7, repoSlug: 'octo/widgets', text: 'C1 · PR comment · by bob\n    The retry has no upper bound.', url: null };
    const res = await runClaudeReviewLayer({
      ...layerOpts(base, runId, async (p) => {
        (p.startsWith('You are the VERIFIED GATE') ? gatePrompts : producerPrompts).push(p);
        return run(p);
      }),
      base: { ref: 'main', sha: null, tip },
      conversation,
      expectedHeadSha: head,
      settlerRun: async (prompt) => {
        settlerPrompts.push(prompt);
        return okRun(SETTLED.replace('"outcome"', '"control":"differs","outcome"'));
      },
      worktree: repo,
    });
    expect(settlerPrompts[0]).toContain(`git show ${branchPoint}:<path>`);
    expect(settlerPrompts[0]).not.toContain(tip);
    expect(res.gateVerdicts.find((v) => v.findingId === 'codex#1')?.settlement).toMatchObject({ control: 'differs', outcome: 'confirmed' });
    // The settler rewrote the trail without losing the run's base block.
    const trail = JSON.parse(fs.readFileSync(path.join(reviewDir(base, runId), 'gate-verdicts.json'), 'utf8'));
    expect(trail.base).toMatchObject({ behindBy: 1, branchPoint });
    expect(gatePrompts[0]).toContain('The retry has no upper bound.');
    expect(producerPrompts.length).toBeGreaterThan(0);
    for (const p of [...producerPrompts, ...settlerPrompts]) expect(p).not.toContain('The retry has no upper bound.');
    fs.rmSync(repo, { force: true, recursive: true });
  });

  it('a tagged finding with NO worktree is a LOUD skip, never a silent unverified', async () => {
    const base = tmpTrail();
    const runId = 'settle-skip';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner({ onGate: () => okRun(GATE_TAGGED) });
    const res = await runClaudeReviewLayer({
      ...layerOpts(base, runId, run),
      settlerRun: async () => {
        throw new Error('must not spawn without a worktree');
      },
    });
    expect(res.settlements).toBeNull();
    expect(res.settlerSkipped).toContain('no worktree');
    expect(renderClaudeLayer(res).join('\n')).toContain('settler — SKIPPED');
  });

  it('`settle: false` opts out even with tags + worktree; no tags means no stage at all', async () => {
    const base = tmpTrail();
    const runId = 'settle-off';
    seedCoreTrail(base, runId, [stored('codex'), stored('grok')]);
    const { run } = makeRunner({ onGate: () => okRun(GATE_TAGGED) });
    const off = await runClaudeReviewLayer({
      ...layerOpts(base, runId, run),
      settle: false,
      settlerRun: async () => {
        throw new Error('must not spawn under settle: false');
      },
      worktree: '/tmp/wt-settle',
    });
    expect(off.settlements).toBeNull();
    expect(off.settlerSkipped).toBeNull();

    const base2 = tmpTrail();
    seedCoreTrail(base2, 'no-tags', [stored('codex'), stored('grok')]);
    const { run: run2 } = makeRunner(); // default gate envelope — no execution-decidable reasons
    const quiet = await runClaudeReviewLayer({
      ...layerOpts(base2, 'no-tags', run2),
      settlerRun: async () => {
        throw new Error('must not spawn with no tagged finding');
      },
      worktree: '/tmp/wt-settle',
    });
    expect(quiet.settlements).toBeNull();
    expect(quiet.settlerSkipped).toBeNull();
  });
});

// A REVIEW IN PARTS: the Claude producer reviews each part the core saw (one spawn per part, the
// part's own diff + scope in its prompt) and the parts merge into ONE `claude` review — complete
// only if every part is; findings in part order, tagged with their part.
describe('runClaudeReviewLayer — the producer reviews a change in parts', () => {
  const PART_DIFF = (p: string): string => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1,1 +1,1 @@\n+x\n`;
  const parts = [
    { diff: PART_DIFF('backend/a.go'), index: 1, label: 'backend', prompt: 'PROMPT PART 1', scope: 'PART 1 of 2 — backend' },
    { diff: PART_DIFF('web/c.ts'), index: 2, label: 'web', prompt: 'PROMPT PART 2', scope: 'PART 2 of 2 — web' },
  ];
  const reviewFor = (file: string): string =>
    JSON.stringify({ findings: [{ body: 'b', confidence: 'high', evidence: { file, line: 1 }, severity: 'low', title: `in ${file}` }], summary: `read ${file}` });

  it('spawns once per part, merges in part order, keeps each part on disk', async () => {
    const base = tmpTrail();
    const runId = 'parts';
    seedCoreTrail(base, runId, [stored('codex')]);
    const seen: string[] = [];
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) return okRun(GATE);
      seen.push(prompt);
      return okRun(reviewFor(prompt.includes('PROMPT PART 1') || prompt.includes('backend/a.go') ? 'backend/a.go' : 'web/c.ts'));
    };
    const res = await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex')],
      expectedHeadSha: HEAD,
      includeClaudeReviewer: true,
      parts,
      reviewPrompt: 'PROMPT PART 1',
      run,
      runId,
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain('PROMPT PART 1');
    expect(seen[1]).toContain('PROMPT PART 2');
    expect(res.claudeReview?.ok).toBe(true);
    expect(res.claudeReview?.findings.map((f) => [f.id, f.chunk, f.evidence.file])).toEqual([
      ['f1', 1, 'backend/a.go'],
      ['f2', 2, 'web/c.ts'],
    ]);
    expect(res.claudeReview?.summary).toContain('Part 1/2 (backend)');
    const dir = reviewDir(base, runId);
    for (const name of ['findings.claude.c1.json', 'findings.claude.c2.json', 'claude-review.c1.raw.md', 'claude-review.c2.raw.md', 'review.claude.json', 'claude-review.raw.md']) {
      expect(fs.existsSync(path.join(dir, name)), name).toBe(true);
    }
    expect(fs.readFileSync(path.join(dir, 'claude-review.raw.md'), 'utf8')).toContain('## Part 2 of 2 — web');
    fs.rmSync(base, { force: true, recursive: true });
  });

  it('a part that fails leaves claude INCOMPLETE', async () => {
    const base = tmpTrail();
    const runId = 'parts-fail';
    seedCoreTrail(base, runId, [stored('codex')]);
    let n = 0;
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) return okRun(GATE);
      n++;
      return n === 2 ? { ok: false, raw: null, stderrTail: 'boom', timedOut: true } : okRun(reviewFor('backend/a.go'));
    };
    const res = await runClaudeReviewLayer({
      baseDir: base,
      claudeConfig: CFG,
      coreReviews: [stored('codex')],
      expectedHeadSha: HEAD,
      includeClaudeReviewer: true,
      parts,
      reviewPrompt: 'PROMPT PART 1',
      run,
      runId,
    });
    expect(res.claudeReview?.ok).toBe(false);
    expect(res.claudeReview?.summary).toContain('1 part(s) did not complete');
    expect(res.claudeReview?.findings).toHaveLength(1);
    fs.rmSync(base, { force: true, recursive: true });
  });

  it('the lens handoff replaces the union diff and carries the scope into the lens prompt', async () => {
    const base = tmpTrail();
    const runId = 'parts-lens';
    seedCoreTrail(base, runId, [stored('codex')]);
    const lensPrompts: string[] = [];
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) return okRun(GATE);
      if (prompt.includes('HOLISTIC / ARCHITECTURE lens')) {
        lensPrompts.push(prompt);
        return okRun(JSON.stringify({ findings: [], summary: 'looked' }));
      }
      return okRun(reviewFor('backend/a.go'));
    };
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-sc-wt-'));
    await runClaudeReviewLayer({
      baseDir: base,
      baseSha: 'b'.repeat(40),
      claudeConfig: CFG,
      coreReviews: [stored('codex')],
      expectedHeadSha: HEAD,
      holistic: { baseSha: 'b'.repeat(40), config: CFG },
      includeClaudeReviewer: false,
      lensHandoff: { diff: PART_DIFF('backend/a.go'), scope: 'LENS SCOPE: part 2 — web (hunks NOT below — read at head)' },
      parts,
      pinnedDiff: PART_DIFF('backend/a.go') + PART_DIFF('web/c.ts'),
      reviewPrompt: 'PROMPT PART 1',
      run,
      runId,
      worktree: wt,
    });
    expect(lensPrompts).toHaveLength(1);
    expect(lensPrompts[0]).toContain('handed over in PARTS');
    expect(lensPrompts[0]).toContain('LENS SCOPE: part 2 — web');
    expect(lensPrompts[0]).toContain('diff --git a/backend/a.go');
    expect(lensPrompts[0]).not.toContain('diff --git a/web/c.ts');
    fs.rmSync(base, { force: true, recursive: true });
    fs.rmSync(wt, { force: true, recursive: true });
  });
});

// A caller that started the producer and the lens alongside the core hands the layer the
// promises; the layer awaits them and spawns neither a second time.
describe('runClaudeReviewLayer — pre-started producer and lens are awaited, never re-run', () => {
  it('uses the handed-in outcomes and still runs the gate over the union', async () => {
    const base = tmpTrail();
    const runId = 'prestarted';
    seedCoreTrail(base, runId, [stored('codex')]);
    let producerSpawns = 0;
    const producerRun = async (): Promise<VoiceRunResult> => {
      producerSpawns++;
      return okRun(CLAUDE_REVIEW);
    };
    const producer = runClaudeProducer({
      baseDir: base, claudeConfig: CFG, expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'PROMPT', run: producerRun, runId,
    });
    const lens = runHolisticStage({ baseDir: base, expectedHeadSha: HEAD, run: producerRun, runId });
    const { calls, run } = makeRunner();
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex')], expectedHeadSha: HEAD, includeClaudeReviewer: true,
      lens, producer, reviewPrompt: 'PROMPT', run, runId,
    });
    expect(producerSpawns).toBe(1); // the producer ran once, in the pre-started stage
    expect(calls.map((c) => c.round)).toEqual(['gate']); // the layer's own runner only gated
    expect(res.claudeReview?.ok).toBe(true);
    expect(res.claudeReview?.findings[0].title).toBe('claude bug');
    expect(res.holisticReview).toBeNull();
    expect(res.holisticSkipped).toBeNull(); // not requested
    expect(res.gateVerdicts.map((v) => v.findingId).sort()).toEqual(['claude#1', 'codex#1']);
    fs.rmSync(base, { force: true, recursive: true });
  });
});

describe('runClaudeProducer — parts run a few at a time and merge in part order', () => {
  it('overlaps parts and keeps part order whatever order they finish in', async () => {
    const base = tmpTrail();
    const runId = 'parts-parallel';
    seedCoreTrail(base, runId, [stored('codex')]);
    const parts = [1, 2, 3].map((i) => ({ diff: `diff --git a/p${i} b/p${i}\n@@ -1,1 +1,1 @@\n+x\n`, index: i, label: `p${i}`, prompt: `PROMPT ${i}` }));
    let inFlight = 0;
    let maxInFlight = 0;
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // part 1 finishes LAST
      const i = Number(prompt.match(/PROMPT (\d)/)?.[1]);
      await new Promise((r) => setTimeout(r, i === 1 ? 60 : 10));
      inFlight--;
      return okRun(JSON.stringify({ findings: [{ body: 'b', confidence: 'high', evidence: { file: `p${i}`, line: 1 }, severity: 'low', title: `in p${i}` }], summary: `read p${i}` }));
    };
    const res = await runClaudeProducer({ baseDir: base, claudeConfig: CFG, expectedHeadSha: HEAD, includeClaudeReviewer: true, parts, reviewPrompt: 'PROMPT 1', run, runId });
    expect(maxInFlight).toBeGreaterThan(1);
    expect(res.claudeReview?.findings.map((f) => [f.chunk, f.evidence.file])).toEqual([[1, 'p1'], [2, 'p2'], [3, 'p3']]);
    expect(res.claudeParts?.map((p) => p.index)).toEqual([1, 2, 3]);
    fs.rmSync(base, { force: true, recursive: true });
  });
});

describe('the producer seat keeps its run facts (2026-10-13)', () => {
  it('records timing and read depth off its stream on review.claude.json, and persists the stream', async () => {
    const base = tmpTrail();
    const runId = 'telemetry';
    const stream = [
      JSON.stringify({ subtype: 'init', type: 'system' }),
      JSON.stringify({ message: { content: [{ input: { file_path: '/wt/.ensemble-conventions/CONVENTIONS.md' }, name: 'Read', type: 'tool_use' }] }, type: 'assistant' }),
      JSON.stringify({ num_turns: 7, subtype: 'success', type: 'result', usage: { cache_read_input_tokens: 9000, input_tokens: 1000, output_tokens: 4321 } }),
    ].join('\n');
    const run = async (): Promise<VoiceRunResult> => ({ ...okRun(CLAUDE_REVIEW), stream });
    const res = await runClaudeProducer({ baseDir: base, claudeConfig: CFG, conventionsPath: '/wt/.ensemble-conventions/CONVENTIONS.md', expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'PROMPT', run, runId });
    const d = res.claudeReview?.diagnostics;
    expect(d?.usage).toEqual({ cachedInputTokens: 9000, inputTokens: 10000, outputTokens: 4321, toolCalls: 1, turns: 7 });
    expect(d?.conventions).toEqual({ docsRead: [], state: 'read' }); // the one tool call opened the conventions file (no layout: the test file does not exist)
    expect(typeof d?.elapsedMs).toBe('number');
    // Inline conventions (no file) ⇒ the fact is never written.
    const inline = await runClaudeProducer({ baseDir: base, claudeConfig: CFG, expectedHeadSha: HEAD, includeClaudeReviewer: true, reviewPrompt: 'PROMPT', run, runId: `${runId}-inline` });
    expect(inline.claudeReview?.diagnostics?.conventions).toBeUndefined();
    const dir = reviewDir(base, runId);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'review.claude.json'), 'utf8')).diagnostics.usage.outputTokens).toBe(4321);
    expect(fs.readFileSync(path.join(dir, 'claude-stream.jsonl'), 'utf8')).toBe(stream);
    fs.rmSync(base, { force: true, recursive: true });
  });
});

describe('runIntegrationStage — one seat over the skeleton, its review reaches the gate', () => {
  it('persists review.integration.json and the layer loads it as a voice', async () => {
    const base = tmpTrail();
    const runId = 'integration';
    seedCoreTrail(base, runId, [stored('codex')]);
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-sc-wt-'));
    const prompts: string[] = [];
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) return okRun(GATE);
      prompts.push(prompt);
      return okRun(JSON.stringify({ findings: [{ body: 'contract drift between a.go:3 and b.ts:9', confidence: 'high', evidence: { file: 'src/x.ts', line: 3 }, severity: 'high', title: 'client sends network, handler ignores it' }], summary: 'checked the recipient seam' }));
    };
    const integration = runIntegrationStage({
      baseDir: base, baseSha: 'b'.repeat(40), config: CFG, expectedHeadSha: HEAD, run, runId,
      scope: 'part 1 — backend\npart 2 — web', skeleton: '### a.go — part 1', worktree: wt,
    });
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex')], expectedHeadSha: HEAD, includeClaudeReviewer: false,
      integration, reviewPrompt: 'P', run, runId, worktree: wt,
    });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('INTEGRATION seat');
    expect(res.integrationReview?.ok).toBe(true);
    expect(res.integrationReview?.findings[0].title).toBe('client sends network, handler ignores it');
    expect(fs.existsSync(path.join(reviewDir(base, runId), 'review.integration.json'))).toBe(true);
    // Parity with the producer and the lens (2026-10-13): the seat keeps its run facts.
    expect(typeof res.integrationReview?.diagnostics?.elapsedMs).toBe('number');
    // the gate saw the integration voice (its finding id is minted from the voice id)
    expect(res.gateVerdicts.map((v) => v.findingId)).toContain('integration#1');
    fs.rmSync(base, { force: true, recursive: true });
    fs.rmSync(wt, { force: true, recursive: true });
  });

  it('refuses without a worktree, loudly, with no spawn', async () => {
    const base = tmpTrail();
    let spawned = 0;
    const res = await runIntegrationStage({
      baseDir: base, baseSha: 'b'.repeat(40), config: CFG, expectedHeadSha: HEAD,
      run: async () => { spawned++; return okRun('{}'); }, runId: 'no-wt', scope: 's', skeleton: 'k',
    });
    expect(spawned).toBe(0);
    expect(res.integrationReview).toBeNull();
    expect(res.integrationSkipped).toContain('NO worktree evidence');
    fs.rmSync(base, { force: true, recursive: true });
  });
});

describe('runProductStage — the documents vs the change, its quotes verified at the gate', () => {
  const STATUS = '2. Suspend writes the status “suspended” to the member record.';
  const PRODUCT_REVIEW = JSON.stringify({
    findings: [
      {
        body: 'suspend writes deactivated at src/x.ts:3, the ticket says suspended',
        confidence: 'high',
        docRef: { class: 'rule-broken', key: 'ACME-12', quote: STATUS },
        evidence: { file: 'src/x.ts', line: 3 },
        severity: 'high',
        title: 'suspend writes the wrong status',
      },
    ],
    summary: 'checked ACME-12 and the billing TDD',
  });
  const GATE_WITH_PRODUCT = JSON.stringify({
    schemaVersion: 1,
    synthesis: { agreements: [], bottomLine: 'fix then merge', disagreements: [] },
    verdicts: [
      { findingId: 'codex#1', reason: 'confirmed', verdict: 'agree' },
      { findingId: 'product#1', reason: 'the code writes deactivated', tldr: 'Suspended members are not suspended.', verdict: 'agree' },
    ],
  });
  function worktree(): string {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-sc-wt-'));
    fs.mkdirSync(path.join(wt, 'src'));
    fs.writeFileSync(path.join(wt, 'src', 'x.ts'), 'export function x() {\n  const a = compute();\n  const veryUniqueGroundingLineHere = a.value.length;\n  return a;\n}\n');
    return wt;
  }

  it('pins the docs, persists review + stream (capped at medium), and the gate verifies the quote and posts the Doc line', async () => {
    const base = tmpTrail();
    const runId = 'product';
    seedCoreTrail(base, runId, [stored('codex')]);
    const wt = worktree();
    const prompts: string[] = [];
    let gatePrompt = '';
    const run = async (prompt: string): Promise<VoiceRunResult> => {
      if (prompt.includes('VERIFIED GATE')) {
        gatePrompt = prompt;
        return okRun(GATE_WITH_PRODUCT);
      }
      prompts.push(prompt);
      return { ...okRun(PRODUCT_REVIEW), stream: '{"type":"system","subtype":"init"}' };
    };
    const logs: string[] = [];
    const product = runProductStage({
      baseDir: base, baseSha: 'b'.repeat(40), change: { diff: GATE_DIFF, kind: 'diff' }, config: { ...CFG, effort: 'high', model: 'opus' },
      docs: PRODUCT_DOCS, expectedHeadSha: HEAD, log: (m) => void logs.push(m), run, runId, worktree: wt,
    });
    const res = await runClaudeReviewLayer({
      baseDir: base, claudeConfig: CFG, coreReviews: [stored('codex')], expectedHeadSha: HEAD, includeClaudeReviewer: false,
      product, reviewPrompt: 'P', run, runId, worktree: wt,
    });
    const dir = reviewDir(base, runId);
    // the seat: one spawn, the docs whole, the trail files the dashboard reads
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('PRODUCT seat');
    expect(prompts[0]).toContain(PRODUCT_DOCS);
    expect(fs.readFileSync(path.join(dir, 'product-docs.md'), 'utf8')).toBe(PRODUCT_DOCS);
    expect(fs.readFileSync(path.join(dir, 'product-stream.jsonl'), 'utf8')).toBe('{"type":"system","subtype":"init"}');
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'review.product.json'), 'utf8'));
    expect(persisted.findings[0]).toMatchObject({ docRef: { class: 'rule-broken', key: 'ACME-12', quote: STATUS }, severity: 'medium' });
    expect(typeof persisted.diagnostics.elapsedMs).toBe('number');
    expect(res.productReview?.findings[0].severity).toBe('medium');
    expect(logs).toContain('product seat (anthropic/opus @ high) reading the docs + the whole change…');
    expect(logs.some((l) => l.startsWith('product: reviewed — 1 finding(s) · '))).toBe(true);
    // the gate: shown the quote in context, never the whole file
    expect(gatePrompt).toContain('<<<DOC product#1');
    expect(gatePrompt).toContain('Product-seat findings');
    expect(gatePrompt).not.toContain('Invoices are always issued');
    // the record: verified, capped, the Doc line appended to the posted body
    const rec = res.gateVerdicts.find((v) => v.findingId === 'product#1');
    expect(rec).toMatchObject({ docRef: { key: 'ACME-12', quote: STATUS }, docVerified: true, downgradeReason: null, effectiveVerdict: 'agree', postableStatus: 'postable', severity: 'medium' });
    expect(rec?.postableBody?.endsWith('\n\n**Doc:** ACME-12 — "2. Suspend writes the status “suspended” to the member record."')).toBe(true);
    const trail = JSON.parse(fs.readFileSync(path.join(dir, 'gate-verdicts.json'), 'utf8'));
    expect(trail.schemaVersion).toBe(16);
    expect(trail.verdicts.find((v: { findingId: string }) => v.findingId === 'product#1').docVerified).toBe(true);
    expect(renderClaudeLayer(res).join('\n')).toContain('product seat — read the change against the product docs');
    fs.rmSync(base, { force: true, recursive: true });
    fs.rmSync(wt, { force: true, recursive: true });
  });

  it('refuses without a worktree, a base SHA, or a source — loudly, with no spawn and no pin', async () => {
    const base = tmpTrail();
    let spawned = 0;
    const run = async (): Promise<VoiceRunResult> => {
      spawned++;
      return okRun('{}');
    };
    const wt = worktree();
    const common = { baseDir: base, change: { diff: GATE_DIFF, kind: 'diff' as const }, config: CFG, expectedHeadSha: HEAD, run };
    const noWt = await runProductStage({ ...common, baseSha: 'b'.repeat(40), docs: PRODUCT_DOCS, runId: 'p1' });
    expect(noWt).toMatchObject({ productReview: null });
    expect(noWt.productSkipped).toContain('NO worktree evidence');
    expect((await runProductStage({ ...common, baseSha: null, docs: PRODUCT_DOCS, runId: 'p2', worktree: wt })).productSkipped).toContain('no base SHA');
    const logs: string[] = [];
    const none = await runProductStage({ ...common, baseSha: 'b'.repeat(40), docs: '# product docs: none — no ticket\n', log: (m) => void logs.push(m), runId: 'p3', worktree: wt });
    expect(none.productSkipped).toContain('name no source');
    expect(logs[0]).toMatch(/^product: skipped — the docs name no source/);
    expect(spawned).toBe(0);
    for (const id of ['p1', 'p2', 'p3']) expect(fs.existsSync(path.join(reviewDir(base, id), 'product-docs.md'))).toBe(false);
    fs.rmSync(base, { force: true, recursive: true });
    fs.rmSync(wt, { force: true, recursive: true });
  });

  it('a seat that throws or returns junk is persisted ok:false — the gate simply has no product voice', async () => {
    const base = tmpTrail();
    const wt = worktree();
    const common = { baseDir: base, baseSha: 'b'.repeat(40), change: { diff: GATE_DIFF, kind: 'diff' as const }, config: CFG, docs: PRODUCT_DOCS, expectedHeadSha: HEAD, worktree: wt };
    const threw = await runProductStage({ ...common, run: async () => { throw new Error('claude not installed'); }, runId: 'p4' });
    expect(threw.productReview).toMatchObject({ findings: [], ok: false, voiceId: 'product' });
    expect(JSON.parse(fs.readFileSync(path.join(reviewDir(base, 'p4'), 'review.product.json'), 'utf8')).ok).toBe(false);
    const junk = await runProductStage({ ...common, run: async () => okRun('no json here'), runId: 'p5' });
    expect(junk.productReview?.summary).toContain('not parseable');
    fs.rmSync(base, { force: true, recursive: true });
    fs.rmSync(wt, { force: true, recursive: true });
  });
});
