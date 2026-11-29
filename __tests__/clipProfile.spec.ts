import { describe, expect, test, beforeEach } from "@jest/globals";

const saved = new Map<string, Map<string, Blob>>();
jest.mock("../src/features/videoAvatar/clipStore", () => ({
  loadProfileClips: async (profile: string) => {
    for (const key of Array.from(saved.keys())) if (key !== profile) saved.delete(key);
    return new Map(saved.get(profile) ?? []);
  },
  saveClip: async (profile: string, text: string, emotion: string | undefined, blob: Blob) => {
    const { clipKey } = jest.requireActual("../src/features/videoAvatar/videoPlan") as any;
    if (!saved.has(profile)) saved.set(profile, new Map());
    saved.get(profile)!.set(clipKey(text, emotion), blob);
  },
  getLastProfile: () => localStorage.getItem("p") || "",
  setLastProfile: (p: string) => localStorage.setItem("p", p),
}));

jest.mock("../src/utils/config", () => ({
  config: (key: string) => (key === "video_avatar_enabled" ? "true" : ""),
  updateConfig: async () => {},
}));

import { VideoAvatarController } from "../src/features/videoAvatar/videoAvatarController";

describe("clip profile persistence", () => {
  beforeEach(() => {
    saved.clear();
    localStorage.clear();
  });

  test("prefetched clips are restored after a reload for the same profile only", async () => {
    const ctrl = new VideoAvatarController();
    await ctrl.useClipProfile("profA");
    const blob = new Blob(["video"], { type: "video/mp4" });
    jest.spyOn(ctrl, "fetchSpeakVideo").mockResolvedValue(blob);
    await ctrl.prefetchClips(
      [{ text: "Halo semua.", emotion: "happy", previousText: "" }],
      "https://pod",
    );
    await new Promise((r) => setTimeout(r, 0));

    const reloaded = new VideoAvatarController();
    await reloaded.restoreSavedClips();
    expect(reloaded.clipCache.get("Halo semua.", "happy")).toBe(blob);
    expect(reloaded.getState().cachedClips).toBe(1);

    await reloaded.useClipProfile("profB");
    expect(reloaded.clipCache.size).toBe(0);
  });
});
