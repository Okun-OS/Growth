/**
 * Verlauf für Undo/Redo (S30). Schnell aufeinanderfolgende Änderungen derselben Gruppe (z. B. ein Regler)
 * werden zu einem Schritt zusammengefasst; Zieh-Vorgänge legen genau einen Schritt an.
 */
import { useCallback, useState } from 'react';

interface HistoryState<T> {
  past: T[];
  present: T;
  future: T[];
  group: string | null;
  at: number;
}

const LIMIT = 100;
const MERGE_MS = 900;

export function useEditorHistory<T>(initial: T) {
  const [s, setS] = useState<HistoryState<T>>({ past: [], present: initial, future: [], group: null, at: 0 });

  /** Neue Änderung; gleiche Gruppe innerhalb kurzer Zeit = ein Schritt. */
  const set = useCallback((update: (prev: T) => T, group?: string) => {
    setS((st) => {
      const next = update(st.present);
      if (Object.is(next, st.present)) return st;
      const now = Date.now();
      if (group && st.group === group && now - st.at < MERGE_MS) return { ...st, present: next, future: [], at: now };
      return { past: [...st.past, st.present].slice(-LIMIT), present: next, future: [], group: group ?? null, at: now };
    });
  }, []);

  /** Änderung ohne eigenen Schritt (laufendes Ziehen nach `checkpoint`). */
  const replace = useCallback((update: (prev: T) => T) => setS((st) => ({ ...st, present: update(st.present) })), []);

  /** Aktuellen Stand als Rückgängig-Punkt sichern (vor einem Zieh-Vorgang). */
  const checkpoint = useCallback(() => setS((st) => ({ past: [...st.past, st.present].slice(-LIMIT), present: st.present, future: [], group: null, at: 0 })), []);

  const undo = useCallback(
    () =>
      setS((st) => (st.past.length ? { past: st.past.slice(0, -1), present: st.past[st.past.length - 1]!, future: [st.present, ...st.future], group: null, at: 0 } : st)),
    [],
  );
  const redo = useCallback(() => setS((st) => (st.future.length ? { past: [...st.past, st.present], present: st.future[0]!, future: st.future.slice(1), group: null, at: 0 } : st)), []);

  return { value: s.present, set, replace, checkpoint, undo, redo, canUndo: s.past.length > 0, canRedo: s.future.length > 0 };
}
