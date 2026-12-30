import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { reviewDir } from '../../core/artifacts';
import type { ReviewFinding } from '../../core/types';
import type { ResolvedVoiceConfig } from '../brainstorm/types';
import type { VoiceRunResult } from '../brainstorm/voices';

import {
  GATE_TRAIL_SCHEMA_VERSION,
  gateAuthorityActive,
  gateDispositionSummary,
  type GateFinding,
  type GateRunner,
  honoredHighDismissals,
  parseGateEnvelope,
  prepareGateFindings,
  reconcileGateVerdicts,
  renderGateVerdicts,
  renderHighGate,
  resolveHighGate,
  runGate,
  SHADOW_GATE_SCHEMA_VERSION,
  validateCitation,
  verdictCounts,
  writeGateVerdictsTrail,
} from './gate';
import { parsePacketHunks, persistGatePacket } from './gate-hunks';
import type { PrConversation } from './pr-conversation';
import type { VoiceReview } from './synthesis';

const CFG: ResolvedVoiceConfig = { cmd: 'claude', effort: 'default', id: 'claude', model: 'default', vendor: 'anthropic' };
const HEAD = 'HEADSHA';
const okRun = (raw: string): VoiceRunResult => ({ ok: true, raw, stderrTail: '', timedOut: false });
const scrub = (s: string): string => s;

// A diff whose new-side line 3 is a UNIQUE, ≥16-non-ws-char code line — a clean anchor.
const DIFF = `diff --git a/src/x.ts b/src/x.ts
--- a/src/x.ts
+++ b/src/x.ts
@@ -1,4 +1,5 @@
 export function x() {
   const a = compute();
+  const veryUniqueGroundingLineHere = a.value.length;
   return a;
 }
`;
const ANCHOR = 'const veryUniqueGroundingLineHere = a.value.length;';

function f(over: Partial<ReviewFinding> = {}): ReviewFinding {
  return { body: 'b', confidence: 'high', evidence: { file: 'src/x.ts', line: 3 }, id: 'f1', severity: 'high', title: 't', ...over };
}
function review(voiceId: string, findings: ReviewFinding[]): VoiceReview {
  return { findings, ok: true, summary: `${voiceId} read`, voiceId };
}
function gf(over: Partial<GateFinding> = {}): GateFinding {
  return {
    anchorSide: 'new', body: 'b', file: 'src/x.ts', findingId: 'codex#1', hunkCode: [ANCHOR],
    hunkLabel: 'H1', line: 3, resolved: true, reviewer: 'codex', severity: 'high',
    title: 't', truncated: false, ...over,
  };
}
function envelope(verdicts: unknown[], over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    synthesis: { agreements: [], bottomLine: 'bl', disagreements: [] },
    verdicts,
    ...over,
  });
}

// ── DC2 — grounded citation validation + minimum-anchor negatives ──────────────────────
describe('validateCitation — own-hunk substring + deterministic minimum anchor (DC2)', () => {
  const codeLines = [
    'function n() {',
    'return x;',
    'const dup = repeatedBoilerplateLineHere();',
    'const dup = repeatedBoilerplateLineHere();',
    'const okLongUniqueAnchorLine = compute(value);',
    '}',
  ];

  it('accepts a citation quoting a unique ≥16-non-ws line (whitespace-normalized)', () => {
    expect(validateCitation('here → const okLongUniqueAnchorLine = compute(value);', codeLines).valid).toBe(true);
    // extra whitespace in the quote still matches (normalized)
    expect(validateCitation('const   okLongUniqueAnchorLine =    compute(value);', codeLines).valid).toBe(true);
  });

  it('REJECTS a `}`-only line and a <16-non-ws fragment (fail predicate a)', () => {
    expect(validateCitation('the code is just }', codeLines).valid).toBe(false);
    expect(validateCitation('return x;', codeLines).valid).toBe(false); // 8 non-ws chars
    expect(validateCitation('function n() {', codeLines).valid).toBe(false); // 12 non-ws chars
  });

  it('REJECTS a repeated idiom line (fail predicate b — not unique-in-hunk)', () => {
    expect(validateCitation('const dup = repeatedBoilerplateLineHere();', codeLines).valid).toBe(false);
  });

  it('REJECTS an empty citation and a citation not in the hunk at all', () => {
    expect(validateCitation('', codeLines).valid).toBe(false);
    expect(validateCitation('a line that is nowhere in this hunk whatsoever', codeLines).valid).toBe(false);
  });
});

// ── DC10 — envelope parse + host-owned reconciliation per-entry policy ─────────────────
describe('parseGateEnvelope — schemaVersion fail-closed + unparseable (DC10 · constraint #2)', () => {
  it('parses a well-formed envelope', () => {
    const p = parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'r', verdict: 'agree' }]));
    expect('failure' in p).toBe(false);
    if (!('failure' in p)) {
      expect(p.bottomLine).toBe('bl');
      expect(p.verdicts).toEqual([{ citation: undefined, findingId: 'codex#1', reason: 'r', verdict: 'agree' }]);
    }
  });

  it('a MISSING or UNSUPPORTED schemaVersion ⇒ unknown-schema (whole envelope fails closed)', () => {
    expect(parseGateEnvelope(JSON.stringify({ synthesis: {}, verdicts: [] }))).toEqual({ failure: 'unknown-schema' });
    expect(parseGateEnvelope(envelope([], { schemaVersion: 99 }))).toEqual({ failure: 'unknown-schema' });
  });

  it('a fully-unparseable reply ⇒ gate-failed', () => {
    expect(parseGateEnvelope('no json at all here')).toEqual({ failure: 'gate-failed' });
  });

  it('an over-cap reason is clipped to REASON_CAP with a trailing ellipsis (not cut mid-word blind)', () => {
    const long = 'word '.repeat(300).trim(); // ~1499 chars, well over the 700 cap
    const p = parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: long, verdict: 'agree' }]));
    if ('failure' in p) throw new Error('expected a parsed envelope');
    const { reason } = p.verdicts[0];
    expect(reason.length).toBe(700);
    expect(reason.endsWith('…')).toBe(true);
    expect(reason.endsWith(' …')).toBe(false); // trailing space trimmed before the ellipsis
  });

  it('a reason at/under the cap is passed through untouched (no ellipsis)', () => {
    const p = parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'short reason.', verdict: 'agree' }]));
    if ('failure' in p) throw new Error('expected a parsed envelope');
    expect(p.verdicts[0].reason).toBe('short reason.');
  });
});

describe('reconcileGateVerdicts — host-owned per-entry policy (DC10)', () => {
  it('applies missing / duplicate / unknown-id / bad-enum / agree deterministically; severity untouched', () => {
    const findings = [gf({ findingId: 'codex#1' }), gf({ findingId: 'grok#1' }), gf({ findingId: 'codex#2' }), gf({ findingId: 'grok#2' })];
    const parsed = parseGateEnvelope(
      envelope([
        { findingId: 'codex#1', reason: 'ok', verdict: 'agree' },
        { findingId: 'grok#1', reason: 'a', verdict: 'false' },
        { findingId: 'grok#1', reason: 'b', verdict: 'agree' }, // duplicate → all discarded
        { findingId: 'grok#2', reason: 'x', verdict: 'maybe' }, // bad enum
        { findingId: 'zzz#9', reason: 'x', verdict: 'agree' }, // unknown id → ignored+warned
        // codex#2 has NO entry → missing
      ])
    );
    const { records, warnings } = reconcileGateVerdicts(findings, parsed);
    const byId = Object.fromEntries(records.map((r) => [r.findingId, r]));
    expect(byId['codex#1']).toMatchObject({ downgradeReason: null, effectiveVerdict: 'agree', rawVerdict: 'agree' });
    expect(byId['grok#1']).toMatchObject({ downgradeReason: 'duplicate', effectiveVerdict: 'unverified', rawVerdict: null });
    expect(byId['codex#2']).toMatchObject({ downgradeReason: 'missing', effectiveVerdict: 'unverified' });
    expect(byId['grok#2']).toMatchObject({ downgradeReason: 'bad-enum', effectiveVerdict: 'unverified', rawVerdict: 'maybe' });
    // the host owns severity — nothing the gate echoed altered it
    expect(records.every((r) => r.severity === 'high')).toBe(true);
    expect(warnings.some((w) => w.includes('zzz#9'))).toBe(true);
  });

  it('only a WHOLE-envelope failure ⇒ every finding unverified with that machine reason', () => {
    const findings = [gf({ findingId: 'codex#1' }), gf({ findingId: 'grok#1' })];
    for (const failure of ['gate-failed', 'unknown-schema', 'packet-fail'] as const) {
      const { records } = reconcileGateVerdicts(findings, { failure });
      expect(records.every((r) => r.effectiveVerdict === 'unverified' && r.downgradeReason === failure)).toBe(true);
    }
  });

  it('a `false` verdict — valid citation honored, invalid/missing/out-of-packet downgraded (DC2)', () => {
    const good = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' })],
      parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' }]))
    ).records[0];
    expect(good).toMatchObject({ downgradeReason: null, effectiveVerdict: 'false' });

    // no citation
    expect(
      reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'r', verdict: 'false' }]))).records[0]
    ).toMatchObject({ downgradeReason: 'invalid-citation', effectiveVerdict: 'unverified', rawVerdict: 'false' });

    // non-matching citation
    expect(
      reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ citation: 'not in the hunk', findingId: 'codex#1', reason: 'r', verdict: 'false' }]))).records[0]
    ).toMatchObject({ downgradeReason: 'invalid-citation', effectiveVerdict: 'unverified' });

    // out-of-packet (finding never resolved to a hunk) → no dismissal
    expect(
      reconcileGateVerdicts([gf({ hunkCode: [], resolved: false })], parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'r', verdict: 'false' }]))).records[0]
    ).toMatchObject({ downgradeReason: 'invalid-citation', effectiveVerdict: 'unverified' });
  });
});

