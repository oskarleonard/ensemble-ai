import { a as ReviewerConfig, S as SeatDiagnostics, b as ReviewFinding, c as Severity, p as parseSeatAdvisor, D as DocRef, R as ReviewerId, T as TerminalState, d as StoredReview, e as ReviewPacket } from './types-Cw7nakAX.js';
export { A as ADVISOR_MODEL_RE, f as ADVISOR_OFF, C as CONFIDENCES, g as CORE_REVIEWER_IDS, h as Confidence, i as CoreReviewerId, j as DOC_CLAIM_CLASSES, k as DocClaimClass, E as Evidence, M as ManifestEntry, P as PacketSection, l as REVIEWER_IDS, m as SEVERITIES, n as TERMINAL_STATES, o as enabledReviewerIds, q as isCoreReviewerId, r as isReviewerId, s as isSeatAdvisor, t as parseReviewerIds, u as parseSeatWindow, v as severityAtLeast, w as titleCase } from './types-Cw7nakAX.js';
import { R as ReviewProfile } from './contracts-Dz5m45tV.js';
export { C as CI_EVIDENCE_SECTION_TITLE, D as DIFF_SECTION_TITLE, a as DIFF_USEFUL_FLOOR, F as FINDINGS_INSTRUCTIONS, P as PACKET_BUDGETS, b as PacketInput, c as ParsedReview, d as REVIEW_PROFILES, S as SCOPE_SECTION_TITLE, e as SECURITY_CLASSES, f as SECURITY_OBJECTIVE, g as SEVERITY_LABEL, h as SEVERITY_ORDER, i as SecurityClass, T as TRUNCATION_MARKER_RE, j as assembleCodePacket, k as classifySecurityFinding, l as escapeRawNewlinesInStrings, m as evidenceRef, n as extractJsonBlock, o as isReviewProfile, p as oneOf, q as parseDocRef, r as parseFindings, s as renderReviewPrompt, t as repairBrackets, u as reviewerVisibleDiff, v as section, w as securityClassLabel, x as segmentsWithoutTruncationSplices, y as stripSecurityTag, z as stripTrailingCommas } from './contracts-Dz5m45tV.js';
import { V as VoiceId, a as VoiceConfig, R as ResolvedVoiceConfig, I as Idea, S as SynthesisResult, b as VoiceGenerateResult, B as BrainstormResult, c as VoiceCritiqueResult$1, C as Critique, d as RawIdea, e as RankedIdea, f as CritiqueStance } from './types-BaX_ftLL.js';
export { g as CRITIQUE_STANCES, h as VOICE_IDS, i as isVoiceId, p as parseVoiceIds } from './types-BaX_ftLL.js';

interface Hunk {
    body: string[];
    header: string;
    newCount: number;
    newStart: number;
    oldCount: number;
    oldStart: number;
}

type GitRun = (args: string[], opts?: {
    cwd?: string;
    env?: Record<string, string>;
}) => {
    error: string;
    ok: false;
} | {
    ok: true;
    text: string;
};
type PreflightErrorKind = 'auth' | 'disallowed-root' | 'materialize-failed' | 'network' | 'no-such-pr' | 'not-a-repo' | 'sha-mismatch' | 'wrong-repo';
interface PreflightError {
    kind: PreflightErrorKind;
    message: string;
}
interface RepoLocation {
    fetchUrl: string;
    repoRoot: string;
    slug: string;
}
declare function isPreflightError(v: unknown): v is PreflightError;
declare function remoteSlug(url: string): string | null;
declare function redactUrlCredentials(url: string): string;
declare function classifyGitError(stderr: string): PreflightErrorKind;
declare function allowedRootsFromConfig(configPath?: string): string[] | null;
declare function rootAllowed(repoRoot: string, allowed: string[] | null): boolean;
declare function resolveRepoLocation(args: {
    prSlug: string;
    repoPath: string;
}, deps: {
    allowedRoots?: string[] | null;
    git: GitRun;
}): PreflightError | RepoLocation;
interface Worktree {
    dir: string;
    headSha: string;
    headFetchedBySha: boolean;
    baseTip: string | null;
    strippedInstructionFiles: string[];
}
declare const AGENT_INSTRUCTION_NAMES: readonly ["CLAUDE.md", "AGENTS.md", ".claude"];
declare const STRIPPED_INSTRUCTION_PATHS: string[];
declare const UNTRUSTED_INSTRUCTIONS_CLAUSE: string;
declare function readOnlyWorktreeClause(args: {
    headSha: string;
    reach: string;
    worktree: string;
}): string;
declare function materializedDiffClause(args: {
    baseSha: string;
    diff: string;
    headSha: string;
    scope?: string;
    sinceSha?: string;
}): string;
declare function conventionsFileClause(file: string): string;
declare const DIRECTIVE_CLAUSE_BUDGET = 4000;
declare const INTENT_CLAUSE_BUDGET = 16000;
declare function intentClause(intent: string, budget?: number): string;
declare function directiveShown(directive: string, budget?: number): string;
declare function directiveClause(directive: string, budget?: number): string;
declare function stripAgentInstructions(dir: string): string[];
declare function stripAgentInstructionsAsync(dir: string): Promise<string[]>;
declare function isStrippedPath(p: string, stripped: readonly string[]): boolean;
type ConfigEntries = Array<[string, string]>;
declare function missingConfig(want: ConfigEntries, have: ConfigEntries): ConfigEntries;
declare function transportEnv(entries: ConfigEntries, sshCommand: string | undefined): Record<string, string>;
declare function effectiveSshFrom(entries: ConfigEntries): string | undefined;
declare const BASE_TIP_REF = "refs/ensemble/base";
declare function baseFetchRefspec(baseRef: string | null | undefined): string | null;
declare function materializeWorktree(args: {
    baseRef?: string | null;
    headSha: string;
    location: RepoLocation;
    pr: number;
    worktreeRoot?: string;
}, deps: {
    git: GitRun;
}): PreflightError | Worktree;
declare function reapWorktree(dir: string): void;
type GitRunAsync = (args: string[], opts?: {
    cwd?: string;
    env?: Record<string, string>;
}) => Promise<{
    error: string;
    ok: false;
} | {
    ok: true;
    text: string;
}>;
declare function resolveRepoLocationAsync(args: {
    prSlug: string;
    repoPath: string;
}, deps: {
    allowedRoots?: string[] | null;
    git: GitRunAsync;
}): Promise<PreflightError | RepoLocation>;
declare function materializeWorktreeAsync(args: {
    baseRef?: string | null;
    headSha: string;
    location: RepoLocation;
    pr: number;
    worktreeRoot?: string;
}, deps: {
    git: GitRunAsync;
}): Promise<PreflightError | Worktree>;
declare function reapWorktreeAsync(dir: string): Promise<void>;

interface HistoryPacketFile {
    contents: string;
    path: string;
}
interface HistoryPacket {
    bytes: number;
    files: HistoryPacketFile[];
    shallow: boolean;
    truncated: boolean;
}

interface EgressDenial {
    host: string;
    method: string;
    port: number;
    reason: string;
}
interface EgressProxy {
    allowHosts: readonly string[];
    close: () => void;
    denials: readonly EgressDenial[];
    port: number;
    url: string;
}
declare function proxyEnv(url: string): Record<string, string>;
interface StartEgressProxyOpts {
    allowHosts: readonly string[];
    onDenial?: (denial: EgressDenial) => void;
    allowPorts?: readonly number[];
    port?: number;
}
declare function startEgressProxy(opts: StartEgressProxyOpts): Promise<EgressProxy>;

declare function resolveCodexBin(): string;
declare function makeEscalatingKill(child: {
    kill: (signal: NodeJS.Signals) => void;
}, graceMs: number, schedule?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>, cancel?: (t: ReturnType<typeof setTimeout>) => void): {
    clear: () => void;
    kill: () => void;
};
declare function killTree(child: {
    kill: (signal: NodeJS.Signals) => void;
    pid?: number;
}, signal: NodeJS.Signals, signalGroup?: (pid: number, signal: NodeJS.Signals) => void): void;
interface ReviewerExecOpts {
    /** The full CLI arg list — the caller encodes the call contract here. */
    args: string[];
    /** Resolved binary path. The CALLER resolves it (so tests can stub it). */
    bin: string;
    /**
     * Where the reply is read from. `'outfile'` (codex): the reply lands in the
     * `-o` tempfile and stdout is ignored. `'stdout'` (grok): the reply IS stdout
     * (grok `-p --output-format json` prints the envelope and exits — there is no
     * `-o` file). Defaults to `'outfile'` for the proven Codex path.
     */
    capture?: 'outfile' | 'stdout';
    /**
     * The spawn cwd. Defaults to a throwaway `os.tmpdir()` — the packet path, where a read tool has
     * nothing of the repo to reach. A WORKTREE seat passes the detached read-only worktree here:
     * for a harness-controlled CLI (claude), the cwd IS what grants whole-project read access. It is
     * BORROWED, never owned — one worktree per run, shared by every seat, reaped by the run.
     */
    cwd?: string;
    /**
     * Extra env for the child, merged OVER `process.env`. A fenced seat passes the egress proxy's
     * `HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` (+ an empty `NO_PROXY`) here — merging over the parent
     * env is what lets `NO_PROXY: ''` OVERRIDE an operator's inherited `NO_PROXY=*`, which would
     * otherwise let the seat bypass the proxy for exactly the hosts it most wants to reach. An
     * `undefined` value REMOVES the inherited variable (Node's spawn drops undefined entries) — how
     * the grok login pre-flight runs without the seat's GROK_SANDBOX.
     */
    env?: Record<string, string | undefined>;
    /** Receives the kill handle so a caller (e.g. a cancel) can abort the child. */
    onSpawn?: (kill: () => void) => void;
    /**
     * Sees every stdout chunk as it arrives (only while stdout is piped), BEFORE the run settles —
     * so a caller can act on what the child announces at startup (grok's tool fence reads the
     * stream's first line and kills the seat through `onSpawn`'s handle). Observation only: the
     * reply, the watchdogs and the settle are untouched by it.
     */
    onStdout?: (chunk: string) => void;
    /** The -o tempfile the reply is read from, then unlinked. Required for 'outfile'. */
    outFile?: string;
    /**
     * LIVENESS watchdog (only while stdout is piped — `capture: 'stdout'` or `streamStdout`):
     * kill the group after this long with NO data on stdout/stderr. A streaming CLI (claude
     * `--output-format stream-json`, codex `--json`) emits an event every few seconds while it
     * works, so silence this long means a wedged seat — while honest long work never trips it.
     * This is the watchdog doing its actual job (reclaim wedges, never police honest work);
     * `timeoutMs` then degrades to a pure runaway backstop. Ignored when stdout is not piped:
     * an outfile-only seat is silent by construction, and arming it there would reclaim
     * every honest run.
     */
    inactivityTimeoutMs?: number;
    /** Cap the retained stderr tail (a noise channel) at this many chars. */
    stderrLimit: number;
    /**
     * Text written to the child's stdin, which is then closed. Absent ⇒ stdin stays 'ignore'
     * (see the contract below). For a prompt too big for argv: the OS caps the whole argv+env (1 MB
     * on macOS) and the spawn dies E2BIG before the seat starts (incident 2026-10-16: a 1.9 MB
     * diff inlined into the prober's `-p` prompt). stdin has no such cap.
     */
    stdin?: string;
    /** Cap the retained stream tail (see `streamStdout`) at this many chars. */
    streamLimit?: number;
    /**
     * Pipe stdout for LIVENESS while the reply still comes from the `-o` file. For a CLI that
     * emits a machine-readable progress stream beside its final-message file (codex `--json` +
     * `-o`): every event resets the inactivity watchdog, and a bounded tail of the stream comes
     * back as `streamTail`, so a seat the watchdog reclaims leaves a record of what it was doing
     * instead of only "it timed out". Meaningless under `capture: 'stdout'`, where stdout is the
     * reply and already drives liveness.
     */
    streamStdout?: boolean;
    /** Watchdog timeout; on expiry the whole process GROUP is SIGTERM→SIGKILLed. */
    timeoutMs: number;
}
declare const STREAM_CUT_EVENT = "ensemble.stream_cut";
declare const STREAM_DELTAS_KEPT_EVENT = "ensemble.stream_deltas_kept";
declare function joinStreamHeadTail(head: string, tail: string, total: number, headLimit?: number): string;
declare function boundedStreamTail(tail: string, limit: number): string;
declare function boundedStreamHeadTail(raw: string, limit: number): string;
interface ReviewerExecResult {
    /** The child's `'error'` event, when one fired — most often a binary that could not be spawned (ENOENT, EACCES). */
    error?: Error;
    /** The child's exit code: null when a signal ended it, absent when it never exited before settle. */
    exitCode?: number | null;
    /** The reply (the -o file, or accumulated stdout) — or null if none produced. */
    raw: string | null;
    stderrTail: string;
    /** The bounded tail of the progress stream (`streamStdout` only). */
    streamTail?: string;
    timedOut: boolean;
    /** Which watchdog fired: the absolute backstop or the liveness (inactivity) one. */
    timedOutReason?: 'absolute' | 'inactivity';
}
declare function runReviewerExec(opts: ReviewerExecOpts): Promise<ReviewerExecResult>;

