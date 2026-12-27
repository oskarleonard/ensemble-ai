import fs from 'node:fs';
import path from 'node:path';

import { readReview, reviewDir, writeTrailFile } from '../../core/artifacts';
import type { EgressDenial } from '../../core/egress-proxy';
import { scrubControl } from '../../core/sanitize';
import type { CoreReviewerId, ReviewerConfig, ReviewPacket, StoredReview } from '../../core/types';
import type { ResolvedVoiceConfig } from '../brainstorm/types';

import type { EvidenceClass } from './evidence';
import { EVIDENCE_MANIFEST_FILE } from './evidence-manifest';
import { type ChunkSeatRun, mergeChunkSeatRuns } from './chunk-merge';
import { CHUNKS_TRAIL_FILE, type ChunksTrail, renderCoverageOverview } from './chunks';
import { verdictCounts } from './gate';
import { RANGE_RESTRICTION } from './follow-up';
import { readGatePacket, readGatePacketHeadSha } from './gate-hunks';
import type { PrConversation } from './pr-conversation';
import { readTrailJson } from './trail-io';
import {
  readConventionPathsFromTrail,
  type RegateOptions,
  type RegateResult,
  runRegate,
} from './regate';
import {
  formatEgressDenialCounts,
  type SeatQualification,
  WORKTREE_SUFFIX_HEADER,
  worktreePromptSuffix,
} from './seat-evidence';
import { type ReviewAdapter, RETRIES_ON_PACKET, runCoreSeat } from './seat-run';
import { renderReviewMarkdown, storedToVoiceReview } from './self-contained';

// RESEAT — re-run ONE failed core reviewer seat against a run's own pinned packet, then regate the
// union. regate's sibling, one stage earlier (incident 2026-09-02b: a vendor CLI's self-update broke
// one seat's sandbox twice in a day; every other seat and the gate completed, and the only remedies
// were a two-voice review or re-billing everyone).

export interface SplitPrompt {
  // Recovered from the preamble's `git diff <base>...<head>` line; null when it had none, and on a
  // follow-up run, whose line starts at the earlier head (the pinned gate packet records that one).
  baseSha: string | null;
  hadWorktree: boolean;
  // The pinned packet prompt — byte-identical to what every seat saw, minus the preamble. Meaningful
  // whenever the preamble's boundary is KNOWN: a verified tail, or an unverified one whose header
  // was recovered (`recoveredHeader`). Only when neither holds is it the WHOLE persisted prompt,
  // stale preamble included, and the caller must refuse rather than re-send it.
  packetPrompt: string;
  // The head the preamble was PINNED AT — recovered from its `(detached at <sha>)`. Null in packet
  // mode and on a tail whose header this engine could not read at all. It is the only surviving
  // record of which commit the persisted prompt described, and the reseat gate refuses when it
  // disagrees with the pinned gate packet's head — for a RECOVERED header exactly as for a verified
  // one.
  preambleHeadSha: string | null;
  // The preamble's three fields, read back from a tail this engine could NOT re-render
  // byte-for-byte (so it is only ever set together with `unverifiedTail`). Present ⇔ the header was
  // found AND its fields parsed ⇒ the packet boundary is known, and `runReseat` re-renders the
  // preamble from THIS engine. Absent on an unverified tail ⇒ nothing was recovered and the reseat
  // is refused.
  recoveredHeader?: { baseSha: string | null; headSha: string; worktree: string };
  // true ⇔ a preamble is present (the prompt does not end in a newline) but THIS version cannot
  // re-render it byte-for-byte. Ordinary VERSION SKEW, not corruption — fatal only when
  // `recoveredHeader` is absent too (see `checkReseat`).
  unverifiedTail: boolean;
}

