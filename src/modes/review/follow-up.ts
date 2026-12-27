import { type FileDiff, parseDiffFiles } from './diff';
import type { EvidenceClass } from './evidence';

// FOLLOW-UP REVIEW (`review --since <sha>`): the code seats read only what the author pushed after an
// earlier, already reviewed head. Everything here is PURE; cli.ts does the `gh` reads.

export interface FollowUp {
  // The range holds a commit with more than one parent, so a hunk can carry lines from the base.
  hasMerge: boolean;
  // The full SHA of the earlier head.
  sinceSha: string;
}

export const sha7 = (sha: string): string => sha.slice(0, 7);

// How the host's demotion of a finding outside the range is named. The stored code stays
// 'pre-existing' (readers of the trail match on it); a person reads this label, because the code can
// come from this pull request's earlier commits.
export const OUTSIDE_FOLLOW_UP_RANGE = 'outside the follow-up range';
export const hostDemotionLabel = (r: { downgradeReason?: string | null; reason?: string | null }): string =>
  r.downgradeReason === 'pre-existing' && r.reason?.startsWith(OUTSIDE_FOLLOW_UP_RANGE) ? OUTSIDE_FOLLOW_UP_RANGE : (r.downgradeReason ?? '');

// What every page a person reads opens with (the staged summary, the PR comment, the coverage
// overview), so none of them passes for a review of the whole pull request.
export const followUpSentence = (head: string, sinceSha: string): string =>
  `Follow-up review at \`${head}\`: only the changes since \`${sha7(sinceSha)}\`, not the whole pull request.`;

export const SINCE_NEEDS_PR_URL =
  '--since needs a PR bound to a commit: pass the full PR URL (https://github.com/<owner>/<repo>/pull/<N>). ' +
  'A bare --pr <N>, --diff-file, stdin, --staged, --working-tree or a commit range has no PR head to compare with';

// The refusals that need no I/O. null ⇒ the flag is usable.
export function sinceFlagError(
  raw: string,
  // The lens and the product seat judge the change as a whole; a follow-up run holds a slice of it.
  combo: { holistic?: boolean; product?: boolean; security?: boolean } = {}
): string | null {
  if (combo.security) return '--since is a flag of `review` only';
  if (!/^[0-9a-f]{7,40}$/i.test(raw)) return `--since takes the SHA of an earlier head of the PR, 7 to 40 hex characters (got "${raw}")`;
  const seat = combo.holistic ? '--holistic' : combo.product ? '--product-docs' : null;
  return seat ? `--since runs the code seats only: drop ${seat}, or drop --since for a full review` : null;
}

// The one compare read, cut down by `gh --jq`. `parents` is one count per commit in the range.
export const COMPARE_RANGE_JQ = '{status, base: .base_commit.sha, parents: [.commits[] | (.parents | length)]}';

// What GitHub's compare answer for `<since>...<head>` allows: the resolved range, or why there is none.
export function readCompareRange(text: string, since: string): FollowUp | { error: string } {
  const at = sha7(since);
  let o: { base?: unknown; parents?: unknown; status?: unknown };
  try {
    o = JSON.parse(text) as typeof o;
  } catch {
    return { error: `the compare answer since ${at} is not JSON` };
  }
  if (o.status === 'identical') return { error: `nothing new since ${at}` };
  if (o.status === 'diverged' || o.status === 'behind')
    return {
      error: `the history was rewritten since ${at} (compare status "${o.status}"), so a follow-up review cannot isolate the new commits; run a full review (without --since)`,
    };
  if (o.status !== 'ahead' || typeof o.base !== 'string' || !Array.isArray(o.parents))
    return { error: `the compare answer since ${at} is not one this version can read (status ${JSON.stringify(o.status ?? null)})` };
  // GitHub resolves a branch or tag name first, and either can look like a short SHA.
  if (!o.base.startsWith(since.toLowerCase())) return { error: `the compare since ${at} resolved to another commit (${sha7(o.base)}); pass the full SHA` };
  return { hasMerge: o.parents.some((n) => typeof n === 'number' && n > 1), sinceSha: o.base };
}

