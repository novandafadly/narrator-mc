import { useContext, useEffect, useState } from "react";
import clsx from "clsx";
import { ChatContext } from "@/features/chat/chatContext";
import {
  READY_SEGMENTS,
  getNextSegmentIndex,
  markSegmentPlayed,
  subscribeSegmentCursor,
} from "@/features/segments/segmentCursor";

export type { ReadySegment } from "@/features/segments/segmentCursor";

export function QuickSegmentsBar() {
  const { chat: bot } = useContext(ChatContext);
  const [expanded, setExpanded] = useState(false);
  const [nextIndex, setNextIndex] = useState(0);

  useEffect(() => {
    setNextIndex(getNextSegmentIndex());
    return subscribeSegmentCursor(setNextIndex);
  }, []);

  const items = READY_SEGMENTS;
  const next = items[nextIndex];

  const play = (index: number) => {
    const seg = items[index];
    if (!seg) return;
    markSegmentPlayed(index);
    bot.speakDirect(seg.text, { audioUrl: seg.audioUrl });
  };

  return (
    <div className="mb-1.5 flex flex-wrap items-center justify-center gap-1.5">
      {next && (
        <button
          type="button"
          onClick={() => play(nextIndex)}
          title={`${next.description} (clicker: PageDown / →)`}
          className="rounded-full border border-emerald-300/50 bg-emerald-700/90 px-3.5 py-1 text-[11px] font-bold text-white shadow backdrop-blur-md hover:bg-emerald-600 active:scale-95 transition"
        >
          ▶ Berikutnya: {next.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="rounded-full border border-white/20 bg-slate-900/75 px-3 py-1 text-[11px] font-semibold text-slate-100 shadow backdrop-blur-md hover:bg-slate-800/90"
        title="Tampilkan semua segmen MC (untuk melompat atau mengulang)"
      >
        {expanded ? "Tutup ▾" : "Semua Segmen ▴"}
      </button>

      {expanded &&
        items.map((seg, index) => (
          <button
            key={seg.id}
            type="button"
            onClick={() => play(index)}
            title={seg.description}
            className={clsx(
              "rounded-full border px-3 py-1 text-[11px] font-semibold shadow backdrop-blur-md active:scale-95 transition",
              index === nextIndex
                ? "border-emerald-300/50 bg-emerald-900/80 text-emerald-100 hover:bg-emerald-700/90"
                : "border-sky-400/40 bg-sky-900/80 text-sky-100 hover:bg-sky-700/90",
            )}
          >
            {index + 1}. {seg.label}
          </button>
        ))}
    </div>
  );
}
