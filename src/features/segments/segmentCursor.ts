import segments from "@/nara/segments.json";

export interface ReadySegment {
  id: string;
  label: string;
  description: string;
  audioUrl?: string;
  text: string;
}

export const READY_SEGMENTS: ReadySegment[] = segments as ReadySegment[];

const STORAGE_KEY = "nara_next_segment_index";
const EVENT_NAME = "nara-segment-cursor";

/** Index of the segment that plays after `playedIndex`; wraps to 0 after the last one. */
export function nextIndexAfter(playedIndex: number, total: number): number {
  if (total <= 0) return 0;
  return (playedIndex + 1) % total;
}

export function clampIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.floor(index), total - 1);
}

/** Which MC segment the clicker's "next" button plays. Kept across reloads. */
export function getNextSegmentIndex(): number {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return clampIndex(raw === null ? 0 : Number(raw), READY_SEGMENTS.length);
  } catch {
    return 0;
  }
}

export function setNextSegmentIndex(index: number): void {
  const value = clampIndex(index, READY_SEGMENTS.length);
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // storage unavailable: cursor still updates for this page
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: value }));
}

export function subscribeSegmentCursor(handler: (index: number) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<number>).detail);
  window.addEventListener(EVENT_NAME, listener);
  return () => window.removeEventListener(EVENT_NAME, listener);
}

/** Records that segment `index` was played, so "next" moves to the one after it. */
export function markSegmentPlayed(index: number): void {
  setNextSegmentIndex(nextIndexAfter(index, READY_SEGMENTS.length));
}