// ── DC12 — truncation ineligibility (host-forced, regardless of citation) ──────────────
describe('reconcileGateVerdicts — truncated finding is dismissal-INELIGIBLE (DC12)', () => {
  it('forces a truncated finding\'s `false` (even with a valid citation) to unverified(truncated)', () => {
    const rec = reconcileGateVerdicts(
      [gf({ truncated: true })],
      parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' }]))
    ).records[0];
    expect(rec).toMatchObject({ downgradeReason: 'truncated', effectiveVerdict: 'unverified', rawVerdict: 'false' });
  });
});

// ── Postable text (A+): agree posts verbatim, partial narrows via ops, else not-postable ──
describe('reconcileGateVerdicts — postable text (A+)', () => {
  const body = 'The pool leaks a connection because release() is never called, and it always crashes.';

  it('agree ⇒ postableBody is the reviewer body VERBATIM', () => {
    const r = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' })],
      parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'ok', verdict: 'agree' }]))
    ).records[0];
    expect(r).toMatchObject({ effectiveVerdict: 'agree', postableBody: body, postableStatus: 'postable' });
  });

  it('partial ⇒ postableBody is the body narrowed by the ops', () => {
    const r = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' })],
      parseGateEnvelope(
        envelope([{ findingId: 'codex#1', ops: [{ op: 'strike', quote: ', and it always crashes' }], reason: 'overstated', rescoredSeverity: 'medium', verdict: 'partial' }])
      )
    ).records[0];
    expect(r.postableStatus).toBe('postable');
    expect(r.postableBody).toBe('The pool leaks a connection because release() is never called.');
    expect(r.rescoredSeverity).toBe('medium');
  });

  it('a partial the gate could not narrow (no ops) ⇒ escalated, never posts', () => {
    const r = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' })],
      parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'overstated', verdict: 'partial' }]))
    ).records[0];
    expect(r).toMatchObject({ effectiveVerdict: 'partial', postableBody: null, postableStatus: 'escalated' });
  });

  it('a partial carries its verified kernel (trail v10) — advisory, posting unchanged', () => {
    const r = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' })],
      parseGateEnvelope(
        envelope([
          {
            findingId: 'codex#1',
            kernel: { effort: 'quick-win', fix: 'call release() in a finally block' },
            ops: [{ op: 'strike', quote: ', and it always crashes' }],
            reason: 'overstated',
            verdict: 'partial',
          },
        ])
      )
    ).records[0];
    expect(r.verifiedKernel).toEqual({ effort: 'quick-win', fix: 'call release() in a finally block' });
    expect(r.postableStatus).toBe('postable');
    expect(r.postableBody).toBe('The pool leaks a connection because release() is never called.');
  });

  it('a kernel on an agree is dropped — nothing was narrowed away for it to preserve', () => {
    const r = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' })],
      parseGateEnvelope(
        envelope([
          {
            findingId: 'codex#1',
            kernel: { effort: 'quick-win', fix: 'call release() in a finally block' },
            reason: 'ok',
            verdict: 'agree',
          },
        ])
      )
    ).records[0];
    expect(r.effectiveVerdict).toBe('agree');
    expect(r.verifiedKernel).toBeUndefined();
  });

  it('a malformed kernel parses to absent without touching the verdict', () => {
    const r = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' })],
      parseGateEnvelope(
        envelope([
          {
            findingId: 'codex#1',
            kernel: { effort: 'someday', fix: 'x'.repeat(400) },
            ops: [{ op: 'strike', quote: ', and it always crashes' }],
            reason: 'overstated',
            verdict: 'partial',
          },
        ])
      )
    ).records[0];
    expect(r.effectiveVerdict).toBe('partial');
    expect(r.verifiedKernel).toBeUndefined();
  });

  it('false / unverified ⇒ not-postable (null body)', () => {
    const [f, u] = reconcileGateVerdicts(
      [gf({ body, findingId: 'codex#1' }), gf({ body, findingId: 'grok#1' })],
      parseGateEnvelope(
        envelope([
          { citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' },
          { findingId: 'grok#1', reason: 'ungrounded', verdict: 'unverified' },
        ])
      )
    ).records;
    expect(f).toMatchObject({ effectiveVerdict: 'false', postableBody: null, postableStatus: 'not-postable' });
    expect(u).toMatchObject({ effectiveVerdict: 'unverified', postableBody: null, postableStatus: 'not-postable' });
  });

  it('the durable trail schema is bumped to v16 (the dormant reach size; v15 was the tests class; v14 was raised/reach/docs/dependency-code/control; product docRef/docVerified was v13, base drift v12, scope v11, verifiedKernel v10, premise v9, duplicateOf/duplicates v8, verifyRequested v7, settlement v6, postable/placement/anchorSide/tldr v2–v5)', () => {
    expect(GATE_TRAIL_SCHEMA_VERSION).toBe(16);
  });

  describe('duplicateOf → threaded duplicate echoes (trail v8)', () => {
    // Two reviewers, one defect: grok#1 confirmed with the benign framing shown, codex#4
    // unverified (hunk unavailable) but carrying the sentence that names the dangerous
    // direction. The proven failure mode is that dedup-by-prose sheds codex#4's framing;
    // the pointer must thread it onto the primary instead.
    const twoFindings = [
      gf({ findingId: 'grok#1', reviewer: 'grok', body: 'destination guard rejects portfolio destinations' }),
      gf({
        findingId: 'codex#4',
        reviewer: 'codex',
        body: 'portfolio-to-account transfers PASS this guard',
        resolved: false,
      }),
    ];

    it('threads the duplicate claim onto the primary and marks the duplicate', () => {
      const { records, warnings } = reconcileGateVerdicts(twoFindings, {
        agreements: [],
        bottomLine: '',
        disagreements: [],
        verdicts: [
          { findingId: 'grok#1', reason: 'grounded', verdict: 'agree' },
          { findingId: 'codex#4', duplicateOf: 'grok#1', reason: 'same defect as grok#1; adds the passing direction', verdict: 'unverified' },
        ],
      });
      expect(warnings).toEqual([]);
      const primary = records.find((r) => r.findingId === 'grok#1')!;
      const dup = records.find((r) => r.findingId === 'codex#4')!;
      expect(dup.duplicateOf).toBe('grok#1');
      expect(dup.effectiveVerdict).toBe('unverified');
      expect(primary.duplicates).toHaveLength(1);
      expect(primary.duplicates![0]).toMatchObject({
        findingId: 'codex#4',
        reviewer: 'codex',
        claim: 'portfolio-to-account transfers PASS this guard',
      });
      // The threaded claim never touches what posts: the primary's postable body is verbatim.
      expect(primary.postableBody).toBe('destination guard rejects portfolio destinations');
    });

    it('drops the pointer with a warning on a confirmed verdict or an unknown/self id', () => {
      const { records, warnings } = reconcileGateVerdicts(twoFindings, {
        agreements: [],
        bottomLine: '',
        disagreements: [],
        verdicts: [
          { duplicateOf: 'codex#4', findingId: 'grok#1', reason: 'grounded', verdict: 'agree' },
          { duplicateOf: 'nosuch#9', findingId: 'codex#4', reason: 'same defect', verdict: 'unverified' },
        ],
      });
      expect(warnings).toHaveLength(2);
      expect(warnings[0]).toContain('only an unverified verdict may defer');
      expect(warnings[1]).toContain('not a different, known findingId');
      for (const r of records) {
        expect(r.duplicateOf).toBeUndefined();
        expect(r.duplicates).toBeUndefined();
      }
    });
  });

  it('verify:"run" rides ONLY a confirmed verdict onto the record (a hedge on unverified is dropped)', () => {
    const { records } = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' }), gf({ findingId: 'codex#2' })],
      {
        agreements: [],
        bottomLine: '',
        disagreements: [],
        verdicts: [
          { findingId: 'codex#1', reason: 'real', verdict: 'agree', verify: 'run' },
          { findingId: 'codex#2', reason: 'execution-decidable: run it', verdict: 'unverified', verify: 'run' },
        ],
      }
    );
    expect(records.find((r) => r.findingId === 'codex#1')?.verifyRequested).toBe(true);
    expect(records.find((r) => r.findingId === 'codex#2')?.verifyRequested).toBeUndefined();
  });
});

