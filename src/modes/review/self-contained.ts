// The SELF-CONTAINED review layer: after the cross-vendor CORE (codex+grok) reviews the
// pinned packet, add a THIRD blind peer reviewer — a COLD headless `claude -p` (Opus) —
// on the SAME packet, then a separate `claude -p` GATE pass that reads all three
// reviewers' persisted trail files and emits AGREE(confident)/DISAGREE(look-closer) · a
// grounded per-finding verdict (agree/partial/false/unverified) · bottom-line. DEFAULT-ON
// (opt out with `--no-claude`), so the
// bare `ensemble-ai review <pr|branch|url>` runs from ANY terminal with no Claude session.
//
// REVIEW-ONLY: this layer never edits code. Its ONLY writes are to the (fenced, 0600)
// trail dir — the per-reviewer review files + the synthesis json — via the hardened
// writeTrailFile. The Opus reviewer/synthesizer spawn is best-effort read-only (see
// ./claude), accepted by design (the user runs it on their own diffs).

import fs from 'node:fs';

import { advisorStateOf } from '../../core/claude-stream';
import { readReviewsForRun, writeTrailFile } from '../../core/artifacts';
import { evidenceRef, parseFindings } from '../../core/findings';
import { scrubControl as scrub } from '../../core/sanitize';
import type { ReviewFinding, StoredReview } from '../../core/types';
import {
  CORE_REVIEWER_IDS,
  isCoreReviewerId,
  isReviewerId,
  REVIEWER_IDS,
  type ReviewerId,
} from '../../core/types';
import type { RunReviewOpts } from '../../reviewers/codex';
import type { ResolvedVoiceConfig, VoiceConfig } from '../brainstorm/types';
import type { VoiceRunResult } from '../brainstorm/voices';

import { resolveCiEvidence } from './ci-evidence';
import { claudeWorktreePromptSuffix, runClaudeReviewVoice } from './claude';
import { advisorViolationLine, seatDiagnostics } from './seat-run';
import { describeUsage } from './seat-usage';
import type { SeatDiagnostics } from '../../core/types';
import { renderCodeReviewSeatPrompt } from './code-review-seat';
import type { FollowUp } from './follow-up';
import {
  type GateRunner,
  type GateVerdictRecord,
  type SettlementRecord,
  type ShadowGateSeat,
  renderGateVerdicts,
  runGate,
  type GateBaseFacts,
} from './gate';
import { renderSettlements, runSettler, selectSettleTargets, type SettlerRunner } from './settler';
import {
  HOLISTIC_SEAT_ID,
  type HolisticPlan,
  resolveHolisticPlan,
  runHolisticLens,
} from './holistic';
import { worktreeReader, conventionsAwareReader } from './holistic-gate';
import { INTEGRATION_SEAT_ID, renderIntegrationPrompt } from './integration';
import type { PrConversation } from './pr-conversation';
import { capProductFinding, PRODUCT_SEAT_ID, type ProductChange, renderProductPrompt } from './product';
import { indexProductDocs, PRODUCT_DOCS_TRAIL_FILE } from './product-docs';
import { type HistoryPacket, historyPacketHasData } from './history-packet';
import type { ReviewProfile } from './profile';
import { type ReviewSynthesis, type VoiceReview } from './synthesis';
import { reviewJsonFromTrail } from './trail-io';

// ── Roster resolution (registry-driven; `--reviewers` subsets, `--no-claude` opts out) ──

export type RosterResolution =
  | { claude: boolean; core: ReviewerId[] }
  | { error: string };

// Resolve which reviewers run. The Opus (claude) reviewer + synthesis are DEFAULT-ON;
// `--no-claude` forces them off. `--reviewers` subsets the roster — `claude` IS a valid id
// (it is default-on now). Fails CLOSED on an unknown id (a typo must never silently narrow
// the policy).
//
// `claude` is now ALSO a registry ReviewerId (the dashboard-style consumers run it through
// REVIEW_ADAPTERS), but in THIS pipeline it stays the layer: the core filter is
// CORE_REVIEWER_IDS, never REVIEWER_IDS, so a `--reviewers codex,claude` request can never
// run claude twice (once as core, once as the layer) or let it mint a same-vendor receipt.
//
// CLAUDE-ONLY (`--reviewers claude`, since 2026-10-02): an empty core is a valid roster. The
// cross-vendor seats are second opinions; the Opus reviewer, the holistic lens and the gate are
// a complete review on their own — exactly the run that already stands when every optional
// core seat dies (incident 2026-09-28). What a claude-only run does NOT get is the content-tied
// receipt: codex/grok mint it, so buildDiffReceipt refuses an empty core (receipt.ts). The only
// refusal left is a roster on which NOTHING would run (`--reviewers claude --no-claude`).
export function resolveReviewRoster(
  requested: string[] | undefined,
  noClaude: boolean
): RosterResolution {
  if (requested === undefined) {
    return { claude: !noClaude, core: [...CORE_REVIEWER_IDS] };
  }
  const ids = [...new Set(requested.map((s) => s.trim()).filter(Boolean))];
  const unknown = ids.filter((id) => !isReviewerId(id));
  if (unknown.length > 0) {
    return {
      error: `unknown reviewer id(s): ${unknown.join(', ')} (known: ${REVIEWER_IDS.join(', ')})`,
    };
  }
  const core = ids.filter(isCoreReviewerId);
  const claude = ids.includes('claude') && !noClaude;
  if (core.length === 0 && !claude) {
    return {
      error: noClaude
        ? 'nothing would run — the roster names only claude and --no-claude turns it off'
        : 'select at least one reviewer (codex, grok, or claude for a claude-only review)',
    };
  }
  return { claude, core };
}

// ── Voice-review adaptation + trail persistence ─────────────────────────────────────

// Reduce a persisted core review (codex/grok) to what the synthesizer needs.
export function storedToVoiceReview(r: StoredReview): VoiceReview {
  return {
    findings: r.findings,
    ok: r.terminalState === 'reviewed',
    summary: r.summary,
    voiceId: r.reviewerId ?? r.reviewer.vendor,
  };
}

// Render ONE reviewer's review as human-readable markdown for the trail (`review.<id>.md`).
// Untrusted text (a crafted diff could induce it) is left as-is inside a fenced doc — the
// terminal renderer scrubs; the file is an artifact, not printed raw.
export function renderReviewMarkdown(v: VoiceReview): string {
  const lines: string[] = [`# review — ${v.voiceId}`, ''];
  lines.push(v.ok ? '_status: reviewed_' : '_status: failed_', '');
  lines.push('## summary', '', v.summary || '(none)', '');
  lines.push('## findings', '');
  if (v.findings.length === 0) {
    lines.push('(no findings)');
  } else {
    for (const f of v.findings) {
      const where = evidenceRef(f.evidence.file, f.evidence.line);
      lines.push(`### [${f.severity}/${f.confidence}] ${f.title}`);
      lines.push(`- where: ${where}`);
      lines.push(`- ${f.body}`, '');
    }
  }
  return `${lines.join('\n')}\n`;
}

// Persist ONE Anthropic seat's review to the trail with parity to codex/grok's persistReview
// artifacts — findings.<id>.json + <id>-review.raw.md + review.<id>.json (a VoiceReview so it
// round-trips) — so the gate can READ every reviewer from disk. Neither `claude` nor the holistic
// lens is a core ReviewerId (they mint no receipt), so this is a dedicated writer rather than
// persistReview.
export function persistSeatReview(
  baseDir: string,
  runId: string,
  seatId: string,
  review: VoiceReview,
  raw: string | null,
  // The seat's bounded progress stream, when its runner kept one — `<seat>-stream.jsonl`, the
  // same file the core seats leave, so the read-depth telemetry has one source for every seat.
  stream?: string | null
): void {
  writeTrailFile(baseDir, runId, `findings.${seatId}.json`, JSON.stringify(review.findings, null, 2));
  if (raw !== null) writeTrailFile(baseDir, runId, `${seatId}-review.raw.md`, raw);
  if (typeof stream === 'string' && stream) writeTrailFile(baseDir, runId, `${seatId}-stream.jsonl`, stream);
  writeTrailFile(baseDir, runId, `review.${seatId}.json`, JSON.stringify(review, null, 2));
}

// An Anthropic seat's review with the advisor its RESOLVED config stated — attached before the
// persist so the in-memory review and review.<seat>.json are one shape. Absent stays absent (the
// seat inherited the operator's settings), so the trail tells "off" from inherit.
export function withSeatAdvisor(review: VoiceReview, config: ResolvedVoiceConfig): VoiceReview {
  return config.advisor === undefined ? review : { ...review, advisor: config.advisor };
}

// Load every reviewer's review BACK from the trail files (codex/grok via readReviewsForRun,
// claude via review.claude.json) → the VoiceReview set the synthesis operates over. This is
// what makes "the synthesis reads the three review files" literally true (not an in-memory
// hand-off). Missing files simply drop out.
export function loadVoiceReviewsFromTrail(
  baseDir: string,
  runId: string
): VoiceReview[] {
  const out = readReviewsForRun(baseDir, runId).map(storedToVoiceReview);
  const claude = reviewJsonFromTrail(baseDir, runId, 'review.claude.json');
  if (claude) out.push(claude);
  // The integration seat (a review in parts) sits after the reviewers and before the lens.
  const integration = reviewJsonFromTrail(baseDir, runId, `review.${INTEGRATION_SEAT_ID}.json`);
  if (integration) out.push(integration);
  // The product seat (the docs vs the change) beside it — absent unless the run handed docs over.
  const product = reviewJsonFromTrail(baseDir, runId, `review.${PRODUCT_SEAT_ID}.json`);
  if (product) out.push(product);
  // The lens is LAST so its findingIds sort after the reviewers' in the gate prompt. Absent
  // whenever the lens did not run (the default) — no file, no voice, no findings.
  const holistic = reviewJsonFromTrail(baseDir, runId, `review.${HOLISTIC_SEAT_ID}.json`);
  if (holistic) out.push(holistic);
  return out;
}

