import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { reviewDir } from '../../core/artifacts';
import type { ReviewerId } from '../../core/types';
import type { ResolvedVoiceConfig } from '../brainstorm/types';
import type { VoiceRunResult } from '../brainstorm/voices';

import { renderCodeReviewSeatPrompt } from './code-review-seat';
import { FOLLOW_UP_NO_RECEIPT, type FollowUp, followUpClause, followUpGateNote, RANGE_RESTRICTION } from './follow-up';
import { prepareGateFindings } from './gate';
import { parsePacketHunks } from './gate-hunks';
import { renderGatePrompt } from './gate-prompt';
import { runReviewMode } from './index';
import { renderIntegrationPrompt } from './integration';
import { isDiffReviewed, readReceipt, type ReceiptKey, writeReceipt } from './receipt';
import type { ReviewAdapter } from './seat-run';
import { runClaudeProducer, runIntegrationStage } from './self-contained';

// `--since` at the prompt and trail level. The rule each test holds: the option adds the clause and
// names the true range, and it changes nothing else — so a prompt with those two undone must be the
// prompt without the option, byte for byte.

const BASE = 'b'.repeat(40);
const HEAD = 'a'.repeat(40);
const SINCE = 'c'.repeat(40);
const FOLLOW_UP: FollowUp = { hasMerge: true, sinceSha: SINCE };
const CLAUSE = followUpClause({ ...FOLLOW_UP, headSha: HEAD });
const INTEGRATION_CLAUSE = followUpClause({ ...FOLLOW_UP, follows: 'skeleton', headSha: HEAD });
const undo = (prompt: string): string => prompt.replace(`\n\n${CLAUSE}`, '').replace(`\n\n${INTEGRATION_CLAUSE}`, '').replaceAll(`${SINCE}...${HEAD}\`${RANGE_RESTRICTION}`, `${BASE}...${HEAD}\``).replaceAll(`${SINCE}...${HEAD}${RANGE_RESTRICTION}`, `${BASE}...${HEAD}`);
const count = (text: string, needle: string): number => text.split(needle).length - 1;

// Over the 200-character floor, so a whole-PR control run reviews it too.
const section = (p: string): string =>
  `diff --git a/${p} b/${p}\nindex 1111111..2222222 100644\n--- a/${p}\n+++ b/${p}\n@@ -1,3 +1,4 @@\n const a = 1;\n+export const addedValueOf = (left: number, right: number): number => left + right;\n export { a };\n // the last line of the file\n`;
const DIFF = section('src/x.ts');
const TWO_AREAS = section('backend/a.go') + section('web/c.ts');

const CFG: ResolvedVoiceConfig = { cmd: 'claude', effort: 'high', id: 'claude', model: 'opus', vendor: 'anthropic' };
const REVIEW = '{"summary":"looked at it","findings":[]}';
const ok = (): VoiceRunResult => ({ ok: true, raw: REVIEW, stderrTail: '', timedOut: false });

let out: string;
let cwd: string;
beforeEach(() => {
  out = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-follow-up-'));
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-follow-up-cwd-'));
});
afterEach(() => {
  for (const d of [out, cwd]) fs.rmSync(d, { force: true, recursive: true });
});

async function run(runId: string, extra: Record<string, unknown> = {}) {
  const prompts: string[] = [];
  const adapter: ReviewAdapter = async (prompt) => {
    prompts.push(prompt);
    return { ok: true, raw: REVIEW, stderrTail: '', timedOut: false };
  };
  const result = await runReviewMode({
    adapters: { claude: adapter, codex: adapter, grok: adapter },
    conventionReader: null,
    cwd,
    diffMode: 'pr',
    diffText: DIFF,
    headShaOverride: HEAD,
    noConventions: true,
    out,
    receiptStore: path.join(out, 'receipts'),
    reviewers: ['grok'],
    reviewersFile: path.join(out, 'no-reviewers.json'),
    runId,
    ...extra,
  });
  return { dir: reviewDir(out, runId), prompts, result };
}
const gatePacket = (dir: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(dir, 'packet.gate.json'), 'utf8')) as Record<string, unknown>;

