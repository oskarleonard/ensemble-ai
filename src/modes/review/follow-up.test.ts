import { describe, expect, it } from 'vitest';

import { followUpClause, followUpGateNote, followUpSentence, hostDemotionLabel, readCompareRange, restrictToPrFiles, sinceFlagError } from './follow-up';

const SINCE = '1'.repeat(40);
const HEAD = '2'.repeat(40);

describe('sinceFlagError — the flag is 7 to 40 hex and belongs to the code seats of `review`', () => {
  it.each(['abcdef1', 'ABCDEF1', SINCE])('accepts %s', (raw) => {
    expect(sinceFlagError(raw)).toBeNull();
  });

  it.each(['', 'abcdef', 'main', 'HEAD~1', `${SINCE}1`, 'abcdef1 ', '--help'])('refuses %j', (raw) => {
    expect(sinceFlagError(raw)).toMatch(/--since .*7 to 40 hex/);
  });

  it.each([
    [{ security: true }, /`review` only/],
    [{ holistic: true }, /--holistic/],
    [{ product: true }, /--product-docs/],
  ])('refuses the combination %j', (combo, message) => {
    expect(sinceFlagError('abcdef1', combo)).toMatch(message);
  });
});

describe('readCompareRange — what one compare answer allows', () => {
  const answer = (over: Record<string, unknown> = {}): string => JSON.stringify({ base: SINCE, parents: [1, 1], status: 'ahead', ...over });

  it('ahead: the FULL since SHA, resolved from the short one', () => {
    expect(readCompareRange(answer(), '1111111')).toEqual({ hasMerge: false, sinceSha: SINCE });
  });

  it('a commit with more than one parent is a merge', () => {
    expect(readCompareRange(answer({ parents: [1, 2, 1] }), SINCE)).toEqual({ hasMerge: true, sinceSha: SINCE });
  });

  it('identical: nothing new', () => {
    expect(readCompareRange(answer({ parents: [], status: 'identical' }), SINCE)).toEqual({ error: 'nothing new since 1111111' });
  });

  it.each(['diverged', 'behind'])('%s: the history was rewritten, and only a full review can answer', (status) => {
    const r = readCompareRange(answer({ status }), SINCE);
    expect(r).toEqual({ error: expect.stringMatching(/history was rewritten since 1111111.*cannot isolate the new commits.*full review/) });
  });

  it.each([
    ['not JSON', 'gh: oops'],
    ['an unknown status', answer({ status: 'sideways' })],
    ['no parents', answer({ parents: undefined })],
    ['no base commit', answer({ base: null })],
  ])('%s is an error, never a guess', (_name, text) => {
    expect(readCompareRange(text, SINCE)).toEqual({ error: expect.stringContaining('compare') });
  });

  it('a base commit that is not the SHA that was asked for is refused (a branch can be named like a short SHA)', () => {
    expect(readCompareRange(answer({ base: '9'.repeat(40) }), '1111111')).toEqual({ error: expect.stringMatching(/1111111.*9999999/) });
  });
});