// ── The gate-generated TLDR (trail v5) ─────────────────────────────────────────────────
//
// A LABELED, ADDITIVE plain-English summary produced by the SAME seat that grounded the finding,
// so it ships inside the verified trail. Three properties carry the whole feature: a CONFIRMED
// verdict carries it, an unconfirmed one never does, and a model that simply forgets it must not
// cost the verdict (the finding is the product; the summary is a convenience on top of it).
describe('reconcileGateVerdicts — the gate-generated TLDR (trail v5)', () => {
  const TLDR =
    "If accounts are still loading the balance check silently skips, so you can press Next with an amount over your balance. Let's gate Next on accounts being fully loaded.";
  const body = 'The pool leaks a connection because release() is never called, and it always crashes.';

  it('an agree carries the gate TLDR onto the record', () => {
    const r = reconcileGateVerdicts(
      [gf()],
      parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'ok', tldr: TLDR, verdict: 'agree' }]))
    ).records[0];
    expect(r.tldr).toBe(TLDR);
  });

  it('a partial carries one too — it summarizes the NARROWED claim', () => {
    const r = reconcileGateVerdicts(
      [gf({ body })],
      parseGateEnvelope(
        envelope([
          { findingId: 'codex#1', ops: [{ op: 'strike', quote: ', and it always crashes' }], reason: 'overstated', tldr: TLDR, verdict: 'partial' },
        ])
      )
    ).records[0];
    expect(r).toMatchObject({ effectiveVerdict: 'partial', postableStatus: 'postable', tldr: TLDR });
  });

  it('an over-long TLDR is CAPPED at 280 chars (marked), never allowed through whole', () => {
    const r = reconcileGateVerdicts(
      [gf()],
      parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'ok', tldr: 'x'.repeat(400), verdict: 'agree' }]))
    ).records[0];
    expect(r.tldr).toHaveLength(280);
    expect(r.tldr?.endsWith('…')).toBe(true);
  });

  it('a MISSING tldr is null — it NEVER costs the verdict (an old-shape reply still posts)', () => {
    const r = reconcileGateVerdicts(
      [gf({ body })],
      parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'ok', verdict: 'agree' }]))
    ).records[0];
    expect(r.tldr).toBeNull();
    expect(r).toMatchObject({ effectiveVerdict: 'agree', postableBody: body, postableStatus: 'postable' });
  });

  it('a `false` gets NO tldr even when the model sent one (nothing confirmed to summarize)', () => {
    const r = reconcileGateVerdicts(
      [gf()],
      parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', tldr: TLDR, verdict: 'false' }]))
    ).records[0];
    expect(r).toMatchObject({ effectiveVerdict: 'false', tldr: null });
  });

  it('a HOST-DOWNGRADED verdict gets none either — the summary follows the EFFECTIVE verdict', () => {
    // A truncated finding's `false` is forced to unverified(truncated); its TLDR must not survive
    // the downgrade, or a dismissed claim would still hand a host a confident one-liner to post.
    const r = reconcileGateVerdicts(
      [gf({ truncated: true })],
      parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', tldr: TLDR, verdict: 'false' }]))
    ).records[0];
    expect(r).toMatchObject({ downgradeReason: 'truncated', effectiveVerdict: 'unverified', tldr: null });
  });

  it('a WHOLE-envelope failure leaves every record without one', () => {
    const r = reconcileGateVerdicts([gf()], { failure: 'gate-failed' }).records[0];
    expect(r.tldr).toBeNull();
  });
});

// ── DC1 — prepare findings: HIGH-first ordering, dedup, windowing + byte-budget truncation
describe('prepareGateFindings — deterministic budgeting (DC1)', () => {
  it('orders injection labels HIGH-first (severity → reviewer → index)', () => {
    const DIFF2 = `diff --git a/src/y.ts b/src/y.ts
--- a/src/y.ts
+++ b/src/y.ts
@@ -1,3 +1,4 @@
 export function y() {
+  const anotherUniqueGroundingLineY = q.data.size;
   return q;
 }
`;
    const hunks = parsePacketHunks(DIFF + DIFF2);
    const reviews = [
      review('codex', [f({ severity: 'low', evidence: { file: 'src/x.ts', line: 3 } })]),
      review('grok', [f({ severity: 'high', evidence: { file: 'src/y.ts', line: 2 } })]),
    ];
    const { findings } = prepareGateFindings(reviews, hunks);
    const byId = Object.fromEntries(findings.map((r) => [r.findingId, r]));
    // grok's HIGH gets H1 (allocated first), codex's LOW gets H2
    expect(byId['grok#1'].hunkLabel).toBe('H1');
    expect(byId['codex#1'].hunkLabel).toBe('H2');
  });

  it('dedups identical (file, hunk-range) injections — charged once, shared label', () => {
    const hunks = parsePacketHunks(DIFF);
    const reviews = [review('codex', [f(), f({ id: 'f2' })])]; // both cite src/x.ts:3
    const { findings, injections } = prepareGateFindings(reviews, hunks);
    expect(injections).toHaveLength(1);
    expect(findings.map((r) => r.hunkLabel)).toEqual(['H1', 'H1']);
  });

  it('NAMES an over-byte-budget hunk as truncated (dismissal-ineligible), never silently drops it', () => {
    // Two ~45KB windowed hunks; the byte budget (40,960) admits the first, truncates the second.
    const hunks = parsePacketHunks(BIG_FILE('src/a.ts', 'aa') + BIG_FILE('src/b.ts', 'bb'));
    const reviews = [
      review('codex', [
        f({ evidence: { file: 'src/a.ts', line: 20 } }),
        f({ id: 'f2', evidence: { file: 'src/b.ts', line: 20 } }),
      ]),
    ];
    const { findings, injections } = prepareGateFindings(reviews, hunks);
    expect(injections).toHaveLength(1); // only the first fit the budget
    expect(findings[0]).toMatchObject({ hunkLabel: 'H1', truncated: false });
    expect(findings[1]).toMatchObject({ hunkLabel: null, truncated: true }); // budget-dropped
  });

  it('regionShown is FALSE for a finding sharing a big hunk but outside the injected window (codex#f2)', () => {
    // ONE 40-line hunk. The HIGH finding at line 3 is prioritized first and creates the ±25 window
    // (body lines ~1..28). Two MEDIUM findings at lines 38/40 share the hunk's H1 label but sit
    // OUTSIDE that window — their code was never injected, so regionShown must be false even though
    // hunkLabel is non-null. This is what stops the premise pass clustering on unshown code.
    const hunks = parsePacketHunks(BIG_FILE('src/big.ts', 'bg'));
    const reviews = [
      review('codex', [f({ severity: 'high', evidence: { file: 'src/big.ts', line: 3 } })]),
      review('grok', [
        f({ severity: 'medium', evidence: { file: 'src/big.ts', line: 38 } }),
        f({ id: 'f2', severity: 'medium', evidence: { file: 'src/big.ts', line: 40 } }),
      ]),
    ];
    const { findings } = prepareGateFindings(reviews, hunks);
    const byId = Object.fromEntries(findings.map((r) => [r.findingId, r]));
    expect(byId['codex#1']).toMatchObject({ hunkLabel: 'H1', regionShown: true }); // window creator
    expect(byId['grok#1']).toMatchObject({ hunkLabel: 'H1', regionShown: false }); // shared label, unshown line
    expect(byId['grok#2']).toMatchObject({ hunkLabel: 'H1', regionShown: false });
  });

  it('an out-of-diff cite yields no hunk (resolved=false)', () => {
    const { findings } = prepareGateFindings(
      [review('codex', [f({ evidence: { file: 'nope.ts', line: 1 } })])],
      parsePacketHunks(DIFF)
    );
    expect(findings[0]).toMatchObject({ anchorSide: null, hunkLabel: null, resolved: false });
  });

  // WHICH line space a cite resolved in decides whether it may be anchored as a RIGHT comment on a
  // staged review. resolveFindingHunk falls back to OLD-side numbers for a deletion-only hunk, and
  // posting one of those on the RIGHT is a 422 that fails the whole review.
  it('a cite into a NORMAL hunk anchors on the NEW side', () => {
    const { findings } = prepareGateFindings([review('codex', [f({ evidence: { file: 'src/x.ts', line: 3 } })])], parsePacketHunks(DIFF));
    expect(findings[0]).toMatchObject({ anchorSide: 'new', resolved: true });
  });

  it('a cite into a DELETION-ONLY hunk resolves, but on the OLD side', () => {
    const DELETION = `diff --git a/src/d.ts b/src/d.ts
--- a/src/d.ts
+++ b/src/d.ts
@@ -20,3 +19,0 @@ ctx
-  const goneAtOldLineTwenty = releaseTheLock();
-  const alsoGoneAtOldLineTwentyOne = removedTwo();
-  const thirdGoneAtOldLineTwentyTwo = removedThree();
`;
    const { findings } = prepareGateFindings(
      [review('codex', [f({ evidence: { file: 'src/d.ts', line: 21 } })])],
      parsePacketHunks(DELETION)
    );
    expect(findings[0]).toMatchObject({ anchorSide: 'old', line: 21, resolved: true });
  });
});

// ── DC11 — trail durability gates dismissal-honoring ──────────────────────────────────
describe('honoredHighDismissals + writeGateVerdictsTrail (DC11)', () => {
  it('a validated-false HIGH is honored ONLY after the trail durably writes', () => {
    const records = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' })],
      parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'r', verdict: 'false' }]))
    ).records;
    expect(records[0].effectiveVerdict).toBe('false');
    expect(honoredHighDismissals(records, true)).toEqual(['codex#1']);
    expect(honoredHighDismissals(records, false)).toEqual([]); // trail write failed → NOT honored
  });

  it('writeGateVerdictsTrail returns false on a write failure (read-only dir)', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-gt-'));
    fs.mkdirSync(reviewDir(base, 'r'), { recursive: true });
    fs.chmodSync(reviewDir(base, 'r'), 0o500);
    try {
      expect(writeGateVerdictsTrail(base, 'r', [])).toBe(false);
    } finally {
      fs.chmodSync(reviewDir(base, 'r'), 0o700);
    }
  });
});

