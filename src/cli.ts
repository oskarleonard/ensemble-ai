#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { escapesRoot, reviewDir, writeTrailFile } from './core/artifacts';
import {
  type ConventionManifest,
  type ConventionReader,
  fsConventionReader,
  gatherConventions,
  gitConventionReader,
  gitHasCommit,
  repoTreePath,
} from './core/conventions';
import { isEntrypoint } from './core/entrypoint';
import { evidenceRef, SEVERITY_LABEL, SEVERITY_ORDER } from './core/findings';
import { stampProgress } from './core/progress';
import { loadReviewers, resolveReviewer, REVIEWERS_FILE } from './core/reviewers';
import { scrubControl as clean } from './core/sanitize';
import {
  CORE_REVIEWER_IDS,
  enabledReviewerIds,
  isCoreReviewerId,
  isReviewerId,
  parseReviewerIds,
  REVIEWER_IDS,
  type ReviewerConfig,
  type ReviewerId,
  type Severity,
  type StoredReview,
} from './core/types';
import { runBrainstormMode } from './modes/brainstorm';
import { composeEvidenceContext, type EvidenceRootInfo, openEvidenceRoot } from './modes/evidence';
import { type Companion, CompanionsRefusedError, getCompanionNames, installCompanions, parseCompanionFlags } from './modes/review/companions';
import { judgeConfig, listVoices, loadJudge, loadVoices, VOICES_FILE } from './modes/brainstorm/voices';
import {
  PROBE_INLINE_DIFF_LIMIT,
  probeSeatLabel,
  probeSeatRecord,
  renderProbePrompt,
  renderProbeReport,
  resolveProbeExit,
  runProbe,
} from './modes/review/probe';
import { runProbeGate } from './modes/review/probe-gate';
import { type CiEvidenceResult, fetchCiEvidence } from './modes/review/ci-evidence';
import { describeConversation, fetchPrConversation, type PrConversation } from './modes/review/pr-conversation';
import {
  type BrainstormResult,
  isVoiceId,
  parseVoiceIds,
  VOICE_IDS,
  type ResolvedVoiceConfig,
  type VoiceId,
} from './modes/brainstorm/types';
import {
  DEFAULT_DEBATE_ROUNDS,
  type DebateOptions,
  MAX_DEBATE_ROUNDS,
  runConsultMode,
} from './modes/consult';
import type { ConsultResult } from './modes/consult/types';
import { isImplemented, isMode, resolveMode } from './modes';
import { runReviewMode, type ReviewModeResult } from './modes/review';
import {
  CHUNKS_TRAIL_FILE,
  type ChunksTrail,
  DEFAULT_MAX_CHUNKS,
  renderCoverageOverview,
} from './modes/review/chunks';
import { readTrailJson } from './modes/review/trail-io';
import {
  claudeLayerHasHigh,
  type ClaudeLayerResult,
  claudeModelLabel,
  renderClaudeLayer,
  renderPremiseSimplify,
  resolveReviewRoster,
  runClaudeProducer,
  type ClaudeProducerOutcome,
  runClaudeReviewLayer,
  runHolisticStage,
  type HolisticStageOutcome,
  runIntegrationStage,
  type IntegrationStageOutcome,
  runProductStage,
  type ProductStageOutcome,
} from './modes/review/self-contained';
import type { DepSurfaceResult } from './modes/review/dep-surface';
import {
  gateAuthorityActive,
  type GateAuthorityInputs,
  gateAuthorityLabel,
  gateDispositionSummary,
  type GateRunner,
  renderGateVerdicts,
  renderHighGate,
  resolveHighGate,
  type ShadowGateSeat,
  verdictCounts,
} from './modes/review/gate';
import { runClaudeReviewVoice } from './modes/review/claude';
import { runCodexReview } from './reviewers/codex';
import { REVIEW_ADAPTERS } from './reviewers/registry';
import { parsePacketHunks, readGatePacketHeadSha, readGatePacket } from './modes/review/gate-hunks';
import {
  COMPARE_RANGE_JQ,
  type FollowUp,
  readCompareRange,
  restrictToPrFiles,
  sha7,
  SINCE_NEEDS_PR_URL,
  sinceFlagError,
} from './modes/review/follow-up';
import { type GateSeat, loadClaudeReviewerSeat, loadGateSeat, shadowChampionConfig } from './modes/review/gate-seat';
import { readConventionPathsFromTrail, runRegate } from './modes/review/regate';
import { checkReparse, isReparseSeat, isRerun, type ReparseSeat, rerunNeedsWorktree, runReparseSeat } from './modes/review/reparse-seat';
import { checkReseat, ReseatLockedError, reseatRefusal, runReseat } from './modes/review/reseat';
import { loadHolisticSeat } from './modes/review/holistic';
import { loadProductSeat } from './modes/review/product';
import { indexProductDocs } from './modes/review/product-docs';
import {
  acquireDiff,
  type AcquiredDiff,
  coverageCounts,
  DEFAULT_COVERAGE_CEILING,
  type DiffMode,
  omittedLine,
  repoIdFromSlug,
} from './modes/review/diff';
import {
  type EvidenceClass,
  type EvidenceMap,
  type EvidenceSeat,
  HARNESS_SEATS,
  type HarnessSeat,
} from './modes/review/evidence';
import {
  buildEvidenceManifest,
  writeEvidenceManifest,
} from './modes/review/evidence-manifest';
import {
  classifySecurityFinding,
  type ReviewProfile,
  stripSecurityTag,
} from './modes/review/profile';
import { formatEvidenceFooter, SEAT_QUALIFIERS } from './modes/review/seat-evidence';
import { isPreflightError, redactUrlCredentials } from './modes/review/worktree';
import { execGit, scrubRepoEnv } from './modes/review/git-exec';
import { checkPinDrift, describePinDrift } from './plumbing/pin-check';
import {
  buildHistoryPacket,
  type HistoryPacket,
  historyPacketConfig,
} from './modes/review/history-packet';
import { readEnsembleConfig } from './modes/review/ensemble-config';
import { openWorktree, type WorktreeSession } from './modes/review/worktree-run';
import {
  computePolicyHash,
  defaultReceiptStore,
  type DiffReviewReceipt,
  type PeerReviewerRecord,
  readReceipt,
  receiptIdentityMatches,
  type ReceiptKey,
  validateReceiptShape,
  writeReceipt,
} from './modes/review/receipt';
import {
  type DiffSourceSelection,
  hasExplicitSource,
  isDiffSourceError,
  parsePrUrl,
  selectDiffSource,
} from './modes/review/source';
import {
  capComment,
  type CommentGateSeat,
  type PostRunner,
  type PostTarget,
  postReviewComment,
  postTargetFromSelection,
  renderReviewComment,
} from './modes/review/post-comment';
import { loadPostingPosture } from './modes/review/posting-config';
import { evaluatePushFence, parsePushContext } from './modes/review/push-fence';
import { buildStagedReviewPayload, planPlacement } from './modes/review/stage-plan';
import { type GhRunner, type StageTarget, stageReview } from './modes/review/stage';
import {
  buildPacketPreview,
  renderConventionManifest,
  renderPacketPreview,
} from './plumbing/diff-preview';
import { offSeatsOf, renderRegistry, type RegistryView } from './plumbing/registry';
import {
  formatReceipt,
  formatVerify,
  isAttestedOnly,
  verifyExitCode,
  verifyReceipt,
} from './plumbing/verify';
import { readDepthOf } from './modes/review/seat-usage';
import type { SeatDiagnostics } from './core/types';

const USAGE = `ensemble-ai — convene multiple AI models on a task. Read-only, with one
named exception: \`probe\` (and the review pipeline's settler stage) EXECUTES the PR's code
in a disposable worktree — trusted PRs only.

Usage:
  ensemble-ai <mode> [options]

Modes:
  review       Cross-vendor review of a code diff (implemented).
  security     Cross-vendor SECURITY audit of a code diff (implemented) —
               the review engine with a security-auditor lens + a local
               dependency-surface flag; findings tagged by security class.
  probe        Check a backend PR by RUNNING it (implemented) — one execution seat
               probes the diff's behaviors for real (guards, migrations, test
               effectiveness, endpoints) and reports held/broke/blocked with
               command+output receipts. \`probe --help\` for the contract.
  brainstorm   Cross-vendor ideation on a TOPIC (implemented) — each voice
               generates ideas independently, critiques the others, then one
               synthesizes a ranked, de-duplicated recommendation.
  consult      Cross-vendor Q&A on a QUESTION (implemented; alias: ask) — each
               voice answers independently, then one synthesizes what they AGREE
               on (confident) vs where they DIVERGE (look closer).

Plumbing (no reviewer runs — inspect the engine):
  receipt      verify | show a content-tied diff receipt (the pre-PR gate primitive):
               \`receipt verify\` exits 0 iff the current diff is reviewed & current.
  regate       re-run ONLY the synthesis gate over an existing run's trail — heals a
               run whose gate died (all-unverified fail-close) without re-billing any
               reviewer. \`regate --help\` for the contract.
  reseat       re-run ONE failed reviewer seat over an existing run's trail, then regate the
               union — heals a run whose codex/grok seat died without re-billing the others.
               \`reseat --help\` for the contract.
  reviewers    (alias: config) list the configured cross-vendor registry (read-only).
  diff         show the assembled review packet that WOULD be sent — cost-preview/debug.

Run \`ensemble-ai <mode|command> --help\` for options.`;

const REVIEW_USAGE = `ensemble-ai review — self-contained cross-vendor review of a diff.

Spawns THREE blind peer reviewers on the SAME pinned packet — codex + grok + a cold
headless \`claude -p\` (Opus, default-on) — each writing its own review into the trail,
then a \`claude -p\` GATE pass reads all three and emits AGREE(confident)/DISAGREE
(look-closer) · a grounded per-finding verdict (agree/partial/false/unverified) · a bottom
line. Runs from ANY terminal with
no Claude session. REVIEW-ONLY — it never edits code. With NO source flag it reviews the
current branch. \`--no-claude\` drops the Opus reviewer + synthesis (codex + grok only).

Usage:
  ensemble-ai review [<pr-url>] [options]

Diff source (give at most ONE; default = current branch):
  (default)            <base>...HEAD — the current branch vs its merge-base with
                       the default branch (origin/main; resolved like \`gh pr create\`)
  <pr-url>             a positional GitHub PR URL — sugar for \`--pr <url>\`, so you
                       can \`ensemble-ai review https://github.com/o/r/pull/7\` from ANY dir
  --pr <N|url>         the diff of a GitHub PR. A bare integer N → \`gh pr diff <N>\`
                       in the cwd's repo; a full URL (github.com/<owner>/<repo>/pull/<N>)
                       → \`gh pr diff <N> -R <owner>/<repo>\`, reviewable from ANY
                       directory with NO branch checkout
  --staged             staged changes (\`git diff --cached\`)
  --working-tree       uncommitted tracked changes vs HEAD (\`git diff HEAD\`)
  --diff-file <path>   a raw unified diff read from a file
  (stdin)              a piped diff, e.g. \`git diff main...HEAD | ensemble-ai review\`

Options:
  --base <ref>          base ref for the default (commit) mode
  --since <sha>         FOLLOW-UP review: the seats read only what changed between <sha> (an
                        earlier head of the PR that was already reviewed, 7 to 40 hex) and the
                        PR head, cut to the files the PR changes, with questions aimed at fix
                        commits. Everything else stays bound to the PR. Needs the full PR URL.
                        Refused when the history was rewritten since <sha>, when nothing is new,
                        when <sha> has no changes against the base (the branch point), and with
                        --holistic or --product-docs. Mints no receipt.
  --reviewers <ids>     comma-separated reviewer ids to subset the roster
                        (default: codex,grok,claude — claude is a valid id; "claude" alone
                        runs a CLAUDE-ONLY review: Opus reviewer + lens + gate, no
                        cross-vendor receipt)
  --no-claude           drop the cold Opus reviewer + the synthesis pass (codex + grok
                        only) — e.g. from a terminal with no Claude CLI
  --holistic            add the HOLISTIC/architecture lens: one Anthropic seat that reads the
                        WHOLE project (reinvented patterns, convention drift, simplifiable
                        design). Default OFF. REQUIRES worktree evidence — with none it does
                        not run and says so; it never reviews on the packet.
  --holistic-model <m>  model for the HOLISTIC lens seat — overrides the voices.json
                        \`holistic\` entry; built-in default: opus. Read only when
                        --holistic is on
  --holistic-effort <e> effort for the HOLISTIC lens seat (low|medium|high|xhigh|max) —
                        overrides the file; built-in default: high (single MED-capped seat,
                        bounded three-class search — max bought little over high). Read
                        only when --holistic is on
  --no-settle           skip the EXECUTION SETTLER. Default ON: when the gate tags a finding
                        "execution-decidable:", or one that depends on a third-party package's own
                        code the gate did not open, and the run has worktree evidence, one UNFENCED
                        Anthropic seat runs the deciding experiment in the worktree (scratch
                        DBs/containers, the repo's own tooling; a package is downloaded and read,
                        never installed) and attaches command+output receipts, with a control run at
                        the PR's branch point. At most five per run, these two kinds first.
                        Advisory: verdicts, posting, and the HIGH gate are unchanged.
                        The seat RUNS the PR's code — trusted-PR workflows only.
  --verify-confirmed    ALSO settle confirmed findings the gate marked "verify": "run" — runtime
                        bugs it confirmed by reading only and a short local test could decide.
                        Costs one experiment per ask (default OFF; skip it when a probe run covers
                        the same PR).
  --conventions <paths> extra convention files to gather (comma-separated, in-repo)
  --no-conventions      do NOT gather the repo's conventions into the packet
  --no-ci-evidence      do NOT fetch the PR head's check runs + annotations + statuses into the
                        packet (PR path only; default ON — a green job's warning that wraps an
                        error is exactly the evidence a seat never gathers on its own)
  --no-pr-conversation  do NOT fetch the PR's review threads, review bodies and comments (PR path
                        only; default ON). The GATE alone reads them, to mark a finding the PR
                        already carries as "raised"; no reviewer sees them, and no verdict,
                        severity or exit code can move on them
  --no-fail-on-high     do NOT exit non-zero when a HIGH finding is present
  --optional-reviewers <ids>  cross-vendor core seats (codex/grok) whose FAILURE must not fail the
                        run: a listed seat that crashes, times out or returns nothing is reported
                        LOUDLY on stderr and the review stands on the seats that completed (exit
                        0/4; --stage/--post-comment allowed). At least one reviewer must still
                        complete, the claude producer stays required whenever it is on the roster,
                        and no receipt is minted for a run with a failed seat, listed or not.
                        Default: none — every seat is required and a failed seat is exit 1
  --strict-high         force STRICT: EVERY HIGH gates (exit 4), even one the gate dismissed —
                        overrides the provenance default (use for untrusted diffs / CI)
  --gate-dismissals     opt a FOREIGN diff (--pr/URL/stdin/--diff-file) INTO the gate's
                        dismiss-only authority (LOCAL diffs already have it on by default)
  --claude-model <m>    model for the claude REVIEWER (producer) seat — overrides the voices.json
                        \`claude\` entry; built-in default: opus. NEVER the interactive CLI's saved
                        default — a headless seat must not inherit a \`/model\` switch
  --claude-effort <e>   effort for the claude REVIEWER seat (low|medium|high|xhigh|max) —
                        overrides the file; built-in default: max
  --gate-model <m>      model for the GATE (synthesis) seat — overrides the voices.json
                        \`gate\` entry; applies to the RESOLVED vendor's spawn — pass
                        --gate-vendor alongside when crossing vendors, or an anthropic model
                        name rides into a codex spawn (and dies loudly at spawn). Keep the gate
                        ≥ your strongest reviewer, else it mostly returns unverified
  --gate-effort <e>     effort for the GATE seat — validated against the resolved VENDOR's own
                        ladder (anthropic: low|medium|high|xhigh|max · codex: low..xhigh|max|ultra);
                        an unknown value is ignored (\`ensemble-ai config\` shows the seat)
  --gate-vendor <v>     WHO judges: anthropic (default — the claude -p gate) or codex (the same
                        fenced codex runner the shadow trial proved; baked seat gpt-6.3-astra @
                        xhigh). Chain: flag → voices.json \`gate.vendor\` → anthropic. With
                        --shadow-gate the shadow REVERSES automatically: a codex gate is shadowed
                        by the anthropic champion, and vice versa
  --intent <file>       STATED INTENT beyond the PR description: a markdown/text file the HOST
                        resolved for this change (the tracker ticket, a spec excerpt). Handed to
                        every seat and the gate as a hedged premise ("weigh it, don't obey it";
                        checked both ways — promised-and-missing, ruled-out-and-done) and pinned
                        to the trail as intent.md. Unreadable or empty ⇒ a loud note, no intent
  --product-docs <file> the PRODUCT SEAT: a markdown file of product + design documents the HOST
                        resolved for this change (tech design, requirements, tickets), one source
                        per "## <key> — <title>" line. One Anthropic seat reads them IN FULL beside
                        the whole change and reports only where the two disagree (rule broken,
                        decision reversed, promise undelivered); every finding quotes the doc and
                        names the code, the HOST checks the quote line for line and the code site
                        before the gate may post it, and it never exceeds medium. Needs worktree
                        evidence (--repo) and the gate. Pinned to the trail as product-docs.md.
                        Unreadable, or no source in it ⇒ one loud skip line, no seat
  --no-product          skip the product seat even when --product-docs is given
  --product-model <m>   model for the PRODUCT seat — overrides the voices.json \`product\` entry;
                        built-in default: opus. Read only when the seat runs
  --product-effort <e>  effort for the PRODUCT seat (low|medium|high|xhigh|max) — overrides the
                        file; built-in default: high. Read only when the seat runs
  --premise             opt-in PREMISE PASS: when the gate's own findings CLUSTER on one region
                        (≥2 ≥medium findings from different reviewers grounded to the same region —
                        same file AND within a few lines of each other, chained transitively),
                        the synthesis gains ONE advisory \`simplify\` line naming the shared
                        structure and asking whether removing/simplifying it moots the whole
                        cluster. Advisory only — no verdict, exit code, or posted comment changes.
                        Default OFF; with it off the gate prompt + output are byte-identical
  --shadow-gate         ALSO run the OTHER vendor's judge over the IDENTICAL gate prompt,
                        audit-only (champion/challenger — the direction follows --gate-vendor:
                        an anthropic gate is shadowed by the codex challenger, a codex gate by
                        the anthropic champion). Verdicts + a per-finding comparison land in
                        shadow-gate-<seat>-verdicts.json (+ raw transcript); synthesis, posting,
                        dismissals, and the exit code are unchanged, and a shadow failure never
                        touches the run
  --shadow-gate-effort <e>  the shadow seat's effort (defaults: codex shadow xhigh — the seat
                        you would adopt; anthropic shadow resolves the claude chain). The
                        shadow's own vendor validates the value
  --stage               after a COMPLETED review, stage it as ONE **PENDING** GitHub review under
                        your account (opt-in; REQUIRES a PR **URL**, which binds the diff to the
                        head SHA — a bare \`--pr <N>\` has no commit identity to anchor to). Verified
                        bugs land as inline comments, quality findings in a collapsed summary
                        section, ≤3 gate-verified fixes as one-click \`suggestion\` blocks. NOTHING
                        is posted until you submit it on GitHub — a zero-bug run still stages the
                        summary. Re-running REPLACES the prior staged review (never duplicates); a
                        moved PR head REFUSES. Prints {stagedReviewUrl, counts, receipt} as JSON on
                        the last stdout line.
  --post-comment        DEPRECATED (prefer --stage): after a COMPLETED review, ALSO post it to the
                        PR as one markdown comment via \`gh pr comment\` — published IMMEDIATELY under
                        your account, with no submit step. Kept for existing consumers.
                        A gh failure warns loudly and leaves the review + exit code UNCHANGED.
  --out <dir>           trail BASE dir; a per-run <run-id>/ subdir is created under it
                        (default: repo-local .ensemble-ai/reviews when reviewing this
                        repo's own diff, else an OS temp dir — the path is printed)
  --sandbox <profile>   reviewer sandbox profile override (deny-by-default only)
  --allow-sensitive     review even if the diff carries secrets/sensitive paths
  --ceiling <bytes>     coverage byte ceiling (default 200000) — the size of ONE packet; a
                        larger change is reviewed in PARTS of this size, each whole
  --max-chunks <n>      cap on review parts (default ${DEFAULT_MAX_CHUNKS}); files past it are
                        NAMED as over-limit, never silently dropped
  --convention-cap <bytes>  conventions byte cap (default 150000; a full review wants more)
  --cwd <dir>           repo working dir (default: cwd)
  --run-id <id>         trail/receipt run id (default: generated)
  -h, --help            this help

Gate authority (exit 4): a HIGH stops the gate ONLY when the cold-Opus GATE returns a
citation-validated \`false\` grounded in the reviewed code — dismiss-only: it can never bless,
promote, or soften anything else. The grounding proves the gate READ the disputed code; it does
NOT prove the finding is false (the verdict is the gate model's judgment). Authority is ON by
default ONLY for LOCAL diffs (--working-tree/--staged/branch — the trusted self-review case) and
STRICT for FOREIGN provenance (--pr/URL/stdin/--diff-file), where every HIGH gates. --strict-high
forces STRICT anywhere; --gate-dismissals opts foreign provenance in. Dismissed HIGHs print loudly.

Exit codes: 0 = completed, no gating HIGH (or gate disabled) · 1 = a REQUIRED reviewer failed
(crash/timeout/no-parse — see --optional-reviewers) · 2 = blocked by the secret-scan · 3 = usage / no diff ·
4 = completed with a HIGH the gate did NOT dismiss (disable with --no-fail-on-high).`;

const SECURITY_USAGE = `ensemble-ai security — adversarial SECURITY audit of a diff with ALL reviewers.

A thin PROFILE over \`review\`: the SAME engine + diff sources + receipt + HIGH gate,
but the reviewers run under a security-auditor lens (injection · XSS · authn/authz ·
secret-leak · supply-chain · unsafe deserialization/eval · SSRF · path-traversal ·
crypto misuse) and findings are tagged by security class in the grouped output. It
also runs a LOCAL dependency-surface flag (manifest changes + risky imports in the
diff — NO network / no vuln DB) and reuses the engine's secret-scan.

Usage:
  ensemble-ai security [<pr-url>] [options]

Diff source (give at most ONE; default = current branch):
  (default)            <base>...HEAD — the current branch vs its merge-base with
                       the default branch (origin/main; resolved like \`gh pr create\`)
  <pr-url>             a positional GitHub PR URL — sugar for \`--pr <url>\`
  --pr <N|url>         the diff of a GitHub PR. A bare integer N → \`gh pr diff <N>\`
                       in the cwd's repo; a full URL (github.com/<owner>/<repo>/pull/<N>)
                       → \`gh pr diff <N> -R <owner>/<repo>\`, reviewable from ANY dir
  --staged             staged changes (\`git diff --cached\`)
  --working-tree       uncommitted tracked changes vs HEAD (\`git diff HEAD\`)
  --diff-file <path>   a raw unified diff read from a file
  (stdin)              a piped diff, e.g. \`git diff main...HEAD | ensemble-ai security\`

Options:
  --no-ci-evidence      do NOT fetch the PR head's check runs + annotations + statuses into the
                        packet (PR path only; default ON). \`security\` runs the SAME gather as
                        \`review\` — a failing job's own output is often the first evidence of the
                        very class this profile hunts (a leaked token echoed into a build log)
  --no-pr-conversation  do NOT fetch the PR's review threads, review bodies and comments for the
                        gate (PR path only; default ON)
  (all others)          identical to \`ensemble-ai review\` (run \`review --help\`)

Exit codes are identical to \`ensemble-ai review\`.`;