const edit = (p: string, line = 'x'): string => `diff --git a/${p} b/${p}\nindex 1111111..2222222 100644\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-old\n+${line}\n`;
const added = (p: string): string => `diff --git a/${p} b/${p}\nnew file mode 100644\nindex 0000000..2222222\n--- /dev/null\n+++ b/${p}\n@@ -0,0 +1 @@\n+x\n`;
const deleted = (p: string): string => `diff --git a/${p} b/${p}\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/${p}\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n`;
const renamed = (from: string, to: string): string => `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;
const binary = (p: string): string => `diff --git a/${p} b/${p}\nindex 1111111..2222222 100644\nBinary files a/${p} and b/${p} differ\n`;
const chmod = (p: string): string => `diff --git a/${p} b/${p}\nold mode 100644\nnew mode 100755\n`;

// git ends the ---/+++ line of a path that holds a space with a tab.
const spaced = edit('docs/read me.md').replace(/^((?:---|\+\+\+) .+)$/gm, '$1\t');

describe("restrictToPrFiles — the range, cut to the files the PR's own diff touches", () => {
  it('keeps a touched file byte for byte and drops one that only the base merge brought in', () => {
    const range = edit('src/a.ts', 'fix') + edit('vendor/from-base.ts');
    expect(restrictToPrFiles(range, edit('src/a.ts') + edit('src/untouched-since.ts'))).toEqual({
      diff: edit('src/a.ts', 'fix'),
      dropped: ['vendor/from-base.ts'],
      kept: ['src/a.ts'],
    });
  });

  it('a range that holds only PR files is returned unchanged', () => {
    const range = edit('src/a.ts', 'fix') + added('src/b.ts');
    expect(restrictToPrFiles(range, added('src/b.ts') + edit('src/a.ts')).diff).toBe(range);
  });

  it('a rename in the range matches on its new path', () => {
    const range = renamed('src/draft.ts', 'src/final.ts');
    expect(restrictToPrFiles(range, added('src/final.ts')).diff).toBe(range);
  });

  it('the old path matches when the PR diff lists the rename (the range shows a delete and an add)', () => {
    const range = deleted('src/old.ts') + added('src/new.ts');
    expect(restrictToPrFiles(range, renamed('src/old.ts', 'src/new.ts')).diff).toBe(range);
  });

  it('a rename in the RANGE matches on its old path too: the PR lost that file, whatever it became', () => {
    const range = renamed('src/a.ts', 'lib/a.ts');
    expect(restrictToPrFiles(range, '', edit('src/a.ts')).diff).toBe(range);
    expect(restrictToPrFiles(range, edit('src/b.ts'), edit('src/c.ts')).dropped).toEqual(['lib/a.ts']);
  });

  it.each([
    ['put back to the base content', edit('src/a.ts', 'base'), edit('src/a.ts')],
    ['added by the PR and deleted by the fix', deleted('src/new.ts'), added('src/new.ts')],
    ['renamed by the PR and renamed back', renamed('src/b.ts', 'src/a.ts'), renamed('src/a.ts', 'src/b.ts')],
  ])("a file %s is only in the PR's diff at the EARLIER head, and it is kept", (_name, range, earlier) => {
    expect(restrictToPrFiles(range + edit('vendor/base.ts'), edit('src/main.ts'), earlier)).toEqual({ diff: range, dropped: ['vendor/base.ts'], kept: [expect.any(String)] });
  });

  it.each([
    ['a deleted file', deleted('src/gone.ts'), deleted('src/gone.ts')],
    ['a binary file', binary('assets/logo.png'), binary('assets/logo.png')],
    ['a mode-only change', chmod('scripts/run.sh'), edit('scripts/run.sh')],
    ['a mode-only change in both', chmod('scripts/run.sh'), chmod('scripts/run.sh')],
    ['a path with a space', spaced, spaced],
  ])('%s is kept when the PR touches it, dropped when it does not', (_name, range, pr) => {
    expect(restrictToPrFiles(range, pr).diff).toBe(range);
    expect(restrictToPrFiles(range, edit('src/other.ts')).diff).toBe('');
  });

  // git quotes a path with a non-ASCII byte, a quote or a tab. parseDiffFiles reports those as 'unknown'.
  describe('quoted paths', () => {
    const q = (p: string, line = 'x'): string => `diff --git "a/${p}" "b/${p}"\nindex 1111111..2222222 100644\n--- "a/${p}"\n+++ "b/${p}"\n@@ -1 +1 @@\n-old\n+${line}\n`;
    const E1 = 'docs/caf\\303\\251.md';
    const E2 = 'docs/na\\303\\257ve.md';

    it('match by the spelling git gave them, never as one shared unknown', () => {
      expect(restrictToPrFiles(q(E1, 'fix') + q(E2), q(E1))).toEqual({ diff: q(E1, 'fix'), dropped: [`"${E2}"`], kept: [`"${E1}"`] });
    });

    it('match across a mode-only change, a deletion and a rename', () => {
      const mode = `diff --git "a/${E1}" "b/${E1}"\nold mode 100644\nnew mode 100755\n`;
      const gone = `diff --git "a/${E1}" "b/${E1}"\ndeleted file mode 100644\nindex 1111111..0000000\n--- "a/${E1}"\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n`;
      const move = `diff --git a/docs/plain.md "b/${E1}"\nsimilarity index 100%\nrename from docs/plain.md\nrename to "${E1}"\n`;
      for (const range of [mode, gone, move]) expect(restrictToPrFiles(range, q(E1)).diff).toBe(range);
      expect(restrictToPrFiles(gone, `diff --git "a/${E1}" b/docs/new.md\nsimilarity index 100%\nrename from "${E1}"\nrename to docs/new.md\n`).diff).toBe(gone);
    });
  });

  it('an added line that looks like a file header does not name the path', () => {
    const quoted = 'diff --git "a/caf\\303\\251.patch" "b/caf\\303\\251.patch"\nindex 1111111..2222222 100644\n--- "a/caf\\303\\251.patch"\n+++ "b/caf\\303\\251.patch"\n@@ -1 +1,2 @@\n x\n+++ b/src/b.ts\n';
    expect(restrictToPrFiles(quoted, edit('src/b.ts')).diff).toBe('');
  });

  it('a mode-only section under a directory named `x b` keys on its own path, not on the second ` b/`', () => {
    const run = chmod('dir b/run.sh');
    expect(restrictToPrFiles(run, edit('dir b/run.sh'))).toEqual({ diff: run, dropped: [], kept: ['dir b/run.sh'] });
    expect(restrictToPrFiles(run, edit('run.sh')).dropped).toEqual(['dir b/run.sh']);
  });

  it('a section whose path cannot be read is kept: a dropped one would be a change nobody reviewed', () => {
    const odd = 'diff --git weird\nold mode 100644\nnew mode 100755\n';
    expect(restrictToPrFiles(odd, edit('src/a.ts')).diff).toBe(odd);
  });

  it('nothing in common, or nothing at all, is an empty diff', () => {
    expect(restrictToPrFiles(edit('vendor/base.ts'), edit('src/a.ts'))).toEqual({ diff: '', dropped: ['vendor/base.ts'], kept: [] });
    expect(restrictToPrFiles('', edit('src/a.ts'))).toEqual({ diff: '', dropped: [], kept: [] });
  });
});

const CLAUSE = `## This is a FOLLOW-UP review of new commits