declare const REVIEW_TIMEOUT_MS = 900000;
declare const CORE_WORKTREE_REVIEW_TIMEOUT_MS = 3600000;
declare const CODEX_INACTIVITY_TIMEOUT_MS = 900000;
interface CodexReviewResult {
    egressDenials?: readonly EgressDenial[];
    failWhy?: string;
    failKind?: CodexFailKind;
    exitCode?: number | null;
    ok: boolean;
    preflightWarnings?: readonly string[];
    raw: string | null;
    stderrTail: string;
    stream?: string;
    timedOut: boolean;
    timedOutReason?: 'absolute' | 'inactivity';
}
declare function buildCodexReviewArgs(config: ReviewerConfig, outFile: string, prompt: string, opts?: {
    web?: boolean;
}): string[];
interface RunReviewOpts {
    historyPacket?: readonly HistoryPacketFile[];
    onSpawn?: (kill: () => void) => void;
    onStream?: (chunk: string) => void;
    timeoutMs?: number;
    evidenceRoot?: string;
    worktree?: string;
    web?: boolean;
}
type CodexFailKind = 'stalled' | 'transient-api' | 'usage-limit' | 'api-error';
declare function codexRetryNote(retried: number): string;
declare const CODEX_RETRY_NOTE_RE: RegExp;
declare function codexStreamFailure(stream: string | undefined): {
    kind: CodexFailKind;
    message: string;
} | null;
declare function toCodexResult(res: ReviewerExecResult): CodexReviewResult;
interface CodexReviewSeams {
    fastFailMs?: number;
    retryDelaysMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
}
declare function runCodexReview(prompt: string, config: ReviewerConfig, opts?: RunReviewOpts, seams?: CodexReviewSeams): Promise<CodexReviewResult>;

type VoiceRunResult = CodexReviewResult;
type SeatTimeoutReason = 'absolute' | 'inactivity';
declare function seatFailureMeta(res: VoiceRunResult): {
    tail?: string;
    timedOut?: boolean;
    timedOutReason?: SeatTimeoutReason;
};
declare const VOICE_DEFAULTS: Record<VoiceId, ResolvedVoiceConfig>;
declare const VOICE_ADAPTERS: Record<VoiceId, (prompt: string, config: VoiceConfig, opts?: RunReviewOpts) => Promise<VoiceRunResult>>;
declare const VOICES_FILE: string;
declare function parseVoices(raw: unknown): Record<VoiceId, VoiceConfig>;
interface JudgeSpec {
    effort?: string;
    model?: string;
    voice?: VoiceId;
}
declare function parseJudge(raw: unknown): JudgeSpec;
declare function loadJudge(file?: string): JudgeSpec;
declare function judgeConfig(spec: JudgeSpec, voiceId: VoiceId, configs: Record<VoiceId, VoiceConfig>): VoiceConfig;
declare function loadVoices(file?: string): Record<VoiceId, VoiceConfig>;
declare function assertRosterAdvisors(roster: readonly VoiceId[], configs: Record<VoiceId, VoiceConfig>, source?: string): void;
declare function listVoices(file?: string): VoiceConfig[];

interface DiffChunk {
    bytes: number;
    diff: string;
    files: FileDiff[];
    index: number;
    label: string;
    paths: string[];
}
interface ChunkPlan {
    ceilingBytes: number;
    chunks: DiffChunk[];
    overflow: FileDiff[];
}

type DiffMode = 'commit' | 'working-tree' | 'staged' | 'pr' | 'raw';
type FileKind = 'source' | 'generated' | 'binary';
type OmitReason = 'binary' | 'generated' | 'over-limit';
declare const DEFAULT_COVERAGE_CEILING = 200000;
declare function hasGeneratedHeader(section: string): boolean;
declare function hasGeneratedFirstLine(line: string | null | undefined): boolean;
declare function classifyFileKind(path: string, isBinary: boolean, section?: string, firstLine?: string | null): FileKind;
declare function worktreeFirstLineReader(dir: string): (path: string) => string | null;
declare function isTestPath(path: string): boolean;
interface FileDiff {
    added: number;
    bytes: number;
    isBinary: boolean;
    kind: FileKind;
    path: string;
    raw: string;
    removed: number;
}
interface ParseDiffOptions {
    readFirstLine?: (path: string) => string | null;
}
declare function parseDiffFiles(raw: string, opts?: ParseDiffOptions): FileDiff[];
interface CoverageFileEntry {
    added: number;
    bytes: number;
    chunk?: number;
    included: boolean;
    kind: FileKind;
    omitReason?: OmitReason;
    path: string;
    removed: number;
}
interface Coverage {
    chunks?: number;
    files: CoverageFileEntry[];
    includedBytes: number;
    includedFiles: number;
    omittedFiles: number;
    totalBytes: number;
    totalFiles: number;
}
declare function coverageCounts(c: {
    includedFiles: number;
    omittedFiles: number;
    totalFiles: number;
}): string;
declare function omittedLine(o: {
    kind: string;
    path: string;
    reason: string | undefined;
}): string;
declare function computeCoverage(files: FileDiff[], ceilingBytes?: number, opts?: {
    maxChunks?: number;
}): {
    coverage: Coverage;
    includedDiff: string;
    plan: ChunkPlan;
};
declare function canonicalizeDiff(raw: string): string;
declare function diffDigest(raw: string): string;
declare function resolveRepoId(cwd: string): string | null;
declare function repoIdFromSlug(repoSlug: string): string;
declare function resolveBase(cwd: string, explicit?: string): string | null;
interface AcquiredDiff {
    baseRef: string | null;
    baseSha: string | null;
    canonicalDigest: string;
    coverage: Coverage;
    diff: string;
    files: FileDiff[];
    headSha: string;
    mode: DiffMode;
    plan: ChunkPlan;
    rawDiff: string;
    repoId: string | null;
}
interface AcquireDiffOpts {
    base?: string;
    ceilingBytes?: number;
    cwd: string;
    maxChunks?: number;
    readFirstLine?: (path: string) => string | null;
    diffMode?: DiffMode;
    diffText?: string;
    headShaOverride?: string;
    repoIdOverride?: string;
    staged?: boolean;
    workingTree?: boolean;
}
declare function acquireDiff(opts: AcquireDiffOpts): AcquiredDiff;

interface ClusterInfo {
    clusterId: string;
    corroboration: number;
    corroborators: string[];
    primary: boolean;
}

type FixStatus = 'keep' | 'narrow' | 'strike';
type PostableStatus = 'postable' | 'escalated' | 'not-postable';
declare const POSTABLE_CLASSES: readonly ["bug", "docs", "tests", "quality"];
type PostableClass = (typeof POSTABLE_CLASSES)[number];
interface PostableSuggestion {
    replacement: string;
}
declare const KERNEL_EFFORTS: readonly ["quick-win", "medium", "refactor"];
type KernelEffort = (typeof KERNEL_EFFORTS)[number];
interface VerifiedKernel {
    effort: KernelEffort;
    fix: string;
}

interface VoiceReview {
    advisor?: string;
    diagnostics?: SeatDiagnostics;
    findings: ReviewFinding[];
    ok: boolean;
    summary: string;
    voiceId: string;
}

declare const HOLISTIC_SEAT_ID = "holistic";
declare const HOLISTIC_SEVERITY_CAP: Severity;
declare const HOLISTIC_DEFAULTS: {
    readonly effort: "high";
    readonly model: "opus";
};
interface HolisticSeatFlags {
    effort?: string;
    model?: string;
}
declare function resolveHolisticSeat(raw: unknown, flags?: HolisticSeatFlags, warn?: (m: string) => void, parseAdvisor?: typeof parseSeatAdvisor): ResolvedVoiceConfig;
interface VoicesSeatSpec {
    defaults: {
        readonly effort: string;
        readonly model: string;
    };
    name: string;
    role: string;
}
declare function resolveVoicesSeat(spec: VoicesSeatSpec, raw: unknown, flags?: HolisticSeatFlags, warn?: (m: string) => void, parseAdvisor?: typeof parseSeatAdvisor): ResolvedVoiceConfig;
declare function loadHolisticSeat(file?: string, flags?: HolisticSeatFlags, warn?: (m: string) => void, parseAdvisor?: typeof parseSeatAdvisor): ResolvedVoiceConfig;
declare function loadVoicesSeat(spec: VoicesSeatSpec, file?: string, flags?: HolisticSeatFlags, warn?: (m: string) => void, parseAdvisor?: typeof parseSeatAdvisor): ResolvedVoiceConfig;
type HolisticPlan = {
    run: false;
    skipReason: string | null;
} | {
    baseSha: string;
    diff: string;
    run: true;
    worktree: string;
};
declare function resolveHolisticPlan(input: {
    baseSha?: string | null;
    diff?: string;
    requested: boolean;
    worktree?: string;
}): HolisticPlan;
interface HolisticPromptArgs {
    baseSha: string;
    diff: string;
    headSha: string;
    history?: boolean;
    conventionsPath?: string;
    directive?: string;
    intent?: string;
    scope?: string;
    skeleton?: string;
    worktree: string;
}
declare function renderHolisticPrompt(args: HolisticPromptArgs): string;
type HolisticRunner = (prompt: string, config: VoiceConfig, opts?: RunReviewOpts) => Promise<VoiceRunResult>;
interface RunHolisticLensOptions {
    baseSha: string;
    config: VoiceConfig;
    diff: string;
    headSha: string;
    historyPacket?: HistoryPacket;
    log?: (m: string) => void;
    run: HolisticRunner;
    conventionsPath?: string;
    directive?: string;
    intent?: string;
    scope?: string;
    skeleton?: string;
    timeoutMs?: number;
    worktree: string;
}
declare function runHolisticLens(opts: RunHolisticLensOptions): Promise<{
    raw: string | null;
    review: VoiceReview;
    stream?: string | null;
}>;

declare const HOLISTIC_MIN_ANCHOR_NONWS = 16;
declare const CONVENTIONS_IN_TREE_REL = ".ensemble-conventions/CONVENTIONS.md";
declare const HOLISTIC_SITE_ROLES: readonly ["diff", "pattern"];
type HolisticSiteRole = (typeof HOLISTIC_SITE_ROLES)[number];
interface HolisticSite {
    file: string;
    line: number;
    quote: string;
    role: HolisticSiteRole;
}
interface ConventionCitation {
    file: string;
    line: number;
    quote: string;
}
interface HolisticEntry {
    conventionCitation?: ConventionCitation;
    sites?: HolisticSite[];
}
interface HolisticProvenance {
    cappedFrom?: Severity;
    lens: typeof HOLISTIC_SEAT_ID;
    singleSeat: true;
    uncapCitation?: ConventionCitation;
    verifiedSites?: HolisticSite[];
}
declare function parseHolisticSites(v: unknown): HolisticSite[] | undefined;
declare function parseConventionCitation(v: unknown): ConventionCitation | undefined;
type SiteReader = (file: string) => string[] | null;
declare function worktreeReader(worktreeDir: string): SiteReader;
declare function conventionsAwareReader(base: SiteReader, conventionsFile: string | null, gathered?: readonly string[], root?: string): SiteReader;
declare function findQuoteSpans(lines: string[], quote: string): {
    end: number;
    start: number;
}[];
declare function findQuoteSpan(lines: string[], quote: string): {
    end: number;
    start: number;
} | null;
type SiteCheck = {
    ok: true;
    span: {
        end: number;
        start: number;
    };
} | {
    ok: false;
    reason: string;
};
declare function verifySiteAtHead(site: {
    file: string;
    line: number;
    quote: string;
}, read: SiteReader): SiteCheck;
declare function isConventionsDoc(file: string, gathered?: readonly string[]): boolean;
interface HolisticPolicyDeps {
    conventionPaths?: readonly string[];
    diffFiles: ReadonlySet<string>;
    readAtHead: SiteReader;
}
declare function isHolisticRecord(r: {
    reviewer: string;
}): boolean;
declare function holisticCapWasLifted(r: GateVerdictRecord): boolean;
declare function capHolisticSeverity(r: GateVerdictRecord): GateVerdictRecord;
declare function applyHolisticPolicy(records: GateVerdictRecord[], entryById: ReadonlyMap<string, HolisticEntry | undefined>, deps: HolisticPolicyDeps | null): GateVerdictRecord[];

