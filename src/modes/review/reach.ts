import { scrubControl } from '../../core/sanitize';

import { defuseUntrusted } from './stage-plan';

// REACH (trail v14) — who hits a confirmed bug, and through which path. A finding can be true and
// still reach almost nobody, and "true" was all a verdict could say: an operator had to work out the
// audience of each one by hand before posting it.
//
// The gate states it as DATA, on worktree evidence only (a packet gate cannot follow a caller out of
// its hunk window). It is ADVISORY: it moves no verdict and no severity, because how often a defect
// happens never decides whether it is one. The host cannot verify the sentence, so it checks the
// shape, caps and defuses the text, and stores it as the gate's own words.

// all: every user of the changed feature, on its normal path. some: a common condition, not
// universal. rare: needs an unusual state (legacy data, one configuration, another system failing).
// dormant (trail v16): the code is in the tree and nothing turns it on yet (a flag that is off, a
// caller or reader no released path wires). unshown: the gate found no caller or trigger in the tree
// that reaches it, and nothing waiting to be switched on.
//
// `dormant` exists because `unshown` had two meanings. Incident 2026-12-27: of the 11 `unshown` the
// first nine v14 runs produced, 8 read "nobody today: no reader is wired" or "no production path
// creates such requests at this commit", and 3 were the real thing, a trigger the gate could not find.
// A host that holds `unshown` back on a colleague's PR held both, and under feature flags most new
// code is dormant at merge. The first kind names who hits it and when; the second names nobody.
export const REACH_SIZES = ['all', 'some', 'rare', 'dormant', 'unshown'] as const;
export type ReachSize = (typeof REACH_SIZES)[number];

export interface FindingReach {
  // The path:line, or the search, that shows the path.
  evidence: string;
  size: ReachSize;
  // One sentence: which user or caller hits it, through which released path.
  who: string;
}

export const REACH_TEXT_CAP = 300;

function reachText(v: unknown): string {
  const t = typeof v === 'string' ? defuseUntrusted(scrubControl(v)) : '';
  return t.length > REACH_TEXT_CAP ? `${t.slice(0, REACH_TEXT_CAP - 1).trimEnd()}…` : t;
}

// Strict: an unknown size, or a missing half, is not a reach statement. null ⇒ the caller drops it
// with a warning, and the verdict it rode on stands.
export function parseReach(v: unknown): FindingReach | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const size = REACH_SIZES.find((s) => s === o.size);
  const who = reachText(o.who);
  const evidence = reachText(o.evidence);
  return size && who && evidence ? { evidence, size, who } : null;
}
