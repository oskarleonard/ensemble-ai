import fs from 'node:fs';
import path from 'node:path';

import { advisorStateOf } from '../../core/claude-stream';
import { reviewDir, writeTrailFile } from '../../core/artifacts';
import { evidenceRef, extractJsonBlock, parseDocRef } from '../../core/findings';
import { type DocRef, SEVERITIES, type Severity } from '../../core/types';
import type { ResolvedVoiceConfig } from '../brainstorm/types';
import type { VoiceRunResult } from '../brainstorm/voices';
import { type RunReviewOpts } from '../../reviewers/codex';

import { isUsageLimitFailure } from './claude';
import type { EvidenceClass } from './evidence';
import { hostDemotionLabel, OUTSIDE_FOLLOW_UP_RANGE, sha7 } from './follow-up';
import { execGit } from './git-exec';
import type { GitRun } from './worktree';
import { type ClusterInfo, clusterPostable, shareRaised } from './gate-dedup';
import { activePremiseClusters, renderGatePrompt } from './gate-prompt';
import {
  type Hunk,
  type ResolvedHunk,
  hunkCodeLines,
  hunkRangeKey,
  parsePacketHunks,
  readGatePacket,
  resolveFindingHunk,
  windowHunk,
} from './gate-hunks';
import { CHUNKS_TRAIL_FILE } from './chunks';
import { advisorViolationLine, seatDiagnostics } from './seat-run';
import { readTrailJson } from './trail-io';
import {
  type FixStatus,
  type PostableClass,
  type PostableOp,
  type PostableStatus,
  type PostableSuggestion,
  type VerifiedKernel,
  derivePostable,
  parseFixStatus,
  parseKernel,
  parsePostableClass,
  parsePostableOps,
  parseSeverity,
  parseSuggestion,
} from './gate-postable';
import {
  type ConventionCitation,
  type HolisticEntry,
  type HolisticPolicyDeps,
  type HolisticProvenance,
  type HolisticSite,
  applyHolisticPolicy,
  capHolisticSeverity,
  holisticCapWasLifted,
  isHolisticRecord,
  parseConventionCitation,
  parseHolisticSites,
  worktreeReader,
} from './holistic-gate';
import { applyProductPolicy, checkProductFinding, isProductRecord, type ProductCheck, type ProductGateDeps } from './product-gate';
import { indexProductDocs, PRODUCT_DOCS_TRAIL_FILE } from './product-docs';
import {
  conversationArtifact,
  hasRaisedInput,
  PR_CONVERSATION_TEXT_FILE,
  PR_CONVERSATION_TRAIL_FILE,
  type PrConversation,
  type RaisedContext,
  type RaisedPoint,
  verifyRaised,
} from './pr-conversation';
import { type FindingReach, parseReach, REACH_SIZES } from './reach';
import {
  fallbackReviewSynthesis,
  parseAgreements,
  parseDisagreements,
  reconcileSynthesis,
  type ReviewSynthesis,
  type VoiceReview,
} from './synthesis';

// The VERIFIED GATE — the (renamed) synthesis pass with grounded, per-finding verdict TAGS.
// It is fed each finding's CITED diff hunk from the pinned packet, tags EVERY finding
// agree/partial/false/unverified (never removes one), records a durable schema-versioned
// `gate-verdicts.json` trail (raw model verdict + host EFFECTIVE verdict + a machine-readable
// downgrade reason), and renders the tags to stdout. Phase 2 adds the DISMISS-ONLY exit authority
// below (`gateAuthorityActive` · `resolveHighGate`, consumed by cli.ts): under active authority a
// citation-validated `false` on a HIGH may drop it from the exit-4 gate — dismiss-only, never a
// promotion, and every host-forced downgrade still gates.
// Everything here is a pure function of its inputs except runGate's spawn + the trail write.

// The verdict taxonomy that replaces likely-real/look-closer/likely-false. `agree` = real;
// `partial` = real but overstated; `false` = a refuted finding (a dismissal — REQUIRES a
// grounded citation); `unverified` = the gate could not ground it (the safe default — an
// unverified HIGH still gates).
export const GATE_VERDICTS = ['agree', 'partial', 'false', 'unverified'] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];
export function isGateVerdict(v: unknown): v is GateVerdict {
  return (GATE_VERDICTS as readonly string[]).includes(v as string);
}

// Why a host EFFECTIVE verdict differs from the raw model verdict — machine-readable so the
// trail can be retro-scored (codex-f3 / constraint #1) and a downgraded dismissal is never
// confused with a genuine `unverified`.
export const DOWNGRADE_REASONS = [
  'truncated', // the cited hunk hit the per-finding window or the byte budget → dismissal-ineligible
  'invalid-citation', // a `false` whose citation is missing / out-of-hunk / under-anchor
  'duplicate', // >1 verdict for one findingId → all discarded
  'missing', // no verdict returned for this finding
  'bad-enum', // an unrecognized verdict string
  'packet-fail', // the pinned packet was missing / corrupt / head-SHA-mismatched
  'gate-failed', // the gate spawn errored / timed out / produced unparseable output
  'unknown-schema', // a missing / unsupported envelope schemaVersion (fail-closed)
  'trail-write-failed', // gate-verdicts.json did not durably write → dismissals not honored
  // ADDITIVE (spec §5, ruled 2026-07-09): the gate could not locate what the finding REFERENCES
  // at headSha — a hallucinated reference, a red flag distinct from "I couldn't see far enough".
  // Emitted ONLY when the gate's REALIZED evidence is `worktree` (gate-r3 pin 1): a packet-fed
  // gate sees ±25-line hunks, so it structurally cannot tell "this does not exist" from
  // `truncated`, and asserting the stronger cause on weaker evidence would be a lie.
  'reference-not-found',
  // ADDITIVE (premise provenance, 2026-08-25): the gate sent "agree" while ALSO flagging the
  // finding's load-bearing premise as an EXTERNAL system's runtime behavior supported only by
  // in-repo TESTIMONY (a comment / doc / type-escape test fixture). A confirmed-as-fact verdict
  // cannot rest on testimony — the agree fails closed to unverified so the claim never posts as
  // fact. Proven on a live run: a stale repo comment ("the backend emits free-text labels")
  // corroborated by an `as never` fixture led the gate to confirm a finding the backend's own
  // contract (a closed DB/API enum) refutes.
  'external-testimony',
  // ADDITIVE (trail v14): the gate sent "agree" while ALSO flagging that the defect depends on what a
  // THIRD-PARTY PACKAGE's own code does, and it never opened that code. A manifest range, a
  // `peerDependencies` entry and a lockfile line say what a package declares, not that the code path
  // is reached: a confirmed "this import will fail" was refuted by one grep of the published package.
  // Same fail-closed shape as external-testimony. The settler then reads the package (settler.ts).
  'dependency-code',
  // ADDITIVE (scope, 2026-10-14): the gate confirmed a finding whose cite is OUT-OF-DIFF and named
  // no hunk of THIS diff that the defect depends on — so the defect would exist with the PR
  // reverted. True at the head, not caused by the change: a stale branch, a teammate's fix already
  // on the base tip, a tracker item the diff never attempted. Proven on a live run: a HIGH about an
  // endpoint path in an UNTOUCHED file, already fixed on the base branch, reached a foreign PR as
  // its lead item with the gate's own reason ending "nothing in the diff touches these files".
  // Emitted ONLY on worktree evidence (a packet gate cannot walk the tree to find the dependency)
  // and only for an agree/partial; the holistic lens has its own in-diff rule (holistic-gate.ts).
  'pre-existing',
  // ADDITIVE (the product seat, trail v13): the host's own checks of a product finding's two halves
  // (product-gate.ts). The host owns TEXT EXISTENCE and can only downgrade: a key the pinned docs file
  // does not name; a source whose copy is stale; a quote that is not a run of complete lines of its
  // source; a rule or decision quoted out of a non-normative section; a code site absent at the head.
  'doc-key-unknown',
  'stale-doc',
  'doc-quote-not-found',
  'doc-quote-non-normative',
  'code-site-missing',
] as const;
export type DowngradeReason = (typeof DOWNGRADE_REASONS)[number];

// What to tell an operator staring at an all-unverified run, per whole-envelope failure. These
// kill every verdict at once (rather than one finding's), so every record carries the same reason —
// which is what lets the renderer say something true instead of the capability-floor line below.
// They do NOT share a recovery, and getting that wrong wastes the operator's next move: a `regate`
// re-reads the SAME persisted packet, so it recovers a gate that came back empty and re-fails
// identically on a packet that was unusable.
const WHOLE_ENVELOPE_ADVICE: Partial<Record<DowngradeReason, string>> = {
  'gate-failed':
    '  the gate never returned usable output — nothing here was ground-checked; re-run it (`regate`) before trusting or dismissing any finding',
  'packet-fail':
    '  the pinned packet was unusable, so nothing could be ground-checked — a `regate` reads that same packet and fails the same way; re-run the REVIEW to pin a fresh one',
  'unknown-schema':
    '  the gate replied under an envelope schema this engine does not recognize — nothing was ground-checked; a `regate` may recover a one-off, otherwise the engine and the gate prompt have drifted apart',
};

// The capability-floor signal this line was originally written for: the gate DID reason, and could
// still ground nothing (a weak gate model mostly yields unverified).
const TOOTHLESS_GATE_ADVICE = '  gate teeth did not engage — consider a stronger gate model';

// The composite envelope schema the gate prompt pins + the model must echo. A missing /
// different value fails the whole envelope closed (all-`unverified`) — the host never
// interprets verdicts under semantics it doesn't recognize.
export const GATE_ENVELOPE_SCHEMA_VERSION = 1;
// The durable trail-artifact schema. Bumped independently if the record shape changes.
// v2: adds the postable-text fields (postableBody / postableFix / rescoredSeverity /
// postableStatus) the LLM-free posting step consumes — see gate-postable.ts.
// v3: adds the PLACEMENT fields (postableClass / postableSuggestion) the staged-review tail
// consumes — where a finding lands (inline vs the collapsed quality section) and the gate-verified
// one-click replacement, both decided HERE so the posting path never runs a model. Additive: a v2
// reader that ignores unknown keys reads a v3 record unchanged.
// v4: adds `anchorSide` — WHICH line space the cite resolved in. A deletion-only hunk resolves on
// the OLD side, so its line number names a line that exists only on the diff's LEFT; posting it as
// a RIGHT anchor is a 422 that fails the whole staged review. Additive, same as v3.
// v5: adds `tldr` — additive, same contract as v3/v4. A v4 reader that ignores unknown keys reads a
// v5 record unchanged, and a v4 trail read by a v5 consumer simply has no `tldr` (⇒ null). NOTHING
// in this engine reads a trail's schemaVersion back — writeGateVerdictsTrail only stamps it, and a
// regate, which does load the old trail (the drift labels, the settlements, the other seats' records
// under --only-seat), takes each field by name and lives without it when it is absent — so every
// bump is a CONSUMER contract: a host reading gate-verdicts.json must accept 4 and 5 alike (and
// treat an absent `tldr` as null), never equality-check against the current constant.
// v6: adds `settlement` — the EXECUTION SETTLER's verdict-by-running for a finding the gate tagged
// `execution-decidable:` (settler.ts). Additive like v5; absent on every record the settler did not
// touch, and on every run where it did not fire. NOTE: the settler runs in the full pipeline only, so
// a regate earns none; it carries each one onto the fresh record that still makes the same claim and
// drops the rest (carrySettlements).
// v7: adds `verifyRequested` — the gate's opt-in ask to upgrade a CONFIRMED finding to an executed
// receipt (honored by the settler under --verify-confirmed). Additive, same contract as v5/v6.
// v8: adds `duplicateOf` / `duplicates` — the gate's mechanized cross-reviewer duplicate pointer
// and the host-threaded echoes it produces. Additive like v5/v6/v7: absent everywhere the gate
// sent no pointer. Exists because prose dedup ("same defect as X, post it once there") silently
// sheds the duplicate's framing — proven on a real run where the duplicate held the ONE sentence
// naming the dangerous direction of a half-open guard, and triage read only the survivor.
// v9: adds `premise` — the gate's premise-provenance flag ('external-testimony'): the finding's
// load-bearing premise asserts an external system's runtime behavior and its only support is
// in-repo testimony (comments/docs/type-escape fixtures). Additive like v5-v8: absent everywhere
// the gate sent no flag. An "agree" carrying it is host-downgraded to unverified under
// downgradeReason 'external-testimony' so testimony never posts as fact; on partial/unverified it
// is advisory — trail consumers should render the weaker premise class (e.g. an amber chip)
// instead of presenting the claim as ground truth.
// v10: adds `verifiedKernel` — on a PARTIAL, the smallest self-contained fix supported by ONLY
// the claims the gate verified (the kernel that survives the narrowing), with a coarse effort tag.
// Additive like v5-v9: absent everywhere the gate sent none, and on every non-partial verdict.
// OWNER-facing triage data, never PR-postable text — it deliberately survives posting-authority
// strips (e.g. the holistic agree-only posture), because a factually-downgraded finding whose
// verified core is a cheap fix is exactly the finding triage otherwise buries (proven on a real
// run: a partial/low carrying a 15-minute extraction was deferred as a refactor, then re-raised
// verbatim by a human reviewer).
// v11: adds `scope` — the host's answer to "is this the PR's defect?" for every agree/partial
// (in-diff / blast-radius / pre-existing / unknown) and the `dependsOn` hunk the gate named for an
// out-of-diff cite. Additive like v5-v10: absent on records the rule never looked at. The
// 'pre-existing' kind is also a DowngradeReason: the verdict fails closed to unverified.
// v12: adds base drift — `scope.movedOnBase` per pre-existing/blast-radius record (did the base
// branch change the cited file between the branch point and its current tip?) and a trail-level
// `base` block (sha · ref · tip · branchPoint · behindBy). Label only: no verdict moves on it.
// Additive like v5-v11: absent when the base tip was not fetched.
// v13: adds the PRODUCT SEAT's fields on `product#` records only — `docRef` (the source key + quote
// the finding names), `docVerified` (the HOST's verdict on that quote: complete lines of a source the
// pinned product-docs.md names), and five downgrade reasons (doc-key-unknown · stale-doc ·
// doc-quote-not-found · doc-quote-non-normative · code-site-missing). Additive like v5-v12: absent on
// every other record, so a reader that ignores unknown keys reads every other record unchanged.
// v14: the checks an operator used to do by hand before posting. Adds `raised` (an item of the PR's
// discussion already makes this point; quote and facts verified by the host, pr-conversation.ts),
// `reach` (who hits it, reach.ts), a second `premise` value `dependency-code` and its downgrade
// reason, the postable class `docs`, `settlement.control` (did the base show the same result?), and
// the reason prefix `manual-test:`. Additive like v5-v13, and a v13 record is a valid v14 record: only
// the `dependency-code` downgrade moves a verdict, and nothing moves a severity or the exit gate.
// v15: the postable class `tests` (gate-postable.ts). Additive: a v14 record is a valid v15 record,
// and no verdict, severity or exit gate moves.
// v16: the reach size `dormant` (reach.ts): code nothing turns on yet, apart from `unshown`. Additive:
// a v15 record is a valid v16 record, and no verdict, severity or exit gate moves. A reader that
// lists the sizes it knows must add this one.
export const GATE_TRAIL_SCHEMA_VERSION = 16;

