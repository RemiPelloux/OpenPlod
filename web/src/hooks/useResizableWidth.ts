import { useCallback, useState } from "react";

export function useResizableWidth(
  key: string,
  defaultWidth: number,
  min: number,
  max: number,
) {
  const storageKey = `openplod.pane.${key}`;
  const [rawWidth, setRawWidth] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= min && saved <= max) return saved;
    } catch {
      /* ignore unavailable storage */
    }
    return defaultWidth;
  });

  const width = Math.min(max, Math.max(min, rawWidth));

  const update = useCallback(
    (next: number) => {
      const clamped = Math.round(Math.min(max, Math.max(min, next)));
      setRawWidth(clamped);
      try {
        localStorage.setItem(storageKey, String(clamped));
      } catch {
        /* ignore unavailable storage */
      }
    },
    [max, min, storageKey],
  );

  const reset = useCallback(() => {
    setRawWidth(defaultWidth);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* ignore unavailable storage */
    }
  }, [defaultWidth, storageKey]);

  return { width, setWidth: update, reset, min, max };
}
