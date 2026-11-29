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

/**
 * Growth rule for the next chunk in an answer: an RTX 4090 renders ~2.4x faster than
 * real time, so a chunk up to ~2.2x the length of the one playing now is ready before
 * that one ends. Starting short and growing keeps the first seam silent.
 */
export const VIDEO_CHUNK_GROWTH = 2.2;
export const VIDEO_CHUNK_MIN_CHARS = 50;

export function nextChunkLimit(prevChunkLen: number): number {
  if (prevChunkLen <= 0) return VIDEO_CHUNK_MAX_CHARS;
  return Math.max(
    VIDEO_CHUNK_MIN_CHARS,
    Math.min(VIDEO_CHUNK_MAX_CHARS, Math.round(prevChunkLen * VIDEO_CHUNK_GROWTH)),
  );
}

/**
 * Splits text into chunks whose sizes grow from the previous chunk of the same answer
 * (prevChunkLen; 0 for the first sentence of an answer, which the persona keeps short).
 */
export function splitProgressive(text: string, prevChunkLen: number): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, " ").trim();
  let prev = prevChunkLen;
  while (rest) {
    const limit = nextChunkLimit(prev);
    const pieces = splitForVideoAvatar(rest, limit);
    if (pieces.length === 0) break;
    const head = pieces[0];
    out.push(head);
    prev = head.length;
    rest = rest.slice(rest.indexOf(head) + head.length).trim();
  }
  return out;
}