export type ClaudeRunner = (
  prompt: string,
  config: VoiceConfig,
  opts?: RunReviewOpts
) => Promise<VoiceRunResult>;

// ── The cold Opus reviewer ──────────────────────────────────────────────────────────

// Anthropic-seat watchdogs for a WORKTREE (full-context) run. A watchdog exists to reclaim
// a WEDGED seat — a hung spawn would silently eat the whole fire slot — never to police
// honest work: run 2026-07-23-17-00-50 proved an undersized one IS the failure (the
// producer died at the shared 12-min diff-packet default with zero output while every
// other seat finished; a full cross-vendor pass legitimately runs toward an hour on a
// real repo). A second undersizing proved the same lesson at 40 min: run
// 2026-08-07-12-42-06 had the opus@max producer working a large Go
// repo past 40:00 — the watchdog converted ~40 minutes of nearly-done review into zero
// output, the exact waste it exists to prevent. Since 2026-08-07 the WEDGE-RECLAIM job
// belongs to the LIVENESS watchdog (CLAUDE_INACTIVITY_TIMEOUT_MS: the stream-json seat
// heartbeats every few seconds; ten silent minutes = wedged), so these absolute values
// are pure RUNAWAY BACKSTOPS — sized far past every observed honest run (operator has
// seen 75–85 min seats on other repos), because killing honest work loses everything
// already paid for. Producer: whole-project cold review → 180 min. GATE: load scales
// with findings × diff (a 21-finding gate outgrew 15 min on run 2026-07-24-00-36-03,
// every verdict fail-closed) → 120 min. Holistic: one focused pass (observed 3–8 min)
// → 30 min. Packet-mode seats keep the shared REVIEW_TIMEOUT_MS; the WORKTREE core seats
// get their own for the same reason — codex 60 min behind its `--json` liveness watchdog
// (CORE_WORKTREE_REVIEW_TIMEOUT_MS), grok 30 min with no liveness signal to lean on
// (GROK_WORKTREE_REVIEW_TIMEOUT_MS). Consumers cap the whole fire OUTSIDE these (hugin:
// 420 min — the core seats run BEFORE the producer, so worst case is core 60 + producer
// 180 + holistic 30 + gate 120 + synthesis ≈ 390, reached only if every seat stays
// honestly busy to its backstop).
export const CLAUDE_WORKTREE_REVIEW_TIMEOUT_MS = 10_800_000; // 180 min runaway backstop
export const HOLISTIC_WORKTREE_TIMEOUT_MS = 1_800_000; // 30 min runaway backstop
export const GATE_WORKTREE_TIMEOUT_MS = 7_200_000; // 120 min runaway backstop
// How many parts the Claude producer reads at once on a review in parts (see runClaudeProducer).
export const PRODUCER_PART_CONCURRENCY = 3;

// ── The pinned producer prompt (2026-11-03) ───────────────────────────────────────────
//
// What the Claude producer is SENT, on disk beside its reply — `prompt.claude.md` (one part) or
// `prompt.claude.c<k>.md` (a review in parts) — plus a sidecar naming the render-time facts a later
// re-run must re-derive (the worktree dir the prompt names, the conventions file inside it, whether a
// history packet was present). The core seats always had `prompt.<seat>.md`; the producer rendered
// its prompt on the fly and kept nothing, so a reply that did not parse could only be re-read, never
// re-run (reparse-seat.ts). Best-effort: a trail that cannot take these costs the retry, not the review.
export const PRODUCER_PROMPT_SIDECAR = 'prompt.claude.json';
export const CONVENTIONS_TRAIL_COPY = 'conventions.in-tree.md';
export function producerPromptFile(partIndex?: number): string {
  return partIndex === undefined ? 'prompt.claude.md' : `prompt.claude.c${partIndex}.md`;
}
export interface ProducerPromptSidecar {
  schemaVersion: 1;
  // The worktree the prompt names (its absolute path appears in the prompt text) — null for a
  // packet-mode prompt, which names no tree and re-sends byte-identical.
  worktree: string | null;
  headSha: string;
  baseSha: string | null;
  // The engine-written conventions file the prompt points the seat at (inside the worktree), when
  // the run handed the conventions over as a file. Its bytes are kept as CONVENTIONS_TRAIL_COPY.
  conventionsPath: string | null;
  // Whether the seat's cwd carried a history packet (the prompt's history clause is rendered iff).
  history: boolean;
  parts: number;
  // The follow-up run's earlier head (./follow-up). Absent ⇒ the prompts cover the whole PR.
  sinceSha?: string;
}
export function persistProducerPrompts(
  baseDir: string,
  runId: string,
  sidecar: ProducerPromptSidecar,
  prompts: readonly { index?: number; prompt: string }[],
  log: (m: string) => void
): void {
  try {
    for (const p of prompts) writeTrailFile(baseDir, runId, producerPromptFile(p.index), p.prompt);
    writeTrailFile(baseDir, runId, PRODUCER_PROMPT_SIDECAR, JSON.stringify(sidecar, null, 2));
    if (sidecar.conventionsPath) {
      // The seat's conventions step names a file inside a worktree the run reaps: keep its bytes so
      // a re-run can write the same file into a fresh tree.
      writeTrailFile(baseDir, runId, CONVENTIONS_TRAIL_COPY, fs.readFileSync(sidecar.conventionsPath, 'utf8'));
    }
  } catch (e) {
    log(`  · claude: the pinned producer prompt could not be written (${(e as Error).message}) — this seat cannot be re-run from the trail`);
  }
}

export async function runClaudeReviewer(
  reviewPrompt: string,
  config: VoiceConfig,
  run: ClaudeRunner,
  timeoutMs: number | undefined,
  log: (m: string) => void,
  // The worktree, when this run has one — the spawn cwd is what makes this a worktree seat (its
  // file/git tools reach the project there). Absent ⇒ the throwaway tmpdir, as before.
  worktree?: string,
  // The history packet seeded into this seat's cwd, when one was built (./history-packet).
  historyPacket?: HistoryPacket,
  // The conventions were handed over as a file this run, at this path — record how far this seat read into it.
  conventionsFile?: string
): Promise<{ review: VoiceReview; raw: string | null; spawned: boolean; stream: string | null }> {
  let res: VoiceRunResult;
  const startedAt = Date.now();
  try {
    res = await run(reviewPrompt, config, {
      timeoutMs,
      ...(historyPacket ? { historyPacket: historyPacket.files } : {}),
      ...(worktree ? { worktree } : {}),
    });
  } catch (e) {
    // The spawn itself threw (claude is not installed, or the fence refused an unfenceable read
    // root) — no seat ever existed, so it read NOTHING. `spawned: false` is what stops the run's
    // realized evidence from attesting that this seat read the worktree. Same rule as the gate's
    // `gateSpawned`: a seat that RAN and then timed out or replied unusably DID open the tree.
    log(`  · claude: failed to run — ${(e as Error).message}`);
    return {
      raw: null,
      review: { findings: [], ok: false, summary: `claude did not run: ${(e as Error).message}`, voiceId: 'claude' },
      spawned: false,
      stream: null,
    };
  }
  // The seat's run facts — the same record the core seats keep — so review.claude.json says how
  // long the read took and how deep it went, not only what it found.
  const diagnostics = seatDiagnostics(res, { endedAt: Date.now(), startedAt }, { advisor: advisorStateOf(config), conventionsFile });
  const advisorLine = advisorViolationLine('claude', diagnostics);
  if (advisorLine) log(advisorLine);
  const stream = res.stream ?? null;
  if (!res.raw || res.timedOut) {
    const why = res.failWhy ?? (res.timedOut ? 'timed out' : 'produced no output');
    log(`  · claude: ${why}`);
    return { raw: res.raw ?? null, review: { diagnostics, findings: [], ok: false, summary: `claude ${why}`, voiceId: 'claude' }, spawned: true, stream };
  }
  const parsed = parseFindings(res.raw);
  if (parsed.parseError) {
    // A parse failure is the reviewer FAILING, never a clean review — surface it as such.
    // Lead the summary with the parse error so a voice that emitted an unparseable reply
    // (or a bare prose reply that yielded a summary but no findings array) is reported
    // failed, not dressed up with the model's own summary text that would mask the failure.
    log(`  · claude: ${parsed.parseError}`);
    const detail = parsed.summary ? `; model said: ${parsed.summary}` : '';
    return {
      raw: res.raw,
      review: { diagnostics, findings: [], ok: false, summary: `output not parseable (${parsed.parseError})${detail}`, voiceId: 'claude' },
      spawned: true,
      stream,
    };
  }
  log(`  · claude: reviewed — ${parsed.findings.length} finding(s) · ${describeRun(diagnostics)}`);
  return { raw: res.raw, review: { diagnostics, findings: parsed.findings, ok: true, summary: parsed.summary, voiceId: 'claude' }, spawned: true, stream };
}

/** `4 min · 9,120 out · 331,320 in (83% cached) · 31 tool calls` — one spelling for the log. */
export function describeRun(d: SeatDiagnostics): string {
  const mins = Math.max(1, Math.round(d.elapsedMs / 60_000));
  const c = d.conventions;
  const conv =
    c?.state === 'read' ? ` · conventions read (${c.docsRead.length} doc${c.docsRead.length === 1 ? '' : 's'})`
    : c?.state === 'index-only' ? ' · ⚠ conventions INDEX ONLY'
    : c?.state === 'unread' ? ' · ⚠ conventions NOT read'
    : '';
  return `${mins} min · ${describeUsage(d.usage ?? {})}${conv}`;
}

// ── The whole layer: Opus reviewer + per-reviewer files + the gate ────────────────────