// ── Rendering ─────────────────────────────────────────────────────────────────────────
describe('renderGateVerdicts — tags, counts, teeth notice, trail marker', () => {
  it('prints every finding tag + the summary counts line', () => {
    const records = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' }), gf({ findingId: 'grok#1', severity: 'medium' })],
      parseGateEnvelope(envelope([
        { citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' },
        { findingId: 'grok#1', reason: 'real', verdict: 'agree' },
      ]))
    ).records;
    const text = renderGateVerdicts(records, { scrub, trailWritten: true }).join('\n');
    expect(text).toMatch(/\[false\] codex#1/);
    expect(text).toMatch(/\[agree\] grok#1/);
    expect(text).toContain('gate — 1 agree · 0 partial · 1 false (dismissed) · 0 unverified');
    expect(verdictCounts(records)).toEqual({ agree: 1, false: 1, partial: 0, unverified: 0 });
  });

  // A gate that never returned is not a weak gate. Telling the operator to raise the model sends
  // them to tune a seat that never got to reason (the run that prompted this split was already
  // opus@max). And the three envelope failures do not share a recovery — a regate re-reads the
  // SAME persisted packet, so recommending it after a packet-fail sends the operator to repeat a
  // failure verbatim.
  it('gives each whole-envelope failure its own recovery, and never the model hint', () => {
    const expected = {
      'gate-failed': /never returned usable output.*regate/s,
      'packet-fail': /fails the same way; re-run the REVIEW/s,
      'unknown-schema': /schema this engine does not recognize/s,
    } as const;
    for (const [failure, pattern] of Object.entries(expected)) {
      const records = reconcileGateVerdicts([gf()], { failure: failure as 'gate-failed' }).records;
      const text = renderGateVerdicts(records, { scrub, trailWritten: true }).join('\n');
      expect(text, failure).toMatch(pattern);
      expect(text, failure).not.toContain('stronger gate model');
    }
    // the one that must NOT send the operator to re-run the gate
    const packetFail = renderGateVerdicts(
      reconcileGateVerdicts([gf()], { failure: 'packet-fail' }).records,
      { scrub, trailWritten: true }
    ).join('\n');
    expect(packetFail).not.toMatch(/re-run it \(`regate`\)/);
  });

  it('keeps the "teeth did not engage" model hint when the gate RAN and grounded nothing', () => {
    // per-finding downgrade (`missing`), not a whole-envelope failure: the seat replied, it just
    // returned no verdict for this finding — that IS the capability-floor signal.
    const parsed = parseGateEnvelope(envelope([]));
    if ('failure' in parsed) throw new Error('fixture envelope must parse');
    const records = reconcileGateVerdicts([gf()], parsed).records;
    const text = renderGateVerdicts(records, { scrub, trailWritten: true }).join('\n');
    expect(text).toContain('gate teeth did not engage');
    expect(text).not.toContain('the gate never returned verdicts');
  });

  it('renders a LOUD trail-failed marker (dismissals not honored)', () => {
    const records = reconcileGateVerdicts([gf()], { failure: 'gate-failed' }).records;
    const text = renderGateVerdicts(records, { scrub, trailWritten: false }).join('\n');
    expect(text).toMatch(/gate trail: FAILED/);
  });
});

// ── DC5 / DC3 / DC12 — runGate end-to-end (fail-closed, trail shape, packet-fail) ──────
describe('runGate — end-to-end (DC3 · DC5 · DC12)', () => {
  function seed(diff = DIFF, headSha = HEAD): { base: string; runId: string } {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-rg-'));
    const runId = 'r';
    persistGatePacket(base, runId, { diff, headSha });
    return { base, runId };
  }
  const reviews = [
    review('codex', [f({ title: 'codex a' }), f({ id: 'f2', title: 'codex b' })]),
    review('grok', [f({ title: 'grok a' })]),
    review('claude', [f({ title: 'claude a' })]),
  ];
  const goodEnvelope = envelope([
    { citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' },
    { findingId: 'codex#2', reason: 'real', verdict: 'agree' },
    { findingId: 'grok#1', reason: 'overstated', verdict: 'partial' },
    { findingId: 'claude#1', reason: 'cannot ground', verdict: 'unverified' },
  ]);

  it('writes gate-verdicts.json with ONE entry per finding across all three reviewers + stable ids (DC3)', async () => {
    const { base, runId } = seed();
    const res = await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, run: async () => okRun(goodEnvelope), runId });
    expect(res.gateTrailWritten).toBe(true);
    expect(res.verdicts.map((v) => v.findingId).sort()).toEqual(['claude#1', 'codex#1', 'codex#2', 'grok#1']);
    const trail = JSON.parse(fs.readFileSync(path.join(reviewDir(base, runId), 'gate-verdicts.json'), 'utf8'));
    expect(trail.schemaVersion).toBe(GATE_TRAIL_SCHEMA_VERSION);
    expect(trail.verdicts).toHaveLength(4);
    // the validated-false HIGH is honored (trail written); its raw + effective are BOTH recorded
    const codex1 = trail.verdicts.find((v: { findingId: string }) => v.findingId === 'codex#1');
    expect(codex1).toMatchObject({ effectiveVerdict: 'false', rawVerdict: 'false' });
    expect(honoredHighDismissals(res.verdicts, res.gateTrailWritten)).toEqual(['codex#1']);
  });

  it('FAIL-CLOSED: a spawn throw / timeout / unparseable ⇒ fallback synthesis + all unverified, never throws (DC5)', async () => {
    for (const run of [
      async () => { throw new Error('boom'); },
      async (): Promise<VoiceRunResult> => ({ ok: false, raw: null, stderrTail: '', timedOut: true }),
      async () => okRun('not json'),
    ]) {
      const { base, runId } = seed();
      const res = await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, run, runId });
      expect(res.synthesis.degraded).toBe(true);
      expect(res.verdicts.every((v) => v.effectiveVerdict === 'unverified' && v.downgradeReason === 'gate-failed')).toBe(true);
      expect(res.gateTrailWritten).toBe(true); // the unverified trail STILL writes (audit)
    }
  });

  // The runner names WHY a seat came back empty (persistent transient API error, operator usage
  // limit, an error result, a wedged seat reclaimed by the watchdog). Until 2026-08-19 the gate
  // collapsed all of them to "gate produced no output", which is how a real dead run (the
  // 2026-08-19 incident's review) left no way to tell a retryable 529 from a wedged seat.
  it('carries the runner failWhy + stderr tail into the log and the synthesis error', async () => {
    const { base, runId } = seed();
    const logged: string[] = [];
    const res = await runGate({
      baseDir: base,
      config: CFG,
      expectedHeadSha: HEAD,
      log: (m) => logged.push(m),
      reviews,
      run: async (): Promise<VoiceRunResult> => ({
        failWhy: 'persistent transient API error after 3 attempts',
        ok: false,
        raw: null,
        stderrTail: 'API Error: 529 overloaded_error',
        timedOut: false,
      }),
      runId,
    });
    const line = logged.join('\n');
    expect(line).toContain('persistent transient API error after 3 attempts');
    expect(line).toContain('529 overloaded_error');
    expect(res.synthesis.error).toContain('persistent transient API error after 3 attempts');
    expect(res.synthesis.error).toContain('529 overloaded_error');
    // still fail-closed: the named cause changes the DIAGNOSIS, never the verdicts
    expect(res.verdicts.every((v) => v.effectiveVerdict === 'unverified')).toBe(true);
  });

  // Losing the gate costs the WHOLE run (every finding drops to unverified); a second gate costs
  // one seat. The 2026-08-19 incident's gate returned nothing after 13 min and a regate over
  // the byte-identical packet landed 4 agree / 2 partial / 0 unverified — the failure was transient.
  it('re-spawns ONCE when the seat returns empty, and the retry\'s verdicts stand', async () => {
    const { base, runId } = seed();
    const logged: string[] = [];
    let calls = 0;
    const res = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, log: (m) => logged.push(m), reviews, runId,
      run: async (): Promise<VoiceRunResult> => {
        calls += 1;
        return calls === 1
          ? { ok: false, raw: null, stderrTail: '', timedOut: false }
          : okRun(goodEnvelope);
      },
    });
    expect(calls).toBe(2);
    expect(logged.join('\n')).toContain('re-spawning once');
    expect(res.verdicts.every((v) => v.downgradeReason === 'gate-failed')).toBe(false);
    expect(verdictCounts(res.verdicts).unverified).toBeLessThan(res.verdicts.length);
  });

  it('does NOT re-spawn what a retry cannot fix: usage limit, timeout, spawn throw', async () => {
    const cases: [string, () => Promise<VoiceRunResult>][] = [
      // the window is closed until its reset time — a retry burns wall clock for nothing
      ['usage limit', async () => ({ failWhy: 'operator usage limit reached — resets 5pm', ok: false, raw: null, stderrTail: '', timedOut: false })],
      // it was working and too slow; a re-spawn just spends the budget twice
      ['timeout', async () => ({ ok: false, raw: null, stderrTail: '', timedOut: true })],
    ];
    for (const [label, run] of cases) {
      const { base, runId } = seed();
      let calls = 0;
      const res = await runGate({
        baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, runId,
        run: async (...a: Parameters<typeof run>) => { calls += 1; return run(...a); },
      });
      expect(calls, label).toBe(1);
      expect(res.verdicts.every((v) => v.effectiveVerdict === 'unverified'), label).toBe(true);
    }
    // a spawn that THREW never produced a seat — a different fault, and gateSpawned stays false
    const { base, runId } = seed();
    let throws = 0;
    const res = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, runId,
      run: async () => { throws += 1; throw new Error('boom'); },
    });
    expect(throws).toBe(1);
    expect(res.gateSpawned).toBe(false);
  });

  // The retry can REPLACE a named cause with a vaguer one: a bare empty reply after a named 529
  // would erase the 529 — the exact information loss this whole change exists to stop.
  it('keeps BOTH causes when the retry fails differently from the first attempt', async () => {
    const { base, runId } = seed();
    let calls = 0;
    const res = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, runId,
      run: async (): Promise<VoiceRunResult> => {
        calls += 1;
        return calls === 1
          ? { failWhy: 'reviewer returned an error result (API status 529)', ok: false, raw: null, stderrTail: '', timedOut: false }
          : { ok: false, raw: null, stderrTail: '', timedOut: false }; // vaguer: no failWhy at all
      },
    });
    expect(res.synthesis.error).toContain('API status 529');
    expect(res.synthesis.error).toContain('gate produced no output');
  });

  it('falls back exactly as before when BOTH attempts come back empty', async () => {
    const { base, runId } = seed();
    let calls = 0;
    const res = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, runId,
      run: async (): Promise<VoiceRunResult> => {
        calls += 1;
        return { failWhy: 'reviewer returned an error result (API status 529)', ok: false, raw: null, stderrTail: '', timedOut: false };
      },
    });
    expect(calls).toBe(2);
    expect(res.synthesis.degraded).toBe(true);
    expect(res.verdicts.every((v) => v.effectiveVerdict === 'unverified' && v.downgradeReason === 'gate-failed')).toBe(true);
    expect(res.synthesis.error).toContain('API status 529');
  });

  // The reply is the only record of how the gate reasoned about each finding. probe-gate has
  // persisted its transcript since it shipped; the review gate persisted nothing, so a run whose
  // verdicts looked wrong could not be re-read.
  it('persists the gate transcript — on a clean run AND on an unparseable envelope', async () => {
    for (const [reply, label] of [
      [goodEnvelope, 'clean'],
      ['not json', 'unparseable'],
    ] as const) {
      const { base, runId } = seed();
      await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, run: async () => okRun(reply), runId });
      const raw = path.join(reviewDir(base, runId), 'gate.raw.md');
      expect(fs.existsSync(raw), label).toBe(true);
      expect(fs.readFileSync(raw, 'utf8'), label).toContain(label === 'clean' ? 'codex#1' : 'not json');
    }
  });

  // 2026-10-14: no gate, on either vendor, left timing, usage or a stream — a verdict that said a
  // cited file "was not found" with the tree open could not be checked. Now the primary leaves
  // gate-diagnostics.json + gate-stream.jsonl beside gate.raw.md, the shadow its own pair, and the
  // facts land on a FAILED gate too (that is the run that most needs reading).
  it('persists the gate run facts + stream for the primary and the shadow, on success and on failure', async () => {
    const stream = '{"type":"system","subtype":"init"}\n{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/wt/a.ts"}}]}}\n';
    const withStream = (raw: string | null): VoiceRunResult => ({ ok: raw !== null, raw, stderrTail: '', stream, timedOut: false });
    const { base, runId } = seed();
    const shadowCfg: ResolvedVoiceConfig = { ...CFG, id: 'codex', model: 'gpt-x', vendor: 'openai' };
    const res = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, run: async () => withStream(goodEnvelope), runId,
      shadow: { config: shadowCfg, run: async () => withStream(goodEnvelope) },
    });
    expect(res.synthesis.degraded).toBe(false);
    const dir = reviewDir(base, runId);
    const diag = JSON.parse(fs.readFileSync(path.join(dir, 'gate-diagnostics.json'), 'utf8')) as { elapsedMs: number; usage?: { toolCalls?: number } };
    expect(diag.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(diag.usage?.toolCalls).toBe(1);
    expect(fs.readFileSync(path.join(dir, 'gate-stream.jsonl'), 'utf8')).toBe(stream);
    expect(fs.existsSync(path.join(dir, 'shadow-gate-codex-diagnostics.json'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'shadow-gate-codex-stream.jsonl'), 'utf8')).toBe(stream);

    // A gate that produced nothing still leaves its facts (and no stream file when it kept none).
    const dead = seed();
    await runGate({ baseDir: dead.base, config: CFG, expectedHeadSha: HEAD, reviews, run: async () => ({ failWhy: 'reviewer returned an error result (API status 529)', ok: false, raw: null, stderrTail: 'tail', timedOut: false }), runId: dead.runId });
    const deadDiag = JSON.parse(fs.readFileSync(path.join(reviewDir(dead.base, dead.runId), 'gate-diagnostics.json'), 'utf8')) as { failWhy?: string };
    expect(deadDiag.failWhy).toContain('API status 529');
    expect(fs.existsSync(path.join(reviewDir(dead.base, dead.runId), 'gate-stream.jsonl'))).toBe(false);
  });

  // `gateSpawned` is what the run's REALIZED evidence for the `gate` seat is derived from. A gate
  // that never spawned read NOTHING, so a receipt must not attest it read the worktree; one that
  // spawned and returned garbage DID have the tree open, and says so honestly.
  it('gateSpawned is false ONLY when the seat never ran (no healthy reviewer / spawn threw)', async () => {
    const good = async (): Promise<VoiceRunResult> => okRun(goodEnvelope);
    const threw = async (): Promise<VoiceRunResult> => { throw new Error('boom'); };
    const timedOut = async (): Promise<VoiceRunResult> => ({ ok: false, raw: null, stderrTail: '', timedOut: true });
    const garbage = async (): Promise<VoiceRunResult> => okRun('not json');
    const noHealthy = [{ ...review('codex', [f({ title: 'x' })]), ok: false }];

    const cases: [string, () => Promise<VoiceRunResult>, typeof reviews, boolean][] = [
      ['a clean run', good, reviews, true],
      ['spawn threw — never reached the worktree', threw, reviews, false],
      ['no healthy reviewer — the seat is never spawned', good, noHealthy, false],
      // Ran, but produced nothing usable: it still had the worktree open as its cwd.
      ['timed out after spawning', timedOut, reviews, true],
      ['unparseable envelope', garbage, reviews, true],
    ];
    for (const [label, run, rs, expected] of cases) {
      const { base, runId } = seed();
      const res = await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews: rs, run, runId });
      expect(res.gateSpawned, label).toBe(expected);
    }
  });

  // ── The SHADOW gate (audit-only, champion/challenger) ──────────────────────────────
  describe('shadow gate', () => {
    const SHADOW_CFG: ResolvedVoiceConfig = { cmd: 'codex', effort: 'xhigh', id: 'codex', model: 'gpt-5.6-sol', vendor: 'openai' };
    const shadowArtifact = (base: string, runId: string) =>
      JSON.parse(fs.readFileSync(path.join(reviewDir(base, runId), 'shadow-gate-codex-verdicts.json'), 'utf8'));

    it('judges the IDENTICAL prompt, writes both artifacts, and records the comparison', async () => {
      const { base, runId } = seed();
      const prompts: { primary?: string; shadow?: string } = {};
      const res = await runGate({
        baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews,
        run: async (p) => { prompts.primary = p; return okRun(goodEnvelope); },
        runId,
        shadow: { config: SHADOW_CFG, run: async (p) => { prompts.shadow = p; return okRun(goodEnvelope); } },
      });
      // property 3: same input — byte-identical prompt, judge vs judge
      expect(prompts.shadow).toBe(prompts.primary);
      // property 1: the primary result is the authority, unchanged in shape
      expect(res.verdicts.map((v) => v.findingId).sort()).toEqual(['claude#1', 'codex#1', 'codex#2', 'grok#1']);
      expect(fs.readFileSync(path.join(reviewDir(base, runId), 'shadow-gate-codex.raw.md'), 'utf8')).toBe(goodEnvelope);
      const art = shadowArtifact(base, runId);
      expect(art).toMatchObject({
        authoritative: false,
        ok: true,
        schemaVersion: SHADOW_GATE_SCHEMA_VERSION,
        seat: { effort: 'xhigh', id: 'codex', model: 'gpt-5.6-sol' },
      });
      // identical envelope through the identical reconcile ⇒ full agreement
      expect(art.comparison).toEqual({ compared: 4, disagreements: [], matched: 4 });
      expect(art.verdicts).toHaveLength(4);
    });

    it('seatMeta records the shadow seat\'s stated advisor — on the judged AND the stub path; absent = inherit', async () => {
      const CHAMPION: ResolvedVoiceConfig = { ...CFG, advisor: 'off', effort: 'max', model: 'opus' };
      const judged = seed();
      await runGate({
        baseDir: judged.base, config: CFG, expectedHeadSha: HEAD, reviews,
        run: async () => okRun(goodEnvelope), runId: judged.runId,
        shadow: { config: CHAMPION, run: async () => okRun(goodEnvelope) },
      });
      const read = (base: string, runId: string) =>
        JSON.parse(fs.readFileSync(path.join(reviewDir(base, runId), 'shadow-gate-claude-verdicts.json'), 'utf8'));
      expect(read(judged.base, judged.runId).seat).toEqual({ advisor: 'off', effort: 'max', id: 'claude', model: 'opus' });
      const stubbed = seed();
      await runGate({
        baseDir: stubbed.base, config: CFG, expectedHeadSha: HEAD, reviews,
        run: async () => okRun(goodEnvelope), runId: stubbed.runId,
        shadow: { config: CHAMPION, run: async () => { throw new Error('spawn died'); } },
      });
      expect(read(stubbed.base, stubbed.runId)).toMatchObject({ ok: false, seat: { advisor: 'off' } });
      // The codex challenger (no advisor) records none — "inherit" is the absent key.
      const codex = seed();
      await runGate({
        baseDir: codex.base, config: CFG, expectedHeadSha: HEAD, reviews,
        run: async () => okRun(goodEnvelope), runId: codex.runId,
        shadow: { config: SHADOW_CFG, run: async () => okRun(goodEnvelope) },
      });
      expect(shadowArtifact(codex.base, codex.runId).seat).not.toHaveProperty('advisor');
    });

    it('records a per-finding disagreement when the judges differ', async () => {
      const { base, runId } = seed();
      // the shadow judges codex#2 partial where the primary said agree
      const shadowEnvelope = envelope([
        { citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' },
        { findingId: 'codex#2', reason: 'overstated', verdict: 'partial' },
        { findingId: 'grok#1', reason: 'overstated', verdict: 'partial' },
        { findingId: 'claude#1', reason: 'cannot ground', verdict: 'unverified' },
      ]);
      const res = await runGate({
        baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews,
        run: async () => okRun(goodEnvelope), runId,
        shadow: { config: SHADOW_CFG, run: async () => okRun(shadowEnvelope) },
      });
      expect(res.verdicts.find((v) => v.findingId === 'codex#2')?.effectiveVerdict).toBe('agree');
      const art = shadowArtifact(base, runId);
      expect(art.comparison.compared).toBe(4);
      expect(art.comparison.matched).toBe(3);
      expect(art.comparison.disagreements).toEqual([
        { findingId: 'codex#2', primary: 'agree', shadow: 'partial' },
      ]);
    });

    it('is FAIL-SOFT: a shadow throw / timeout / junk leaves the run identical and stubs the artifact (property 2)', async () => {
      const shadowRuns: [string, GateRunner][] = [
        ['throw', async () => { throw new Error('boom'); }],
        ['timeout', async () => ({ ok: false, raw: null, stderrTail: '', timedOut: true })],
        ['junk', async () => okRun('not json')],
      ];
      for (const [label, shadowRun] of shadowRuns) {
        const { base, runId } = seed();
        const logged: string[] = [];
        const res = await runGate({
          baseDir: base, config: CFG, expectedHeadSha: HEAD, log: (m) => logged.push(m), reviews,
          run: async () => okRun(goodEnvelope), runId,
          shadow: { config: SHADOW_CFG, run: shadowRun },
        });
        // the primary is byte-identical to a run with no shadow
        expect(res.gateTrailWritten, label).toBe(true);
        expect(res.verdicts.map((v) => v.findingId).sort(), label).toEqual(['claude#1', 'codex#1', 'codex#2', 'grok#1']);
        const art = shadowArtifact(base, runId);
        expect(art.ok, label).toBe(false);
        expect(art.authoritative, label).toBe(false);
        expect(art.verdicts, label).toEqual([]);
        expect(logged.join('\n'), label).toContain('audit-only, run unaffected');
      }
    });

    it('records verdicts but NO comparison when the primary gate failed (host-forced unverified is not a judgment)', async () => {
      const { base, runId } = seed();
      const logged: string[] = [];
      const res = await runGate({
        baseDir: base, config: CFG, expectedHeadSha: HEAD, log: (m) => logged.push(m), reviews,
        run: async () => okRun('not json'), runId,
        shadow: { config: SHADOW_CFG, run: async () => okRun(goodEnvelope) },
      });
      expect(res.verdicts.every((v) => v.effectiveVerdict === 'unverified')).toBe(true);
      const art = shadowArtifact(base, runId);
      expect(art.ok).toBe(true);
      expect(art.verdicts).toHaveLength(4); // the challenger's judgment still lands
      expect(art.comparison).toBeNull(); // …but never a "disagreement" against host-forced verdicts
      expect(art.comparisonSkipped).toContain('no usable envelope');
      expect(logged.join('\n')).toContain('verdicts recorded, no comparison');
    });

    it('SKIPS the shadow spawn on packet-fail (nothing can be grounded for either judge), stub artifact lands', async () => {
      // no packet seeded ⇒ packet-fail
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-rg-'));
      let shadowSpawns = 0;
      const logged: string[] = [];
      await runGate({
        baseDir: base, config: CFG, expectedHeadSha: HEAD, log: (m) => logged.push(m), reviews,
        run: async () => okRun(goodEnvelope), runId: 'r',
        shadow: { config: SHADOW_CFG, run: async () => { shadowSpawns += 1; return okRun(goodEnvelope); } },
      });
      expect(shadowSpawns).toBe(0);
      const art = shadowArtifact(base, 'r');
      expect(art.ok).toBe(false);
      expect(art.why).toContain('pinned packet unusable');
      expect(logged.join('\n')).toContain('skipped (nothing can be grounded');
    });

    it('no shadow configured ⇒ no shadow artifacts, no shadow log line', async () => {
      const { base, runId } = seed();
      const logged: string[] = [];
      await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, log: (m) => logged.push(m), reviews, run: async () => okRun(goodEnvelope), runId });
      expect(fs.existsSync(path.join(reviewDir(base, runId), 'shadow-gate-codex-verdicts.json'))).toBe(false);
      expect(logged.join('\n')).not.toContain('shadow gate');
    });
  });

  it('a missing / sha-mismatched packet at gate time ⇒ all verdicts unverified(packet-fail), prose kept (DC12)', async () => {
    // No packet seeded → packet-fail; the gate still returns a good envelope for PROSE.
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-rg-'));
    const res = await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews, run: async () => okRun(goodEnvelope), runId: 'r' });
    expect(res.verdicts.every((v) => v.effectiveVerdict === 'unverified' && v.downgradeReason === 'packet-fail')).toBe(true);
    expect(res.synthesis.degraded).toBe(false); // prose survived even though grounding was killed

    // sha-mismatch is also packet-fail
    const s = seed(DIFF, 'a-different-sha');
    const res2 = await runGate({ baseDir: s.base, config: CFG, expectedHeadSha: HEAD, reviews, run: async () => okRun(goodEnvelope), runId: s.runId });
    expect(res2.verdicts.every((v) => v.downgradeReason === 'packet-fail')).toBe(true);
  });

  it('validation reads ONLY the pinned packet — a citation not in the packet is NOT honored (DC2)', async () => {
    const { base, runId } = seed();
    const env = envelope([{ citation: 'a line only in the working tree, never in the packet', findingId: 'codex#1', reason: 'r', verdict: 'false' }]);
    const res = await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews: [review('codex', [f()])], run: async () => okRun(env), runId });
    expect(res.verdicts[0]).toMatchObject({ downgradeReason: 'invalid-citation', effectiveVerdict: 'unverified' });
  });

  it('EXCLUDES a failed (ok:false) reviewer\'s findings from the verdict set — untrusted, like the exit gate', async () => {
    const { base, runId } = seed();
    // grok TIMED OUT but partly parsed → ok:false yet still carries a finding; the gate must
    // not tag it (parity with cli.ts hasHighFinding, which counts only terminalState reviewed).
    const mixed: VoiceReview[] = [
      review('codex', [f({ title: 'codex a' })]),
      { findings: [f({ title: 'grok cut-off HIGH', severity: 'high' })], ok: false, summary: 'grok timed out', voiceId: 'grok' },
    ];
    const env = envelope([{ findingId: 'codex#1', reason: 'real', verdict: 'agree' }]);
    const res = await runGate({ baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews: mixed, run: async () => okRun(env), runId });
    expect(res.verdicts.map((v) => v.findingId)).toEqual(['codex#1']);
    expect(res.verdicts.some((v) => v.reviewer === 'grok')).toBe(false);
  });

  it('does NOT spawn the gate model when no reviewer is healthy (fallback + empty verdicts)', async () => {
    const { base, runId } = seed();
    let spawned = false;
    const res = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD,
      reviews: [{ findings: [f()], ok: false, summary: 'failed', voiceId: 'codex' }],
      run: async () => { spawned = true; return okRun(goodEnvelope); },
      runId,
    });
    expect(spawned).toBe(false);
    expect(res.synthesis.degraded).toBe(true); // deterministic fallback, no model call
    expect(res.verdicts).toEqual([]); // no healthy findings to verdict
  });
});

