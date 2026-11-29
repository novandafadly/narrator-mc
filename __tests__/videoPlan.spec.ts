import { describe, expect, test } from "@jest/globals";
import {
  VideoClipCache,
  buildPrefetchPlan,
  clipKey,
  planVideoClips,
  splitScriptedText,
} from "../src/features/videoAvatar/videoPlan";

describe("videoPlan", () => {
  test("splitScriptedText keeps the leading emotion tag on every sentence", () => {
    expect(splitScriptedText("[relaxed] Satu dua. Tiga empat!")).toEqual([
      "[relaxed] Satu dua.",
      "[relaxed] Tiga empat!",
    ]);
    expect(splitScriptedText("Tanpa tag.")).toEqual(["[happy] Tanpa tag."]);
  });

  test("planVideoClips chains previous/next text like the live chat path", () => {
    const plan = planVideoClips(["[happy] Halo, Bapak dan Ibu!", "[happy] Senang bertemu."]);
    expect(plan.map((c) => c.text)).toEqual(["Halo, Bapak dan Ibu!", "Senang bertemu."]);
    expect(plan[0].previousText).toBe("");
    expect(plan[1].previousText).toBe("Halo, Bapak dan Ibu!");
    expect(plan[0].emotion.toLowerCase()).toBe("happy");
  });

  test("prefetch plan covers fillers and all MC segments", () => {
    const plan = buildPrefetchPlan();
    expect(plan.length).toBeGreaterThan(6);
    expect(plan.some((c) => c.text.startsWith("Hmm"))).toBe(true);
    expect(plan.some((c) => c.text.includes("Selamat pagi"))).toBe(true);
  });

  test("cache keys ignore case of emotion and extra whitespace; LRU bound", () => {
    expect(clipKey("a  b", "Happy")).toBe(clipKey("a b", "happy"));
    const cache = new VideoClipCache(2);
    cache.set("x", "happy", new Blob(["1"]));
    cache.set("y", "happy", new Blob(["2"]));
    cache.set("z", "happy", new Blob(["3"]));
    expect(cache.size).toBe(2);
    expect(cache.has("x", "happy")).toBe(false);
    expect(cache.get("z", "HAPPY")).toBeDefined();
  });
});