// One review part as the producer is handed it — the shape `modes/review` returns as
// `ReviewModeResult.parts` (kept structurally here so this layer never imports the mode).
export interface ProducerPart {
  diff: string;
  index: number;
  label: string;
  prompt: string;
  scope?: string;
}

export interface ClaudeLayerOptions {
  baseDir: string;
  // The base SHA the PR diverged from. With a worktree it turns the `claude` seat into THE ONE
  // CLAUDE PRODUCER (spec §3): the built-in `/code-review` methodology over the whole project,
  // told the exact range under review. Absent ⇒ the seat reviews the pinned packet prompt (it
  // still reads the tree, it is just not told the range).
  baseSha?: string | null;
  // The run's rendered CI evidence (modes/review/ci-evidence.ts), when the engine gathered any. It
  // reaches the PACKET seats through the packet prompt; the WORKTREE producer renders its own
  // prompt instead, so it needs the text handed to it directly or it alone reviews blind to the
  // head's own check output. Omitted ⇒ no section (nothing else in the layer reads it).
  // MUTUALLY EXCLUSIVE with `ciEvidenceUnavailable` — evidence, or the reason there is none; both
  // supplied ⇒ UNAVAILABLE, by the shared `resolveCiEvidence` rule (./ci-evidence).
  ciEvidence?: string;
  // The reason a fetch was ATTEMPTED and FAILED, for the same producer: silence would read to it
  // as a PR with no checks, so the failure is rendered as its own loud note instead.
  ciEvidenceUnavailable?: string;
  claudeConfig: ResolvedVoiceConfig;
  // The run's gathered conventions files (repo-relative). The ONLY docs a holistic finding may
  // cite to lift its MED severity cap — and the gate re-reads the citation out of the tree anyway.
  conventionPaths?: readonly string[];
  // THE HOLISTIC LENS (spec §4) — DEFAULT OFF. Omit it and nothing changes: no seat is spawned, no
  // finding enters the gate, no clause enters the gate prompt, the records are the same objects.
  // Its PRESENCE is the request; present without `worktree` is a LOUD skip (holisticSkipped),
  // never a packet-evidence run. `config` is the resolved lens seat, owed whenever `worktree` is
  // passed too: a caller resolves the seat only for a run that can spawn it, so a typo in an
  // unspawnable lens's advisor never refuses the run.
  holistic?: { baseSha: string | null; config?: ResolvedVoiceConfig };
  // The GATE (synthesis) seat — its own model/effort, independent of the `claude` REVIEWER above
  // ("reviewer = Opus @ high, gate = Fable @ max"). Always a `claude -p` spawn (only model/effort
  // differ). Omitted ⇒ inherits `claudeConfig` (the pre-Phase-3 behavior — one seat for both).
  gateConfig?: ResolvedVoiceConfig;
  // The opt-in PREMISE PASS (spec 2026-09-09-review-premise-pass §4, --premise) — DEFAULT OFF. When
  // on AND the gate's findings cluster on one region, the gate's synthesis gains ONE advisory
  // `simplify` line (rendered by renderClaudeLayer). Off ⇒ the gate prompt + synthesis output are
  // byte-identical to today (done-criterion 7).
  premise?: boolean;
  // The SHADOW gate (audit-only, gate.ts ShadowGateSeat) — a cross-vendor judge over the identical
  // gate prompt, for champion/challenger measurement. Omitted ⇒ nothing changes.
  shadowGate?: ShadowGateSeat;
  // The PRIMARY gate's runner when the resolved gate vendor is not anthropic (the sol-gate
  // promotion). Omitted ⇒ the layer's own claude runner — the pre-vendor behavior, unchanged.
  // Bound in CODE by the caller from the resolved vendor; never from config.
  gateRun?: GateRunner;
  // The codex+grok reviews already produced + persisted by runReviewMode (the core).
  coreReviews: StoredReview[];
  // THE HISTORY PACKET (./history-packet), when this run built one: `git log` + `git blame` for the
  // changed files, seeded into each PRODUCER seat's cwd as read-only data. It goes to the `claude`
  // producer and the lens, and DELIBERATELY NOT to the gate: the gate's authority is grounded in the
  // pinned packet hunks and nothing else (gate-hunks.ts), so handing it a second body of evidence it
  // has no grounding rule for would widen what a verdict may rest on. History informs a FINDING;
  // it does not adjudicate one.
  //
  // A SHALLOW clone yields a packet of `bytes: 0` — its README alone, explaining why there is no
  // history here. The files are still seeded (an honest note beats an absent one), but the prompt
  // clause is NOT rendered: a prompt must never point a seat at evidence it cannot open.
  historyPacket?: HistoryPacket;
  // The conventions file in the worktree (modes/review CONVENTIONS_IN_TREE_*), when the run handed
  // the gathered rules over by path — the producer and the lens prompts point at it.
  conventionsPath?: string;
  // The author's stated intent — the PR title + body (cli.ts fetchPrDirective). Reaches the
  // producer, the lens, the integration seat AND the gate (2026-10-14: none of them had it; only
  // the packet seats did). Omitted ⇒ no section anywhere.
  directive?: string;
  // What people and bots already wrote on the PR (cli.ts fetchConversation). Reaches the GATE and
  // nobody else. Absent (opted out, not a PR, a failed fetch) ⇒ no clause, byte-identical prompt.
  conversation?: PrConversation;
  // Set on a follow-up run (./follow-up): the producer's prompt gets the clause. The gate reads the
  // range off the pinned packet instead. Absent ⇒ byte-identical prompts.
  followUp?: FollowUp;
  // STATED INTENT beyond the PR body (cli.ts --intent): tracker/spec text, host-resolved. Same
  // reach as `directive`. Absent ⇒ no section anywhere.
  intent?: string;
  // The pinned reviewer-visible diff. Under the capability fence the Anthropic seats have no shell,
  // so the engine hands them the change instead of letting them run `git diff` (see ./claude).
  // Absent ⇒ the seats fall back to the packet prompt, which already embeds the diff. On a review
  // in PARTS this is the union; the producer then reviews `parts` one by one instead.
  pinnedDiff?: string;
  // The review PARTS (modes/review/chunks.ts) as the core seats were handed them. More than one ⇒
  // the Claude producer reviews each part in turn (the same packet the core saw for that part)
  // and the parts are MERGED into one `claude` review, exactly as a core seat's parts are.
  // Absent or one ⇒ the single-pass producer, byte-identical to before parts existed.
  parts?: ProducerPart[];
  // The LENS handoff on a review in parts: as much of the union as one packet holds + the scope
  // listing naming every other changed file. Absent ⇒ the lens is handed `pinnedDiff` whole.
  lensHandoff?: { diff: string; scope: string };
  // A producer stage the caller already STARTED (runClaudeProducer) from runReviewMode's
  // onPacketsReady hook, so it ran alongside the core seats. Present ⇒ the layer awaits it and
  // never spawns the producer itself. Absent ⇒ the layer runs the producer here, as before.
  producer?: Promise<ClaudeProducerOutcome>;
  // The lens stage, likewise pre-started (runHolisticStage). Absent ⇒ run here, as before.
  lens?: Promise<HolisticStageOutcome>;
  // The INTEGRATION seat (./integration), pre-started by the caller on a review in parts. The
  // layer only awaits it (it never starts it: the seat needs the skeleton, which is the caller's)
  // so its review is on disk before the gate reads the voices.
  integration?: Promise<IntegrationStageOutcome>;
  // The PRODUCT seat (./product), pre-started by the caller when the run handed product docs over.
  // Awaited like the integration seat, so its review is on disk before the gate reads the voices.
  product?: Promise<ProductStageOutcome>;
  // The whole-change skeleton (skeleton.ts) for the lens on a review in parts.
  skeleton?: string;
  // The head SHA the reviewers saw — the gate reads the pinned packet keyed by it, and a
  // mismatch fails the packet closed (all verdicts unverified).
  expectedHeadSha: string;
  // Whether the Opus voice runs as a third reviewer (roster.claude).
  includeClaudeReviewer: boolean;
  log?: (m: string) => void;
  // The review PROFILE this run was invoked under. `code` (default) lets the worktree producer take
  // the `/code-review` skill; `security` keeps its own security-auditor prompt (see producerPrompt).
  profile?: ReviewProfile;
  // The exact packet prompt the core reviewers saw — the Opus reviewer sees it too.
  reviewPrompt: string;
  runId: string;
  // Injectable claude runner (default: the real headless `claude -p` voice).
  run?: ClaudeRunner;
  // THE EXECUTION SETTLER (settler.ts) — DEFAULT ON (`settle: false` opts out). It fires only when
  // the gate left at least one finding to settle (tagged `execution-decidable:`, or resting on a
  // package's code) AND this run has a worktree to execute in; one with no worktree is a LOUD skip. Settlements are advisory
  // receipts — they never change verdicts, posting, or the exit gate.
  settle?: boolean;
  // verify-by-run (trail v7): also settle CONFIRMED findings the gate marked `verify: run` — runtime
  // defects it confirmed by reading only, turned into executed receipts. Cost knob, default off.
  verifyConfirmed?: boolean;
  // The settler seat's model/effort. Omitted ⇒ inherits `claudeConfig` (the producer seat).
  settlerConfig?: VoiceConfig;
  // Injectable settler runner (default: the real headless unfenced spawn in the worktree).
  settlerRun?: SettlerRunner;
  timeoutMs?: number;
  // The detached read-only worktree of the PR head, when this run HAS worktree evidence. Its
  // presence makes the GATE worktree-fed (spec §5: "the gate reads the same worktree") and is the
  // precondition for the lens. Absent ⇒ every seat and the gate stay on the packet, as before.
  worktree?: string;
  // Base drift (gate trail v12): the base sha/ref/tip the worktree session resolved — handed to the
  // gate so a pre-existing finding can say whether the base already changed its file.
  base?: GateBaseFacts;
}