// ── DC4 — provenance-scoped authority + dismiss-only exit gate ─────────────────────────
describe('gateAuthorityActive — provenance-scoped default + flag overrides (DC4)', () => {
  it('LOCAL provenance ⇒ authority ON by default', () => {
    expect(gateAuthorityActive({ gateDismissals: false, localProvenance: true, strictHigh: false })).toBe(true);
  });
  it('FOREIGN provenance ⇒ STRICT by default; --gate-dismissals opts it IN', () => {
    expect(gateAuthorityActive({ gateDismissals: false, localProvenance: false, strictHigh: false })).toBe(false);
    expect(gateAuthorityActive({ gateDismissals: true, localProvenance: false, strictHigh: false })).toBe(true);
  });
  it('--strict-high forces STRICT anywhere — beats local provenance AND --gate-dismissals', () => {
    expect(gateAuthorityActive({ gateDismissals: true, localProvenance: true, strictHigh: true })).toBe(false);
  });
});

describe('resolveHighGate — dismiss-only; host-forced downgrades always gate (DC4 · DC11 · DC12)', () => {
  const validatedFalse = (id: string, over: Partial<GateFinding> = {}) =>
    reconcileGateVerdicts(
      [gf({ findingId: id, ...over })],
      parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: id, reason: 'refuted', verdict: 'false' }]))
    ).records;

  it('active authority + validated-false HIGH + trail written ⇒ dismissed, none gates', () => {
    expect(resolveHighGate(validatedFalse('codex#1'), true, true)).toEqual({ dismissedHighIds: ['codex#1'], gatingHighIds: [] });
  });
  it('STRICT authority ⇒ EVERY HIGH gates, even a validated-false one', () => {
    expect(resolveHighGate(validatedFalse('codex#1'), true, false)).toEqual({ dismissedHighIds: [], gatingHighIds: ['codex#1'] });
  });
  it('a trail-write failure ⇒ NOT dismissed even under active authority (DC11)', () => {
    expect(resolveHighGate(validatedFalse('codex#1'), false, true)).toEqual({ dismissedHighIds: [], gatingHighIds: ['codex#1'] });
  });
  it('a TRUNCATED HIGH (host-forced unverified) gates even with a valid citation (DC12)', () => {
    expect(resolveHighGate(validatedFalse('codex#1', { truncated: true }), true, true)).toEqual({ dismissedHighIds: [], gatingHighIds: ['codex#1'] });
  });
  it('invalid-citation + packet-fail HIGHs gate under active authority (host-forced downgrade honored)', () => {
    const badCite = reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ citation: 'nowhere near the hunk', findingId: 'codex#1', reason: 'r', verdict: 'false' }]))).records;
    expect(resolveHighGate(badCite, true, true).gatingHighIds).toEqual(['codex#1']);
    const packetFail = reconcileGateVerdicts([gf()], { failure: 'packet-fail' }).records;
    expect(resolveHighGate(packetFail, true, true).gatingHighIds).toEqual(['codex#1']);
  });
  it('MED/LOW findings are NEVER in the HIGH gate', () => {
    const recs = reconcileGateVerdicts([gf({ findingId: 'grok#1', severity: 'medium' })], parseGateEnvelope(envelope([{ findingId: 'grok#1', reason: 'r', verdict: 'agree' }]))).records;
    expect(resolveHighGate(recs, true, false)).toEqual({ dismissedHighIds: [], gatingHighIds: [] });
  });
  it('mixed — a dismissed HIGH alongside an agree HIGH ⇒ the agree HIGH still gates', () => {
    const recs = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' }), gf({ findingId: 'grok#1' })],
      parseGateEnvelope(envelope([
        { citation: ANCHOR, findingId: 'codex#1', reason: 'refuted', verdict: 'false' },
        { findingId: 'grok#1', reason: 'real', verdict: 'agree' },
      ]))
    ).records;
    expect(resolveHighGate(recs, true, true)).toEqual({ dismissedHighIds: ['codex#1'], gatingHighIds: ['grok#1'] });
  });
});

