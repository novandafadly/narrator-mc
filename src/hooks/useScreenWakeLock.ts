import { useEffect } from "react";

/**
 * Keeps the screen on while the page is visible (Screen Wake Lock API), so the operator
 * laptop and the projector never dim or sleep during the show. The browser drops the lock
 * when the tab is hidden; it is taken again when the tab is visible. No-op where unsupported.
 */
export function useScreenWakeLock(enabled: boolean = true) {
  useEffect(() => {
    if (!enabled || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = async () => {
      if (disposed || document.visibilityState !== "visible" || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request("screen");
      } catch (err) {
        // Denied (e.g. battery saver) or not allowed yet: retry on the next visibility change.
        console.warn("Screen wake lock unavailable:", err);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") void acquire();
    };

    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    // Some browsers only grant the lock after a user gesture.
    window.addEventListener("pointerdown", acquire);
    window.addEventListener("keydown", acquire);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerdown", acquire);
      window.removeEventListener("keydown", acquire);
      void lock?.release().catch(() => {});
    };
  }, [enabled]);
}