const REASON_CAP = 700;
const CITATION_CAP = 500;
// The gate's plain-English summary of a confirmed finding. 280 chars is the CONTRACT (the prompt
// asks for ≤280), enforced here so a chatty model can't push an essay into the trail or onto a PR.
const TLDR_CAP = 280;
// The premise pass's advisory `simplify` line — one or two sentences (spec §4). Generous but a
// hostile-input bound, like bottomLine's 1000.
const SIMPLIFY_CAP = 700;
// Cap a display string to n chars. When it overflows, mark the cut with an ellipsis so a
// clipped value reads as deliberate rather than a mid-word glitch (the '…' counts toward n).
function capStr(s: unknown, n: number): string {
  const t = typeof s === 'string' ? s.trim() : '';
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

// ── The authoritative, host-owned finding set ─────────────────────────────────────────

// One finding as the HOST owns it — its stable cross-reviewer id, immutable severity, and
// its resolved+windowed cited hunk. Nothing the gate returns can alter these (exit keys off
// the STORED reviewer severity, never a gate echo).
// WHICH line space a cite resolved in. `new` ⇒ `line` names a line on the diff's RIGHT (added or
// context) and may be anchored there. `old` ⇒ the cite landed in a deletion-only hunk, so `line`
// names a line that exists only on the LEFT — real, citable, but NOT a RIGHT anchor. `null` ⇒ the
// cite resolved to no hunk at all. See resolveFindingHunk in gate-hunks.ts, whose second pass is
// exactly the old-side branch.
export type AnchorSide = 'new' | 'old' | null;

export interface GateFinding {
  // The line space `line` was resolved in — see AnchorSide. null when `resolved` is false.
  anchorSide: AnchorSide;
  body: string;
  // The document half of a product-seat finding (product-gate.ts), re-validated off the trail.
  // Absent on every other finding.
  docRef?: DocRef;
  file: string;
  findingId: string; // `${voiceId}#${n}` — unique across all three reviewers
  hunkCode: string[]; // normalized code lines of the FULL resolved hunk (citation basis; [] if unresolved)
  hunkLabel: string | null; // the injected-hunk label shown in the prompt (null: unresolved or budget-dropped)
  line: number | null;
  // Was THIS finding's own cited line inside the window actually injected for its hunk? A shared
  // hunkLabel is not enough: a big hunk injects ONE window around the first prioritized finding, so
  // a later finding sharing the key can inherit the label yet sit outside the shown slice. Only the
  // premise pass consumes this (never cluster on code the gate wasn't given — codex#f2). Optional so
  // the many hand-built GateFinding test literals need not carry it; prepareGateFindings always sets it.
  regionShown?: boolean;
  resolved: boolean; // a hunk was found for the cite
  reviewer: string; // voiceId
  severity: Severity;
  title: string;
  truncated: boolean; // window OR byte-budget truncation → dismissal-INELIGIBLE
}

// One deduped hunk injected into the gate prompt, labeled H1.. in budget order.
export interface GateInjection {
  label: string;
  rangeKey: string;
  text: string;
  truncated: boolean;
}

// The total UTF-8 byte budget for injected hunk text in ONE gate prompt. Bounds token cost;
// over-budget hunks are NAMED as truncated (never silently dropped) and their findings are
// dismissal-ineligible — a known, safe, host-enforced degradation at high finding counts.
export const GATE_HUNK_BYTE_BUDGET = 40_960;

interface RawFinding {
  body: string;
  docRef?: DocRef;
  file: string;
  findingId: string;
  index: number;
  line: number | null;
  reviewerRank: number;
  reviewer: string;
  severity: Severity;
  title: string;
}

// Flatten the three reviewers' findings into the host-owned set with stable `voiceId#n` ids.
function flattenFindings(reviews: VoiceReview[]): RawFinding[] {
  const out: RawFinding[] = [];
  reviews.forEach((r, reviewerRank) => {
    r.findings.forEach((f, i) => {
      // A ref read back off a trail file is re-validated with the parser's own rule — a corrupted or
      // hand-edited review file must not hand the host a malformed document half.
      const docRef = parseDocRef(f.docRef);
      out.push({
        body: f.body,
        ...(docRef ? { docRef } : {}),
        file: f.evidence.file ?? '',
        findingId: `${r.voiceId}#${i + 1}`,
        index: i,
        line: f.evidence.line ?? null,
        reviewer: r.voiceId,
        reviewerRank,
        severity: f.severity,
        title: f.title,
      });
    });
  });
  return out;
}

// Assemble the authoritative GateFindings + the deduped, budgeted injection list. Allocation
// is DETERMINISTIC: severity-first (HIGH → MED → LOW — HIGHs are the only exit-relevant
// dismissals), then reviewer rank, then finding index; identical (file, hunk-range) hunks are
// injected once (charged once); each hunk is windowed to ±25 lines; the first hunk always
// fits, thereafter a hunk that would exceed the byte budget is NAMED-truncated (its finding
// dismissal-ineligible). Reads ONLY the passed packet hunks — never the working tree.
// The hunk budget for ONE gate prompt. A review in PARTS (chunks.ts) brings every part's findings
// to one gate, so the budget scales with the parts (capped) — else the parts that fit under the
// 40 KB line get hunks and the rest arrive dismissal-ineligible for a reason that has nothing to
// do with the finding. Each part's hunks were already bounded by the ceiling, and a gate seat holds
// a multi-part prompt as easily as it holds one.
export const GATE_HUNK_BUDGET_MAX_PARTS = 8;
export function gateHunkBudgetFor(parts: number): number {
  const n = Math.max(1, Math.min(GATE_HUNK_BUDGET_MAX_PARTS, Math.floor(parts)));
  return GATE_HUNK_BYTE_BUDGET * n;
}

export function prepareGateFindings(
  reviews: VoiceReview[],
  packetHunks: Map<string, Hunk[]>,
  hunkBudget: number = GATE_HUNK_BYTE_BUDGET
): { findings: GateFinding[]; injections: GateInjection[] } {
  const raw = flattenFindings(reviews);
  const resolved = new Map<string, ResolvedHunk | null>();
  for (const rf of raw) {
    const fileHunks = rf.file && rf.line !== null ? packetHunks.get(rf.file) : undefined;
    resolved.set(
      rf.findingId,
      fileHunks && rf.line !== null ? resolveFindingHunk(fileHunks, rf.line) : null
    );
  }

  // Budget order: severity → reviewer rank → finding index (stable).
  const order = [...raw].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      a.reviewerRank - b.reviewerRank ||
      a.index - b.index
  );

  const injections: GateInjection[] = [];
  // winStart/winEnd: the body-index range of the ONE window this key actually injected. A later
  // finding sharing the key is only "shown" if its OWN cited body index falls inside that range —
  // a big hunk injects a ±window around the FIRST prioritized finding, so a proximate pair (or a
  // transitive chain) elsewhere in the same hunk can inherit the label yet sit outside the shown
  // slice (codex#f2). regionShown captures that, so the premise pass never clusters on unshown code.
  const byKey = new Map<string, GateInjection & { admitted: boolean; winEnd: number; winStart: number }>();
  const truncatedById = new Set<string>();
  const labelById = new Map<string, string | null>();
  const regionShownById = new Set<string>();
  let usedBytes = 0;
  for (const rf of order) {
    const res = resolved.get(rf.findingId) ?? null;
    if (!res) {
      labelById.set(rf.findingId, null);
      continue;
    }
    const key = hunkRangeKey(rf.file, res.hunk);
    const existing = byKey.get(key);
    if (existing) {
      if (existing.truncated || !existing.admitted) truncatedById.add(rf.findingId);
      labelById.set(rf.findingId, existing.admitted ? existing.label : null);
      // Shown only if this finding's own cited line is inside the window the key actually injected.
      if (existing.admitted && res.bodyIndex >= existing.winStart && res.bodyIndex < existing.winEnd) {
        regionShownById.add(rf.findingId);
      }
      continue;
    }
    const win = windowHunk(res.hunk, res.bodyIndex);
    const bytes = Buffer.byteLength(win.text, 'utf8');
    // The first admitted hunk always goes in (mirrors coverage's includedBytes>0 rule) so a
    // lone over-budget hunk is still shown; subsequent over-budget hunks are truncated out.
    const admitted = injections.length === 0 || usedBytes + bytes <= hunkBudget;
    const label = admitted ? `H${injections.length + 1}` : '';
    const injection: GateInjection = { label, rangeKey: key, text: win.text, truncated: win.truncated };
    byKey.set(key, { ...injection, admitted, winEnd: win.end, winStart: win.start });
    if (admitted) {
      usedBytes += bytes;
      injections.push(injection);
      labelById.set(rf.findingId, label);
      regionShownById.add(rf.findingId); // window is centered on this finding's own line
      if (win.truncated) truncatedById.add(rf.findingId);
    } else {
      labelById.set(rf.findingId, null);
      truncatedById.add(rf.findingId); // budget-dropped → dismissal-ineligible
    }
  }

  const findings: GateFinding[] = raw.map((rf) => {
    const res = resolved.get(rf.findingId) ?? null;
    return {
      // resolveFindingHunk matches the new side first and only falls to the old side for a
      // deletion-only hunk (newCount === 0), so the hunk's own newCount names the side.
      anchorSide: res ? (res.hunk.newCount > 0 ? 'new' : 'old') : null,
      body: rf.body,
      ...(rf.docRef ? { docRef: rf.docRef } : {}),
      file: rf.file,
      findingId: rf.findingId,
      hunkCode: res ? hunkCodeLines(res.hunk) : [],
      hunkLabel: labelById.get(rf.findingId) ?? null,
      line: rf.line,
      regionShown: regionShownById.has(rf.findingId),
      resolved: res !== null,
      reviewer: rf.reviewer,
      severity: rf.severity,
      title: rf.title,
      truncated: truncatedById.has(rf.findingId),
    };
  });
  return { findings, injections };
}

// ── Grounded-citation validation ──────────────────────────────────────────────────────

// A `false` dismissal must QUOTE the finding's own cited hunk — proof the gate read the
// disputed code. Validated by whitespace-normalized substring match against ONLY the pinned
// packet's hunk (own-hunk-scoped, never the repo), with a deterministic MINIMUM-ANCHOR
// predicate: the citation must contain at least one COMPLETE hunk code line that (a) has ≥16
// non-whitespace chars AND (b) occurs exactly once within that hunk. `}`-only / short idiom
// lines fail (a); repeated boilerplate fails (b). The match GROUNDS the dismissal in read
// code — it does not prove falsity (the verdict stays the gate's judgment).
export const MIN_ANCHOR_NONWS = 16;

export function validateCitation(
  citation: string,
  hunkCode: string[]
): { reason?: string; valid: boolean } {
  const normCite = citation.replace(/\s+/g, ' ').trim();
  if (!normCite) return { reason: 'empty citation', valid: false };
  const counts = new Map<string, number>();
  for (const l of hunkCode) counts.set(l, (counts.get(l) ?? 0) + 1);
  for (const l of hunkCode) {
    if (l.replace(/\s/g, '').length < MIN_ANCHOR_NONWS) continue; // (a) substantial
    if (counts.get(l) !== 1) continue; // (b) unique within the hunk
    if (normCite.includes(l)) return { valid: true };
  }
  return {
    reason: 'citation contains no unique ≥16-non-whitespace-char line from the finding\'s own hunk',
    valid: false,
  };
}

// ── Envelope parse ────────────────────────────────────────────────────────────────────

export interface RawVerdictEntry {
  // The gate's stated CAUSE for an `unverified`. Only 'reference-not-found' is meaningful today;
  // the host honors it solely on worktree evidence (see reconcileGateVerdicts).
  cause?: string;
  citation?: string;
  // Honored on `unverified` only: this finding describes the SAME defect as another reviewer's
  // finding (typically because this one's hunk is unavailable while the other's is shown). The
  // host validates the pointer and threads this finding's claim onto the primary's record.
  duplicateOf?: string;
  // Where this finding may land on a foreign PR: `bug` / `docs` / `tests` (inline) or `quality` (collapsed
  // section). Absent / unrecognized ⇒ the host defaults to `bug`.
  class?: PostableClass;
  // HOLISTIC-lens verdicts only (spec §4): the conventions-doc citation that may lift the MED
  // severity cap, and the two sites an `agree` must quote. Both are re-verified against the tree
  // at headSha by the HOST (holistic-gate.ts) — the model's say-so grounds nothing.
  conventionCitation?: ConventionCitation;
  findingId: string;
  fixStatus?: FixStatus; // disposition the gate assigned the reviewer's suggested fix
  ops?: PostableOp[]; // minimal edit-ops narrowing the body (partial only)
  reason: string;
  rescoredSeverity?: Severity; // gate's down-scored severity (host clamps: never higher)
  // A gate-verified small replacement for the finding's own cited line (agree + fixStatus keep).
  suggestion?: PostableSuggestion;
  // Trail v10: the smallest fix supported by ONLY the verified claims of a PARTIAL (owner-facing;
  // never posted). Parsed strictly — malformed/over-cap ⇒ absent.
  kernel?: VerifiedKernel;
  sites?: HolisticSite[]; // holistic only — the reinvention in the diff + the pattern's home
  // Premise-provenance flag: what the finding's load-bearing premise rests on when it is not code the
  // gate read. Only the literals in PREMISE_FLAGS are honored. Carried on partial/unverified; an
  // "agree" bearing one is host-downgraded (see reconcileGateVerdicts).
  premise?: string;
  // Trail v14, both kept RAW here and validated in reconcile, where a drop can say why: the item of
  // the PR's discussion that already makes this point ({ref, quote}), and who hits the bug.
  raised?: unknown;
  reach?: unknown;
  // Trail v11: for a finding whose cite is OUT-OF-DIFF, the line INSIDE the diff that makes the
  // untouched code wrong — or the literal 'none' (the defect stands without this PR). The host
  // resolves the pointer against the pinned hunks; see findingScope.
  dependsOn?: DependsOn;
  // The plain-English, user-visible summary of a CONFIRMED finding (agree/partial). Asked for at
  // ≤280 chars; host-capped. Absent ⇒ the model omitted it, which never invalidates the verdict.
  tldr?: string;
  verdict: unknown;
  // Optional gate request: upgrade this CONFIRMED finding to an executed receipt (the settler
  // runs it under --verify-confirmed). Only the literal 'run' is honored.
  verify?: string;
}