describe('renderHighGate — loud dismissed HIGH + advisory-strict surfacing (DC4)', () => {
  const validatedFalse = reconcileGateVerdicts(
    [gf({ findingId: 'codex#1' })],
    parseGateEnvelope(envelope([{ citation: ANCHOR, findingId: 'codex#1', reason: 'refuted by the cited line', verdict: 'false' }]))
  ).records;

  it('renders a dismissed HIGH LOUDLY as `HIGH (dismissed by gate — reason)`', () => {
    const d = resolveHighGate(validatedFalse, true, true);
    const text = renderHighGate(validatedFalse, d, { authorityActive: true, authorityLabel: 'ON (local provenance — dismiss-only)', scrub }).join('\n');
    expect(text).toMatch(/HIGH \(dismissed by gate — refuted by the cited line\) · codex#1/);
    expect(text).toContain('every HIGH dismissed by the gate');
  });
  it('under STRICT, an advisory gate-false HIGH is surfaced (not dismissed) and still gates', () => {
    const d = resolveHighGate(validatedFalse, true, false);
    const text = renderHighGate(validatedFalse, d, { authorityActive: false, authorityLabel: 'STRICT (--strict-high — every HIGH gates)', scrub }).join('\n');
    expect(text).toMatch(/advisory — authority STRICT/);
    expect(text).toMatch(/1 HIGH\(s\) gate → exit 4: codex#1/);
    expect(text).not.toMatch(/dismissed by gate/);
  });
  it('returns [] when there are no HIGH findings (nothing authority-relevant to say)', () => {
    const med = reconcileGateVerdicts([gf({ findingId: 'grok#1', severity: 'medium' })], parseGateEnvelope(envelope([{ findingId: 'grok#1', reason: 'r', verdict: 'agree' }]))).records;
    expect(renderHighGate(med, resolveHighGate(med, true, true), { authorityActive: true, authorityLabel: 'x', scrub })).toEqual([]);
  });
});

// ── DC7 — the receipt disposition summary payload ──────────────────────────────────────
describe('gateDispositionSummary — receipt disposition payload (DC7)', () => {
  it('carries verdict counts + honored dismissed HIGH ids + the trail-written marker', () => {
    const recs = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' }), gf({ findingId: 'grok#1', severity: 'medium' })],
      parseGateEnvelope(envelope([
        { citation: ANCHOR, findingId: 'codex#1', reason: 'r', verdict: 'false' },
        { findingId: 'grok#1', reason: 'r', verdict: 'agree' },
      ]))
    ).records;
    const summary = gateDispositionSummary(recs, resolveHighGate(recs, true, true).dismissedHighIds, true);
    expect(summary).toEqual({
      dismissedHighIds: ['codex#1'],
      trailWritten: true,
      verdictCounts: { agree: 1, false: 1, partial: 0, unverified: 0 },
    });
  });
});

// ── Premise provenance — the external-testimony flag (trail v9) ─────────────────────────
describe('premise provenance — external-testimony (trail v9)', () => {
  it('parses only the literal value; unrecognized premise classes parse to absent', () => {
    const p = parseGateEnvelope(envelope([
      { findingId: 'codex#1', premise: 'external-testimony', reason: 'r', verdict: 'partial' },
      { findingId: 'grok#1', premise: 'vibes', reason: 'r', verdict: 'partial' },
    ]));
    if ('failure' in p) throw new Error('unexpected parse failure');
    expect(p.verdicts[0].premise).toBe('external-testimony');
    expect(p.verdicts[1].premise).toBeUndefined();
  });

  it('fail-closes an "agree" carrying the flag: unverified(external-testimony), never postable', () => {
    const { records } = reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([
      { findingId: 'codex#1', premise: 'external-testimony', reason: 'rests on a repo comment about the backend', verdict: 'agree' },
    ])));
    expect(records[0]).toMatchObject({
      downgradeReason: 'external-testimony',
      effectiveVerdict: 'unverified',
      postableStatus: 'not-postable',
      premise: 'external-testimony',
      rawVerdict: 'agree',
      tldr: null,
    });
  });

  it('carries the flag on partial/unverified without altering the verdict', () => {
    const { records } = reconcileGateVerdicts(
      [gf({ findingId: 'codex#1' }), gf({ findingId: 'grok#1', reviewer: 'grok' })],
      parseGateEnvelope(envelope([
        { findingId: 'codex#1', premise: 'external-testimony', reason: 'r', verdict: 'partial' },
        { findingId: 'grok#1', premise: 'external-testimony', reason: 'r', verdict: 'unverified' },
      ]))
    );
    const byId = Object.fromEntries(records.map((r) => [r.findingId, r]));
    expect(byId['codex#1']).toMatchObject({ downgradeReason: null, effectiveVerdict: 'partial', premise: 'external-testimony' });
    expect(byId['grok#1']).toMatchObject({ downgradeReason: null, effectiveVerdict: 'unverified', premise: 'external-testimony' });
  });

  it('a validated "false" ignores the flag — the dismissal stands and the record carries no premise', () => {
    const { records } = reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([
      { citation: ANCHOR, findingId: 'codex#1', premise: 'external-testimony', reason: 'r', verdict: 'false' },
    ])));
    expect(records[0].effectiveVerdict).toBe('false');
    expect(records[0].premise).toBeUndefined();
  });
});