interface PostingPosture {
    inlineSeverityFloor: Severity;
    maxSuggestionLines: number;
    suggestionCap: number;
}
declare const SUGGESTION_HARD_CAP = 3;
declare const DEFAULT_POSTURE: PostingPosture;
declare function resolvePosture(raw: unknown): PostingPosture;
declare function loadPostingPosture(profile: ReviewProfile, configPath?: string): PostingPosture;
declare function meetsInlineFloor(severity: Severity, floor: Severity): boolean;

declare const STAGE_MARKER = "<!-- ensemble-ai:staged-review v1 -->";
declare function defuseUntrusted(s: string): string;
declare function findingTrailer(r: GateVerdictRecord): string;
declare function parseTrailerIds(text: string): string[];
declare function isEnsembleStagedReview(body: string | null | undefined): boolean;
interface PlacedFinding {
    record: GateVerdictRecord;
    suggestion: PostableSuggestion | null;
}
interface StageCounts {
    inline: number;
    quality: number;
    raised?: number;
    reviewersRun: number;
    suggestions: number;
    unanchored: number;
}
interface StagePlan {
    counts: StageCounts;
    inline: PlacedFinding[];
    quality: GateVerdictRecord[];
    raised: GateVerdictRecord[];
    unanchored: GateVerdictRecord[];
}
declare function planPlacement(records: GateVerdictRecord[], opts: {
    posture: PostingPosture;
    prHunks?: ReadonlyMap<string, Hunk[]>;
    reviewersRun: number;
}): StagePlan;
declare function renderInlineComment(placed: PlacedFinding, reviewersRun: number): string;
interface SummaryBodyInput {
    evidenceNote?: string;
    headSha: string;
    plan: StagePlan;
    reviewerIds: string[];
    sinceSha?: string;
}
declare function renderSummaryBody(input: SummaryBodyInput): string;
interface StagedComment {
    body: string;
    line: number;
    path: string;
    side: 'RIGHT';
}
interface StagedReviewPayload {
    body: string;
    comments: StagedComment[];
    commit_id: string;
}
declare function buildStagedReviewPayload(input: SummaryBodyInput): StagedReviewPayload;

type GhResult = {
    error: string;
    ok: false;
} | {
    ok: true;
    text: string;
};
type GhRunner = (args: string[], input?: string) => GhResult;
interface StageTarget {
    owner: string;
    pr: number;
    repo: string;
}
interface StageSuccess {
    ok: true;
    replaced: boolean;
    url: string | null;
}
interface StageFailure {
    error: string;
    kind: 'foreign-pending' | 'gh-failed' | 'head-moved' | 'kept-pending' | 'unbound-head' | 'unreadable';
    ok: false;
}
type StageResult = StageFailure | StageSuccess;
declare function isCommitSha(s: string): boolean;
declare function checkFreshness(reviewedHeadSha: string, liveHeadSha: string): {
    error: string;
    ok: false;
} | {
    ok: true;
};
interface ReviewSummary {
    body?: string | null;
    id?: number;
    state?: string;
}
type PendingState = {
    id: number;
    kind: 'foreign';
} | {
    id: number;
    kind: 'ours';
} | {
    kind: 'none';
};
declare function classifyPending(reviews: ReviewSummary[]): PendingState;
declare function parseReviewSummaries(text: string): ReviewSummary[];
declare function stageReview(payload: StagedReviewPayload, target: StageTarget, deps: {
    gh: GhRunner;
    keepOurPending?: boolean;
    log?: (m: string) => void;
    reviewedHeadSha: string;
}): StageResult;

declare const PR_CONVERSATION_TRAIL_FILE = "pr-conversation.json";
declare const PR_CONVERSATION_TEXT_FILE = "pr-conversation.md";
declare const PR_CONVERSATION_SCHEMA_VERSION = 1;
type PrConversationKind = 'comment' | 'review' | 'thread';
type RaisedKind = PrConversationKind | 'description';
interface PrConversationLimits {
    maxChars: number;
    maxCommentChars: number;
    maxItemChars: number;
}
declare const PR_CONVERSATION_LIMITS: PrConversationLimits;
interface AuthoredText {
    by: string;
    text: string;
}
interface PrConversationItem {
    authored: AuthoredText[];
    by: string;
    key: string;
    kind: PrConversationKind;
    text: string;
    url: string | null;
    authorReplied?: boolean;
    commentId?: number;
    line?: number | null;
    outdated?: boolean;
    path?: string;
    resolved?: boolean;
    state?: string;
}
interface PrConversation {
    author: string;
    items: PrConversationItem[];
    omitted: string[];
    pr: number;
    repoSlug: string;
    text: string;
    url: string | null;
}
type PrConversationResult = {
    conversation: PrConversation;
    ok: true;
} | {
    error: string;
    ok: false;
};
interface PrConversationInput {
    gh: GhRunner;
    limits?: Partial<PrConversationLimits>;
    pr: number;
    repoSlug: string;
}
declare function linkableUrl(v: unknown): string | null;
declare function stripHtmlComments(s: string): string;
declare function fetchPrConversation(input: PrConversationInput): PrConversationResult;
declare function conversationArtifact(c: PrConversation, runId: string): object;
declare function describeConversation(c: PrConversation): string;
interface RaisedPoint {
    authorReplied?: boolean;
    by: string;
    commentId?: number;
    kind: RaisedKind;
    outdated?: boolean;
    quote: string;
    ref: string;
    resolved?: boolean;
    url: string | null;
}
interface RaisedContext {
    conversation: PrConversation;
    directive?: string;
}
declare const DESCRIPTION_KEY = "D";
declare const RAISED_QUOTE_MIN = 12;
declare function hasRaisedInput(c: RaisedContext | undefined): c is RaisedContext;
declare function verifyRaised(claim: unknown, ctx: RaisedContext | undefined): {
    ok: true;
    raised: RaisedPoint;
} | {
    ok: false;
    why: string;
};
declare function conversationClause(ctx: RaisedContext): string;
declare const RAISED_CONTRACT = "\n- \"raised\" (optional, on any verdict EXCEPT \"false\"): an item of the prior discussion already makes the\n  SAME POINT as this finding: the same defect, in the same place or from the same root cause. Send\n  {\"ref\": \"T3\", \"quote\": \"<words copied from that item>\"}. The same file, the same topic or a nearby\n  question is NOT the same point, and in doubt you omit it. Words that say the OPPOSITE of the finding\n  (the defect is not there, the case cannot happen, the fix is not needed) do not make its point. They\n  are the claim the finding argues against, and nobody raises a defect by denying it: quote only words\n  that state the defect, and when the item has none, omit \"raised\". \"ref\" is one key named above; use\n  \"D\", when it is named, only for a description that itself states this defect, limit or trade-off.\n  \"quote\" is at least 12 characters copied exactly from that one item, from the words that make the\n  point. The host looks the quote up there and drops the field when it is not found. Send it on EVERY\n  finding that repeats the point. Judge the finding on the code first: \"raised\" never changes the\n  verdict, and a true finding stays \"agree\" when somebody else said it before.";

declare const REACH_SIZES: readonly ["all", "some", "rare", "dormant", "unshown"];
type ReachSize = (typeof REACH_SIZES)[number];
interface FindingReach {
    evidence: string;
    size: ReachSize;
    who: string;
}
declare const REACH_TEXT_CAP = 300;
declare function parseReach(v: unknown): FindingReach | null;

declare const GATE_VERDICTS: readonly ["agree", "partial", "false", "unverified"];
type GateVerdict = (typeof GATE_VERDICTS)[number];
declare const DOWNGRADE_REASONS: readonly ["truncated", "invalid-citation", "duplicate", "missing", "bad-enum", "packet-fail", "gate-failed", "unknown-schema", "trail-write-failed", "reference-not-found", "external-testimony", "dependency-code", "pre-existing", "doc-key-unknown", "stale-doc", "doc-quote-not-found", "doc-quote-non-normative", "code-site-missing"];
type DowngradeReason = (typeof DOWNGRADE_REASONS)[number];
type AnchorSide = 'new' | 'old' | null;
declare const PREMISE_FLAGS: readonly ["external-testimony", "dependency-code"];
type PremiseFlag = (typeof PREMISE_FLAGS)[number];
declare const SCOPE_KINDS: readonly ["in-diff", "in-file", "blast-radius", "pre-existing", "unknown"];
type ScopeKind = (typeof SCOPE_KINDS)[number];
interface FindingScope {
    kind: ScopeKind;
    dependsOn: {
        file: string;
        line: number;
    } | null;
    movedOnBase?: boolean | null;
}
declare const SETTLEMENT_OUTCOMES: readonly ["confirmed", "refuted", "inconclusive"];
type SettlementOutcome = (typeof SETTLEMENT_OUTCOMES)[number];
declare const SETTLEMENT_CONTROLS: readonly ["differs", "same", "none"];
type SettlementControl = (typeof SETTLEMENT_CONTROLS)[number];
interface SettlementRecord {
    command: string;
    control?: SettlementControl;
    findingId: string;
    outcome: SettlementOutcome;
    reason: string;
    receipt: string;
}
interface DuplicateEcho {
    claim: string;
    findingId: string;
    reviewer: string;
    severity: Severity;
    title: string;
}
interface GateVerdictRecord {
    anchorSide: AnchorSide;
    citation?: string;
    cluster?: ClusterInfo;
    docRef?: DocRef;
    docVerified?: boolean;
    downgradeReason: DowngradeReason | null;
    duplicateOf?: string;
    duplicates?: DuplicateEcho[];
    effectiveVerdict: GateVerdict;
    file: string;
    findingId: string;
    holistic?: HolisticProvenance;
    line: number | null;
    postableBody: string | null;
    postableClass: PostableClass | null;
    postableFix: FixStatus | null;
    postableNote?: string;
    postableStatus: PostableStatus;
    postableSuggestion: PostableSuggestion | null;
    verifiedKernel?: VerifiedKernel;
    premise?: PremiseFlag;
    raised?: RaisedPoint;
    reach?: FindingReach;
    rawVerdict: string | null;
    scope?: FindingScope;
    reason: string;
    rescoredSeverity: Severity | null;
    settlement?: SettlementRecord;
    verifyRequested?: boolean;
    resolved: boolean;
    reviewer: string;
    severity: Severity;
    title: string;
    tldr: string | null;
}
interface GateDispositionSummary {
    dismissedHighIds: string[];
    trailWritten: boolean;
    verdictCounts: Record<string, number>;
}