export interface ClaudeLayerResult {
  // The cold Opus review (null when claude is not in the roster).
  claudeReview: VoiceReview | null;
  // The producer's outcome PER PART on a review in parts (chunks.ts) — what the chunk trail and
  // the coverage overview record for the claude seat on each part. Absent on a single-part review.
  claudeParts?: { diagnostics?: SeatDiagnostics; findings: number; index: number; ok: boolean; summary: string }[];
  // Whether the claude PRODUCER seat actually spawned (see GateRunResult.gateSpawned, which this
  // mirrors). Its REALIZED evidence is derived from this: a producer whose spawn threw — claude is
  // not installed, or the capability fence refused an unfenceable read root — read NOTHING, and must
  // not be attested as having read the worktree in the posted footer or the evidence manifest.
  // OPTIONAL because this interface is a consumer contract (the dashboard renders it) — an absent
  // value reads as NOT spawned, the weaker, fail-closed claim.
  claudeSpawned?: boolean;
  // Whether the gate SEAT actually spawned (see GateRunResult.gateSpawned). The `gate` seat's
  // REALIZED evidence is derived from this: a gate that never ran read nothing, and must not be
  // attested as having read the worktree. OPTIONAL because this interface is a consumer contract
  // (the dashboard renders it) — an absent value reads as NOT spawned, the weaker, fail-closed
  // claim.
  gateSpawned?: boolean;
  // Whether the durable gate-verdicts.json trail wrote — dismissals are honored (Phase 2)
  // ONLY when true (a trail-write failure means the audit trail was lost → not honored).
  gateTrailWritten: boolean;
  // The host-reconciled grounded verdict for every finding across all three reviewers.
  gateVerdicts: GateVerdictRecord[];
  // The holistic lens's review — null when the lens was off (the default) or skipped. OPTIONAL:
  // this interface is a consumer contract (the dashboard renders it), and the lens is additive.
  holisticReview?: VoiceReview | null;
  // The integration seat's review on a review in parts (./integration). Absent when it did not run.
  integrationReview?: VoiceReview | null;
  // Why the integration seat did not run when it was asked for.
  integrationSkipped?: string | null;
  // The product seat's review (./product). Absent when it did not run.
  productReview?: VoiceReview | null;
  // Why the product seat did not run when docs were handed over for it.
  productSkipped?: string | null;
  // Why the lens did NOT run, when it was requested. Null/absent ⇒ it ran, or was never requested.
  holisticSkipped?: string | null;
  // The model that ACTUALLY ran the claude voice (e.g. `opus`, `sonnet`) — rendered in the
  // stdout block so the output never hardcodes "opus" when a different Claude model is
  // configured. `opus` is the design default (when the voice config leaves the model unset).
  modelLabel: string;
  // The execution settler's receipts — null/absent when the stage did not fire (no tagged
  // findings, opted out, or no worktree). OPTIONAL: consumer contract, additive like the lens.
  settlements?: SettlementRecord[] | null;
  // Why the settler did NOT run when it had targets. Null/absent ⇒ it ran, or had nothing to do.
  settlerSkipped?: string | null;
  // Whether the settler seat's spawn was attempted and returned (mirrors claudeSpawned).
  settlerSpawned?: boolean;
  synthesis: ReviewSynthesis;
}

// The Claude model label for output: the configured model when one is explicitly set, else
// `opus` (the CLI's default for this voice, by design). So a `--model sonnet` run prints
// `sonnet`, never a hardcoded `opus`.
export function claudeModelLabel(config: VoiceConfig): string {
  return config.model && config.model !== 'default' ? config.model : 'opus';
}

// ── The producer stage, startable on its own ──────────────────────────────────────────
//
// The Claude producer depends on the PACKET (parts, pinned diff, scope), never on the core seats'
// replies — so a caller may START it the moment the packet is pinned (runReviewMode's
// onPacketsReady) and hand the promise to runClaudeReviewLayer, which then awaits it instead of
// running it after the core finishes. On a 5-part change that takes a whole seat-phase off the
// critical path: the producer's five parts overlap codex/grok's five instead of following them.

export type ClaudeProducerOptions = Pick<
  ClaudeLayerOptions,
  | 'baseDir'
  | 'baseSha'
  | 'ciEvidence'
  | 'ciEvidenceUnavailable'
  | 'claudeConfig'
  | 'conventionsPath'
  | 'directive'
  | 'followUp'
  | 'intent'
  | 'expectedHeadSha'
  | 'historyPacket'
  | 'includeClaudeReviewer'
  | 'log'
  | 'parts'
  | 'pinnedDiff'
  | 'profile'
  | 'reviewPrompt'
  | 'run'
  | 'runId'
  | 'timeoutMs'
  | 'worktree'
>;

export interface ClaudeProducerOutcome {
  claudeParts?: ClaudeLayerResult['claudeParts'];
  claudeReview: VoiceReview | null;
  claudeSpawned: boolean;
}