// ── A package's own code — the dependency-code flag (trail v14) ─────────────────────────
describe('premise provenance — dependency-code (trail v14)', () => {
  const one = (over: Record<string, unknown>) =>
    reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ findingId: 'codex#1', premise: 'dependency-code', reason: 'pkg-a requires pkg-b', ...over }]))).records[0];

  it('fail-closes an "agree": confirmed on code the gate says it did not open', () => {
    expect(one({ verdict: 'agree' })).toMatchObject({
      downgradeReason: 'dependency-code', effectiveVerdict: 'unverified', postableStatus: 'not-postable', premise: 'dependency-code', rawVerdict: 'agree',
      reason: 'pkg-a requires pkg-b',
    });
    expect(one({ reason: '', verdict: 'agree' }).reason).toContain("what a third-party package's code does");
  });

  it('is advisory on partial and unverified, and absent from a grounded dismissal', () => {
    expect(one({ verdict: 'partial' })).toMatchObject({ downgradeReason: null, effectiveVerdict: 'partial', premise: 'dependency-code' });
    expect(one({ verdict: 'unverified' })).toMatchObject({ downgradeReason: null, effectiveVerdict: 'unverified', premise: 'dependency-code' });
    const dismissed = one({ citation: ANCHOR, verdict: 'false' });
    expect(dismissed.effectiveVerdict).toBe('false');
    expect(dismissed.premise).toBeUndefined();
  });

  it('a HIGH it downgrades still gates: the fail-close never clears an exit', () => {
    const records = [one({ verdict: 'agree' })];
    expect(resolveHighGate(records, true, true).dismissedHighIds).toEqual([]);
  });
});

