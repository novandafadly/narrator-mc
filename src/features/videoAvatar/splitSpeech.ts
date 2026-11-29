/**
 * Splits one spoken sentence into shorter chunks for the Video Avatar (Ditto) server.
 *
 * Ditto renders a whole /speak request before the video can play, at roughly real-time
 * speed on an L4 GPU. A 190-character sentence therefore kept Nara silent for ~20 s
 * before she started talking. Splitting long sentences at clause boundaries (commas,
 * semicolons, colons, dashes) lets the first chunk come back within a few seconds while
 * the rest renders behind it.
 *
 * Commas inside numbers ("1,5 juta") are not split because a split point needs a space
 * after the punctuation.
 */
// 140 chars (~10 s of speech): an RTX 4090 renders Ditto at ~2.4x real time, so a chunk this
// size is ready before the previous one finishes, while fewer splits keep intonation natural.
export const VIDEO_CHUNK_MAX_CHARS = 140;
const MIN_TAIL_CHARS = 15;

function splitLongClause(clause: string, maxLen: number): string[] {
  const words = clause.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && next.length > maxLen) {
      out.push(cur);
      cur = w;
    } else {
      cur = next;
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function splitForVideoAvatar(
  text: string,
  maxLen: number = VIDEO_CHUNK_MAX_CHARS,
): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  // Clause boundaries: punctuation followed by whitespace, or a spaced dash.
  const clauses = clean
    .split(/(?<=[,;:])\s+|\s+(?=[—–-]\s)/)
    .map((c) => c.trim())
    .filter(Boolean)
    .flatMap((c) => (c.length > maxLen ? splitLongClause(c, maxLen) : [c]));

  // Greedily pack clauses up to maxLen.
  const chunks: string[] = [];
  let cur = "";
  for (const c of clauses) {
    const next = cur ? `${cur} ${c}` : c;
    if (cur && next.length > maxLen) {
      chunks.push(cur);
      cur = c;
    } else {
      cur = next;
    }
  }
  if (cur) chunks.push(cur);

  // Avoid a tiny trailing chunk (an extra render for 1-2 words).
  if (chunks.length > 1) {
    const last = chunks[chunks.length - 1];
    const prev = chunks[chunks.length - 2];
    if (last.length < MIN_TAIL_CHARS && prev.length + 1 + last.length <= Math.round(maxLen * 1.25)) {
      chunks.splice(chunks.length - 2, 2, `${prev} ${last}`);
    }
  }
  return chunks;
}