export async function runClaudeProducer(opts: ClaudeProducerOptions): Promise<ClaudeProducerOutcome> {
  const log = opts.log ?? (() => {});
  const run: ClaudeRunner = opts.run ?? runClaudeReviewVoice;
  const modelLabel = claudeModelLabel(opts.claudeConfig);
  // THE ONE CLAUDE PRODUCER (spec §3). With worktree evidence the seat runs the built-in
  // `/code-review` methodology over the whole project at `headSha`; without it, the cold peer
  // reviewer on the pinned packet, exactly as before. `--add-dir` — not the cwd — is what grants the
  // whole-project read (the capability fence keeps the cwd neutral), so a worktree with no resolved
  // base SHA still reads the tree.
  //
  // The `/code-review` path additionally needs the pinned diff: the fence removed Bash, so the skill
  // cannot derive the change itself. Without both a base SHA and that diff, the seat keeps the packet
  // prompt (which embeds the diff already) and merely LEARNS about the worktree.
  //
  // ONLY the `code` profile takes the `/code-review` skill. `security --repo` runs this same layer,
  // and that skill hard-codes a structural-quality lens — swapping it in would silently drop the
  // security-auditor objective while still counting the seat as a completed reviewer. A non-code
  // profile therefore keeps its own pinned packet prompt and merely LEARNS about the worktree, so
  // it reads the whole project under the objective it was actually asked for.
  const isCodeProfile = (opts.profile ?? 'code') === 'code';
  // The `history/` clause is rendered iff the packet carries DATA — a prompt must never name
  // evidence the seat cannot open (a shallow clone yields a README and nothing else).
  const hasHistory = historyPacketHasData(opts.historyPacket);
  const ciForProducer = resolveCiEvidence(opts.ciEvidence, opts.ciEvidenceUnavailable);
  // The producer prompt for ONE part: the packet prompt (packet mode), the `/code-review` seat
  // prompt over that part's diff + scope (worktree, code profile), or the packet prompt plus the
  // worktree preamble (worktree, other profiles). A single-part review passes the whole change.
  const producerPromptFor = (part: { diff: string; prompt: string; scope?: string }): string =>
    !opts.worktree
      ? part.prompt
      : isCodeProfile && opts.baseSha && part.diff
        ? renderCodeReviewSeatPrompt({
            baseSha: opts.baseSha,
            // ONE both-fields rule (./ci-evidence), applied HERE too: the layer must hand the
            // producer the same account of the head the packet seats were given, so the arbitration
            // cannot differ between the two hops.
            ...(ciForProducer.kind === 'text' ? { ciEvidence: ciForProducer.text } : {}),
            ...(ciForProducer.kind === 'unavailable'
              ? { ciEvidenceUnavailable: ciForProducer.reason }
              : {}),
            ...(opts.conventionsPath ? { conventionsPath: opts.conventionsPath } : {}),
            ...(opts.directive ? { directive: opts.directive } : {}),
            ...(opts.followUp ? { followUp: opts.followUp } : {}),
            ...(opts.intent ? { intent: opts.intent } : {}),
            diff: part.diff,
            headSha: opts.expectedHeadSha,
            history: hasHistory,
            ...(part.scope ? { scope: part.scope } : {}),
            worktree: opts.worktree,
          })
        : part.prompt +
          claudeWorktreePromptSuffix({
            headSha: opts.expectedHeadSha,
            history: hasHistory,
            worktree: opts.worktree,
          });
  const parts: ProducerPart[] =
    opts.parts && opts.parts.length > 1
      ? opts.parts
      : [{ diff: opts.pinnedDiff ?? '', index: 1, label: '(the change)', prompt: opts.reviewPrompt }];
  const producerTimeout = opts.timeoutMs ?? (opts.worktree ? CLAUDE_WORKTREE_REVIEW_TIMEOUT_MS : undefined);
  // Rendered ONCE per part: the bytes pinned to the trail are the bytes the seat is sent.
  const promptByIndex = new Map(parts.map((p) => [p.index, producerPromptFor(p)] as const));
  const promptOf = (part: ProducerPart): string => promptByIndex.get(part.index) ?? producerPromptFor(part);
  if (opts.includeClaudeReviewer) {
    persistProducerPrompts(
      opts.baseDir,
      opts.runId,
      {
        baseSha: opts.baseSha ?? null,
        conventionsPath: opts.worktree && opts.conventionsPath ? opts.conventionsPath : null,
        headSha: opts.expectedHeadSha,
        history: Boolean(opts.worktree) && hasHistory,
        parts: parts.length,
        schemaVersion: 1,
        ...(opts.followUp ? { sinceSha: opts.followUp.sinceSha } : {}),
        worktree: opts.worktree ?? null,
      },
      parts.map((p) => ({ ...(parts.length > 1 ? { index: p.index } : {}), prompt: promptOf(p) })),
      log
    );
  }

  let claudeReview: VoiceReview | null = null;
  let claudeSpawned = false;
  let claudeParts: ClaudeLayerResult['claudeParts'];
  if (opts.includeClaudeReviewer && parts.length === 1) {
    log(
      opts.worktree
        ? `  · claude (anthropic/${modelLabel}) reviewing the whole project at the PR head (cold single-pass peer)…`
        : `  · claude (anthropic/${modelLabel}) reviewing the diff (cold)…`
    );
    const { review, raw, spawned, stream } = await runClaudeReviewer(
      promptOf(parts[0]),
      opts.claudeConfig,
      run,
      // A worktree producer gets the bigger watchdog UNLESS the caller set one explicitly.
      producerTimeout,
      log,
      opts.worktree,
      opts.historyPacket,
      opts.conventionsPath
    );
    claudeSpawned = spawned;
    claudeReview = withSeatAdvisor(review, opts.claudeConfig);
    try {
      persistSeatReview(opts.baseDir, opts.runId, 'claude', claudeReview, raw, stream);
    } catch (e) {
      const why = (e as Error).message;
      log(`  · claude: trail persist FAILED (${why}) — reviewer counted INCOMPLETE`);
      claudeReview = {
        ...claudeReview,
        ok: false,
        summary: `claude reviewed but FAILED to persist to the trail (${why}) — not a complete reviewer`,
      };
    }
  } else if (opts.includeClaudeReviewer) {
    // A REVIEW IN PARTS: the producer reads each part in turn — the same packet, the same scope
    // note the core seats got for that part — and the parts merge into ONE claude review under
    // the rules chunk-merge.ts applies to a core seat: complete only if every part is, findings
    // in part order with their `chunk`, nothing laundered. Each part's reply is kept on disk under
    // its suffix so the merged `claude-review.raw.md` is a record, not the only copy.
    const n = parts.length;
    log(`  · claude (anthropic/${modelLabel}) reviewing the change in ${n} parts at the PR head (${PRODUCER_PART_CONCURRENCY} at a time)…`);
    // The parts are cold, independent single-pass reads with no shared state, so they run a few
    // at a time (the producer was the long pole of a review in parts: ~17 min per part, one after
    // another). Bounded, not all at once: each is a headless claude spawn with its own context.
    // Results are kept in PART ORDER whatever order they finish in.
    const partReviews: { part: ProducerPart; raw: string | null; review: VoiceReview; spawned: boolean; stream: string | null }[] = new Array(n);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < n) {
        const i = next++;
        const part = parts[i];
        log(`  · claude: part ${part.index}/${n} — ${part.label}…`);
        const res = await runClaudeReviewer(
          promptOf(part),
          opts.claudeConfig,
          run,
          producerTimeout,
          log,
          opts.worktree,
          opts.historyPacket,
          opts.conventionsPath
        );
        partReviews[i] = { part, ...res };
        log(`  · claude: part ${part.index}/${n} ${res.review.ok ? 'reviewed' : 'FAILED'} — ${res.review.findings.length} finding(s)`);
        try {
          writeTrailFile(opts.baseDir, opts.runId, `findings.claude.c${part.index}.json`, JSON.stringify(res.review.findings, null, 2));
          if (res.raw !== null) writeTrailFile(opts.baseDir, opts.runId, `claude-review.c${part.index}.raw.md`, res.raw);
          if (res.stream) writeTrailFile(opts.baseDir, opts.runId, `claude-stream.c${part.index}.jsonl`, res.stream);
        } catch (e) {
          log(`  · claude: part ${part.index} trail write failed (${(e as Error).message}) — continuing`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PRODUCER_PART_CONCURRENCY, n) }, () => worker()));
    claudeSpawned = partReviews.some((p) => p.spawned);
    claudeParts = partReviews.map((p) => ({
      ...(p.review.diagnostics ? { diagnostics: p.review.diagnostics } : {}),
      findings: p.review.findings.length,
      index: p.part.index,
      ok: p.review.ok,
      summary: p.review.summary,
    }));
    const failed = partReviews.filter((p) => !p.review.ok);
    const findings: ReviewFinding[] = [];
    for (const p of partReviews) {
      for (const f of p.review.findings) findings.push({ ...f, chunk: p.part.index, id: `f${findings.length + 1}` });
    }
    const summary =
      failed.length === 0
        ? partReviews.map((p) => `Part ${p.part.index}/${n} (${p.part.label}): ${p.review.summary}`).join('\n')
        : [
            `Reviewed in ${n} part(s); ${failed.length} part(s) did not complete, so this reviewer is INCOMPLETE for the change.`,
            ...failed.map((p) => `Part ${p.part.index}/${n} (${p.part.label}) FAILED: ${p.review.summary}`),
            ...partReviews
              .filter((p) => p.review.ok)
              .map((p) => `Part ${p.part.index}/${n} (${p.part.label}): ${p.review.summary}`),
          ].join('\n');
    claudeReview = withSeatAdvisor(
      { findings, ok: failed.length === 0, summary, voiceId: 'claude' },
      opts.claudeConfig
    );
    const raws = partReviews
      .filter((p) => p.raw !== null)
      .map((p) => `## Part ${p.part.index} of ${n} — ${p.part.label}\n\n${p.raw}`);
    const raw = raws.length > 0 ? raws.join('\n\n') : null;
    log(`  · claude: ${failed.length === 0 ? 'reviewed' : 'INCOMPLETE'} — ${findings.length} finding(s) across ${n} parts`);
    // The trail persist must SUCCEED for the claude voice to count as a complete reviewer:
    // if it fails, the review never reaches the trail (so the disk-read synthesis below
    // silently drops it) and its findings are unverifiable after the run. A completed-but-
    // unpersisted review must NOT be reported as a full pass — mark it ok:false so the exit
    // gate treats claude as an INCOMPLETE reviewer (fail-loud), matching a failed core
    // reviewer, instead of exit 0 as if 3 reviewers reviewed. It never crashes the review.
    try {
      persistSeatReview(opts.baseDir, opts.runId, 'claude', claudeReview, raw);
    } catch (e) {
      const why = (e as Error).message;
      log(`  · claude: trail persist FAILED (${why}) — reviewer counted INCOMPLETE`);
      claudeReview = {
        ...claudeReview,
        ok: false,
        summary: `claude reviewed but FAILED to persist to the trail (${why}) — not a complete reviewer`,
      };
    }
  }

  return { ...(claudeParts ? { claudeParts } : {}), claudeReview, claudeSpawned };
}

// ── The lens stage, startable on its own ─────────────────────────────────────────────
//
// Same reasoning as the producer: the lens reads the tree and the pinned diff, never the core
// seats' replies, so it may start the moment the packet is pinned and overlap the whole fan-out.

export type HolisticStageOptions = Pick<
  ClaudeLayerOptions,
  'baseDir' | 'conventionsPath' | 'directive' | 'expectedHeadSha' | 'intent' | 'historyPacket' | 'holistic' | 'lensHandoff' | 'log' | 'pinnedDiff' | 'run' | 'runId' | 'skeleton' | 'timeoutMs' | 'worktree'
>;

export interface HolisticStageOutcome {
  holisticReview: VoiceReview | null;
  // Null ⇒ the lens ran or was never requested; else why it did not run.
  holisticSkipped: string | null;
}

export async function runHolisticStage(opts: HolisticStageOptions): Promise<HolisticStageOutcome> {
  const log = opts.log ?? (() => {});
  const run: ClaudeRunner = opts.run ?? runClaudeReviewVoice;
  // THE HOLISTIC LENS. Off by default; when requested it runs ONLY with worktree evidence, and a
  // requested-but-unavailable lens says so out loud rather than degrading to a packet-evidence
  // architecture claim. Its persist is the same fail-loud contract as the claude reviewer's: a
  // review the trail did not take is not a review, because the gate reads voices off disk.
  const holistic = opts.holistic;
  // On a review in parts the lens is handed what one packet holds plus the scope listing; the
  // "exactly the diff" wording never reaches it over a slice (./worktree materializedDiffClause).
  const lensDiff = opts.lensHandoff?.diff ?? opts.pinnedDiff;
  const lensScope = opts.lensHandoff?.scope;
  const plan: HolisticPlan = resolveHolisticPlan({
    baseSha: holistic?.baseSha,
    diff: lensDiff,
    requested: Boolean(holistic),
    worktree: opts.worktree,
  });
  let holisticReview: VoiceReview | null = null;
  if (!plan.run) {
    if (plan.skipReason) log(`  · ${plan.skipReason}`);
  } else if (holistic) {
    if (!holistic.config) throw new Error('holistic lens: a run with worktree evidence needs the resolved lens seat (`holistic.config`)');
    const lensConfig = holistic.config;
    log(`  · holistic lens (anthropic/${lensConfig.model} @ ${lensConfig.effort}) reading the whole project…`);
    const { raw, review, stream } = await runHolisticLens({
      baseSha: plan.baseSha,
      config: lensConfig,
      diff: plan.diff,
      headSha: opts.expectedHeadSha,
      ...(opts.conventionsPath ? { conventionsPath: opts.conventionsPath } : {}),
      ...(opts.directive ? { directive: opts.directive } : {}),
      ...(opts.intent ? { intent: opts.intent } : {}),
      ...(opts.historyPacket ? { historyPacket: opts.historyPacket } : {}),
      log,
      run,
      ...(lensScope ? { scope: lensScope } : {}),
      ...(opts.skeleton ? { skeleton: opts.skeleton } : {}),
      // The lens only runs WITH worktree evidence (resolveHolisticPlan), so the
      // worktree-sized default applies whenever the caller didn't set one.
      timeoutMs: opts.timeoutMs ?? HOLISTIC_WORKTREE_TIMEOUT_MS,
      worktree: plan.worktree,
    });
    holisticReview = withSeatAdvisor(review, lensConfig);
    try {
      persistSeatReview(opts.baseDir, opts.runId, HOLISTIC_SEAT_ID, holisticReview, raw, stream);
    } catch (e) {
      const why = (e as Error).message;
      log(`  · holistic: trail persist FAILED (${why}) — the lens's findings are dropped from this run`);
      holisticReview = { ...holisticReview, findings: [], ok: false, summary: `the holistic lens ran but FAILED to persist to the trail (${why})` };
    }
    // The rendered markdown is a human-readable artifact, NOT the gate's input — the gate reads
    // review.<id>.json. Its write is best-effort, exactly like review.claude.md above: folding it
    // into the persist above would report "findings dropped" while review.holistic.json — already
    // on disk — still fed those findings to the gate.
    try {
      writeTrailFile(opts.baseDir, opts.runId, `review.${HOLISTIC_SEAT_ID}.md`, renderReviewMarkdown(review));
    } catch (e) {
      log(`  · trail write review.${HOLISTIC_SEAT_ID}.md failed (${(e as Error).message}) — continuing`);
    }
  }

  return { holisticReview, holisticSkipped: plan.run ? null : plan.skipReason };
}

