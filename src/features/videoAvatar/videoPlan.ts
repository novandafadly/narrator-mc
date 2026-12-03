import { textsToScreenplay } from "@/features/chat/messages";
import segments from "@/nara/segments.json";
import fillers from "@/nara/fillers.json";
import faq from "@/nara/faq.json";
import { cleanTalk } from "@/utils/cleanTalk";
import { splitProgressive } from "./splitSpeech";

/**
 * Splits pre-written MC text into sentences, keeping the leading [emotion] tag on each.
 * Shared by Chat.speakDirect and clip pre-rendering so both produce the same chunks.
 */
export function splitScriptedText(scriptedText: string): string[] {
  const trimmed = scriptedText.trim();
  if (!trimmed) return [];
  const tagMatch = trimmed.match(/^(\[[^\]]+\])\s*/);
  const leadingTag = tagMatch ? tagMatch[1] : "[happy]";
  const body = tagMatch ? trimmed.slice(tagMatch[0].length) : trimmed;
  const rawSentences = body
    .split(/(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (rawSentences.length > 0 ? rawSentences : [body]).map((s, idx) =>
    idx === 0 || !s.startsWith("[") ? `${leadingTag} ${s}` : s,
  );
}

export type PlannedClip = {
  text: string;
  emotion: string;
  previousText: string;
  nextText?: string;
};

/**
 * The exact /speak requests Chat sends for these sentences (same chunking and context),
 * so clips rendered ahead of time match what playback asks for.
 */
export function planVideoClips(taggedSentences: string[]): PlannedClip[] {
  const out: PlannedClip[] = [];
  let lastText = "";
  for (const screenplay of textsToScreenplay(taggedSentences)) {
    const text = cleanTalk({ ...screenplay.talk }).message.trim();
    const chunks = splitProgressive(text, lastText.length);
    chunks.forEach((chunk, i) => {
      out.push({
        text: chunk,
        emotion: String(screenplay.expression),
        previousText: lastText,
        nextText: chunks[i + 1],
      });
      lastText = chunk;
    });
  }
  return out;
}

export function clipKey(text: string, emotion?: string): string {
  return `${(emotion || "").toLowerCase()}|${text.replace(/\s+/g, " ").trim()}`;
}

/** In-memory cache of rendered clips (scripted segments, fillers) for instant playback. */
export class VideoClipCache {
  private clips = new Map<string, Blob>();

  constructor(private readonly maxClips = 240) {}

  get(text: string, emotion?: string): Blob | undefined {
    return this.clips.get(clipKey(text, emotion));
  }

  has(text: string, emotion?: string): boolean {
    return this.clips.has(clipKey(text, emotion));
  }

  set(text: string, emotion: string | undefined, blob: Blob): void {
    this.setByKey(clipKey(text, emotion), blob);
  }

  /** Adds a clip under a key built with clipKey() (used when restoring saved clips). */
  setByKey(key: string, blob: Blob): void {
    this.clips.delete(key);
    this.clips.set(key, blob);
    while (this.clips.size > this.maxClips) {
      const oldest = this.clips.keys().next().value;
      if (oldest === undefined) break;
      this.clips.delete(oldest);
    }
  }

  clear(): void {
    this.clips.clear();
  }

  get size(): number {
    return this.clips.size;
  }
}

export const FILLER_TEXTS: string[] = fillers as string[];

/** Clips worth rendering ahead of the show: fillers, then every MC segment, then FAQ answers. */
export function buildPrefetchPlan(): PlannedClip[] {
  const plan: PlannedClip[] = [];
  for (const filler of FILLER_TEXTS) {
    plan.push(...planVideoClips([filler]));
  }
  for (const seg of segments as { text?: string }[]) {
    if (seg.text) plan.push(...planVideoClips(splitScriptedText(seg.text)));
  }
  for (const entry of faq as { answer?: string }[]) {
    if (entry.answer) plan.push(...planVideoClips(splitScriptedText(entry.answer)));
  }
  return plan;
}