function genRunId(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${stamp}-${crypto.randomBytes(4).toString('hex')}`;
}

// Clear a REUSED run-id's stale trail dir so a prior run's `review.<id>.json` can't be read
// back into THIS run's synthesis. A recursive delete of a path derived from user input
// (`--run-id`) is a footgun, so it is fenced with defense-in-depth: the runId is already
// path-sanitized by reviewDir/sanitizePathSegment (which now also neutralizes bare `.`/`..`),
// and HERE we independently realpath BOTH the base and the target and delete ONLY when the
// target resolves to a path STRICTLY INSIDE the realpath'd base — never the base itself, an
// ancestor, or (via a symlink hop) anywhere outside. A fresh / auto-generated run id has no
// dir to clear (realpath throws → we simply return). So the recursive rm can only ever remove
// this run's own subdir under the trail base.
function clearReusedRunTrail(baseDir: string, trailDir: string): void {
  // Refuse to clear THROUGH a symlinked run dir. writeAtomic won't WRITE into a symlinked
  // trail dir, so the cleaner must not DELETE through one either: a planted `base/<run-id>`
  // symlink would otherwise resolve (below) to another run's REAL dir inside the base and the
  // recursive rm would nuke it — exactly the "only this run's own subdir" guarantee this
  // fence exists to keep. lstat the pre-realpath path; a symlink here → refuse. (Absent /
  // fresh run id → lstat throws → nothing to clear.)
  try {
    if (fs.lstatSync(trailDir).isSymbolicLink()) return;
  } catch {
    return;
  }
  let realBase: string;
  let realTarget: string;
  try {
    realBase = fs.realpathSync(baseDir);
    realTarget = fs.realpathSync(trailDir);
  } catch {
    return; // base or per-run dir doesn't exist yet → nothing to clear (fresh run id)
  }
  const rel = path.relative(realBase, realTarget);
  if (!rel || escapesRoot(rel)) {
    return; // not strictly inside the base (would be the base itself or an escape) → refuse
  }
  fs.rmSync(realTarget, { force: true, recursive: true });
}

function readStdinIfPiped(): string | undefined {
  if (process.stdin.isTTY) return undefined;
  try {
    const s = fs.readFileSync(0, 'utf8');
    return s.trim() ? s : undefined;
  } catch {
    return undefined;
  }
}

// Capture a child command's stdout (e.g. `gh pr diff N`). A PR diff can be large,
// so the buffer ceiling is generous; a non-zero exit / missing binary returns the
// error text so the CLI can fail with a clear message (exit 3) instead of throwing.
function capture(
  cmd: string,
  cmdArgs: string[],
  cwd: string
): { error: string; ok: false } | { ok: true; text: string } {
  try {
    const text = execFileSync(cmd, cmdArgs, {
      cwd,
      encoding: 'utf8',
      env: scrubRepoEnv(process.env), // git + gh alike: cwd is the only repo selector
      maxBuffer: 256 * 1024 * 1024,
      // stdin closed so `gh` can never sit on an interactive prompt; stderr 'pipe' rather
      // than the sync-exec default, which ALSO mirrors the child's stderr onto ours — every
      // expected-miss conventions probe used to print its own `gh: Not Found (HTTP 404)`
      // line into the run log (~60 per URL-PR run). The text still lands in err.stderr
      // below, so every failure path reports what broke; nothing is mirrored blind.
      stdio: ['ignore', 'pipe', 'pipe'],
      // Bound the call so a wedged `gh` (auth prompt, network hang) can't hang the
      // gate forever — fail with a clear error instead.
      timeout: 120_000,
    });
    return { ok: true, text };
  } catch (e) {
    const err = e as { stderr?: Buffer | string; message?: string };
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    return { error: stderr || err.message || 'command failed', ok: false };
  }
}

// The git repo root of cwd, or null when cwd isn't in a work tree (e.g. reviewing
// a PR URL from /tmp) — then local convention gathering is simply skipped.
function gitToplevel(cwd: string): string | null {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      env: scrubRepoEnv(process.env),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return top || null;
  } catch {
    return null;
  }
}

// The DEFAULT trail BASE dir (a per-run `<runId>/` subdir is created under it by
// reviewDir). Repo-local `<gitRoot>/.ensemble-ai/reviews` ONLY when we're in a git repo
// AND the diff is that repo's own local state (localRepoTrail) — discoverable beside the
// code, and `.ensemble-ai/` is gitignored so it never lands in a commit. Otherwise (not a
// repo, OR a URL PR / raw diff / stdin whose provenance is a DIFFERENT or unknown repo)
// fall back to the OS temp dir — the fence that keeps a work/brain diff's trail from ever
// being written into an unrelated cwd repo. Keyed on the DIFF SOURCE, not just cwd.
export function resolveTrailBase(
  gitRoot: string | null,
  localRepoTrail: boolean
): string {
  if (gitRoot && localRepoTrail) {
    return path.join(gitRoot, '.ensemble-ai', 'reviews');
  }
  return path.join(os.tmpdir(), 'ensemble-ai', 'reviews');
}

// The PR repo's tree at one ref, as the two lookups the gh reader needs: every blob path, and
// each directory's direct entries in tree order (the order `git ls-tree` gives the local-clone
// reader, so both readers hand the gatherer one discovery order).
interface RepoTreeIndex {
  blobs: Set<string>;
  children: Map<string, string[]>;
}

// PURE: the index over the tree API's `[type, path]` entries. A symlink is a blob here, so it is
// still fetched (and judged) by the contents API; a submodule (`commit`) is not a blob, so it
// reads as null without a call, as the contents API's non-file answer always did.
function repoTreeIndex(entries: [string, string][]): RepoTreeIndex {
  const blobs = new Set<string>();
  const children = new Map<string, string[]>();
  for (const [type, p] of entries) {
    if (type === 'blob') blobs.add(p);
    const cut = p.lastIndexOf('/');
    const dir = cut === -1 ? '' : p.slice(0, cut);
    const list = children.get(dir);
    if (list) list.push(p);
    else children.set(dir, [p]);
  }
  return { blobs, children };
}

// A gh-backed convention reader (the `--pr <url>` path) — reads repo-relative files
// + lists dirs from the PR repo at a fixed ref via `gh api …/contents`. Mirrors the
// dashboard's own gh reader, so both feed the SAME pure gatherConventions. Any gh
// failure degrades to null/[] (a missing convention file is not fatal).
//
// The repo's whole tree at that ref is listed ONCE, on the first probe. The gatherer asks for
// hundreds of candidate paths that mostly do not exist: on a 40-file change in a monorepo it made
// 317 reads (242 misses) and 289 listings (272 empty) — 606 sequential `gh api` calls, 7m39s
// before any reviewer started. With the tree in hand a miss and a listing cost no call; only a
// file that exists is fetched (76 calls there, under a minute). When the listing is unavailable
// or GitHub truncated it, every path is probed as before — never a miss decided from a partial
// tree.
function ghConventionReader(
  repoSlug: string,
  ref: string,
  cwd: string
): ConventionReader {
  // A repo-relative path / dir + the ref go into a URL — encode each so a path with a
  // space or a special char (`docs/a b.md`, `feature/x`) can't corrupt the request or
  // smuggle extra query params. Segments are encoded individually so `/` separators live.
  const encPath = (p: string): string =>
    p.split('/').map(encodeURIComponent).join('/');
  const encRef = encodeURIComponent(ref);
  // A probe MISS is the normal case (the gatherer walks candidate paths that mostly don't
  // exist) and stays silent — capture() no longer mirrors gh's stderr. Anything NON-404
  // (auth expiry, rate limit, network) surfaces ONCE per distinct message: this reader
  // degrades to null/[] by design, so a broken gh would otherwise read as "0/N gathered"
  // with no visible cause.
  const warned = new Set<string>();
  const warnUnlessExpectedMiss = (error: string): void => {
    if (/\bHTTP 404\b/.test(error)) return;
    const nl = error.indexOf('\n');
    const first = nl === -1 ? error : error.slice(0, nl);
    if (warned.has(first)) return;
    warned.add(first);
    console.error(`· conventions probe (gh): ${first}`);
  };
  // undefined = not asked yet · null = unavailable (probe every path) · else the index.
  let tree: RepoTreeIndex | null | undefined;
  const treeIndex = (): RepoTreeIndex | null => {
    if (tree !== undefined) return tree;
    tree = null;
    const cap = capture(
      'gh',
      ['api', `repos/${repoSlug}/git/trees/${encRef}?recursive=1`, '--jq', '{truncated, entries: [.tree[] | [.type, .path]]}'],
      cwd
    );
    if (!cap.ok) {
      // Same rule as a probe: a 404 (no such repo or ref) is silent, anything else is said once.
      warnUnlessExpectedMiss(cap.error);
      return tree;
    }
    try {
      const parsed = JSON.parse(cap.text) as { entries?: unknown; truncated?: unknown };
      const entries = Array.isArray(parsed.entries)
        ? parsed.entries.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string')
        : null;
      if (parsed.truncated !== false || !entries || entries.length !== (parsed.entries as unknown[]).length) {
        console.error(
          `· conventions: the repo tree at ${ref.slice(0, 12)} came back ${parsed.truncated === true ? 'truncated' : 'unreadable'} — probing each candidate path through the GitHub API instead (slower)`
        );
        return tree;
      }
      tree = repoTreeIndex(entries);
      console.error(
        `· conventions: listed the repo tree at ${ref.slice(0, 12)} once (${entries.length} entries) — a candidate path it does not hold costs no API call`
      );
    } catch {
      console.error(
        `· conventions: the repo tree at ${ref.slice(0, 12)} came back unreadable — probing each candidate path through the GitHub API instead (slower)`
      );
    }
    return tree;
  };
  return {
    async read(rel, maxBytes) {
      // A path the tree does not hold as a blob (missing, a directory, a submodule) is the
      // contents API's null without asking it.
      const index = treeIndex();
      if (index) {
        // A path the tree cannot be asked about (repoTreePath → null) goes to the API, as before.
        const p = repoTreePath(rel);
        if (p !== null && !index.blobs.has(p)) return null;
      }
      // `.type=="file"` guard: the contents API returns an ARRAY for a directory (and an
      // object for a file). Only a FILE object carries `.content` — for anything else emit
      // nothing (→ null) rather than base64-decoding a directory listing into garbage.
      const cap = capture(
        'gh',
        [
          'api',
          `repos/${repoSlug}/contents/${encPath(rel)}?ref=${encRef}`,
          '--jq',
          'if type=="object" and .type=="file" then .content else empty end',
        ],
        cwd
      );
      if (!cap.ok) {
        warnUnlessExpectedMiss(cap.error);
        return null;
      }
      if (!cap.text.trim()) return null;
      try {
        const decoded = Buffer.from(cap.text.replace(/\s/g, ''), 'base64').toString('utf8');
        if (maxBytes !== undefined && Buffer.byteLength(decoded, 'utf8') > maxBytes) {
          // Bound the returned content (drop a trailing partial multibyte char) so a huge
          // remote doc never sits whole in the heap past what the gatherer can emit.
          return Buffer.from(decoded, 'utf8').subarray(0, maxBytes).toString('utf8').replace(/�$/, '');
        }
        return decoded;
      } catch {
        return null;
      }
    },
    async list(dirRel) {
      // The tree answers a listing whole: the entries directly under the dir, in tree order.
      const index = treeIndex();
      if (index) {
        const p = repoTreePath(dirRel);
        if (p !== null) return (index.children.get(p) ?? []).filter((s) => s.endsWith('.md'));
      }
      // A directory listing is an array; `.[].path` on a FILE (object) errors → non-zero
      // exit → [] (handled by !cap.ok), so listing a non-dir yields nothing, not garbage.
      const cap = capture(
        'gh',
        ['api', `repos/${repoSlug}/contents/${encPath(dirRel)}?ref=${encRef}`, '--jq', '.[].path'],
        cwd
      );
      if (!cap.ok) {
        warnUnlessExpectedMiss(cap.error);
        return [];
      }
      return cap.text
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => s.endsWith('.md'));
    },
  };
}

// Pick the reader for the diff source: gh (URL PR, at the PR head) else the local
// checkout (fs from the cwd's git root). null → gather nothing (non-repo cwd).
function buildConventionReader(
  cwd: string,
  ctx?: { ref: string; repoSlug: string }
): ConventionReader | null {
  if (ctx) return ghConventionReader(ctx.repoSlug, ctx.ref, cwd);
  const root = gitToplevel(cwd);
  return root ? fsConventionReader(root) : null;
}

// `--since`: the PR's new commits as a diff. Every failure is an error exit and never the whole-PR
// diff: a run that quietly reviewed everything would be paid for, and read, as a follow-up.
function resolveFollowUp(a: {
  cmd: string;
  cwd: string;
  headSha: string;
  prBaseSha: string;
  prDiff: string;
  repoSlug: string;
  since: string;
}): { code: number } | { diffText: string; followUp: FollowUp; prDiffText: string } {
  const fail = (why: string): { code: number } => {
    console.error(`ensemble-ai ${a.cmd}: ${why}`);
    return { code: 3 };
  };
  const label = (from: string, to: string): string => `\`gh api repos/${a.repoSlug}/compare/${sha7(from)}...${sha7(to)}\``;
  const compare = (from: string, to: string, how: string[]): ReturnType<typeof capture> =>
    capture('gh', ['api', `repos/${a.repoSlug}/compare/${from}...${to}`, ...how], a.cwd);
  const asDiff = ['-H', 'Accept: application/vnd.github.diff'];
  const answer = compare(a.since, a.headSha, ['--jq', COMPARE_RANGE_JQ]);
  if (!answer.ok) return fail(`${label(a.since, a.headSha)} failed: ${answer.error}`);
  const followUp = readCompareRange(answer.text, a.since);
  if ('error' in followUp) return fail(followUp.error);
  const { sinceSha } = followUp;
  const at = sha7(sinceSha);
  // The PR's diff at the EARLIER head. Empty: `since` is the branch point or a commit of the base
  // branch, and the range from there is the whole pull request.
  const earlier = compare(a.prBaseSha, sinceSha, asDiff);
  if (!earlier.ok) return fail(`${label(a.prBaseSha, sinceSha)} (diff) failed: ${earlier.error}`);
  if (!earlier.text.trim()) return fail(`${at} is not an earlier head of this pull request: it has no changes against the base`);
  const rangeDiff = compare(sinceSha, a.headSha, asDiff);
  if (!rangeDiff.ok) return fail(`${label(sinceSha, a.headSha)} (diff) failed: ${rangeDiff.error}`);
  const { diff, dropped, kept } = restrictToPrFiles(rangeDiff.text, a.prDiff, earlier.text);
  if (!diff.trim())
    return fail(`no author changes since ${at} (${dropped.length > 0 ? 'every file the range changes came from the base branch' : 'the commits after it change no file'})`);
  console.error(`· follow-up review: ${kept.length} of the pull request's files changed since ${at}${followUp.hasMerge ? ' · the range contains a merge' : ''}`);
  if (dropped.length > 0)
    console.error(
      `· follow-up review: ${dropped.length} file(s) in the range are in the pull request's diff neither at ${at} nor at ${sha7(a.headSha)}, so they came from the base branch and are NOT reviewed: ${dropped.slice(0, 10).map(clean).join(', ')}${dropped.length > 10 ? ` … +${dropped.length - 10} more` : ''}`
    );
  return { diffText: diff, followUp, prDiffText: a.prDiff };
}

// Turn the resolved diff-source SELECTION into the engine inputs, running the
// git/gh I/O each source needs. Returns a usage-error code (3) on any failure so
// the caller can return it directly.
function resolveSource(
  selection: DiffSourceSelection,
  cwd: string,
  stdinContent: string | undefined,
  cmd = 'review',
  since?: string
):
  | { code: number }
  | {
      // Where a `--pr <url>` review gathers its conventions from — the PR's repo at
      // its resolved head SHA (via gh). Absent for local/bare-PR sources, which
      // gather from the cwd's local checkout instead.
      conventionsCtx?: { ref: string; repoSlug: string };
      diffMode?: DiffMode;
      diffText?: string;
      // `--since`: `diffText` is only the range after this earlier head, and `prDiffText` is the PR's
      // whole diff — the one GitHub anchors comments against.
      followUp?: FollowUp;
      prDiffText?: string;
      headShaOverride?: string;
      // True ONLY when the diff is the cwd repo's OWN local state (commit/staged/
      // working-tree) — so a repo-local `.ensemble-ai/reviews` trail is safe to drop.
      // A URL PR (a DIFFERENT, possibly work/brain repo), a raw --diff-file, or piped
      // stdin has unknown provenance → left false → the trail defaults to a temp dir,
      // never written INTO the cwd repo. This is the trail fence keyed on the DIFF
      // SOURCE, not just cwd (a work PR reviewed from ~/brain must not trail into it).
      localRepoTrail?: boolean;
      // A URL PR reviews a DIFFERENT repo than the cwd. When its head SHA can't be
      // resolved (no gh ref to read conventions at), suppress the LOCAL-repo fallback:
      // gather NOTHING rather than the wrong repo's conventions.
      noLocalConventions?: boolean;
      // The PR's BASE SHA, resolved from the compare API alongside `headShaOverride` (the two are
      // resolved together or not at all). It is prompt context — the range `git diff <base>...<head>`
      // that the worktree seats and the holistic lens are told the change spans — and is
      // deliberately NOT fed to `acquireDiff`: the receipt's `baseSha` is part of the receipt KEY,
      // so populating it here would stale every PR-mode receipt on disk.
      prBaseSha?: string;
      // The PR's base BRANCH name (`.base.ref`) — lets the worktree fetch the base TIP beside the
      // head, so the gate can tell "pre-existing, already changed on the base since the branch
      // point" from a plain pre-existing (base drift, gate trail v12). Optional: absent ⇒ no fetch.
      prBaseRef?: string;
      staged?: boolean;
      workingTree?: boolean;
    } {
  switch (selection.kind) {
    case 'pr': {
      // A gh capture → the case's engine inputs (the PR diff, optionally SHA-bound via
      // `headShaOverride`), or a usage-error code for a failed/empty fetch. Centralizes
      // the ok/empty checks so every PR fetch path below is a single `return`.
      const prResult = (
        cap: ReturnType<typeof capture>,
        label: string,
        headShaOverride?: string
      ):
        | { code: number }
        | { diffMode: DiffMode; diffText: string; headShaOverride?: string } => {
        if (!cap.ok) {
          console.error(`ensemble-ai ${cmd}: \`${label}\` failed: ${cap.error}`);
          return { code: 3 };
        }
        if (!cap.text.trim()) {
          console.error(`ensemble-ai ${cmd}: PR #${selection.pr} has an empty diff`);
          return { code: 3 };
        }
        return { diffMode: 'pr', diffText: cap.text, headShaOverride };
      };

      // A URL PR carries owner/repo → fetch the diff BOUND to the exact head SHA via
      // the compare API: one `gh api pulls/<N>` reads the PR's base+head SHAs, then
      // `gh api compare/<base>...<head>` returns EXACTLY that range's diff. So the
      // receipt's headSha provably matches the reviewed bytes — no TOCTOU between a
      // `gh pr diff` and a separate head read (the compare diff is byte-identical to
      // `gh pr diff`). Works from ANY cwd. Any gh failure degrades to an unbound
      // `gh pr diff -R` (generic head label). A bare integer keeps `gh pr diff <N>`
      // against the cwd's repo, unchanged (no SHA binding).
      if (selection.owner && selection.repo) {
        const repoSlug = `${selection.owner}/${selection.repo}`;
        const meta = capture(
          'gh',
          [
            'api',
            `repos/${repoSlug}/pulls/${selection.pr}`,
            '--jq',
            '{base: .base.sha, baseRef: .base.ref, head: .head.sha}',
          ],
          cwd
        );
        let baseSha: string | undefined;
        let baseRef: string | undefined;
        let headSha: string | undefined;
        if (meta.ok) {
          try {
            const o = JSON.parse(meta.text) as { base?: unknown; baseRef?: unknown; head?: unknown };
            if (typeof o.base === 'string' && o.base.trim()) baseSha = o.base.trim();
            if (typeof o.baseRef === 'string' && o.baseRef.trim()) baseRef = o.baseRef.trim();
            if (typeof o.head === 'string' && o.head.trim()) headSha = o.head.trim();
          } catch {
            /* unresolved → fall through to the unbound gh pr diff below */
          }
        }
        if (baseSha && headSha) {
          const label = `gh api repos/${repoSlug}/compare/${baseSha.slice(0, 7)}...${headSha.slice(0, 7)}`;
          const cmp = capture(
            'gh',
            [
              'api',
              `repos/${repoSlug}/compare/${baseSha}...${headSha}`,
              '-H',
              'Accept: application/vnd.github.diff',
            ],
            cwd
          );
          const r = prResult(cmp, label, headSha);
          // A URL PR review gathers conventions from the PR repo at its BASE SHA — the maintained
          // branch the PR targets, NEVER the PR head. Conventions are an INSTRUCTION channel: the
          // gathered text lands verbatim in every seat's prompt, so reading them at the head would
          // let a PR author add a `CLAUDE.md` and address the reviewers directly. The base ref is
          // the repo owner's text; the head is the contributor's. (The worktree strip removes the
          // same files from the checkout — belt and braces, see worktree.ts stripAgentInstructions.)
          if ('code' in r) return r;
          const bound = { ...r, conventionsCtx: { ref: baseSha, repoSlug }, prBaseSha: baseSha, ...(baseRef ? { prBaseRef: baseRef } : {}) };
          if (since === undefined) return bound;
          const range = resolveFollowUp({ cmd, cwd, headSha, prBaseSha: baseSha, prDiff: r.diffText, repoSlug, since });
          return 'code' in range ? range : { ...bound, ...range };
        }
        if (since !== undefined) {
          console.error(
            `ensemble-ai ${cmd}: --since needs the PR's base and head SHAs, and they could not be resolved (${meta.ok ? 'the answer held none' : meta.error})`
          );
          return { code: 3 };
        }
        // SHAs unresolved → unbound `gh pr diff -R` (no SHA binding, generic label). A
        // URL PR reviews a DIFFERENT repo than the cwd, so its conventions must come ONLY
        // from the PR repo — but with no resolved head SHA there is no ref to read them
        // at. Suppress the local-repo fallback: EMPTY conventions, never the wrong repo's.
        const label = `gh pr diff ${selection.pr} -R ${repoSlug}`;
        const cap = capture(
          'gh',
          ['pr', 'diff', String(selection.pr), '-R', repoSlug],
          cwd
        );
        const r = prResult(cap, label);
        return 'code' in r ? r : { ...r, noLocalConventions: true };
      }

      // Bare integer PR: the cwd's repo, current head — unchanged (no SHA binding).
      const label = `gh pr diff ${selection.pr}`;
      const cap = capture('gh', ['pr', 'diff', String(selection.pr)], cwd);
      return prResult(cap, label);
    }
    case 'diff-file': {
      let text: string;
      try {
        text = fs.readFileSync(String(selection.diffFile), 'utf8');
      } catch (e) {
        console.error(
          `ensemble-ai ${cmd}: cannot read --diff-file: ${(e as Error).message}`
        );
        return { code: 3 };
      }
      if (!text.trim()) {
        console.error(
          `ensemble-ai ${cmd}: --diff-file ${selection.diffFile} is empty`
        );
        return { code: 3 };
      }
      return { diffText: text };
    }
    case 'stdin':
      return { diffText: stdinContent };
    case 'staged':
      return { localRepoTrail: true, staged: true };
    case 'working-tree':
      return { localRepoTrail: true, workingTree: true };
    case 'commit':
      return { localRepoTrail: true };
  }
}

// True iff any COMPLETED reviewer surfaced a HIGH finding — the gate signal.
function hasHighFinding(reviews: StoredReview[]): boolean {
  return reviews.some(
    (r) =>
      r.terminalState === 'reviewed' &&
      r.findings.some((f) => f.severity === 'high')
  );
}

// The per-reviewer one-line tally for the gate-friendly summary, e.g. `codex 1H/2M`,
// `grok 2H`, `codex clean`, `grok failed`.
function reviewerTally(r: StoredReview): string {
  const id = r.reviewerId ?? r.reviewer.vendor;
  if (r.terminalState !== 'reviewed') return `${id} failed`;
  const counts: Record<Severity, number> = { high: 0, low: 0, medium: 0 };
  for (const f of r.findings) counts[f.severity]++;
  const parts = SEVERITY_ORDER.filter((s) => counts[s] > 0).map(
    (s) => `${counts[s]}${SEVERITY_LABEL[s][0]}`
  );
  return `${id} ${parts.length ? parts.join('/') : 'clean'}`;
}

// `codex 1H/2M · grok 2H · receipt sha256:abc…` — one line a gate/log can grep.
function oneLineSummary(result: ReviewModeResult): string {
  const tallies = result.reviews.map(reviewerTally).join(' · ');
  const receipt = result.receipt
    ? `receipt ${result.receipt.diffDigest.slice(0, 19)}…`
    : 'receipt none';
  return `${tallies} · ${receipt}`;
}

// One finding line: `file:line  title`, with a `[class]` security-class tag prepended
// in the security profile (the reviewer's own leading [tag] is stripped to avoid
// duplication, then re-rendered from the canonical class).
function findingLine(
  f: StoredReview['findings'][number],
  profile: ReviewProfile
): string {
  const ref = evidenceRef(f.evidence.file, f.evidence.line, clean);
  if (profile === 'security') {
    const cls = classifySecurityFinding(f);
    return `       [${cls}] ${ref}  ${clean(stripSecurityTag(f.title))}`;
  }
  return `       ${ref}  ${clean(f.title)}`;
}

// Per-reviewer findings grouped by severity (HIGH → MED → LOW), each line carrying
// its file:line evidence so a finding is actionable straight from stdout.
function reviewerBlock(r: StoredReview, profile: ReviewProfile): string[] {
  const id = r.reviewerId ?? r.reviewer.vendor;
  const out: string[] = [];
  out.push('');
  out.push(
    `  ── ${id} [${r.reviewer.vendor} · ${r.reviewer.model}] — ${r.terminalState} ──`
  );
  if (r.terminalState !== 'reviewed') {
    out.push(`     ${clean(r.summary).slice(0, 200)}`);
    return out;
  }
  if (r.findings.length === 0) {
    out.push('     no findings');
    return out;
  }
  for (const sev of SEVERITY_ORDER) {
    const group = r.findings.filter((f) => f.severity === sev);
    if (group.length === 0) continue;
    out.push(`     ${SEVERITY_LABEL[sev]}`);
    for (const f of group) out.push(findingLine(f, profile));
  }
  return out;
}

// The local dependency-surface block (security profile only): manifest changes +
// risky imports drawn straight from the diff. Surfaced even when empty so a reader
// sees the check ran and found nothing.
function depSurfaceBlock(d: DepSurfaceResult): string[] {
  const out: string[] = ['  dependency surface:'];
  if (d.manifests.length === 0 && d.riskyImports.length === 0) {
    out.push('     none — no manifest changes or risky imports in the diff');
    return out;
  }
  for (const m of d.manifests) {
    const kind = m.isLockfile ? 'lockfile' : 'manifest';
    out.push(`     ${kind} ${m.label}: ${clean(m.path)} (+${m.added} line(s))`);
    for (const s of m.samples) out.push(`         + ${clean(s).slice(0, 100)}`);
  }
  for (const r of d.riskyImports) {
    out.push(`     risky [${r.cls}] ${r.label} — ${evidenceRef(r.path, r.line, clean)}`);
  }
  return out;
}

function printSummary(result: ReviewModeResult, profile: ReviewProfile, followUp?: FollowUp): void {
  const a = result.acquired;
  const out: string[] = [];
  out.push('');
  out.push(`ensemble-ai ${profile === 'security' ? 'security' : 'review'} — ${a.mode} mode`);
  if (a.repoId) out.push(`  repo:    ${a.repoId}`);
  if (a.baseRef) out.push(`  base:    ${a.baseRef} (${a.baseSha ?? '?'})`);
  out.push(`  head:    ${a.headSha}`);
  if (followUp) out.push(`  since:   FOLLOW-UP review — only the changes ${sha7(followUp.sinceSha)}...${sha7(a.headSha)}, not the whole pull request`);
  out.push(`  digest:  ${a.canonicalDigest}`);
  out.push(`  files:   ${coverageCounts(a.coverage)}`);
  for (const f of a.coverage.files.filter((x) => !x.included)) {
    out.push(`             ${omittedLine({ kind: f.kind, path: f.path, reason: f.omitReason })}`);
  }
  // A review in PARTS (chunks.ts): say so where the files line is, with each part's label and
  // size, so a reader of the summary knows the seats read N packets, not one.
  // (`plan` is read defensively: a consumer that rebuilds a ReviewModeResult from an older trail
  // has no plan, and the summary must still print.)
  const plan = a.plan as AcquiredDiff['plan'] | undefined;
  if (plan && plan.chunks.length > 1) {
    out.push(
      `  parts:   ${plan.chunks.length} (ceiling ${plan.ceilingBytes.toLocaleString('en-US')} bytes per part) — every seat reviewed each part; one gate judged them together`
    );
    for (const c of plan.chunks) {
      out.push(`             part ${c.index}: ${c.label} — ${c.paths.length} file(s), ${c.bytes.toLocaleString('en-US')} bytes`);
    }
    if (plan.overflow.length > 0) {
      out.push(`             ⚠ ${plan.overflow.length} file(s) past the part limit were NOT reviewed (listed above as over-limit; raise --max-chunks)`);
    }
    out.push('             overview: coverage-overview.md + chunks.json in the trail dir');
  }
  if (result.conventionManifest && result.conventionManifest.files.length > 0) {
    out.push(...renderConventionManifest(result.conventionManifest));
  }
  const ss = result.secretScan;
  if (
    ss.sensitivePaths.length ||
    ss.sensitivePathsTracked.length ||
    ss.inlineSecrets.length ||
    ss.inlineSecretsOmitted.length ||
    ss.inlineSecretsAllowlisted.length
  ) {
    const omitted = ss.inlineSecretsOmitted.length
      ? ` · ${ss.inlineSecretsOmitted.length} inline in omitted file(s), not transmitted`
      : '';
    const allowlisted = ss.inlineSecretsAllowlisted.length
      ? ` · ${ss.inlineSecretsAllowlisted.length} inline allowlisted by the repo's .gitleaks.toml`
      : '';
    const tracked = ss.sensitivePathsTracked.length
      ? ` · ${ss.sensitivePathsTracked.length} sensitive path(s) already at the base, not blocking`
      : '';
    out.push(
      `  secrets: ${ss.sensitivePaths.length} sensitive path(s), ${ss.inlineSecrets.length} inline${ss.overridden ? ' (overridden)' : ''}${omitted}${allowlisted}${tracked}`
    );
    for (const p of ss.sensitivePathsTracked) out.push(`             at-base path: ${p.path} (${p.label})`);
    for (const s of ss.inlineSecretsOmitted) out.push(`             omitted-file hit: ${s.path} (${s.label})`);
    for (const s of ss.inlineSecretsAllowlisted) out.push(`             allowlisted hit: ${s.path} (${s.label})`);
  }
  if (result.depSurface) out.push(...depSurfaceBlock(result.depSurface));
  if (result.blocked) {
    out.push(`  BLOCKED: ${result.blockedReason}`);
    console.error(out.join('\n'));
    return;
  }
  for (const r of result.reviews) out.push(...reviewerBlock(r, profile));
  out.push('');
  if (result.receipt) {
    out.push(`  receipt: ${result.receiptPath}`);
    const peers = result.receipt.peerReviewers ?? [];
    const peerNote = peers.length
      ? ` · peers: ${peers.map((p) => `${p.id} ${p.state}`).join(', ')}`
      : '';
    out.push(
      `           completed: ${result.receipt.completed.join(', ')} · vendors: ${result.receipt.vendors.join(', ')}${peerNote}`
    );
  } else {
    out.push(`  receipt: none — ${result.receiptError ?? 'not qualified'}`);
  }
  out.push('');
  out.push(`  ${oneLineSummary(result)}`);
  out.push('');
  console.log(out.join('\n'));
}

// A bare positional GitHub PR URL is sugar for `--pr <url>` — so a PR can be reviewed
// with just `ensemble-ai review <url>` from any dir. Route ONLY a URL (something with a
// URL scheme); a bare number stays ambiguous with a path and is refused. Enforce it
// doesn't collide with an explicit --pr or a second positional. Returns the effective
// `--pr` source string (which selectDiffSource then validates), or a usage error.
function resolvePositionalPr(
  positionals: string[],
  prFlag: string | undefined,
  cmd: string
): { error: string } | { pr: string | undefined } {
  if (positionals.length === 0) return { pr: prFlag };
  if (positionals.length > 1) {
    return {
      error: `too many arguments (expected at most one GitHub PR URL): ${positionals.join(' ')}`,
    };
  }
  const arg = positionals[0].trim();
  if (!/^https?:\/\//i.test(arg)) {
    return {
      error: `unexpected argument "${arg}" — a positional accepts only a GitHub PR URL (https://github.com/<owner>/<repo>/pull/<N>); use \`${cmd} --pr <N>\` for a PR number`,
    };
  }
  if (prFlag !== undefined) {
    // "URL", not "PR URL": at this point arg has only passed the scheme check; whether
    // it's a *valid* PR URL is decided later in parsePrUrl. Two sources is the error here.
    return { error: 'choose at most ONE diff source — got a positional URL AND --pr' };
  }
  return { pr: arg };
}

// The ONE diff-source resolution shared by `review`, `security`, and `diff`: fold a
// bare positional PR URL into `--pr`, assemble the source flags, gate stdin, run the
// PURE selector, then perform the git/gh I/O the chosen source needs. Returns the
// engine inputs, or an exit code (3) already reported to stderr. Kept in one place so
// the three commands can't drift on what "the diff under review" means.
function resolveDiffSourceForCommand(
  values: Record<string, string | boolean | undefined>,
  positionals: string[],
  cmd: string,
  cwd: string
):
  | { code: number }
  | (Exclude<ReturnType<typeof resolveSource>, { code: number }> & {
      // The PR a `--post-comment` would post to (from the SAME selection the review runs over),
      // or null for a non-PR source. Computed here so the review command can refuse `--post-comment`
      // upfront without re-deriving the selection.
      postTarget: PostTarget | null;
    }) {
  // A bare positional PR URL (`<cmd> <url>`) is sugar for `--pr <url>`.
  const positionalPr = resolvePositionalPr(
    positionals,
    typeof values.pr === 'string' ? values.pr : undefined,
    cmd
  );
  if ('error' in positionalPr) {
    console.error(`ensemble-ai ${cmd}: ${positionalPr.error}`);
    return { code: 3 };
  }

  // At most one explicit flag (--pr/--staged/--working-tree/--diff-file), else a piped
  // diff, else the default current-branch range.
  const sourceFlags = {
    diffFile: typeof values['diff-file'] === 'string' ? values['diff-file'] : undefined,
    pr: positionalPr.pr,
    staged: Boolean(values.staged),
    workingTree: Boolean(values['working-tree']),
  };
  // Only consume stdin when NO explicit source is set — otherwise a CI shell that
  // leaves stdin attached to a pipe would BLOCK reading input the run never uses.
  // Nor under --since, which takes no source but a PR URL.
  const since = typeof values.since === 'string' ? values.since.toLowerCase() : undefined;
  const stdinContent = hasExplicitSource(sourceFlags) || since !== undefined ? undefined : readStdinIfPiped();
  const selection = selectDiffSource({ ...sourceFlags, stdinPiped: stdinContent !== undefined });
  if (isDiffSourceError(selection)) {
    console.error(`ensemble-ai ${cmd}: ${selection.error}`);
    return { code: 3 };
  }
  if (since !== undefined && !(selection.kind === 'pr' && selection.owner && selection.repo)) {
    console.error(`ensemble-ai ${cmd}: ${SINCE_NEEDS_PR_URL}`);
    return { code: 3 };
  }
  const resolved = resolveSource(selection, cwd, stdinContent, cmd, since);
  if ('code' in resolved) return resolved;
  return { ...resolved, postTarget: postTargetFromSelection(selection) };
}