// The path a section is matched on. parseDiffFiles reports a git-quoted path as 'unknown', so the
// quoted spelling is read here: two of them must not match each other as one shared 'unknown'.
function sectionPath(f: FileDiff): string {
  const header = f.raw.split(/^@@ /m, 1)[0];
  // A mode change, an empty file or a binary has no ---/+++ line. Both sides of its header are then
  // the same path, so it splits in the middle: a ` b/` inside the path defeats any other split.
  if (!/^(?:---|\+\+\+|rename from|rename to) /m.test(header)) {
    const sides = /^diff --git (.+)$/m.exec(header)?.[1] ?? '';
    const middle = (sides.length - 1) / 2;
    const [a, b] = [sides.slice(0, middle), sides.slice(middle + 1)];
    // Trimmed as diff.ts pathOfSection trims the same path in a text section: both keys must agree.
    if (a.startsWith('a/') && b === `b/${a.slice(2)}`) return b.slice(2).trim();
  }
  const quoted = /^\+\+\+ "b\/(.+)"$/m.exec(header) ?? /^--- "a\/(.+)"$/m.exec(header) ?? /^diff --git .+ "b\/(.+)"$/m.exec(header);
  // A rename can quote one side only; `+++`/`rename to` name the side the file is on at the head.
  if (!quoted || /^(?:\+\+\+ b\/|rename to [^"])/m.test(header)) return f.path;
  return `"${quoted[1]}"`;
}

const renamedFrom = (f: FileDiff): string | undefined => /^rename from (.+)$/m.exec(f.raw)?.[1].trim();

export interface RestrictedDiff {
  diff: string;
  dropped: string[];
  kept: string[];
}

// `<since>...<head>` cut to the pull request's files. A base branch merged after `since` puts the
// base's own changes in the range. `prDiffs` is the PR's diff at the head AND at `since`: a fix that
// reverts a file or deletes one the PR added takes it out of the first, and only the second names it.
export function restrictToPrFiles(rangeDiff: string, ...prDiffs: string[]): RestrictedDiff {
  const touched = new Set(prDiffs.flatMap((d) => parseDiffFiles(d)).flatMap((f) => [sectionPath(f), renamedFrom(f)]));
  const out: RestrictedDiff = { diff: '', dropped: [], kept: [] };
  for (const f of parseDiffFiles(rangeDiff)) {
    const path = sectionPath(f);
    // The old path counts too: git can pair a file the fix deletes with a similar one from the base.
    // An unreadable path is kept: dropping it would hide a change from every seat.
    if (path !== 'unknown' && !touched.has(path) && !touched.has(renamedFrom(f) ?? path)) {
      out.dropped.push(path);
      continue;
    }
    out.diff += f.raw;
    out.kept.push(path);
  }
  return out;
}

// Said after every range a prompt prints on a follow-up run: `git diff` alone would name more files.
export const RANGE_RESTRICTION = ', restricted to the files this pull request changes';

// The ONE clause every seat that hunts for findings gets, directly after the diff. Its questions name
// the ways a fix goes wrong, measured on a private repository.
export function followUpClause(
  // `follows`: what the prompt printed just before. The integration seat reads a skeleton, not a diff.
  args: FollowUp & { follows?: 'diff' | 'skeleton'; headSha: string }
): string {
  const skeleton = args.follows === 'skeleton';
  const merge = args.hasMerge
    ? `The range contains a merge of the base branch: ${skeleton ? 'the skeleton' : 'a hunk above'} can hold lines that came from
the base and not from the author. Judge those lines only where the author's change depends on them.
`
    : '';
  return `## This is a FOLLOW-UP review of new commits

The ${skeleton ? 'skeleton' : 'diff'} above is NOT the whole pull request. It holds only what changed between ${args.sinceSha}, an
earlier head of this pull request that was already reviewed, and ${args.headSha}, in the files this pull
request changes. Most of these commits are FIXES the author made in answer to review comments.
The rest of the pull request is context, not the change under review.
${merge}
Fix commits are the least-reviewed code in a pull request. Review each changed hunk as NEW code,
and answer these questions before ${skeleton ? '"What to look for"' : 'the method'} below:
- What did the fix WIDEN or NARROW? List what else now matches a widened condition (a broader error
  class, a looser filter, a new early return), and what no longer reaches the code behind a
  narrowed one.
- What state ALREADY EXISTS? Rows, drafts, caches and queued messages written before this fix: does
  the new code handle them, or only data created from now on?
- Did the fix MOVE a read, a write or an external call? Check the new order: a read after a commit,
  a provider call before a local check, a failure between two steps, a retry that runs a step twice.
- Does the fix cover every SIBLING? The same defect in the other route, handler, form, role or client.
- Is the fix TESTED? Name the test that fails when the fix is reverted, and each new branch no test runs.
- Did the fix make a comment, a doc, the API description or the pull request description FALSE?

Report only defects in the changed lines or caused by them. Do not re-review the unchanged parts of
the pull request.`;
}

// The gate's scope note. The gate judges each finding against the pinned hunks already; this only
// says what "the diff" is in this run. `dependsOn` is a field of the worktree gate's prompt only.
export function followUpGateNote(args: { evidence: EvidenceClass; headSha: string; sinceSha: string }): string {
  return `FOLLOW-UP RUN: this run reviewed only the changes between ${args.sinceSha} and ${args.headSha}. "The diff" in every
rule below means that range. A finding on pull request code outside it is out of scope for this
run${args.evidence === 'worktree' ? ' unless a changed hunk causes it: then it names that hunk in dependsOn.' : '.'}`;
}

// A receipt answers "was THIS diff reviewed", and its digest can equal the whole PR's (`since` at the
// branch point), so a follow-up run mints none rather than rely on the digests to differ.
export const FOLLOW_UP_NO_RECEIPT =
  'a follow-up review (--since) saw only the new commits, so it cannot answer for the whole pull request';