describe('the core seats', () => {
  it('a packet prompt gets the clause directly after the diff, and nothing else changes', async () => {
    const plain = await run('plain');
    const follow = await run('follow', { followUp: FOLLOW_UP });
    expect(follow.prompts).toHaveLength(1);
    expect(follow.prompts[0]).toContain(`${DIFF}\n\n${CLAUSE}\n\n`);
    expect(undo(follow.prompts[0])).toBe(plain.prompts[0]);
    // The pinned diff the gate reads hunks from is the diff alone.
    expect(gatePacket(follow.dir).diff).toBe(gatePacket(plain.dir).diff);
  });

  it('a worktree prompt names the follow-up range where it named the PR range', async () => {
    const worktree = { baseSha: BASE, dir: cwd, headSha: HEAD };
    const plain = await run('plain', { worktree });
    const follow = await run('follow', { followUp: FOLLOW_UP, worktree });
    expect(plain.prompts[0]).toContain(`git diff ${BASE}...${HEAD}`);
    expect(follow.prompts[0]).toContain(`The change under review is exactly: git diff ${SINCE}...${HEAD}${RANGE_RESTRICTION}\n`);
    expect(follow.prompts[0]).not.toContain(BASE);
    expect(undo(follow.prompts[0])).toBe(plain.prompts[0]);
  });

  it('in parts, EVERY part carries the clause once', async () => {
    const { dir, prompts, result } = await run('parts', { ceilingBytes: 300, diffText: TWO_AREAS, followUp: FOLLOW_UP });
    expect(result.acquired.plan.chunks).toHaveLength(2);
    expect(prompts).toHaveLength(2);
    for (const p of [...prompts, ...(result.parts ?? []).map((x) => x.prompt), fs.readFileSync(path.join(dir, 'prompt.grok.c2.md'), 'utf8')]) expect(count(p, CLAUSE)).toBe(1);
  });

  it('a one-line fix is reviewed: the small-diff floor holds for a whole PR only', async () => {
    const tiny = 'diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-a\n+b\n';
    expect((await run('plain', { diffText: tiny })).prompts).toHaveLength(0);
    const { prompts, result } = await run('follow', { diffText: tiny, followUp: FOLLOW_UP });
    expect(prompts).toHaveLength(1);
    expect(result.reviews[0].terminalState).toBe('reviewed');
  });
});

describe('the trail and the receipt', () => {
  it('packet.gate.json records sinceSha beside headSha, and only on a follow-up run', async () => {
    expect(gatePacket((await run('follow', { followUp: FOLLOW_UP })).dir)).toMatchObject({ headSha: HEAD, sinceSha: SINCE });
    expect(gatePacket((await run('plain')).dir)).not.toHaveProperty('sinceSha');
  });

  // The worst case for the receipt key: `since` at the branch point, so the follow-up diff IS the PR's.
  it('mints no receipt, even over the exact bytes of the whole PR', async () => {
    const store = path.join(out, 'receipts');
    const follow = await run('follow', { followUp: FOLLOW_UP });
    expect(follow.result.receiptCandidate).toBeUndefined();
    expect(follow.result.receiptError).toBe(FOLLOW_UP_NO_RECEIPT);

    const whole = await run('plain');
    const candidate = whole.result.receiptCandidate;
    if (!candidate) throw new Error('the whole-PR control run must qualify');
    expect(follow.result.acquired.canonicalDigest).toBe(candidate.diffDigest);
    const key: ReceiptKey = { baseSha: candidate.baseSha, diffDigest: candidate.diffDigest, headSha: candidate.headSha, policyHash: candidate.policyHash, repo: candidate.repo };
    const required: ReviewerId[] = ['grok'];
    const check = () =>
      isDiffReviewed(
        { coverage: whole.result.acquired.coverage, key, required },
        { readReceipt: (k) => readReceipt(store, k), readReview: (_runId, id) => whole.result.reviews.find((r) => r.reviewerId === id) ?? null }
      );
    expect(check()).toMatchObject({ reason: 'no-receipt', reviewed: false });
    writeReceipt(store, candidate);
    expect(check().reviewed).toBe(true); // the control: the same question, answered by a whole-PR run
  });
});