// PURE. The persisted `prompt.<seat>.md` is the packet prompt PLUS, in worktree mode, a preamble
// naming the (long reaped) worktree dir. Recover the packet prompt by PROVING the tail is a
// preamble this engine emitted, never by trusting the header text alone.
//
// The header line is CONTRIBUTOR-CONTROLLED (incident 2026-09-02b review): the persisted prompt
// embeds every packet section body raw — the PR description among them — so a PR body can contain
// `\n\n## Whole-project evidence …` plus a `git diff <base>...<head>` line of its own. Splitting at
// the FIRST occurrence then truncated the "byte-identical" pinned prompt (the diff and the findings
// contract were cut away) and re-issued the preamble with an attacker-chosen base SHA. Two things
// close it: the preamble is always appended LAST (so the cut is made at the LAST header, never the
// first), and a packet prompt always ends with a newline (so a body that merely QUOTES the header is
// packet-mode, returned unchanged) — and from the candidate tail we recover its three fields and
// re-render `worktreePromptSuffix` from them to prove the bytes.
//
// The rebuild proof answers "is this tail really a preamble THIS engine appended?", and a failed
// proof has exactly one ordinary cause: the suffix text was edited after the run was persisted (a
// merged PR reworded the untrusted-instruction clause and stranded every prior run). That is
// VERSION SKEW, not a hostile tail: the preamble is engine boilerplate, `runReseat` already
// re-renders it from the current engine with the NEW worktree, and the only thing the retry re-sends
// verbatim is the PACKET before the header. So a tail that fails the proof but whose header and
// three fields DO parse is split at the header all the same, flagged `unverifiedTail` and handed
// back with its `recoveredHeader` — the packet stays pinned, the boilerplate is rebuilt. Only a tail
// whose header cannot be found, or whose fields cannot be read, leaves the boundary unknown; that
// one is still refused, because guessing where the packet ends is how the truncation above happened.
export function splitWorktreePrompt(prompt: string): SplitPrompt {
  const asPacket: SplitPrompt = {
    baseSha: null,
    hadWorktree: false,
    packetPrompt: prompt,
    preambleHeadSha: null,
    unverifiedTail: false,
  };
  // STRUCTURAL LOCK, read BEFORE the proof: `renderReviewPrompt` always ends its output with a
  // newline (`${head}\n\n${body}\n\n${ask}\n`), `worktreePromptSuffix` ends with '.', and
  // `persistReview` writes the prompt raw. So a persisted prompt that ends in a newline is a packet
  // prompt — whatever header text it quotes is BODY — and one that does not is a prompt some engine
  // version appended a preamble to.
  //
  // BOTH HALVES ARE PINNED BY TESTS, not by this comment: reseat.test.ts, describe 'the
  // trailing-newline lock the split classifies on' — 'renderReviewPrompt always ends with a newline,
  // in BOTH profiles' and 'worktreePromptSuffix never ends with a newline, with or without a base
  // range'. An edit to either renderer that breaks the lock fails THERE, at its cause, instead of
  // surfacing here as a mis-split.
  if (prompt.endsWith('\n')) return asPacket;
  // A preamble IS present (no packet prompt ends without a newline). From here the honest answers
  // are "split it" (verified, or recovered from a skewed render) and "I cannot read this" — never
  // "keep it as body": that would re-send the stale preamble to the retried seat (two preambles, one
  // naming a reaped dir), and would silently drop the downgrade record and the recovered base with
  // it. THIS is the second answer, the one where the boundary itself is unknown.
  const unverified: SplitPrompt = {
    baseSha: null,
    hadWorktree: true,
    packetPrompt: prompt,
    preambleHeadSha: null,
    unverifiedTail: true,
  };
  const idx = prompt.lastIndexOf(`\n\n${WORKTREE_SUFFIX_HEADER}`);
  // The header itself is part of the versioned text. Unlike a failed byte proof below, a header we
  // cannot even FIND leaves nothing to cut at — the packet could end anywhere in those bytes — so
  // this stays a refusal, and so does a header whose fields will not parse.
  if (idx === -1) return unverified;
  const tail = prompt.slice(idx);
  const named = tail.match(/checked out READ-ONLY at (.+?) \(detached at ([^)\n]+)\)/);
  // Bounded to the header's own neighbourhood (a genuine tail has this line at offset 101) so this
  // header being FOUND is not, by itself, enough to trust what follows it: `idx` only proves the
  // bytes at `idx` match today's header text — nothing stops the packet BODY from quoting that same
  // text, and if `WORKTREE_SUFFIX_HEADER` is ever reworded, an older persisted prompt's genuine
  // preamble carries the OLD wording and never competes for `lastIndexOf`, leaving a body-quoted
  // header as the only match there is. Unbounded, the search below it would read fields off
  // whatever sits nearest — the body's own words, or a genuine (now-orphaned) preamble further down
  // — and recover a split at that body-quoted header, silently dropping every genuine byte between
  // it and the truth. A version-tolerant bound, not a byte-exact anchor, because the offset is free
  // to drift release to release without this needing to move in lockstep.
  if (!named || named.index === undefined || named.index > 200) return unverified;
  const base = tail.match(/git diff ([0-9a-f]{7,40})\.\.\.[0-9a-f]{7,40}(.*)/);
  const sinceSha = base && base[2] === RANGE_RESTRICTION ? base[1] : undefined;
  const baseSha = base && !sinceSha ? base[1] : null;
  const rebuilt = worktreePromptSuffix({ baseSha, headSha: named[2], ...(sinceSha ? { sinceSha } : {}), worktree: named[1] });
  // Byte-level proof: every other character of the preamble (the read-only clause, the untrusted-
  // instruction clause, the anchor line) has to be there, in order, at the very end. Failing it no
  // longer strands the run — it downgrades this split to a RECOVERED one (the header parsed, so the
  // boundary is known) and the caller re-renders the boilerplate instead of re-sending it.
  const verified = prompt.endsWith(rebuilt);
  return {
    baseSha,
    hadWorktree: true,
    // ONE boundary for both paths, so a recovered split's packet is byte-identical to the verified
    // one's: the header is where the preamble starts. On a verified tail `idx` IS
    // `prompt.length - rebuilt.length` — the rebuild opens with `\n\n` + the header, and nothing
    // after that opening re-quotes the header — so this cut is the one the proof used to make.
    packetPrompt: prompt.slice(0, idx),
    preambleHeadSha: named[2],
    // Only on the unverified path, and only ever here: it is what tells `checkReseat` this tail is
    // version skew (allow, re-render) rather than an unreadable one (refuse).
    ...(verified ? {} : { recoveredHeader: { baseSha, headSha: named[2], worktree: named[1] } }),
    unverifiedTail: !verified,
  };
}

export interface SeatArtifacts {
  packet: ReviewPacket;
  // The seat's PART artifacts when the run reviewed the change in parts (chunks.ts): each part's
  // own pinned packet + prompt, under `.c<k>`. A multi-part seat is retried PART BY PART and
  // re-merged — retrying only `packet.<seat>.json` (part 1's) would rewrite the merged review of
  // record with one part's review and silently drop the rest.
  parts?: SeatPartArtifacts[];
  prompt: string;
  stored: StoredReview;
}

export interface SeatPartArtifacts {
  index: number;
  label: string;
  packet: ReviewPacket;
  prompt: string;
}

// Is this parsed JSON actually a packet? `JSON.parse` succeeding proves only that the bytes were
// JSON — `null`, `{}` and `[]` all parse. The two fields the retry path DEREFERENCES are checked:
// `complete` (it decides the no-output short-circuit runCoreSeat applies) and `sections` (the gate
// and the receipt read it as a list of section records).
function isReviewPacketShape(v: unknown): v is ReviewPacket {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  if (typeof p.complete !== 'boolean' || !Array.isArray(p.sections)) return false;
  return (p.sections as unknown[]).every((s) => typeof s === 'object' && s !== null);
}

