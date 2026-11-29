import { useEffect, useState } from "react";

/** True after `idleMs` without mouse movement; moving the mouse shows the cursor again. */
export function useIdleCursorHidden(idleMs: number = 2000): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let timer = window.setTimeout(() => setHidden(true), idleMs);
    const onMove = () => {
      setHidden(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHidden(true), idleMs);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("pointerdown", onMove);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("pointerdown", onMove);
    };
  }, [idleMs]);
  return hidden;
}