interface ReceiptCoverage {
    includedFiles: number;
    omitted: {
        kind: string;
        path: string;
        reason: string;
    }[];
    omittedFiles: number;
    totalFiles: number;
}
interface PeerReviewerRecord {
    id: string;
    state: TerminalState;
    vendor: string;
}
interface DiffReviewReceipt {
    baseRef: string | null;
    baseSha: string | null;
    completed: ReviewerId[];
    coverage: ReceiptCoverage;
    peerReviewers?: PeerReviewerRecord[];
    gateDisposition?: GateDispositionSummary;
    diffDigest: string;
    diffMode: DiffMode;
    headSha: string;
    intendedEvidence?: EvidenceMap;
    policyHash: string;
    policyVersion?: number;
    realizedEvidence?: EvidenceMap;
    repo: string | null;
    companions?: string[];
    reviewerPolicy: ReviewerId[];
    runId: string;
    sandboxProfiles?: SandboxProfileMap;
    vendors: string[];
}
interface CoveragePolicy {
    ceilingBytes: number;
}
declare function computePolicyHash(args: {
    coveragePolicy: CoveragePolicy;
    diffMode: DiffMode;
    reviewerPolicy: ReviewerId[];
}): string;
interface ReceiptKey {
    baseSha: string | null;
    diffDigest: string;
    headSha: string;
    policyHash: string;
    repo: string | null;
}
declare function receiptKeyHash(key: ReceiptKey): string;
declare function defaultReceiptStore(): string;
declare function receiptPath(storeDir: string, key: ReceiptKey): string;
declare function keyOf(receipt: DiffReviewReceipt): ReceiptKey;
declare function receiptIdentityMatches(receipt: DiffReviewReceipt, key: ReceiptKey): boolean;
declare function writeReceipt(storeDir: string, receipt: DiffReviewReceipt): string;
declare function validateReceiptShape(value: unknown): DiffReviewReceipt;
declare function readReceipt(storeDir: string, key: ReceiptKey): DiffReviewReceipt | null;
declare function coverageShortfall(coverage: ReceiptCoverage): string[];
declare function summarizeCoverage(coverage: Coverage): ReceiptCoverage;
interface BuildReceiptResult {
    error?: string;
    ok: boolean;
    receipt?: DiffReviewReceipt;
}
declare function buildDiffReceipt(args: {
    baseRef: string | null;
    baseSha: string | null;
    coverage: Coverage;
    coveragePolicy: CoveragePolicy;
    diffDigest: string;
    diffMode: DiffMode;
    diffTruncated: boolean;
    headSha: string;
    intendedEvidence?: EvidenceMap;
    realizedEvidence?: EvidenceMap;
    repo: string | null;
    required: ReviewerId[];
    reviews: StoredReview[];
    runId: string;
    sandboxProfiles?: SandboxProfileMap;
}): BuildReceiptResult;
type DiffReviewReason = 'reviewed' | 'no-receipt' | 'stale' | 'incomplete-policy' | 'incomplete-coverage' | 'evidence-degraded' | 'artifact-missing';
interface DiffReviewState {
    evidenceGaps?: ReturnType<typeof evidenceShortfall>;
    reason: DiffReviewReason;
    receipt: DiffReviewReceipt | null;
    reviewed: boolean;
}
declare function resolveReceipt(readReceipt: (key: ReceiptKey) => DiffReviewReceipt | null, key: ReceiptKey, legacyKey?: ReceiptKey): DiffReviewReceipt | null;
declare function isDiffReviewed(live: {
    acceptDegraded?: boolean;
    coverage: Coverage;
    intendedEvidence?: EvidenceMap;
    key: ReceiptKey;
    legacyKey?: ReceiptKey;
    required: ReviewerId[];
}, deps: {
    readReceipt: (key: ReceiptKey) => DiffReviewReceipt | null;
    readReview: (runId: string, reviewerId: ReviewerId) => StoredReview | null;
}): DiffReviewState;

declare const EVIDENCE_CLASSES: readonly ["packet", "worktree"];
type EvidenceClass = (typeof EVIDENCE_CLASSES)[number];
declare const HARNESS_SEATS: readonly ["claude", "gate"];
type HarnessSeat = (typeof HARNESS_SEATS)[number];
declare const EVIDENCE_SEATS_RAW: readonly ["codex", "grok", "claude", "claude", "gate"];
type EvidenceSeat = (typeof EVIDENCE_SEATS_RAW)[number];
declare const EVIDENCE_SEATS: readonly EvidenceSeat[];
declare function isEvidenceSeat(v: unknown): v is EvidenceSeat;
declare function isEvidenceClass(v: unknown): v is EvidenceClass;
type EvidenceMap = Partial<Record<EvidenceSeat, EvidenceClass>>;
interface SandboxProfileRef {
    id: string;
    version: number;
}
type SandboxProfileMap = Partial<Record<EvidenceSeat, SandboxProfileRef>>;
declare const POLICY_VERSION_LEGACY = 1;
declare const POLICY_VERSION_EVIDENCE = 2;
declare const POLICY_VERSIONS: readonly [1, 2];
declare function isPolicyVersion(v: unknown): v is (typeof POLICY_VERSIONS)[number];
declare function receiptPolicyVersion(v: unknown): number;
declare function resolvePolicyVersion(intended: EvidenceMap): number;
interface PolicyHashInputs {
    coveragePolicy: CoveragePolicy;
    diffMode: DiffMode;
    intendedEvidence?: EvidenceMap;
    reviewerPolicy: string[];
    sandboxProfiles?: SandboxProfileMap;
}
declare function computePolicyHashAt(inputs: PolicyHashInputs, version: number): string;
interface EvidenceGap {
    intended: EvidenceClass;
    realized: EvidenceClass | 'unknown';
    seat: EvidenceSeat;
}
declare function evidenceShortfall(intended: EvidenceMap, realized: EvidenceMap | undefined): EvidenceGap[];
declare function formatEvidenceShortfall(gaps: EvidenceGap[]): string;

interface FollowUp {
    hasMerge: boolean;
    sinceSha: string;
}
declare const sha7: (sha: string) => string;
declare const OUTSIDE_FOLLOW_UP_RANGE = "outside the follow-up range";
declare const hostDemotionLabel: (r: {
    downgradeReason?: string | null;
    reason?: string | null;
}) => string;
declare const followUpSentence: (head: string, sinceSha: string) => string;
declare const SINCE_NEEDS_PR_URL: string;
declare function sinceFlagError(raw: string, combo?: {
    holistic?: boolean;
    product?: boolean;
    security?: boolean;
}): string | null;
declare const COMPARE_RANGE_JQ = "{status, base: .base_commit.sha, parents: [.commits[] | (.parents | length)]}";
declare function readCompareRange(text: string, since: string): FollowUp | {
    error: string;
};
interface RestrictedDiff {
    diff: string;
    dropped: string[];
    kept: string[];
}
declare function restrictToPrFiles(rangeDiff: string, ...prDiffs: string[]): RestrictedDiff;
declare const RANGE_RESTRICTION = ", restricted to the files this pull request changes";
declare function followUpClause(args: FollowUp & {
    follows?: 'diff' | 'skeleton';
    headSha: string;
}): string;
declare function followUpGateNote(args: {
    evidence: EvidenceClass;
    headSha: string;
    sinceSha: string;
}): string;
declare const FOLLOW_UP_NO_RECEIPT = "a follow-up review (--since) saw only the new commits, so it cannot answer for the whole pull request";

interface ConventionReader {
    read(relPath: string, maxBytes?: number): Promise<string | null>;
    list(dirRelPath: string): Promise<string[]>;
}
interface GatherConfig {
    capBytes?: number;
    maxFiles?: number;
    conventions?: string[];
}
declare const REPO_CONVENTIONS_CONFIG = ".ensemble-ai.json";
declare const REPO_CONVENTIONS_CONFIG_MAX_BYTES = 64000;
declare function repoConventionsConfig(reader: ConventionReader): Promise<RepoConventionsConfig>;
type ConventionTier = 0 | 1 | 2;
interface ConventionFileEntry {
    path: string;
    bytes: number;
    included: boolean;
    truncated: boolean;
    reason?: 'over-cap' | 'max-files' | 'duplicate';
    duplicateOf?: string;
    tier?: ConventionTier;
}
interface ConventionManifest {
    capBytes: number;
    totalBytes: number;
    files: ConventionFileEntry[];
    inTree?: {
        file: string;
        indexEndLine: number;
        jumpTo: string[];
        readInFull: string[];
        spans: ConventionSpan[];
    };
    repoConfig?: RepoConventionsConfig;
}
interface RepoConventionsConfig {
    conventions: string[];
    path: string;
    state: 'absent' | 'invalid' | 'over-bound' | 'read';
}
interface GatheredConventions {
    text: string;
    manifest: ConventionManifest;
}
declare function resolveInRepo(fromDir: string, ref: string): string | null;
declare function extractIncludes(content: string): string[];
declare function extractRefs(content: string): string[];
declare function extractDirRefs(content: string): string[];
/** One gathered doc's place in the in-tree conventions file: its body runs startLine..endLine
 *  (1-based, of the FINAL file), beginning at the doc's own line 1. */
interface ConventionSpan {
    endLine: number;
    path: string;
    startLine: number;
}
interface ConventionsIndex {
    indexEndLine: number;
    jumpTo: string[];
    readInFull: string[];
    spans: ConventionSpan[];
    text: string;
}
/** THE INDEX (2026-10-13 fresh-eyes review). The gathered text is one ~350 KB file with a
 *  `===== <path> =====` header per doc and nothing else — codex had to grep the separators to
 *  find its way, then re-read ~95 KB by line ranges; the Claude producer, told to "read the
 *  nearest docs in full", faced ~125 KB of architecture/product pages for a one-component
 *  change and read none. So the block names two lists: the rules chain to read IN FULL (tier 0
 *  on the touched paths, plus the root rules) and the nearest docs to open BY GREP; then what
 *  was left out, and every doc's line span. Line numbers are of the FINAL file (block
 *  included). PURE; the layout it returns is also what seat-usage reads back off the file. */
declare function conventionsIndex(body: string, manifest: ConventionManifest, changedPaths: readonly string[]): ConventionsIndex;
/** The layout of an in-tree conventions file read BACK off the file (the trail's seat
 *  diagnostics run after the fact, with only the path in hand): where the index ends and each
 *  doc's span, from the `===== <path> =====` headers. Null when the file cannot be read. */
declare function readConventionsLayout(file: string): {
    indexEndLine: number;
    spans: ConventionSpan[];
} | null;
declare function gatherConventions(reader: ConventionReader, changedPaths: string[], config?: GatherConfig): Promise<GatheredConventions>;
declare function fsConventionReader(repoRoot: string): ConventionReader;
declare function memoryConventionReader(fileMap: Record<string, string>): ConventionReader;
declare function gitHasCommit(repoDir: string, sha: string): boolean;
declare function repoTreePath(rel: string): string | null;
declare function gitConventionReader(repoDir: string, ref: string): ConventionReader;

declare const REVIEWERS_FILE: string;
declare const REVIEWER_DEFAULTS: Record<ReviewerId, ReviewerConfig>;
declare function parseReviewers(raw: unknown): Record<ReviewerId, ReviewerConfig>;
declare function loadReviewers(file?: string): Record<ReviewerId, ReviewerConfig>;
declare function resolveReviewer(id: ReviewerId, file?: string): ReviewerConfig;
declare function listReviewers(file?: string): ReviewerConfig[];

declare function sanitizePathSegment(s: string): string;
declare function reviewDir(baseDir: string, runId: string): string;
declare function escapesRoot(rel: string): boolean;
declare function isUnder(child: string, parent: string): boolean;
declare function makeOwnerOnlyTempDir(prefix: string, root?: string): string;
declare function writeTrailFile(baseDir: string, runId: string, name: string, content: string): string;
interface PersistReviewInput {
    diagnostics?: SeatDiagnostics;
    findings: ReviewFinding[];
    packet: ReviewPacket;
    prompt: string;
    raw: string | null;
    reviewer: ReviewerConfig;
    runId: string;
    stream?: string;
    summary: string;
    terminalState: TerminalState;
    artifactSuffix?: string;
}
declare function persistReview(baseDir: string, input: PersistReviewInput): StoredReview;
declare function readReview(baseDir: string, runId: string, reviewerId?: ReviewerId): StoredReview | null;
declare function readReviewsForRun(baseDir: string, runId: string): StoredReview[];

declare function resolveBin(name: string, opts?: {
    candidates?: string[];
    envVar?: string;
}): string;

declare function sha256Hex(input: string): string;

declare const GROK_PACKET_REVIEW_TIMEOUT_MS = 1800000;
declare const GROK_WORKTREE_REVIEW_TIMEOUT_MS = 3600000;
declare const GROK_INACTIVITY_TIMEOUT_MS = 900000;
declare const GROK_STREAM_LIMIT = 8000000;
declare function persistedGrokStream(raw: string): string;
declare function resolveGrokBin(): string;
declare function resolveReviewSandbox(configured?: string): string;
declare function ensureSandboxProfile(profile: string, file?: string): void;
declare const GROK_CLI_SANDBOX = "ensemble-review";
declare const GROK_SANDBOX_PROFILE: SandboxProfileRef;
declare const GROK_REVIEW_TOOLS: readonly ["read_file", "list_dir", "grep"];
declare const GROK_WEB_TOOL = "web_search";
declare const grokAllowedTools: (web?: boolean) => readonly string[];
type GrokToolFence = {
    ok: true;
} | {
    ok: false;
    why: string;
};
declare function grokToolFence(firstLine: string, opts?: {
    web?: boolean;
}): GrokToolFence;
declare function buildGrokReviewArgs(config: ReviewerConfig, prompt: string, cwd: string, opts?: {
    web?: boolean;
}): string[];
interface GrokStreamSummary {
    events: number;
    isError: boolean;
    sawResult: boolean;
    stopReason: string | null;
    subtype: string | null;
    text: string | null;
}
declare function parseGrokStream(stdout: string): GrokStreamSummary;
declare function extractGrokText(stdout: string): string | null;
declare function runGrokReview(prompt: string, config: ReviewerConfig, opts?: RunReviewOpts): Promise<CodexReviewResult>;