// The three artifacts persistReview wrote for this seat. Any one missing ⇒ a named error — the
// trail is the contract, and a partial trail is not something to guess around. Neither is a partial
// ARTIFACT: this runs inside the no-billing preflight (`checkReseat`), so a packet that parses but
// is not a packet has to be refused HERE (exit 3, nothing billed) rather than blowing up after the
// seat spawn, where the CLI can only report "failed after the seat spawn" — the opposite of the
// truth about what the operator was charged for. The stored review is shape-guarded by `readReview`.
export function readSeatArtifacts(
  baseDir: string,
  runId: string,
  seat: CoreReviewerId
): SeatArtifacts | { error: string } {
  const dir = reviewDir(baseDir, runId);
  const stored = readReview(baseDir, runId, seat);
  if (!stored) return { error: `run ${runId} has no review.${seat}.json under ${baseDir}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(dir, `packet.${seat}.json`), 'utf8'));
  } catch {
    return { error: `run ${runId} has no readable packet.${seat}.json` };
  }
  if (!isReviewPacketShape(parsed)) {
    return { error: `run ${runId} has an unreadable packet.${seat}.json (unexpected shape)` };
  }
  const packet = parsed;
  let prompt: string;
  try {
    prompt = fs.readFileSync(path.join(dir, `prompt.${seat}.md`), 'utf8');
  } catch {
    return { error: `run ${runId} has no readable prompt.${seat}.md` };
  }
  // A run in PARTS recorded them in chunks.json; every part's packet + prompt must be on disk, or
  // the retry cannot re-send what the dead attempt saw.
  const trail = readTrailJson<ChunksTrail>(baseDir, runId, CHUNKS_TRAIL_FILE);
  if (trail && Array.isArray(trail.chunks) && trail.chunks.length > 1) {
    const parts: SeatPartArtifacts[] = [];
    for (const c of trail.chunks) {
      let partPacket: unknown;
      try {
        partPacket = JSON.parse(fs.readFileSync(path.join(dir, `packet.${seat}.c${c.index}.json`), 'utf8'));
      } catch {
        return { error: `run ${runId} reviewed in ${trail.chunks.length} parts but has no readable packet.${seat}.c${c.index}.json` };
      }
      if (!isReviewPacketShape(partPacket)) {
        return { error: `run ${runId} has an unreadable packet.${seat}.c${c.index}.json (unexpected shape)` };
      }
      let partPrompt: string;
      try {
        partPrompt = fs.readFileSync(path.join(dir, `prompt.${seat}.c${c.index}.md`), 'utf8');
      } catch {
        return { error: `run ${runId} reviewed in ${trail.chunks.length} parts but has no readable prompt.${seat}.c${c.index}.md` };
      }
      parts.push({ index: c.index, label: c.label, packet: partPacket, prompt: partPrompt });
    }
    return { packet, parts, prompt, stored };
  }
  return { packet, prompt, stored };
}

// What a passed preflight hands back: the seat's artifacts, the head everything is pinned at, and
// the split of the persisted prompt. Exported so the CLI can preflight ONCE and then reuse the very
// bytes it refused on (the recovered base range among them) instead of re-reading the trail.
export interface ReseatReady {
  art: SeatArtifacts;
  headSha: string;
  // Each part's prompt split, in part order, when the seat's artifacts are in parts.
  partSplits?: SplitPrompt[];
  // The follow-up run's earlier head, from the pinned gate packet: the diff in every pinned prompt
  // starts there, so the re-rendered preamble must name it and never the PR base.
  sinceSha?: string;
  split: SplitPrompt;
}

export type ReseatGate = ReseatReady | { refusal: string };

// The pre-spawn refusals, in the order that costs least. The pinned packet grounds everything; a
// mis-materialized tree is refused before a single artifact is read (a wrong tree costs nothing);
// then the seat's own artifacts (shape-validated, and a packet with no usable diff is not something
// a retry can heal); then a persisted prompt whose preamble this engine cannot even find the header
// of, or that was pinned at another head; then a seat that is not actually dead.
//
// FAIL CLOSED on a mis-materialized worktree: the packet is the pinned description of ONE head, so a
// tree checked out at another commit would ground the seat's file:line citations against code the
// packet does not describe, and the gate would then verify them against the wrong text.
export function checkReseat(
  baseDir: string,
  runId: string,
  seat: CoreReviewerId,
  worktreeHeadSha?: string
): ReseatGate {
  const headSha = readGatePacketHeadSha(baseDir, runId);
  if (!headSha) {
    return {
      refusal: `run ${runId} has no usable packet.gate.json under ${baseDir} — nothing to ground a reseat against (was this run made by \`review --out\`?)`,
    };
  }
  if (worktreeHeadSha && worktreeHeadSha !== headSha) {
    return {
      refusal: `worktree is at ${worktreeHeadSha.slice(0, 12)} but run ${runId}'s pinned packet is at ${headSha.slice(0, 12)} — refusing to ground a retry on a different head`,
    };
  }
  const art = readSeatArtifacts(baseDir, runId, seat);
  if ('error' in art) return { refusal: art.error };
  // An INCOMPLETE packet is not a seat failure a retry can heal: `runCoreSeat` short-circuits on
  // `packetComplete === false` and persists a "did not review" stub WITHOUT spawning anything. The
  // retry would therefore rewrite this seat's artifacts, report a failure, and read to an operator
  // exactly like a paid attempt that failed again — while there was never a diff for any seat to
  // review. The defect is upstream in the diff assembly, and the remedy is a fresh review.
  if (!art.packet.complete) {
    return {
      refusal: `run ${runId}'s pinned packet was incomplete (no usable diff) — nothing a retry could review; re-run the review`,
    };
  }
  // A pinned prompt whose preamble this version cannot re-render byte-for-byte is NOT by itself a
  // reason to refuse: the preamble is engine boilerplate that `runReseat` re-renders from the
  // current engine anyway, so an unverified tail whose header WAS recovered costs the retry nothing
  // — the packet before that header is what stays pinned. What is still fatal is a tail whose
  // boundary is unknown (no header, or fields that will not parse): there is no honest way to say
  // where the packet ends, and a wrong cut re-sends a truncated pinned prompt.
  const split = splitWorktreePrompt(art.prompt);
  if (split.unverifiedTail && !split.recoveredHeader) {
    return {
      refusal: `seat ${seat}'s persisted prompt carries a worktree preamble whose header this engine cannot read (the header line, or the fields under it) — refusing to guess where the packet ends; re-run the review instead`,
    };
  }
  // The persisted prompt and the pinned gate packet are two records of ONE head. A preamble naming a
  // different commit — verified, or RECOVERED from a skewed render — means the trail was assembled
  // across heads, so `packetPrompt`, which this retry re-sends as "byte-identical to what every seat
  // saw", describes code the gate packet does not. Same fail-closed rule as the mis-materialized
  // worktree above, and it costs nothing: the seat has not been spawned.
  //
  // A PACKET-MODE prompt is NOT an unguarded hole in this check (raised in the incident 2026-09-02b
  // round-2 review, and dismissed): a packet-mode prompt carries no head, the run's pinned
  // `packet.gate.json` IS the head, both artifacts are written by the same `--run-id` run, and
  // `clearReusedRunTrail` prevents stale mixes.
  if (split.preambleHeadSha && split.preambleHeadSha !== headSha) {
    return {
      refusal: `seat ${seat}'s persisted prompt was pinned at ${split.preambleHeadSha.slice(0, 12)} but the run's gate packet is at ${headSha.slice(0, 12)} — refusing to retry across heads`,
    };
  }
  if (art.stored.terminalState === 'reviewed') {
    return {
      refusal: `seat ${seat} completed in run ${runId} — nothing to retry (re-running a healthy seat is a new review)`,
    };
  }
  // The same two prompt checks for every PART's prompt: a part whose packet boundary cannot be
  // found, or that was pinned at another head, refuses the whole retry before anything is billed.
  let partSplits: SplitPrompt[] | undefined;
  if (art.parts) {
    partSplits = [];
    for (const part of art.parts) {
      const ps = splitWorktreePrompt(part.prompt);
      if (ps.unverifiedTail && !ps.recoveredHeader) {
        return {
          refusal: `seat ${seat}'s persisted prompt for part ${part.index} carries a worktree preamble whose header this engine cannot read — refusing to guess where the packet ends; re-run the review instead`,
        };
      }
      if (ps.preambleHeadSha && ps.preambleHeadSha !== headSha) {
        return {
          refusal: `seat ${seat}'s persisted prompt for part ${part.index} was pinned at ${ps.preambleHeadSha.slice(0, 12)} but the run's gate packet is at ${headSha.slice(0, 12)} — refusing to retry across heads`,
        };
      }
      if (!part.packet.complete) {
        return {
          refusal: `run ${runId}'s pinned packet for part ${part.index} was incomplete (no usable diff) — nothing a retry could review; re-run the review`,
        };
      }
      partSplits.push(ps);
    }
  }
  const packet = readGatePacket(baseDir, runId, headSha);
  const sinceSha = packet.ok ? packet.sinceSha : undefined;
  return { art, headSha, ...(partSplits ? { partSplits } : {}), ...(sinceSha ? { sinceSha } : {}), split };
}

