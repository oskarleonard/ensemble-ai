// Strip C0/DEL control characters from untrusted, reviewer/voice-controlled text before it
// hits the terminal — a crafted diff could induce a reviewer to emit ANSI escapes in a
// finding title/path; printed raw they could rewrite the terminal. Whitespace is collapsed
// so the text stays one tidy line. ONE definition, shared by every terminal renderer (the
// CLI summaries + the self-contained review layer), so this security-relevant scrub can't
// drift between copies.
export function scrubControl(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Defang the structural fence delimiters in UNTRUSTED text a prompt carries as data (a reviewer's
// title · body · location, a PR comment). The `<<<…>>>` fences are the ONLY runs of 3+ angle brackets
// in the gate prompt, and a close token like `<<<END codex#1>>>` is host-owned but PREDICTABLE — the
// finding id is `${voiceId}#${n}`, guessable by the reviewer whose text this is — so a crafted field
// could emit the exact token and break OUT of the fence, smuggling a directive onto a line the prompt
// calls trusted: a prompt-injection path to a wrongful `false` now the gate has exit authority
// (codex-f2). Splitting every run of 2+ angle brackets with a thin space (U+2009) makes it impossible
// to reconstruct a `<<<`/`>>>` delimiter while keeping the text readable. Deterministic and
// idempotent, so a prompt that uses it stays PURE.
export function defangFence(s: string): string {
  return s.replace(/<{2,}|>{2,}/g, (run) => run.split('').join('\u2009'));
}