// THE ONE `gh` exec seam — shared by `--post-comment`, `--stage`, and `push-fence`: run
// `gh <args>` with an optional body on stdin. Injectable at the call sites' boundary (stageReview
// takes a GhRunner, postReviewComment a PostRunner) so every state machine over it is unit-tested
// without spawning gh. gh absent (ENOENT), unauthenticated, or a failed call all RETURN
// {ok:false} with a clear message — no caller throws. The stderr excerpt is bounded so a huge gh
// error can't become a multi-MB warning line.
function ghRunner(cwd: string): GhRunner {
  return (args, input) => {
    try {
      const text = execFileSync('gh', args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 120_000,
        ...(input !== undefined ? { input } : {}),
      });
      return { ok: true, text };
    } catch (e) {
      const err = e as { code?: string; message?: string; stderr?: Buffer | string };
      if (err.code === 'ENOENT') {
        return { error: 'the `gh` CLI is not on PATH — install GitHub CLI and run `gh auth login`', ok: false };
      }
      const stderr = err.stderr ? String(err.stderr).trim().slice(0, 500) : '';
      return { error: stderr || err.message || 'gh failed', ok: false };
    }
  };
}

// `--post-comment`'s exec: `gh pr comment … --body-file -` with the rendered comment on gh's
// stdin. Only the SUCCESS mapping differs from the seam above — gh prints the created comment's
// URL, which the confirmation line surfaces. postReviewComment turns a failure into a loud warning
// and never throws, so posting can never change the review's exit code.
function ghPostRunner(cwd: string): PostRunner {
  const gh = ghRunner(cwd);
  return (args, body) => {
    const res = gh(args, body);
    if (!res.ok) return res;
    const url = res.text
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();
    return url && /^https?:\/\//.test(url) ? { ok: true, url } : { ok: true };
  };
}

// The PR's OWN description — title + body — for the packet's `directive` slot: the author's stated
// intent, which a diff alone never carries. Without it a reviewer must infer scope from the code
// and can end up asserting a deliberate change is unsanctioned; with it the intent is text the
// reviewer can read. Best-effort by design: this is CONTEXT, never evidence, so a gh failure
// degrades to no directive (loudly, at the call site) and never blocks the review. An empty body is
// fine — the title alone is a directive. Bounded by PACKET_BUDGETS.objective downstream.
function fetchPrDirective(
  target: PostTarget,
  cwd: string
): { directive: string } | { error: string } {
  const res = ghRunner(cwd)([
    'pr',
    'view',
    String(target.pr),
    ...(target.repoSlug ? ['-R', target.repoSlug] : []),
    '--json',
    'title,body',
  ]);
  if (!res.ok) return { error: res.error };
  let parsed: { body?: unknown; title?: unknown };
  try {
    parsed = JSON.parse(res.text) as { body?: unknown; title?: unknown };
  } catch {
    return { error: 'gh returned an unparseable JSON payload' };
  }
  const title = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  const body = typeof parsed.body === 'string' ? parsed.body.trim() : '';
  const directive = `${title}\n\n${body}`.trim();
  return directive ? { directive } : { error: 'the PR carries no title or description' };
}

// The cwd repo's `owner/repo`, resolved the way `gh` itself would. `''` ⇒ not a GitHub repo, or gh
// failed; every caller treats that as "could not resolve" and refuses.
function repoSlugFromCwd(gh: GhRunner): string {
  const res = gh(['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner']);
  return res.ok ? res.text.trim() : '';
}

// What is already written on the PR (modes/review/pr-conversation.ts) — for the GATE alone, so a point
// a thread already makes is not posted a second time. Best-effort: a gh failure is ONE loud line, and
// the gate runs without the clause. Undefined ⇒ nothing to show it.
function fetchConversation(target: PostTarget, cwd: string): PrConversation | undefined {
  const gh = ghRunner(cwd);
  const res = fetchPrConversation({ gh, pr: target.pr, repoSlug: target.repoSlug ?? repoSlugFromCwd(gh) });
  if (!res.ok) {
    console.error(
      `· ⚠ PR discussion: unavailable (${clean(res.error)}) — gating WITHOUT it, so no finding can be marked as already raised`
    );
    return undefined;
  }
  console.error(`· PR discussion: ${describeConversation(res.conversation)} — for the gate only`);
  return res.conversation;
}

// The two PR inputs a re-judged run needs again, because the trail does not pin what the gate may only
// read live: the author's own title + body, and the discussion. `regate` and both `reseat` paths take
// them here, so a union is never judged on fewer inputs than the review's gate had. Each is best-effort
// and LOUD, exactly the review's posture.
function fetchRegateInputs(
  ref: { owner: string; pr: number; repo: string },
  opts: { conversation: boolean }
): { conversation?: PrConversation; directive?: string } {
  const target: PostTarget = { pr: ref.pr, repoSlug: `${ref.owner}/${ref.repo}` };
  const fetched = fetchPrDirective(target, process.cwd());
  if ('error' in fetched)
    console.error(`· directive: PR #${ref.pr} description unavailable (${fetched.error}) — regating WITHOUT the author's stated intent`);
  const conversation = opts.conversation ? fetchConversation(target, process.cwd()) : undefined;
  return { ...(conversation ? { conversation } : {}), ...('directive' in fetched ? { directive: fetched.directive } : {}) };
}

// GitHub's own vocabulary for an owner login / repo name. `owner` and `repo` are interpolated into
// a `gh api repos/<owner>/<repo>/…` path, so a segment like `..` would traverse to a different
// endpoint. Validated here rather than trusted from a pasted URL.
const REPO_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// A staged review addresses the GitHub API by `owner/repo`, which a bare `--pr <N>` does not carry
// (it targets the cwd's repo). Null ⇒ report and refuse.
function resolveStageTarget(target: PostTarget, gh: GhRunner): StageTarget | null {
  const parts = (target.repoSlug ?? repoSlugFromCwd(gh)).split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  return REPO_SEGMENT_RE.test(owner) && REPO_SEGMENT_RE.test(repo) ? { owner, pr: target.pr, repo } : null;
}

// GateSeat → the footer's resolved seat: model/effort with the 'default' sentinel spelled out
// (a resolved-but-'default' model is the built-in Opus), the stated advisor (absent = inherited),
// plus the per-field source for provenance.
export function toCommentGateSeat(seat: GateSeat): CommentGateSeat {
  // Reuse the reviewer layer's model-label rule (resolve to the configured model, else the
  // built-in `opus`) so the footer's seat model can't drift from the reviewer's own label.
  const model = claudeModelLabel(seat.config);
  const effort =
    seat.config.effort && seat.config.effort !== 'default' ? seat.config.effort : 'default';
  return {
    ...(seat.config.advisor === undefined ? {} : { advisor: seat.config.advisor }),
    effort,
    effortSource: seat.effortSource,
    model,
    modelSource: seat.modelSource,
  };
}

// The review's earned exit code, factored out of reviewCommand so `--post-comment` can be GATED
// on it and provably cannot change it. Owns the FULL precedence 2 > 1 > 4 > 0 — including
// `blocked` → 2 — so it returns the right code for ANY result and can't be mis-ordered by a
// caller. Emits the reviewer-incomplete stderr line (exit 1) as a side effect, verbatim from the
// inlined logic it replaced — the gate contract is unchanged.
function reviewExitCode(opts: {
  claudeLayer: ClaudeLayerResult | null;
  claudeLayerCrashed: boolean;
  claudeLayerExpected: boolean;
  cmd: string;
  highGate: ReturnType<typeof resolveHighGate>;
  noFailOnHigh: boolean;
  // Core seats the CALLER accepts losing (`--optional-reviewers`, validated against the roster).
  optionalReviewers: readonly ReviewerId[];
  result: ReviewModeResult;
}): number {
  const {
    claudeLayer,
    claudeLayerCrashed,
    claudeLayerExpected,
    cmd,
    highGate,
    noFailOnHigh,
    optionalReviewers,
    result,
  } = opts;
  // 2 = the diff was secret-scan BLOCKED — a hard stop; no trustworthy review ran, so it
  // outranks everything below.
  if (result.blocked) return 2;
  // 1 = a REQUIRED reviewer failed to complete (crash / timeout / no parse) — the review is
  // not trustworthy, so this outranks the findings gate below. A seat the caller listed in
  // `--optional-reviewers` is exempt: its failure is printed loudly and the run stands on the
  // seats that completed. Born of incident 2026-09-28: one vendor's usage balance ran dry, and
  // every review died on that single seat while the other core seat, the claude producer, the
  // lens and the gate had all completed — the operator could not post one verified finding.
  // Matching is by the persisted `reviewerId`; a review without one cannot be claimed optional.
  const isOptional = (r: StoredReview): boolean =>
    r.reviewerId !== undefined && optionalReviewers.includes(r.reviewerId);
  const dead = result.reviews.filter((r) => r.terminalState !== 'reviewed');
  if (dead.some((r) => !isOptional(r))) return 1;
  // No core review at all is exit 1 ONLY when nothing else was expected to review: a claude-only
  // roster (`--reviewers claude`) has zero core reviews by design and is judged below on the
  // Opus reviewer like any other run.
  if (result.reviews.length === 0 && !claudeLayerExpected) return 1;
  for (const r of dead) {
    console.error(
      `ensemble-ai ${cmd}: ⚠ optional reviewer ${r.reviewerId} failed (${clean(r.summary).slice(0, 200)}) — the run continues WITHOUT it; this is NOT a full ${result.reviews.length + (claudeLayerExpected ? 1 : 0)}-reviewer pass`
    );
  }
  // The cold Opus (claude) reviewer is DEFAULT-ON — a THIRD reviewer, not an optional
  // extra. If it was in the roster but did NOT complete, the review is INCOMPLETE.
  // `--no-fail-on-high` does NOT suppress this — it only gates HIGH findings.
  if (claudeLayerExpected) {
    const claudeReviewed = claudeLayer?.claudeReview?.ok === true;
    if (!claudeReviewed) {
      const why = claudeLayer?.claudeReview
        ? clean(claudeLayer.claudeReview.summary).slice(0, 200)
        : claudeLayerCrashed
          ? 'the Opus review layer crashed'
          : 'the Opus review layer did not run to completion';
      console.error(
        `ensemble-ai ${cmd}: reviewer claude failed (${why}) — review INCOMPLETE: the codex/grok core completed, the Opus reviewer did not, so this is NOT a full 3-reviewer pass`
      );
      return 1;
    }
  }
  // A run must stand on at least ONE completed reviewer: with every core seat optional and every
  // one of them dead, "nothing required failed" is not "something reviewed" — the gate judged an
  // empty roster. Exit 1, never a clean 0 for a change no reviewer saw.
  if (dead.length === result.reviews.length && !claudeLayerExpected) {
    console.error(
      `ensemble-ai ${cmd}: no reviewer completed — every optional seat failed and no other reviewer ran; review INCOMPLETE`
    );
    return 1;
  }
  // 4 = the findings GATE: a completed review surfaced a HIGH — from ANY of the three reviewers
  // (codex + grok + the cold Opus voice). The gate's DISMISS-ONLY authority may drop a HIGH ONLY
  // when it is a citation-validated `false` under ACTIVE authority AND the trail durably wrote.
  // Fail-closed by IDENTITY, not count (see the detectedHighIds reconstruction below).
  if (
    !noFailOnHigh &&
    (hasHighFinding(result.reviews) || claudeLayerHasHigh(claudeLayer))
  ) {
    const detectedHighIds: string[] = [];
    for (const r of result.reviews) {
      if (r.terminalState !== 'reviewed') continue;
      const voiceId = r.reviewerId ?? r.reviewer.vendor;
      r.findings.forEach((f, i) => {
        if (f.severity === 'high') detectedHighIds.push(`${voiceId}#${i + 1}`);
      });
    }
    if (claudeLayer?.claudeReview?.ok) {
      claudeLayer.claudeReview.findings.forEach((f, i) => {
        if (f.severity === 'high') detectedHighIds.push(`claude#${i + 1}`);
      });
    }
    const honoredDismissed = new Set(highGate.dismissedHighIds);
    const allHighsDismissed =
      detectedHighIds.length > 0 &&
      highGate.gatingHighIds.length === 0 &&
      detectedHighIds.every((id) => honoredDismissed.has(id));
    if (!allHighsDismissed) return 4;
  }
  return 0;
}

// Shared by `review` (profile 'code') and `security` (profile 'security'): both run
// the SAME engine + diff-source resolution + exit-code contract; the profile only
// swaps the reviewer framing, adds the dependency-surface flag, and labels the usage.
async function reviewCommand(
  args: string[],
  profile: ReviewProfile = 'code'
): Promise<number> {
  const usage = profile === 'security' ? SECURITY_USAGE : REVIEW_USAGE;
  const cmd = profile === 'security' ? 'security' : 'review';
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        'allow-sensitive': { type: 'boolean' },
        base: { type: 'string' },
        ceiling: { type: 'string' },
        'claude-effort': { type: 'string' },
        'convention-cap': { type: 'string' },
        'claude-model': { type: 'string' },
        conventions: { type: 'string' },
        cwd: { type: 'string' },
        'diff-file': { type: 'string' },
        'gate-dismissals': { type: 'boolean' },
        intent: { type: 'string' },
        'max-chunks': { type: 'string' },
        'gate-effort': { type: 'string' },
        'gate-model': { type: 'string' },
        'gate-vendor': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        holistic: { type: 'boolean' },
        'holistic-effort': { type: 'string' },
        'holistic-model': { type: 'string' },
        'no-ci-evidence': { type: 'boolean' },
        'no-claude': { type: 'boolean' },
        'no-conventions': { type: 'boolean' },
        'no-fail-on-high': { type: 'boolean' },
        'no-integration': { type: 'boolean' },
        'no-pr-conversation': { type: 'boolean' },
        'no-product': { type: 'boolean' },
        'product-docs': { type: 'string' },
        'product-effort': { type: 'string' },
        'product-model': { type: 'string' },
        'no-settle': { type: 'boolean' },
        'optional-reviewers': { type: 'string' },
        'verify-confirmed': { type: 'boolean' },
        out: { type: 'string' },
        'post-comment': { type: 'boolean' },
        pr: { type: 'string' },
        premise: { type: 'boolean' },
        repo: { type: 'string' },
        companion: { type: 'string' },
        reviewers: { type: 'string' },
        'run-id': { type: 'string' },
        sandbox: { type: 'string' },
        'shadow-gate': { type: 'boolean' },
        'shadow-gate-effort': { type: 'string' },
        since: { type: 'string' },
        stage: { type: 'boolean' },
        staged: { type: 'boolean' },
        'strict-high': { type: 'boolean' },
        'working-tree': { type: 'boolean' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai ${cmd}: ${(e as Error).message}`);
    console.error(usage);
    return 3;
  }
  if (values.help) {
    console.log(usage);
    return 0;
  }

  const cwd = values.cwd ? path.resolve(String(values.cwd)) : process.cwd();

  if (typeof values.since === 'string') {
    const why = sinceFlagError(values.since, {
      holistic: Boolean(values.holistic),
      product: Boolean(values['product-docs']) && !values['no-product'],
      security: profile === 'security',
    });
    if (why) {
      console.error(`ensemble-ai ${cmd}: ${why}`);
      return 3;
    }
  }

  const source = resolveDiffSourceForCommand(values, positionals, cmd, cwd);
  if ('code' in source) return source.code;

  // `--post-comment` / `--stage` are OPT-IN and PR-ONLY (publishing to GitHub is the review verb's
  // one outward action). Refuse UPFRONT — before running a full review — when the source has no PR
  // to post to, rather than reviewing for minutes and only then failing to post.
  const postComment = Boolean(values['post-comment']);
  const stage = Boolean(values.stage);
  for (const [flag, on] of [['--post-comment', postComment], ['--stage', stage]] as const) {
    if (on && !source.postTarget) {
      console.error(
        `ensemble-ai ${cmd}: ${flag} requires a PR diff source (--pr <N> or a PR URL) — ` +
          `the current source has no PR to post to. Re-run against a PR, or drop ${flag}.`
      );
      return 3;
    }
  }
  // `--stage` binds a review to a COMMIT. The pending review's `commit_id` and every inline line
  // anchor are only meaningful at the head SHA the diff was read at, and `stageReview`'s freshness
  // guard compares that SHA against the PR's live head. A bare `--pr <N>` fetches the diff with
  // `gh pr diff`, which carries NO commit identity — `acquireDiff` honestly labels its headSha
  // `gh pr diff (no local commit identity)` rather than inventing one, because re-reading the head
  // afterwards would be a TOCTOU (the head can move between the two calls). A PR URL binds the SHA
  // via the compare API; if that lookup fails it degrades to the same unbound fetch.
  //
  // Staging an unbound review would compare a label against a SHA and refuse with a fabricated "the
  // head moved" story — after reviewing for minutes. Refuse UPFRONT, and say what to do instead.
  if (stage && !source.headShaOverride) {
    console.error(
      `ensemble-ai ${cmd}: --stage needs a review bound to a commit, and this source has none — ` +
        '`gh pr diff` reports no head SHA, so there is nothing to anchor the inline comments to or ' +
        'to check the PR head against. Re-run with the full PR URL (`--pr https://github.com/o/r/pull/N`), ' +
        'which binds the diff to the exact head SHA via the compare API.'
    );
    return 3;
  }
  // The two outward actions are contradictory: `--post-comment` publishes immediately under the
  // user's account, `--stage` deliberately publishes NOTHING until they submit. Doing both would
  // silently defeat the staged review's whole point (posting authority).
  if (postComment && stage) {
    console.error(
      `ensemble-ai ${cmd}: choose ONE outward action — --stage stages a PENDING review that posts ` +
        'nothing until you submit it on GitHub, while --post-comment publishes a comment immediately.'
    );
    return 3;
  }
  // `--repo` = WORKTREE EVIDENCE MODE (spec §1). It materializes the PR head as a detached,
  // read-only worktree of a repo the user already has cloned, and hands it to every seat whose
  // sandbox qualifies. Two things are structurally required and neither can be invented:
  //   · the PR's `owner/repo` — the pre-flight PROVES the local checkout is that repo before any
  //     fetch, by comparing its remotes' fetch URLs (a bare `--pr <N>` carries no slug);
  //   · the head + base SHAs — materialization asserts `HEAD == headSha` before a seat runs, and
  //     the seats are told the exact `git diff <base>...<head>` range under review.
  // Both come from the compare API, which only a full PR URL reaches. Refuse UPFRONT otherwise,
  // rather than reviewing the packet while the caller believes they asked for whole-project
  // evidence — the exact silent downgrade the realized-evidence map exists to prevent.
  const repoFlag = typeof values.repo === 'string' ? values.repo : null;
  if (repoFlag && !(source.postTarget?.repoSlug && source.headShaOverride && source.prBaseSha)) {
    console.error(
      `ensemble-ai ${cmd}: --repo (worktree evidence mode) needs a PR bound to a commit — ` +
        're-run with the full PR URL (`--pr https://github.com/<owner>/<repo>/pull/<N>`), which ' +
        'carries the base repo to verify your checkout against and binds the base+head SHAs via ' +
        'the compare API. A bare `--pr <N>` or a local/raw diff source has neither, so there is ' +
        'nothing to fetch, nothing to assert HEAD against, and no repo identity to check.'
    );
    return 3;
  }

  // ONE worktree per run, opened here and reaped in the `finally` below. The reap removes the
  // owner-only temp parent (worktree + its private repo); nothing is registered in the user's shared
  // checkout, so there is no `git worktree prune` to run and a crash/SIGTERM leaks at most one temp
  // parent (spec §9, grok-f1). Every failure is a NAMED cause, never a generic "git failed".
  let companions: Companion[] = [];
  try {
    companions = parseCompanionFlags(typeof values.companion === 'string' ? values.companion.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
  } catch (e) {
    console.error(`ensemble-ai ${cmd}: ${(e as Error).message}`);
    return 3;
  }
  if (companions.length > 0 && !repoFlag) {
    console.error(`ensemble-ai ${cmd}: --companion needs --repo (companions are placed inside the worktree)`);
    return 3;
  }
  let worktree: WorktreeSession | null = null;
  if (repoFlag && source.postTarget && source.headShaOverride && source.prBaseSha) {
    console.error(`· materializing the PR head as a read-only worktree of ${repoFlag}…`);
    const opened = openWorktree({
      baseRef: source.prBaseRef ?? null,
      baseSha: source.prBaseSha,
      headSha: source.headShaOverride,
      pr: source.postTarget.pr,
      prSlug: source.postTarget.repoSlug as string,
      repoPath: repoFlag,
    });
    if (isPreflightError(opened)) {
      console.error(`ensemble-ai ${cmd}: --repo pre-flight failed [${opened.kind}] — ${opened.message}`);
      return 3;
    }
    worktree = opened;
    console.error(
      opened.baseTip
        ? `· base tip: ${opened.baseRef} @ ${opened.baseTip.slice(0, 12)} fetched beside the head — a pre-existing finding can say whether the base already changed its file`
        : `· base tip: not fetched${opened.baseRef ? ` (${opened.baseRef})` : ' (no base ref)'} — base-drift labels off this run`
    );
    // Companion repos (hugin spec doc-review-evidence §8): placed INSIDE the worktree before any
    // seat spawns, so every fenced seat reaches them through the one read root it already has.
    if (companions.length > 0) {
      try {
        const installed = installCompanions(worktree.dir, companions, worktree.headSha);
        for (const c of installed)
          console.error(`· companion ${c.name}: ${c.files} file(s) under .companions/${c.name}/${c.strippedInstructionFiles.length ? ` (${c.strippedInstructionFiles.length} instruction file(s) stripped)` : ''}`);
      } catch (e) {
        // ONLY a refused install (the PR committed something at `.companions`) is downgraded — LOUD
        // and not fatal: the seats review without companion context and the clause stays empty. A
        // missing/unreadable companion or an IO failure still fails the command, as it always did.
        if (!(e instanceof CompanionsRefusedError)) throw e;
        console.error(`· companions: ${e.message} — the review runs without companion context`);
      }
    }
  }

  try {
    return await runReviewPipeline({ cmd, cwd, postComment, profile, source, stage, values, worktree });
  } finally {
    worktree?.reap();
  }
}

// The diff source, already resolved + validated by reviewCommand.
type ResolvedSource = Exclude<
  ReturnType<typeof resolveDiffSourceForCommand>,
  { code: number }
>;

interface ReviewPipelineInput {
  cmd: string;
  cwd: string;
  postComment: boolean;
  profile: ReviewProfile;
  source: ResolvedSource;
  stage: boolean;
  values: Record<string, string | boolean | undefined>;
  // The run's worktree evidence, or null for a packet-mode review. BORROWED here: the caller owns
  // its lifetime, so nothing below may reap it.
  worktree: WorktreeSession | null;
}