export interface ParsedGateEnvelope {
  agreements: ReturnType<typeof parseAgreements>;
  bottomLine: string;
  disagreements: ReturnType<typeof parseDisagreements>;
  // The PREMISE PASS's advisory line (opt-in --premise, spec §4). parseGateEnvelope always sets it
  // ('' when the gate returned none); OPTIONAL on the type so the many hand-built ParsedGateEnvelopes
  // in tests/consumers need not carry it. The RUN only surfaces it on the synthesis when --premise
  // was on (runGate), so a flag-off run's output stays byte-identical even if a model volunteered it.
  simplify?: string;
  verdicts: RawVerdictEntry[];
}

export type EnvelopeFailure = { failure: 'gate-failed' | 'unknown-schema' };

// Every way the WHOLE envelope fails closed — the parse-time EnvelopeFailure plus the
// runtime-only `packet-fail`. Each member is a DowngradeReason stamped on every finding.
export type WholeEnvelopeFailure = {
  failure: Extract<DowngradeReason, 'gate-failed' | 'unknown-schema' | 'packet-fail'>;
};

function parseVerdicts(v: unknown): RawVerdictEntry[] {
  if (!Array.isArray(v)) return [];
  const out: RawVerdictEntry[] = [];
  for (const rv of v) {
    if (!rv || typeof rv !== 'object') continue;
    const e = rv as Record<string, unknown>;
    const findingId = typeof e.findingId === 'string' ? e.findingId.trim() : '';
    if (!findingId) continue;
    const ops = parsePostableOps(e.ops);
    const fixStatus = parseFixStatus(e.fixStatus);
    const rescoredSeverity = parseSeverity(e.rescoredSeverity);
    const postableClass = parsePostableClass(e.class);
    const suggestion = parseSuggestion(e.suggestion);
    const kernel = parseKernel(e.kernel);
    const sites = parseHolisticSites(e.sites);
    const conventionCitation = parseConventionCitation(e.conventionCitation);
    const tldr = capStr(e.tldr, TLDR_CAP);
    out.push({
      citation: typeof e.citation === 'string' ? capStr(e.citation, CITATION_CAP) : undefined,
      findingId,
      reason: capStr(e.reason, REASON_CAP),
      verdict: e.verdict,
      // conditional so an old-shape (no-ops) entry parses to the exact prior shape
      ...(ops.length ? { ops } : {}),
      ...(typeof e.cause === 'string' && e.cause.trim() ? { cause: e.cause.trim() } : {}),
      ...(typeof e.duplicateOf === 'string' && e.duplicateOf.trim()
        ? { duplicateOf: e.duplicateOf.trim() }
        : {}),
      ...(postableClass ? { class: postableClass } : {}),
      ...(fixStatus ? { fixStatus } : {}),
      ...(rescoredSeverity ? { rescoredSeverity } : {}),
      ...(suggestion ? { suggestion } : {}),
      ...(kernel ? { kernel } : {}),
      ...(conventionCitation ? { conventionCitation } : {}),
      ...(sites ? { sites } : {}),
      ...(tldr ? { tldr } : {}),
      ...(e.verify === 'run' ? { verify: 'run' } : {}),
      // Only the literal value is honored — an unrecognized premise class parses to absent, so a
      // creative model cannot mint new provenance semantics the host has never reasoned about.
      ...(parsePremise(e.premise) ? { premise: parsePremise(e.premise) } : {}),
      ...(e.raised !== undefined && e.raised !== null ? { raised: e.raised } : {}),
      ...(e.reach !== undefined && e.reach !== null ? { reach: e.reach } : {}),
      ...(parseDependsOn(e.dependsOn) !== undefined ? { dependsOn: parseDependsOn(e.dependsOn) } : {}),
    });
  }
  return out;
}

// What a load-bearing premise may be flagged as (trail v9, widened in v14). Each value is also the
// DowngradeReason an "agree" carrying it falls to.
export const PREMISE_FLAGS = ['external-testimony', 'dependency-code'] as const;
export type PremiseFlag = (typeof PREMISE_FLAGS)[number];
function parsePremise(v: unknown): PremiseFlag | undefined {
  return PREMISE_FLAGS.find((p) => p === v);
}

// The gate's dependency pointer for an out-of-diff cite (trail v11). Only the two exact shapes are
// honored — {file, line} with a positive integer line, or the literal 'none'; anything else parses
// to absent, which the scope rule treats exactly like 'none' (fail-closed: no named dependency).
export type DependsOn = { file: string; line: number } | 'none';
function parseDependsOn(v: unknown): DependsOn | undefined {
  if (v === 'none') return 'none';
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const file = typeof o.file === 'string' ? o.file.trim() : '';
  const line = typeof o.line === 'number' && Number.isInteger(o.line) && o.line > 0 ? o.line : null;
  return file && line ? { file, line } : undefined;
}

// ── Scope: is this the PR's defect? (trail v11) ───────────────────────────────────────

export const SCOPE_KINDS = ['in-diff', 'in-file', 'blast-radius', 'pre-existing', 'unknown'] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];
export interface FindingScope {
  // in-diff: the cite resolved to a hunk of the pinned diff — the finding IS about the change.
  // in-file: the cite names a file this PR CHANGES but sits off every pinned hunk (a few lines
  //   away, a file-level cite, a hunk the packet splice dropped). The change is in play and the
  //   host cannot tell mechanically whether it caused the defect — never demoted; the gate's own
  //   verdict (and its pre-existing: reason, if any) stands. Review of #126: 17% of all cites are
  //   unresolved, and a changed-file off-hunk cite was the common shape among confirmed ones.
  // blast-radius: the cite is out-of-diff, and the gate named a hunk of THIS diff the defect
  //   depends on, which the host resolved against the pinned hunks — the change made untouched
  //   code wrong (a removed guard, a changed caller, a table added without its grant).
  // pre-existing: the cite is out-of-diff and the gate named no resolving dependency — the defect
  //   would exist with the PR reverted. An agree/partial carrying it fails closed to unverified.
  // unknown: the host cannot decide — packet evidence (no tree to walk), no pinned hunks, or a cite
  //   into a changed file whose hunks coverage omitted. Never demotes.
  kind: ScopeKind;
  // The resolved dependency on blast-radius; null otherwise.
  dependsOn: { file: string; line: number } | null;
  // Trail v12 (additive): on pre-existing / blast-radius only — whether the BASE branch changed the
  // cited file between the branch point and its tip at review time. true ⇒ "the base already moved
  // this file: a rebase picks it up" (a stale branch, a teammate's fix); false ⇒ a real latent
  // condition nobody has fixed; null ⇒ the git probe failed. Absent ⇒ no base tip this run.
  movedOnBase?: boolean | null;
}

// ── Base drift (trail v12) ────────────────────────────────────────────────────────────

export interface GateBaseFacts {
  // The PR's base sha as GitHub reports it (the base tip at the PR's last sync — NOT the branch
  // point; the branch point is computed locally from the fetched tip, see annotateBaseDrift).
  sha: string | null;
  ref: string | null;
  tip: string | null;
}

export interface GateBaseTrail extends GateBaseFacts {
  branchPoint: string | null;
  // Commits on the base tip that the PR head does not have — "behind base by N".
  behindBy: number | null;
}