// ── The integration stage (a review in parts) ───────────────────────────────────────
//
// One Anthropic seat over the whole-change skeleton + the change listing + the tree, reporting
// cross-part contract drift, half-done changes, uneven guards, untested behavior changes and
// regressions outside the diff (./integration). Started by the caller with the packet (it needs
// nothing from the core seats), persisted like every voice so the gate reads it off disk.

export interface IntegrationStageOptions {
  baseDir: string;
  baseSha: string | null;
  config: ResolvedVoiceConfig;
  conventionsPath?: string;
  directive?: string;
  // Set on a follow-up run (./follow-up): the seat's prompt gets the clause.
  followUp?: FollowUp;
  intent?: string;
  expectedHeadSha: string;
  historyPacket?: HistoryPacket;
  log?: (m: string) => void;
  run?: ClaudeRunner;
  runId: string;
  // The change listing (chunks.ts renderLensScope) and the skeleton (skeleton.ts).
  scope: string;
  skeleton: string;
  timeoutMs?: number;
  worktree?: string;
}

export interface IntegrationStageOutcome {
  integrationReview: VoiceReview | null;
  integrationSkipped: string | null;
}

export const INTEGRATION_WORKTREE_TIMEOUT_MS = 3_600_000; // 60 min runaway backstop

export async function runIntegrationStage(opts: IntegrationStageOptions): Promise<IntegrationStageOutcome> {
  const log = opts.log ?? (() => {});
  const run: ClaudeRunner = opts.run ?? runClaudeReviewVoice;
  if (!opts.worktree) {
    const why = 'integration seat: this run has NO worktree evidence — the seat opens both sides of every seam or it does not run. No seat spawned, no findings added.';
    log(`  · ${why}`);
    return { integrationReview: null, integrationSkipped: why };
  }
  if (!opts.baseSha) {
    const why = 'integration seat: this run resolved no base SHA — the seat cannot name the range. No seat spawned, no findings added.';
    log(`  · ${why}`);
    return { integrationReview: null, integrationSkipped: why };
  }
  log(`  · integration seat (anthropic/${opts.config.model} @ ${opts.config.effort}) reading the whole change across its parts…`);
  const prompt = renderIntegrationPrompt({
    baseSha: opts.baseSha,
    ...(opts.conventionsPath ? { conventionsPath: opts.conventionsPath } : {}),
    ...(opts.directive ? { directive: opts.directive } : {}),
    ...(opts.followUp ? { followUp: opts.followUp } : {}),
    ...(opts.intent ? { intent: opts.intent } : {}),
    headSha: opts.expectedHeadSha,
    history: historyPacketHasData(opts.historyPacket),
    scope: opts.scope,
    skeleton: opts.skeleton,
    worktree: opts.worktree,
  });
  const fail = (summary: string, raw: string | null, diagnostics?: SeatDiagnostics, stream?: string | null): IntegrationStageOutcome => {
    const review: VoiceReview = { ...(diagnostics ? { diagnostics } : {}), findings: [], ok: false, summary, voiceId: INTEGRATION_SEAT_ID };
    try {
      persistSeatReview(opts.baseDir, opts.runId, INTEGRATION_SEAT_ID, review, raw, stream);
    } catch {
      /* a failed seat with no trail entry reads as absent — the gate simply has no voice */
    }
    return { integrationReview: review, integrationSkipped: null };
  };
  let res: VoiceRunResult;
  const startedAt = Date.now();
  try {
    res = await run(prompt, opts.config, {
      ...(opts.historyPacket ? { historyPacket: opts.historyPacket.files } : {}),
      timeoutMs: opts.timeoutMs ?? INTEGRATION_WORKTREE_TIMEOUT_MS,
      worktree: opts.worktree,
    });
  } catch (e) {
    log(`  · integration: failed to run — ${(e as Error).message}`);
    return fail(`the integration seat did not run: ${(e as Error).message}`, null);
  }
  // The seat's run facts, like the producer's and the lens's (2026-10-13: this seat was the one
  // Anthropic stage left without timing, usage or a stream on run d5a1f648).
  const diagnostics = seatDiagnostics(res, { endedAt: Date.now(), startedAt }, { advisor: advisorStateOf(opts.config), conventionsFile: opts.conventionsPath });
  const advisorLine = advisorViolationLine('integration', diagnostics);
  if (advisorLine) log(advisorLine);
  const stream = res.stream ?? null;
  if (!res.raw || res.timedOut) {
    const why = res.failWhy ?? (res.timedOut ? 'timed out' : 'produced no output');
    log(`  · integration: ${why}`);
    return fail(`the integration seat ${why}`, res.raw ?? null, diagnostics, stream);
  }
  const parsed = parseFindings(res.raw);
  if (parsed.parseError) {
    log(`  · integration: ${parsed.parseError}`);
    return fail(`output not parseable (${parsed.parseError})`, res.raw, diagnostics, stream);
  }
  let review: VoiceReview = withSeatAdvisor(
    { diagnostics, findings: parsed.findings, ok: true, summary: parsed.summary, voiceId: INTEGRATION_SEAT_ID },
    opts.config
  );
  try {
    persistSeatReview(opts.baseDir, opts.runId, INTEGRATION_SEAT_ID, review, res.raw, stream);
  } catch (e) {
    const why = (e as Error).message;
    log(`  · integration: trail persist FAILED (${why}) — the seat's findings are dropped from this run`);
    review = { ...review, findings: [], ok: false, summary: `the integration seat ran but FAILED to persist to the trail (${why})` };
  }
  try {
    writeTrailFile(opts.baseDir, opts.runId, `review.${INTEGRATION_SEAT_ID}.md`, renderReviewMarkdown(review));
  } catch (e) {
    log(`  · trail write review.${INTEGRATION_SEAT_ID}.md failed (${(e as Error).message}) — continuing`);
  }
  log(`  · integration: reviewed the seams — ${review.findings.length} finding(s) · ${describeRun(diagnostics)}`);
  return { integrationReview: review, integrationSkipped: null };
}

// ── The product stage (the documents vs the change) ─────────────────────────────────
//
// One Anthropic seat over the product docs IN FULL + the whole change + the tree, reporting only
// where the two disagree (./product). Started by the caller with the packet; it pins the docs it is
// handed to the trail BEFORE it spawns — the gate verifies every quote against that copy, so a seat
// whose docs could not be pinned is a seat nobody could check, and it does not run.

export interface ProductStageOptions {
  baseDir: string;
  baseSha: string | null;
  // The diff on a single-part review; the listing + skeleton on a review in parts.
  change: ProductChange;
  config: ResolvedVoiceConfig;
  conventionsPath?: string;
  directive?: string;
  // The docs file, verbatim (product-docs.ts) — pinned as product-docs.md, handed to the seat whole.
  docs: string;
  expectedHeadSha: string;
  historyPacket?: HistoryPacket;
  log?: (m: string) => void;
  run?: ClaudeRunner;
  runId: string;
  timeoutMs?: number;
  worktree?: string;
}

export interface ProductStageOutcome {
  productReview: VoiceReview | null;
  productSkipped: string | null;
}

// The docs are large and the seat opens files behind every claim: the integration seat's backstop.
export const PRODUCT_WORKTREE_TIMEOUT_MS = 3_600_000; // 60 min runaway backstop