describe('the Claude producer', () => {
  const args = { baseSha: BASE, diff: DIFF, directive: 'Add a value.', headSha: HEAD, history: true, worktree: '/tmp/wt' };

  it.each([
    ['whole', args],
    ['one part', { ...args, scope: 'part 1 of 2' }],
  ])('%s: the clause directly after the diff, the true range, and nothing else', (_name, a) => {
    const follow = renderCodeReviewSeatPrompt({ ...a, followUp: FOLLOW_UP });
    expect(follow).toContain(`${DIFF}\n\`\`\`\n\n${CLAUSE}\n\n`);
    expect(follow).toContain(`\`git diff ${SINCE}...${HEAD}\`${RANGE_RESTRICTION}`);
    expect(follow).not.toContain(BASE);
    expect(undo(follow)).toBe(renderCodeReviewSeatPrompt(a));
  });

  it('every part of a review in parts carries it, and the sidecar records sinceSha', async () => {
    const parts = [1, 2].map((i) => ({ diff: section(`p${i}.ts`), index: i, label: `p${i}`, prompt: `PROMPT ${i}` }));
    const prompts: string[] = [];
    const opts = { baseDir: out, baseSha: BASE, claudeConfig: CFG, expectedHeadSha: HEAD, includeClaudeReviewer: true, parts, reviewPrompt: 'PROMPT 1', run: async (p: string) => (prompts.push(p), ok()), worktree: cwd };
    await runClaudeProducer({ ...opts, followUp: FOLLOW_UP, runId: 'follow' });
    expect(prompts.map((p) => count(p, CLAUSE))).toEqual([1, 1]);
    const sidecar = (id: string): unknown => JSON.parse(fs.readFileSync(path.join(reviewDir(out, id), 'prompt.claude.json'), 'utf8'));
    expect(sidecar('follow')).toMatchObject({ baseSha: BASE, sinceSha: SINCE });
    await runClaudeProducer({ ...opts, runId: 'plain' });
    expect(sidecar('plain')).not.toHaveProperty('sinceSha');
  });
});

describe('the integration seat', () => {
  const args = { baseSha: BASE, headSha: HEAD, scope: 'part 1 — backend', skeleton: '### a.go — part 1\n+ 3: func A()', worktree: '/tmp/wt' };

  it('gets the clause after the skeleton, the true range, and nothing else', () => {
    const follow = renderIntegrationPrompt({ ...args, followUp: FOLLOW_UP });
    expect(follow).toContain(`${args.skeleton}\n\n${INTEGRATION_CLAUSE}\n\n`);
    // The words point at headings this prompt has.
    expect(follow).toMatch(/^## The whole change as a skeleton$[\s\S]*^The skeleton above is NOT[\s\S]*"What to look for" below:[\s\S]*^## What to look for/m);
    expect(follow).not.toMatch(/diff above|the method below/);
    expect(follow).not.toContain(BASE);
    expect(undo(follow)).toBe(renderIntegrationPrompt(args));
  });

  it('the stage hands it over', async () => {
    const prompts: string[] = [];
    await runIntegrationStage({ baseDir: out, baseSha: BASE, config: CFG, expectedHeadSha: HEAD, followUp: FOLLOW_UP, run: async (p) => (prompts.push(p), ok()), runId: 'r', scope: args.scope, skeleton: args.skeleton, worktree: cwd });
    expect(count(prompts[0], INTEGRATION_CLAUSE)).toBe(1);
  });
});

describe('the gate', () => {
  it.each(['packet', 'worktree'] as const)('on %s evidence it gets the scope note before its two jobs, and nothing else', (evidence) => {
    const { findings, injections } = prepareGateFindings(
      [{ findings: [{ body: 'b', confidence: 'high', evidence: { file: 'src/x.ts', line: 2 }, id: 'f1', severity: 'high', title: 't' }], ok: true, summary: '', voiceId: 'codex' }],
      parsePacketHunks(DIFF)
    );
    const note = followUpGateNote({ evidence, headSha: HEAD, sinceSha: SINCE });
    const follow = renderGatePrompt(findings, injections, evidence, { followUp: { headSha: HEAD, sinceSha: SINCE } });
    expect(follow).toContain(`do NOT propose\nedits.\n\n${note}\n\nDo TWO jobs:\n`);
    expect(follow.replace(`\n\n${note}\n\n`, ' ')).toBe(renderGatePrompt(findings, injections, evidence));
    // Never a field this prompt does not define.
    expect(follow.includes('dependsOn')).toBe(evidence === 'worktree');
  });
});