// ── Already raised on the PR (trail v14) ────────────────────────────────────────────────
describe('raised — an item of the PR discussion already makes the point (trail v14)', () => {
  const conversation: PrConversation = {
    author: 'alice',
    items: [
      {
        authored: [{ by: 'bob', text: 'The length read crashes on an empty value.' }, { by: 'alice', text: 'Will fix.' }],
        authorReplied: true, by: 'bob', commentId: 77, key: 'T1', kind: 'thread', line: 3, outdated: false, path: 'src/x.ts', resolved: false,
        text: 'bob: The length read crashes on an empty value.\n\nalice: Will fix.', url: 'https://github.com/octo/widgets/pull/7#discussion_r77',
      },
    ],
    omitted: [], pr: 7, repoSlug: 'octo/widgets', text: 'T1 …', url: 'https://github.com/octo/widgets/pull/7',
  };
  const good = { quote: 'length read crashes on an empty value', ref: 'T1' };
  const gate = (entry: Record<string, unknown>, opts: Parameters<typeof reconcileGateVerdicts>[2] = { raised: { conversation } }) => {
    const { records, warnings } = reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'r', ...entry }])), opts);
    return { record: records[0], warnings };
  };

  it('records the item with the host facts, and moves nothing else on the record', () => {
    const { record, warnings } = gate({ raised: good, verdict: 'agree' });
    expect(record.raised).toEqual({
      authorReplied: true, by: 'bob', commentId: 77, kind: 'thread', outdated: false, quote: good.quote, ref: 'T1', resolved: false,
      url: 'https://github.com/octo/widgets/pull/7#discussion_r77',
    });
    expect(warnings).toEqual([]);
    const { raised: _raised, ...rest } = record;
    expect(rest).toEqual(gate({ verdict: 'agree' }).record);
  });

  it.each([
    ['an unknown ref', { ...good, ref: 'T9' }, 'not an item'],
    ['a quote that is not there', { ...good, quote: 'the query has no index' }, 'not in T1 as shown'],
    ['a short quote', { ...good, quote: 'crashes' }, 'under 12 characters'],
    ['a description nobody showed the gate', { ...good, ref: 'D' }, 'was not shown'],
  ])('drops %s with a warning and keeps the verdict', (_name, raised, why) => {
    const { record, warnings } = gate({ raised, verdict: 'agree' });
    expect(record).toMatchObject({ effectiveVerdict: 'agree', postableStatus: 'postable' });
    expect(record.raised).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining(why)]);
  });

  it('rides partial, unverified and a host-downgraded agree, and never a dismissal', () => {
    expect(gate({ raised: good, verdict: 'unverified' }).record.raised?.ref).toBe('T1');
    expect(gate({ premise: 'dependency-code', raised: good, verdict: 'agree' }).record).toMatchObject({ effectiveVerdict: 'unverified', raised: { ref: 'T1' } });
    const dismissed = gate({ citation: ANCHOR, raised: good, verdict: 'false' });
    expect(dismissed.record.effectiveVerdict).toBe('false');
    expect(dismissed.record.raised).toBeUndefined();
    expect(dismissed.warnings).toEqual([expect.stringContaining('"false" verdict carries none')]);
  });

  it('a gate that was shown no discussion cannot mark anything', () => {
    const { record, warnings } = gate({ raised: good, verdict: 'agree' }, {});
    expect(record.raised).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining('no prior discussion')]);
  });

  it('marked on the duplicate alone, it still holds back the finding that would post', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-raised-dup-'));
    persistGatePacket(base, 'r1', { diff: DIFF, headSha: HEAD });
    const logs: string[] = [];
    const reply = envelope([
      { findingId: 'codex#1', reason: 'r', verdict: 'agree' },
      { duplicateOf: 'codex#1', findingId: 'grok#1', raised: good, reason: 'same defect as codex#1', verdict: 'unverified' },
    ]);
    await runGate({
      baseDir: base, config: CFG, conversation, expectedHeadSha: HEAD, log: (m) => void logs.push(m),
      reviews: [review('codex', [f()]), review('grok', [f()])], run: async () => okRun(reply), runId: 'r1',
    });
    const trail = JSON.parse(fs.readFileSync(path.join(reviewDir(base, 'r1'), 'gate-verdicts.json'), 'utf8')) as { verdicts: { findingId: string; raised?: { ref: string } }[] };
    expect(trail.verdicts.map((v) => [v.findingId, v.raised?.ref])).toEqual([['codex#1', 'T1'], ['grok#1', 'T1']]);
    expect(logs.some((l) => l.includes('2 finding(s) already raised on this PR'))).toBe(true);
  });

  it('runGate shows the discussion, pins it in the trail, and reports what it held back', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-raised-'));
    persistGatePacket(base, 'r1', { diff: DIFF, headSha: HEAD });
    const prompts: string[] = [];
    const logs: string[] = [];
    const run: GateRunner = async (p) => {
      prompts.push(p);
      return okRun(envelope([{ findingId: 'codex#1', raised: good, reason: 'r', verdict: 'agree' }]));
    };
    const common = { baseDir: base, config: CFG, expectedHeadSha: HEAD, log: (m: string) => void logs.push(m), reviews: [review('codex', [f()])], run };
    const res = await runGate({ ...common, conversation, runId: 'r1' });
    expect(res.verdicts[0].raised?.ref).toBe('T1');
    expect(prompts[0]).toContain('Prior discussion on this pull request');
    expect(logs.some((l) => l.includes('1 finding(s) already raised on this PR'))).toBe(true);
    const dir = reviewDir(base, 'r1');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'pr-conversation.json'), 'utf8'))).toMatchObject({
      items: [{ commentId: 77, key: 'T1' }], pr: 7, repo: 'octo/widgets', runId: 'r1', schemaVersion: 1,
    });
    expect(fs.readFileSync(path.join(dir, 'pr-conversation.md'), 'utf8')).toBe(conversation.text);
    const trail = JSON.parse(fs.readFileSync(path.join(dir, 'gate-verdicts.json'), 'utf8'));
    expect(trail).toMatchObject({ schemaVersion: 16, verdicts: [{ raised: { kind: 'thread', ref: 'T1' } }] });
    expect(renderGateVerdicts(res.verdicts, { scrub, trailWritten: true }).join('\n')).toContain('already raised: T1 (thread by bob · unresolved · the author answered)');

    // No conversation ⇒ no clause and no artifact.
    persistGatePacket(base, 'r2', { diff: DIFF, headSha: HEAD });
    await runGate({ ...common, runId: 'r2' });
    expect(prompts[1]).not.toContain('Prior discussion');
    expect(fs.existsSync(path.join(reviewDir(base, 'r2'), 'pr-conversation.json'))).toBe(false);
  });
});

// ── Reach (trail v14) ───────────────────────────────────────────────────────────────────
describe('reach — who hits a confirmed bug (trail v14)', () => {
  const reach = { evidence: 'src/x.ts:3', size: 'some', who: 'A user who opens the page with no value.' };
  const gate = (entry: Record<string, unknown>, gateEvidence: 'packet' | 'worktree' = 'worktree') => {
    const { records, warnings } = reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ findingId: 'codex#1', reach, reason: 'r', ...entry }])), { gateEvidence });
    return { record: records[0], warnings };
  };

  it('is stored on an agree and a partial of class bug, the default class included', () => {
    expect(gate({ verdict: 'agree' }).record).toMatchObject({ postableClass: 'bug', reach });
    expect(gate({ class: 'bug', verdict: 'partial' }).record.reach).toEqual(reach);
  });

  it('is advisory: verdict, severity and postable text are those of the same finding without it', () => {
    const { reach: _reach, ...rest } = gate({ reach: { ...reach, size: 'unshown' }, verdict: 'agree' }).record;
    expect(rest).toEqual(gate({ reach: undefined, verdict: 'agree' }).record);
  });

  it.each([
    ['an invalid size', { reach: { ...reach, size: 'huge' }, verdict: 'agree' }, 'needs "who"'],
    ['a class that is not bug', { class: 'docs', verdict: 'agree' }, 'class "bug" only'],
    ['a test gap, which nobody "hits"', { class: 'tests', verdict: 'agree' }, 'class "bug" only'],
    ['an unverified', { verdict: 'unverified' }, 'agree or partial'],
  ])('is dropped with a warning on %s', (_name, entry, why) => {
    const { record, warnings } = gate(entry);
    expect(record.reach).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining(why)]);
  });

  it('is dropped on packet evidence, where the gate cannot follow a caller', () => {
    const { record, warnings } = gate({ verdict: 'agree' }, 'packet');
    expect(record.effectiveVerdict).toBe('agree');
    expect(record.reach).toBeUndefined();
    expect(warnings).toEqual([expect.stringContaining('packet-fed gate')]);
  });
});

describe('class docs (trail v14)', () => {
  it('parses beside bug and quality; an unknown class still defaults to bug', () => {
    const cls = (c: unknown) =>
      reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ class: c, findingId: 'codex#1', reason: 'r', verdict: 'agree' }]))).records[0].postableClass;
    expect(['docs', 'tests', 'quality', 'bug', 'style'].map(cls)).toEqual(['docs', 'tests', 'quality', 'bug', 'bug']);
  });

  it('a test gap asks for no verify run: the control run compares head and branch point, which settles no test gap', () => {
    const asked = (c: unknown) =>
      reconcileGateVerdicts([gf()], parseGateEnvelope(envelope([{ class: c, findingId: 'codex#1', reason: 'r', verdict: 'agree', verify: 'run' }]))).records[0].verifyRequested;
    expect(['tests', 'bug', 'docs', undefined].map(asked)).toEqual([undefined, true, true, true]);
  });
});

// A file diff whose single hunk is ~45KB after ±25 windowing (long lines) — used to exercise
// the byte-budget truncation path deterministically. 40 added lines starting at new line 1;
// citing line 20 keeps the whole hunk in-window (not per-finding truncated) yet large.
function BIG_FILE(name: string, marker: string): string {
  const lines = Array.from({ length: 40 }, (_, i) => `+  const ${marker}${i} = ${'x'.repeat(1100)};`);
  return `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1,0 +1,40 @@\n${lines.join('\n')}\n`;
}

// ── The opt-in PREMISE PASS's `simplify` line (--premise, spec §4) ──────────────────────
describe('parseGateEnvelope + runGate — the premise pass simplify line', () => {
  const SIMPLIFY = 'Remove the shared worktree lock — one repo per review moots the whole cluster.';
  const envWithSimplify = JSON.stringify({
    schemaVersion: 1,
    synthesis: { agreements: [], bottomLine: 'bl', disagreements: [], simplify: SIMPLIFY },
    verdicts: [{ findingId: 'codex#1', reason: 'r', verdict: 'agree' }],
  });

  it('parses synthesis.simplify; an absent field ⇒ empty string', () => {
    const p = parseGateEnvelope(envWithSimplify);
    if ('failure' in p) throw new Error('unexpected failure');
    expect(p.simplify).toBe(SIMPLIFY);
    const none = parseGateEnvelope(envelope([{ findingId: 'codex#1', reason: 'r', verdict: 'agree' }]));
    if ('failure' in none) throw new Error('unexpected failure');
    expect(none.simplify).toBe('');
  });

  it('runGate surfaces synthesis.simplify ONLY when --premise is on (byte-identical output off)', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-rg-'));
    persistGatePacket(base, 'r', { diff: DIFF, headSha: HEAD });
    const reviews = [review('codex', [f()]), review('grok', [f()])];
    const on = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, premise: true, reviews,
      run: async () => okRun(envWithSimplify), runId: 'r',
    });
    expect(on.synthesis.simplify).toBe(SIMPLIFY);
    const off = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, reviews,
      run: async () => okRun(envWithSimplify), runId: 'r',
    });
    expect(off.synthesis.simplify).toBeUndefined();
  });

  it('drops a volunteered simplify when --premise is on but NO cluster fired (codex#f2)', async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ensemble-rg-'));
    persistGatePacket(base, 'r', { diff: DIFF, headSha: HEAD });
    // ONE reviewer ⇒ no cross-vendor cluster ⇒ no premise clause was appended to the prompt. Even with
    // --premise on, a model-volunteered simplify field must NOT be surfaced (opts.premise ≠ clause fired).
    const noCluster = await runGate({
      baseDir: base, config: CFG, expectedHeadSha: HEAD, premise: true,
      reviews: [review('codex', [f()])],
      run: async () => okRun(envWithSimplify), runId: 'r',
    });
    expect(noCluster.synthesis.simplify).toBeUndefined();
  });
});
