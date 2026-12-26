import { describe, expect, it } from 'vitest';

import { clusterPostable, shareRaised } from './gate-dedup';
import type { GateVerdictRecord } from './gate';

function rec(over: Partial<GateVerdictRecord> & { findingId: string }): GateVerdictRecord {
  return {
    anchorSide: 'new',
    downgradeReason: null,
    effectiveVerdict: 'agree',
    file: 'src/a.ts',
    line: 10,
    postableBody: 'body',
    postableClass: 'bug',
    postableFix: 'keep',
    postableStatus: 'postable',
    postableSuggestion: null,
    rawVerdict: 'agree',
    reason: 'r',
    rescoredSeverity: null,
    resolved: true,
    reviewer: over.findingId.split('#')[0],
    severity: 'medium',
    title: 't',
    tldr: null,
    ...over,
  };
}

const NET = 'isNetworkError treats any TypeError as a connectivity failure, masking real errors';

describe('clusterPostable — dedup by selection', () => {
  it('merges same-file same-line findings with high text overlap into one primary', () => {
    const out = clusterPostable([
      rec({ findingId: 'codex#1', line: 19, postableBody: NET }),
      rec({ findingId: 'grok#1', line: 19, postableBody: NET }),
      rec({ findingId: 'claude#1', line: 19, postableBody: NET }),
    ]);
    const primaries = out.filter((r) => r.cluster?.primary);
    expect(primaries).toHaveLength(1);
    expect(primaries[0].cluster).toMatchObject({ corroboration: 3 });
    expect(primaries[0].cluster?.corroborators).toHaveLength(2);
    // every member shares one clusterId
    expect(new Set(out.map((r) => r.cluster?.clusterId)).size).toBe(1);
  });

  it('does NOT merge distinct issues in the same file at far-apart lines', () => {
    const out = clusterPostable([
      rec({ findingId: 'codex#1', line: 19, postableBody: NET }),
      rec({ findingId: 'codex#2', line: 200, postableBody: 'a totally different bug about unbounded cache growth' }),
    ]);
    expect(out.filter((r) => r.cluster?.primary)).toHaveLength(2); // two singletons
    expect(out.every((r) => r.cluster?.corroboration === 1)).toBe(true);
  });

  it('does NOT merge proximate-but-unrelated findings (low text overlap)', () => {
    const out = clusterPostable([
      rec({ findingId: 'codex#1', line: 19, postableBody: NET }),
      rec({ findingId: 'grok#1', line: 20, postableBody: 'the retry counter is never reset after a success path' }),
    ]);
    expect(out.filter((r) => r.cluster?.primary)).toHaveLength(2);
  });

  it('elects an agree over a partial as the cluster primary', () => {
    const out = clusterPostable([
      rec({ effectiveVerdict: 'partial', findingId: 'codex#1', line: 19, postableBody: NET }),
      rec({ effectiveVerdict: 'agree', findingId: 'grok#1', line: 19, postableBody: NET }),
    ]);
    const primary = out.find((r) => r.cluster?.primary);
    expect(primary?.findingId).toBe('grok#1'); // the agree wins even though codex sorts first
  });

  it('leaves non-postable records untouched (no cluster field)', () => {
    const out = clusterPostable([
      rec({ effectiveVerdict: 'unverified', findingId: 'codex#1', postableBody: null, postableStatus: 'not-postable' }),
    ]);
    expect(out[0].cluster).toBeUndefined();
  });

  it('merges three DIFFERENTLY-worded takes on one defect via overlap coefficient (a real reviewed-PR shape)', () => {
    // Same localStorage-PII defect, three reviewers, proximate lines, low Jaccard but high
    // overlap-coefficient — the exact case where a Jaccard threshold under-merged.
    const out = clusterPostable([
      rec({ findingId: 'codex#1', line: 117, title: 'KYB PII is persisted in localStorage', postableBody: 'The new draft hook serializes the full draft, including businessDetails and personsData, into localStorage. KYB associated-person/business data is sensitive and localStorage is readable by any same-origin script, persists across browser restarts, and is difficult to protect after an XSS or shared-device exposure. Prefer a server-side encrypted draft, or at minimum explicitly whitelist non-sensitive fields and avoid storing associated-person PII client-side.' }),
      rec({ findingId: 'grok#2', line: 117, title: 'Partial KYB submissions (including associated persons) stored in plaintext localStorage', postableBody: "patchDraft writes the full businessDetails and personsData objects (plus step) to keys of the form 'kyb-draft:<workspaceSlug>' with no encryption, user id scoping, or access control. clearAllKybDrafts runs only in the !hasNextSession branch of handleSignOut; the multi-session switch test explicitly asserts that the prior workspace's draft remains. Any code running on the origin or anyone with access to the browser profile can read the data after the user closes the tab or switches accounts. Suggested fix: do not persist regulated/compliance data client-side, scope to the authenticated user, prefer sessionStorage, or at minimum clear on any sign-out and add a storage event listener." }),
      rec({ findingId: 'claude#2', line: 120, title: 'Sensitive KYB PII persisted to localStorage without encryption or expiry-on-close', postableBody: '`patchDraft` serializes the entire draft (`businessDetails`, `businessActivity`, `personsData`) to `localStorage` on every change. KYB drafts contain business-identity PII and associated-persons personal data. localStorage is unencrypted, origin-persistent (survives tab/browser close), and reachable by any script on the origin — so a single XSS turns into exfiltration of identity-verification data, and the data lingers on shared machines. For a KYB/identity flow this is a data-protection concern worth an explicit decision: prefer sessionStorage, encrypt at rest, exclude the most sensitive person fields (tax IDs / DOB) from what is persisted, or scope persistence to non-PII progress only.' }),
    ]);
    const primaries = out.filter((r) => r.cluster?.primary);
    expect(primaries).toHaveLength(1); // all three collapse into one comment
    expect(primaries[0].cluster).toMatchObject({ corroboration: 3 });
  });

  it('merges the same defect cited at DIFFERENT lines of one function (10 lines apart)', () => {
    // A real reviewed-PR shape: two reviewers flag the same localStorage-PII write in one hook
    // but cite lines 112 vs 122 — beyond a tight line window, caught by the function-span window.
    const pii = (extra: string): string =>
      `Serializes the full KYB draft (businessDetails, personsData) to localStorage with no encryption; readable by any same-origin script and persists across sessions. ${extra}`;
    const out = clusterPostable([
      rec({ findingId: 'codex#1', line: 112, title: 'KYB PII is persisted in plaintext localStorage', postableBody: pii('Prefer a server-side encrypted draft.') }),
      rec({ findingId: 'claude#1', line: 122, title: 'Sensitive KYB PII persisted to plaintext localStorage', postableBody: pii('Prefer sessionStorage or exclude the sensitive person fields.') }),
      // a DIFFERENT defect in the same file stays separate (low text overlap)
      rec({ findingId: 'codex#2', line: 69, title: 'Draft resume can skip required prior data', postableBody: 'resolveResumeStep maps a saved step to a later stage without checking earlier steps were completed, so a resumed draft can land past required data.' }),
    ]);
    expect(out.filter((r) => r.cluster?.primary)).toHaveLength(2); // the two PII findings merge; the resume bug stays
  });

  it('is deterministic — same input yields the same primary', () => {
    const input = [
      rec({ findingId: 'grok#1', line: 19, postableBody: NET }),
      rec({ findingId: 'codex#1', line: 19, postableBody: NET }),
    ];
    const a = clusterPostable(input).find((r) => r.cluster?.primary)?.findingId;
    const b = clusterPostable(input).find((r) => r.cluster?.primary)?.findingId;
    expect(a).toBe(b);
  });
});