// Why this run may NOT be reseated, in the exact words the caller should print — or null when it may.
// The CLI preflights through this and `runReseat` throws through it, so the two can never drift and
// the CLI can refuse (exit 3) BEFORE it bills a seat spawn.
export function reseatRefusal(
  baseDir: string,
  runId: string,
  seat: CoreReviewerId,
  worktreeHeadSha?: string
): string | null {
  const pre = checkReseat(baseDir, runId, seat, worktreeHeadSha);
  return 'refusal' in pre ? pre.refusal : null;
}

export interface ReseatOptions {
  adapter: ReviewAdapter;
  baseDir: string;
  conventionPaths?: string[];
  // The PR's own title + body, re-fetched by the CLI (the trail does not pin it): the regate over the
  // union judges with the same stated intent the review's gate had — directive parity, as `regate`
  // has it. Absent ⇒ the pre-parity regate.
  directive?: string;
  // The PR's discussion, fetched again beside it — `regate`'s input, for the same reason.
  conversation?: PrConversation;
  gateConfig: ResolvedVoiceConfig;
  // Injected for tests — the gate seat spawn runRegate uses.
  gateRun?: RegateOptions['run'];
  log?: (m: string) => void;
  // The opt-in PREMISE PASS (--premise) — forwarded to the regate over the union so healing a
  // failed seat on a --premise run keeps the advisory `simplify` behavior (codex#f1 · claude#f1).
  premise?: boolean;
  // This seat's sandbox qualification for the NEW worktree. Absent ⇒ packet-mode run.
  qualification?: SeatQualification;
  // Injected for tests — the regate over the union. The default is the real one.
  regate?: typeof runRegate;
  reviewer: ReviewerConfig;
  runId: string;
  seat: CoreReviewerId;
  // The PR head re-materialized by the CLI (openWorktree). Absent ⇒ the seat runs on the packet.
  worktree?: { baseSha: string | null; dir: string; headSha: string };
  // Why there is no `worktree` even though the caller ASKED for one (a `--repo` whose
  // materialization failed preflight). A lost worktree and a retry that never wanted one both arrive
  // here as "no worktree", and only the caller can tell them apart — so it says which, and this
  // becomes the run's `fallbackReason`: the result, one log line, and the durable `reseats[]` entry.
  worktreeUnavailable?: string;
}

export interface ReseatResult {
  // Connections this attempt's egress proxy REFUSED. LOUD by contract, exactly as in a full run: a
  // reseat that reached for a host outside its vendor allowlist must not be quieter than the fan-out
  // that produced the dead seat in the first place.
  egressDenials: readonly EgressDenial[];
  // true ⇔ the dead attempt reviewed IN-PROJECT and this retry read only the packet. A weaker run
  // than the one it replaces — said aloud by the module's log, stamped into the `reseats[]` entry,
  // and carried here for a caller that decides what to heal next.
  evidenceDowngraded: boolean;
  // Why the seat did not get the worktree it was asked for (unqualified sandbox, or a wrapper that
  // provably broke). Null when nothing degraded. Also stamped into the `reseats[]` trail entry.
  fallbackReason: string | null;
  // Null when the seat failed again (the gate is NOT re-run over an unchanged voice set).
  gate: RegateResult | null;
  // true ⇔ the seat reviewed AND the regate produced a usable envelope.
  ok: boolean;
  realized: EvidenceClass;
  review: StoredReview;
  // Did the `reseats[]` provenance stamp actually reach claude-synthesis.json? The trail write is
  // best-effort (it must not abort a retry whose seat spawn is already paid for), but its failure
  // is NOT a detail to swallow: it is the only durable record that this run was retried at all, so
  // a caller that healed a run has to be able to say the trail does not know it.
  stampWritten: boolean;
}