// Its log lines carry no inner bullet: through the CLI's `· ` they read exactly as the run-log
// contract pins them (`· product seat (…) reading…`, `· product: reviewed — …`, `· product: skipped — …`).
export async function runProductStage(opts: ProductStageOptions): Promise<ProductStageOutcome> {
  const log = opts.log ?? (() => {});
  const run: ClaudeRunner = opts.run ?? runClaudeReviewVoice;
  const skip = (why: string): ProductStageOutcome => {
    log(`product: skipped — ${why}`);
    return { productReview: null, productSkipped: why };
  };
  if (!opts.worktree)
    return skip('this run has NO worktree evidence — the seat opens the code behind every document claim or it does not run. No seat spawned, no findings added.');
  if (!opts.baseSha) return skip('this run resolved no base SHA — the seat cannot name the range. No seat spawned, no findings added.');
  const sources = indexProductDocs(opts.docs).sources;
  if (sources.length === 0)
    return skip('the docs name no source (no "## <key> — <title>" line) — there is nothing to quote. No seat spawned, no findings added.');
  try {
    writeTrailFile(opts.baseDir, opts.runId, PRODUCT_DOCS_TRAIL_FILE, opts.docs);
  } catch (e) {
    return skip(`could not pin ${PRODUCT_DOCS_TRAIL_FILE} to the trail (${(e as Error).message}) — the gate could verify no quote against it. No seat spawned.`);
  }
  log(`product seat (anthropic/${opts.config.model} @ ${opts.config.effort}) reading the docs + the whole change…`);
  const prompt = renderProductPrompt({
    baseSha: opts.baseSha,
    change: opts.change,
    ...(opts.conventionsPath ? { conventionsPath: opts.conventionsPath } : {}),
    ...(opts.directive ? { directive: opts.directive } : {}),
    docs: opts.docs,
    headSha: opts.expectedHeadSha,
    history: historyPacketHasData(opts.historyPacket),
    worktree: opts.worktree,
  });
  const fail = (summary: string, raw: string | null, diagnostics?: SeatDiagnostics, stream?: string | null): ProductStageOutcome => {
    const review: VoiceReview = { ...(diagnostics ? { diagnostics } : {}), findings: [], ok: false, summary, voiceId: PRODUCT_SEAT_ID };
    try {
      persistSeatReview(opts.baseDir, opts.runId, PRODUCT_SEAT_ID, review, raw, stream);
    } catch {
      /* a failed seat with no trail entry reads as absent — the gate simply has no voice */
    }
    return { productReview: review, productSkipped: null };
  };
  let res: VoiceRunResult;
  const startedAt = Date.now();
  try {
    res = await run(prompt, opts.config, {
      ...(opts.historyPacket ? { historyPacket: opts.historyPacket.files } : {}),
      timeoutMs: opts.timeoutMs ?? PRODUCT_WORKTREE_TIMEOUT_MS,
      worktree: opts.worktree,
    });
  } catch (e) {
    log(`product: failed to run — ${(e as Error).message}`);
    return fail(`the product seat did not run: ${(e as Error).message}`, null);
  }
  const diagnostics = seatDiagnostics(res, { endedAt: Date.now(), startedAt }, { advisor: advisorStateOf(opts.config), conventionsFile: opts.conventionsPath });
  const advisorLine = advisorViolationLine('product', diagnostics);
  if (advisorLine) log(advisorLine);
  const stream = res.stream ?? null;
  if (!res.raw || res.timedOut) {
    const why = res.failWhy ?? (res.timedOut ? 'timed out' : 'produced no output');
    log(`product: ${why}`);
    return fail(`the product seat ${why}`, res.raw ?? null, diagnostics, stream);
  }
  const parsed = parseFindings(res.raw);
  if (parsed.parseError) {
    log(`product: ${parsed.parseError}`);
    return fail(`output not parseable (${parsed.parseError})`, res.raw, diagnostics, stream);
  }
  // The MED cap at the source: the trail, stdout and every consumer show the severity the host acts
  // on. The model's own word stays in product-review.raw.md.
  let review: VoiceReview = withSeatAdvisor(
    { diagnostics, findings: parsed.findings.map(capProductFinding), ok: true, summary: parsed.summary, voiceId: PRODUCT_SEAT_ID },
    opts.config
  );
  try {
    persistSeatReview(opts.baseDir, opts.runId, PRODUCT_SEAT_ID, review, res.raw, stream);
  } catch (e) {
    const why = (e as Error).message;
    log(`product: trail persist FAILED (${why}) — the seat's findings are dropped from this run`);
    review = { ...review, findings: [], ok: false, summary: `the product seat ran but FAILED to persist to the trail (${why})` };
  }
  try {
    writeTrailFile(opts.baseDir, opts.runId, `review.${PRODUCT_SEAT_ID}.md`, renderReviewMarkdown(review));
  } catch (e) {
    log(`product: trail write review.${PRODUCT_SEAT_ID}.md failed (${(e as Error).message}) — continuing`);
  }
  log(`product: reviewed — ${review.findings.length} finding(s) · ${describeRun(diagnostics)}`);
  return { productReview: review, productSkipped: null };
}

// Run the cold Opus reviewer (when in the roster) over the SAME prompt + persist it, write
// every reviewer's rendered review.<id>.md, then synthesize over the reviews LOADED from the
// trail files. An Opus reviewer failure degrades to an ok:false voice (synthesis still runs
// over codex+grok); an unavailable synthesizer degrades to the deterministic fallback.
export async function runClaudeReviewLayer(
  opts: ClaudeLayerOptions
): Promise<ClaudeLayerResult> {
  const log = opts.log ?? (() => {});
  const run: ClaudeRunner = opts.run ?? runClaudeReviewVoice;
  const modelLabel = claudeModelLabel(opts.claudeConfig);

  const produced = opts.producer ? await opts.producer : await runClaudeProducer(opts);
  const claudeReview = produced.claudeReview;
  const claudeSpawned = produced.claudeSpawned;
  const claudeParts = produced.claudeParts;

  // Write each reviewer's rendered review.<id>.md (durable, human-readable trail artifact).
  // Each write is best-effort — one reviewer's FS error must not take down the others or
  // the synthesis.
  const coreVoices = opts.coreReviews.map(storedToVoiceReview);
  for (const v of coreVoices) {
    try {
      writeTrailFile(opts.baseDir, opts.runId, `review.${v.voiceId}.md`, renderReviewMarkdown(v));
    } catch (e) {
      log(`  · trail write review.${v.voiceId}.md failed (${(e as Error).message}) — continuing`);
    }
  }
  if (claudeReview) {
    try {
      writeTrailFile(opts.baseDir, opts.runId, 'review.claude.md', renderReviewMarkdown(claudeReview));
    } catch (e) {
      log(`  · trail write review.claude.md failed (${(e as Error).message}) — continuing`);
    }
  }

  const lensOutcome = opts.lens ? await opts.lens : await runHolisticStage(opts);
  const holisticReview = lensOutcome.holisticReview;
  // The integration seat's review must be on disk before the gate loads the voices.
  const integrationOutcome = opts.integration ? await opts.integration : null;
  const integrationReview = integrationOutcome?.integrationReview ?? null;
  // So must the product seat's — and its pinned docs, which the gate verifies every quote against.
  const productOutcome = opts.product ? await opts.product : null;
  const productReview = productOutcome?.productReview ?? null;

  // Run the GATE over the reviews READ BACK from the trail files (the literal "reads the
  // three review files") — grounding each finding against the pinned packet hunks, tagging
  // agree/partial/false/unverified, and writing the durable gate-verdicts.json trail. The
  // gate is FAIL-CLOSED (any spawn/packet/parse failure → deterministic fallback + all
  // verdicts unverified) and NEVER trips exit 1 — it is the synthesis stage, not a reviewer.
  const voiceReviews = loadVoiceReviewsFromTrail(opts.baseDir, opts.runId);
  const gate = await runGate({
    baseDir: opts.baseDir,
    // The GATE spawns its OWN configured seat (model/effort), NOT necessarily the reviewer's —
    // defaulting to claudeConfig keeps the one-seat behavior when no `gate` entry is configured.
    config: opts.gateConfig ?? opts.claudeConfig,
    // The gate's run facts name how far it read the conventions file (gate-diagnostics.json), and
    // its prompt names the file so a citation into a stripped path is looked up there.
    ...(opts.conventionsPath ? { conventionsPath: opts.conventionsPath } : {}),
    // What the PR's threads, reviews and comments already say. The GATE alone reads it: a producer that
    // did would stop being an independent read (pr-conversation.ts).
    ...(opts.conversation ? { conversation: opts.conversation } : {}),
    // The author's stated intent: a premise the gate checks a finding against, never evidence.
    ...(opts.directive ? { directive: opts.directive } : {}),
    ...(opts.intent ? { intent: opts.intent } : {}),
    expectedHeadSha: opts.expectedHeadSha,
    // With a worktree the gate is an evidence-bearing actor over the PR head: it may emit
    // `reference-not-found`, and it can verify a holistic finding's two sites. Without one, both
    // halves stay off — the pre-worktree behavior, unchanged.
    ...(opts.worktree
      ? {
          gateEvidence: 'worktree' as const,
          holistic: {
            conventionPaths: opts.conventionPaths,
            // The file the ENGINE wrote (or none) — never a path derived from the worktree, which
            // would hand the gate the PR's own bytes when the writer refused (Munin, #145 review).
            readAtHead: conventionsAwareReader(worktreeReader(opts.worktree), opts.conventionsPath ?? null, opts.conventionPaths ?? [], opts.worktree),
          },
        }
      : {}),
    log,
    // The opt-in premise pass — off unless the run asked for it (--premise); off ⇒ byte-identical.
    ...(opts.premise ? { premise: true } : {}),
    reviews: voiceReviews,
    // The vendor-bound gate runner (sol-gate promotion) — absent ⇒ the layer's claude runner,
    // the pre-vendor behavior byte for byte.
    run: opts.gateRun ?? run,
    runId: opts.runId,
    // The audit-only shadow gate rides the same call — runGate owns its concurrency + fail-soft.
    ...(opts.shadowGate ? { shadow: opts.shadowGate } : {}),
    // A worktree gate verifies against the tree (evidence-bearing) — give it the
    // worktree-sized watchdog; packet mode keeps the shared default.
    timeoutMs: opts.timeoutMs ?? (opts.worktree ? GATE_WORKTREE_TIMEOUT_MS : undefined),
    ...(opts.base ? { base: opts.base } : {}),
    // The gate reads the same worktree the seats did (spec §5) — its own spawn cwd.
    ...(opts.worktree ? { worktree: opts.worktree } : {}),
  });

  // THE EXECUTION SETTLER (settler.ts): pick up every finding the gate tagged `execution-decidable:`
  // or `premise: dependency-code` and settle it by RUNNING the experiment in the worktree. DEFAULT ON;
  // fires only when there are targets. A tagged finding with no worktree is a LOUD skip — the
  // whole point of the tag is that reading cannot settle it, so silently leaving it "unverified"
  // would repeat the miss this stage exists to close. Settlements attach onto the verdict records
  // (trail schema v6) and never change a verdict.
  let gateVerdicts = gate.verdicts;
  let settlements: SettlementRecord[] | null = null;
  let settlerSkipped: string | null = null;
  let settlerSpawned = false;
  const settleTargets =
    opts.settle === false
      ? []
      : selectSettleTargets(gate.verdicts, { verifyConfirmed: opts.verifyConfirmed === true });
  if (settleTargets.length > 0) {
    if (!opts.worktree) {
      settlerSkipped = `${settleTargets.length} finding(s) only an experiment can settle, but this run has no worktree to execute in — run with worktree evidence (--repo) to settle them`;
      log(`  · settler: SKIPPED — ${settlerSkipped}`);
    } else {
      // The verdict records carry the claim's disposition, not its prose — resolve each
      // finding's reviewer body off the loaded voice reviews (same `voiceId#n` id scheme the
      // gate's flattenFindings mints) so the settler reads the full claim it is testing.
      const bodyById = new Map<string, string>();
      for (const v of voiceReviews) {
        v.findings.forEach((f, i) => bodyById.set(`${v.voiceId}#${i + 1}`, f.body));
      }
      const settled = await runSettler({
        baseDir: opts.baseDir,
        // The control run's target: the BRANCH POINT, never the base tip. A stale branch lacks fixes the
        // base already has, and the tip would call each of them this change's defect.
        baseSha: gate.base?.branchPoint ?? null,
        bodyById,
        config: opts.settlerConfig ?? opts.claudeConfig,
        headSha: opts.expectedHeadSha,
        log,
        records: gate.verdicts,
        ...(opts.settlerRun ? { run: opts.settlerRun } : {}),
        runId: opts.runId,
        ...(opts.verifyConfirmed === true ? { verifyConfirmed: true } : {}),
        worktree: opts.worktree,
      });
      gateVerdicts = settled.records;
      settlements = settled.settlements;
      settlerSpawned = settled.spawned;
    }
  }

  return {
    ...(claudeParts ? { claudeParts } : {}),
    claudeReview,
    claudeSpawned,
    gateSpawned: gate.gateSpawned,
    ...(integrationReview !== null ? { integrationReview } : {}),
    ...(integrationOutcome?.integrationSkipped ? { integrationSkipped: integrationOutcome.integrationSkipped } : {}),
    ...(productReview !== null ? { productReview } : {}),
    ...(productOutcome?.productSkipped ? { productSkipped: productOutcome.productSkipped } : {}),
    gateTrailWritten: gate.gateTrailWritten,
    gateVerdicts,
    holisticReview,
    holisticSkipped: lensOutcome.holisticSkipped,
    modelLabel,
    settlements,
    settlerSkipped,
    settlerSpawned,
    synthesis: gate.synthesis,
  };
}