declare const GROK_LOGIN_MARGIN_MS = 300000;
declare const GROK_STATUS_LOGGED_IN_PREFIX = "You are logged in with ";
declare const GROK_STATUS_AUTHENTICATED_VIA_PREFIX = "You are authenticated via ";
declare const GROK_STATUS_API_KEY = "You are using XAI_API_KEY.";
declare const GROK_STATUS_NOT_AUTHENTICATED = "You are not authenticated.";
declare const GROK_LOGIN_EXPIRY_FAIL_PREFIX = "grok login expires before this review can finish";
declare function isGrokLoginExpiryFailure(failWhy: string | undefined): boolean;
declare class GrokLoginExpiryError extends Error {
    constructor(message: string);
}
declare const GROK_PREFLIGHT_CANCELLED_WHY = "the grok login pre-flight was cancelled (the seat was told to stop) \u2014 the seat never spawned";
declare class GrokPreflightCancelledError extends Error {
    constructor(message: string);
}
interface GrokModelsRun {
    args: string[];
    bin: string;
    cwd: string;
    env: Record<string, string | undefined>;
    onSpawn?: (kill: () => void) => void;
    timeoutMs: number;
}
interface SeatCancel {
    cancelled: () => boolean;
    onSpawn?: (kill: () => void) => void;
}
declare function trackSeatCancel(onSpawn: ((kill: () => void) => void) | undefined): SeatCancel;
interface GrokModelsResult {
    exitCode: number | null;
    stderrTail: string;
    stdout: string | null;
    timedOut: boolean;
}
type GrokModelsRunner = (run: GrokModelsRun) => Promise<GrokModelsResult>;
interface EnsureGrokLoginOpts {
    bin: string;
    deadlineAt: number;
    marginMs?: number;
    cancel?: SeatCancel;
    runModels?: GrokModelsRunner;
    warn?: (message: string) => void;
}
declare function grokLoginWarningLine(message: string): string;
declare function ensureGrokLogin(opts: EnsureGrokLoginOpts): Promise<string[]>;

declare function runClaudeReview(prompt: string, config: ReviewerConfig, opts?: RunReviewOpts): Promise<CodexReviewResult>;

declare const REVIEW_ADAPTERS: Record<ReviewerId, (prompt: string, config: ReviewerConfig, opts?: RunReviewOpts) => Promise<CodexReviewResult>>;

declare const CODEX_SANDBOX_PROFILE: SandboxProfileRef;
declare const SANDBOX_WRITABLE_TMP = "/private/tmp";
declare const MDNS_RESPONDER_SOCKET = "/private/var/run/mDNSResponder";
declare function isUnsafeReadRoot(root: string, home?: string): boolean;
interface CodexSandboxPaths {
    codexHome: string;
    nodePrefix: string;
    proxyPort: number;
    worktree: string;
}
declare function renderCodexSandboxProfile(p: CodexSandboxPaths): string;
interface VerifySandboxPaths {
    worktree: string;
    nodePrefix: string;
    tmpDir: string;
    npmCache: string;
    proxyPort: number;
}
declare function renderVerifySandboxProfile(p: VerifySandboxPaths): string;
declare function codexSandboxSupported(platform?: NodeJS.Platform): boolean;
declare const QUALIFY_PROBE_PORT = 1;
declare function defaultCodexSandboxPaths(worktree: string, proxyPort: number): CodexSandboxPaths;
declare function writeCodexSandboxProfile(paths: CodexSandboxPaths): {
    cleanup: () => void;
    file: string;
};
declare function wrapWithSandbox(profileFile: string, bin: string, args: string[]): {
    args: string[];
    bin: string;
};
declare function buildCodexWorktreeArgs(config: {
    effort: string;
    model: string;
}, outFile: string, prompt: string, opts?: {
    web?: boolean;
}): string[];

interface DepManifestHit {
    added: number;
    isLockfile: boolean;
    label: string;
    path: string;
    samples: string[];
}
interface RiskyImportHit {
    cls: string;
    label: string;
    line?: number;
    path: string;
}
interface DepSurfaceResult {
    manifests: DepManifestHit[];
    riskyImports: RiskyImportHit[];
}
declare function scanDependencySurface(files: FileDiff[]): DepSurfaceResult;
declare function hasDepSurface(r: DepSurfaceResult): boolean;

type ReviewAdapter = (prompt: string, config: ReviewerConfig, opts?: RunReviewOpts) => Promise<CodexReviewResult>;
declare const CODEX_STDIN_BANNER = "Reading additional input from stdin...";
declare function attemptFailureWhy(first: Pick<CodexReviewResult, 'failWhy' | 'raw' | 'stderrTail'> & Partial<Pick<CodexReviewResult, 'timedOut' | 'timedOutReason'>>, elapsedMs?: number): string;
declare function isSettledApiFailure(first: Pick<CodexReviewResult, 'failKind'>): boolean;
declare function packetRetryAfterWorktree(first: Pick<CodexReviewResult, 'failKind' | 'raw' | 'timedOut'>, retryOnPacket: boolean): boolean;
declare const RETRIES_ON_PACKET: Readonly<Record<ReviewerId, boolean>>;

interface TextSecretHit {
    label: string;
}
declare function scanTextForSecrets(text: string, extra?: readonly {
    label: string;
    re: RegExp;
}[]): TextSecretHit | null;
interface SensitivePathHit {
    label: string;
    path: string;
}
interface InlineSecretHit {
    label: string;
    path: string;
}
interface SecretScanResult {
    blocked: boolean;
    inlineSecrets: InlineSecretHit[];
    inlineSecretsOmitted: InlineSecretHit[];
    inlineSecretsAllowlisted: InlineSecretHit[];
    overridden: boolean;
    sensitivePaths: SensitivePathHit[];
    sensitivePathsTracked: SensitivePathHit[];
}
declare function scanDiffForSecrets(files: FileDiff[], opts?: {
    allowSensitive?: boolean;
    allowlistedPaths?: ReadonlySet<string>;
    coveredPaths?: ReadonlySet<string>;
}): SecretScanResult;

declare const CONVENTIONS_IN_TREE_DIR = ".ensemble-conventions";
declare const CONVENTIONS_IN_TREE_FILE = "CONVENTIONS.md";
type RootEntriesAtHead = (worktreeDir: string, headSha: string) => string[] | null;
declare function gitRootEntriesAtHead(worktreeDir: string, headSha: string): string[] | null;
declare function writeExclusive(file: string, body: string, mode?: number): void;
type ConventionsWriteResult = {
    file: string;
    ok: true;
} | {
    ok: false;
    why: string;
};
interface ConventionsWriteSeams {
    rootEntriesAtHead?: RootEntriesAtHead;
    writeExclusive?: typeof writeExclusive;
}
declare function writeConventionsInTree(worktreeDir: string, headSha: string, body: string, seams?: ConventionsWriteSeams): ConventionsWriteResult;

interface WorktreeEvidence {
    baseSha: string | null;
    dir: string;
    headSha: string;
}
interface ReviewEvidence {
    egressDenials: EgressDenial[];
    fallbacks: string[];
    intended: EvidenceMap;
    realized: EvidenceMap;
    sandboxProfiles: SandboxProfileMap;
}
interface ReviewModeOptions {
    adapters?: Record<ReviewerId, ReviewAdapter>;
    agentsMd?: string;
    allowSensitive?: boolean;
    authorSummary?: string;
    base?: string;
    ceilingBytes?: number;
    ciEvidence?: string;
    ciEvidenceUnavailable?: string;
    conventionCapBytes?: number;
    conventionPaths?: string[];
    conventionReader?: ConventionReader | null;
    cwd: string;
    diffMode?: DiffMode;
    diffText?: string;
    directive?: string;
    followUp?: FollowUp;
    intent?: string;
    headShaOverride?: string;
    maxChunks?: number;
    noConventions?: boolean;
    objective?: string;
    onProgress?: (msg: string) => void;
    out: string;
    profile?: ReviewProfile;
    receiptStore?: string;
    repoIdOverride?: string;
    reviewers?: ReviewerId[];
    reviewersFile?: string;
    runId: string;
    sandbox?: string;
    staged?: boolean;
    workingTree?: boolean;
    peerSeats?: readonly EvidenceSeat[];
    peerWeb?: Partial<Record<EvidenceSeat, boolean>>;
    onPacketsReady?: (ready: PacketsReady) => void;
    worktree?: WorktreeEvidence;
}
interface PacketsReady {
    conventionsPath?: string;
    headSha: string;
    skeleton?: string;
    lensHandoff?: {
        diff: string;
        scope: string;
    };
    parts: ReviewPart[];
    pinnedDiff: string;
    prompt: string;
}
interface ReviewModeResult {
    acquired: AcquiredDiff;
    blocked: boolean;
    blockedReason?: string;
    conventionManifest?: ConventionManifest;
    depSurface?: DepSurfaceResult;
    evidence?: ReviewEvidence;
    conventionsPath?: string;
    skeleton?: string;
    lensHandoff?: {
        diff: string;
        scope: string;
    };
    parts?: ReviewPart[];
    pinnedDiff?: string;
    prompt?: string;
    receipt?: DiffReviewReceipt;
    receiptCandidate?: DiffReviewReceipt;
    receiptError?: string;
    receiptPath?: string;
    receiptStore?: string;
    reviews: StoredReview[];
    secretScan: SecretScanResult;
}
interface ReviewPart {
    diff: string;
    index: number;
    label: string;
    prompt: string;
    scope?: string;
}
declare const SKELETON_TRAIL_FILE = "skeleton.md";

declare const CONVENTIONS_INLINE_MAX = 32000;
declare function conventionsPointer(file: string, chars: number, files?: number): string;
declare const DEFAULT_OBJECTIVE = "Adversarial cross-vendor review of a code diff \u2014 find correctness, security, and convention issues a same-vendor author might miss.";
declare function runReviewMode(opts: ReviewModeOptions): Promise<ReviewModeResult>;

interface CiEvidenceLimits {
    maxAnnotationChecks: number;
    maxAnnotationsPerCheck: number;
    maxChars: number;
}
declare const CI_EVIDENCE_LIMITS: CiEvidenceLimits;
declare const CI_EVIDENCE_TRAIL_FILE = "ci-evidence.md";
declare const CI_OUTPUT_PATTERNS: readonly {
    label: string;
    re: RegExp;
}[];
declare const CI_EVIDENCE_BOTH_REASON = "caller supplied both CI evidence and an unavailability reason \u2014 treated as unavailable";
type CiEvidenceResolution = {
    kind: 'none';
} | {
    kind: 'text';
    text: string;
} | {
    kind: 'unavailable';
    reason: string;
};
declare function resolveCiEvidence(evidence?: string, unavailable?: string): CiEvidenceResolution;
interface CiEvidenceInput {
    gh: GhRunner;
    headSha?: string;
    limits?: Partial<CiEvidenceLimits>;
    pr: number;
    repoSlug: string;
}
type CiEvidenceResult = {
    annotations: number;
    checks: number;
    failed: number;
    headSha: string;
    ok: true;
    text: string;
    truncated: boolean;
} | {
    error: string;
    ok: false;
};
declare function fetchCiEvidence(input: CiEvidenceInput): CiEvidenceResult;

declare const EVIDENCE_MANIFEST_SCHEMA_VERSION = 1;
declare const EVIDENCE_MANIFEST_FILE = "evidence-manifest.json";
interface ManifestBlob {
    blobSha: string;
    path: string;
}
interface EvidenceManifest {
    headSha: string;
    intendedEvidence: EvidenceMap;
    readableSurface: ManifestBlob[];
    realizedEvidence: EvidenceMap;
    sandboxProfiles: SandboxProfileMap;
    schemaVersion: number;
    scopeNote: string;
    sinceSha?: string;
}
declare function parseLsTree(text: string): ManifestBlob[];
declare function readReadableSurface(worktree: string, headSha: string, deps: {
    git: GitRun;
}): ManifestBlob[];
declare function buildEvidenceManifest(args: {
    headSha: string;
    intendedEvidence: EvidenceMap;
    readableSurface: ManifestBlob[];
    realizedEvidence: EvidenceMap;
    sandboxProfiles: SandboxProfileMap;
    sinceSha?: string;
}): EvidenceManifest;
declare function writeEvidenceManifest(baseDir: string, runId: string, manifest: EvidenceManifest): boolean;