const RESEAT_LOCK_FILE = 'reseat.lock';
// A lock older than this belongs to a process that is not coming back (nothing releases it on a
// SIGKILL). Generous next to a real reseat — one seat spawn plus a gate — because replacing a lock
// a LIVE run still holds is the failure that costs a trail, and waiting is the cheap mistake.
const RESEAT_LOCK_STALE_MS = 2 * 60 * 60 * 1000;

// A live lock is a PRE-SPAWN refusal like every other one — nothing was billed — but it is the only
// one that cannot be reported by `reseatRefusal`: checking a lock before taking it is the race the
// lock exists to close, so it can only be raised at the moment of the claim, from inside `runReseat`.
// Typed so the CLI can still exit 3 on it instead of reporting a failure "after the seat spawn".
export class ReseatLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReseatLockedError';
  }
}

// Who holds the lock, and since when. The mtime is the age AUTHORITY (it is set by the create, and
// a crashed holder cannot forge it); the recorded ISO time is what the refusal quotes, so an
// operator sees the wall-clock instant rather than a file stat.
function readReseatLock(p: string): { since: string; startedMs: number } | null {
  let startedMs: number;
  let since: string;
  try {
    const st = fs.statSync(p);
    startedMs = st.mtimeMs;
    since = new Date(st.mtimeMs).toISOString();
  } catch {
    return null; // the holder released it between our failed create and this stat
  }
  try {
    const held = JSON.parse(fs.readFileSync(p, 'utf8')) as { at?: unknown };
    if (typeof held.at === 'string') since = held.at;
  } catch {
    // Contents are advisory — a truncated or hand-edited lock still LOCKS.
  }
  return { since, startedMs };
}

// Serialize the reseats of ONE run. Every step below this line is a read-modify-write over the same
// trail — `reseats[]`, egress-denials.json, the seat's own artifacts, the evidence manifest — so two
// concurrent retries interleave into last-writer-wins: one operator's attempt disappears from a
// trail that still billed a seat spawn for it. O_EXCL is the whole mechanism: the create either wins
// or it does not, with no window between the check and the claim.
export function acquireReseatLock(baseDir: string, runId: string): () => void {
  const p = path.join(reviewDir(baseDir, runId), RESEAT_LOCK_FILE);
  const held = (): string =>
    `another reseat is already running on run ${runId} (lock ${RESEAT_LOCK_FILE}, since ${
      readReseatLock(p)?.since ?? 'unknown'
    })`;
  const claim = (): number | null => {
    try {
      return fs.openSync(p, 'wx');
    } catch {
      return null;
    }
  };
  let fd = claim();
  if (fd === null) {
    const prior = readReseatLock(p);
    if (prior && Date.now() - prior.startedMs <= RESEAT_LOCK_STALE_MS) throw new ReseatLockedError(held());
    // Stale, or it vanished while we looked. A run that can NEVER be healed again is a worse
    // failure than the narrow race this leaves, so the leftover is replaced rather than obeyed.
    try {
      fs.rmSync(p, { force: true });
    } catch {
      // …and if even that fails, the second claim below reports the lock as still held.
    }
    fd = claim();
    if (fd === null) throw new ReseatLockedError(held());
  }
  try {
    fs.writeFileSync(fd, JSON.stringify({ at: new Date().toISOString(), pid: process.pid }));
  } finally {
    fs.closeSync(fd);
  }
  return () => {
    try {
      fs.rmSync(p, { force: true });
    } catch {
      // Best-effort: a lock we cannot delete goes stale on its own in RESEAT_LOCK_STALE_MS.
    }
  };
}

// Merge a record into claude-synthesis.json — never clobber (regate's own fold does the same).
// Returns whether the merge actually landed: this is how the `reseats[]` provenance stamp gets
// written, and a swallowed failure would leave a healed run whose trail says the seat simply
// reviewed — with no record that a retry (and a second seat spawn) ever happened. Still best-effort
// by contract, so it reports rather than throws: the seat is already paid for either way.
export function foldSynthesis(
  baseDir: string,
  runId: string,
  patch: (existing: Record<string, unknown>) => Record<string, unknown>,
  log: (m: string) => void
): boolean {
  try {
    const p = path.join(reviewDir(baseDir, runId), 'claude-synthesis.json');
    const existing = fs.existsSync(p)
      ? (JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, unknown>)
      : {};
    writeTrailFile(baseDir, runId, 'claude-synthesis.json', JSON.stringify(patch(existing), null, 2));
    return true;
  } catch (e) {
    log(`reseat: claude-synthesis.json could not be updated (${(e as Error).message})`);
    return false;
  }
}

// Merge this attempt's refused connections into the run's own egress-denials.json. A reseat is an
// EXTRA seat spawn against a trail that may ALREADY carry denials from the original fan-out, so the
// file is appended to, never replaced — dropping an earlier seat's denial would launder the fence.
function appendEgressDenials(
  baseDir: string,
  runId: string,
  denials: readonly EgressDenial[],
  log: (m: string) => void
): void {
  if (denials.length === 0) return;
  try {
    // Inside the try with the write: this whole record is best-effort, and a throw while merely
    // FORMATTING the rollup must not abort a reseat whose seat spawn is already paid for.
    log(`reseat: ⚠ egress fence: ${formatEgressDenialCounts(denials)}`);
    const p = path.join(reviewDir(baseDir, runId), 'egress-denials.json');
    const prior = fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, 'utf8')) as unknown) : [];
    // A file that parses to something that is NOT an array is not this module's to reinterpret:
    // treating it as an empty list and writing over it destroys whatever record it held — the
    // fence's own artifact, overwritten by the thing that was supposed to append to it. Leave the
    // bytes alone and say so; this attempt's denials still ride out on the result (and were just
    // logged above), so nothing about the fence goes quiet.
    if (!Array.isArray(prior)) {
      log(
        "reseat: egress-denials.json is not an array — leaving it untouched; this retry's denials are in the result only"
      );
      return;
    }
    const merged = [...(prior as EgressDenial[]), ...denials];
    writeTrailFile(baseDir, runId, 'egress-denials.json', JSON.stringify(merged, null, 2));
  } catch (e) {
    // Best-effort like every trail write — the denial also rides out on the ReseatResult.
    log(`reseat: egress-denials.json could not be recorded (${(e as Error).message})`);
  }
}

