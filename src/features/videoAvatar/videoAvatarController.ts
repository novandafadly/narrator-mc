import { config } from "@/utils/config";
import { PlannedClip, VideoClipCache } from "./videoPlan";
import { getLastProfile, loadProfileClips, saveClip, setLastProfile } from "./clipStore";

export interface VideoAvatarHealth {
  ok: boolean;
  status?: string;
  engine?: string;
  avatar?: string;
  gpu?: string;
  hasIdle?: boolean;
  /** Fingerprint of photo + voice + video settings; clips are saved per profile. */
  clipProfile?: string;
  latencyMs?: number;
  error?: string;
  checkedAt: number;
}

export interface VideoAvatarState {
  isPlaying: boolean;
  isFetching: boolean;
  lastHealth: VideoAvatarHealth | null;
  lastError: string | null;
  /** Clips rendered ahead of time and held in memory (fillers, MC segments). */
  cachedClips: number;
  prefetching: boolean;
}

export type VideoPlayerHandler = {
  play: (blob: Blob) => Promise<void>;
  stop: () => void;
};

type StateListener = (state: VideoAvatarState) => void;

/**
 * Normalizes a Video Avatar server base URL (trims whitespace and trailing slashes).
 * Returns empty string if empty or not http(s).
 */
export function normalizeVideoAvatarUrl(raw: string | undefined | null): string {
  if (!raw) return "";
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed)) {
    return "";
  }
  return trimmed;
}

export function buildHealthUrl(baseUrl: string): string {
  const normalized = normalizeVideoAvatarUrl(baseUrl);
  return normalized ? `${normalized}/health` : "";
}

export function buildSpeakUrl(baseUrl: string): string {
  const normalized = normalizeVideoAvatarUrl(baseUrl);
  return normalized ? `${normalized}/speak` : "";
}

export function buildIdleUrl(baseUrl: string): string {
  const normalized = normalizeVideoAvatarUrl(baseUrl);
  return normalized ? `${normalized}/idle` : "";
}

export function buildPosterUrl(baseUrl: string): string {
  const normalized = normalizeVideoAvatarUrl(baseUrl);
  return normalized ? `${normalized}/poster` : "";
}

/**
 * Asks the web server which Video Avatar URL the GPU pod registered last
 * (see src/pages/api/ditto-url.ts). Returns null when nothing is registered or the
 * endpoint is unavailable (e.g. local dev without it).
 */
export async function fetchRegisteredServerUrl(): Promise<string | null> {
  for (const path of ["/ditto-url", "/api/ditto-url"]) {
    try {
      const res = await fetch(path, { cache: "no-store" });
      if (!res.ok) continue;
      const data = await res.json();
      const url = normalizeVideoAvatarUrl(data?.url);
      if (url) return url;
    } catch {
      // try the next path
    }
  }
  return null;
}

/**
 * Controller for the photorealistic talking-head Video Avatar backend
 * (MuseTalk v1.5 + Edge TTS exposed via HTTPS, e.g. Cloudflare Tunnel).
 *
 * API Contract:
 * - GET  /health -> { status: "ok", avatar: "nara_hijab", gpu: "..." }
 * - POST /speak  -> JSON { text, voice, fps } -> video/mp4 (audio + synced lip-sync)
 */
export class VideoAvatarController {
  private activeControllers = new Set<AbortController>();
  // Identifies this browser tab to the server so clips of an answer the user has already
  // interrupted can be skipped there instead of blocking the GPU queue.
  private readonly clientId: string =
    typeof crypto !== "undefined" && typeof (crypto as any).randomUUID === "function"
      ? (crypto as any).randomUUID()
      : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  private player: VideoPlayerHandler | null = null;
  private listeners = new Set<StateListener>();
  private state: VideoAvatarState = {
    isPlaying: false,
    isFetching: false,
    lastHealth: null,
    lastError: null,
    cachedClips: 0,
    prefetching: false,
  };
  public readonly clipCache = new VideoClipCache();
  private prefetchGen = 0;
  private clipProfile = "";

  public getState(): VideoAvatarState {
    return { ...this.state };
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const snapshot = this.getState();
    this.listeners.forEach((fn) => fn(snapshot));
  }