interface SeatUsage {
    streamTruncated?: true;
    cachedInputTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
    toolCalls?: number;
    turns?: number;
}
declare function parseSeatUsage(stream: string | null | undefined): SeatUsage;
declare const THIN_OUTPUT_TOKENS_PER_KB = 10;
declare const THIN_MIN_PART_BYTES = 50000;
type ReadDepth = 'ok' | 'thin' | 'unmeasured';
declare function readDepthOf(usage: SeatUsage, partBytes: number, worktreeSeat: boolean): ReadDepth;
declare function describeUsage(u: SeatUsage): string;
declare const CONVENTIONS_TOUCH_NEEDLE = ".ensemble-conventions";
interface ConventionsLayout {
    indexEndLine: number;
    spans: readonly {
        endLine: number;
        path: string;
        startLine: number;
    }[];
}
interface ConventionsRead {
    docsRead: string[];
    state: 'read' | 'index-only' | 'unread';
}
declare function conventionsReadOf(stream: string | null | undefined, layout: ConventionsLayout | null, needle?: string): ConventionsRead | undefined;

declare const REPO_LOCATION_ENV: readonly ["GIT_DIR", "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_NAMESPACE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_INDEX_FILE", "GIT_CONFIG", "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_CONFIG_PARAMETERS", "GIT_CEILING_DIRECTORIES", "GIT_REPLACE_REF_BASE"];
declare function scrubRepoEnv(env: Record<string, string | undefined>): Record<string, string | undefined>;

declare const COLD_PEER_ROLE = "You are a cold peer reviewer: ONE single-conversation review pass, done directly by you with Read, Grep, and Glob. Do NOT delegate to subagents or any orchestration tool.";
declare function conventionsStep(file: string): string;
/** The method, with the conventions as step 0 when this run handed them over as a file. */
declare function reviewMethod(conventionsPath?: string): string;
declare const OPERATOR_REVIEW_METHOD = "## How to review (in this order)\n\n1. Walk the diff hunk by hunk. For every touched function, read the WHOLE file it lives in \u2014\n   not its first screen: the mechanism a hunk depends on is often hundreds of lines below the\n   hunk \u2014 then its callers and callees, to judge the change in context, not in isolation.\n   INTENT CONFORMANCE: when the prompt carries a stated-intent section (the PR description, a\n   tracker ticket, a spec excerpt), read it before the diff and keep two lists \u2014 what it PROMISES\n   and what it RULES OUT or says to KEEP. Then check the diff against both: a promised behavior\n   the diff does not deliver, a \"keep X\" the diff changes, an accepted side effect the diff\n   exceeds \u2014 each is a finding that cites the intent line beside the code (a ticket said \"keep\n   the 403 declarations and update their descriptions\"; the diff rewrote one shared description\n   instead, and no seat had read the ticket).\n2. Hunt FUNCTIONAL BUGS first: correctness defects, broken edge cases, regressions of\n   behavior the diff did not intend to change, authorization gaps, contract drift (API\n   shapes, DB writes, event payloads), and state/concurrency hazards.\n   Eight hunts reviews are known to skip \u2014 run each explicitly:\n   - NEW GUARD, EVERY ROUTE: when the diff adds a guard or invariant check, enumerate EVERY\n     code path that reaches the protected operation (grep the entry points, count the call\n     sites) and verify each path passes through it. A guard on two of four routes is a\n     finding, and the call-site enumeration is its proof.\n   - CALLER CENSUS: for every function the diff touches, count its non-test callers. Zero\n     production callers is dead code \u2014 a guard or fix added there protects nothing.\n   - TEST EFFECTIVENESS: for each new behavior, name the test that FAILS if the behavior is\n     reverted. A fixture that never sets the new field makes every assertion on it vacuous\n     (zero-value == zero-value still passes with the feature deleted).\n   - DECLARED-SET COMPLETENESS: when the diff declares an enumerable set (a comment listing\n     the N methods a rule covers, a routing matrix, a doc table), verify every element is\n     handled and tested \u2014 defects hide in the unsampled remainder.\n   - WRAPPER-BOUNDARY TRACE: when the diff changes, configures, or consumes a component that\n     WRAPS a shared-package or third-party primitive, READ the wrapped source and verify the\n     wrapper preserves the contract end to end \u2014 callback arguments it drops, prop-driven\n     events it re-emits as if user-typed, options it swallows. The bug lives ACROSS the\n     boundary: each side looks correct alone (a wrapper dropping its lib's sourceInfo let a\n     display round-trip silently rewrite submitted amounts \u2014 three seats saw the symptom,\n     none crossed the boundary to the mechanism).\n   - SHARED-DEFINITION BLAST RADIUS: when the diff edits a definition other code references BY\n     NAME \u2014 an OpenAPI / JSON-schema component, a shared error message or response description,\n     a shared type or enum, a config key, a message-catalogue entry \u2014 a one-line edit is a\n     many-site change. Enumerate EVERY reference (grep the name, and its $ref / import / key\n     form), then check that the new text or shape HOLDS at each site \u2014 including under each\n     site's own auth or role model. A description that is true for the operations the diff had\n     in mind and false for the admin-key operations that share the same component is a finding,\n     and the reference list is its proof (one shared 404 description, 139 operations, 4 of them\n     admin-key: the reviewers read the one changed line and never asked who else uses it).\n   - UNTESTED NEW BRANCH: list each branch the diff adds that handles a failure or a special\n     case \u2014 an error return, a guard, an early stop, a fallback, a mapping row \u2014 and name the\n     test that EXECUTES it. Report the branches with no such test as ONE finding per package or\n     directory, each branch with its file:line: at most 12 per finding, the riskiest first, then\n     the count of the rest. A test does not execute a branch when it replaces the code that\n     HOLDS the branch with a stand-in, or when the branch is a query and the test runs it on a\n     different database engine than production. Report each gap once: one already reported\n     under TEST EFFECTIVENESS is not repeated here.\n   - STALE STATEMENT SWEEP: when the diff changes a behavior, a name, a status, an error text, a\n     default or a config key, grep the OLD term in this repository's docs, runbooks, test\n     scenarios, example env files, API descriptions, metric descriptions and code comments.\n     Report the statements that are now false as ONE finding per file, each statement with its\n     file:line. Check the statements the diff ADDS the same way: a new comment or doc line that\n     says what OTHER code does \u2014 open that code.\n3. Then the simplify lens: a utility that already exists and was reinvented, a simpler\n   function shape, dead or unreachable branches, scope that silently narrowed or widened.\n4. SELF-CHECK every candidate finding before reporting it: re-read the code at the PR head\n   and ask \"does this actually make sense \u2014 what concrete input or state makes it fail?\"\n   Drop anything you cannot ground at file:line. Downgrade confidence on anything that\n   depends on an assumption you could not verify in the tree. EXCEPTION \u2014 execution-decidable\n   claims: when a finding turns on runtime behavior you cannot run here (would this DDL\n   apply, does this compile, would that test fail), do NOT talk yourself out of it by arguing\n   how the runtime probably behaves. Report it, ground what the reading supports, and name\n   the exact command that would settle it.\n   - CLAIM VS PRACTICE: a finding that leans on something the tree only DESCRIBES \u2014 a comment\n     saying an index is \"pre-created out of band\", a docstring naming a step ops runs first, a\n     paragraph repeated across sibling files \u2014 is grounded only if that practice exists in the\n     repo's operational files: scripts, runbooks, CI/deploy config, Makefile targets. Sibling\n     files repeating a paragraph prove a convention was copied, not that anyone performs it.\n     When the practice is absent, do not build on the claim: the finding is the inconsistency\n     itself \u2014 say which is true, the comment or the deploy path.\n     The PR's OWN text gets the same test: when the PR description, a doc hunk, a comment or a\n     linked ticket names a state, status, flag or enum value (\"a suspended member still gets\n     403\"), grep what actually WRITES that value. A status no code path sets is a promise about\n     nobody; the finding is the gap between the value the text names and the one the code\n     writes (the product's Suspend action wrote \"deactivated\", which the new rule mapped to 404,\n     while the doc promised 403 for \"suspended\").\n   - CI EVIDENCE: when the prompt carries a CI evidence section, read it before judging whether\n     the change builds, migrates, or passes its tests. A WARNING or NOTICE annotation whose text\n     is an error is a DOWNGRADED FAILURE \u2014 a finding candidate: locate the code in the diff that\n     produced it and quote what the machine reported. A green job is not proof of correctness\n     when its own output contradicts it.";
declare const QUALITY_LENS = "Report BUGS and STRUCTURAL quality only: correctness defects, scope-narrowing, simpler function shape, dead branches, and reinvented utilities. A new failure branch that no test runs, and a statement in a doc or comment that the change made false, count as defects here. NEVER report style, naming, formatting, or import-ordering nits \u2014 they are noise on someone else's pull request.";
interface CodeReviewSeatPromptArgs {
    baseSha: string;
    ciEvidence?: string;
    ciEvidenceUnavailable?: string;
    diff: string;
    followUp?: FollowUp;
    headSha: string;
    history?: boolean;
    conventionsPath?: string;
    directive?: string;
    intent?: string;
    scope?: string;
    worktree: string;
}
declare function renderCodeReviewSeatPrompt(args: CodeReviewSeatPromptArgs): string;

declare const CLAUDE_EFFORTS: Set<string>;
declare function isTransientApiErrorReply(raw: string): boolean;
declare function isUsageLimitReply(raw: string): boolean;
declare function isRetryableApiStatus(status: number | null): boolean;
declare const USAGE_LIMIT_FAIL_PREFIX = "operator usage limit reached";
declare function isUsageLimitFailure(failWhy: string | undefined): boolean;
declare const TRANSIENT_RETRY_DELAYS_MS: readonly [15000, 45000];
declare const TRANSIENT_FAST_FAIL_MS = 120000;
declare const CLAUDE_INACTIVITY_TIMEOUT_MS = 600000;
interface StreamResultEvent {
    apiErrorStatus: number | null;
    found: boolean;
    isError: boolean;
    text: string | null;
}
declare function extractStreamResult(stdout: string): StreamResultEvent;

declare const CLAUDE_REVIEW_DENIED_TOOLS: readonly ["Bash", "Agent", "Task", "WebFetch", "WebSearch", "Write", "Edit", "MultiEdit", "NotebookEdit"];
declare const CLAUDE_READ_TOOLS: readonly ["Read", "Grep", "Glob"];
declare function homeReadDenyRules(homeDir: string): string[];

declare const CLAUDE_CAPABILITY_FENCE: SandboxProfileRef;
declare function claudeFenceProfile(web?: boolean): SandboxProfileRef;

interface ClaudeSeatFence {
    homeDir?: string;
    readRoot?: string;
}
declare function buildClaudeReviewArgs(config?: VoiceConfig, fence?: ClaudeSeatFence): string[];
declare function makeNeutralSeatCwd(): string;
type ReviewerExec = typeof runReviewerExec;
interface ClaudeVoiceSeams {
    exec?: ReviewerExec;
    fastFailMs?: number;
    inactivityTimeoutMs?: number;
    retryDelaysMs?: readonly number[];
}
declare function runClaudeReviewVoice(prompt: string, config: VoiceConfig, opts?: RunReviewOpts, seams?: ClaudeVoiceSeams): Promise<VoiceRunResult>;
declare function claudeWorktreePromptSuffix(args: {
    headSha: string;
    history?: boolean;
    worktree: string;
}): string;

declare const ENSEMBLE_CONFIG_PATH: string;
declare function asRecord(v: unknown): Record<string, unknown> | null;
declare function readEnsembleConfig(configPath?: string): Record<string, unknown>;

interface PrPushContext {
    headRefName: string;
    headRepoOwner: string | null;
    isCrossRepository: boolean;
    viewerCanPushBase: boolean;
}
type PushFenceVerdict = {
    allowed: false;
    reason: string;
} | {
    allowed: true;
};
declare function evaluatePushFence(ctx: PrPushContext, prSlug: string): PushFenceVerdict;
declare function parsePushContext(prJson: unknown, viewerCanPushBase: unknown): PrPushContext;