// The review itself — everything after the source + worktree are settled. Factored out of
// reviewCommand so the worktree's `finally` reap wraps EVERY exit path of the pipeline, including
// an early usage return and an unexpected throw.
async function runReviewPipeline(input: ReviewPipelineInput): Promise<number> {
  const { cmd, cwd, postComment, profile, source, stage, values, worktree } = input;

  // Convention gathering: the reviewers see the repo's real md web (root + touched
  // packages + linked/swept docs). Off with --no-conventions; a fs reader for local
  // sources, a gh reader (PR head) for a `--pr <url>`.
  const noConventions = Boolean(values['no-conventions']);
  const conventionPaths = parseConventionPaths(values.conventions);
  // A URL PR whose head SHA couldn't be resolved must NOT borrow the LOCAL cwd's
  // conventions — that's a different repo. Gather NOTHING (with a note) instead.
  if (source.noLocalConventions && !noConventions) {
    console.error(
      "· conventions: skipped — a URL PR's head SHA was unresolvable, so its conventions can't be fetched and the local repo's belong to a DIFFERENT repo"
    );
  }
  // With a worktree, the conventions come out of the LOCAL clone at the PR's BASE ref
  // (gitConventionReader) — the same ref and the same tracked-files view the gh reader gives a URL
  // PR, without one API round-trip per candidate file (~25 min on a 411-file change). The clone
  // must actually hold the base commit; otherwise the gh reader stays, and says so.
  const gitConventions =
    !noConventions && !source.noLocalConventions && worktree && source.prBaseSha
      ? gitHasCommit(worktree.dir, source.prBaseSha)
        ? gitConventionReader(worktree.dir, source.prBaseSha)
        : null
      : null;
  if (!noConventions && !source.noLocalConventions && worktree && source.prBaseSha && !gitConventions) {
    console.error(
      `· conventions: the local clone does not hold the PR base ${source.prBaseSha.slice(0, 12)} — gathering through the GitHub API instead (slower)`
    );
  }
  if (gitConventions) console.error(`· conventions: reading from the local clone at the PR base ${source.prBaseSha?.slice(0, 12)}`);
  const conventionReader =
    noConventions || source.noLocalConventions
      ? null
      : (gitConventions ?? buildConventionReader(cwd, source.conventionsCtx));

  // Resolve the roster: the cross-vendor CORE (codex/grok — subset with `--reviewers`,
  // fail-closed on a typo) + whether the cold Opus (claude) reviewer + synthesis run
  // (DEFAULT-ON; `--no-claude` opts out). `claude` is a valid `--reviewers` id. "no
  // --reviewers" → the full default core; a typo can never silently narrow the policy
  // (which would also mint a receipt under a weaker policy). Fail closed.
  const noClaude = Boolean(values['no-claude']);
  // resolveReviewRoster owns the single trim/filter/dedup of these tokens (and the
  // fail-closed unknown-id check), so pass the raw split — don't normalize twice.
  const requestedReviewers =
    typeof values.reviewers === 'string'
      ? values.reviewers.split(',')
      : undefined;
  const roster = resolveReviewRoster(requestedReviewers, noClaude);
  if ('error' in roster) {
    console.error(`ensemble-ai ${cmd}: --reviewers "${values.reviewers}" — ${roster.error}`);
    return 3;
  }
  if (roster.core.length === 0) {
    // Said once, up front, where the run's header lands: this review has no cross-vendor seat.
    console.error(
      `ensemble-ai ${cmd}: claude-only roster — no cross-vendor seat runs; the Opus reviewer${values.holistic ? ', the holistic lens' : ''} and the gate are the second eyes, and no content-tied receipt will be minted`
    );
  }
  // Preserve the "no --reviewers → undefined → engine runs ALL configured core" contract;
  // an explicit list threads the resolved core subset.
  const reviewers: ReviewerId[] | undefined =
    requestedReviewers === undefined ? undefined : roster.core;
  // `--optional-reviewers`: the core seats whose failure the caller accepts (reviewExitCode).
  // Fail closed on the list itself — an unknown id, a non-core id (the claude producer is never
  // optional: it is the one reviewer an operator with no vendor credit still has), or a seat
  // `--reviewers` left off this run is a usage error, never a silent no-op.
  const optionalReviewers = resolveOptionalReviewers(values['optional-reviewers'], roster.core, cmd);
  if ('code' in optionalReviewers) return optionalReviewers.code;
  const runId = typeof values['run-id'] === 'string' ? values['run-id'] : genRunId();
  // The trail BASE dir. `--out` overrides; otherwise repo-local when reviewing the cwd
  // repo's OWN diff, else a temp dir (resolveTrailBase — the diff-source-keyed fence).
  // reviewDir appends the PATH-SANITIZED runId to get the actual per-run trail dir; it is
  // computed ONCE here so the packet writes (persistReview), the conventions manifest, the
  // pinned-input path, and the printed trail path all agree — and so `out` never itself
  // carries the runId, which is what double-nested `<runId>/<runId>` before.
  const out =
    typeof values.out === 'string'
      ? path.resolve(values.out)
      : resolveTrailBase(gitToplevel(cwd), source.localRepoTrail ?? false);
  const trailDir = reviewDir(out, runId);
  const ceiling = positiveCeiling(
    typeof values.ceiling === 'string' ? values.ceiling : undefined,
    cmd
  );
  if (typeof ceiling === 'object') return ceiling.code;
  const ceilingBytes = ceiling;
  const conventionCap = positiveCeiling(
    typeof values['convention-cap'] === 'string' ? values['convention-cap'] : undefined,
    cmd,
    '--convention-cap'
  );
  if (typeof conventionCap === 'object') return conventionCap.code;
  const maxChunks = positiveCount(
    typeof values['max-chunks'] === 'string' ? values['max-chunks'] : undefined,
    cmd,
    '--max-chunks'
  );
  if (typeof maxChunks === 'object') return maxChunks.code;

  // The Anthropic seats this command runs AFTER the core: the `claude` producer (default-on) and
  // the `gate`. They are part of the run's evidence INTENT — the gate is an evidence-bearing actor
  // (pin 1), not a neutral judge — so runReviewMode hashes them into the receipt's policy identity
  // even though it never spawns them. `--no-claude` runs neither.
  const peerSeats: EvidenceSeat[] = roster.claude ? [...HARNESS_SEATS] : [];

  // The packet's `directive` slot, filled on the PR path only (a working-tree/staged/stdin diff has
  // no stated intent to fetch). One extra `gh pr view` — best-effort: on failure the reviewers just
  // see the diff without the author's intent, which is the pre-existing behavior, so it degrades
  // rather than blocks. LOUD either way (the conventions-skip line above is the same posture): a
  // silently missing directive would be indistinguishable from a PR with no description.
  let directive: string | undefined;
  if (source.postTarget) {
    const fetched = fetchPrDirective(source.postTarget, cwd);
    if ('directive' in fetched) directive = fetched.directive;
    else
      console.error(
        `· directive: PR #${source.postTarget.pr} description unavailable (${fetched.error}) — reviewing the diff WITHOUT the author's stated intent`
      );
  }

  // STATED INTENT beyond the PR body (--intent <file>): tracker/spec text the HOST resolved — the
  // engine stays generic (no tracker API in here) and takes the bytes by path. Read once here,
  // pinned to the trail as intent.md below, handed to every packet seat (the packet's `intent`
  // section), every Anthropic stage and the gate. Unreadable or empty ⇒ LOUD and non-fatal,
  // exactly the directive's posture: a review without intent is the pre-existing behavior.
  let intent: string | undefined;
  if (typeof values.intent === 'string' && values.intent) {
    try {
      const text = fs.readFileSync(values.intent, 'utf8').trim();
      if (text) {
        intent = text;
        console.error(`· intent: ${text.length} chars from ${values.intent} — handed to every seat and the gate as a stated-intent section`);
      } else console.error(`· intent: ${values.intent} is empty — reviewing without stated intent beyond the PR description`);
    } catch (e) {
      console.error(`· intent: ${values.intent} unreadable (${(e as Error).message}) — reviewing without stated intent beyond the PR description`);
    }
  }

  // THE PRODUCT DOCS (--product-docs <file>): the documents the HOST resolved for this change, for
  // the PRODUCT seat alone (modes/review/product.ts) — read once here, handed to that seat whole,
  // and pinned by its stage as product-docs.md (the copy the gate verifies every quote against).
  // The seat runs only with ≥1 source in the file, worktree evidence, the gate on the roster, and no
  // --no-product. Anything else is ONE loud skip line and the review runs exactly as it would have
  // without the flag: never fatal, and never a seat whose quotes nobody could check.
  let productDocs: string | undefined;
  if (typeof values['product-docs'] === 'string' && values['product-docs']) {
    const file = values['product-docs'];
    let text: string | undefined;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      console.error(`· product: skipped — ${file} unreadable (${(e as Error).message}); product seat not spawned`);
    }
    if (text !== undefined) {
      const sources = indexProductDocs(text).sources;
      const why =
        sources.length === 0
          ? `${file} names no source (no "## <key> — <title>" line)`
          : values['no-product']
            ? '--no-product'
            : !worktree
              ? 'this run has no worktree evidence (--repo) — the seat opens the code behind every document claim or it does not run'
              : !roster.claude
                ? 'the claude layer is off (--no-claude) — no gate would check the document quotes'
                : null;
      if (why) console.error(`· product: skipped — ${why}; product seat not spawned`);
      else {
        productDocs = text;
        console.error(
          `· product docs: ${sources.length} source(s) from ${file} (${sources.map((src) => `${src.key}${src.stale ? ' STALE' : ''}`).join(', ')}) — handed to the product seat`
        );
      }
    }
  }

  // CI EVIDENCE (modes/review/ci-evidence.ts): the head commit's check runs + annotations + commit
  // statuses as DATA in the packet. PR path only (a local diff has no checks), default ON,
  // best-effort: a gh failure degrades to a named UNAVAILABLE section — never blocks the review.
  let ciEvidence: string | undefined;
  let ciEvidenceUnavailable: string | undefined;
  if (source.postTarget && !values['no-ci-evidence']) {
    const gh = ghRunner(cwd);
    const repoSlug = source.postTarget.repoSlug ?? repoSlugFromCwd(gh);
    const ci: CiEvidenceResult = repoSlug
      ? fetchCiEvidence({ gh, headSha: source.headShaOverride, pr: source.postTarget.pr, repoSlug })
      : { error: 'could not resolve the PR repo (owner/repo)', ok: false };
    if (ci.ok) {
      ciEvidence = ci.text;
      console.error(
        `· CI evidence: ${ci.checks} check run(s) (${ci.failed} failed) · ${ci.annotations} annotation(s) · ${ci.text.length.toLocaleString('en-US')} chars${ci.truncated ? ' (truncated)' : ''}`
      );
    } else {
      ciEvidenceUnavailable = ci.error;
      console.error(
        `· CI evidence: unavailable (${ci.error}) — reviewing without the head's check results`
      );
    }
  }
  // ONE resolution, ahead of BOTH consumers. The pair is mutually exclusive by contract, and
  // `runReviewMode` enforces that by treating "both supplied" as unavailable — while the worktree
  // producer renders whatever it is handed. Resolving here is what keeps the two from describing
  // the same run differently: the packet seats reading UNAVAILABLE while the one Claude producer
  // reads evidence the engine had already decided not to trust.
  const ciText = ciEvidenceUnavailable ? undefined : ciEvidence;

  // The Anthropic seats (the claude REVIEWER, the GATE, the holistic LENS) resolve from voices.json
  // HERE, before the paid core fan-out. An invalid `advisor` throws naming the seat (core/types
  // parseSeatAdvisor), and that must fail the run up front — exit 3, nothing billed — not after
  // codex/grok have reviewed, nor inside the layer's crash backstop, where a lens typo would take
  // the claude reviewer and the gate down with it. A seat the run will not spawn is not resolved:
  // `--no-claude` runs none of them, so reads none, and the lens resolves only with worktree evidence.
  //
  // The claude REVIEWER seat resolves like the gate: `--claude-model`/`--claude-effort` → the
  // voices.json `claude` entry → the built-in opus @ max. gate-seat.ts owns the chain and the WHY:
  // a headless seat must never inherit the interactive CLI's saved default (the 2026-07-23 fire
  // inherited a fresh `/model` switch to Fable 5 and the leg died on its cap).
  //
  // The GATE (synthesis) seat resolves INDEPENDENTLY of the `claude` reviewer voice: the
  // voices.json `gate` entry → the `claude` entry (model/effort only) → the built-in Opus default,
  // with `--gate-model`/`--gate-effort` overriding the file. A `cmd` on the gate seat is ignored
  // (the gate is always a read-only `claude -p` spawn); a junk entry warns + falls back. Warnings
  // surface on stderr so a mis-config is loud, never silent.
  //
  // The HOLISTIC lens: same chain — flag → voices.json `holistic` entry → the built-in default
  // (opus @ high). Resolved only when `--holistic` asks for the lens AND the run has a worktree: the
  // lens never spawns without one (resolveHolisticPlan), so `--holistic` without `--repo` reads no
  // `holistic` entry and still gets its loud skip from the layer.
  //
  // The PRODUCT seat: flag → voices.json `product` entry → opus @ high — resolved only when it will
  // run (productDocs is set only then), so a run without the flag reads no `product` entry.
  let anthropicSeats: { claude: GateSeat; gate: GateSeat; holistic?: ResolvedVoiceConfig; product?: ResolvedVoiceConfig } | null = null;
  if (roster.claude) {
    const warn = (m: string) => console.error(`· ${m}`);
    anthropicSeats = loadSeatsOrRefuse(() => ({
      claude: loadClaudeReviewerSeat(
        VOICES_FILE,
        {
          effort: typeof values['claude-effort'] === 'string' ? values['claude-effort'] : undefined,
          model: typeof values['claude-model'] === 'string' ? values['claude-model'] : undefined,
        },
        warn
      ),
      gate: loadGateSeat(
        VOICES_FILE,
        {
          effort: typeof values['gate-effort'] === 'string' ? values['gate-effort'] : undefined,
          model: typeof values['gate-model'] === 'string' ? values['gate-model'] : undefined,
          vendor: typeof values['gate-vendor'] === 'string' ? values['gate-vendor'] : undefined,
        },
        warn
      ),
      ...(values.holistic && worktree
        ? {
            holistic: loadHolisticSeat(
              VOICES_FILE,
              {
                effort: typeof values['holistic-effort'] === 'string' ? values['holistic-effort'] : undefined,
                model: typeof values['holistic-model'] === 'string' ? values['holistic-model'] : undefined,
              },
              warn
            ),
          }
        : {}),
      ...(productDocs
        ? {
            product: loadProductSeat(
              VOICES_FILE,
              {
                effort: typeof values['product-effort'] === 'string' ? values['product-effort'] : undefined,
                model: typeof values['product-model'] === 'string' ? values['product-model'] : undefined,
              },
              warn
            ),
          }
        : {}),
    }));
    if (!anthropicSeats) return 3;
  }

  // Scope this run's trail to THIS run. If the run dir already exists — an explicitly
  // REUSED `--run-id` — clear it first, so STALE review files from a prior run with the
  // same id can't be read back into the synthesis (loadVoiceReviewsFromTrail reads
  // whatever `review.<id>.json` is on disk, blind to which run wrote it). A fresh /
  // auto-generated run id has no dir to clear. This is a RECURSIVE delete of a path that
  // carries user-influenced input (`--run-id`), so it is fenced hard — see clearReusedRunTrail.
  // It runs AFTER every refusal above this line (the usage checks, the up-front seat resolution):
  // none of those deletes the old trail of the run id it reused. Refusals inside the review itself
  // (a base ref that cannot be resolved, a secret-scan block) come after the clear.
  clearReusedRunTrail(out, trailDir);

  // THE ANTHROPIC STAGES START WITH THE PACKET, NOT AFTER THE CORE. The producer and the lens depend
  // on the pinned packet (parts, diff, scope) and the tree — never on codex/grok's replies — so
  // they are started from the engine's onPacketsReady hook and overlap the cross-vendor fan-out.
  // On a change in parts this takes a whole seat-phase off the critical path. The layer below
  // awaits these promises instead of spawning the stages itself.
  let historyPacket: HistoryPacket | undefined;
  let producerStage: Promise<ClaudeProducerOutcome> | undefined;
  let lensStage: Promise<HolisticStageOutcome> | undefined;
  let integrationStage: Promise<IntegrationStageOutcome> | undefined;
  let productStage: Promise<ProductStageOutcome> | undefined;
  const startAnthropicStages = (ready: { conventionsPath?: string; headSha: string; lensHandoff?: { diff: string; scope: string }; parts: { diff: string; index: number; label: string; prompt: string; scope?: string }[]; pinnedDiff: string; prompt: string; skeleton?: string }): void => {
    if (!roster.claude || !anthropicSeats) return;
    if (worktree && ready.pinnedDiff) {
      const { capBytes, logCommits } = historyPacketConfig(readEnsembleConfig());
      try {
        historyPacket = buildHistoryPacket({
          baseSha: worktree.baseSha,
          capBytes,
          diff: ready.pinnedDiff,
          git: execGit(),
          headSha: worktree.headSha,
          logCommits,
          strippedInstructionFiles: worktree.strippedInstructionFiles,
          worktree: worktree.dir,
        });
        console.error(
          historyPacket.shallow
            ? '· history packet: SKIPPED — this checkout is a shallow clone, so its `git log`/`git blame` would be a misleading fragment; the seats are told nothing about a history they do not have'
            : `· history packet: ${historyPacket.files.length - 1} file(s), ${historyPacket.bytes} bytes${historyPacket.truncated ? ' (truncated to the cap)' : ''}`
        );
      } catch (e) {
        console.error(
          `· history packet: could not be built (${(e as Error).message}) — the Anthropic seats review without it`
        );
      }
    }
    const stageBaseSha = source.prBaseSha ?? null;
    const log = (m: string) => console.error(`· ${m}`);
    console.error(
      `· anthropic stages started alongside the core: producer (${ready.parts.length} part(s))${values.holistic ? ' + holistic lens' : ''}${ready.skeleton && worktree && !values['no-integration'] ? ' + integration seat' : ''}${anthropicSeats.product && productDocs && worktree ? ' + product seat' : ''}`
    );
    producerStage = runClaudeProducer({
      baseDir: out,
      baseSha: stageBaseSha,
      ...(ciText ? { ciEvidence: ciText } : {}),
      ...(ciEvidenceUnavailable ? { ciEvidenceUnavailable } : {}),
      claudeConfig: anthropicSeats.claude.config,
      ...(ready.conventionsPath ? { conventionsPath: ready.conventionsPath } : {}),
      ...(directive ? { directive } : {}),
      ...(source.followUp ? { followUp: source.followUp } : {}),
      ...(intent ? { intent } : {}),
      expectedHeadSha: ready.headSha,
      ...(historyPacket ? { historyPacket } : {}),
      includeClaudeReviewer: true,
      log,
      ...(ready.parts.length > 1 ? { parts: ready.parts } : {}),
      pinnedDiff: ready.pinnedDiff,
      profile,
      reviewPrompt: ready.prompt,
      runId,
      ...(worktree ? { worktree: worktree.dir, base: { ref: worktree.baseRef, sha: worktree.baseSha, tip: worktree.baseTip } } : {}),
    });
    // A rejection is caught by the layer's await (and its crash backstop); this only keeps an
    // early failure from surfacing as an unhandled rejection while the core is still running.
    producerStage.catch(() => {});
    if (values.holistic) {
      lensStage = runHolisticStage({
        baseDir: out,
        ...(ready.conventionsPath ? { conventionsPath: ready.conventionsPath } : {}),
        ...(directive ? { directive } : {}),
        ...(intent ? { intent } : {}),
        expectedHeadSha: ready.headSha,
        ...(historyPacket ? { historyPacket } : {}),
        holistic: {
          baseSha: stageBaseSha,
          ...(anthropicSeats.holistic ? { config: anthropicSeats.holistic } : {}),
        },
        ...(ready.lensHandoff ? { lensHandoff: ready.lensHandoff } : {}),
        log,
        pinnedDiff: ready.pinnedDiff,
        runId,
        ...(ready.skeleton ? { skeleton: ready.skeleton } : {}),
        ...(worktree ? { worktree: worktree.dir } : {}),
      });
      lensStage.catch(() => {});
      // (the lens reads the skeleton too — threaded below via the layer's `skeleton`)
    }
    // THE INTEGRATION SEAT (modes/review/integration.ts): on a review in parts with a worktree,
    // one Anthropic seat over the whole-change skeleton + the listing + the tree, for the seams
    // the part-readers cannot see. `--no-integration` opts out. The seat is the claude producer's
    // config (same house bar), not a separate pin.
    if (ready.skeleton && ready.lensHandoff && worktree && !values['no-integration']) {
      integrationStage = runIntegrationStage({
        baseDir: out,
        baseSha: stageBaseSha,
        config: anthropicSeats.claude.config,
        ...(ready.conventionsPath ? { conventionsPath: ready.conventionsPath } : {}),
        ...(directive ? { directive } : {}),
        ...(source.followUp ? { followUp: source.followUp } : {}),
        ...(intent ? { intent } : {}),
        expectedHeadSha: ready.headSha,
        ...(historyPacket ? { historyPacket } : {}),
        log,
        runId,
        scope: ready.lensHandoff.scope,
        skeleton: ready.skeleton,
        worktree: worktree.dir,
      });
      integrationStage.catch(() => {});
    }
    // THE PRODUCT SEAT (modes/review/product.ts): the documents vs the change, whatever its size — a
    // feature branch small enough for one part still gets it. On a review in parts it reads the
    // listing + the skeleton (the integration seat's view); in one part, the diff itself.
    if (anthropicSeats.product && productDocs && worktree) {
      productStage = runProductStage({
        baseDir: out,
        baseSha: stageBaseSha,
        change:
          ready.skeleton && ready.lensHandoff
            ? { kind: 'parts', scope: ready.lensHandoff.scope, skeleton: ready.skeleton }
            : { diff: ready.pinnedDiff, kind: 'diff' },
        config: anthropicSeats.product,
        ...(ready.conventionsPath ? { conventionsPath: ready.conventionsPath } : {}),
        ...(directive ? { directive } : {}),
        docs: productDocs,
        expectedHeadSha: ready.headSha,
        ...(historyPacket ? { historyPacket } : {}),
        log,
        runId,
        worktree: worktree.dir,
      });
      productStage.catch(() => {});
    }
  };

  let result: ReviewModeResult;
  try {
    result = await runReviewMode({
      allowSensitive: Boolean(values['allow-sensitive']),
      base: typeof values.base === 'string' ? values.base : undefined,
      ceilingBytes,
      ciEvidence: ciText,
      ciEvidenceUnavailable,
      conventionCapBytes: conventionCap,
      conventionPaths,
      conventionReader,
      cwd,
      diffMode: source.diffMode,
      diffText: source.diffText,
      directive,
      ...(source.followUp ? { followUp: source.followUp } : {}),
      ...(intent ? { intent } : {}),
      headShaOverride: source.headShaOverride,
      ...(maxChunks !== undefined ? { maxChunks } : {}),
      noConventions,
      onPacketsReady: startAnthropicStages,
      onProgress: stampProgress((line) => console.error(line)),
      out,
      peerSeats,
      ...(anthropicSeats ? { peerWeb: { claude: anthropicSeats.claude.config.web === true, gate: anthropicSeats.gate.config.web === true } } : {}),
      profile,
      repoIdOverride: source.postTarget?.repoSlug
        ? repoIdFromSlug(source.postTarget.repoSlug)
        : undefined,
      reviewers,
      runId,
      sandbox: typeof values.sandbox === 'string' ? values.sandbox : undefined,
      staged: source.staged,
      workingTree: source.workingTree,
      ...(worktree
        ? { worktree: { baseSha: worktree.baseSha, dir: worktree.dir, headSha: worktree.headSha } }
        : {}),
    });
  } catch (e) {
    console.error(`ensemble-ai ${cmd}: ${(e as Error).message}`);
    return 3;
  }

  // The gathered-conventions manifest joins the trail so the receipt's evidence dir
  // records which convention files the reviewers saw (best-effort — never fatal). Written
  // through the hardened trail writer (realpath'd dir + O_NOFOLLOW tmp + atomic rename) so
  // a symlinked trail path can't redirect the write out of the trail dir — never a raw
  // writeFileSync that would follow a pre-planted symlink at the target.
  // The stated intent the seats were handed, pinned beside the packet so a trail reader sees the
  // exact bytes (the host's own copy may be rebuilt later). Best-effort, like every trail extra.
  if (intent) {
    try {
      writeTrailFile(out, runId, 'intent.md', intent);
    } catch {
      /* best-effort */
    }
  }
  if (result.conventionManifest) {
    try {
      writeTrailFile(
        out,
        runId,
        'conventions.json',
        JSON.stringify(result.conventionManifest, null, 2)
      );
    } catch {
      /* trail write is best-effort */
    }
  }

  // The SELF-CONTAINED layer: a cold Opus (claude) peer reviewer over the SAME pinned
  // packet + a claude SYNTHESIS pass that reads all three reviewers' trail files. DEFAULT-ON
  // (roster.claude; `--no-claude` opts out). Skipped when the diff was blocked or no packet
  // built (result.prompt absent). REVIEW-ONLY — writes only to the trail. Best-effort: any
  // failure degrades (deterministic fallback), never taking down the review. The Opus
  // reviewer IS a reviewer, so its HIGH findings feed the SAME exit gate below.
  //
  // It is COMPUTED here (before printSummary) but RENDERED after, so the receipt below can
  // reflect the FULL expected roster: the receipt is written only once the Opus reviewer
  // is known to have completed — an incomplete 3-reviewer run must never leave a clean
  // receipt (the codex-review fail-open).
  let claudeLayer: ClaudeLayerResult | null = null;
  let claudeLayerCrashed = false;
  // Hoisted so the `--post-comment` footer can render the resolved gate seat; assigned inside the
  // layer block (the only place the gate runs). Null under `--no-claude`/blocked (no gate ran).
  let gateSeat: GateSeat | null = null;
  // The Opus layer runs iff claude is in the roster, the diff wasn't blocked, and a packet
  // was built. The exit gate below reuses this EXACT condition — a claude that was expected
  // to review but didn't must fail-loud; a claude legitimately not-run (blocked / no packet)
  // has nothing to gate.
  const claudeLayerExpected = roster.claude && !result.blocked && Boolean(result.prompt);
  // A shadow with no gate to shadow is a silent no-op — say so instead (the loud-skip posture
  // --holistic without --repo already has).
  if (values['shadow-gate'] && !claudeLayerExpected) {
    console.error(
      '· shadow gate: requested, but the gate itself will not run on this invocation (--no-claude / blocked diff / no packet) — nothing to shadow'
    );
  }
  if (claudeLayerExpected && result.prompt && anthropicSeats) {
    // Resolved above, before the core fan-out (an invalid `advisor` fails the run there).
    const claudeSeat = anthropicSeats.claude;
    gateSeat = anthropicSeats.gate;
    if (gateSeat.vendor === 'codex')
      console.error(
        `· gate seat: CODEX (${gateSeat.config.model} @ ${gateSeat.config.effort}) — the fenced codex runner judges; the anthropic gate is off this run${values['shadow-gate'] ? ' (shadowing as the audit-only champion)' : ''}`
      );
    // The PR's base SHA when the compare API bound it (a URL PR), else the local diff's. It is
    // the range the worktree seats + the lens are told the change spans — never a receipt field.
    const layerBaseSha = source.prBaseSha ?? result.acquired.baseSha;

    // Fetched here and not with the CI evidence at the start: only the gate reads it, and a review runs
    // for many minutes in which other people comment. Never handed to a producer or a core seat.
    const conversation =
      source.postTarget && !values['no-pr-conversation'] ? fetchConversation(source.postTarget, cwd) : undefined;

    // The layer's own writes/spawn are best-effort internally, but a residual throw (an
    // unexpected FS/spawn error) must DEGRADE the Opus layer, not crash the whole review
    // after the codex/grok core already completed. Catch it here as a backstop; the
    // incompleteness is then reflected in the receipt gate + exit gate below (fail-loud).
    try {
      claudeLayer = await runClaudeReviewLayer({
        baseDir: out,
        baseSha: layerBaseSha,
        // The worktree producer does NOT review the packet prompt (renderCodeReviewSeatPrompt
        // replaces it), so the packet's CI section would miss the most valuable seat unless the
        // text reaches it here — and a FAILED fetch has to reach it too, or that one seat cannot
        // tell a broken `gh` from a head with no checks. Packet-mode producers already have both
        // in the pinned prompt. `ciText` — the resolved pair, not the raw locals — so this seat
        // and the packet seats can never be told different things about the same run.
        ...(ciText ? { ciEvidence: ciText } : {}),
        ...(ciEvidenceUnavailable ? { ciEvidenceUnavailable } : {}),
        claudeConfig: claudeSeat.config,
        // The conventions this run actually gathered — the docs a holistic finding may cite to
        // lift its MED severity cap (the gate re-reads the citation out of the tree regardless).
        conventionPaths: result.conventionManifest?.files.filter((f) => f.included).map((f) => f.path),
        gateConfig: gateSeat.config,
        // The conventions file + the author's stated intent reach the GATE through the layer
        // (self-contained runGate call): the gate's run facts and its stripped-path clause, and
        // the premise it may test a finding against.
        ...(result.conventionsPath ? { conventionsPath: result.conventionsPath } : {}),
        ...(conversation ? { conversation } : {}),
        ...(directive ? { directive } : {}),
        ...(source.followUp ? { followUp: source.followUp } : {}),
        ...(intent ? { intent } : {}),
        coreReviews: result.reviews,
        expectedHeadSha: result.acquired.headSha,
        // The `git log`/`git blame` the fence took away, restored as data in each fenced seat's own
        // cwd. Absent on a packet-mode run, and `bytes: 0` on a shallow clone (README only).
        ...(historyPacket ? { historyPacket } : {}),
        // The HOLISTIC lens (spec §4) — off unless asked for, and it runs ONLY with worktree
        // evidence: `--holistic` without `--repo` is a LOUD skip, never a packet-evidence
        // architecture claim (resolveHolisticPlan owns that ruling). The request goes in either
        // way; the seat config only when it resolved, which is exactly when this run has a worktree.
        ...(values.holistic
          ? {
              holistic: {
                baseSha: layerBaseSha,
                ...(anthropicSeats.holistic ? { config: anthropicSeats.holistic } : {}),
              },
            }
          : {}),
        // The GATE runner binds to the RESOLVED vendor in code — config alone can never point
        // the gate at an unfenced spawn. anthropic (default) keeps the layer's claude runner;
        // codex is the same fenced runner the shadow trial proved.
        ...(gateSeat.vendor === 'codex' ? { gateRun: ((p, c, o) => runCodexReview(p, c, o)) as GateRunner } : {}),
        // The SHADOW gate (audit-only): always the OTHER vendor's judge, so the comparison stays
        // champion-vs-challenger whichever seat holds the gate. anthropic primary ⇒ the codex
        // challenger shadows (reviewer-configured model @ xhigh — the seat we would adopt);
        // codex primary ⇒ the anthropic CHAMPION shadows (the claude reviewer seat resolved up front,
        // NOT the gate entry — that entry now describes the codex seat — and never a mid-run re-read
        // of voices.json; shadowChampionConfig applies only the shadow effort). Each runner binds its own
        // sandbox + egress fence; gate.ts owns fail-soft and never-authoritative.
        ...(values['shadow-gate']
          ? {
              shadowGate: (gateSeat.vendor === 'codex'
                ? {
                    config: shadowChampionConfig(
                      claudeSeat,
                      typeof values['shadow-gate-effort'] === 'string' ? values['shadow-gate-effort'] : undefined,
                      (m) => console.error(`· ${m}`)
                    ),
                    run: (p, c, o) => runClaudeReviewVoice(p, c, o),
                  }
                : {
                    config: {
                      ...resolveReviewer('codex'),
                      effort:
                        typeof values['shadow-gate-effort'] === 'string' && values['shadow-gate-effort'].trim()
                          ? values['shadow-gate-effort'].trim()
                          : 'xhigh',
                    },
                    run: (p, c, o) => runCodexReview(p, c, o),
                  }) satisfies ShadowGateSeat,
            }
          : {}),
        includeClaudeReviewer: true,
        log: (m) => console.error(`· ${m}`),
        // The opt-in PREMISE PASS (spec §4, --premise) — off by default. When on AND the gate's
        // findings cluster on one region, the gate's synthesis gains one advisory `simplify` line.
        ...(values.premise ? { premise: true } : {}),
        // The pinned reviewer-visible diff. Under the capability fence the Anthropic seats have no
        // Bash, so `/code-review` and the lens are HANDED the change instead of deriving it.
        pinnedDiff: result.pinnedDiff,
        // A review in PARTS (chunks.ts): the producer reviews each part the core saw, and the
        // lens is handed what one packet holds plus the listing of every other changed file.
        ...(result.parts && result.parts.length > 1 ? { parts: result.parts } : {}),
        // The stages that started with the packet (startAnthropicStages) — awaited, not re-run.
        ...(producerStage ? { producer: producerStage } : {}),
        ...(lensStage ? { lens: lensStage } : {}),
        ...(integrationStage ? { integration: integrationStage } : {}),
        ...(productStage ? { product: productStage } : {}),
        ...(result.skeleton ? { skeleton: result.skeleton } : {}),
        ...(result.lensHandoff ? { lensHandoff: result.lensHandoff } : {}),
        // `security --repo` must NOT have its security-auditor prompt replaced by the
        // `/code-review` skill's structural-quality lens (codex-f3).
        profile,
        reviewPrompt: result.prompt,
        runId,
        // THE EXECUTION SETTLER — default ON (`--no-settle` opts out). Inert unless the gate
        // tags a finding `execution-decidable:` AND the run has worktree evidence.
        settle: !values['no-settle'],
        // verify-by-run: also settle CONFIRMED findings the gate marked `verify: run` (cost knob).
        ...(values['verify-confirmed'] ? { verifyConfirmed: true } : {}),
        // The Claude producer + the gate read the SAME worktree the core seats did (spec §3, §5). `base`
        // rides with it: the gate labels base drift from it, and the branch point it computes is what the
        // settler runs its control against.
        ...(worktree
          ? { base: { ref: worktree.baseRef, sha: worktree.baseSha, tip: worktree.baseTip }, worktree: worktree.dir }
          : {}),
      });
      try {
        writeTrailFile(out, runId, 'claude-synthesis.json', JSON.stringify(claudeLayer, null, 2));
      } catch {
        /* trail write is best-effort */
      }
    } catch (e) {
      claudeLayerCrashed = true;
      console.error(
        `ensemble-ai ${cmd}: the Opus (claude) review layer crashed — ${(e as Error).message}`
      );
    }
  }

  // Resolve the gate's DISMISS-ONLY exit authority for this run (Phase 2). ON by default for a
  // LOCAL diff (working-tree/--staged/branch — the trusted self-review case), STRICT for FOREIGN
  // provenance (--pr/URL/stdin/--diff-file) unless --gate-dismissals opts in; --strict-high forces
  // STRICT everywhere. `source.localRepoTrail` is the SAME provenance signal the trail-fence keys
  // off (#13). Computed here — before the receipt, the render, and the exit — so all three agree.
  // Pure + safe even when the gate did not run (--no-claude → no records → nothing to dismiss).
  const gateAuthorityInputs: GateAuthorityInputs = {
    gateDismissals: Boolean(values['gate-dismissals']),
    localProvenance: source.localRepoTrail === true,
    strictHigh: Boolean(values['strict-high']),
  };
  const authorityActive = gateAuthorityActive(gateAuthorityInputs);
  const gateRecords = claudeLayer?.gateVerdicts ?? [];
  const highGate = resolveHighGate(
    gateRecords,
    claudeLayer?.gateTrailWritten ?? false,
    authorityActive
  );

  // THE RUN'S REALIZED EVIDENCE (spec §8) — fact, not intent. The core seats' classes come back
  // from the engine (a seat whose sandbox did not qualify, or whose wrapper provably broke, fell
  // back to the packet). The Anthropic seats are harness-controlled: they read the worktree
  // whenever one exists and the seat actually spawned there. `realizedEvidence` is never hashed,
  // so folding the Anthropic seats in here cannot move the receipt key.
  //
  // NEITHER Anthropic seat is spawned unconditionally. The GATE is skipped when no healthy reviewer
  // gave it anything to judge, and its spawn can throw; the claude PRODUCER's spawn can throw too
  // (claude not installed, or a read root the capability fence refuses). A seat that never spawned
  // read NOTHING, so it must not be attested `worktree` — that is an evidence claim the posted
  // footer and the evidence manifest would then carry for a seat that never opened the tree. A seat
  // that DID spawn and then timed out or replied unusably could read the tree, so it is honest.
  // Typed `Record<HarnessSeat, …>`, so a harness seat added to HARNESS_SEATS stops compiling here
  // rather than silently vanishing from the footer, the manifest, and the receipt.
  const harnessRealized: Record<HarnessSeat, EvidenceClass> | null =
    worktree && claudeLayer
      ? {
          claude: claudeLayer.claudeSpawned ? 'worktree' : 'packet',
          gate: claudeLayer.gateSpawned ? 'worktree' : 'packet',
        }
      : null;
  const realizedEvidence: EvidenceMap = {
    ...(result.evidence?.realized ?? {}),
    ...(harnessRealized ?? {}),
  };
  // LOUD (§2, §9 grok-f2): every fallback was already printed as it happened; restate them
  // together so a reader of the summary cannot miss that this run reviewed less than it asked to.
  for (const reason of result.evidence?.fallbacks ?? []) {
    console.error(`⚠ evidence degraded — ${reason}`);
  }
  // The evidence manifest joins the TRAIL (advisory, never hashed): the tracked tree at headSha —
  // the readable SURFACE each worktree seat was given, not a record of what it read. Best-effort,
  // and it inherits the trail fence like every other artifact.
  if (worktree && result.evidence) {
    writeEvidenceManifest(
      out,
      runId,
      buildEvidenceManifest({
        headSha: worktree.headSha,
        intendedEvidence: result.evidence.intended,
        readableSurface: worktree.readableSurface(),
        realizedEvidence,
        sandboxProfiles: result.evidence.sandboxProfiles,
        ...(source.followUp ? { sinceSha: source.followUp.sinceSha } : {}),
      })
    );
  }
  // The one honest evidence line for the posted review's footer (§8: any fallback surfaces in the
  // receipt AND the footer, never silently). Null in packet mode — nothing new to say.
  const evidenceNote = worktree
    ? formatEvidenceFooter(realizedEvidence, result.evidence?.egressDenials ?? [])
    : null;

  // Persist the receipt ONLY after the full expected roster ran (fail-loud parity with the
  // exit gate): the codex/grok core qualified a candidate, but when the default-on Opus
  // reviewer was EXPECTED it must ALSO have completed — else NO clean receipt is written
  // (a stale 'reviewed' receipt for an incomplete run is the fail-open). When it did
  // complete, the peer reviewer is STAMPED into the receipt so downstream can tell a full
  // N-reviewer pass from a codex/grok-only one.
  if (result.receiptCandidate && result.receiptStore) {
    const claudeReviewed = claudeLayer?.claudeReview?.ok === true;
    const rosterComplete = !claudeLayerExpected || claudeReviewed;
    if (rosterComplete) {
      const peerReviewers: PeerReviewerRecord[] = claudeLayer?.claudeReview
        ? [
            {
              id: 'claude',
              state: claudeLayer.claudeReview.ok ? 'reviewed' : 'failed-reviewer',
              vendor: `anthropic/${claudeLayer.modelLabel}`,
            },
          ]
        : [];
      // Attach the gate-disposition summary whenever the gate ran (claudeLayer present) — verdict
      // counts + honored dismissed HIGH ids + the trail-written marker. Additive: `receipt verify`
      // never reads it (verify semantics unchanged), it is recorded for legibility + retro-scoring.
      const receipt: DiffReviewReceipt = {
        ...result.receiptCandidate,
        ...(peerReviewers.length > 0 ? { peerReviewers } : {}),
        // Companion repos installed inside the worktree (`--companion`), by name — data the
        // verifier shows; a run with companions is not evidence-equivalent to one without.
        ...(getCompanionNames().length > 0 ? { companions: getCompanionNames() } : {}),
        // Stamp the Anthropic seats' realized classes in beside the core's (a v2 receipt only —
        // a packet run's candidate carries no evidence maps at all, and must stay byte-identical
        // to a legacy one). Never hashed, so the receipt key is unchanged.
        ...(worktree ? { realizedEvidence } : {}),
        ...(claudeLayer
          ? {
              gateDisposition: gateDispositionSummary(
                gateRecords,
                highGate.dismissedHighIds,
                claudeLayer.gateTrailWritten
              ),
            }
          : {}),
      };
      try {
        result.receiptPath = writeReceipt(result.receiptStore, receipt);
        result.receipt = receipt;
      } catch (e) {
        result.receiptError = `receipt write failed — ${(e as Error).message}`;
      }
    } else {
      result.receiptError =
        'review INCOMPLETE — the default-on Opus (claude) reviewer was expected but did not complete, so no fully-reviewed receipt was minted';
    }
  }

  // THE COVERAGE OVERVIEW (chunks.ts, step 5 of the chunked review): fold the Anthropic seats'
  // per-part outcomes into chunks.json beside the core's, then render ONE human page —
  // coverage-overview.md — that says which parts existed, what every seat did with each, how
  // the gate came out across them, and what nobody read. Best-effort, like every trail write.
  if (!result.blocked) {
    try {
      const trail = readTrailJson<ChunksTrail>(out, runId, CHUNKS_TRAIL_FILE);
      if (trail && Array.isArray(trail.chunks)) {
        const claudeReview = claudeLayer?.claudeReview ?? null;
        // The claude seat's pin and run facts, the same columns the core seats fill: model/effort
        // from the resolved seat, timing + usage + read depth from the stage's diagnostics.
        const claudePin = anthropicSeats ? { effort: anthropicSeats.claude.config.effort, model: anthropicSeats.claude.config.model } : {};
        const claudeFacts = (d: SeatDiagnostics | undefined, bytes: number) =>
          d
            ? {
                ...(d.conventions ? { conventions: d.conventions.state, conventionsDocs: d.conventions.docsRead.length } : {}),
                depth: readDepthOf(d.usage ?? {}, bytes, Boolean(worktree)),
                elapsedMs: d.elapsedMs,
                ...(d.usage ? { usage: d.usage } : {}),
              }
            : {};
        for (const c of trail.chunks) {
          if (!claudeLayerExpected) continue;
          // Per PART when the producer ran in parts — the trail must say which part failed, not
          // paint the whole-review state onto every row.
          const part = claudeLayer?.claudeParts?.find((p) => p.index === c.index);
          c.seats.claude = part
            ? {
                ...claudePin,
                ...claudeFacts(part.diagnostics, c.bytes),
                findings: part.findings,
                state: part.ok ? 'reviewed' : 'failed-reviewer',
                ...(part.ok ? {} : { why: clean(part.summary).slice(0, 160) }),
              }
            : claudeReview
              ? {
                  ...claudePin,
                  ...claudeFacts(claudeReview.diagnostics, c.bytes),
                  findings: claudeReview.findings.filter((f) => (f.chunk ?? 1) === c.index).length,
                  state: claudeReview.ok ? 'reviewed' : 'failed-reviewer',
                  ...(claudeReview.ok ? {} : { why: clean(claudeReview.summary).slice(0, 160) }),
                }
              : { findings: 0, state: 'skipped', why: 'the claude layer did not run' };
        }
        writeTrailFile(out, runId, CHUNKS_TRAIL_FILE, JSON.stringify(trail, null, 2));
        writeTrailFile(
          out,
          runId,
          'coverage-overview.md',
          renderCoverageOverview(trail, {
            ...(claudeLayer ? { gateCounts: verdictCounts(gateRecords) } : {}),
            headSha: result.acquired.headSha,
            ...(source.followUp ? { sinceSha: source.followUp.sinceSha } : {}),
            totalFiles: result.acquired.coverage.totalFiles,
          })
        );
      }
    } catch {
      /* trail write is best-effort */
    }
  }

  printSummary(result, profile, source.followUp);
  // The PINNED review input every reviewer saw — the rendered prompt, written to the
  // trail. It EMBEDS the exact diff under review + the gathered conventions + objective,
  // and is byte-identical across reviewers (one packet, rendered once per run — so the
  // first reviewer's copy is representative). Printed so a synthesizing session-Claude
  // (the /ensemble-ai-review skill) reviews THIS exact input, never a re-derived
  // working-tree diff that could drift from what Codex/Grok reviewed.
  // Emit the pinned path whenever a TRAIL exists (any reviewer persisted its prompt) —
  // not gated on a specific reviews[0] shape. The rendered prompt is byte-identical across
  // reviewers, so the first persisted reviewer's copy is representative. reviewerId is
  // always set by persistReview; the vendor is a defensive fallback.
  if (result.reviews.length > 0) {
    const first = result.reviews[0];
    const pinnedReviewerId = first.reviewerId ?? first.reviewer.vendor;
    console.log(
      `  review input (pinned — what every reviewer saw; read THIS, don't re-derive): ${path.join(trailDir, `prompt.${pinnedReviewerId}.md`)}`
    );
  }
  // Render the self-contained Opus layer (computed above) after the core summary.
  if (claudeLayer) {
    console.log(renderClaudeLayer(claudeLayer).join('\n'));
    // The exit-AUTHORITY block: the resolved mode + any HONORED-dismissed HIGHs rendered LOUDLY
    // (`HIGH (dismissed by gate — reason)`) + the HIGHs that still gate. Empty (unprinted) when
    // there are no HIGH findings at all.
    const highGateLines = renderHighGate(gateRecords, highGate, {
      authorityActive,
      authorityLabel: gateAuthorityLabel(gateAuthorityInputs),
      scrub: clean,
    });
    if (highGateLines.length > 0) console.log(highGateLines.join('\n'));
  }

  // On stdout (with the receipt + pinned-input paths) — the machine-readable trail
  // location, so the doc's "paths on stdout" is accurate.
  console.log(`trail: ${trailDir}`);

  // The review's earned exit code (full precedence 2 > 1 > 4 > 0, incl. blocked → 2 — owned by
  // reviewExitCode). Computed BEFORE the optional --post-comment so posting is GATED on it and
  // provably cannot change it (posting is a side effect of a completed review, never part of the
  // gate contract).
  const exitCode = reviewExitCode({
    claudeLayer,
    claudeLayerCrashed,
    claudeLayerExpected,
    cmd,
    highGate,
    noFailOnHigh: Boolean(values['no-fail-on-high']),
    optionalReviewers,
    result,
  });

  // `--post-comment`: ALSO post the rendered review to the PR. COMPLETED runs ONLY — exit 0
  // (clean) or 4 (a gating HIGH; still a finished review worth posting); never a reviewer-
  // incomplete (1) or secret-blocked (2) run. Posting NEVER changes exitCode: the WHOLE
  // render+post is wrapped so even a rendering throw (not just a gh failure, which
  // postReviewComment already swallows) degrades to a loud warning — we always return the SAME
  // code the review already earned + printed. `source.postTarget` is guaranteed non-null here (the
  // upfront refusal caught a non-PR source + --post-comment above).
  if (postComment && source.postTarget && (exitCode === 0 || exitCode === 4)) {
    try {
      const body = capComment(
        renderReviewComment({
          claudeLayer,
          evidenceNote,
          gateSeat: gateSeat ? toCommentGateSeat(gateSeat) : null,
          headSha: result.acquired.headSha,
          headline: oneLineSummary(result),
          profile,
          receipt: {
            completed: result.receipt?.completed ?? [],
            digest: result.receipt ? `${result.receipt.diffDigest.slice(0, 19)}…` : null,
            error: result.receiptError ?? null,
            path: result.receiptPath ?? null,
          },
          repoId: result.acquired.repoId,
          reviews: result.reviews,
          ...(source.followUp ? { sinceSha: source.followUp.sinceSha } : {}),
          trailDir,
        }),
        trailDir
      );
      postReviewComment(body, source.postTarget, {
        cmd,
        log: (m) => console.error(m),
        run: ghPostRunner(cwd),
      });
    } catch (e) {
      console.error(
        `⚠ --post-comment: could NOT render/post the comment — ${e instanceof Error ? e.message : String(e)}. ` +
          `The review above and its exit code are unaffected (posting never changes the gate contract).`
      );
    }
  }

  // `--stage`: the FOREIGN tail. Everything lands as ONE PENDING review under the user's account —
  // author-private until they submit it on GitHub. COMPLETED runs only (exit 0 or 4), exactly like
  // `--post-comment`, and staging NEVER changes the exit code the review already earned. A single
  // JSON object is printed on the LAST stdout line for thin consumers, whatever the outcome.
  if (stage && source.postTarget) {
    const stagedRun = exitCode === 0 || exitCode === 4;
    const reviewerIds = [
      ...result.reviews.filter((r) => r.terminalState === 'reviewed').map((r) => r.reviewerId ?? r.reviewer.vendor),
      ...(claudeLayer?.claudeReview?.ok ? ['claude'] : []),
    ];
    const plan = planPlacement(gateRecords, {
      posture: loadPostingPosture(profile),
      ...(source.prDiffText ? { prHunks: parsePacketHunks(source.prDiffText) } : {}),
      reviewersRun: reviewerIds.length,
    });
    let stagedReviewUrl: string | null = null;
    let stageError: string | null = stagedRun
      ? null
      : `review did not complete (exit ${exitCode}) — nothing staged`;
    if (stagedRun) {
      try {
        const gh = ghRunner(cwd);
        const target = resolveStageTarget(source.postTarget, gh);
        if (!target) {
          stageError = `could not resolve owner/repo for PR #${source.postTarget.pr} — pass a full PR URL, or run inside the repo`;
        } else {
          const res = stageReview(
            buildStagedReviewPayload({
              ...(evidenceNote ? { evidenceNote } : {}),
              headSha: result.acquired.headSha,
              plan,
              reviewerIds,
              ...(source.followUp ? { sinceSha: source.followUp.sinceSha } : {}),
            }),
            target,
            { gh, ...(source.followUp ? { keepOurPending: true } : {}), log: (m) => console.error(m), reviewedHeadSha: result.acquired.headSha }
          );
          if (res.ok) {
            stagedReviewUrl = res.url;
            console.error(
              `· staged a PENDING review on ${target.owner}/${target.repo}#${target.pr}${res.replaced ? ' (replaced the prior ensemble-ai pending review)' : ''} — ` +
                'it posts NOTHING until you submit it on GitHub' +
                (res.url ? `: ${res.url}` : '')
            );
          } else {
            stageError = res.error;
          }
        }
      } catch (e) {
        stageError = e instanceof Error ? e.message : String(e);
      }
      if (stageError) {
        console.error(
          `⚠ --stage: could NOT stage the pending review — ${stageError}. ` +
            'The review above and its exit code are unaffected (staging never changes the gate contract).'
        );
      }
    }
    // The CLI contract for thin consumers (spec §7): one JSON object, last line of stdout.
    console.log(
      JSON.stringify({
        counts: plan.counts,
        ...(stageError ? { error: stageError } : {}),
        headSha: result.acquired.headSha,
        receipt: {
          completed: result.receipt?.completed ?? [],
          digest: result.receipt?.diffDigest ?? null,
          path: result.receiptPath ?? null,
        },
        ...(source.followUp ? { sinceSha: source.followUp.sinceSha } : {}),
        stagedReviewUrl,
      })
    );
  }
  return exitCode;
}