The diff above is NOT the whole pull request. It holds only what changed between ${SINCE}, an
earlier head of this pull request that was already reviewed, and ${HEAD}, in the files this pull
request changes. Most of these commits are FIXES the author made in answer to review comments.
The rest of the pull request is context, not the change under review.

Fix commits are the least-reviewed code in a pull request. Review each changed hunk as NEW code,
and answer these questions before the method below:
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

const MERGE_SENTENCE = `The range contains a merge of the base branch: a hunk above can hold lines that came from
the base and not from the author. Judge those lines only where the author's change depends on them.
`;

describe('the prompt text (pinned)', () => {
  it('the clause, without a merge in the range', () => {
    expect(followUpClause({ hasMerge: false, headSha: HEAD, sinceSha: SINCE })).toBe(CLAUSE);
  });

  it('the clause, with one: the same text plus the merge sentence', () => {
    const at = 'is context, not the change under review.\n';
    expect(followUpClause({ hasMerge: true, headSha: HEAD, sinceSha: SINCE })).toBe(CLAUSE.replace(at, at + MERGE_SENTENCE));
  });

  // That prompt holds a skeleton, not a diff, and its method is headed "What to look for".
  it('the clause of the integration seat names what that prompt really holds', () => {
    const { diff, method } = { diff: 'The diff above is NOT', method: 'before the method below:' };
    const text = CLAUSE.replace(diff, 'The skeleton above is NOT').replace(method, 'before "What to look for" below:');
    expect(followUpClause({ follows: 'skeleton', hasMerge: false, headSha: HEAD, sinceSha: SINCE })).toBe(text);
    const at = 'is context, not the change under review.\n';
    expect(followUpClause({ follows: 'skeleton', hasMerge: true, headSha: HEAD, sinceSha: SINCE })).toBe(text.replace(at, at + MERGE_SENTENCE.replace('a hunk above', 'the skeleton')));
  });

  const NOTE = `FOLLOW-UP RUN: this run reviewed only the changes between ${SINCE} and ${HEAD}. "The diff" in every
rule below means that range. A finding on pull request code outside it is out of scope for this
run`;
  it('the gate note on worktree evidence, where the prompt defines dependsOn', () => {
    expect(followUpGateNote({ evidence: 'worktree', headSha: HEAD, sinceSha: SINCE })).toBe(`${NOTE} unless a changed hunk causes it: then it names that hunk in dependsOn.`);
  });
  it('the gate note on packet evidence, where it does not', () => {
    expect(followUpGateNote({ evidence: 'packet', headSha: HEAD, sinceSha: SINCE })).toBe(`${NOTE}.`);
  });

  it('the sentence every page for a person opens with', () => {
    expect(followUpSentence('abc1234', SINCE)).toBe('Follow-up review at `abc1234`: only the changes since `1111111`, not the whole pull request.');
  });
});

describe('hostDemotionLabel — what a person reads next to a demoted finding', () => {
  it("names the range on a follow-up run, where 'pre-existing' can be this pull request's own earlier code", () => {
    expect(hostDemotionLabel({ downgradeReason: 'pre-existing', reason: 'outside the follow-up range: the cited code is not in …' })).toBe('outside the follow-up range');
  });

  it('every other demotion keeps its code', () => {
    expect(hostDemotionLabel({ downgradeReason: 'pre-existing', reason: 'pre-existing: the cited code is outside this diff …' })).toBe('pre-existing');
    expect(hostDemotionLabel({ downgradeReason: 'truncated', reason: 'outside the follow-up range: …' })).toBe('truncated');
    expect(hostDemotionLabel({ downgradeReason: null, reason: null })).toBe('');
  });
});