interface FixtureAnchor {
    file: string;
    line: number;
    symbol: string;
}
interface PlantedPositive {
    conventionsAnchor: FixtureAnchor;
    diffSite: FixtureAnchor;
    id: string;
    patternSite: FixtureAnchor;
    why: string;
}
interface NearMiss {
    id: string;
    lookalike: FixtureAnchor;
    site: FixtureAnchor;
    why: string;
}
interface HolisticFixture {
    conventionsDoc: string;
    nearMisses: NearMiss[];
    plantedPositives: PlantedPositive[];
}
declare function loadHolisticFixture(dir: string): HolisticFixture;
declare function verifyFixtureAnchors(dir: string, fixture: HolisticFixture): string[];
interface ScoredFinding {
    file: string;
    line: number | null;
    postable: boolean;
}
interface FixtureScore {
    caught: string[];
    falseFlags: string[];
    missed: string[];
    passed: boolean;
}
declare function scoreHolisticFixture(findings: readonly ScoredFinding[], fixture: HolisticFixture): FixtureScore;

declare const DEFAULT_VOICE_TIMEOUT_MS$1 = 1800000;
type Adapters$1 = Record<VoiceId, (prompt: string, config: VoiceConfig, opts?: {
    evidenceRoot?: string;
    onSpawn?: (kill: () => void) => void;
    timeoutMs?: number;
}) => Promise<VoiceRunResult>>;
interface BrainstormOptions {
    evidenceRoot?: string;
    adapters?: Adapters$1;
    fileContext?: string;
    onProgress?: (msg: string) => void;
    synthesizer?: VoiceId;
    timeoutMs?: number;
    topic: string;
    voiceConfigs?: Record<VoiceId, VoiceConfig>;
    voices?: VoiceId[];
    voicesFile?: string;
}
declare function fallbackSynthesis$1(allIdeas: Idea[]): SynthesisResult;
declare function pickSynthesizer$1(roster: VoiceId[], requested: VoiceId | undefined, generate: VoiceGenerateResult[]): VoiceId | null;
declare function runBrainstormMode(opts: BrainstormOptions): Promise<BrainstormResult>;

declare function resolveClaudeBin(): string;
declare function claudeAdvisorArgs(config?: {
    advisor?: unknown;
    id: string;
}): string[];
declare function claudeAdvisorEnv(config?: {
    advisor?: unknown;
    id: string;
}): Record<string, string>;
declare const CLAUDE_WEB_TOOLS = "WebSearch,WebFetch";
declare const CLAUDE_WEB_MAX_TURNS = 25;
declare const CLAUDE_EVIDENCE_MAX_TURNS = 60;
interface ClaudeVoiceFence {
    homeDir?: string;
    evidenceRoot?: string;
}
declare function buildClaudeEvidenceArgs(prompt: string, config: VoiceConfig | undefined, fence: ClaudeVoiceFence): string[];
declare function buildClaudeVoiceArgs(prompt: string, config?: VoiceConfig): string[];
interface BrainstormClaudeSeams {
    bin?: string;
    exec?: typeof runReviewerExec;
    fastFailMs?: number;
    inactivityTimeoutMs?: number;
    retryDelaysMs?: readonly number[];
}
declare function runClaudeVoice(prompt: string, config: VoiceConfig, opts?: RunReviewOpts, seams?: BrainstormClaudeSeams): Promise<CodexReviewResult>;

declare const FILE_CONTEXT_BUDGET = 24000;
declare function setContextBudget(chars: number): void;
declare function renderGeneratePrompt(topic: string, fileContext?: string): string;
declare function renderCritiquePrompt(topic: string, peerIdeas: Idea[], fileContext?: string): string;
declare function renderSynthesisPrompt(topic: string, allIdeas: Idea[], critiqueResults: VoiceCritiqueResult$1[]): string;

interface ParsedIdeas {
    ideas: RawIdea[];
    parseError?: string;
    summary: string;
}
declare function parseIdeas(raw: string): ParsedIdeas;
interface ParsedCritique {
    critiques: Critique[];
    extensions: RawIdea[];
    parseError?: string;
    summary: string;
}
declare function parseCritique(raw: string): ParsedCritique;
interface ParsedSynthesis {
    parseError?: string;
    ranked: RankedIdea[];
    summary: string;
}
declare function parseSynthesis(raw: string): ParsedSynthesis;

interface VoiceAnswerResult {
    answer: string;
    error?: string;
    keyPoints: string[];
    ok: boolean;
    raw: string | null;
    summary: string;
    tail?: string;
    timedOut?: boolean;
    timedOutReason?: 'absolute' | 'inactivity';
    voiceId: VoiceId;
}
interface AnswerNote {
    assessment: string;
    stance: CritiqueStance;
    target: string;
}
interface VoiceCritiqueResult {
    error?: string;
    notes: AnswerNote[];
    ok: boolean;
    raw: string | null;
    summary: string;
    tail?: string;
    timedOut?: boolean;
    timedOutReason?: 'absolute' | 'inactivity';
    voiceId: VoiceId;
}
interface AgreementPoint {
    lead?: string;
    point: string;
    voices: string[];
}
interface DivergencePoint {
    point: string;
    positions: string[];
}
interface ConsultSynthesis {
    agreements: AgreementPoint[];
    by: VoiceId | null;
    degraded: boolean;
    divergences: DivergencePoint[];
    error?: string;
    ok: boolean;
    raw: string | null;
    recommendation: string;
    summary: string;
}
declare const DEBATE_STANCES: readonly ["hold", "move", "concede"];
type DebateStance = (typeof DEBATE_STANCES)[number];
interface DebateEvidence {
    bearing: string;
    quote: string;
    source: string;
}
interface DebateEntry {
    evidence: DebateEvidence[];
    movedBecause?: string;
    position: string;
    rebuttal: string;
    splitId: string;
    stance: DebateStance;
    wouldChangeMind?: string;
}
interface DebateVoiceRound {
    entries: DebateEntry[];
    error?: string;
    ok: boolean;
    raw: string | null;
    tail?: string;
    timedOut?: boolean;
    timedOutReason?: 'absolute' | 'inactivity';
    voiceId: VoiceId;
}
interface DebateRound {
    round: number;
    splitIds: string[];
    voices: DebateVoiceRound[];
}
declare const RULING_OUTCOMES: readonly ["settled", "converged", "judgement", "unverified"];
type RulingOutcome = (typeof RULING_OUTCOMES)[number];
interface SplitRuling {
    defaultIfUndecided?: string;
    direction: string;
    evidenceCited: string[];
    lead?: string;
    outcome: RulingOutcome;
    splitId: string;
    whatWouldSettle?: string;
    why: string;
}
interface DebateSplit {
    id: string;
    point: string;
    positions: string[];
}
interface DebateJudge {
    effort: string;
    error?: string;
    tail?: string;
    timedOut?: boolean;
    timedOutReason?: 'absolute' | 'inactivity';
    independent: boolean;
    model: string;
    ok: boolean;
    raw: string | null;
    voiceId: VoiceId;
}
interface DebateResult {
    judge: DebateJudge;
    recommendation: string;
    rounds: DebateRound[];
    rulings: SplitRuling[];
    splits: DebateSplit[];
    summary: string;
}
interface ConsultResult {
    answers: VoiceAnswerResult[];
    critique: VoiceCritiqueResult[];
    debate?: DebateResult;
    question: string;
    roster: VoiceId[];
    synthesis: ConsultSynthesis;
}

declare const DEFAULT_VOICE_TIMEOUT_MS = 1800000;
type Adapters = Record<VoiceId, (prompt: string, config: VoiceConfig, opts?: {
    evidenceRoot?: string;
    onSpawn?: (kill: () => void) => void;
    timeoutMs?: number;
}) => Promise<VoiceRunResult>>;
interface DebateOptions {
    judge?: VoiceId;
    judgeConfig?: VoiceConfig;
    rounds: number;
}
declare const DEFAULT_DEBATE_ROUNDS = 2;
declare const MAX_DEBATE_ROUNDS = 4;
interface ConsultOptions {
    evidenceRoot?: string;
    adapters?: Adapters;
    debate?: DebateOptions;
    critique?: boolean;
    fileContext?: string;
    onProgress?: (msg: string) => void;
    question: string;
    synthesizer?: VoiceId;
    timeoutMs?: number;
    voiceConfigs?: Record<VoiceId, VoiceConfig>;
    voices?: VoiceId[];
    voicesFile?: string;
}
declare function fallbackSynthesis(answers: VoiceAnswerResult[]): ConsultSynthesis;
declare function judgeIsIndependent(judgeId: VoiceId, judgeModel: string, participants: readonly VoiceId[], configs: Record<VoiceId, VoiceConfig>): boolean;
declare function pickSynthesizer(roster: VoiceId[], requested: VoiceId | undefined, answers: VoiceAnswerResult[]): VoiceId | null;
declare function runConsultMode(opts: ConsultOptions): Promise<ConsultResult>;

type index_ConsultOptions = ConsultOptions;
declare const index_DEFAULT_DEBATE_ROUNDS: typeof DEFAULT_DEBATE_ROUNDS;
declare const index_DEFAULT_VOICE_TIMEOUT_MS: typeof DEFAULT_VOICE_TIMEOUT_MS;
type index_DebateOptions = DebateOptions;
declare const index_MAX_DEBATE_ROUNDS: typeof MAX_DEBATE_ROUNDS;
declare const index_fallbackSynthesis: typeof fallbackSynthesis;
declare const index_judgeIsIndependent: typeof judgeIsIndependent;
declare const index_pickSynthesizer: typeof pickSynthesizer;
declare const index_runConsultMode: typeof runConsultMode;
declare namespace index {
  export { type index_ConsultOptions as ConsultOptions, index_DEFAULT_DEBATE_ROUNDS as DEFAULT_DEBATE_ROUNDS, index_DEFAULT_VOICE_TIMEOUT_MS as DEFAULT_VOICE_TIMEOUT_MS, type index_DebateOptions as DebateOptions, index_MAX_DEBATE_ROUNDS as MAX_DEBATE_ROUNDS, index_fallbackSynthesis as fallbackSynthesis, index_judgeIsIndependent as judgeIsIndependent, index_pickSynthesizer as pickSynthesizer, index_runConsultMode as runConsultMode };
}

declare const MODES: readonly ["review", "brainstorm", "security", "consult"];
type ModeName = (typeof MODES)[number];
declare const IMPLEMENTED_MODES: readonly ModeName[];
declare const MODE_ALIASES: Record<string, ModeName>;
declare function resolveMode(v: string): string;
declare function isMode(v: string): v is ModeName;
declare function isImplemented(mode: ModeName): boolean;