const BRAINSTORM_USAGE = `ensemble-ai brainstorm — convene multiple AI voices on a TOPIC.

Usage:
  ensemble-ai brainstorm "<topic>" [options]

Three rounds: (1) each voice generates ideas INDEPENDENTLY (no anchoring), (2) each
critiques + extends the OTHERS' ideas, (3) one voice synthesizes a ranked,
de-duplicated recommendation. Voices: codex + grok + claude by default (Claude joins
as a voice here — there is no independence concern, unlike review).

Options:
  --file <path>         include a file's contents as shared context for every voice
  --voices <ids>        comma-separated voice ids (default: codex,grok,claude)
  --synthesizer <id>    which voice runs round 3 (default: claude if present)
  --timeout <seconds>   per-voice runaway backstop (default 1800; a silent voice is cut sooner)
  --voices-file <path>  voices config json (default ~/.ensemble-ai/voices.json)
  --json                print the full result as JSON instead of formatted text
  --cwd <dir>           working dir for --file resolution (default: cwd)
  --evidence-root <dir> a sealed evidence directory (outside $HOME) every voice reads on every
                        call behind the review fences; the file rides in full with its INDEX
  -h, --help            this help

Exit codes: 0 = produced ideas (synthesis printed) · 1 = no usable output (every
voice failed) · 3 = usage or an unexpected operational error.`;

// One brainstorm rendered for the terminal: the three rounds, each line passed
// through clean() (reviewer/voice text is untrusted — a crafted reply could carry
// ANSI escapes). Mirrors printSummary's grouped, scannable shape.
function printBrainstorm(r: BrainstormResult): void {
  const out: string[] = [];
  out.push('');
  out.push(`ensemble-ai brainstorm — ${clean(r.topic).slice(0, 200)}`);
  out.push(`  voices: ${r.roster.join(', ')}`);
  out.push('');
  out.push('Round 1 · independent ideas');
  for (const g of r.generate) {
    out.push('');
    out.push(`  ── ${g.voiceId} ──`);
    if (!g.ok) {
      out.push(`     (no ideas — ${clean(g.error ?? 'failed').slice(0, 160)})`);
      continue;
    }
    if (g.summary) out.push(`     ${clean(g.summary).slice(0, 240)}`);
    for (const idea of g.ideas) {
      out.push(`     • [${idea.id}] ${clean(idea.title)}`);
      if (idea.body) out.push(`         ${clean(idea.body).slice(0, 300)}`);
    }
  }
  if (r.critique.length > 0) {
    out.push('');
    out.push('Round 2 · cross-critique');
    for (const c of r.critique) {
      out.push('');
      out.push(`  ── ${c.voiceId} ──`);
      if (!c.ok) {
        out.push(`     (no critique — ${clean(c.error ?? 'failed').slice(0, 160)})`);
        continue;
      }
      for (const cr of c.critiques) {
        out.push(`     [${cr.stance}] ${clean(cr.target)} — ${clean(cr.assessment).slice(0, 260)}`);
      }
      for (const ex of c.extensions) {
        out.push(`     + ${clean(ex.title)}`);
        if (ex.body) out.push(`         ${clean(ex.body).slice(0, 260)}`);
      }
    }
  }
  out.push('');
  const s = r.synthesis;
  out.push(
    `Round 3 · synthesis${s.by ? ` (by ${s.by})` : ''}${s.degraded ? ' — DEGRADED (deterministic fallback)' : ''}`
  );
  if (s.summary) out.push(`  ${clean(s.summary).slice(0, 400)}`);
  for (const ri of s.ranked) {
    out.push('');
    out.push(
      `  ${ri.rank}. ${clean(ri.title)}${ri.contributors.length ? `  [${ri.contributors.map(clean).join(', ')}]` : ''}`
    );
    if (ri.why) out.push(`     why:  ${clean(ri.why).slice(0, 300)}`);
    if (ri.risks) out.push(`     risk: ${clean(ri.risks).slice(0, 240)}`);
  }
  out.push('');
  console.log(out.join('\n'));
}

// Hard cap on a --file read. Only the first FILE_CONTEXT_BUDGET (24k) is ever embedded
// in a prompt, but fs.readFileSync pulls the WHOLE file into the heap first, so an
// unbounded --file is an OOM vector; 10 MiB is generous for any real context file.
const MAX_BRAINSTORM_FILE_BYTES = 10 * 1024 * 1024;

async function brainstormCommand(args: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        cwd: { type: 'string' },
        file: { type: 'string' },
        'evidence-root': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        json: { type: 'boolean' },
        synthesizer: { type: 'string' },
        timeout: { type: 'string' },
        voices: { type: 'string' },
        'voices-file': { type: 'string' },
      },
    });
  } catch (e) {
    console.error(`ensemble-ai brainstorm: ${(e as Error).message}`);
    console.error(BRAINSTORM_USAGE);
    return 3;
  }
  const { positionals, values } = parsed;
  if (values.help) {
    console.log(BRAINSTORM_USAGE);
    return 0;
  }
  const topic = positionals.join(' ').trim();
  if (!topic) {
    console.error(
      'ensemble-ai brainstorm: a topic is required, e.g. ensemble-ai brainstorm "naming options for X"'
    );
    console.error(BRAINSTORM_USAGE);
    return 3;
  }

  const cwd = values.cwd ? path.resolve(String(values.cwd)) : process.cwd();
  let fileContext: string | undefined;
  if (typeof values.file === 'string') {
    const filePath = path.resolve(cwd, values.file);
    try {
      const bytes = fs.statSync(filePath).size;
      if (bytes > MAX_BRAINSTORM_FILE_BYTES) {
        console.error(
          `ensemble-ai brainstorm: --file ${values.file} is too large (${bytes} bytes > ${MAX_BRAINSTORM_FILE_BYTES}-byte cap)`
        );
        return 3;
      }
      fileContext = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
      console.error(
        `ensemble-ai brainstorm: cannot read --file ${values.file}: ${(e as Error).message}`
      );
      return 3;
    }
  }

  // --evidence-root (hugin spec doc-review-evidence §3): a sealed directory of raw evidence every
  // voice reads on every call behind the review seats' fences; the prompt carries the file in
  // full plus the root's INDEX and the citation contract. Fails closed on a bad root.
  let evidenceInfo: EvidenceRootInfo | undefined;
  if (typeof values['evidence-root'] === 'string') {
    try {
      evidenceInfo = openEvidenceRoot(path.resolve(cwd, values['evidence-root']));
    } catch (e) {
      console.error(`ensemble-ai: ${(e as Error).message}`);
      return 3;
    }
    fileContext = composeEvidenceContext(fileContext, evidenceInfo);
  }

  // --voices: fail CLOSED on an unknown id (a typo must error, never silently run a
  // narrower roster than asked). Absent → undefined → the default roster.
  let voices: VoiceId[] | undefined;
  if (typeof values.voices === 'string') {
    const requested = values.voices.split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = requested.filter((id) => !isVoiceId(id));
    if (unknown.length > 0 || requested.length === 0) {
      console.error(
        `ensemble-ai brainstorm: --voices "${values.voices}" ${
          unknown.length ? `has unknown id(s): ${unknown.join(', ')}` : 'is empty'
        } (known: ${VOICE_IDS.join(', ')})`
      );
      return 3;
    }
    voices = parseVoiceIds(requested);
  }

  let synthesizer: VoiceId | undefined;
  if (typeof values.synthesizer === 'string') {
    if (!isVoiceId(values.synthesizer)) {
      console.error(
        `ensemble-ai brainstorm: --synthesizer "${values.synthesizer}" is not a known voice (known: ${VOICE_IDS.join(', ')})`
      );
      return 3;
    }
    synthesizer = values.synthesizer;
  }

  // --synthesizer must be IN the effective roster: pickSynthesizer only honors an
  // in-roster request and SILENTLY falls back to another voice otherwise, so an
  // out-of-roster id would be dropped without a word. Fail closed, exactly like
  // --voices does for an unknown id.
  const roster = voices ?? VOICE_IDS;
  if (synthesizer && !roster.includes(synthesizer)) {
    console.error(
      `ensemble-ai brainstorm: --synthesizer "${synthesizer}" is not in the voices roster (${roster.join(', ')})`
    );
    return 3;
  }

  let timeoutMs: number | undefined;
  if (typeof values.timeout === 'string') {
    const secs = Number(values.timeout);
    if (!Number.isFinite(secs) || secs <= 0) {
      console.error('ensemble-ai brainstorm: --timeout must be a positive number of seconds');
      return 3;
    }
    timeoutMs = Math.round(secs * 1000);
    if (timeoutMs < 1) {
      // A sub-millisecond value rounds to 0, and `timeoutMs ?? DEFAULT` does NOT restore
      // the default for a present-but-falsy 0 — the watchdog would fire at 0ms and kill
      // every voice instantly. Reject it as out of range.
      console.error('ensemble-ai brainstorm: --timeout is too small (rounds to 0ms)');
      return 3;
    }
  }

  let result: BrainstormResult;
  try {
    result = await runBrainstormMode({
      ...(evidenceInfo ? { evidenceRoot: evidenceInfo.root } : {}),
      fileContext,
      onProgress: stampProgress((line) => console.error(line)),
      synthesizer,
      timeoutMs,
      topic,
      voices,
      voicesFile:
        typeof values['voices-file'] === 'string' ? values['voices-file'] : undefined,
    });
  } catch (e) {
    // An unexpected orchestration failure is NOT "every voice failed" (exit 1, the
    // graceful all-voices-empty outcome below) — it is an operational error. Exit 3,
    // matching review mode's runReviewMode catch, so the two modes don't drift.
    console.error(`ensemble-ai brainstorm: ${(e as Error).message}`);
    return 3;
  }

  if (values.json) console.log(JSON.stringify(result, null, 2));
  else printBrainstorm(result);

  // 1 = nothing usable came back (every voice failed to produce ideas).
  const anyIdeas = result.generate.some((g) => g.ok && g.ideas.length > 0);
  return anyIdeas ? 0 : 1;
}

const CONSULT_USAGE = `ensemble-ai consult — convene multiple AI voices on a QUESTION.

Usage:
  ensemble-ai consult "<question>" [options]
  ensemble-ai ask "<question>" [options]      (alias)

Each voice answers the question INDEPENDENTLY (no anchoring), then one voice
synthesizes: what the voices AGREE on (the confident core) vs where they DIVERGE
(flagged "look closer", with who took which position) + a bottom-line
recommendation. Voices: codex + grok + claude by default. For decisions + research.

Options:
  --file <path>         include a file's contents as shared context for every voice
  --critique            run an extra round where each voice reviews the others'
                        answers before synthesis (default: off — answer→synthesize)
  --voices <ids>        comma-separated voice ids (default: codex,grok,claude)
  --synthesizer <id>    which voice runs the synthesis (default: claude if present)
  --debate              after the synthesis, the voices argue each DIVERGENCE with
                        evidence (doc quotes, web sources) — a voice may move only by
                        naming what moved it; a split stops once someone moves or no
                        new evidence comes — then a JUDGE that took no part rules each
                        split: settled / converged / judgement call / unverified, and
                        writes the final recommendation (default: off)
  --debate-rounds <n>   at most n evidence rounds (default 2, max 4)
  --judge <id>          the voice the judge runs through (default: the synthesizer's);
                        voices.json "judge": {voice, model, effort} pins its model so the
                        seat that rules is not the model that argued
  --timeout <seconds>   per-voice runaway backstop (default 1800; a silent voice is cut sooner)
  --voices-file <path>  voices config json (default ~/.ensemble-ai/voices.json)
  --json                print the full result as JSON instead of formatted text
  --cwd <dir>           working dir for --file resolution (default: cwd)
  --evidence-root <dir> a sealed evidence directory (outside $HOME) every voice reads on every
                        call behind the review fences; the file rides in full with its INDEX
  -h, --help            this help

Exit codes: 0 = produced answers (synthesis printed) · 1 = no usable output (every
voice failed) · 3 = usage or an unexpected operational error.`;