  private patchState(patch: Partial<VideoAvatarState>) {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  public registerPlayer(handler: VideoPlayerHandler | null) {
    this.player = handler;
  }

  public getServerUrl(): string {
    return normalizeVideoAvatarUrl(config("video_avatar_url"));
  }

  public isEnabled(): boolean {
    return config("video_avatar_enabled") === "true";
  }

  public isActive(): boolean {
    return this.isEnabled() && this.getServerUrl() !== "";
  }

  public async checkHealth(
    customUrl?: string,
    timeoutMs: number = 8000,
  ): Promise<VideoAvatarHealth> {
    const baseUrl = normalizeVideoAvatarUrl(
      customUrl !== undefined ? customUrl : config("video_avatar_url"),
    );
    const checkedAt = Date.now();

    if (!baseUrl) {
      const result: VideoAvatarHealth = {
        ok: false,
        error: "URL server Video Avatar belum diisi atau tidak diawali http(s)://",
        checkedAt,
      };
      this.patchState({ lastHealth: result, lastError: result.error || null });
      return result;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = Date.now();

    try {
      const res = await fetch(buildHealthUrl(baseUrl), {
        method: "GET",
        signal: controller.signal,
      });
      const latencyMs = Date.now() - t0;

      if (!res.ok) {
        const result: VideoAvatarHealth = {
          ok: false,
          latencyMs,
          error: `HTTP ${res.status} dari /health`,
          checkedAt: Date.now(),
        };
        this.patchState({ lastHealth: result, lastError: result.error || null });
        return result;
      }

      let data: any = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }

      const ok = data?.status === "ok" || res.ok;
      const result: VideoAvatarHealth = {
        ok,
        status: data?.status ?? "ok",
        engine: data?.engine,
        avatar: data?.avatar,
        gpu: data?.gpu,
        hasIdle: Boolean(data?.has_idle),
        clipProfile: typeof data?.clip_profile === "string" ? data.clip_profile : undefined,
        latencyMs,
        error: ok ? undefined : `Status server tidak siap: ${String(data?.status)}`,
        checkedAt: Date.now(),
      };
      this.patchState({
        lastHealth: result,
        lastError: ok ? null : (result.error || null),
      });
      return result;
    } catch (err: any) {
      const isTimeout = err?.name === "AbortError";
      const result: VideoAvatarHealth = {
        ok: false,
        latencyMs: Date.now() - t0,
        error: isTimeout
          ? `Timeout (${Math.round(timeoutMs / 1000)} dtk) menghubungi server video`
          : (err?.message || String(err)),
        checkedAt: Date.now(),
      };
      this.patchState({ lastHealth: result, lastError: result.error || null });
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Sends text to POST /speak and returns a video/mp4 Blob.
   * Multiple calls can run in parallel; calling stop() aborts all active fetches.
   */
  public async fetchSpeakVideo(
    text: string,
    options?: {
      voice?: string;
      fps?: number;
      emotion?: string;
      url?: string;
      signal?: AbortSignal;
      /** Text spoken just before / after this clip, so the TTS keeps a continuous intonation. */
      previousText?: string;
      nextText?: string;
      /** Answer number in this tab; newer answers make the server skip older queued clips. */
      streamId?: number;
      /** Pre-rendering: not cancelled by stop() and does not show errors in the panel. */
      background?: boolean;
    },
  ): Promise<Blob | null> {
    const cleanText = text.trim();
    if (!cleanText) return null;

    const baseUrl = normalizeVideoAvatarUrl(
      options?.url !== undefined ? options.url : config("video_avatar_url"),
    );
    if (!baseUrl) {
      const errMsg = "URL server Video Avatar kosong";
      this.patchState({ lastError: errMsg });
      throw new Error(errMsg);
    }

    const background = options?.background === true;
    const controller = new AbortController();
    if (!background) {
      this.activeControllers.add(controller);
      this.patchState({ isFetching: true });
    }

    const onExternalAbort = () => controller.abort();
    options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

    try {
      const payload: Record<string, any> = {
        text: cleanText,
        voice: options?.voice || config("video_avatar_voice") || "id-ID-GadisNeural",
        fps: options?.fps ?? 25,
      };
      if (options?.emotion) {
        payload.emotion = options.emotion.toLowerCase();
      }
      if (options?.previousText?.trim()) {
        payload.previous_text = options.previousText.trim();
      }
      if (options?.nextText?.trim()) {
        payload.next_text = options.nextText.trim();
      }
      if (typeof options?.streamId === "number") {
        payload.client_id = this.clientId;
        payload.stream_id = options.streamId;
      }

      const res = await fetch(buildSpeakUrl(baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        const msg = `Server Video Avatar /speak gagal (HTTP ${res.status})${errText ? `: ${errText.slice(0, 140)}` : ""}`;
        if (!background) this.patchState({ lastError: msg });
        throw new Error(msg);
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        return null;
      }

      if (!background) this.patchState({ lastError: null });
      return blob;
    } catch (err: any) {
      if (err?.name === "AbortError" || controller.signal.aborted) {
        return null;
      }
      const msg = err?.message || String(err);
      if (!background) this.patchState({ lastError: msg });
      throw err;
    } finally {
      options?.signal?.removeEventListener("abort", onExternalAbort);
      if (!background) {
        this.activeControllers.delete(controller);
        this.patchState({ isFetching: this.activeControllers.size > 0 });
      }
    }
  }

  /**
   * Renders clips ahead of time (one at a time, yielding to live requests) and keeps them
   * in memory so MC segments and filler lines play instantly. Returns clips now cached.
   */
  public async prefetchClips(items: PlannedClip[], url?: string): Promise<number> {
    const gen = ++this.prefetchGen;
    this.patchState({ prefetching: true });
    try {
      for (const item of items) {
        if (gen !== this.prefetchGen) break;
        if (this.clipCache.has(item.text, item.emotion)) continue;
        // Live answers first: wait while a real /speak is in flight.
        while (this.state.isFetching && gen === this.prefetchGen) {
          await new Promise((r) => setTimeout(r, 300));
        }
        if (gen !== this.prefetchGen) break;
        try {
          const blob = await this.fetchSpeakVideo(item.text, {
            emotion: item.emotion,
            previousText: item.previousText,
            nextText: item.nextText,
            url,
            background: true,
          });
          if (blob && gen === this.prefetchGen) {
            this.clipCache.set(item.text, item.emotion, blob);
            if (this.clipProfile) void saveClip(this.clipProfile, item.text, item.emotion, blob);
            this.patchState({ cachedClips: this.clipCache.size });
          }
        } catch (err) {
          console.warn("Video Avatar prefetch skipped:", err);
        }
      }
    } finally {
      if (gen === this.prefetchGen) {
        this.patchState({ prefetching: false, cachedClips: this.clipCache.size });
      }
    }
    return this.clipCache.size;
  }

  /** Drops cached clips (new server / voice) and stops any running prefetch. */
  public resetClipCache(): void {
    this.prefetchGen++;
    this.clipCache.clear();
    this.patchState({ prefetching: false, cachedClips: 0 });
  }

  /**
   * Switches the clip cache to `profile` (from /health): restores the clips saved in this
   * browser for it, so they play after a reload or while the GPU server is down.
   * A different profile (new photo or voice) starts empty.
   */
  public async useClipProfile(profile: string): Promise<void> {
    if (!profile || profile === this.clipProfile) return;
    this.resetClipCache();
    this.clipProfile = profile;
    setLastProfile(profile);
    const saved = await loadProfileClips(profile);
    if (this.clipProfile !== profile) return;
    saved.forEach((blob, key) => this.clipCache.setByKey(key, blob));
    this.patchState({ cachedClips: this.clipCache.size });
  }

  /** Restores the clips of the last profile used in this browser (no server needed). */
  public async restoreSavedClips(): Promise<void> {
    await this.useClipProfile(getLastProfile());
  }

  /**
   * Plays a talking-head video Blob on the active VideoAvatarViewer layer.
   */
  public async playBlob(blob: Blob): Promise<void> {
    if (!this.player) {
      return;
    }
    this.patchState({ isPlaying: true });
    try {
      await this.player.play(blob);
    } finally {
      this.patchState({ isPlaying: false });
    }
  }

  /**
   * Aborts all in-flight /speak requests and stops current video playback immediately,
   * returning the viewer smoothly to idle.
   */
  public stop(): void {
    this.activeControllers.forEach((controller) => {
      try {
        controller.abort();
      } catch {
        // ignore abort errors
      }
    });
    this.activeControllers.clear();

    try {
      this.player?.stop();
    } catch {
      // ignore player stop errors
    }

    this.patchState({ isPlaying: false, isFetching: false });
  }
}