export { AGENT_INSTRUCTION_NAMES, type AcquireDiffOpts, type AcquiredDiff, type AgreementPoint, type AuthoredText, BASE_TIP_REF, type BrainstormClaudeSeams, type BrainstormOptions, BrainstormResult, type BuildReceiptResult, CI_EVIDENCE_BOTH_REASON, CI_EVIDENCE_LIMITS, CI_EVIDENCE_TRAIL_FILE, CI_OUTPUT_PATTERNS, CLAUDE_CAPABILITY_FENCE, CLAUDE_EFFORTS, CLAUDE_EVIDENCE_MAX_TURNS, CLAUDE_INACTIVITY_TIMEOUT_MS, CLAUDE_READ_TOOLS, CLAUDE_REVIEW_DENIED_TOOLS, CLAUDE_WEB_MAX_TURNS, CLAUDE_WEB_TOOLS, CODEX_INACTIVITY_TIMEOUT_MS, CODEX_RETRY_NOTE_RE, CODEX_SANDBOX_PROFILE, CODEX_STDIN_BANNER, COLD_PEER_ROLE, COMPARE_RANGE_JQ, CONVENTIONS_INLINE_MAX, CONVENTIONS_IN_TREE_DIR, CONVENTIONS_IN_TREE_FILE, CONVENTIONS_IN_TREE_REL, CONVENTIONS_TOUCH_NEEDLE, CORE_WORKTREE_REVIEW_TIMEOUT_MS, type CiEvidenceInput, type CiEvidenceLimits, type CiEvidenceResolution, type CiEvidenceResult, type ClaudeSeatFence, type ClaudeVoiceFence, type ClaudeVoiceSeams, type CodeReviewSeatPromptArgs, type CodexFailKind, type CodexReviewResult, type CodexReviewSeams, type CodexSandboxPaths, type ConsultResult, type ConsultSynthesis, type ConventionCitation, type ConventionFileEntry, type ConventionManifest, type ConventionReader, type ConventionSpan, type ConventionTier, type ConventionsIndex, type ConventionsLayout, type ConventionsRead, type Coverage, type CoverageFileEntry, type CoveragePolicy, Critique, CritiqueStance, DEFAULT_COVERAGE_CEILING, DEFAULT_OBJECTIVE, DEFAULT_POSTURE, DEFAULT_VOICE_TIMEOUT_MS$1 as DEFAULT_VOICE_TIMEOUT_MS, DESCRIPTION_KEY, DIRECTIVE_CLAUSE_BUDGET, type DepManifestHit, type DepSurfaceResult, type DiffMode, type DiffReviewReason, type DiffReviewReceipt, type DiffReviewState, type DivergencePoint, DocRef, ENSEMBLE_CONFIG_PATH, EVIDENCE_CLASSES, EVIDENCE_MANIFEST_FILE, EVIDENCE_MANIFEST_SCHEMA_VERSION, EVIDENCE_SEATS, type EgressDenial, type EgressProxy, type EnsureGrokLoginOpts, type EvidenceClass, type EvidenceGap, type EvidenceManifest, type EvidenceMap, type EvidenceSeat, FILE_CONTEXT_BUDGET, FOLLOW_UP_NO_RECEIPT, type FileDiff, type FileKind, type FindingReach, type FixtureAnchor, type FixtureScore, type FollowUp, GROK_CLI_SANDBOX, GROK_INACTIVITY_TIMEOUT_MS, GROK_LOGIN_EXPIRY_FAIL_PREFIX, GROK_LOGIN_MARGIN_MS, GROK_PACKET_REVIEW_TIMEOUT_MS, GROK_PREFLIGHT_CANCELLED_WHY, GROK_REVIEW_TOOLS, GROK_SANDBOX_PROFILE, GROK_STATUS_API_KEY, GROK_STATUS_AUTHENTICATED_VIA_PREFIX, GROK_STATUS_LOGGED_IN_PREFIX, GROK_STATUS_NOT_AUTHENTICATED, GROK_STREAM_LIMIT, GROK_WEB_TOOL, GROK_WORKTREE_REVIEW_TIMEOUT_MS, type GatherConfig, type GatheredConventions, type GhResult, type GhRunner, type GitRun, type GitRunAsync, GrokLoginExpiryError, type GrokModelsResult, type GrokModelsRun, type GrokModelsRunner, GrokPreflightCancelledError, type GrokStreamSummary, type GrokToolFence, HARNESS_SEATS, HOLISTIC_DEFAULTS, HOLISTIC_MIN_ANCHOR_NONWS, HOLISTIC_SEAT_ID, HOLISTIC_SEVERITY_CAP, type HarnessSeat, type HolisticEntry, type HolisticFixture, type HolisticPlan, type HolisticPolicyDeps, type HolisticPromptArgs, type HolisticProvenance, type HolisticRunner, type HolisticSeatFlags, type HolisticSite, type HolisticSiteRole, IMPLEMENTED_MODES, INTENT_CLAUSE_BUDGET, Idea, type InlineSecretHit, type JudgeSpec, MDNS_RESPONDER_SOCKET, MODES, MODE_ALIASES, type ManifestBlob, type ModeName, type NearMiss, OPERATOR_REVIEW_METHOD, OUTSIDE_FOLLOW_UP_RANGE, type OmitReason, POLICY_VERSIONS, POLICY_VERSION_EVIDENCE, POLICY_VERSION_LEGACY, PR_CONVERSATION_LIMITS, PR_CONVERSATION_SCHEMA_VERSION, PR_CONVERSATION_TEXT_FILE, PR_CONVERSATION_TRAIL_FILE, type PacketsReady, type ParseDiffOptions, type ParsedCritique, type ParsedIdeas, type ParsedSynthesis, type PeerReviewerRecord, type PendingState, type PersistReviewInput, type PlacedFinding, type PlantedPositive, type PolicyHashInputs, type PostingPosture, type PrConversation, type PrConversationInput, type PrConversationItem, type PrConversationKind, type PrConversationLimits, type PrConversationResult, type PrPushContext, type PreflightError, type PreflightErrorKind, type PushFenceVerdict, QUALIFY_PROBE_PORT, QUALITY_LENS, RAISED_CONTRACT, RAISED_QUOTE_MIN, RANGE_RESTRICTION, REACH_SIZES, REACH_TEXT_CAP, REPO_CONVENTIONS_CONFIG, REPO_CONVENTIONS_CONFIG_MAX_BYTES, REPO_LOCATION_ENV, RETRIES_ON_PACKET, REVIEWERS_FILE, REVIEWER_DEFAULTS, REVIEW_ADAPTERS, REVIEW_TIMEOUT_MS, type RaisedContext, type RaisedKind, type RaisedPoint, RankedIdea, RawIdea, type ReachSize, type ReadDepth, type ReceiptCoverage, type ReceiptKey, type RepoConventionsConfig, type RepoLocation, ResolvedVoiceConfig, type RestrictedDiff, type ReviewEvidence, ReviewFinding, type ReviewModeOptions, type ReviewModeResult, ReviewPacket, type ReviewPart, ReviewProfile, type ReviewSummary, ReviewerConfig, type ReviewerExec, type ReviewerExecOpts, type ReviewerExecResult, ReviewerId, type RiskyImportHit, type RunHolisticLensOptions, type RunReviewOpts, SANDBOX_WRITABLE_TMP, SINCE_NEEDS_PR_URL, SKELETON_TRAIL_FILE, STAGE_MARKER, STREAM_CUT_EVENT, STREAM_DELTAS_KEPT_EVENT, STRIPPED_INSTRUCTION_PATHS, SUGGESTION_HARD_CAP, type SandboxProfileMap, type SandboxProfileRef, type ScoredFinding, type SeatCancel, SeatDiagnostics, type SeatTimeoutReason, type SeatUsage, type SecretScanResult, type SensitivePathHit, Severity, type SiteCheck, type SiteReader, type StageCounts, type StageFailure, type StagePlan, type StageResult, type StageSuccess, type StageTarget, type StagedComment, type StagedReviewPayload, type StartEgressProxyOpts, StoredReview, type StreamResultEvent, type SummaryBodyInput, SynthesisResult, THIN_MIN_PART_BYTES, THIN_OUTPUT_TOKENS_PER_KB, TRANSIENT_FAST_FAIL_MS, TRANSIENT_RETRY_DELAYS_MS, TerminalState, type TextSecretHit, UNTRUSTED_INSTRUCTIONS_CLAUSE, USAGE_LIMIT_FAIL_PREFIX, VOICES_FILE, VOICE_ADAPTERS, VOICE_DEFAULTS, type VerifySandboxPaths, type VoiceAnswerResult, VoiceConfig, VoiceCritiqueResult$1 as VoiceCritiqueResult, VoiceGenerateResult, VoiceId, type VoiceRunResult, type VoicesSeatSpec, type Worktree, type WorktreeEvidence, acquireDiff, allowedRootsFromConfig, applyHolisticPolicy, asRecord, assertRosterAdvisors, attemptFailureWhy, baseFetchRefspec, boundedStreamHeadTail, boundedStreamTail, buildClaudeEvidenceArgs, buildClaudeReviewArgs, buildClaudeVoiceArgs, buildCodexReviewArgs, buildCodexWorktreeArgs, buildDiffReceipt, buildEvidenceManifest, buildGrokReviewArgs, buildStagedReviewPayload, canonicalizeDiff, capHolisticSeverity, checkFreshness, classifyFileKind, classifyGitError, classifyPending, claudeAdvisorArgs, claudeAdvisorEnv, claudeFenceProfile, claudeWorktreePromptSuffix, codexRetryNote, codexSandboxSupported, codexStreamFailure, computeCoverage, computePolicyHash, computePolicyHashAt, index as consult, conventionsAwareReader, conventionsFileClause, conventionsIndex, conventionsPointer, conventionsReadOf, conventionsStep, conversationArtifact, conversationClause, coverageCounts, coverageShortfall, defaultCodexSandboxPaths, defaultReceiptStore, defuseUntrusted, describeConversation, describeUsage, diffDigest, directiveClause, directiveShown, effectiveSshFrom, ensureGrokLogin, ensureSandboxProfile, escapesRoot, evaluatePushFence, evidenceShortfall, extractDirRefs, extractGrokText, extractIncludes, extractRefs, extractStreamResult, fallbackSynthesis$1 as fallbackSynthesis, fetchCiEvidence, fetchPrConversation, findQuoteSpan, findQuoteSpans, findingTrailer, followUpClause, followUpGateNote, followUpSentence, formatEvidenceShortfall, fsConventionReader, gatherConventions, gitConventionReader, gitHasCommit, gitRootEntriesAtHead, grokAllowedTools, grokLoginWarningLine, grokToolFence, hasDepSurface, hasGeneratedFirstLine, hasGeneratedHeader, hasRaisedInput, holisticCapWasLifted, homeReadDenyRules, hostDemotionLabel, intentClause, isCommitSha, isConventionsDoc, isDiffReviewed, isEnsembleStagedReview, isEvidenceClass, isEvidenceSeat, isGrokLoginExpiryFailure, isHolisticRecord, isImplemented, isMode, isPolicyVersion, isPreflightError, isRetryableApiStatus, isSettledApiFailure, isStrippedPath, isTestPath, isTransientApiErrorReply, isUnder, isUnsafeReadRoot, isUsageLimitFailure, isUsageLimitReply, joinStreamHeadTail, judgeConfig, keyOf, killTree, linkableUrl, listReviewers, listVoices, loadHolisticFixture, loadHolisticSeat, loadJudge, loadPostingPosture, loadReviewers, loadVoices, loadVoicesSeat, makeEscalatingKill, makeNeutralSeatCwd, makeOwnerOnlyTempDir, materializeWorktree, materializeWorktreeAsync, materializedDiffClause, meetsInlineFloor, memoryConventionReader, missingConfig, omittedLine, packetRetryAfterWorktree, parseConventionCitation, parseCritique, parseDiffFiles, parseGrokStream, parseHolisticSites, parseIdeas, parseJudge, parseLsTree, parsePushContext, parseReach, parseReviewSummaries, parseReviewers, parseSeatAdvisor, parseSeatUsage, parseSynthesis, parseTrailerIds, parseVoices, persistReview, persistedGrokStream, pickSynthesizer$1 as pickSynthesizer, planPlacement, proxyEnv, readCompareRange, readConventionsLayout, readDepthOf, readEnsembleConfig, readOnlyWorktreeClause, readReadableSurface, readReceipt, readReview, readReviewsForRun, reapWorktree, reapWorktreeAsync, receiptIdentityMatches, receiptKeyHash, receiptPath, receiptPolicyVersion, redactUrlCredentials, remoteSlug, renderCodeReviewSeatPrompt, renderCodexSandboxProfile, renderCritiquePrompt, renderGeneratePrompt, renderHolisticPrompt, renderInlineComment, renderSummaryBody, renderSynthesisPrompt, renderVerifySandboxProfile, repoConventionsConfig, repoIdFromSlug, repoTreePath, resolveBase, resolveBin, resolveCiEvidence, resolveClaudeBin, resolveCodexBin, resolveGrokBin, resolveHolisticPlan, resolveHolisticSeat, resolveInRepo, resolveMode, resolvePolicyVersion, resolvePosture, resolveReceipt, resolveRepoId, resolveRepoLocation, resolveRepoLocationAsync, resolveReviewSandbox, resolveReviewer, resolveVoicesSeat, restrictToPrFiles, reviewDir, reviewMethod, rootAllowed, runBrainstormMode, runClaudeReview, runClaudeReviewVoice, runClaudeVoice, runCodexReview, runGrokReview, runHolisticLens, runReviewMode, runReviewerExec, sanitizePathSegment, scanDependencySurface, scanDiffForSecrets, scanTextForSecrets, scoreHolisticFixture, scrubRepoEnv, seatFailureMeta, setContextBudget, sha256Hex, sha7, sinceFlagError, stageReview, startEgressProxy, stripAgentInstructions, stripAgentInstructionsAsync, stripHtmlComments, summarizeCoverage, toCodexResult, trackSeatCancel, transportEnv, validateReceiptShape, verifyFixtureAnchors, verifyRaised, verifySiteAtHead, worktreeFirstLineReader, worktreeReader, wrapWithSandbox, writeCodexSandboxProfile, writeConventionsInTree, writeEvidenceManifest, writeExclusive, writeReceipt, writeTrailFile };