export async function runReseat(opts: ReseatOptions): Promise<ReseatResult> {
  // Every pre-spawn refusal, in the CLI's own words (reseatRefusal) — nothing is billed past here,
  // and a refusal leaves no lock behind for the next operator to trip over.
  const pre = checkReseat(opts.baseDir, opts.runId, opts.seat, opts.worktree?.headSha);
  if ('refusal' in pre) throw new Error(pre.refusal);
  const release = acquireReseatLock(opts.baseDir, opts.runId);
  try {
    return await reseatUnderLock(opts, pre);
  } finally {
    release();
  }
}

async function reseatUnderLock(opts: ReseatOptions, pre: ReseatReady): Promise<ReseatResult> {
  const log = opts.log ?? (() => {});
  const { baseDir, runId, seat } = opts;
  const { art, headSha, split } = pre;
  const since = pre.sinceSha ? { sinceSha: pre.sinceSha } : {};
  const wt = opts.worktree;
  const qualified = Boolean(wt && opts.qualification?.qualified);
  const worktreePrompt =
    wt && qualified
      ? split.packetPrompt +
        worktreePromptSuffix({
          baseSha: wt.baseSha ?? split.baseSha,
          headSha: wt.headSha,
          ...since,
          worktree: wt.dir,
        })
      : undefined;
  log(
    `reseat: re-running ${seat} on run ${runId} · head ${headSha.slice(0, 12)} · ${
      worktreePrompt ? 'worktree evidence' : 'packet evidence'
    } · previously ${art.stored.terminalState}`
  );
  // The persisted preamble did not rebuild byte-for-byte, but its header parsed — so the packet
  // boundary above is the real one and the preamble this seat gets was rendered just now, by THIS
  // engine, for the NEW worktree. Nothing about the retry is weaker; the operator is told anyway,
  // because "the run was written by another version" is the fact that explains any wording
  // difference between this seat's prompt and the one on disk. Scrubbed like every other line this
  // module prints, so the habit has no exception for someone to later fill with recovered text.
  // Gated on `worktreePrompt` too: a packet-mode retry (no `--repo`, or an unqualified seat) sends
  // this seat no preamble at all, so there is nothing that was re-rendered — without this gate the
  // stamp and the log line would claim a rewrite that never happened.
  const preambleRerendered = Boolean(worktreePrompt && split.unverifiedTail && split.recoveredHeader);
  if (preambleRerendered) {
    log(
      scrubControl(
        `reseat: seat ${seat}: the persisted preamble was written by another engine version — re-rendered with this one; the packet is unchanged`
      )
    );
  }

  // ONE part (the common case), or EVERY part of a seat that reviewed the change in parts: the
  // parts run one after another exactly as the fan-out ran them, each against its own pinned
  // packet, and merge into the review of record under chunk-merge's rules. Re-running only part 1
  // would rewrite the merged review with a fraction of the change and call it healed.
  const runOnePart = (
    packet: ReviewPacket,
    packetPrompt: string,
    partWorktreePrompt: string | undefined,
    artifactSuffix?: string
  ) =>
    runCoreSeat({
      adapter: opts.adapter,
      ...(artifactSuffix ? { artifactSuffix } : {}),
      log,
      out: baseDir,
      packet,
      packetComplete: packet.complete,
      packetPrompt,
      qualification: opts.qualification,
      retryOnPacket: RETRIES_ON_PACKET[seat],
      reviewer: opts.reviewer,
      runId,
      // The worktree rides through even when the seat does NOT qualify: runCoreSeat's packet branch
      // is what turns "asked for a worktree, could not have one" into the loud `fallbackReason` a
      // full run records. Without `worktreePrompt` it stays a packet run — the seat is never told
      // about a tree it did not get.
      ...(wt ? { worktree: wt.dir } : {}),
      ...(partWorktreePrompt ? { worktreePrompt: partWorktreePrompt } : {}),
    });
  let seatRun: Awaited<ReturnType<typeof runCoreSeat>>;
  // The parts the retry actually ran (the rest were reused from disk) — for the trail record.
  const partsRerun = new Set<number>();
  if (art.parts && pre.partSplits) {
    const n = art.parts.length;
    const runs: ChunkSeatRun[] = [];
    // A part that completed in the dead attempt is REUSED, not re-billed: its own review is on
    // disk under `.c<k>`, and its evidence class is the one the run's manifest recorded for this
    // seat (the parts of one seat ran under one qualification).
    const manifestRealized = ((): EvidenceClass => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(reviewDir(baseDir, runId), EVIDENCE_MANIFEST_FILE), 'utf8')) as {
          realizedEvidence?: Record<string, string>;
        };
        return m.realizedEvidence?.[seat] === 'worktree' ? 'worktree' : 'packet';
      } catch {
        return 'packet';
      }
    })();
    for (let i = 0; i < n; i++) {
      const part = art.parts[i];
      const ps = pre.partSplits[i];
      const surviving = readPartReview(baseDir, runId, seat, part.index);
      if (surviving && surviving.terminalState === 'reviewed') {
        log(`reseat: ${seat} part ${part.index}/${n} — ${part.label}: completed in the dead attempt, reused (${surviving.findings.length} finding(s))`);
        runs.push({
          index: part.index,
          label: part.label,
          seat: { egressDenials: [], fallbackReason: null, realized: manifestRealized, review: surviving },
        });
        continue;
      }
      partsRerun.add(part.index);
      log(`reseat: ${seat} part ${part.index}/${n} — ${part.label}…`);
      const partWorktreePrompt =
        wt && qualified
          ? ps.packetPrompt +
            worktreePromptSuffix({ baseSha: wt.baseSha ?? ps.baseSha, headSha: wt.headSha, ...since, worktree: wt.dir })
          : undefined;
      const r = await runOnePart(part.packet, ps.packetPrompt, partWorktreePrompt, `c${part.index}`);
      log(
        `reseat: ${seat} part ${part.index}/${n} ${r.review.terminalState} — ${r.review.findings.length} finding(s)${
          r.review.terminalState === 'reviewed' ? '' : ` — ${scrubControl(r.review.summary).slice(0, 160)}`
        }`
      );
      runs.push({ index: part.index, label: part.label, seat: r });
    }
    seatRun = mergeChunkSeatRuns({
      out: baseDir,
      packet: art.packet,
      prompt: split.packetPrompt,
      reviewer: opts.reviewer,
      runId,
      runs,
    });
    // The chunk trail records THIS seat's per-part outcome as it now stands — reused parts and
    // re-run parts alike — so chunks.json and the overview never keep saying a healed part failed.
    recordHealedParts(baseDir, runId, seat, runs, log);
  } else {
    seatRun = await runOnePart(art.packet, split.packetPrompt, worktreePrompt);
  }
  const review = seatRun.review;
  // A worktree the caller supplied with NO qualification never reaches seat-run's own fallback
  // wording (it has no reason to report), so the run would otherwise look exactly like one that was
  // never asked for a worktree at all. Name it here — this is the loud-not-silent rule, and the
  // result, the log and the trail entry all carry the SAME string.
  // …and a `--repo` that never MATERIALIZED never reaches this module as a worktree at all, so its
  // reason has to come from the caller (`worktreeUnavailable`). Without it the trail writes
  // `fallbackReason: null` for both a lost worktree and a deliberate packet retry — durable
  // provenance that cannot tell a degradation from a choice.
  const fallbackReason =
    seatRun.fallbackReason ??
    (wt && !qualified
      ? `${seat}: no sandbox qualification for the re-materialized worktree${
          opts.qualification?.reason ? ` (${opts.qualification.reason})` : ''
        } — re-ran on the PACKET`
      : (opts.worktreeUnavailable ?? null));
  // Logged ONLY when synthesized here: a reason that came from runCoreSeat was already logged there.
  // Scrubbed like every other line that reaches a terminal carrying text this process did not write
  // — a `--repo` reason quotes git's stderr, and a qualification reason quotes seat config.
  if (fallbackReason && !seatRun.fallbackReason) log(`reseat: ⚠ ${scrubControl(fallbackReason)}`);
  // An evidence DOWNGRADE is a fact of its own, and not one `fallbackReason` covers: a retry can run
  // on the packet with nothing having "fallen back" (no worktree was ever offered) and still read
  // LESS than the dead attempt did. The manifest records it silently; the run whose next step is a
  // heal has to hear it. Said here, once, so every caller of this module speaks it.
  const evidenceDowngraded = split.hadWorktree && seatRun.realized === 'packet';
  if (evidenceDowngraded) {
    log(
      `reseat: ⚠ ${seat} originally reviewed IN-PROJECT; this retry read only the diff packet — the run's realized evidence is downgraded.`
    );
  }
  try {
    writeTrailFile(
      baseDir,
      runId,
      `review.${seat}.md`,
      renderReviewMarkdown(storedToVoiceReview(review))
    );
  } catch (e) {
    log(`reseat: review.${seat}.md could not be written (${(e as Error).message})`);
  }
  appendEgressDenials(baseDir, runId, seatRun.egressDenials, log);
  // The attempt is on record whether or not it healed anything. `summary` carries the NEW attempt's
  // own words, so a sandbox refusal or an incomplete-packet short-circuit explains itself here
  // rather than only in the seat file a reader has to go find.
  const stampWritten = foldSynthesis(
    baseDir,
    runId,
    (existing) => ({
      ...existing,
      reseats: [
        ...((existing.reseats as unknown[] | undefined) ?? []),
        {
          at: new Date().toISOString(),
          // The base the OLD preamble named — recovered from `prompt.<seat>.md` just before a
          // packet-mode retry overwrites it with the bare packet prompt. Without this the range the
          // dead attempt reviewed is gone from the trail entirely.
          baseSha: split.baseSha,
          ...since,
          evidenceDowngraded,
          fallbackReason,
          outcome: review.terminalState,
          // Stamped ONLY when it happened: the durable answer to "why does this seat's prompt not
          // match the preamble the trail still shows?" — the boilerplate was rebuilt by the engine
          // that ran the retry, and the pinned packet before it was not touched.
          ...(preambleRerendered ? { preambleRerendered: true } : {}),
          previous: {
            // What the DEAD attempt had. A packet-mode retry of a seat that originally reviewed
            // in-project is an evidence downgrade, and the trail must still show that.
            hadWorktree: split.hadWorktree,
            summary: art.stored.summary,
            terminalState: art.stored.terminalState,
          },
          realized: seatRun.realized,
          seat,
          // 600: persistAttempt's own no-output summary already carries a 300-char stderr tail, so
          // a tighter slice would cut off the very failure text this field exists to carry.
          summary: review.summary.slice(0, 600),
        },
      ],
    }),
    log
  );
  // The manifest's REALIZED map tells consumers what each seat actually read — keep it true. So is
  // `sandboxProfiles`: it names the fence each seat's evidence was gathered behind, and the two are
  // read TOGETHER. A worktree retry rewrites this seat's entry to the fence it actually ran behind.
  // A packet-mode retry ran behind NO fence, so its entry is DELETED: leaving the original run's
  // profile beside a freshly rewritten `realized: packet` attests a jail this attempt never entered
  // — the manifest would claim a fence for evidence gathered outside one. Only this seat's key
  // moves; every other seat's record of its own attempt is untouched.
  try {
    const mp = path.join(reviewDir(baseDir, runId), EVIDENCE_MANIFEST_FILE);
    if (fs.existsSync(mp)) {
      const manifest = JSON.parse(fs.readFileSync(mp, 'utf8')) as {
        realizedEvidence?: Record<string, string>;
        sandboxProfiles?: Record<string, unknown>;
      };
      manifest.realizedEvidence = {
        ...(manifest.realizedEvidence ?? {}),
        [seat]: seatRun.realized,
      };
      if (seatRun.realized === 'worktree' && opts.qualification) {
        manifest.sandboxProfiles = {
          ...(manifest.sandboxProfiles ?? {}),
          [seat]: opts.qualification.profile,
        };
      } else if (seatRun.realized === 'packet' && manifest.sandboxProfiles) {
        const profiles = { ...manifest.sandboxProfiles };
        delete profiles[seat];
        manifest.sandboxProfiles = profiles;
      }
      writeTrailFile(baseDir, runId, EVIDENCE_MANIFEST_FILE, JSON.stringify(manifest, null, 2));
    }
  } catch (e) {
    log(`reseat: ${EVIDENCE_MANIFEST_FILE} could not be updated (${(e as Error).message})`);
  }
  if (review.terminalState !== 'reviewed') {
    // The summary is VENDOR text — persistAttempt embeds the seat's own stderr tail in it — and it
    // goes to a terminal. scrubControl strips the C0/DEL bytes (and collapses the whitespace this
    // line used to fold by hand), so a crafted failure cannot repaint the operator's screen.
    log(`reseat: ${seat} FAILED AGAIN — ${scrubControl(review.summary).slice(0, 200)}`);
    return {
      egressDenials: seatRun.egressDenials,
      evidenceDowngraded,
      fallbackReason,
      gate: null,
      ok: false,
      realized: seatRun.realized,
      review,
      stampWritten,
    };
  }
  log(
    `reseat: ${seat} reviewed — ${review.findings.length} finding(s) · evidence ${seatRun.realized} · regating the union…`
  );
  // The regate's holistic pass lifts a finding's severity cap when it cites a convention doc, so a
  // caller that did not gather the paths gets the ones THIS RUN recorded rather than none.
  const gate = await (opts.regate ?? runRegate)({
    baseDir,
    conventionPaths: opts.conventionPaths ?? readConventionPathsFromTrail(baseDir, runId),
    ...(opts.conversation ? { conversation: opts.conversation } : {}),
    ...(opts.directive ? { directive: opts.directive } : {}),
    gateConfig: opts.gateConfig,
    log,
    ...(opts.premise ? { premise: true } : {}),
    ...(opts.gateRun ? { run: opts.gateRun } : {}),
    runId,
    ...(wt ? { worktree: wt.dir } : {}),
  });
  if (art.parts) rerenderOverview(baseDir, runId, headSha, gate.ok ? verdictCounts(gate.verdicts) : undefined, log);
  return {
    egressDenials: seatRun.egressDenials,
    evidenceDowngraded,
    fallbackReason,
    gate,
    ok: gate.ok,
    realized: seatRun.realized,
    review,
    stampWritten,
  };
}