// ── HIGH-gate contribution ────────────────────────────────────────────────────────────

// The Opus voice is a full reviewer, so its HIGH findings count toward the SAME exit gate
// as codex/grok — a claude-only HIGH must not slip through as exit 0. Only a COMPLETED (ok)
// claude review counts.
export function claudeLayerHasHigh(layer: ClaudeLayerResult | null): boolean {
  const cr = layer?.claudeReview;
  return Boolean(cr?.ok && cr.findings.some((f: ReviewFinding) => f.severity === 'high'));
}

// ── Rendering (for the CLI summary) ───────────────────────────────────────────────────

// THE PREMISE PASS advisory `simplify` line (spec §4, --premise), rendered IDENTICALLY wherever a
// gate synthesis is shown — the full review (renderClaudeLayer) AND the healing commands (regate /
// reseat), so a --premise heal shows the advisory it re-earned rather than silently swallowing it
// (codex#f2). Empty ⇒ [] (a flag-off / no-cluster run renders nothing — done-criterion 7).
export function renderPremiseSimplify(simplify: string | undefined, scrub: (s: string) => string): string[] {
  if (!simplify) return [];
  return ['     ⤳ simplify (premise pass — advisory)', `        ${scrub(simplify).slice(0, 500)}`];
}

// The claude-layer block for stdout: the cold Opus review's findings, then the synthesis
// (AGREE / DISAGREE / bottom line) and the grounded per-finding verdict tags. Grouped + scannable.
export function renderClaudeLayer(result: ClaudeLayerResult): string[] {
  const out: string[] = [];
  const cr = result.claudeReview;
  if (cr) {
    out.push('');
    out.push(`  ── claude [anthropic/${result.modelLabel}] — ${cr.ok ? 'reviewed' : 'failed'} (cold peer reviewer) ──`);
    if (!cr.ok) {
      out.push(`     ${scrub(cr.summary).slice(0, 200)}`);
    } else if (cr.findings.length === 0) {
      out.push('     no findings');
    } else {
      for (const f of cr.findings) {
        const where = evidenceRef(f.evidence.file, f.evidence.line);
        out.push(`     [${f.severity}] ${scrub(where)}  ${scrub(f.title)}`);
      }
    }
  }

  // The lens gets its OWN block, named as one seat. It is never folded into the reviewers' list,
  // because a reader must never mistake a single whole-tree opinion for cross-vendor corroboration.
  const ir = result.integrationReview;
  if (ir) {
    out.push('');
    out.push(`  ── integration seat — ${ir.ok ? 'read the seams across the parts' : 'failed'} (ONE seat · cross-part contract, guards, half-done changes, untested behavior, regressions outside the diff) ──`);
    if (!ir.ok) out.push(`     ${scrub(ir.summary)}`);
    else if (ir.findings.length === 0) out.push('     no findings — the seams it checked are in its summary; a clean pass is not a certification');
    for (const f of ir.findings) out.push(`     − [${f.severity}] ${scrub(evidenceRef(f.evidence.file, f.evidence.line))}  ${scrub(f.title)}`);
  } else if (result.integrationSkipped) {
    out.push('');
    out.push(`  ── integration seat — skipped: ${scrub(result.integrationSkipped)} ──`);
  }
  // The product seat gets its own block too: ONE seat reading the documents, MED-capped, and every
  // finding stands or falls on the host's check of the quote it names.
  const pr = result.productReview;
  if (pr) {
    out.push('');
    out.push(`  ── product seat — ${pr.ok ? 'read the change against the product docs' : 'failed'} (ONE seat · rule broken, decision reversed, promise undelivered · MED-capped · each quote host-checked) ──`);
    if (!pr.ok) out.push(`     ${scrub(pr.summary)}`);
    else if (pr.findings.length === 0) out.push('     no findings — the documents it checked are in its summary; a clean pass is not a sign-off');
    for (const f of pr.findings) out.push(`     − [${f.severity}] ${scrub(evidenceRef(f.evidence.file, f.evidence.line))}  ${scrub(f.title)}${f.docRef ? `  (doc ${scrub(f.docRef.key)})` : ''}`);
  } else if (result.productSkipped) {
    out.push('');
    out.push(`  ── product seat — skipped: ${scrub(result.productSkipped)} ──`);
  }
  const hr = result.holisticReview;
  if (hr) {
    out.push('');
    out.push(`  ── holistic lens — ${hr.ok ? 'reviewed the whole project' : 'failed'} (ONE seat · suggestions · never corroborated) ──`);
    if (!hr.ok) {
      out.push(`     ${scrub(hr.summary).slice(0, 200)}`);
    } else if (hr.findings.length === 0) {
      out.push('     no findings — which is NOT an architecture certification (the lens finds valuable things when it looks; whole-repo search varies run to run)');
    } else {
      for (const f of hr.findings) {
        out.push(`     [${f.severity}] ${scrub(evidenceRef(f.evidence.file, f.evidence.line))}  ${scrub(f.title)}`);
      }
    }
  } else if (result.holisticSkipped) {
    out.push('');
    out.push(`  ── holistic lens — SKIPPED ──`);
    out.push(`     ${scrub(result.holisticSkipped)}`);
  }

  const s = result.synthesis;
  out.push('');
  out.push(
    `  Gate synthesis${s.by ? ` (by ${s.by})` : ''}${s.degraded ? ' — DEGRADED (deterministic fallback, NOT cross-confirmed)' : ''}`
  );
  if (s.summary) out.push(`     ${scrub(s.summary).slice(0, 400)}`);
  if (s.agreements.length > 0) {
    out.push('     ✓ AGREE (confident)');
    for (const a of s.agreements) {
      out.push(`        • ${scrub(a.point).slice(0, 300)}${a.voices.length ? `  [${a.voices.map(scrub).join(', ')}]` : ''}`);
    }
  }
  if (s.disagreements.length > 0) {
    out.push('     ⚠ DISAGREE (look closer)');
    for (const d of s.disagreements) {
      out.push(`        • ${scrub(d.point).slice(0, 300)}`);
      for (const p of d.positions) out.push(`            − ${scrub(p).slice(0, 240)}`);
    }
  }
  if (s.bottomLine) {
    out.push('     → bottom line');
    out.push(`        ${scrub(s.bottomLine).slice(0, 500)}`);
  }
  // THE PREMISE PASS (spec §4, --premise): the ONE advisory line the gate adds when its findings
  // cluster on one structure. Present ONLY on a --premise run whose gate returned one — so a
  // flag-off run renders nothing and the output stays byte-identical (done-criterion 7). Shared with
  // the healing commands so a --premise regate/reseat shows the same advisory (codex#f2).
  out.push(...renderPremiseSimplify(s.simplify, scrub));
  // The grounded per-finding verdict TAGS + the gate summary line + the trail marker — the
  // gate's teeth, rendered inline (Phase 1: informational; exit is unchanged).
  out.push(...renderGateVerdicts(result.gateVerdicts, { scrub, trailWritten: result.gateTrailWritten }));

  // The settler's receipts — the execution verdicts for what the gate could only tag. A skip is
  // rendered LOUDLY: an execution-decidable finding nobody ran is exactly the state this stage
  // exists to make visible.
  if (result.settlements && result.settlements.length > 0) {
    out.push(...renderSettlements(result.settlements, scrub));
  } else if (result.settlerSkipped) {
    out.push('', '  ── settler — SKIPPED ──', `     ${scrub(result.settlerSkipped)}`);
  }
  return out;
}