// One consult rendered for the terminal: the independent answers, then the
// synthesis split into AGREE / DIVERGE. Every line passed through clean() (voice
// text is untrusted — a crafted reply could carry ANSI escapes).
function printConsult(r: ConsultResult): void {
  const out: string[] = [];
  out.push('');
  out.push(`ensemble-ai consult — ${clean(r.question).slice(0, 200)}`);
  out.push(`  voices: ${r.roster.join(', ')}`);
  out.push('');
  out.push('Independent answers');
  for (const a of r.answers) {
    out.push('');
    out.push(`  ── ${a.voiceId} ──`);
    if (!a.ok) {
      out.push(`     (no answer — ${clean(a.error ?? 'failed').slice(0, 160)})`);
      continue;
    }
    if (a.summary) out.push(`     ${clean(a.summary).slice(0, 240)}`);
    if (a.answer) out.push(`     ${clean(a.answer).slice(0, 400)}`);
    for (const kp of a.keyPoints) out.push(`       · ${clean(kp).slice(0, 200)}`);
  }
  if (r.critique.length > 0) {
    out.push('');
    out.push('Cross-critique');
    for (const c of r.critique) {
      out.push('');
      out.push(`  ── ${c.voiceId} ──`);
      if (!c.ok) {
        out.push(`     (no notes — ${clean(c.error ?? 'failed').slice(0, 160)})`);
        continue;
      }
      for (const n of c.notes) {
        out.push(`     [${n.stance}] ${clean(n.target)} — ${clean(n.assessment).slice(0, 260)}`);
      }
    }
  }
  out.push('');
  const s = r.synthesis;
  out.push(
    `Synthesis${s.by ? ` (by ${s.by})` : ''}${s.degraded ? ' — DEGRADED (deterministic fallback, NOT compared for agreement)' : ''}`
  );
  if (s.summary) out.push(`  ${clean(s.summary).slice(0, 400)}`);
  if (s.agreements.length > 0) {
    out.push('');
    out.push('  ✓ AGREE (confident)');
    for (const a of s.agreements) {
      out.push(`     • ${clean(a.point).slice(0, 300)}${a.voices.length ? `  [${a.voices.map(clean).join(', ')}]` : ''}`);
    }
  }
  if (s.divergences.length > 0) {
    out.push('');
    out.push('  ⚠ DIVERGE (look closer)');
    for (const d of s.divergences) {
      out.push(`     • ${clean(d.point).slice(0, 300)}`);
      for (const p of d.positions) out.push(`         − ${clean(p).slice(0, 240)}`);
    }
  }
  if (s.recommendation) {
    out.push('');
    out.push(r.debate?.recommendation ? '  → Draft recommendation (before the debate)' : '  → Recommendation');
    out.push(`     ${clean(s.recommendation).slice(0, 500)}`);
  }
  const d = r.debate;
  if (d) {
    out.push('');
    const j = d.judge;
    out.push(
      `Debate — ${d.rounds.length} round(s) on ${d.splits.length} split(s) · judge ${j.voiceId} ${j.model}@${j.effort}${j.independent ? ' (independent)' : ' (blind · same model argued a side)'}${j.ok ? '' : ` — ${clean(j.error ?? 'failed').slice(0, 120)}`}`
    );
    if (d.summary) out.push(`  ${clean(d.summary).slice(0, 400)}`);
    for (const sp of d.splits) {
      const ruling = d.rulings.find((x) => x.splitId === sp.id);
      out.push('');
      out.push(`  • ${clean(sp.point).slice(0, 300)}`);
      for (const rd of d.rounds) {
        for (const v of rd.voices) {
          const e = v.entries.find((x) => x.splitId === sp.id);
          if (e) out.push(`      r${rd.round} ${v.voiceId} [${e.stance}] ${clean(e.position).slice(0, 200)} · ${e.evidence.length} evidence`);
        }
      }
      if (ruling) {
        out.push(`      ⇒ ${ruling.outcome.toUpperCase()}: ${clean(ruling.direction).slice(0, 300)}`);
        if (ruling.why) out.push(`        ${clean(ruling.why).slice(0, 300)}`);
        if (ruling.whatWouldSettle) out.push(`        would settle it: ${clean(ruling.whatWouldSettle).slice(0, 200)}`);
        if (ruling.defaultIfUndecided) out.push(`        default: ${clean(ruling.defaultIfUndecided).slice(0, 200)}`);
      } else {
        out.push('      ⇒ (no ruling)');
      }
    }
    if (d.recommendation) {
      out.push('');
      out.push('  → Final recommendation (judge)');
      out.push(`     ${clean(d.recommendation).slice(0, 800)}`);
    }
  }
  out.push('');
  console.log(out.join('\n'));
}

async function consultCommand(args: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        critique: { type: 'boolean' },
        cwd: { type: 'string' },
        debate: { type: 'boolean' },
        'debate-rounds': { type: 'string' },
        file: { type: 'string' },
        'evidence-root': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        json: { type: 'boolean' },
        judge: { type: 'string' },
        synthesizer: { type: 'string' },
        timeout: { type: 'string' },
        voices: { type: 'string' },
        'voices-file': { type: 'string' },
      },
    });
  } catch (e) {
    console.error(`ensemble-ai consult: ${(e as Error).message}`);
    console.error(CONSULT_USAGE);
    return 3;
  }
  const { positionals, values } = parsed;
  if (values.help) {
    console.log(CONSULT_USAGE);
    return 0;
  }
  const question = positionals.join(' ').trim();
  if (!question) {
    console.error(
      'ensemble-ai consult: a question is required, e.g. ensemble-ai consult "should I use Postgres or SQLite for X?"'
    );
    console.error(CONSULT_USAGE);
    return 3;
  }

  const cwd = values.cwd ? path.resolve(String(values.cwd)) : process.cwd();
  let fileContext: string | undefined;
  if (typeof values.file === 'string') {
    const filePath = path.resolve(cwd, values.file);
    try {
      const bytes = fs.statSync(filePath).size;
      if (bytes > MAX_BRAINSTORM_FILE_BYTES) {
        console.error(
          `ensemble-ai consult: --file ${values.file} is too large (${bytes} bytes > ${MAX_BRAINSTORM_FILE_BYTES}-byte cap)`
        );
        return 3;
      }
      fileContext = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
      console.error(
        `ensemble-ai consult: cannot read --file ${values.file}: ${(e as Error).message}`
      );
      return 3;
    }
  }

  // --evidence-root (hugin spec doc-review-evidence §3): a sealed directory of raw evidence every
  // voice reads on every call behind the review seats' fences; the prompt carries the file in
  // full plus the root's INDEX and the citation contract. Fails closed on a bad root.
  let evidenceInfo: EvidenceRootInfo | undefined;
  if (typeof values['evidence-root'] === 'string') {
    try {
      evidenceInfo = openEvidenceRoot(path.resolve(cwd, values['evidence-root']));
    } catch (e) {
      console.error(`ensemble-ai: ${(e as Error).message}`);
      return 3;
    }
    fileContext = composeEvidenceContext(fileContext, evidenceInfo);
  }

  // --voices: fail CLOSED on an unknown id (a typo must error, never silently run a
  // narrower roster than asked). Absent → undefined → the default roster.
  let voices: VoiceId[] | undefined;
  if (typeof values.voices === 'string') {
    const requested = values.voices.split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = requested.filter((id) => !isVoiceId(id));
    if (unknown.length > 0 || requested.length === 0) {
      console.error(
        `ensemble-ai consult: --voices "${values.voices}" ${
          unknown.length ? `has unknown id(s): ${unknown.join(', ')}` : 'is empty'
        } (known: ${VOICE_IDS.join(', ')})`
      );
      return 3;
    }
    voices = parseVoiceIds(requested);
  }

  let synthesizer: VoiceId | undefined;
  if (typeof values.synthesizer === 'string') {
    if (!isVoiceId(values.synthesizer)) {
      console.error(
        `ensemble-ai consult: --synthesizer "${values.synthesizer}" is not a known voice (known: ${VOICE_IDS.join(', ')})`
      );
      return 3;
    }
    synthesizer = values.synthesizer;
  }

  // --synthesizer must be IN the effective roster: pickSynthesizer only honors an
  // in-roster request and SILENTLY falls back otherwise, so an out-of-roster id would
  // be dropped without a word. Fail closed, exactly like --voices.
  const roster = voices ?? VOICE_IDS;
  if (synthesizer && !roster.includes(synthesizer)) {
    console.error(
      `ensemble-ai consult: --synthesizer "${synthesizer}" is not in the voices roster (${roster.join(', ')})`
    );
    return 3;
  }

  let timeoutMs: number | undefined;
  if (typeof values.timeout === 'string') {
    const secs = Number(values.timeout);
    if (!Number.isFinite(secs) || secs <= 0) {
      console.error('ensemble-ai consult: --timeout must be a positive number of seconds');
      return 3;
    }
    timeoutMs = Math.round(secs * 1000);
    if (timeoutMs < 1) {
      // A sub-millisecond value rounds to 0, and `timeoutMs ?? DEFAULT` does NOT
      // restore the default for a present-but-falsy 0 — the watchdog would fire at
      // 0ms and kill every voice instantly. Reject it as out of range.
      console.error('ensemble-ai consult: --timeout is too small (rounds to 0ms)');
      return 3;
    }
  }

  // --debate: rounds in 1..MAX; --judge must be a known voice (it need not be in the roster —
  // the point is a seat that did not argue). The judge's model/effort come from voices.json
  // `judge` (voice/model/effort), with --judge overriding the voice id. Fail closed on bad values.
  let debate: DebateOptions | undefined;
  if (values.debate || typeof values['debate-rounds'] === 'string' || typeof values.judge === 'string') {
    let rounds = DEFAULT_DEBATE_ROUNDS;
    if (typeof values['debate-rounds'] === 'string') {
      const n = Number(values['debate-rounds']);
      if (!Number.isInteger(n) || n < 1 || n > MAX_DEBATE_ROUNDS) {
        console.error(`ensemble-ai consult: --debate-rounds must be an integer from 1 to ${MAX_DEBATE_ROUNDS}`);
        return 3;
      }
      rounds = n;
    }
    const voicesFile = typeof values['voices-file'] === 'string' ? values['voices-file'] : undefined;
    const spec = loadJudge(voicesFile);
    let judge: VoiceId | undefined = spec.voice;
    if (typeof values.judge === 'string') {
      if (!isVoiceId(values.judge)) {
        console.error(`ensemble-ai consult: --judge "${values.judge}" is not a known voice (known: ${VOICE_IDS.join(', ')})`);
        return 3;
      }
      judge = values.judge;
    }
    const configs = loadVoices(voicesFile);
    debate = {
      rounds,
      ...(judge ? { judge, judgeConfig: judgeConfig(spec, judge, configs) } : {}),
    };
  }

  let result: ConsultResult;
  try {
    result = await runConsultMode({
      critique: Boolean(values.critique),
      ...(debate ? { debate } : {}),
      ...(evidenceInfo ? { evidenceRoot: evidenceInfo.root } : {}),
      fileContext,
      onProgress: stampProgress((line) => console.error(line)),
      question,
      synthesizer,
      timeoutMs,
      voices,
      voicesFile:
        typeof values['voices-file'] === 'string' ? values['voices-file'] : undefined,
    });
  } catch (e) {
    // An unexpected orchestration failure is NOT "every voice failed" (exit 1) — it is
    // an operational error. Exit 3, matching review/brainstorm, so the modes don't drift.
    console.error(`ensemble-ai consult: ${(e as Error).message}`);
    return 3;
  }

  if (values.json) console.log(JSON.stringify(result, null, 2));
  else printConsult(result);

  // 1 = nothing usable came back (every voice failed to answer).
  const anyAnswers = result.answers.some((a) => a.ok);
  return anyAnswers ? 0 : 1;
}

// ── Plumbing commands (no reviewer runs) ─────────────────────────────────────

// Validate an EXPLICIT `--reviewers` token list (split/trim), failing closed if any
// token is unknown or the list is empty — a typo must never silently narrow the
// policy. The fail-closed source of truth for the PLUMBING gate/preview
// (parseRequiredReviewers). Review mode resolves its own roster via resolveReviewRoster
// (which additionally knows the default-on `claude` id). Returns the ids or an error code.
function parseReviewerList(
  raw: string,
  cmd: string
): ReviewerId[] | { code: number } {
  const requested = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = requested.filter((id) => !isReviewerId(id));
  if (unknown.length > 0 || requested.length === 0) {
    console.error(
      `ensemble-ai ${cmd}: --reviewers "${raw}" ${
        unknown.length ? `has unknown id(s): ${unknown.join(', ')}` : 'is empty'
      } (known: ${REVIEWER_IDS.join(', ')})`
    );
    return { code: 3 };
  }
  return parseReviewerIds(requested) as ReviewerId[];
}

// Parse `--optional-reviewers` (review/security): the CORE seats whose failure must not fail the
// run. Only codex/grok qualify — the claude producer is the reviewer of last resort and is never
// optional — and every listed seat must be on the run's resolved core roster, else the flag would
// describe a seat that never runs. Absent → none (every seat required, the pre-flag contract).
export function resolveOptionalReviewers(
  raw: string | boolean | undefined,
  rosterCore: readonly ReviewerId[],
  cmd: string
): ReviewerId[] | { code: number } {
  if (typeof raw !== 'string') return [];
  const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
  const nonCore = ids.filter((id) => !isCoreReviewerId(id));
  if (ids.length === 0 || nonCore.length > 0) {
    console.error(
      `ensemble-ai ${cmd}: --optional-reviewers "${raw}" ${
        ids.length === 0 ? 'is empty' : `names ${nonCore.join(', ')}`
      } — only the cross-vendor core seats can be optional (${CORE_REVIEWER_IDS.join(', ')}); the claude producer is always required`
    );
    return { code: 3 };
  }
  const core = ids as ReviewerId[];
  const offRoster = core.filter((id) => !rosterCore.includes(id));
  if (offRoster.length > 0) {
    console.error(
      `ensemble-ai ${cmd}: --optional-reviewers names ${offRoster.join(', ')}, which --reviewers left off this run's roster (${rosterCore.join(', ')})`
    );
    return { code: 3 };
  }
  return core;
}

// Parse a fail-closed `--reviewers` list. Unlike review mode (where absent → undefined →
// "run all"), the gate/preview need a CONCRETE required set, so the caller supplies the
// default for an absent flag — and the two callers need DIFFERENT defaults. The `receipt`
// path defaults to the receipt-minting CORE (codex/grok — what index.ts keys `completed`/
// `reviewerPolicy` by; claude rides along only as a stamped peerReviewer). Defaulting it to
// the full registry would compute a policyHash over a reviewer no receipt was minted with, so
// a genuinely-reviewed diff reports "no receipt". The `diff` cost-preview defaults to the full
// REVIEWER_IDS registry — an honest 3-seat label, since the claude layer is default-on. `claude`
// is a valid EXPLICIT `--reviewers` id in both.
export function parseRequiredReviewers(
  raw: string | undefined,
  cmd: string,
  defaultIds: readonly ReviewerId[]
): ReviewerId[] | { code: number } {
  return raw === undefined ? [...defaultIds] : parseReviewerList(raw, cmd);
}

// Parse `--conventions a.md,b.md` into an explicit path list (the config lever for
// non-standard layouts) — additive to auto-detection. Empty/absent → undefined.
function parseConventionPaths(
  raw: string | boolean | undefined
): string[] | undefined {
  if (typeof raw !== 'string') return undefined;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : undefined;
}

// A byte budget flag: a positive INTEGER no larger than any reader could sensibly hold —
// a fractional cap degrades to 1-byte reads and a cap past the allocator's limit made
// every file read fail silently ("0/0 files gathered").
const MAX_BYTES_FLAG = 64 * 1024 * 1024;
// A small positive integer flag (`--max-chunks`): 1..MAX_CHUNKS_FLAG. Absent ⇒ undefined (the
// engine default applies); anything else is a usage error, never a silent clamp.
const MAX_CHUNKS_FLAG = 64;
function positiveCount(
  raw: string | undefined,
  cmd: string,
  flag: string
): number | undefined | { code: number } {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_CHUNKS_FLAG) {
    console.error(`ensemble-ai ${cmd}: ${flag} must be a positive integer (at most ${MAX_CHUNKS_FLAG})`);
    return { code: 3 };
  }
  return n;
}

function positiveCeiling(
  raw: string | undefined,
  cmd: string,
  flag = '--ceiling'
): number | undefined | { code: number } {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_BYTES_FLAG) {
    console.error(`ensemble-ai ${cmd}: ${flag} must be a positive integer of bytes (at most ${MAX_BYTES_FLAG})`);
    return { code: 3 };
  }
  return n;
}

const RECEIPT_USAGE = `ensemble-ai receipt — the content-tied diff-receipt gate primitive.

Usage:
  ensemble-ai receipt verify [<path>] [options]   check the CURRENT diff is reviewed
  ensemble-ai receipt show   [<path>] [options]   pretty-print a receipt

verify recomputes the current diff's identity (repo · base/head · content digest)
and checks it against the stored (or --path) receipt: exit 0 = reviewed & current;
NON-ZERO (3) = missing / stale (commits since review) / under-policy / under-coverage,
with the reason printed. This is what a pre-PR \`gh pr create\` hook calls.
show prints a receipt's fields (given a <path>, else looked up for the current diff).

TRUST: by default a pass is TRUSTED BY ATTESTATION (the receipt's completed[]), NOT
proven by reviewer artifacts — a hand-written receipt with a matching diff digest
would also pass, so verify prints a loud warning. A pre-PR gate MUST use --strict
(--require-artifacts) with --trail <dir>, which requires the real per-reviewer
artifacts and FAILS CLOSED (non-zero) on an attestation-only receipt. (Cryptographic
receipt signing — proof against a fabricated receipt+artifacts — is a documented v2.)

Options:
  --base <ref>          base ref for the current-branch diff (default: origin/HEAD)
  --staged              use the staged diff (\`git diff --cached\`) as the current state
  --working-tree        use uncommitted tracked changes (\`git diff HEAD\`)
  --repo <dir>          the repo to verify, AND a request for WORKTREE evidence: verify then asks
  --companion <n>=<dir>[,<n2>=<dir2>] sibling repos' exports (pinned commit, no .git) placed read-only
                        inside the worktree under .companions/<n>/ as context (needs --repo)
                        the stronger question "was this reviewed with whole-project evidence?" and
                        FAILS (evidence-degraded) on a receipt whose realized per-seat evidence is
                        weaker, naming the seat. Every receipt minted so far is packet-evidenced.
  --accept-degraded     with --repo: accept a receipt whose realized evidence is weaker than the
                        worktree evidence you asked for. Deliberate, never the default.
  --reviewers <ids>     required reviewer policy (default: all configured)
  --ceiling <bytes>     coverage byte ceiling (default 200000)
  --store <dir>         receipt store dir (default: ~/.ensemble-ai/receipts)
  --trail <dir>         a run trail dir to PROVE the immutable reviewer artifacts
                        (default: trust the receipt's completed[] — see receipt.ts)
  --strict, --require-artifacts
                        REQUIRE the real trail artifacts (use with --trail): an
                        attestation-only receipt FAILS CLOSED. The pre-PR hook's mode.
  --cwd <dir>           repo working dir (default: cwd)
  -h, --help            this help`;