describe('shareRaised — a point the PR already carries, marked on the duplicate alone', () => {
  const raised = (ref: string): NonNullable<GateVerdictRecord['raised']> => ({
    by: 'bob', commentId: 7, kind: 'thread', quote: 'treats any TypeError as a connectivity failure', ref, url: `https://github.com/octo/widgets/pull/7#${ref}`,
  });
  const refs = (records: GateVerdictRecord[]): Record<string, string | undefined> =>
    Object.fromEntries(records.map((r) => [r.findingId, r.raised?.ref]));
  // Two postable reports of one defect. The election is clusterPostable's own, so the test reads it back.
  const pair = (over: { member?: Partial<GateVerdictRecord>; primary?: Partial<GateVerdictRecord> }): { member: string; out: GateVerdictRecord[]; primary: string } => {
    const rows = [rec({ findingId: 'codex#1', line: 19, postableBody: NET }), rec({ findingId: 'grok#1', line: 19, postableBody: NET })];
    const primary = clusterPostable(rows).find((r) => r.cluster?.primary)!.findingId;
    const member = rows.find((r) => r.findingId !== primary)!.findingId;
    const out = shareRaised(clusterPostable(rows.map((r) => ({ ...r, ...(r.findingId === primary ? over.primary : over.member) }))));
    expect(out.find((r) => r.cluster?.primary)?.findingId).toBe(primary);
    return { member, out, primary };
  };
  const pointer = (over: Partial<GateVerdictRecord> = {}): GateVerdictRecord =>
    rec({ duplicateOf: 'codex#1', effectiveVerdict: 'unverified', findingId: 'grok#1', postableStatus: 'not-postable', ...over });

  it('from a non-primary cluster member onto the primary, every fact with it', () => {
    const { member, out, primary } = pair({ member: { raised: raised('T1') } });
    expect(refs(out)).toEqual({ [member]: 'T1', [primary]: 'T1' });
    expect(out.find((r) => r.findingId === primary)?.raised).toEqual(raised('T1'));
  });

  it('from an unverified duplicate onto the finding it names', () => {
    expect(refs(shareRaised([rec({ findingId: 'codex#1' }), pointer({ raised: raised('T2') })]))).toEqual({ 'codex#1': 'T2', 'grok#1': 'T2' });
  });

  it('through both: the named finding is itself a member, and the primary is what posts', () => {
    const { member, out, primary } = pair({});
    const all = shareRaised([...out, pointer({ duplicateOf: member, findingId: 'claude#1', raised: raised('T3') })]);
    expect(refs(all)).toEqual({ 'claude#1': 'T3', [member]: 'T3', [primary]: 'T3' });
  });

  it('a primary with its own keeps it, and the first of several duplicates wins', () => {
    const own = pair({ member: { raised: raised('T1') }, primary: { raised: raised('T9') } });
    expect(refs(own.out)).toEqual({ [own.member]: 'T1', [own.primary]: 'T9' });
    const two = shareRaised([rec({ findingId: 'codex#1' }), pointer({ raised: raised('T2') }), pointer({ findingId: 'grok#2', raised: raised('T4') })]);
    expect(refs(two)['codex#1']).toBe('T2');
  });

  it('never travels the other way, onto a dismissal, or along a pointer a verified finding carries', () => {
    const down = pair({ primary: { raised: raised('T9') } });
    expect(refs(down.out)[down.member]).toBeUndefined();
    const dismissed = shareRaised([rec({ effectiveVerdict: 'false', findingId: 'codex#1' }), pointer({ raised: raised('T2') })]);
    expect(refs(dismissed)['codex#1']).toBeUndefined();
    const verified = shareRaised([rec({ findingId: 'codex#1' }), pointer({ effectiveVerdict: 'agree', raised: raised('T2') })]);
    expect(refs(verified)['codex#1']).toBeUndefined();
  });

  it('nothing raised ⇒ the same array', () => {
    const rows = clusterPostable([rec({ findingId: 'codex#1' }), pointer()]);
    expect(shareRaised(rows)).toBe(rows);
  });
});