// Label pre-existing / blast-radius records with whether the base branch changed their cited file
// since the branch point. PURE over an injected GitRun: `git merge-base <tip> <head>` (the real
// branch point — GitHub's base.sha is the tip at the PR's last sync and goes stale the moment the
// author pushes after a teammate's merge), `git rev-list --count <head>..<tip>`, and per file
// `git diff --name-only <branchPoint> <tip> -- <file>`. Never changes a verdict: a blast-radius
// agree whose file moved on the base is still this PR's defect at this head. No tip ⇒ records
// returned as-is, base null.
export function annotateBaseDrift(
  records: GateVerdictRecord[],
  base: GateBaseFacts | undefined,
  headSha: string,
  git: GitRun,
  cwd: string
): { records: GateVerdictRecord[]; base: GateBaseTrail | null } {
  if (!base?.tip) return { base: null, records };
  const tip = base.tip;
  // Probes run with LITERAL pathspecs: `file` is the reviewer's cite (an unresolved one, by
  // definition of pre-existing), and `--` stops options but not pathspec magic (`:!x`, globs) that
  // would match other files and mint a false "moved". Same inert posture as the fetches.
  const env = { GIT_LFS_SKIP_SMUDGE: '1', GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1' };
  const mb = git(['merge-base', tip, headSha], { cwd, env });
  // No branch point ⇒ no labels (null), never a guess: GitHub's base.sha is the tip at the PR's
  // last sync, and diffing from it reads "not moved" on exactly the incident shape.
  const branchPoint = mb.ok && /^[0-9a-f]{40,64}$/.test(mb.text.trim()) ? mb.text.trim() : null;
  const count = git(['rev-list', '--count', `${headSha}..${tip}`], { cwd, env });
  const behindBy = count.ok && /^\d+$/.test(count.text.trim()) ? Number(count.text.trim()) : null;
  const probe = new Map<string, boolean | null>();
  const moved = (file: string): boolean | null => {
    if (!branchPoint) return null;
    if (probe.has(file)) return probe.get(file) ?? null;
    const d = git(['diff', '--name-only', branchPoint, tip, '--', file], { cwd, env });
    const v = d.ok ? d.text.trim().length > 0 : null;
    probe.set(file, v);
    return v;
  };
  const out = records.map((r) =>
    r.scope && (r.scope.kind === 'pre-existing' || r.scope.kind === 'blast-radius') && r.file
      ? { ...r, scope: { ...r.scope, movedOnBase: moved(r.file) } }
      : r
  );
  return { base: { ...base, behindBy, branchPoint }, records: out };
}

// A regate re-materializes the HEAD, which has not changed; the base has. Recomputing drift would
// relabel review-time verdicts with post-review facts, so a regate carries the prior trail's
// `movedOnBase` per finding and its `base` block forward verbatim. The labels carry even when the
// prior trail lost its `base` block (an older rewrite path): a label is a per-record fact.
export function carryBaseDrift(
  records: GateVerdictRecord[],
  prior: { base?: GateBaseTrail | null; verdicts?: { findingId: string; scope?: { movedOnBase?: boolean | null } }[] } | null | undefined
): { records: GateVerdictRecord[]; base: GateBaseTrail | null } {
  if (!prior) return { base: null, records };
  const moved = new Map(
    (prior.verdicts ?? [])
      .filter((v) => v.scope && 'movedOnBase' in v.scope)
      .map((v) => [v.findingId, v.scope?.movedOnBase ?? null] as const)
  );
  const out = records.map((r) =>
    r.scope && (r.scope.kind === 'pre-existing' || r.scope.kind === 'blast-radius') && moved.has(r.findingId)
      ? { ...r, scope: { ...r.scope, movedOnBase: moved.get(r.findingId) ?? null } }
      : r
  );
  return { base: prior.base ?? null, records: out };
}

// What makes two records the same claim across two gate runs. The id alone does not: a reseat renumbers
// a seat's findings, so `grok#2` can be another defect afterwards, and a receipt under a claim it never
// tested is worse than no receipt.
const SAME_CLAIM = ['reviewer', 'file', 'line', 'title'] as const;

// The settler does not run on a regate, and the regate writes every record afresh. The receipts of the
// run's own experiments would go with them, and with a receipt the reason to hold a refuted finding or
// to trust a confirmed one. The head is the same commit, so what was proven on it still holds: carry each
// settlement onto the record that still makes the claim it settled.
export function carrySettlements(
  records: GateVerdictRecord[],
  prior: { verdicts?: GateVerdictRecord[] } | null | undefined
): GateVerdictRecord[] {
  const settled = new Map((prior?.verdicts ?? []).filter((v) => v.settlement).map((v) => [v.findingId, v] as const));
  if (settled.size === 0) return records;
  return records.map((r) => {
    const was = settled.get(r.findingId);
    return was && SAME_CLAIM.every((k) => was[k] === r[k]) ? { ...r, settlement: was.settlement } : r;
  });
}

// Rewrite the trail with updated records (the settler attaches settlements) WITHOUT losing the
// run-level `base` block the gate wrote — a plain writeGateVerdictsTrail(records) would drop it,
// and a later regate would then find no base and strip every drift label.
export function rewriteGateVerdictsTrail(baseDir: string, runId: string, records: GateVerdictRecord[]): boolean {
  const prior = readTrailJson<{ base?: GateBaseTrail | null }>(baseDir, runId, 'gate-verdicts.json');
  return writeGateVerdictsTrail(baseDir, runId, records, prior?.base ?? null);
}

// Decide a finding's scope DETERMINISTICALLY from host-owned facts: whether its own cite resolved
// (GateFinding.resolved), the gate's realized evidence, the pinned hunks, and the gate's
// `dependsOn` pointer — which the host RESOLVES (resolveFindingHunk) rather than trusts. Pure.
export function findingScope(
  f: Pick<GateFinding, 'file' | 'resolved'>,
  dependsOn: DependsOn | undefined,
  gateEvidence: EvidenceClass,
  packetHunks: ReadonlyMap<string, Hunk[]> | undefined,
  changedFiles: ReadonlySet<string> | undefined
): FindingScope {
  if (f.resolved) return { dependsOn: null, kind: 'in-diff' };
  if (gateEvidence !== 'worktree' || !packetHunks) return { dependsOn: null, kind: 'unknown' };
  // A file this PR changes — whether its hunks are pinned (the cite is merely off-hunk) or
  // coverage omitted them: the change is in play, and "did the diff cause it" is not decidable
  // from line arithmetic. Never demoted (see FindingScope.in-file).
  if (changedFiles?.has(f.file) || packetHunks.has(f.file)) return { dependsOn: null, kind: 'in-file' };
  if (dependsOn && dependsOn !== 'none') {
    const hunks = packetHunks.get(dependsOn.file);
    const r = hunks ? resolveFindingHunk(hunks, dependsOn.line) : null;
    // The dependency must be a line the diff ADDS or REMOVES — a hunk's unchanged context line is
    // not a change, and accepting it would let any hunk be named to mint "blast-radius".
    if (r && /^[+-]/.test(r.hunk.body[r.bodyIndex] ?? ''))
      return { dependsOn: { file: dependsOn.file, line: dependsOn.line }, kind: 'blast-radius' };
  }
  return { dependsOn: null, kind: 'pre-existing' };
}

// Parse the composite envelope. Unparseable ⇒ gate-failed; a missing / unsupported
// schemaVersion ⇒ unknown-schema (constraint #2) — both degrade the WHOLE envelope closed.
export function parseGateEnvelope(raw: string): EnvelopeFailure | ParsedGateEnvelope {
  const obj = extractJsonBlock(raw);
  if (!obj || typeof obj !== 'object') return { failure: 'gate-failed' };
  const o = obj as Record<string, unknown>;
  if (o.schemaVersion !== GATE_ENVELOPE_SCHEMA_VERSION) return { failure: 'unknown-schema' };
  const synth =
    o.synthesis && typeof o.synthesis === 'object'
      ? (o.synthesis as Record<string, unknown>)
      : {};
  return {
    agreements: parseAgreements(synth.agreements),
    bottomLine: capStr(synth.bottomLine, 1000),
    disagreements: parseDisagreements(synth.disagreements),
    simplify: capStr(synth.simplify, SIMPLIFY_CAP),
    verdicts: parseVerdicts(o.verdicts),
  };
}

// ── Host-owned reconciliation → the durable records ───────────────────────────────────

// The EXECUTION SETTLER's verdict for one finding — a verdict-by-RUNNING, never by reading
// (settler.ts owns the seat; this type lives here because GateVerdictRecord carries it and the
// settler already imports the record type — the reverse import would be a cycle).
export const SETTLEMENT_OUTCOMES = ['confirmed', 'refuted', 'inconclusive'] as const;
export type SettlementOutcome = (typeof SETTLEMENT_OUTCOMES)[number];
// The CONTROL RUN (trail v14): the same probe against the PR's branch point. An experiment on the head
// alone proves the behavior and not that THIS change brought it.
//   differs: the base does not show the defect, so the change introduced it.
//   same:    the base shows the same result, so the defect is not this change's.
//   none:    no control was possible, and `reason` says why.
export const SETTLEMENT_CONTROLS = ['differs', 'same', 'none'] as const;
export type SettlementControl = (typeof SETTLEMENT_CONTROLS)[number];
export interface SettlementRecord {
  // The decisive command, verbatim — enough for a human to re-run the experiment.
  command: string;
  // Absent on a trail older than v14; the settler writes one on every settlement since.
  control?: SettlementControl;
  findingId: string;
  outcome: SettlementOutcome;
  // One line: what the experiment showed (or why none was possible, on inconclusive).
  reason: string;
  // The trimmed DECISIVE output lines the verdict rests on: the head run and, when there was one, the
  // control run.
  receipt: string;
}

// A duplicate finding's claim, threaded onto its primary (trail v8). Carries the duplicate's
// host-owned attribution plus its UNTRUSTED reviewer text — triage/trail context ONLY, never
// posted. Exists so the posted survivor cannot silently shed a sharper framing: two reviewers
// describing one defect routinely emphasize different halves of it, and the half that names the
// dangerous direction may live in the finding the gate deferred.
export interface DuplicateEcho {
  claim: string; // the duplicate's reviewer body, capped — data for the human, never PR text
  findingId: string;
  reviewer: string;
  severity: Severity;
  title: string;
}

export interface GateVerdictRecord {
  // The line space `line` resolved in (see AnchorSide). Only `new` may be anchored as an inline
  // RIGHT comment; `old` names a deleted line, which GitHub rejects on the RIGHT.
  anchorSide: AnchorSide;
  citation?: string;
  cluster?: ClusterInfo; // cross-reviewer cluster (postable records only); absent ⇒ singleton / not clustered
  // Trail v13 (additive, `product#` records only): the document half the finding names, and the
  // HOST's verdict on its quote (product-gate.ts) — true ⇔ complete lines of a source the pinned
  // product-docs.md names. A host override of the gate on a product record says why in
  // downgradeReason (doc-key-unknown · stale-doc · doc-quote-not-found · doc-quote-non-normative ·
  // code-site-missing).
  docRef?: DocRef;
  docVerified?: boolean;
  downgradeReason: DowngradeReason | null;
  // Trail v8 (additive): set on an UNVERIFIED record the gate pointed at another reviewer's
  // finding as the same defect. Host-validated: the id exists and differs from this record's.
  duplicateOf?: string;
  // Trail v8 (additive): the claims of every finding the gate marked a duplicate of THIS one,
  // sorted by findingId. Read by trail consumers and triage; the posting path never touches it.
  duplicates?: DuplicateEcho[];
  effectiveVerdict: GateVerdict;
  file: string;
  findingId: string;
  // HOLISTIC-lens records only: single-seat provenance + what the host verified (the MED cap it
  // applied, the conventions citation that lifted it, the two sites it located at headSha).
  // Additive + optional — a v2 consumer reads these records exactly as before.
  holistic?: HolisticProvenance;
  line: number | null;
  postableBody: string | null; // EXACT text to post (verbatim for agree, narrowed for partial); null ⇒ do not post
  // Where this finding lands on a foreign PR (spec §6). null ⇒ not postable. Decided by the gate,
  // defaulted to `bug` — the posting path reads it and never re-judges.
  postableClass: PostableClass | null;
  postableFix: FixStatus | null; // disposition of the reviewer's suggested fix
  postableNote?: string; // escalation / audit note when postableStatus is 'escalated'
  postableStatus: PostableStatus; // postable | escalated (couldn't safely narrow) | not-postable (false/unverified)
  // A gate-verified one-click replacement for `line`; null ⇒ none. The per-review CAP is applied
  // by the posting path (consumer config), not here.
  postableSuggestion: PostableSuggestion | null;
  // Trail v10 (additive): on a `partial`, the smallest self-contained fix supported by ONLY the
  // claims the gate verified — the kernel that survives the narrowing. Advisory + OWNER-facing
  // (trail consumers / triage dashboards): it never alters posting, severity, or the HIGH exit
  // gate, and it never crosses to a foreign PR. Absent on every other verdict.
  verifiedKernel?: VerifiedKernel;
  // Trail v9 (additive): the gate's premise-provenance flag. Present when the finding's
  // load-bearing premise is an external-system runtime claim resting on in-repo testimony alone
  // ('external-testimony'), or — trail v14 — when it depends on a third-party package's own code that
  // the gate did not open ('dependency-code'). On what the gate sent as "agree" the host has already
  // fail-closed the verdict (downgradeReason carries the same value); on partial/unverified it is
  // advisory — consumers should surface the weaker premise class rather than presenting the claim as
  // fact. A 'dependency-code' record is always a settle target (settler.ts).
  premise?: PremiseFlag;
  // Trail v14 (additive): an item of the PR's own discussion already makes this point — a thread, a
  // review body, a PR comment, or the description. The quote was found by the HOST in that item as
  // the gate saw it, and every other field is a fact from the API (pr-conversation.ts). It moves no
  // verdict and no severity: it only holds the finding back from being posted a second time. Never on
  // a `false`. `ref` is a key of the discussion THIS gate was shown (pr-conversation.json).
  raised?: RaisedPoint;
  // Trail v14 (additive, advisory): who hits a confirmed `bug` and through which path (reach.ts).
  // Gate text, capped and defused; worktree evidence only.
  reach?: FindingReach;
  rawVerdict: string | null; // exactly what the model returned (may be an invalid enum), null if none
  // Trail v11 (additive): the host's scope decision for an agree/partial — see FindingScope. Absent
  // on dismissals, on host-forced downgrades that never reached the rule, and on holistic records
  // (the lens has its own in-diff requirement). A 'pre-existing' scope always pairs with the
  // 'pre-existing' downgrade: the verdict was demoted, never posted.
  scope?: FindingScope;
  reason: string;
  rescoredSeverity: Severity | null; // gate's down-scored severity for a partial; null ⇒ unchanged
  // The execution settler's verdict-by-running (trail schema v6). Present ONLY on a finding the
  // gate tagged `execution-decidable:` that the settler then ran an experiment for. ADDITIVE and
  // ADVISORY: it never alters effectiveVerdict, posting, or the HIGH exit gate — the receipts are
  // for the operator, who decides. (A refuted HIGH therefore still gates; dismissal authority
  // stays citation-based.)
  settlement?: SettlementRecord;
  // Trail v7 (additive like v5/v6): the gate asked for this CONFIRMED finding to be upgraded to
  // an executed receipt. Honored by the settler only under --verify-confirmed (cost knob).
  verifyRequested?: boolean;
  // Did this finding's cite RESOLVE to a hunk of the reviewed diff? The posting path needs it: a
  // GitHub review comment on a line outside the diff is a 422 that fails the whole staged review,
  // so only a resolved cite may be anchored inline.
  resolved: boolean;
  reviewer: string;
  severity: Severity;
  title: string;
  // A LABELED ADDITIVE summary of a confirmed finding, in plain conversational English: what the
  // user hits + the suggested fix. Generated by the GATE at grounding time — the same seat that
  // verified the finding — so it ships inside the verified trail and no downstream step ever runs a
  // model over the postable text. Hosts post it as its own `TLDR:` line ALONGSIDE the grounded
  // body; it never replaces or rewords it. null ⇒ not a confirmed verdict, or the gate omitted it
  // (a missing tldr never invalidates a verdict — trail schema v5; a v4 trail reads as null).
  tldr: string | null;
}

// A non-agree/partial finding never posts — false/unverified/downgraded all resolve here. The
// postable-text pass below overwrites these for the agree/partial pass-through only.
const NOT_POSTABLE = {
  postableBody: null,
  postableClass: null,
  postableFix: null,
  postableStatus: 'not-postable' as const,
  postableSuggestion: null,
  rescoredSeverity: null,
};

// The record BEFORE the postable-text pass — every reconcile branch builds one of these; the
// postable fields are attached once, afterward, so the branch logic stays untouched.
type BaseRecord = Omit<
  GateVerdictRecord,
  | 'postableBody'
  | 'postableClass'
  | 'postableFix'
  | 'postableNote'
  | 'postableStatus'
  | 'postableSuggestion'
  | 'rescoredSeverity'
  // Attached in the same pass as the postable fields: only a CONFIRMED verdict carries one, so the
  // per-entry branches below never have to think about it.
  | 'tldr'
>;

function recordBase(f: GateFinding): Omit<
  BaseRecord,
  'citation' | 'downgradeReason' | 'effectiveVerdict' | 'rawVerdict' | 'reason'
> {
  return {
    anchorSide: f.anchorSide,
    file: f.file,
    findingId: f.findingId,
    line: f.line,
    resolved: f.resolved,
    reviewer: f.reviewer,
    severity: f.severity,
    title: f.title,
  };
}

const FAILURE_REASON: Record<WholeEnvelopeFailure['failure'], string> = {
  'gate-failed': 'gate produced no usable verdicts — fail-closed to unverified',
  'packet-fail': 'pinned packet unavailable at gate time — verdicts cannot be grounded',
  'unknown-schema': 'gate envelope had a missing/unsupported schemaVersion — fail-closed',
};

// Reconcile the parsed envelope against the authoritative finding set — the HOST owns ids,
// reviewer attribution, and severity; nothing the gate returns can alter them. Per-entry
// policy: no entry ⇒ unverified(missing); duplicate ids ⇒ all discarded ⇒ unverified;
// unknown id ⇒ ignored+warned; bad enum ⇒ unverified; a truncated finding's `false` ⇒
// host-forced unverified(truncated) regardless of citation (constraint #3/#4 · DC12); a
// `false` ⇒ unverified unless its citation validates against its own hunk. A whole-envelope
// failure ⇒ every finding unverified with that machine-readable reason.
export function reconcileGateVerdicts(
  findings: GateFinding[],
  parsed: ParsedGateEnvelope | WholeEnvelopeFailure,
  // The gate's REALIZED evidence class. Defaults to 'packet' — the pre-worktree behavior.
  // `holistic` supplies the worktree-backed verification the lens's own guardrails need; absent
  // ⇒ any holistic record present is fail-closed (it cannot be verified against anything).
  opts: {
    gateEvidence?: EvidenceClass;
    holistic?: HolisticPolicyDeps;
    // The product seat's host checks (product-gate.ts): the pinned docs + the tree reader. Absent ⇒
    // any product record present fails closed (nothing to check its two halves against).
    product?: ProductGateDeps;
    // The prior discussion the gate was shown (trail v14). Absent ⇒ a `raised` the model volunteered is
    // dropped: there is nothing to check its quote against.
    raised?: RaisedContext;
    // The scope rule's facts (trail v11): the pinned hunks and every path the change touches. Both
    // absent ⇒ every scope is 'unknown' and nothing is demoted — the pre-v11 behavior.
    packetHunks?: ReadonlyMap<string, Hunk[]>;
    changedFiles?: ReadonlySet<string>;
    // Set on a follow-up run (follow-up.ts): a file outside the range can be this PR's own earlier
    // code, so the stored reason of a demotion must not call it "not caused by this PR".
    sinceSha?: string;
  } = {}
): { records: GateVerdictRecord[]; warnings: string[] } {
  const gateEvidence: EvidenceClass = opts.gateEvidence ?? 'packet';
  if ('failure' in parsed) {
    const reason = FAILURE_REASON[parsed.failure];
    // Nothing here is postable, but the lens's MED cap is a HOST guarantee on every path: a
    // failed gate must not leave the lens's own model-asserted `high` standing in the trail or
    // on stdout. The full policy cannot run — there are no verdict entries to read sites off.
    const failed = findings.map((f) =>
      capHolisticSeverity({
        ...recordBase(f),
        ...NOT_POSTABLE,
        downgradeReason: parsed.failure,
        effectiveVerdict: 'unverified',
        rawVerdict: null,
        reason,
        tldr: null, // no envelope ⇒ no confirmed verdict ⇒ nothing to summarize
      })
    );
    // The product cap is the same kind of guarantee, and the host's facts about each quote do not
    // depend on the gate at all — so they are recorded on this path too (nothing is upgraded).
    return {
      records: failed.some(isProductRecord)
        ? applyProductPolicy(failed, new Map(findings.map((f) => [f.findingId, f])), opts.product ?? null)
        : failed,
      warnings: [],
    };
  }

  const known = new Set(findings.map((f) => f.findingId));
  const byId = new Map<string, RawVerdictEntry[]>();
  const warnings: string[] = [];
  for (const v of parsed.verdicts) {
    if (!known.has(v.findingId)) {
      warnings.push(`gate: verdict for unknown findingId "${v.findingId}" ignored`);
      continue;
    }
    const list = byId.get(v.findingId) ?? [];
    list.push(v);
    byId.set(v.findingId, list);
  }

  const findingById = new Map(findings.map((f) => [f.findingId, f]));
  const baseRecords: BaseRecord[] = findings.map((f): BaseRecord => {
    const base = recordBase(f);
    const entries = byId.get(f.findingId) ?? [];
    if (entries.length === 0) {
      return { ...base, downgradeReason: 'missing', effectiveVerdict: 'unverified', rawVerdict: null, reason: 'no gate verdict returned for this finding' };
    }
    if (entries.length > 1) {
      return { ...base, downgradeReason: 'duplicate', effectiveVerdict: 'unverified', rawVerdict: null, reason: `gate returned ${entries.length} verdicts for this finding — all discarded` };
    }
    const e = entries[0];
    const rawVerdict = typeof e.verdict === 'string' ? e.verdict : null;
    if (!isGateVerdict(e.verdict)) {
      return { ...base, downgradeReason: 'bad-enum', effectiveVerdict: 'unverified', rawVerdict, reason: e.reason || 'gate returned an unrecognized verdict' };
    }
    const citation = e.citation;
    if (e.verdict === 'false') {
      // Truncation ineligibility is host-forced BEFORE citation — a dismissal on partial
      // context is never honored, regardless of what the gate cited (DC12).
      if (f.truncated) {
        return { ...base, citation, downgradeReason: 'truncated', effectiveVerdict: 'unverified', rawVerdict, reason: e.reason || 'cited hunk was truncated — dismissal ineligible' };
      }
      const cv = validateCitation(citation ?? '', f.hunkCode);
      if (!f.resolved || !cv.valid) {
        return { ...base, citation, downgradeReason: 'invalid-citation', effectiveVerdict: 'unverified', rawVerdict, reason: e.reason || cv.reason || 'no valid citation' };
      }
      return { ...base, citation, downgradeReason: null, effectiveVerdict: 'false', rawVerdict, reason: e.reason };
    }
    // PREMISE PROVENANCE (trail v9): "agree" asserts every material claim is grounded FACT, but
    // the gate itself flagged the load-bearing premise as in-repo TESTIMONY about an external
    // system — a contradiction the host resolves fail-closed, mirroring invalid-citation: the
    // verdict drops to unverified under its own machine-readable reason and never posts. On
    // partial/unverified the flag rides along as data (carried below); on a validated "false" it
    // is meaningless — the finding is dismissed regardless — so the false branch above ignores it.
    // `dependency-code` (trail v14) is the same contradiction about a package: "confirmed", on code
    // the gate says it did not open.
    const premise = parsePremise(e.premise);
    if (premise && e.verdict === 'agree') {
      return {
        ...base,
        citation,
        downgradeReason: premise,
        effectiveVerdict: 'unverified',
        premise,
        rawVerdict,
        reason:
          e.reason ||
          (premise === 'dependency-code'
            ? "confirmed on what a third-party package's code does without opening it — fail-closed to unverified"
            : 'confirmed on in-repo testimony about an external system — fail-closed to unverified'),
      };
    }
    // `unverified` + an explicit `reference-not-found` cause: the gate says the thing this
    // finding POINTS AT does not exist at headSha. Honored ONLY on worktree evidence (gate-r3
    // pin 1). On a packet-fed gate the claim is unsound — the gate saw a ±25-line window, so
    // "not found" is indistinguishable from `truncated` — and it is DROPPED to a plain
    // unverified with a warning, never laundered into the stronger cause.
    if (e.verdict === 'unverified' && e.cause === 'reference-not-found') {
      if (gateEvidence === 'worktree') {
        return { ...base, citation, downgradeReason: 'reference-not-found', effectiveVerdict: 'unverified', rawVerdict, reason: e.reason || 'the gate could not locate what this finding references at headSha', ...(premise ? { premise } : {}) };
      }
      warnings.push(
        `gate: "reference-not-found" claimed for ${f.findingId} on PACKET evidence — dropped (a packet-fed gate cannot distinguish it from a truncated window)`
      );
    }
    // `duplicateOf` is honored on UNVERIFIED only — a defect the gate itself confirmed is not a
    // deferral — and only when the pointer names a DIFFERENT, known finding. An invalid pointer
    // degrades to a plain unverified with a warning: threading to a nonexistent primary would
    // fabricate provenance.
    let duplicateOf: string | undefined;
    if (typeof e.duplicateOf === 'string') {
      if (e.verdict === 'unverified' && known.has(e.duplicateOf) && e.duplicateOf !== f.findingId) {
        duplicateOf = e.duplicateOf;
      } else {
        warnings.push(
          `gate: "duplicateOf" on ${f.findingId} dropped — ${
            e.verdict !== 'unverified'
              ? 'only an unverified verdict may defer to a duplicate'
              : `"${e.duplicateOf}" is not a different, known findingId`
          }`
        );
      }
    }
    // SCOPE (trail v11): a confirmed finding must be THIS PR's defect. The cite resolved to a hunk
    // ⇒ in-diff. Out-of-diff ⇒ the gate must have named a hunk of this diff the defect depends on,
    // and the host resolves that pointer itself; none ⇒ pre-existing, and the agree/partial fails
    // closed to unverified so a defect the change did not cause never crosses to a foreign PR.
    // Holistic records are exempt: the lens's own policy already requires its diff site inside
    // the change (holistic-gate.ts). Unverified verdicts carry the scope as data only.
    const scope =
      !isHolisticRecord(f) && (e.verdict === 'agree' || e.verdict === 'partial' || e.verdict === 'unverified')
        ? findingScope(f, e.dependsOn, gateEvidence, opts.packetHunks, opts.changedFiles)
        : undefined;
    if (scope && scope.kind === 'pre-existing' && (e.verdict === 'agree' || e.verdict === 'partial')) {
      if (e.dependsOn && e.dependsOn !== 'none')
        warnings.push(
          `gate: "dependsOn" on ${f.findingId} (${e.dependsOn.file}:${e.dependsOn.line}) resolves to no hunk of the pinned diff — demoted${opts.sinceSha ? `: ${OUTSIDE_FOLLOW_UP_RANGE}` : ' to pre-existing'}`
        );
      return {
        ...base,
        citation,
        downgradeReason: 'pre-existing',
        effectiveVerdict: 'unverified',
        rawVerdict,
        reason: `${
          opts.sinceSha
            ? `${OUTSIDE_FOLLOW_UP_RANGE}: the cited code is not in the changes since ${sha7(opts.sinceSha)} and the gate named no hunk of them it depends on — it is from this pull request's earlier commits or from the base branch, which this run did not review`
            : 'pre-existing: the cited code is outside this diff and the gate named no hunk of the change it depends on — true at the head, not caused by this PR (a rebase or the base branch may already carry the fix)'
        } — ${e.reason || 'no reason given'}`,
        scope,
        ...(premise ? { premise } : {}),
      };
    }
    // agree / partial / unverified pass through — not dismissals, so truncation does not force them.
    return {
      ...base,
      citation,
      downgradeReason: null,
      effectiveVerdict: e.verdict,
      rawVerdict,
      reason: e.reason,
      ...(scope ? { scope } : {}),
      ...(duplicateOf ? { duplicateOf } : {}),
      ...(premise ? { premise } : {}),
      // verify-by-run rides only a CONFIRMED verdict — a hedge on unverified is what the
      // execution-decidable tag is for, and honoring it here would blur the two channels.
      // Not on class `tests`: the settler's control run compares the head with the branch point,
      // which says nothing about a test gap.
      ...(e.verify === 'run' && (e.verdict === 'agree' || e.verdict === 'partial') && parsePostableClass(e.class) !== 'tests'
        ? { verifyRequested: true }
        : {}),
      // The kernel rides PARTIAL only: an agree posts its whole body (nothing was narrowed away),
      // and an unverified/false carries no verified claims for a kernel to rest on.
      ...(e.verdict === 'partial' && e.kernel ? { verifiedKernel: e.kernel } : {}),
    };
  });

  // THE TWO SELF-CHECK FIELDS (trail v14), attached in one pass after the verdicts are decided, so no
  // branch above has to think about them and nothing they say can move a verdict. Keyed on what the
  // gate SENT, not on the effective verdict: an agree the host failed closed (a package claim, a
  // pre-existing cite) keeps both, because a settlement may still confirm it and a consumer then needs
  // to know who it reaches and whether the PR already says it.
  const checkedRecords = baseRecords.map((r): BaseRecord => {
    const entries = byId.get(r.findingId) ?? [];
    const e = entries.length === 1 ? entries[0] : undefined;
    if (!e || !isGateVerdict(e.verdict) || (e.raised === undefined && e.reach === undefined)) return r;
    const drop = (key: string, why: string): void => void warnings.push(`gate: "${key}" on ${r.findingId} dropped — ${why}`);
    let raised: RaisedPoint | undefined;
    if (e.raised !== undefined) {
      // A dismissed finding has no point for a thread to share.
      const v = e.verdict === 'false' ? { ok: false as const, why: 'a "false" verdict carries none' } : verifyRaised(e.raised, opts.raised);
      if (v.ok) raised = v.raised;
      else drop('raised', v.why);
    }
    let reach: FindingReach | undefined;
    if (e.reach !== undefined) {
      const isBug = (parsePostableClass(e.class) ?? 'bug') === 'bug';
      if (gateEvidence !== 'worktree') drop('reach', 'a packet-fed gate cannot follow a caller out of its hunks');
      else if ((e.verdict !== 'agree' && e.verdict !== 'partial') || !isBug) drop('reach', 'it rides an agree or partial of class "bug" only');
      else {
        reach = parseReach(e.reach) ?? undefined;
        if (!reach) drop('reach', `it needs "who", "evidence" and a "size" of ${REACH_SIZES.join(' | ')}`);
      }
    }
    return raised || reach ? { ...r, ...(raised ? { raised } : {}), ...(reach ? { reach } : {}) } : r;
  });

  // Postable-text pass: agree/partial derive their exact PR text (verbatim / narrowed) from the
  // reviewer body + the gate's ops; everything else is not-postable. One place → one source of
  // truth for what may cross to a PR.
  const postableRecords = checkedRecords.map((r): GateVerdictRecord => {
    // false / unverified / every host-forced downgrade: not confirmed, so no TLDR is carried even
    // if the model volunteered one — a plain-English summary of a finding the host did NOT confirm
    // is exactly the un-grounded sentence this whole layer exists to keep off a PR.
    if (r.effectiveVerdict !== 'agree' && r.effectiveVerdict !== 'partial')
      return { ...r, ...NOT_POSTABLE, tldr: null };
    const f = findingById.get(r.findingId);
    const e = (byId.get(r.findingId) ?? [])[0];
    if (!f) return { ...r, ...NOT_POSTABLE, tldr: null };
    // A CONFIRMED verdict carries the gate's summary. Absent ⇒ null: the prompt asks for one on
    // every agree/partial, but a model that forgets it must never cost the verdict itself.
    const tldr = e?.tldr ?? null;
    const derived = derivePostable({
      body: f.body,
      fixStatus: e?.fixStatus,
      hunkCode: f.hunkCode,
      ops: e?.ops ?? [],
      rescoredSeverity: e?.rescoredSeverity,
      severity: f.severity,
      suggestion: e?.suggestion,
      verdict: r.effectiveVerdict,
    });
    // A finding that failed to derive postable text has no placement — `bug` would advertise an
    // inline comment for a body that will never be posted. The class is RE-VALIDATED here rather
    // than trusted off the entry: reconcile is exported and callable with a hand-built envelope, and
    // an unrecognized class must land on the loud default (`bug`), never leak through as itself.
    const postableClass: PostableClass | null =
      derived.postableStatus === 'postable' ? (parsePostableClass(e?.class) ?? 'bug') : null;
    return { ...r, ...derived, postableClass, tldr };
  });

  // The HOLISTIC pass (spec §4). Skipped ENTIRELY when the lens produced no findings, so the
  // default-off path — every packet-mode run — is byte-identical to before: same records, same
  // object identities, no branch taken. When the lens IS on, its records are the only ones this
  // touches: MED cap unless a conventions citation verifies, agree-only posting, both sites
  // located in the tree at headSha.
  const records = postableRecords.some(isHolisticRecord)
    ? applyHolisticPolicy(
        postableRecords,
        new Map<string, HolisticEntry | undefined>(
          findings.map((f) => [f.findingId, (byId.get(f.findingId) ?? [])[0]])
        ),
        opts.holistic ?? null
      )
    : postableRecords;
  // The PRODUCT pass (product-gate.ts) — same shape as the holistic one: skipped ENTIRELY when the
  // seat produced no findings, so every run without it is byte-identical. When it ran, its records
  // are the only ones touched: the host's text checks, the MED cap, agree-only posting, the Doc line.
  const withProduct = records.some(isProductRecord) ? applyProductPolicy(records, findingById, opts.product ?? null) : records;
  return { records: threadDuplicateEchoes(withProduct, findingById), warnings };
}

// The duplicate's threaded claim is trail/triage context, so it gets the same generous bound as
// the gate's own view of a body — enough that the sharper sentence is never the one cut.
const DUPLICATE_CLAIM_CAP = 1500;

// Thread each duplicate's claim onto the record it points at (trail v8), so a triager reading
// the primary sees the UNION of framings, not only the survivor's. Deterministic (echoes sorted
// by findingId); chains are NOT resolved — an echo lands exactly on the finding the gate named,
// even if that finding is itself a duplicate. No-op (same array identity) when the gate sent no
// pointers, so the default path is byte-identical to pre-v8.
function threadDuplicateEchoes(
  records: GateVerdictRecord[],
  findingById: Map<string, GateFinding>
): GateVerdictRecord[] {
  const echoesByPrimary = new Map<string, DuplicateEcho[]>();
  for (const r of records) {
    if (!r.duplicateOf) continue;
    const f = findingById.get(r.findingId);
    if (!f) continue;
    const list = echoesByPrimary.get(r.duplicateOf) ?? [];
    list.push({
      claim: capStr(f.body, DUPLICATE_CLAIM_CAP),
      findingId: r.findingId,
      reviewer: r.reviewer,
      severity: r.severity,
      title: r.title,
    });
    echoesByPrimary.set(r.duplicateOf, list);
  }
  if (echoesByPrimary.size === 0) return records;
  for (const list of echoesByPrimary.values())
    list.sort((a, b) => (a.findingId < b.findingId ? -1 : 1));
  return records.map((r) => {
    const duplicates = echoesByPrimary.get(r.findingId);
    return duplicates ? { ...r, duplicates } : r;
  });
}

// The dismissals the exit gate MAY honor (Phase 2 consumes this; Phase 1 only records +
// renders). A `false` counts ONLY for a HIGH AND ONLY after the trail durably wrote — a
// trail-write/finalize failure means dismissals are not honored (the audit trail the
// traceability goal rests on can never be skipped).
export function honoredHighDismissals(
  records: GateVerdictRecord[],
  trailWritten: boolean
): string[] {
  if (!trailWritten) return [];
  return records
    .filter((r) => r.severity === 'high' && r.effectiveVerdict === 'false' && !isHolisticRecord(r))
    .map((r) => r.findingId);
}

// ── Exit authority (Phase 2 — dismiss-only) ────────────────────────────────────────────

// Whether the gate's DISMISS-ONLY exit authority is IN EFFECT for this run. ON by default for
// LOCAL provenance (the diff is the cwd repo's own working-tree/--staged/branch state — the
// trusted self-review case this feature was ratified for); STRICT for FOREIGN provenance
// (--pr / URL / stdin / --diff-file) unless `--gate-dismissals` explicitly opts in; `--strict-high`
// forces STRICT everywhere. STRICT = the gate's verdicts stay advisory and EVERY HIGH gates
// (exactly today's behavior). Pure — the CLI resolves `localProvenance` from the diff source.
export interface GateAuthorityInputs {
  gateDismissals: boolean; // --gate-dismissals: opt FOREIGN provenance INTO authority
  localProvenance: boolean; // the diff is the cwd repo's own local state (trusted)
  strictHigh: boolean; // --strict-high: force STRICT anywhere
}

// The ONE precedence ladder both the boolean and the label derive from — strict-high wins, then
// local provenance is trusted-on, then foreign is on ONLY if explicitly opted in, else foreign is
// strict. Resolving it once means the exit decision and the user-facing "why" can never disagree
// (the label is the stdout explanation of that exact decision).
type GateAuthorityMode = 'strict-forced' | 'local-on' | 'foreign-opted-in' | 'foreign-strict';

function gateAuthorityMode(i: GateAuthorityInputs): GateAuthorityMode {
  if (i.strictHigh) return 'strict-forced'; // strict everywhere — no dismissals honored
  if (i.localProvenance) return 'local-on'; // trusted self-review — authority ON
  if (i.gateDismissals) return 'foreign-opted-in'; // foreign, explicitly opted in — authority ON
  return 'foreign-strict'; // foreign, not opted in — strict
}

export function gateAuthorityActive(i: GateAuthorityInputs): boolean {
  const mode = gateAuthorityMode(i);
  return mode === 'local-on' || mode === 'foreign-opted-in';
}

// A one-line human label for the resolved authority mode (stdout legibility).
export function gateAuthorityLabel(i: GateAuthorityInputs): string {
  switch (gateAuthorityMode(i)) {
    case 'strict-forced':
      return 'STRICT (--strict-high — every HIGH gates)';
    case 'local-on':
      return 'ON (local provenance — dismiss-only)';
    case 'foreign-opted-in':
      return 'ON (--gate-dismissals — foreign provenance opted in)';
    case 'foreign-strict':
      return 'STRICT (foreign provenance — every HIGH gates; pass --gate-dismissals to enable)';
  }
}

// The exit decision over HIGH findings: which HIGHs still GATE (force exit 4) vs which the gate
// HONORED-dismissed. Under STRICT authority EVERY HIGH gates (dismissed set empty). Under active
// authority a HIGH is dismissed ONLY when it is a citation-validated `false` AND the trail durably
// wrote (honoredHighDismissals). The Phase-1 host-forced downgrades — truncation-ineligible,
// invalid citation, packet/parse/schema failure, trail-write failure — never yield an
// effectiveVerdict `false`, so they can never enter the dismissed set: a downgraded HIGH always
// gates. Pure — the CLI keeps exit precedence (2 > 1 > 4 > 0) and never lets this trip exit 1.
export interface HighGateDecision {
  dismissedHighIds: string[]; // HONORED dismissals — rendered loudly, dropped from the gate
  gatingHighIds: string[]; // HIGHs that still gate → exit 4
}

// The records the HIGH gate considers. The holistic lens is EXCLUDED by construction: its findings
// are suggestions from one seat, so they may never flip the exit contract in either direction — not
// gate a run (an uncapped HIGH is still advice about architecture, not a defect in the change) and
// not be dismissed as if a reviewer had raised them. With the lens off this set is every record, so
// the exit contract is bit-for-bit the pre-lens one.
function highGateRecords(records: GateVerdictRecord[]): GateVerdictRecord[] {
  return records.filter((r) => r.severity === 'high' && !isHolisticRecord(r));
}

export function resolveHighGate(
  records: GateVerdictRecord[],
  trailWritten: boolean,
  authorityActive: boolean
): HighGateDecision {
  const highIds = highGateRecords(records).map((r) => r.findingId);
  if (!authorityActive) return { dismissedHighIds: [], gatingHighIds: highIds };
  const dismissed = new Set(honoredHighDismissals(records, trailWritten));
  return {
    dismissedHighIds: highIds.filter((id) => dismissed.has(id)),
    gatingHighIds: highIds.filter((id) => !dismissed.has(id)),
  };
}

// The exit-authority block for stdout: the resolved mode, each HONORED-dismissed HIGH rendered
// LOUDLY as `HIGH (dismissed by gate — reason)`, any advisory-only gate-`false` HIGHs that STRICT
// did NOT honor (surfaced, never silently gated), and the HIGHs that still gate. Returns [] when
// there are no HIGH findings at all (nothing authority-relevant to say). Pure.
export function renderHighGate(
  records: GateVerdictRecord[],
  decision: HighGateDecision,
  opts: { authorityActive: boolean; authorityLabel: string; scrub: (s: string) => string }
): string[] {
  const s = opts.scrub;
  const highs = highGateRecords(records); // the lens is advisory — never part of the HIGH gate
  if (highs.length === 0) return [];
  const byId = new Map(records.map((r) => [r.findingId, r]));
  const out: string[] = ['', `  ── gate authority — ${opts.authorityLabel} ──`];
  for (const id of decision.dismissedHighIds) {
    const r = byId.get(id);
    const reason = r?.reason ? s(r.reason).slice(0, 200) : 'grounded false verdict';
    const where = r?.file ? ` · ${s(r.file)}${r.line ? `:${r.line}` : ''}` : '';
    out.push(`     HIGH (dismissed by gate — ${reason}) · ${id}${where}`);
  }
  // A gate `false` on a HIGH that authority did NOT honor (a STRICT run) — advisory only, surfaced
  // so the user sees the dismiss path exists (and how to enable it) rather than silently gating.
  if (!opts.authorityActive) {
    const advisory = highs.filter((r) => r.effectiveVerdict === 'false').map((r) => r.findingId);
    if (advisory.length > 0) {
      out.push(
        `     gate marked ${advisory.length} HIGH(s) \`false\` (advisory — authority STRICT, NOT dismissed): ${advisory.join(', ')}`
      );
    }
  }
  if (decision.gatingHighIds.length > 0) {
    out.push(
      `     ${decision.gatingHighIds.length} HIGH(s) gate → exit 4: ${decision.gatingHighIds.join(', ')}`
    );
  } else if (decision.dismissedHighIds.length > 0) {
    out.push('     every HIGH dismissed by the gate — no HIGH gates this run');
  }
  return out;
}

// The gate-disposition summary the receipt carries (spec §Design 2). Verdict counts + the HONORED
// dismissed HIGH ids + the trail-failed marker (trailWritten=false means dismissals were NOT
// honored). Additive on the receipt — `receipt verify` never reads it, so its semantics are
// unchanged. `verdictCounts` keys are the GateVerdict enum, JSON-serialized as strings.
export interface GateDispositionSummary {
  dismissedHighIds: string[];
  trailWritten: boolean;
  verdictCounts: Record<string, number>;
}

export function gateDispositionSummary(
  records: GateVerdictRecord[],
  dismissedHighIds: string[],
  trailWritten: boolean
): GateDispositionSummary {
  return { dismissedHighIds, trailWritten, verdictCounts: verdictCounts(records) };
}

// ── Durable trail ──────────────────────────────────────────────────────────────────────

export interface GateVerdictsTrail {
  runId: string;
  schemaVersion: number;
  verdicts: GateVerdictRecord[];
  // Trail v12 (additive): the base-drift facts this run's labels rest on. Absent/null ⇒ no base
  // tip was fetched (labels off).
  base?: GateBaseTrail | null;
}

// Write gate-verdicts.json atomically. Returns whether it DURABLY wrote — the caller gates
// dismissal-honoring on this (spec fail-closed matrix). Never throws.
export function writeGateVerdictsTrail(
  baseDir: string,
  runId: string,
  records: GateVerdictRecord[],
  base: GateBaseTrail | null = null
): boolean {
  const trail: GateVerdictsTrail = {
    runId,
    schemaVersion: GATE_TRAIL_SCHEMA_VERSION,
    verdicts: records,
    ...(base ? { base } : {}),
  };
  try {
    writeTrailFile(baseDir, runId, 'gate-verdicts.json', JSON.stringify(trail, null, 2));
    return true;
  } catch {
    return false;
  }
}

// ── Rendering ────────────────────────────────────────────────────────────────────────

export function verdictCounts(records: GateVerdictRecord[]): Record<GateVerdict, number> {
  const c: Record<GateVerdict, number> = { agree: 0, false: 0, partial: 0, unverified: 0 };
  for (const r of records) c[r.effectiveVerdict]++;
  return c;
}

// The gate block for stdout: every finding's tag inline (with its downgrade reason when the
// host overrode the model), the summary counts line, the LOUD trail marker, and the
// "teeth did not engage" notice when findings exist but zero verdicts landed.
export function renderGateVerdicts(
  records: GateVerdictRecord[],
  opts: { scrub: (s: string) => string; trailWritten: boolean }
): string[] {
  const s = opts.scrub;
  const out: string[] = ['', '  ── gate — grounded verdicts ──'];
  if (records.length === 0) {
    out.push('     no findings to verdict');
  } else {
    for (const r of records) {
      const where = evidenceRef(r.file, r.line, s);
      const dg = r.downgradeReason
        ? `  (host: ${hostDemotionLabel(r)}${r.scope?.movedOnBase === true ? ' · the base already changed this file — a rebase picks it up' : ''})`
        : r.scope?.movedOnBase === true
          ? '  (base already changed this file since the branch point)'
          : '';
      const reason = r.reason ? ` — ${s(r.reason).slice(0, 200)}` : '';
      // A holistic record NAMES its lens inline. Its provenance is one seat that read the whole
      // tree — never the cross-reviewer corroboration the other records may carry. The cap is
      // reported as LIFTED only when the severity actually sits above it: a LOW finding may carry
      // a verified citation too, and claiming it uncapped anything would be a false claim.
      const lens = r.holistic
        ? `  [holistic lens · single seat${r.holistic.cappedFrom ? ` · severity capped from ${r.holistic.cappedFrom}` : ''}${holisticCapWasLifted(r) ? ' · MED cap lifted by a verified conventions citation' : ''}]`
        : r.docVerified !== undefined
          ? `  [product seat · doc ${r.docRef ? s(r.docRef.key).slice(0, 80) : '(none)'} · quote ${r.docVerified ? 'verified' : 'NOT verified'}]`
          : '';
      out.push(
        `     [${r.effectiveVerdict}] ${r.findingId} [${r.severity}] ${where}  ${s(r.title).slice(0, 120)}${reason}${dg}${lens}`
      );
      // Trail v14: the two facts that decide whether a true finding is worth posting. Their own lines,
      // and only when present, so a run without them prints what it always did.
      if (r.raised) {
        const state = r.raised.kind === 'thread' ? ` · ${r.raised.resolved ? 'resolved' : 'unresolved'}${r.raised.authorReplied ? ' · the author answered' : ''}` : '';
        out.push(`        ↳ already raised: ${r.raised.ref} (${r.raised.kind} by ${s(r.raised.by) || 'unknown'}${state})${r.raised.url ? ` ${s(r.raised.url)}` : ''}`);
      }
      if (r.reach) out.push(`        ↳ reach ${r.reach.size}: ${s(r.reach.who)}`);
      // A duplicate's threaded claim renders UNDER its primary — the whole point of trail v8 is
      // that a triager reading this line never has to open the duplicate's raw findings file to
      // see the framing the survivor's body lacks.
      for (const d of r.duplicates ?? []) {
        out.push(
          `        ↳ duplicate ${d.findingId} (${d.reviewer}, ${d.severity}) adds: ${s(d.claim).slice(0, 200)}`
        );
      }
    }
  }
  const c = verdictCounts(records);
  out.push(
    `  gate — ${c.agree} agree · ${c.partial} partial · ${c.false} false (dismissed) · ${c.unverified} unverified`
  );
  // The gate is toothless when findings exist but nothing was groundable — a capability-floor
  // signal (a weak gate model mostly yields unverified). Deterministic, from the counts.
  //
  // But a gate that never got to reason is not a weak gate, and telling the operator to raise the
  // model sends them to tune a seat that never ran (the run that prompted this was already
  // opus@max). A whole-envelope failure marks EVERY record with the same host reason, so the cases
  // are separable from the records alone — and they do NOT share a recovery, which is why each says
  // its own thing rather than sharing one "re-run it" line.
  if (records.length > 0 && c.agree + c.partial + c.false === 0) {
    const shared = records.every((r) => r.downgradeReason === records[0].downgradeReason)
      ? records[0].downgradeReason
      : undefined;
    out.push(WHOLE_ENVELOPE_ADVICE[shared as DowngradeReason] ?? TOOTHLESS_GATE_ADVICE);
  }
  // Say the honest thing about the lens wherever its findings are shown (spec §4): one seat, no
  // corroboration signal, and silence proves nothing about the architecture.
  if (records.some((r) => r.holistic)) {
    out.push(
      '  holistic lens: ONE seat that read the whole tree — its findings never carry the cross-reviewer "flagged by N of M" signal, post agree-only as suggestions, and cap at MED unless a conventions doc is cited and verified. A clean holistic pass is NOT an architecture certification (whole-repo search varies run to run).'
    );
  }
  out.push(
    opts.trailWritten
      ? '  gate trail: gate-verdicts.json written'
      : '  gate trail: FAILED — dismissals not honored (audit trail not durably written)'
  );
  return out;
}

// ── The gate run (spawn + reconcile + trail) ──────────────────────────────────────────

export type GateRunner = (
  prompt: string,
  config: ResolvedVoiceConfig,
  opts?: RunReviewOpts
) => Promise<VoiceRunResult>;

// ── The SHADOW gate (audit-only) ───────────────────────────────────────────────────────
// A second, cross-vendor judge over the IDENTICAL rendered gate prompt, so the operator can
// measure whether another vendor's seat gates as well as the authoritative one BEFORE ever
// moving the seat (champion/challenger). Three properties are load-bearing:
//
//  1. NEVER AUTHORITATIVE. Its verdicts land in `shadow-gate-<seat>-verdicts.json` (+ raw
//     transcript) and nowhere else — synthesis, posting, dedup, dismissals, and the exit gate
//     read ONLY the primary. `authoritative: false` is stamped into the artifact itself.
//  2. FAIL-SOFT. A shadow spawn/parse failure logs one line and writes a stub record; the run's
//     verdicts, trail, and exit are byte-identical to a run without the shadow.
//  3. SAME INPUT, SAME RECONCILE. It judges the same prompt, and its envelope goes through the
//     same host reconcile + clustering as the primary's — so a disagreement is judge vs judge,
//     never pipeline noise. The artifact carries a per-finding comparison for exactly that read.
export const SHADOW_GATE_SCHEMA_VERSION = 1;

export interface ShadowGateSeat {
  // The shadow judge's seat (typically the codex reviewer's model at a stepped-down effort).
  // The RUNNER binds the vendor spawn (sandbox + egress fence included) — config alone can
  // never point the shadow at an unfenced spawn.
  config: ResolvedVoiceConfig;
  run: GateRunner;
}

export interface GateRunResult {
  // Did the gate SEAT actually spawn and return? False when no healthy reviewer gave it anything
  // to judge, or when the spawn itself threw — in both cases the seat never existed, so it read
  // nothing. This is what the run's REALIZED evidence for the `gate` seat is derived from: a gate
  // that never ran cannot have realized `worktree` evidence, and a receipt must not attest that it
  // did. A seat that ran but timed out, produced no output, or returned an unparseable envelope
  // DID spawn in the worktree — it could read the tree, so its realized class is honest.
  gateSpawned: boolean;
  gateTrailWritten: boolean;
  synthesis: ReviewSynthesis;
  verdicts: GateVerdictRecord[];
  // The base facts the drift labels rest on, branch point included — what the settler's control run
  // is pointed at. null ⇒ no base tip was fetched.
  base?: GateBaseTrail | null;
}

export interface RunGateOptions {
  baseDir: string;
  config: ResolvedVoiceConfig;
  // The conventions file in the worktree, when the run handed the rules over by path: the gate's
  // diagnostics record how far it read it, and its prompt names it for stripped-path citations.
  conventionsPath?: string;
  // The PR's discussion as the host fetched it (pr-conversation.ts). The gate alone reads it, and it
  // may only say "already raised" with it. Absent (opted out, not a PR, a failed fetch) ⇒ no clause.
  conversation?: PrConversation;
  // The author's stated intent (PR title + body) — a premise for the judge, never evidence.
  directive?: string;
  // Tracker/spec text the host resolved — the same kind of testimony.
  intent?: string;
  // Base drift (trail v12): the base sha/ref/tip the worktree session resolved. Labels every
  // pre-existing / blast-radius record with `movedOnBase`; absent or tip-less ⇒ labels off.
  base?: GateBaseFacts;
  // The git runner for the drift probes (default: the real one, cwd = the worktree).
  git?: GitRun;
  // A regate's carry-forward: the prior gate-verdicts.json (its `base`, per-finding movedOnBase, and the
  // settler's receipts).
  priorDrift?: { base?: GateBaseTrail | null; verdicts?: GateVerdictRecord[] } | null;
  expectedHeadSha: string;
  // The gate's REALIZED evidence (default 'packet'). The gate is an EVIDENCE-BEARING ACTOR, not a
  // neutral judge (gate-r3 pin 1): worktree ⇒ it read the PR head and may emit
  // `reference-not-found`; packet ⇒ it structurally cannot, and the cause is dropped.
  gateEvidence?: EvidenceClass;
  // Worktree-backed verification for the holistic lens's guardrails (spec §4). `diffFiles` is
  // derived HERE from the pinned packet — its `changedFiles` (every path the change touches) when
  // the writer recorded them, else the hunk keys — so a caller supplies only the tree reader + the
  // run's gathered conventions paths.
  holistic?: Omit<HolisticPolicyDeps, 'diffFiles'>;
  log?: (m: string) => void;
  // The opt-in PREMISE PASS (spec §4, --premise) — default OFF. When on AND the gate's findings
  // cluster on one region, the prompt gains a fenced advisory paragraph asking for a `simplify`
  // synthesis line, and the run surfaces that line on the synthesis. OFF ⇒ prompt + synthesis output
  // are byte-identical to today (done-criterion 7).
  premise?: boolean;
  reviews: VoiceReview[];
  run: GateRunner;
  runId: string;
  // The audit-only SHADOW gate — off unless supplied (see ShadowGateSeat above).
  shadow?: ShadowGateSeat;
  timeoutMs?: number;
  // The detached read-only worktree of the PR head — the gate's spawn cwd when it is worktree-fed.
  // Reading the tree is what lets it locate a holistic finding's pattern site (and tell a missing
  // reference from a truncated window). BORROWED: the run owns and reaps it.
  worktree?: string;
}

// The pinned docs the product seat was handed (product-docs.ts), indexed. Missing or unreadable ⇒
// null: every product record then fails closed (doc-key-unknown), never verifies against nothing.
function readPinnedProductDocs(baseDir: string, runId: string) {
  try {
    return indexProductDocs(fs.readFileSync(path.join(reviewDir(baseDir, runId), PRODUCT_DOCS_TRAIL_FILE), 'utf8'));
  } catch {
    return null;
  }
}

// Run the gate end-to-end: read the pinned packet → resolve+budget each finding's hunk →
// render the hunk-fed prompt → spawn the gate voice → parse the composite envelope →
// host-reconcile the verdicts → write the durable trail. FAIL-CLOSED throughout: a packet
// read failure ⇒ all-`unverified`(packet-fail) (prose kept); a spawn error/timeout/
// unparseable/unknown-schema ⇒ deterministic fallback synthesis + all-`unverified`; the trail
// write result flows out so the caller can withhold dismissal-honoring on a write failure.
export async function runGate(opts: RunGateOptions): Promise<GateRunResult> {
  const log = opts.log ?? (() => {});
  const healthy = opts.reviews.filter((r) => r.ok);

  const packet = readGatePacket(opts.baseDir, opts.runId, opts.expectedHeadSha);
  const packetFail = !packet.ok;
  if (packetFail) {
    log(`  · gate: pinned packet unusable (${packet.reason}) — verdicts cannot be grounded`);
  }
  const packetHunks = packet.ok ? parsePacketHunks(packet.diff) : new Map<string, Hunk[]>();
  const followUp = packet.ok && packet.sinceSha ? { headSha: opts.expectedHeadSha, sinceSha: packet.sinceSha } : undefined;
  if (followUp) log(`  · gate: follow-up run — judging only the changes since ${sha7(followUp.sinceSha)}`);
  // Tag only COMPLETED (ok) reviewers' findings. A cut-off / failed reviewer's findings are
  // untrusted — they are excluded from the exit gate (cli.ts `hasHighFinding` requires
  // terminalState === 'reviewed') and were never synthesized, so the gate must not launder
  // them into the verdict set either.
  // A review in PARTS brings every part's findings here — the hunk budget follows the part count
  // recorded in the chunk trail (one part ⇒ the budget this gate always had).
  const chunkTrail = readTrailJson<{ chunks?: unknown[] }>(opts.baseDir, opts.runId, CHUNKS_TRAIL_FILE);
  const partCount = Array.isArray(chunkTrail?.chunks) ? Math.max(1, chunkTrail.chunks.length) : 1;
  const { findings, injections } = prepareGateFindings(healthy, packetHunks, gateHunkBudgetFor(partCount));
  if (partCount > 1) log(`  · gate: ${partCount} parts — hunk budget ${gateHunkBudgetFor(partCount)} bytes`);

  // THE PRODUCT SEAT's host checks (product-gate.ts) — only when it produced findings, so a run
  // without it reads no file and changes no byte. The docs are the PINNED copy in the trail (the
  // exact bytes the seat was handed); the code site is read from the worktree the gate reads. The
  // deps are built ONCE and serve both the prompt (what the gate is shown per finding) and the
  // reconcile (what each record becomes), for the primary and the shadow alike — the same pure
  // check over the same deps, so the prompt can never promise what the record then refuses.
  const productDeps: ProductGateDeps | undefined = findings.some(isProductRecord)
    ? { docs: readPinnedProductDocs(opts.baseDir, opts.runId), readAtHead: opts.worktree ? worktreeReader(opts.worktree) : null }
    : undefined;
  const productChecks: Map<string, ProductCheck> | undefined = productDeps
    ? new Map(findings.filter(isProductRecord).map((f) => [f.findingId, checkProductFinding(f, productDeps)]))
    : undefined;
  if (productChecks) {
    const failed = [...productChecks.values()].filter((c) => c.failure).length;
    log(`  · gate: ${productChecks.size} product finding(s) — ${productChecks.size - failed} pass the host's doc + code-site checks${failed ? `, ${failed} already unverified` : ''}`);
  }

  // ONE reconcile config for the primary AND the shadow — property 3 of the shadow gate: a
  // verdict difference must be judge vs judge, never a reconcile-input drift.
  const changedFiles = new Set(packet.ok && packet.changedFiles ? packet.changedFiles : packetHunks.keys());
  // The prior discussion, shown and checked against as ONE value: what the prompt renders is exactly
  // what a `raised` quote is looked up in.
  const raisedContext: RaisedContext | undefined = opts.conversation
    ? { conversation: opts.conversation, ...(opts.directive ? { directive: opts.directive } : {}) }
    : undefined;
  if (opts.conversation) {
    // Pinned here, where the gate is about to read it, so the keys in the trail are the keys the gate
    // cited. A regate fetches again and rewrites both files with its own.
    try {
      writeTrailFile(opts.baseDir, opts.runId, PR_CONVERSATION_TRAIL_FILE, JSON.stringify(conversationArtifact(opts.conversation, opts.runId), null, 2));
      writeTrailFile(opts.baseDir, opts.runId, PR_CONVERSATION_TEXT_FILE, opts.conversation.text);
    } catch (e) {
      log(`  · gate: ${PR_CONVERSATION_TRAIL_FILE} FAILED to write (${(e as Error).message}) — the gate still reads the discussion, the trail does not record it`);
    }
  }
  const reconcileOpts = {
    ...(productDeps ? { product: productDeps } : {}),
    ...(raisedContext ? { raised: raisedContext } : {}),
    gateEvidence: opts.gateEvidence,
    // The scope rule (trail v11) reads the same pinned facts the hunk resolver does.
    packetHunks,
    changedFiles,
    ...(followUp ? { sinceSha: followUp.sinceSha } : {}),
    // "What this PR changes" is the pinned packet's `changedFiles` — EVERY path the change
    // touches, including files coverage omitted over the ceiling — not merely the hunks that fit
    // the packet: the lens reads the whole tree, and its two sites are verified verbatim at
    // headSha regardless. A packet written before the field falls back to the hunk keys.
    ...(opts.holistic
      ? {
          holistic: {
            ...opts.holistic,
            diffFiles: changedFiles,
          },
        }
      : {}),
  };

  // Settle the SHADOW gate (when one was spawned) against the primary's records. Fail-soft by
  // construction: every failure path logs one line + writes a stub artifact and returns — the
  // primary result is already computed and untouchable from here.
  const settleShadow = async (
    shadowAttempt: Promise<VoiceRunResult | { threw: Error }> | null,
    primary: GateVerdictRecord[],
    // False when the primary produced no usable envelope (spawn death, junk, packet-fail): the
    // shadow's verdicts still land, but a judge-vs-judge comparison would be pipeline noise —
    // `comparison` stays null and says why (property 3).
    primaryUsable: boolean
  ): Promise<void> => {
    if (!opts.shadow) return;
    const seat = opts.shadow.config;
    const name = `shadow-gate-${seat.id}`;
    const writeShadow = (payload: object): void => {
      try {
        writeTrailFile(opts.baseDir, opts.runId, `${name}-verdicts.json`, JSON.stringify(payload, null, 2));
      } catch {
        /* best-effort — audit artifact only */
      }
    };
    // The advisor rides beside model/effort when the seat states one (absent = inherited), so the
    // audit record tells "off" from inherit.
    const seatMeta = {
      ...(seat.advisor === undefined ? {} : { advisor: seat.advisor }),
      effort: seat.effort,
      id: seat.id,
      model: seat.model,
    };
    const stub = (why: string): void => {
      log(`  · shadow gate (${seat.id} · ${seat.model} @ ${seat.effort}): ${why} — audit-only, run unaffected`);
      writeShadow({
        authoritative: false, comparison: null, ok: false,
        runId: opts.runId, schemaVersion: SHADOW_GATE_SCHEMA_VERSION, seat: seatMeta, verdicts: [], why,
      });
    };
    // Requested but never spawned: the packet-fail skip (below) still leaves its artifact — a
    // trail reader must never have to guess whether the challenger ran.
    if (!shadowAttempt) {
      if (shadowSkipReason) stub(shadowSkipReason);
      return;
    }
    const res = await shadowAttempt;
    if ('threw' in res) return stub(`spawn failed (${res.threw.message})`);
    persistGateTrail(name, res, shadowStartedAt, advisorStateOf(seat));
    if (res.raw) {
      // Persist the transcript BEFORE parsing, like the primary — an unparseable shadow reply
      // is exactly the one worth reading when judging the challenger.
      try {
        writeTrailFile(opts.baseDir, opts.runId, `${name}.raw.md`, res.raw);
      } catch {
        /* best-effort */
      }
    }
    if (!res.raw || res.timedOut)
      return stub(res.failWhy ?? (res.timedOut ? 'timed out' : 'produced no output'));
    const parsed = parseGateEnvelope(res.raw);
    if ('failure' in parsed) return stub(`envelope not usable (${parsed.failure})`);
    // Same reconcile + clustering as the primary; the shadow's reconcile warnings are its own
    // audit noise, deliberately not logged into the run.
    const records = clusterPostable(reconcileGateVerdicts(findings, parsed, reconcileOpts).records);
    // Judge vs judge ONLY when the primary actually judged: against a fail-closed primary
    // (all-unverified by host fiat) every real shadow verdict would read as a "disagreement" —
    // pipeline noise wearing a comparison's clothes. The challenger's verdicts still land.
    if (!primaryUsable) {
      writeShadow({
        authoritative: false, comparison: null,
        comparisonSkipped: 'primary gate produced no usable envelope — its verdicts are host-forced, not judged; no judge-vs-judge comparison',
        ok: true, runId: opts.runId, schemaVersion: SHADOW_GATE_SCHEMA_VERSION, seat: seatMeta,
        verdicts: records,
      });
      log(
        `  · shadow gate (${seat.id} · ${seat.model} @ ${seat.effort}): judged ${records.length} finding(s), but the primary gate failed — verdicts recorded, no comparison`
      );
      return;
    }
    const byId = new Map(primary.map((r) => [r.findingId, r.effectiveVerdict]));
    const disagreements = records
      .filter((r) => byId.has(r.findingId) && byId.get(r.findingId) !== r.effectiveVerdict)
      .map((r) => ({ findingId: r.findingId, primary: byId.get(r.findingId), shadow: r.effectiveVerdict }));
    const compared = records.filter((r) => byId.has(r.findingId)).length;
    writeShadow({
      authoritative: false,
      comparison: { compared, disagreements, matched: compared - disagreements.length },
      ok: true, runId: opts.runId, schemaVersion: SHADOW_GATE_SCHEMA_VERSION, seat: seatMeta,
      verdicts: records,
    });
    log(
      `  · shadow gate (${seat.id} · ${seat.model} @ ${seat.effort}): ${compared - disagreements.length}/${compared} verdicts match the primary${disagreements.length ? ` — ${disagreements.length} disagreement(s), see ${name}-verdicts.json` : ''}`
    );
  };
  // Bound to the spawn started below (null until then); finalize settles it on EVERY exit path.
  let shadowAttempt: Promise<VoiceRunResult | { threw: Error }> | null = null;
  let shadowStartedAt = Date.now();
  // Set when the shadow was requested but deliberately not spawned (packet-fail) — the artifact
  // still lands as a stub so a trail reader never guesses whether the challenger ran.
  let shadowSkipReason: string | null = null;

  const finalize = async (
    synthesis: ReviewSynthesis,
    parsed: ParsedGateEnvelope | WholeEnvelopeFailure,
    gateSpawned: boolean
  ): Promise<GateRunResult> => {
    const { records: reconciled, warnings } = reconcileGateVerdicts(findings, parsed, reconcileOpts);
    for (const w of warnings) log(`  · ${w}`);
    // Cross-reviewer dedup by selection — one representative per cluster posts; corroboration
    // recorded. Runs AFTER reconcile (needs the full postable set) and BEFORE the trail write
    // (so cluster provenance is durable).
    // Base drift (trail v12) — label only, between reconcile and the cluster pass so the labels
    // are durable; a regate carries the review-time facts forward instead of re-probing.
    const drift =
      opts.base && opts.worktree
        ? annotateBaseDrift(reconciled, opts.base, opts.expectedHeadSha, opts.git ?? execGit(), opts.worktree)
        : carryBaseDrift(reconciled, opts.priorDrift);
    if (drift.base) {
      const movedCount = drift.records.filter((r) => r.scope?.movedOnBase === true).length;
      log(
        `  · base drift: ${drift.base.ref ?? 'base'} @ ${(drift.base.tip ?? '?').slice(0, 12)} · branch point ${(drift.base.branchPoint ?? '?').slice(0, 12)} · behind by ${drift.base.behindBy ?? '?'} commit(s)${movedCount ? ` · ${movedCount} finding(s) cite a file the base already changed` : ''}`
      );
    }
    const records = shareRaised(clusterPostable(carrySettlements(drift.records, opts.priorDrift)));
    const gateTrailWritten = writeGateVerdictsTrail(opts.baseDir, opts.runId, records, drift.base);
    if (!gateTrailWritten) {
      log('  · gate: gate-verdicts.json FAILED to write — dismissals not honored (trail loss is LOUD)');
    }
    // The shadow settles against the FINAL primary records — even on a fail-closed primary the
    // challenger's own artifact still lands, though a comparison is only computed when the
    // primary actually judged (a host-forced all-unverified set is not a judgment).
    await settleShadow(shadowAttempt, records, !('failure' in parsed));
    const raisedCount = records.filter((r) => r.raised).length;
    if (raisedCount > 0) log(`  · gate: ${raisedCount} finding(s) already raised on this PR — kept in the trail, held back from bulk posting`);
    return { base: drift.base, gateSpawned, gateTrailWritten, synthesis, verdicts: records };
  };

  // Every FAIL-CLOSED spawn/parse exit shares one shape: log, then finalize the deterministic
  // fallback synthesis (carrying the error string, and the raw gate output when we have it) as a
  // whole-envelope failure. One closure so the three failure branches can't drift on that shape.
  // `gateSpawned` is passed per-branch: a spawn that THREW never reached the worktree, while a
  // seat that ran and returned an unusable envelope did.
  const bail = (
    logMsg: string,
    error: string,
    failure: WholeEnvelopeFailure['failure'],
    gateSpawned: boolean,
    raw?: string
  ): Promise<GateRunResult> => {
    log(logMsg);
    return finalize(
      { ...fallbackReviewSynthesis(opts.reviews), error, ...(raw !== undefined ? { raw } : {}) },
      { failure },
      gateSpawned
    );
  };

  // No healthy reviewer ⇒ nothing to verdict; still emit the deterministic fallback synthesis
  // and a (probably empty) trail so the artifact always exists. The seat is never spawned.
  if (healthy.length === 0) {
    return finalize(fallbackReviewSynthesis(opts.reviews), { failure: 'gate-failed' }, false);
  }

  // The prompt teaches `cause: reference-not-found` ONLY when the gate's realized evidence is
  // worktree — the same fact reconcileGateVerdicts requires to HONOR it. Teach and honor together,
  // or the cause is either unreachable (never taught) or unsound (taught to a packet-fed gate).
  // Whether the premise clause fires (--premise on AND ≥1 cluster) — the ONE source of truth both
  // the prompt builder and the output-surfacing share (activePremiseClusters), so the gate surfaces
  // `simplify` on EXACTLY the condition the clause was shown, never on a field a model volunteered
  // when no clause appeared (codex#f2: opts.premise alone is not proof it fired). Also drives the log.
  const premiseCluster = activePremiseClusters(findings, opts);
  const premiseActive = premiseCluster.length > 0;
  const prompt = renderGatePrompt(findings, injections, opts.gateEvidence ?? 'packet', {
    // Each key is passed ONLY when set, so the shared prompt (primary + shadow) stays
    // byte-identical to the 3-arg call on a run with none of them.
    ...(opts.premise ? { premise: true } : {}),
    // The scope rule's host line needs to tell "off-hunk in a CHANGED file" from "file NOT in
    // this diff" — worktree evidence only, where the rule applies (packet prompt unchanged).
    ...(opts.gateEvidence === 'worktree' ? { changedFiles } : {}),
    ...(opts.directive ? { directive: opts.directive } : {}),
    ...(followUp ? { followUp } : {}),
    ...(opts.intent ? { intent: opts.intent } : {}),
    ...(hasRaisedInput(raisedContext) ? { raised: raisedContext } : {}),
    ...(opts.gateEvidence === 'worktree' && opts.conventionsPath ? { conventionsFile: opts.conventionsPath } : {}),
    // Per product finding: the host's verdict on its text half, and the quote in context.
    ...(productChecks ? { productChecks } : {}),
  });
  // THE GATE'S RUN FACTS (2026-10-14): timing, usage, tool calls, how far it read the conventions
  // file, and its bounded stream — persisted beside gate.raw.md as `<prefix>-diagnostics.json` +
  // `<prefix>-stream.jsonl`, the same facts every other seat leaves (seat-run seatDiagnostics).
  // Until now no gate, on either vendor, left any: a verdict that said a cited file "was not
  // found" with the tree open could not be checked. Best-effort, like the transcript: losing the
  // facts must never cost the verdicts. Returns the diagnostics for the log line.
  const persistGateTrail = (prefix: string, res: VoiceRunResult, startedAt: number, advisor: string | undefined): ReturnType<typeof seatDiagnostics> | null => {
    try {
      const diagnostics = seatDiagnostics(res, { endedAt: Date.now(), startedAt }, { advisor, conventionsFile: opts.conventionsPath });
      const advisorLine = advisorViolationLine(prefix, diagnostics);
      if (advisorLine) log(advisorLine);
      writeTrailFile(opts.baseDir, opts.runId, `${prefix}-diagnostics.json`, JSON.stringify(diagnostics, null, 2));
      if (typeof res.stream === 'string' && res.stream) writeTrailFile(opts.baseDir, opts.runId, `${prefix}-stream.jsonl`, res.stream);
      return diagnostics;
    } catch {
      return null;
    }
  };
  const describeGate = (d: ReturnType<typeof seatDiagnostics>): string =>
    [
      `${Math.max(1, Math.round(d.elapsedMs / 60_000))} min`,
      d.usage?.toolCalls !== undefined ? `${d.usage.toolCalls}${d.usage.streamTruncated ? '+' : ''} tool calls` : null,
      d.conventions ? `conventions ${d.conventions.state}${d.conventions.docsRead.length ? ` (${d.conventions.docsRead.length} docs)` : ''}` : null,
      d.advisor ? `advisor ${d.advisor.configured}${d.advisor.calls ? ` · ${d.advisor.calls}${d.advisor.streamTruncated ? '+' : ''} call(s)` : d.advisor.streamTruncated ? ' · stream cut' : ''}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  // A --premise run must not leave the reader guessing whether the clause was appended (claude#f3) —
  // an absent `simplify` otherwise conflates flag-off / no-cluster / cluster-the-gate-declined.
  if (premiseActive) log(`premise pass: ${premiseCluster.length} cluster(s) — advisory clause appended`);
  log('Gate: grounding findings against the pinned diff hunks — verdict tags…');
  // THE SHADOW GATE — spawned CONCURRENTLY with the primary on the IDENTICAL prompt (property 3),
  // settled inside finalize so wall time is max(primary, shadow), not their sum, and so the CLI
  // never exits with the challenger's artifact half-written. The .then normalizes a throw into
  // data — nothing from the shadow can reject past finalize.
  if (opts.shadow) {
    if (packetFail) {
      // Nothing can be grounded for ANY judge — spending the challenger's seat here would
      // buy an all-noise artifact. Skip loudly; settleShadow writes the stub.
      shadowSkipReason = 'pinned packet unusable — skipped (nothing can be grounded, for either judge)';
    } else {
      const sh = opts.shadow;
      log(
        `  · shadow gate (${sh.config.id} · ${sh.config.model} @ ${sh.config.effort}) judging the same findings — audit-only, never authoritative…`
      );
      shadowStartedAt = Date.now();
      shadowAttempt = sh
        .run(prompt, sh.config, {
          timeoutMs: opts.timeoutMs,
          ...(opts.worktree ? { worktree: opts.worktree } : {}),
        })
        .then(
          (r) => r,
          (e: Error) => ({ threw: e })
        );
    }
  }
  const spawn = async (): Promise<VoiceRunResult | { threw: Error }> => {
    try {
      return await opts.run(prompt, opts.config, {
        timeoutMs: opts.timeoutMs,
        ...(opts.worktree ? { worktree: opts.worktree } : {}),
      });
    } catch (e) {
      return { threw: e as Error };
    }
  };
  const gateStartedAt = Date.now();
  let attempt = await spawn();
  // The first attempt's named cause, kept because the SECOND can be the less informative of the
  // two: a bare empty reply after a named 529 would otherwise erase the 529 — the exact
  // information loss the rest of this change exists to stop.
  let firstEmptyWhy: string | null = null;
  // ONE re-spawn on a seat that came back empty without timing out. Losing the gate costs the
  // whole run — every reviewer's findings drop to unverified, and the operator is left grounding
  // them by hand — while a second gate costs one seat. Evidence that this is worth paying: the
  // 2026-08-19 incident's gate returned nothing after 13 minutes, and a `regate` over the
  // byte-identical packet with the same model landed 4 agree / 2 partial / 0 unverified.
  // Deliberately NOT retried: a spawn that threw (no seat ever existed — a different fault), a
  // timeout (it was working and too slow; a re-spawn just spends the budget twice), and an
  // operator usage limit (the window is closed until its reset time, so a retry burns nothing but
  // wall clock).
  if (
    !('threw' in attempt) &&
    !attempt.raw &&
    !attempt.timedOut &&
    !isUsageLimitFailure(attempt.failWhy)
  ) {
    firstEmptyWhy = attempt.failWhy ?? 'gate produced no output';
    log(`  · gate returned nothing (${firstEmptyWhy}) — re-spawning once before falling back`);
    const second = await spawn();
    // A throw on the RETRY keeps the first attempt's named failure: it is the more informative of
    // the two, and reporting the retry's spawn error would bury why the gate was retried at all.
    if (!('threw' in second)) attempt = second;
  }
  if ('threw' in attempt) {
    // The spawn itself threw — no seat ever existed, so it read nothing (gateSpawned: false).
    return bail(
      `  · gate failed (${attempt.threw.message}) — deterministic fallback + all unverified`,
      attempt.threw.message,
      'gate-failed',
      false
    );
  }
  const res: VoiceRunResult = attempt;
  const gateDiagnostics = persistGateTrail('gate', res, gateStartedAt, advisorStateOf(opts.config));
  if (gateDiagnostics) log(`  · gate seat: ${describeGate(gateDiagnostics)}`);
  if (!res.raw || res.timedOut) {
    // The RUNNER already named the cause — a persistent transient API error, an operator usage
    // limit, an error result, a wedged seat reclaimed by the liveness watchdog. Collapsing all of
    // those into "produced no output" (what this said until 2026-08-19) leaves the operator with a
    // dead run and no way to tell a retryable 529 from a wedged seat, and the reply is not
    // persisted anywhere either. Prefer failWhy, and carry the stderr tail into the log + the
    // synthesis error so the trail keeps the evidence. Same precedent as probe-gate.
    const last = res.failWhy ?? (res.timedOut ? 'gate timed out' : 'gate produced no output');
    // Both attempts down: report both causes, since they can differ and the earlier one is often
    // the specific one.
    const why =
      firstEmptyWhy && firstEmptyWhy !== last ? `${last} (first attempt: ${firstEmptyWhy})` : last;
    const tail = res.stderrTail?.trim();
    return bail(
      `  · ${why} — deterministic fallback + all unverified${tail ? ` [${tail.slice(0, 200)}]` : ''}`,
      tail ? `${why} — ${tail.slice(0, 200)}` : why,
      'gate-failed',
      true
    );
  }

  // The gate's reply is the only record of how it reasoned about every finding, and a run whose
  // verdicts look wrong is un-diagnosable without it. Persist BEFORE parsing so an unparseable
  // envelope — the case that most needs reading — is kept too. Best-effort: losing the transcript
  // must never cost the verdicts it describes.
  try {
    writeTrailFile(opts.baseDir, opts.runId, 'gate.raw.md', res.raw);
  } catch {
    /* best-effort — the verdicts below do not depend on the transcript landing */
  }

  const parsed = parseGateEnvelope(res.raw);
  if ('failure' in parsed) {
    return bail(
      `  · gate envelope not usable (${parsed.failure}) — deterministic fallback + all unverified`,
      parsed.failure,
      parsed.failure,
      true,
      res.raw
    );
  }

  // Prose synthesis (agreements/disagreements/bottomLine) survives even a packet-fail — only
  // the grounded VERDICTS are killed there. Reconcile the prose against the real reviews (the
  // unchanged corroboration guard) so the gate can't fabricate confident consensus.
  const { synthesis, demoted } = reconcileSynthesis(
    {
      agreements: parsed.agreements,
      bottomLine: parsed.bottomLine,
      // The synthesis credits the seat that actually judged — 'claude' for the anthropic gate,
      // 'codex' when the vendor axis put sol in the seat. Never a hardcode now that both exist.
      by: opts.config.id,
      degraded: false,
      disagreements: parsed.disagreements,
      ok: true,
      raw: res.raw,
      // The premise pass's advisory line is surfaced ONLY when the clause ACTUALLY fired this run
      // (--premise on AND a cluster detected) — not on opts.premise alone (codex#f2), and never on a
      // field a model volunteered when no clause was shown. A flag-off / no-cluster run drops it,
      // keeping the output byte-identical (done-criterion 7).
      ...(premiseActive && parsed.simplify ? { simplify: parsed.simplify } : {}),
      summary: '',
    },
    // Corroborate against the SAME completed (ok) reviewers the verdict half tags — reconcile
    // self-filters ok, so this is behavior-identical, but keeps the "only completed reviewers"
    // property uniform across the prose and verdict halves.
    healthy
  );
  // Surface the anti-fabrication guard firing: an "agreement" no ≥2 real voices corroborate is
  // demoted to look-closer. Silent demotion would hide a caught fabricated-consensus attempt.
  if (demoted > 0) {
    log(`  · synthesis: ${demoted} unverifiable "agreement(s)" demoted to look-closer (not corroborated by ≥2 real voices)`);
  }
  return finalize(synthesis, packetFail ? { failure: 'packet-fail' } : parsed, true);
}