async function receiptCommand(args: string[]): Promise<number> {
  const sub = args[0];
  if (!sub || sub === '-h' || sub === '--help') {
    console.log(RECEIPT_USAGE);
    return sub ? 0 : 3;
  }
  if (sub !== 'verify' && sub !== 'show') {
    console.error(
      `ensemble-ai receipt: unknown subcommand "${sub}" (expected: verify | show)`
    );
    console.error(RECEIPT_USAGE);
    return 3;
  }
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ positionals, values } = parseArgs({
      args: args.slice(1),
      allowPositionals: true,
      options: {
        'accept-degraded': { type: 'boolean' },
        base: { type: 'string' },
        ceiling: { type: 'string' },
        cwd: { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        repo: { type: 'string' },
        'require-artifacts': { type: 'boolean' },
        reviewers: { type: 'string' },
        staged: { type: 'boolean' },
        store: { type: 'string' },
        strict: { type: 'boolean' },
        trail: { type: 'string' },
        'working-tree': { type: 'boolean' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai receipt: ${(e as Error).message}`);
    console.error(RECEIPT_USAGE);
    return 3;
  }
  if (values.help) {
    console.log(RECEIPT_USAGE);
    return 0;
  }

  const receiptPathArg =
    typeof positionals[0] === 'string' ? path.resolve(positionals[0]) : undefined;
  // Read + SHAPE-VALIDATE an explicit receipt file (Codex LOW: no blind cast). Returns
  // a discriminated result so the caller can print WHY a malformed/partial file failed
  // — unreadable, non-JSON, or the specific missing/invalid fields — not a blank "cannot
  // read". Not a trust check (a well-formed forged receipt still parses → strict verify).
  const readReceiptFile = (
    p: string
  ): { receipt: DiffReviewReceipt } | { error: string } => {
    let raw: string;
    try {
      raw = fs.readFileSync(p, 'utf8');
    } catch (e) {
      return { error: `cannot read receipt ${p}: ${(e as Error).message}` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      return { error: `receipt ${p} is not valid JSON: ${(e as Error).message}` };
    }
    try {
      return { receipt: validateReceiptShape(parsed) };
    } catch (e) {
      return { error: `receipt ${p}: ${(e as Error).message}` };
    }
  };

  // `show <path>` needs no git — just read + print the receipt file.
  if (sub === 'show' && receiptPathArg) {
    const res = readReceiptFile(receiptPathArg);
    if ('error' in res) {
      console.error(`ensemble-ai receipt show: ${res.error}`);
      return 3;
    }
    console.log(formatReceipt(res.receipt));
    return 0;
  }

  const required = parseRequiredReviewers(
    typeof values.reviewers === 'string' ? values.reviewers : undefined,
    'receipt',
    CORE_REVIEWER_IDS
  );
  if ('code' in required) return required.code;
  const ceiling = positiveCeiling(
    typeof values.ceiling === 'string' ? values.ceiling : undefined,
    'receipt'
  );
  if (typeof ceiling === 'object') return ceiling.code;
  // Resolve the coverage ceiling ONCE so the live diff (acquireDiff) and the receipt
  // key's policyHash are sized under the SAME value — no second `?? DEFAULT` that could
  // silently drift and make a genuinely-reviewed diff report no-receipt.
  const ceilingBytes = ceiling ?? DEFAULT_COVERAGE_CEILING;
  if (typeof values.repo === 'string' && typeof values.cwd === 'string') {
    console.error(`ensemble-ai receipt ${sub}: choose at most one of --repo / --cwd (both name the repo to verify)`);
    return 3;
  }
  const repoLocation = typeof values.repo === 'string' ? path.resolve(values.repo) : undefined;
  const cwd = repoLocation ?? (values.cwd ? path.resolve(String(values.cwd)) : process.cwd());

  // WORKTREE-EVIDENCE INTENT (spec §8, narrowed by gate-r2): passing the repo location IS the
  // request for worktree evidence. So `--repo` makes `verify` ask a strictly stronger question —
  // "was this diff reviewed with whole-project evidence?" — and a receipt whose REALIZED per-seat
  // evidence is weaker fails with `evidence-degraded`, naming the seat. Every receipt on disk today
  // is a legacy (v1) one with no realized map = `unknown` = weaker, so `--repo` fails them all: that
  // is the contract, not a bug. `--accept-degraded` takes the weaker evidence deliberately.
  //
  // Only the REQUIRED reviewer seats are compared — the seats this caller's policy names. The gate's
  // own realized class is recorded in the receipt (pin 1) and readable via `receipt show`; it is not
  // folded in here, because a `--no-claude` run legitimately has no gate and must not read as a gap.
  const intendedEvidence: EvidenceMap | undefined = repoLocation
    ? Object.fromEntries(required.map((id) => [id, 'worktree' as const]))
    : undefined;
  const acceptDegraded = Boolean(values['accept-degraded']);
  if (acceptDegraded && !intendedEvidence) {
    console.error(
      'ensemble-ai receipt: --accept-degraded only means something with --repo (it accepts evidence weaker than the worktree evidence --repo asks for)'
    );
    return 3;
  }

  // At most one explicit source, mirroring selectDiffSource for the review/diff commands
  // — otherwise acquireDiff silently prefers --staged and drops --working-tree, gating
  // the wrong diff identity with no error.
  if (Boolean(values.staged) && Boolean(values['working-tree'])) {
    console.error(
      `ensemble-ai receipt ${sub}: choose at most one of --staged / --working-tree`
    );
    return 3;
  }

  // Both `verify` and `show`-without-path need the LIVE diff identity to derive the
  // receipt key. Fail closed (exit 3) if the base can't be resolved.
  let acquired: AcquiredDiff;
  try {
    acquired = acquireDiff({
      base: typeof values.base === 'string' ? values.base : undefined,
      ceilingBytes,
      cwd,
      staged: Boolean(values.staged),
      workingTree: Boolean(values['working-tree']),
    });
  } catch (e) {
    console.error(`ensemble-ai receipt ${sub}: ${(e as Error).message}`);
    return 3;
  }
  const key: ReceiptKey = {
    baseSha: acquired.baseSha,
    diffDigest: acquired.canonicalDigest,
    headSha: acquired.headSha,
    policyHash: computePolicyHash({
      coveragePolicy: { ceilingBytes },
      diffMode: acquired.mode,
      reviewerPolicy: required,
    }),
    repo: acquired.repoId,
  };
  const store = values.store ? path.resolve(String(values.store)) : defaultReceiptStore();

  if (sub === 'show') {
    const receipt = readReceipt(store, key);
    if (!receipt) {
      console.error(
        `ensemble-ai receipt show: no receipt for the current diff (repo ${key.repo ?? '(none)'}, head ${key.headSha}) in ${store}`
      );
      return 3;
    }
    console.log(formatReceipt(receipt));
    return 0;
  }

  // verify: read the receipt from --path (explicit) or the store (by key), then run
  // the SAME live validation the engine ships (isDiffReviewed via verifyReceipt).
  let explicit: DiffReviewReceipt | null = null;
  if (receiptPathArg) {
    const res = readReceiptFile(receiptPathArg);
    if ('error' in res) {
      console.error(`ensemble-ai receipt verify: ${res.error}`);
      return 3;
    }
    explicit = res.receipt;
  }
  const verifyDeps = {
    acceptDegraded,
    intendedEvidence,
    // NOTE: `key` above is the LEGACY (v1) policy hash, which is also the key every receipt on disk
    // is addressed by. Worktree runs will mint v2-keyed receipts once the seat spawn lands; at that
    // point this must compute the v2 key (which binds the run's sandbox profiles) and pass the v1
    // key as `legacyKey` — resolveReceipt already implements that fallback. Until a v2 receipt can
    // exist, computing a v2 key here would only fail every lookup.
    // An explicit --path receipt must still match the FULL live identity — repo + both
    // SHAs + policyHash — exactly as the store lookup binds it (the store file is
    // addressed by the full-key hash). Without this, `verify <path>` degrades to a
    // digest-only check, a strictly weaker gate than `verify` (store). The digest stays
    // with isDiffReviewed so a digest-only drift still reports `stale`.
    readReceipt: receiptPathArg
      ? (k: ReceiptKey): DiffReviewReceipt | null =>
          explicit && receiptIdentityMatches(explicit, k) ? explicit : null
      : (k: ReceiptKey) => readReceipt(store, k),
    strict: Boolean(values.strict || values['require-artifacts']),
    trailDir: typeof values.trail === 'string' ? path.resolve(values.trail) : undefined,
  };
  const state = verifyReceipt({ coverage: acquired.coverage, key, required }, verifyDeps);
  console.log(formatVerify(state, key));
  // A PASS with no artifact proof (default mode, no --trail) is trusted-by-attestation
  // and thus forgeable — say so LOUDLY so it is never a silent gate. A strict/--trail
  // pass is artifact-proven → no warning.
  if (state.reviewed && isAttestedOnly(verifyDeps)) {
    console.error(
      'WARNING: this PASS is TRUSTED BY ATTESTATION (the receipt\'s completed[]), NOT proven by reviewer artifacts — a hand-written receipt with a matching diff digest would also pass. For an artifact-proven gate (e.g. a pre-PR hook) run with --strict (--require-artifacts) and --trail <run-trail-dir>.'
    );
  }
  return verifyExitCode(state);
}

const REVIEWERS_USAGE = `ensemble-ai reviewers — list the configured cross-vendor registry (read-only).

Usage:
  ensemble-ai reviewers [options]
  ensemble-ai config    [options]      (alias)

Prints the review/security reviewers (from reviewers.json) and the brainstorm/
consult voices (from voices.json) — id · vendor · model · effort · advisor · sandbox —
plus which config file each came from (or "baked defaults"). No mutation.

Options:
  --reviewers-file <path>   reviewers config (default ~/.ensemble-ai/reviewers.json)
  --voices-file <path>      voices config (default ~/.ensemble-ai/voices.json)
  --json                    print the resolved registry as JSON
  -h, --help                this help`;

async function reviewersCommand(args: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args,
      allowPositionals: false,
      options: {
        help: { short: 'h', type: 'boolean' },
        json: { type: 'boolean' },
        'reviewers-file': { type: 'string' },
        'voices-file': { type: 'string' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai reviewers: ${(e as Error).message}`);
    console.error(REVIEWERS_USAGE);
    return 3;
  }
  if (values.help) {
    console.log(REVIEWERS_USAGE);
    return 0;
  }
  const reviewersFile =
    typeof values['reviewers-file'] === 'string'
      ? path.resolve(values['reviewers-file'])
      : REVIEWERS_FILE;
  const voicesFile =
    typeof values['voices-file'] === 'string'
      ? path.resolve(values['voices-file'])
      : VOICES_FILE;
  // The gate and holistic seats resolve from the SAME voices.json (no run flags here — `config` is a
  // read-only view, so source ∈ {file, default}); a junk/`cmd`-bearing entry warns loudly on stderr.
  // Each seat's one throw — an invalid advisor, which every command that spawns the seat refuses —
  // is replaced by a parse that keeps the value as written: `config` is the diagnosis, so the row
  // shows the seat's resolved fields and marks only the advisor, as the claude voice row does.
  const warn = (m: string) => console.error(`· ${m}`);
  let gateAdvisor: unknown;
  const gateSeat = loadGateSeat(voicesFile, {}, warn, (v) => {
    gateAdvisor = v;
    return undefined;
  });
  let holisticAdvisor: unknown;
  const holisticSeat = loadHolisticSeat(voicesFile, {}, warn, (v) => {
    holisticAdvisor = v;
    return undefined;
  });
  let productAdvisor: unknown;
  const productSeat = loadProductSeat(voicesFile, {}, warn, (v) => {
    productAdvisor = v;
    return undefined;
  });
  // ONE parse of reviewers.json feeds the roster, the enabled set and the off list, so the
  // three cannot disagree about a `disabledUntil` boundary crossing between two reads.
  const reviewersConfig = loadReviewers(reviewersFile);
  const enabledIds = enabledReviewerIds(reviewersConfig);
  const view: RegistryView = {
    enabledReviewerIds: enabledIds,
    gate: {
      ...(gateAdvisor === undefined ? {} : { advisor: gateAdvisor }),
      effort: gateSeat.config.effort,
      effortSource: gateSeat.effortSource,
      model: gateSeat.config.model,
      modelSource: gateSeat.modelSource,
      vendor: gateSeat.vendor,
      vendorSource: gateSeat.vendorSource,
      ...(gateSeat.config.web === true ? { web: true } : {}),
    },
    holistic: {
      ...(holisticAdvisor === undefined ? {} : { advisor: holisticAdvisor }),
      effort: holisticSeat.effort,
      model: holisticSeat.model,
      ...(holisticSeat.web === true ? { web: true } : {}),
    },
    offSeats: offSeatsOf(reviewersConfig, enabledIds),
    product: {
      ...(productAdvisor === undefined ? {} : { advisor: productAdvisor }),
      effort: productSeat.effort,
      model: productSeat.model,
      ...(productSeat.web === true ? { web: true } : {}),
    },
    reviewers: REVIEWER_IDS.map((id) => reviewersConfig[id]),
    reviewersFile,
    reviewersFileExists: fs.existsSync(reviewersFile),
    voices: listVoices(voicesFile),
    voicesFile,
    voicesFileExists: fs.existsSync(voicesFile),
  };
  if (values.json) console.log(JSON.stringify(view, null, 2));
  else console.log(renderRegistry(view));
  return 0;
}

const DIFF_USAGE = `ensemble-ai diff — show the assembled review packet WITHOUT running a reviewer.

Usage:
  ensemble-ai diff [<pr-url>] [options]

A cost-preview / debug of the EXACT packet the reviewers would receive: the diff
identity + coverage, the per-section manifest (what the reviewer sees), and the
prompt size — no vendor is called, nothing is spent.

On a PR source this preview omits two sections \`review\` would add: the PR's own
description (the directive) and the CI evidence — both are fetched through \`gh\`,
so the real packet is LARGER than what this prints.

Diff source (give at most ONE; default = current branch, like \`ensemble-ai review\`):
  (default)            <base>...HEAD — the current branch vs origin/HEAD
  <pr-url>             a positional GitHub PR URL — sugar for \`--pr <url>\`
  --pr <N|url>         the diff of a GitHub PR: a bare integer N (\`gh pr diff <N>\` in
                       the cwd) OR a full URL → \`gh pr diff <N> -R <owner>/<repo>\`
  --staged             staged changes (\`git diff --cached\`)
  --working-tree       uncommitted tracked changes vs HEAD
  --diff-file <path>   a raw unified diff from a file
  (stdin)              a piped diff

Options:
  --base <ref>          base ref for the default (commit) mode
  --profile <p>         packet profile: code (default) | security
  --reviewers <ids>     reviewers to size the cost preview against (default: all)
  --conventions <paths> extra convention files to gather (comma-separated, in-repo)
  --no-conventions      do NOT gather the repo's conventions into the packet
  --ceiling <bytes>     coverage byte ceiling (default 200000) — one packet; a larger change
                        previews as PARTS of this size
  --max-chunks <n>      cap on review parts (default ${DEFAULT_MAX_CHUNKS})
  --convention-cap <bytes>  conventions byte cap (default 150000)
  --full                print the ENTIRE rendered prompt (the literal payload)
  --json                print { packet, prompt } as JSON
  --cwd <dir>           repo working dir (default: cwd)
  -h, --help            this help`;

async function diffCommand(args: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        base: { type: 'string' },
        ceiling: { type: 'string' },
        'convention-cap': { type: 'string' },
        conventions: { type: 'string' },
        cwd: { type: 'string' },
        'diff-file': { type: 'string' },
        full: { type: 'boolean' },
        'max-chunks': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        json: { type: 'boolean' },
        'no-conventions': { type: 'boolean' },
        pr: { type: 'string' },
        profile: { type: 'string' },
        reviewers: { type: 'string' },
        staged: { type: 'boolean' },
        'working-tree': { type: 'boolean' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai diff: ${(e as Error).message}`);
    console.error(DIFF_USAGE);
    return 3;
  }
  if (values.help) {
    console.log(DIFF_USAGE);
    return 0;
  }

  let profile: ReviewProfile = 'code';
  if (typeof values.profile === 'string') {
    if (values.profile !== 'code' && values.profile !== 'security') {
      console.error(
        `ensemble-ai diff: --profile must be "code" or "security" (got "${values.profile}")`
      );
      return 3;
    }
    profile = values.profile;
  }
  const reviewers = parseRequiredReviewers(
    typeof values.reviewers === 'string' ? values.reviewers : undefined,
    'diff',
    REVIEWER_IDS
  );
  if ('code' in reviewers) return reviewers.code;
  const ceiling = positiveCeiling(
    typeof values.ceiling === 'string' ? values.ceiling : undefined,
    'diff'
  );
  if (typeof ceiling === 'object') return ceiling.code;
  const conventionCap = positiveCeiling(
    typeof values['convention-cap'] === 'string' ? values['convention-cap'] : undefined,
    'diff',
    '--convention-cap'
  );
  if (typeof conventionCap === 'object') return conventionCap.code;
  const maxChunks = positiveCount(
    typeof values['max-chunks'] === 'string' ? values['max-chunks'] : undefined,
    'diff',
    '--max-chunks'
  );
  if (typeof maxChunks === 'object') return maxChunks.code;
  const cwd = values.cwd ? path.resolve(String(values.cwd)) : process.cwd();

  const source = resolveDiffSourceForCommand(values, positionals, 'diff', cwd);
  if ('code' in source) return source.code;

  let acquired: AcquiredDiff;
  try {
    acquired = acquireDiff({
      base: typeof values.base === 'string' ? values.base : undefined,
      ceilingBytes: ceiling,
      cwd,
      diffMode: source.diffMode,
      diffText: source.diffText,
      headShaOverride: source.headShaOverride,
      ...(maxChunks !== undefined ? { maxChunks } : {}),
      repoIdOverride: source.postTarget?.repoSlug
        ? repoIdFromSlug(source.postTarget.repoSlug)
        : undefined,
      staged: source.staged,
      workingTree: source.workingTree,
    });
  } catch (e) {
    console.error(`ensemble-ai diff: ${(e as Error).message}`);
    return 3;
  }

  // Gather the conventions the reviewers WOULD see — through the SAME gatherer the
  // review path uses, so this preview never drifts from the real payload. Off with
  // --no-conventions; fs reader for local sources, gh reader for a `--pr <url>`.
  let agentsMd: string | undefined;
  let conventions: ConventionManifest | undefined;
  // Same rule as the review path: an unresolvable URL PR gathers NOTHING rather than
  // the local (different) repo's conventions — a resolved URL PR still gathers from the
  // PR repo via source.conventionsCtx (the gh reader), so the preview matches the review.
  if (!values['no-conventions'] && !source.noLocalConventions) {
    const reader = buildConventionReader(cwd, source.conventionsCtx);
    if (reader) {
      const changed = acquired.files
        .map((f) => f.path)
        .filter((p) => p && p !== 'unknown');
      const gathered = await gatherConventions(reader, changed, {
        capBytes: conventionCap,
        conventions: parseConventionPaths(values.conventions),
      });
      if (gathered.text.trim()) agentsMd = gathered.text;
      conventions = gathered.manifest;
    }
  }

  const preview = buildPacketPreview(acquired, profile, agentsMd, conventions?.capBytes, ceiling);
  if (values.json) {
    console.log(
      JSON.stringify(
        { conventions, packet: preview.packet, prompt: preview.prompt },
        null,
        2
      )
    );
  } else {
    console.log(
      renderPacketPreview(acquired, preview, {
        conventions,
        full: Boolean(values.full),
        profile,
        reviewers,
      })
    );
  }
  return 0;
}

const PUSH_FENCE_USAGE = `ensemble-ai push-fence — may the FIX tail push to this PR's head ref?

Usage:
  ensemble-ai push-fence --pr <N|url> [--cwd <dir>]

The FIX tail (/ensemble-ai-review-fix) fixes findings in your session and pushes to the PR's
head branch. It must never push to a branch you do not own — a contributor's fork branch is
theirs, and rewriting it is not a review action. Run this BEFORE any push.

Exit 0 = you own the head ref, the fix tail may push.
Exit 5 = REFUSED (fork / no push access) — stage a pending review instead:
         ensemble-ai review --pr <url> --stage
Exit 3 = usage / gh error.

This is a FENCE, not a dispatcher: it never chooses a tail for you and never pushes.

Options:
  --pr <N|url>          the pull request to check (required)
  --cwd <dir>           repo working dir (default: cwd)
  -h, --help            this help`;

// The fix-tail push fence as a command the fix skill MUST run before pushing. Reads the PR's head
// provenance + the viewer's push permission on the BASE repo through `gh`, then applies the pure
// fence. Fails CLOSED: any unreadable field refuses.
async function pushFenceCommand(args: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args,
      allowPositionals: false,
      options: { cwd: { type: 'string' }, help: { short: 'h', type: 'boolean' }, pr: { type: 'string' } },
    }));
  } catch (e) {
    console.error(`ensemble-ai push-fence: ${(e as Error).message}`);
    console.error(PUSH_FENCE_USAGE);
    return 3;
  }
  if (values.help) {
    console.log(PUSH_FENCE_USAGE);
    return 0;
  }
  if (typeof values.pr !== 'string') {
    console.error('ensemble-ai push-fence: --pr <N|url> is required');
    console.error(PUSH_FENCE_USAGE);
    return 3;
  }
  const selection = selectDiffSource({ pr: values.pr });
  if (isDiffSourceError(selection) || selection.kind !== 'pr' || typeof selection.pr !== 'number') {
    console.error(
      `ensemble-ai push-fence: ${isDiffSourceError(selection) ? selection.error : 'not a PR reference'}`
    );
    return 3;
  }
  const cwd = values.cwd ? path.resolve(String(values.cwd)) : process.cwd();
  const gh = ghRunner(cwd);
  const scope = selection.owner && selection.repo ? ['-R', `${selection.owner}/${selection.repo}`] : [];
  // Exactly the three fields parsePushContext reads. `gh pr view --json` rejects an unknown field
  // name outright, so an unused extra would break the command, not merely bloat it.
  const view = gh([
    'pr', 'view', String(selection.pr), ...scope,
    '--json', 'headRefName,headRepositoryOwner,isCrossRepository',
  ]);
  if (!view.ok) {
    console.error(`ensemble-ai push-fence: could not read PR #${selection.pr} — ${view.error}`);
    return 3;
  }
  let prJson: unknown;
  try {
    prJson = JSON.parse(view.text);
  } catch (e) {
    console.error(`ensemble-ai push-fence: could not parse gh output — ${(e as Error).message}`);
    return 3;
  }
  // The BASE repo is where a same-repo PR's head branch lives, so its `permissions.push` IS the
  // "can I push to the head ref?" fact. A cross-repo PR refuses before this matters.
  const base =
    selection.owner && selection.repo ? `${selection.owner}/${selection.repo}` : repoSlugFromCwd(gh);
  const perm = base ? gh(['api', `repos/${base}`, '--jq', '.permissions.push']) : { error: 'no repo', ok: false as const };
  const canPush = perm.ok && perm.text.trim() === 'true';
  const verdict = evaluatePushFence(parsePushContext(prJson, canPush), base || `PR #${selection.pr}`);
  if (verdict.allowed) {
    console.log(`ensemble-ai push-fence: ALLOWED — you own the head ref of ${base}#${selection.pr}; the fix tail may push.`);
    return 0;
  }
  console.error(`ensemble-ai push-fence: ${verdict.reason}`);
  return 5;
}

const PIN_CHECK_USAGE = `ensemble-ai pin-check — is your pinned ensemble-ai current with main?

A consumer that installs ensemble-ai from a specific commit keeps running THAT commit
silently after main advances — the staleness is invisible. pin-check compares the pinned
commit against the tip of main and reports the drift, so a consumer's own doctor / health
check can surface "N commits behind" instead of running stale.

Usage:
  ensemble-ai pin-check [options]

With no flags it checks the ensemble-ai checkout THIS binary runs from: it fetches the
remote and compares HEAD against origin/main.

Options:
  --repo <dir>      the ensemble-ai checkout to check (default: this binary's own checkout)
  --pin <ref>       the pinned commit/ref to check (default: the checkout's HEAD)
  --main-ref <ref>  the ref to compare against (default: origin/main)
  --no-fetch        do not refresh the remote first — compare against the local ref (offline)
  --json            machine output: {pinned, main, behind, ahead, status, fetched, note}
  -h, --help        this help

Exit: 0 = current (or ahead of main); 3 = STALE or DIVERGED; 1 = error. A consumer's doctor
gates on the exit code, or parses --json for a softer "N behind" surface.`;

// Locate the ensemble-ai checkout THIS binary runs from, so `pin-check` with no --repo
// answers "is the ensemble-ai I am current?". Returns null when the binary is not inside a
// git checkout (e.g. a packed `npm i -g`); the CLI then asks for --repo.
function resolveSelfRepo(git: ReturnType<typeof execGit>): string | null {
  const r = git(['rev-parse', '--show-toplevel'], {
    cwd: path.dirname(fileURLToPath(import.meta.url)),
  });
  return r.ok ? r.text.trim() : null;
}

async function pinCheckCommand(args: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      allowPositionals: false,
      args,
      options: {
        help: { short: 'h', type: 'boolean' },
        json: { type: 'boolean' },
        'main-ref': { type: 'string' },
        'no-fetch': { type: 'boolean' },
        pin: { type: 'string' },
        repo: { type: 'string' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai pin-check: ${(e as Error).message}`);
    console.error(PIN_CHECK_USAGE);
    return 3;
  }
  if (values.help) {
    console.log(PIN_CHECK_USAGE);
    return 0;
  }

  const git = execGit();
  const repoDir = (values.repo as string | undefined) ?? resolveSelfRepo(git);
  if (!repoDir) {
    console.error(
      'ensemble-ai pin-check: could not locate an ensemble-ai git checkout (this binary is not inside one). Pass --repo <dir>.'
    );
    return 1;
  }

  const result = checkPinDrift({
    repoDir,
    git,
    pin: values.pin as string | undefined,
    mainRef: values['main-ref'] as string | undefined,
    fetch: !values['no-fetch'],
  });
  if ('error' in result) {
    console.error(`ensemble-ai pin-check: ${result.error}`);
    return 1;
  }

  const stale = result.status === 'stale' || result.status === 'diverged';
  if (values.json) {
    console.log(JSON.stringify(result));
  } else {
    const line = `ensemble-ai pin-check: ${describePinDrift(result)}`;
    if (stale) console.error(line);
    else console.log(line);
    if (result.note) console.error(`  note: ${result.note}`);
  }
  return stale ? 3 : 0;
}

const REGATE_USAGE = `ensemble-ai regate — re-run ONLY the synthesis gate over an existing run's trail.

A gate that died (timeout, quota) fail-closed every verdict to "unverified" while the
expensive reviewer work — codex, grok, the cold producer, the holistic lens — sat complete
on disk. regate rehydrates the persisted reviews + pinned packet from <out>/<run-id>/,
re-spawns the ONE gate seat, and rewrites gate-verdicts.json + claude-synthesis.json in
place. No reviewer re-runs, no vendor re-billing; a dashboard rendering those trail files
heals retroactively.

Usage:
  ensemble-ai regate [<pr-url>] --out <dir> --run-id <id> [--repo <path>]
                     [--gate-model <m>] [--gate-effort <e>] [--premise] [--only-seat <id>]
                     [--no-pr-conversation]

  <pr-url>          the SAME GitHub PR URL the original review took — the gate re-reads the
                    PR's title + description from it (the stated intent the review's gate judged
                    with) and the PR's discussion (what is already raised); either one unavailable
                    ⇒ a loud note, no clause. Required with --repo (the worktree
                    re-materialization fetches pull/<N>/head)
  --out <dir>       the trail base the original run wrote (its <run-id>/ dir lives here)
  --run-id <id>     the original run's id
  --repo <path>     local clone of the PR's repo — re-materializes the head read-only so
                    the gate is evidence-bearing (reference-not-found + holistic two-site
                    verification). Unavailable/failed → LOUD fallback to packet evidence.
  --gate-model <m>  gate seat pin — same resolution chain as review (flag → voices.json
  --gate-effort <e> \`gate\` entry → the claude voice → built-in default)
  --premise         re-earn the opt-in advisory premise \`simplify\` line — pass it to heal a
                    run that was launched with --premise (off ⇒ byte-identical to a plain regate)
  --only-seat <id>  re-gate ONE seat's findings (e.g. \`product\`): the gate runs over that seat's
                    persisted review alone and its records replace that seat's in the trail —
                    every other seat's verdict (posted ones included), the base block and the
                    synthesis prose stay. A seat the trail does not hold is refused (exit 3)
  --no-pr-conversation  do NOT fetch the PR's discussion again (see \`review --help\`)

Exit: 0 = gate completed (verdicts updated) · 1 = gate failed again (still fail-closed) ·
3 = usage / missing trail.
`;

// The Anthropic seat resolvers (gate-seat · holistic) THROW on an invalid `advisor` (core/types
// parseSeatAdvisor) — and a command calls them only for the seats it will spawn, before any spawn,
// so that throw is a config refusal: the seat-named message and exit 3 (nothing billed) — never the
// stack trace and exit 1 the top-level handler would make of it. Null = refused; the caller returns
// 3. The message is printed as thrown: it already carries the `ensemble-ai:` prefix and names the
// seat. (The whole-file parsers never throw: an unused seat's typo breaks nothing.)
function loadSeatsOrRefuse<T>(load: () => T): T | null {
  try {
    return load();
  } catch (e) {
    console.error((e as Error).message);
    return null;
  }
}

// regate: heal a run whose gate died without re-running any reviewer. The trail is the
// contract (the gate reads reviews + packet from disk by design), so this command is a
// thin wrapper: resolve the seat, optionally re-materialize the head, call runRegate.
async function regateCommand(args: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        'gate-effort': { type: 'string' },
        'gate-model': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        'no-pr-conversation': { type: 'boolean' },
        'only-seat': { type: 'string' },
        out: { type: 'string' },
        premise: { type: 'boolean' },
        repo: { type: 'string' },
        'run-id': { type: 'string' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai regate: ${(e as Error).message}`);
    return 3;
  }
  if (values.help) {
    console.log(REGATE_USAGE);
    return 0;
  }
  const out = typeof values.out === 'string' ? values.out.trim() : '';
  const runId = typeof values['run-id'] === 'string' ? values['run-id'].trim() : '';
  if (!out || !runId) {
    console.error('ensemble-ai regate: --out and --run-id are required\n');
    console.error(REGATE_USAGE);
    return 3;
  }
  const onlySeat = typeof values['only-seat'] === 'string' ? values['only-seat'].trim() : '';
  if (values['only-seat'] !== undefined && !onlySeat) {
    console.error('ensemble-ai regate: --only-seat needs a seat id (the voiceId of a persisted review, e.g. product)');
    return 3;
  }

  // Fail closed BEFORE any spawn: no pinned packet ⇒ nothing to ground against.
  const headSha = readGatePacketHeadSha(out, runId);
  if (!headSha) {
    console.error(
      `ensemble-ai regate: run ${runId} has no usable packet.gate.json under ${out} — was this run made by \`review --out\`?`
    );
    return 3;
  }

  const gateSeat = loadSeatsOrRefuse(() =>
    loadGateSeat(
      VOICES_FILE,
      {
        effort: typeof values['gate-effort'] === 'string' ? values['gate-effort'] : undefined,
        model: typeof values['gate-model'] === 'string' ? values['gate-model'] : undefined,
        // This path binds the claude runner only — pin the chain to anthropic so a voices.json
        // `gate.vendor: codex` can't resolve a codex seat into a claude spawn (unknown-model
        // death). The codex gate is a `review` feature; wiring it here is a separate change.
        vendor: 'anthropic',
      },
      (m) => console.error(`· ${m}`)
    )
  );
  if (!gateSeat) return 3;

  // The PR URL: optional, unless --repo needs it to re-fetch the head.
  const prUrl = positionals[0]?.trim() ?? '';
  const ref = prUrl ? parsePrUrl(prUrl) : null;

  // Worktree evidence is opt-in and best-effort: a refused/failed materialization
  // degrades LOUDLY to packet grounding — a regate is never lost to a worktree problem.
  let session: WorktreeSession | null = null;
  const repoFlag = typeof values.repo === 'string' ? values.repo.trim() : '';
  if (repoFlag) {
    if (!ref) {
      console.error(
        'ensemble-ai regate: --repo needs the original PR URL as the positional (the head is re-fetched as pull/<N>/head)'
      );
      return 3;
    }
    console.error(`· re-materializing the PR head as a read-only worktree of ${repoFlag}…`);
    const made = openWorktree({
      baseRef: null, // a regate reuses the review-time base-drift facts from the trail (regate.ts)
      baseSha: null,
      headSha,
      pr: ref.pr,
      prSlug: `${ref.owner}/${ref.repo}`,
      repoPath: repoFlag,
    });
    if (isPreflightError(made)) {
      console.error(
        `· ⚠ worktree unavailable (${made.kind}: ${made.message}) — regating on PACKET evidence (reference-not-found + holistic verification OFF)`
      );
    } else {
      session = made;
      if (made.headFetchedBySha) console.error(`· note: pull/${ref.pr}/head has moved since the review — grounded at the pinned head ${headSha.slice(0, 12)} by SHA`);
    }
  }

  // What the review's gate judged with and the trail does not pin (fetchRegateInputs).
  const prInputs = ref ? fetchRegateInputs(ref, { conversation: !values['no-pr-conversation'] }) : {};

  try {
    const res = await runRegate({
      baseDir: out,
      conventionPaths: readConventionPathsFromTrail(out, runId),
      ...prInputs,
      ...(onlySeat ? { onlySeat } : {}),
      gateConfig: gateSeat.config,
      log: (m) => console.error(`· ${m}`),
      ...(values.premise ? { premise: true } : {}),
      runId,
      ...(session ? { worktree: session.dir } : {}),
    });
    console.log(
      renderGateVerdicts(res.verdicts, { scrub: clean, trailWritten: true }).join('\n')
    );
    // A --premise regate that re-earned the advisory shows it too — not just the verdicts (codex#f2).
    const regateSimplify = renderPremiseSimplify(res.synthesis.simplify, clean);
    if (regateSimplify.length) console.log(regateSimplify.join('\n'));
    console.log(
      res.ok
        ? `\nregate: gate completed over ${res.reviews} voice(s) — verdicts updated in ${out}/${runId}/`
        : '\nregate: the gate FAILED AGAIN — verdicts remain fail-closed unverified (see stderr for the cause)'
    );
    return res.ok ? 0 : 1;
  } catch (e) {
    console.error(`ensemble-ai regate: ${(e as Error).message}`);
    return 3;
  } finally {
    session?.reap();
  }
}

const RESEAT_USAGE = `ensemble-ai reseat — re-run ONE failed reviewer seat over an existing run's trail, then regate.

regate's sibling, one stage earlier. When a run completed except for one core seat (a vendor
CLI's sandbox refused to start, a watchdog reclaimed a silent seat), reseat re-runs JUST that
seat against the run's own pinned packet — the persisted prompt.<seat>.md, byte-identical to
what every seat saw — then re-runs the gate over the union of all persisted voices, rewriting
gate-verdicts.json + claude-synthesis.json in place. No other seat is re-billed.

Usage:
  ensemble-ai reseat [<pr-url>] --out <dir> --run-id <id> --seat <codex|grok|claude>
                     [--repo <path>] [--gate-model <m>] [--gate-effort <e>]
                     [--reviewers-file <p>] [--sandbox <profile>] [--premise]
                     [--no-pr-conversation]

  <pr-url>          the SAME GitHub PR URL the original review took. Required with --repo (the
                    worktree re-materialization fetches pull/<N>/head); on its own it still earns
                    the regate the PR's title + body — the author's stated intent the review's gate
                    judged with (directive parity, as \`regate\` has it) — and the PR's discussion.
                    Without it the union is regated WITHOUT either, said loudly
  --out <dir>       the trail base the original run wrote (its <run-id>/ dir lives here)
  --run-id <id>     the original run's id
  --seat <id>       the FAILED seat to heal. A seat that completed is refused — re-running a
                    healthy seat is a new review. codex|grok are RE-RUN against the pinned
                    packet. \`claude\` is RE-READ when its persisted reply (claude-review.raw.md)
                    parses under THIS engine — the cure for a stray bracket; nothing is billed but
                    the gate. Otherwise (missing, cut off, in parts, still unparseable) it is
                    RE-RUN from its pinned prompt (prompt.claude.md, runs since 2026-11-03): the
                    same bytes, re-pointed at the fresh worktree (--repo + the PR URL are required
                    when the prompt names one), failed parts only, then the union is regated. A
                    run with no pinned prompt is refused (exit 3): re-fire the review instead
  --reviewer-model  the claude seat's pin for a RE-RUN — same chain as review (flag → voices.json
  --reviewer-effort \`claude\` entry → built-in default); ignored by a re-read
  --repo <path>     local clone of the PR's repo — re-materializes the head read-only so the
                    seat (when its sandbox qualifies) and the gate are evidence-bearing.
                    Unavailable/failed → LOUD fallback: the seat AND the regate of the WHOLE
                    run drop to packet evidence (reference-not-found + holistic verification OFF).
                    A packet-mode retry is PERMANENT for that seat — it overwrites the seat's
                    persisted prompt and a reviewed seat is never retried — so pass --repo
                    whenever the run had worktree evidence
  --gate-model <m>  gate seat pin — same resolution chain as review (flag → voices.json
  --gate-effort <e> \`gate\` entry → the claude voice → built-in default)
  --reviewers-file  reviewers config (default ~/.ensemble-ai/reviewers.json)
  --sandbox <p>     override the seat's sandbox profile — it must resolve to the profile the
                    worktree qualification requires (see \`review --sandbox\`); anything else
                    DISqualifies the seat and it re-runs on the packet
  --premise         forward the opt-in advisory premise \`simplify\` line to the regate over the
                    union — pass it to heal a run launched with --premise (off ⇒ no premise line)
  --no-pr-conversation  do NOT fetch the PR's discussion for that regate (see \`review --help\`)

Not re-run (same as regate): the execution settler, the shadow gate, and the receipt — a healed run
keeps the receipt its original roster earned, and each settlement whose claim is still the same
(finding id, reviewer, file, line, title).
Exit: 0 = seat reviewed + gate completed · 1 = seat failed again, the gate failed, or the retry
threw AFTER the seat was spawned · 3 = a pre-spawn refusal: usage, a missing or malformed trail or
seat artifact, an incomplete pinned packet, a healthy seat, a worktree at a different head, a
persisted prompt pinned at a different head than the run's gate packet, another reseat already
running on this run — nothing was billed.
`;

const NO_PR_URL_NOTE =
  "· directive: no PR URL given — regating WITHOUT the author's stated intent (pass the PR URL as the positional)";

// reseat: heal a run whose ONE seat died, without re-running the others. The trail is the
// contract (persistReview wrote the seat's exact prompt + packet), so this is: read the seat's
// artifacts, optionally re-materialize the head, re-run the seat, regate the union.
async function reseatCommand(args: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ positionals, values } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        'gate-effort': { type: 'string' },
        'gate-model': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        'no-pr-conversation': { type: 'boolean' },
        out: { type: 'string' },
        premise: { type: 'boolean' },
        repo: { type: 'string' },
        'reviewer-effort': { type: 'string' },
        'reviewer-model': { type: 'string' },
        'reviewers-file': { type: 'string' },
        'run-id': { type: 'string' },
        sandbox: { type: 'string' },
        seat: { type: 'string' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai reseat: ${(e as Error).message}`);
    return 3;
  }
  if (values.help) {
    console.log(RESEAT_USAGE);
    return 0;
  }
  const out = typeof values.out === 'string' ? values.out.trim() : '';
  const runId = typeof values['run-id'] === 'string' ? values['run-id'].trim() : '';
  const seatRaw = typeof values.seat === 'string' ? values.seat.trim() : '';
  if (!out || !runId || !seatRaw) {
    console.error('ensemble-ai reseat: --out, --run-id and --seat are required\n');
    console.error(RESEAT_USAGE);
    return 3;
  }
  // The producer seat has no pinned prompt on disk, so it cannot be re-run from the trail — its
  // heal is a RE-READ of the persisted reply (modes/review/reparse-seat.ts), and a reply this
  // engine still cannot read is refused rather than re-spawned.
  if (isReparseSeat(seatRaw)) return reparseSeatCommand(seatRaw, values, positionals);
  if (!isCoreReviewerId(seatRaw)) {
    console.error(
      `ensemble-ai reseat: --seat "${seatRaw}" — expected one of ${CORE_REVIEWER_IDS.join(', ')}, claude`
    );
    return 3;
  }
  const seat = seatRaw;

  // Fail closed BEFORE any spawn, through the SAME helper runReseat throws from (so the two can
  // never drift): no pinned packet ⇒ nothing to ground against; no seat artifacts ⇒ nothing to
  // re-run; an incomplete packet ⇒ nothing a retry could review; a healthy seat ⇒ nothing to retry.
  // Exit 3 means NOTHING was billed. Reading it ONCE also gives this command the bytes it would
  // otherwise re-read: the pinned head, and the base range recovered from the persisted prompt.
  const pre = checkReseat(out, runId, seat);
  if ('refusal' in pre) {
    console.error(`ensemble-ai reseat: ${pre.refusal}`);
    return 3;
  }
  const headSha = pre.headSha;

  const reviewersFile = typeof values['reviewers-file'] === 'string' ? values['reviewers-file'] : REVIEWERS_FILE;
  const sandbox = typeof values.sandbox === 'string' ? values.sandbox : undefined;
  const reviewer: ReviewerConfig = { ...loadReviewers(reviewersFile)[seat], ...(sandbox ? { sandbox } : {}) };
  const gateSeat = loadSeatsOrRefuse(() =>
    loadGateSeat(
      VOICES_FILE,
      {
        effort: typeof values['gate-effort'] === 'string' ? values['gate-effort'] : undefined,
        model: typeof values['gate-model'] === 'string' ? values['gate-model'] : undefined,
        // This path binds the claude runner only — pin the chain to anthropic so a voices.json
        // `gate.vendor: codex` can't resolve a codex seat into a claude spawn (unknown-model
        // death). The codex gate is a `review` feature; wiring it here is a separate change.
        vendor: 'anthropic',
      },
      (m) => console.error(`· ${m}`)
    )
  );
  if (!gateSeat) return 3;

  // Worktree evidence is opt-in and best-effort, exactly like regate.
  let session: WorktreeSession | null = null;
  // Set ONLY when `--repo` was given and the tree could not be materialized. It is the difference
  // between "the operator chose a packet retry" and "the operator asked for evidence and lost it",
  // and without it both write `fallbackReason: null` into the trail — provenance a later reader
  // cannot tell apart. The module makes it the run's fallback reason and records it durably.
  let worktreeUnavailable: string | undefined;
  const repoFlag = typeof values.repo === 'string' ? values.repo.trim() : '';
  const prUrl = positionals[0]?.trim() ?? '';
  const ref = prUrl ? parsePrUrl(prUrl) : null;
  if (repoFlag) {
    if (!ref) {
      console.error('ensemble-ai reseat: --repo needs the original PR URL as the positional (the head is re-fetched as pull/<N>/head)');
      return 3;
    }
    console.error(`· re-materializing the PR head as a read-only worktree of ${repoFlag}…`);
    // The BASE the retried seat's fresh preamble will name is the one recovered from the persisted
    // prompt — so the session is opened at that same base. Passing null here left the session
    // saying "no base range" while the preamble it produced re-issued one: the seat was told to
    // review `git diff <base>...<head>` in a tree whose own record of the range was empty, and the
    // two disagreed about what the change under review even was.
    const made = openWorktree({ baseRef: null, baseSha: pre.split.baseSha, headSha, pr: ref.pr, prSlug: `${ref.owner}/${ref.repo}`, repoPath: repoFlag });
    if (isPreflightError(made)) {
      // A reseat re-gates the WHOLE run, so a lost worktree costs more than the retried seat's own
      // evidence: the regate that follows also drops to packet grounding, and with it the gate's
      // reference-not-found check and its holistic two-site verification. Name both — HERE, before
      // the seat is billed, because the module's own line only lands after the spawn returns.
      // git's own stderr, and it is about to be PERSISTED (this becomes the run's fallbackReason in
      // `reseats[]`). An authenticated remote puts a token in that text, and a crafted branch or
      // remote name puts terminal escapes in it — so it is redacted, scrubbed and bounded here,
      // once, before it reaches either the terminal or the trail.
      const why = redactUrlCredentials(clean(made.message)).slice(0, 300);
      worktreeUnavailable = `worktree unavailable (${made.kind}: ${why}) — re-ran on PACKET evidence`;
      console.error(`· ⚠ worktree unavailable (${made.kind}: ${why}) — re-running ${seat} AND regating the whole run on PACKET evidence (reference-not-found + holistic verification OFF)`);
    } else {
      session = made;
      if (made.headFetchedBySha) console.error(`· note: pull/${ref.pr}/head has moved since the review — grounded at the pinned head ${headSha.slice(0, 12)} by SHA`);
      // The module refuses a tree at another commit; refuse it HERE too, before the seat is billed.
      const wrongHead = reseatRefusal(out, runId, seat, session.headSha);
      if (wrongHead) {
        console.error(`ensemble-ai reseat: ${wrongHead}`);
        session.reap();
        return 3;
      }
    }
  } else if (positionals[0]?.trim()) {
    // A PR URL alone materializes nothing — `--repo` is what re-fetches the head — so an operator
    // who passed only the URL is about to get a PACKET retry while believing they asked for
    // evidence. The flag is not inferrable (no clone path), so this says what will happen instead.
    console.error(
      '· note: PR URL given without --repo — ignored; the seat re-runs on PACKET evidence (pass --repo <clone> to re-materialize the head)'
    );
  }

  try {
    // What the review's gate judged with and the trail does not pin, exactly as `regate` gets it.
    const prInputs = ref ? fetchRegateInputs(ref, { conversation: !values['no-pr-conversation'] }) : {};
    if (!ref) console.error(NO_PR_URL_NOTE);
    const res = await runReseat({
      adapter: REVIEW_ADAPTERS[seat],
      baseDir: out,
      // conventionPaths: left to the module, which defaults to THIS run's own trail.
      ...prInputs,
      gateConfig: gateSeat.config,
      log: (m) => console.error(`· ${m}`),
      ...(values.premise ? { premise: true } : {}),
      ...(session ? { qualification: SEAT_QUALIFIERS[seat]({ config: reviewer, worktree: session.dir }) } : {}),
      reviewer,
      runId,
      seat,
      ...(session ? { worktree: { baseSha: session.baseSha, dir: session.dir, headSha: session.headSha } } : {}),
      ...(worktreeUnavailable ? { worktreeUnavailable } : {}),
    });
    // The lost worktree, the egress rollup and the evidence downgrade are all said by the module,
    // through the `log` above — de-duped there, on purpose, so an echo here would double them.
    // The MISSING STAMP is not: the module reports the write failure as a fact on the result,
    // because a healed run whose trail carries no `reseats[]` entry looks exactly like a run that
    // was never retried — and the operator is the only one who can still record that it was.
    if (!res.stampWritten) {
      console.error(
        '· ⚠ the reseats[] provenance stamp could not be written — the trail does not record this retry'
      );
    }
    if (!res.gate) {
      console.log(`\nreseat: seat ${seat} FAILED AGAIN — ${clean(res.review.summary).slice(0, 300)}\n(the new failure is now the trail's record; the gate was not re-run)`);
      return 1;
    }
    console.log(renderGateVerdicts(res.gate.verdicts, { scrub: clean, trailWritten: true }).join('\n'));
    // A --premise reseat that re-earned the advisory shows it too — not just the verdicts (codex#f2).
    const reseatSimplify = renderPremiseSimplify(res.gate.synthesis.simplify, clean);
    if (reseatSimplify.length) console.log(reseatSimplify.join('\n'));
    console.log(
      res.ok
        ? `\nreseat: ${seat} reviewed (${res.review.findings.length} finding(s), evidence ${res.realized}) — gate completed over ${res.gate.reviews} voice(s); verdicts updated in ${out}/${runId}/`
        : `\nreseat: ${seat} reviewed, but the gate FAILED — verdicts remain fail-closed unverified (see stderr for the cause)`
    );
    return res.ok ? 0 : 1;
  } catch (e) {
    // …with ONE exception: the per-run lock can only be claimed from inside runReseat (checking it
    // before taking it is the race it exists to close), and it refuses BEFORE the spawn. It keeps
    // the "nothing was billed" code it earned.
    if (e instanceof ReseatLockedError) {
      console.error(`ensemble-ai reseat: ${e.message}`);
      return 3;
    }
    // Exit 3 is the "nothing was billed" code, and every refusal that earns it has already run
    // above. Past this point the seat spawn is paid for — a trail write that failed, a gate that
    // threw — so a caller (or a runner script) must not read it as "the reseat never started".
    console.error(`ensemble-ai reseat: failed after the seat spawn — ${(e as Error).message}`);
    return 1;
  } finally {
    session?.reap();
  }
}

// reseat --seat claude: re-READ the producer's persisted reply with this engine's parser, rewrite
// its trail artifacts as a healthy review, regate the union. No seat spawn — the only bill is the
// gate's. Shares the regate command's worktree handling so the gate stays evidence-bearing.
async function reparseSeatCommand(
  seat: ReparseSeat,
  values: Record<string, string | boolean | undefined>,
  positionals: string[]
): Promise<number> {
  const out = (values.out as string).trim();
  const runId = (values['run-id'] as string).trim();
  // Every refusal BEFORE anything is touched (exit 3): a healthy seat, no reply, a cut-off reply, a
  // reply this engine still cannot read, a reply in parts.
  const pre = checkReparse(out, runId, seat);
  if ('refusal' in pre) {
    console.error(`ensemble-ai reseat: ${pre.refusal}`);
    return 3;
  }
  const headSha = readGatePacketHeadSha(out, runId);
  if (!headSha) {
    console.error(
      `ensemble-ai reseat: run ${runId} has no usable packet.gate.json under ${out} — nothing to ground the regate against (was this run made by \`review --out\`?)`
    );
    return 3;
  }
  const gateSeat = loadSeatsOrRefuse(() =>
    loadGateSeat(
      VOICES_FILE,
      {
        effort: typeof values['gate-effort'] === 'string' ? values['gate-effort'] : undefined,
        model: typeof values['gate-model'] === 'string' ? values['gate-model'] : undefined,
        vendor: 'anthropic',
      },
      (m) => console.error(`· ${m}`)
    )
  );
  if (!gateSeat) return 3;
  const rerun = isRerun(pre);
  // The RE-RUN's own seat: the claude reviewer pin (flag → voices.json `claude` entry → default),
  // resolved before any worktree work so an invalid advisor refuses here, nothing billed.
  const reviewerSeat = rerun
    ? loadSeatsOrRefuse(() =>
        loadClaudeReviewerSeat(
          VOICES_FILE,
          {
            effort: typeof values['reviewer-effort'] === 'string' ? values['reviewer-effort'] : undefined,
            model: typeof values['reviewer-model'] === 'string' ? values['reviewer-model'] : undefined,
          },
          (m) => console.error(`· ${m}`)
        )
      )
    : null;
  if (rerun && !reviewerSeat) return 3;
  const repoFlag = typeof values.repo === 'string' ? values.repo.trim() : '';
  if (rerun) {
    console.error(`· ${pre.why} — re-running the seat from its pinned prompt${pre.parts.length > 1 ? ` (${pre.parts.filter((p) => !p.reuse).length} of ${pre.parts.length} part(s); the rest reused)` : ''}`);
    // A prompt that names a worktree needs one; said BEFORE any materialization, nothing billed.
    const needs = rerunNeedsWorktree(pre, repoFlag ? '(pending)' : undefined);
    if (needs) {
      console.error(`ensemble-ai reseat: ${needs}`);
      return 3;
    }
  } else {
    console.error(
      `· ${seat}'s persisted reply parses under this engine: ${pre.findings.length} finding(s) — re-reading it, no seat is re-run`
    );
  }

  // Worktree evidence — for the REGATE on a re-read (opt-in, best-effort as `regate` does it); for
  // the SEAT ITSELF on a re-run of a worktree prompt (required there, refused above without --repo).
  let session: WorktreeSession | null = null;
  const url = positionals[0]?.trim() ?? '';
  const ref = url ? parsePrUrl(url) : null;
  if (repoFlag) {
    if (!ref) {
      console.error('ensemble-ai reseat: --repo needs the original PR URL as the positional (the head is re-fetched as pull/<N>/head)');
      return 3;
    }
    console.error(`· re-materializing the PR head as a read-only worktree of ${repoFlag}…`);
    const made = openWorktree({ baseRef: null, baseSha: rerun ? pre.sidecar.baseSha : null, headSha, pr: ref.pr, prSlug: `${ref.owner}/${ref.repo}`, repoPath: repoFlag });
    if (isPreflightError(made)) {
      const why = redactUrlCredentials(clean(made.message)).slice(0, 300);
      if (rerun && pre.sidecar.worktree) {
        // The seat cannot be re-run against a prompt naming a reaped tree — refused, nothing billed.
        console.error(`ensemble-ai reseat: worktree unavailable (${made.kind}: ${why}) — the claude seat's pinned prompt names a worktree, so it cannot be re-run on packet evidence`);
        return 3;
      }
      console.error(`· ⚠ worktree unavailable (${made.kind}: ${why}) — ${rerun ? 're-running the seat and ' : ''}regating on PACKET evidence (reference-not-found + holistic verification OFF)`);
    } else {
      session = made;
      if (made.headFetchedBySha) console.error(`· note: pull/${ref.pr}/head has moved since the review — grounded at the pinned head ${headSha.slice(0, 12)} by SHA`);
    }
  }
  // The history packet the pinned prompt's history clause promises — rebuilt from the fresh tree
  // and the pinned diff, exactly as the review built it. Best-effort: without it the seat reviews
  // without history, a degraded review, never a failed one.
  let historyPacket: HistoryPacket | undefined;
  if (rerun && session && pre.sidecar.history) {
    const packet = readGatePacket(out, runId, headSha);
    if (packet.ok) {
      try {
        const { capBytes, logCommits } = historyPacketConfig(readEnsembleConfig());
        historyPacket = buildHistoryPacket({
          baseSha: session.baseSha,
          capBytes,
          diff: packet.diff,
          git: execGit(),
          headSha: session.headSha,
          logCommits,
          strippedInstructionFiles: session.strippedInstructionFiles,
          worktree: session.dir,
        });
        console.error(`· history packet: ${historyPacket.files.length - 1} file(s), ${historyPacket.bytes} bytes${historyPacket.truncated ? ' (truncated to the cap)' : ''}`);
      } catch (e) {
        console.error(`· history packet: could not be rebuilt (${(e as Error).message}) — the seat reviews without it`);
      }
    } else console.error(`· history packet: the pinned packet is ${packet.reason} — the seat reviews without history`);
  }

  try {
    // The same two PR inputs the other seats' reseat hands its regate.
    const prInputs = ref ? fetchRegateInputs(ref, { conversation: !values['no-pr-conversation'] }) : {};
    if (!ref) console.error(NO_PR_URL_NOTE);
    const res = await runReparseSeat({
      ...prInputs,
      baseDir: out,
      gateConfig: gateSeat.config,
      ...(historyPacket ? { historyPacket } : {}),
      log: (m) => console.error(`· ${m}`),
      ...(values.premise ? { premise: true } : {}),
      runId,
      seat,
      ...(reviewerSeat ? { seatConfig: reviewerSeat.config } : {}),
      ...(session ? { worktree: session.dir } : {}),
    });
    if (!res.stampWritten) {
      console.error('· ⚠ the reseats[] provenance stamp could not be written — the trail does not record this heal');
    }
    if (!res.gate) {
      console.log(`\nreseat: seat ${seat} FAILED AGAIN — ${clean(res.review.summary).slice(0, 300)}\n(the new failure is now the trail's record; the gate was not re-run)`);
      return 1;
    }
    console.log(renderGateVerdicts(res.gate.verdicts, { scrub: clean, trailWritten: true }).join('\n'));
    const simplify = renderPremiseSimplify(res.gate.synthesis.simplify, clean);
    if (simplify.length) console.log(simplify.join('\n'));
    const how = res.rerun ? `re-run (${res.review.findings.length} finding(s)${(isRerun(pre) ? pre.parts.length : 1) > 1 ? `, part(s) ${res.rerun.parts.join(', ')} re-spawned` : ''})` : `re-read (${res.review.findings.length} finding(s), no seat re-run)`;
    console.log(
      res.ok
        ? `\nreseat: ${seat} ${how} — gate completed over ${res.gate.reviews} voice(s); verdicts updated in ${out}/${runId}/`
        : `\nreseat: ${seat} ${how}, but the gate FAILED — verdicts remain fail-closed unverified (see stderr for the cause)`
    );
    return res.ok ? 0 : 1;
  } catch (e) {
    if (e instanceof ReseatLockedError) {
      console.error(`ensemble-ai reseat: ${e.message}`);
      return 3;
    }
    console.error(`ensemble-ai reseat: failed after the trail was rewritten — ${(e as Error).message}`);
    return 1;
  } finally {
    session?.reap();
  }
}

// ── The probe command (the execution prober — modes/review/probe.ts) ───────────────────

const PROBE_USAGE = `ensemble-ai probe — check a backend PR by RUNNING it (the execution prober).

ONE unfenced Anthropic seat gets a disposable worktree of the PR head, forms hypotheses from the
diff (guards, migrations, test effectiveness via mutation-lite reverts, endpoints), executes each
with the repo's own tooling (scratch containers/DBs only, never anything it did not start), and
reports held/broke/blocked with command+output receipts. The proactive sibling of the review
pipeline's execution settler, and the backend analog of an app-pilot run. TRUSTED PRs ONLY — the
seat runs the PR's code (the own-team trust model: the same as checking the branch out and running
the tests yourself).

Any \`broke\` finding is then handed to a SEPARATE adversarial GATE seat, which tries to refute it
against the code's contract (doc comments, invariants, the guard it mirrors). A broke is cleared
only by a grounded refutation with a citation — so a true-receipt-but-wrong-conclusion defect (the
observed behavior is actually intended) is dropped here, not left for you to catch by hand.

Usage:
  ensemble-ai probe <pr-url> --repo <local-clone> [options]

Requirements (both mandatory — a probe that cannot execute is not a probe; no packet fallback):
  <pr-url>              full GitHub PR URL (binds base+head SHAs via the compare API)
  --repo <path>         local clone of the PR's repo (the worktree is materialized from it)

Options:
  --brief <file>        operator brief: repo-specific probe knowledge (hot-table scale models,
                        planner lenses) appended to the prober's context. Unreadable = exit 3.
                        Runners set the ENSEMBLE_PROBE_BRIEF env instead (unreadable = loud
                        warning, probe continues generic — runner degradation is never fatal)
  --claude-model <m>    the prober seat's model (default: voices.json claude entry, else opus)
  --claude-effort <e>   the prober seat's effort (low|medium|high|xhigh|max)
  --gate-model <m>      the GATE seat's model — the seat that refutes each broke. Resolves
                        independently of the prober (voices.json gate entry, else the built-in
                        default), so the gate can be a DIFFERENT model for cross-model adjudication
  --gate-effort <e>     the gate seat's effort (low|medium|high|xhigh|max)
  --no-fail-on-broke    do NOT exit 4 when a broke finding stands after the gate
  --out <dir>           trail base dir (default: a temp dir; probe-report.json + probe.raw.md + probe.md)
  --run-id <id>         trail run id (default: minted)
  --cwd <dir>           working directory for gh/git (default: process cwd)
  -h, --help            this help

Exit: 0 = probed, nothing broke stands · 4 = at least one broke STANDS after the gate (an
execution-proven defect the gate could not refute) · 1 = the prober produced no usable report ·
3 = usage/preflight error.`;

async function probeCommand(rest: string[]): Promise<number> {
  let values: Record<string, string | boolean | undefined>;
  let positionals: string[];
  try {
    ({ positionals, values } = parseArgs({
      allowPositionals: true,
      args: rest,
      options: {
        brief: { type: 'string' },
        'claude-effort': { type: 'string' },
        'claude-model': { type: 'string' },
        cwd: { type: 'string' },
        'gate-effort': { type: 'string' },
        'gate-model': { type: 'string' },
        help: { short: 'h', type: 'boolean' },
        'no-fail-on-broke': { type: 'boolean' },
        out: { type: 'string' },
        pr: { type: 'string' },
        repo: { type: 'string' },
        'run-id': { type: 'string' },
      },
    }));
  } catch (e) {
    console.error(`ensemble-ai probe: ${(e as Error).message}`);
    return 3;
  }
  if (values.help) {
    console.log(PROBE_USAGE);
    return 0;
  }
  const cwd = typeof values.cwd === 'string' ? values.cwd : process.cwd();

  // Operator brief — repo-specific probe knowledge injected by the RUNNER (see
  // renderProbePrompt). --brief wins; the ENSEMBLE_PROBE_BRIEF env is the runner
  // channel (hugin sets it per-repo), added as env rather than a flag so an older
  // CLI ignores it instead of dying on an unknown option.
  const briefFlag = typeof values.brief === 'string' ? values.brief : null;
  const briefPath = briefFlag ?? process.env.ENSEMBLE_PROBE_BRIEF ?? null;
  let brief: string | null = null;
  if (briefPath) {
    try {
      brief = fs.readFileSync(path.resolve(cwd, briefPath), 'utf8');
      console.error(`· operator brief: ${briefPath} (${brief.length} chars)`);
    } catch (e) {
      if (briefFlag) {
        console.error(`ensemble-ai probe: --brief ${briefFlag} is unreadable — ${(e as Error).message}`);
        return 3;
      }
      console.error(
        `· WARNING: ENSEMBLE_PROBE_BRIEF=${briefPath} is unreadable (${(e as Error).message}) — probing WITHOUT the operator brief`
      );
    }
  }

  const source = resolveDiffSourceForCommand(values, positionals, 'probe', cwd);
  if ('code' in source) return source.code;

  // BOTH preconditions are hard: the prober's whole identity is executing the PR head, so a
  // source that cannot materialize a worktree (no compare-API SHAs, no local clone) is refused
  // upfront — never silently downgraded to a read-only pass.
  const repoFlag = typeof values.repo === 'string' ? values.repo : null;
  if (!repoFlag || !(source.postTarget?.repoSlug && source.headShaOverride && source.prBaseSha)) {
    console.error(
      'ensemble-ai probe: needs BOTH a full PR URL (https://github.com/<owner>/<repo>/pull/<N> — ' +
        'it binds the base+head SHAs via the compare API) and --repo <local-clone>. The prober ' +
        'RUNS the PR head, so worktree evidence is mandatory — there is no packet fallback.'
    );
    return 3;
  }

  // The prober seat resolves exactly like the review producer: flags → voices.json `claude`
  // entry → the built-in opus @ max (gate-seat.ts owns the chain and the why).
  const seat = loadSeatsOrRefuse(() =>
    loadClaudeReviewerSeat(
      VOICES_FILE,
      {
        effort: typeof values['claude-effort'] === 'string' ? values['claude-effort'] : undefined,
        model: typeof values['claude-model'] === 'string' ? values['claude-model'] : undefined,
      },
      (m) => console.error(`· ${m}`)
    )
  );
  if (!seat) return 3;
  // The GATE seat resolves INDEPENDENTLY of the prober (same chain as the review pipeline's gate):
  // `--gate-model`/`--gate-effort` → the voices.json `gate` entry → the built-in default. Independent
  // selection is the whole point — the gate that refutes a defect should be able to be a DIFFERENT
  // model than the one that found it, for real cross-model adjudication.
  const gateSeat = loadSeatsOrRefuse(() =>
    loadGateSeat(
      VOICES_FILE,
      {
        effort: typeof values['gate-effort'] === 'string' ? values['gate-effort'] : undefined,
        model: typeof values['gate-model'] === 'string' ? values['gate-model'] : undefined,
        // This path binds the claude runner only — pin the chain to anthropic so a voices.json
        // `gate.vendor: codex` can't resolve a codex seat into a claude spawn (unknown-model
        // death). The codex gate is a `review` feature; wiring it here is a separate change.
        vendor: 'anthropic',
      },
      (m) => console.error(`· ${m}`)
    )
  );
  if (!gateSeat) return 3;

  console.error(`· materializing the PR head as a disposable worktree of ${repoFlag}…`);
  const opened = openWorktree({
    baseRef: null, // the probe's gate reads no base-drift labels — skip the extra fetch
    baseSha: source.prBaseSha,
    headSha: source.headShaOverride,
    pr: source.postTarget.pr,
    prSlug: source.postTarget.repoSlug,
    repoPath: repoFlag,
  });
  if (isPreflightError(opened)) {
    console.error(`ensemble-ai probe: --repo pre-flight failed [${opened.kind}] — ${opened.message}`);
    return 3;
  }
  const worktree = opened;
  try {
    let acquired: AcquiredDiff;
    try {
      acquired = acquireDiff({
        cwd,
        ...(source.diffMode ? { diffMode: source.diffMode } : {}),
        ...(source.diffText !== undefined ? { diffText: source.diffText } : {}),
        headShaOverride: source.headShaOverride,
        repoIdOverride: repoIdFromSlug(source.postTarget.repoSlug as string),
      });
    } catch (e) {
      console.error(`ensemble-ai probe: ${(e as Error).message}`);
      return 3;
    }

    // The PR's stated intent — context for hypothesis formation, never evidence. Best-effort.
    const directiveRes = fetchPrDirective(source.postTarget, cwd);
    if ('error' in directiveRes) {
      console.error(`· probe: PR title/body unavailable (${directiveRes.error}) — probing from the diff alone`);
    }
    const directive = 'directive' in directiveRes ? directiveRes.directive : null;

    const runId = typeof values['run-id'] === 'string' ? values['run-id'] : genRunId();
    const out =
      typeof values.out === 'string'
        ? path.resolve(values.out)
        : resolveTrailBase(gitToplevel(cwd), source.localRepoTrail ?? false);
    const trailDir = reviewDir(out, runId);

    // A diff too big to paste goes to a trail file the prober reads instead (incident 2026-10-16).
    const diffFile =
      acquired.diff.length > PROBE_INLINE_DIFF_LIMIT
        ? writeTrailFile(out, runId, 'probe-diff.patch', acquired.diff)
        : null;
    if (diffFile) {
      console.error(`· probe: the diff is ${acquired.diff.length} chars — handed to the prober as ${diffFile}, not pasted`);
    }
    const prompt = renderProbePrompt({
      baseSha: source.prBaseSha,
      brief,
      diff: acquired.diff,
      diffFile,
      directive,
      headSha: acquired.headSha,
      worktree: worktree.dir,
    });
    // Each seat's record — model, effort and its stated advisor (absent = inherited) — feeds both
    // this line and probe-report.json, so the two cannot disagree.
    const proberSeat = probeSeatRecord(seat.config);
    console.error(
      `· prober (${probeSeatLabel(proberSeat)}), gate (${probeSeatLabel(probeSeatRecord(gateSeat.config))}) — probing ${source.postTarget.repoSlug}#${source.postTarget.pr} by running it (worktree ${worktree.dir})…`
    );
    const res = await runProbe({
      baseDir: out,
      config: seat.config,
      headSha: acquired.headSha,
      log: (m) => console.error(m),
      prompt,
      runId,
      worktree: worktree.dir,
    });
    if (!res.report) {
      console.error(`ensemble-ai probe: ${res.failWhy ?? 'the prober produced no usable report'}`);
      console.error(`trail: ${trailDir}`);
      return 1;
    }
    // THE PROBE GATE: a fresh adversarial seat refutes each `broke` against the code's contract, so
    // a plausible-but-wrong defect (a true receipt, a false conclusion) is cleared HERE instead of
    // reaching the operator raw. Fires only when there is a broke to adjudicate.
    let report = res.report;
    const gate = await runProbeGate({
      baseDir: out,
      config: gateSeat.config,
      headSha: acquired.headSha,
      log: (m) => console.error(m),
      prober: proberSeat,
      report,
      runId,
      worktree: worktree.dir,
    });
    report = gate.report;
    console.log(renderProbeReport(report, clean).join('\n'));
    console.log(`\ntrail: ${trailDir}`);
    const exit = resolveProbeExit(report, Boolean(values['no-fail-on-broke']));
    if (exit === 4) {
      console.log('probe: at least one broke finding STANDS after the gate — an execution-proven defect (exit 4; --no-fail-on-broke to opt out)');
    }
    return exit;
  } finally {
    worktree.reap();
  }
}

export async function main(argv: string[]): Promise<number> {
  const raw = argv[0];
  if (!raw || raw === '-h' || raw === '--help') {
    console.log(USAGE);
    return raw ? 0 : 1;
  }
  // Plumbing commands (no reviewer runs) dispatch before the mode registry.
  if (raw === 'receipt') return receiptCommand(argv.slice(1));
  if (raw === 'push-fence') return pushFenceCommand(argv.slice(1));
  if (raw === 'reviewers' || raw === 'config') return reviewersCommand(argv.slice(1));
  if (raw === 'diff') return diffCommand(argv.slice(1));
  if (raw === 'pin-check') return pinCheckCommand(argv.slice(1));
  if (raw === 'regate') return regateCommand(argv.slice(1));
  if (raw === 'reseat') return reseatCommand(argv.slice(1));
  // The execution prober — NOT in the read-only mode registry on purpose: it runs the PR's code.
  if (raw === 'probe') return probeCommand(argv.slice(1));

  const mode = resolveMode(raw);
  if (mode === 'review') return reviewCommand(argv.slice(1), 'code');
  if (mode === 'security') return reviewCommand(argv.slice(1), 'security');
  if (mode === 'brainstorm') return brainstormCommand(argv.slice(1));
  if (mode === 'consult') return consultCommand(argv.slice(1));
  if (isMode(mode) && !isImplemented(mode)) {
    console.error(`ensemble-ai: mode "${mode}" is planned but not implemented yet.`);
    return 3;
  }
  console.error(`ensemble-ai: unknown mode "${mode}".\n`);
  console.error(USAGE);
  return 3;
}

// Auto-run ONLY when invoked as the actual entry (the `ensemble-ai` bin) — not
// when imported (e.g. by a unit test importing `main`), so tests don't trigger a
// real review against the process's argv.
if (isEntrypoint(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(`ensemble-ai: ${(e as Error).stack ?? e}`);
      process.exitCode = 1;
    }
  );
}