// One part's own review of record (`review.<seat>.c<k>.json`), shape-guarded like readReview.
function readPartReview(baseDir: string, runId: string, seat: CoreReviewerId, index: number): StoredReview | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(reviewDir(baseDir, runId), `review.${seat}.c${index}.json`), 'utf8')) as unknown;
    if (typeof raw !== 'object' || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.findings) || typeof r.terminalState !== 'string' || typeof r.summary !== 'string') return null;
    return raw as StoredReview;
  } catch {
    return null;
  }
}

// Fold this seat's per-part outcome into chunks.json. Best-effort like every trail write.
function recordHealedParts(baseDir: string, runId: string, seat: CoreReviewerId, runs: readonly ChunkSeatRun[], log: (m: string) => void): void {
  try {
    const trail = readTrailJson<ChunksTrail>(baseDir, runId, CHUNKS_TRAIL_FILE);
    if (!trail || !Array.isArray(trail.chunks)) return;
    for (const r of runs) {
      const c = trail.chunks.find((x) => x.index === r.index);
      if (!c) continue;
      const rv = r.seat.review;
      c.seats[seat] = {
        ...(rv.diagnostics ? { elapsedMs: rv.diagnostics.elapsedMs } : {}),
        findings: rv.findings.length,
        state: rv.terminalState === 'reviewed' ? 'reviewed' : 'failed-reviewer',
        ...(rv.terminalState === 'reviewed' ? {} : { why: scrubControl(rv.summary).slice(0, 160) }),
      };
    }
    writeTrailFile(baseDir, runId, CHUNKS_TRAIL_FILE, JSON.stringify(trail, null, 2));
  } catch (e) {
    log(`reseat: ${CHUNKS_TRAIL_FILE} could not be updated (${(e as Error).message})`);
  }
}

// Re-render coverage-overview.md from the (now updated) chunk trail with the regate's counts.
export function rerenderOverview(baseDir: string, runId: string, headSha: string, gateCounts: Record<string, number> | undefined, log: (m: string) => void): void {
  try {
    const trail = readTrailJson<ChunksTrail>(baseDir, runId, CHUNKS_TRAIL_FILE);
    if (!trail || !Array.isArray(trail.chunks)) return;
    const totalFiles = trail.chunks.reduce((n, c) => n + c.files.length, 0) + trail.omitted.length;
    // The pinned packet is where a run says it was a follow-up (./follow-up).
    const packet = readGatePacket(baseDir, runId, headSha);
    const since = packet.ok && packet.sinceSha ? { sinceSha: packet.sinceSha } : {};
    writeTrailFile(baseDir, runId, 'coverage-overview.md', renderCoverageOverview(trail, { ...(gateCounts ? { gateCounts } : {}), headSha, ...since, totalFiles }));
  } catch (e) {
    log(`reseat: coverage-overview.md could not be re-rendered (${(e as Error).message})`);
  }
}
