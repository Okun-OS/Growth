/**
 * Gemeinsamer Entwurfs-Editor (F27, L27, L28): lokaler Zustand mit Verlauf (Undo/Redo, zusammengefasste
 * Tipp-Schritte), Autosave mit Revisionsschutz (Konflikt statt stillem Überschreiben), Sicherung beim
 * Verlassen und Tastenkürzel. Speichern läuft über die übergebene Aktion (Aktionsregister).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorMessage } from './api';
import { useUnsavedChanges } from './unsaved';
import { useToast } from '../components/ui';

export type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'conflict';

export function useDraftEditor<S>(opts: { key: string; initial: S; initialRevision: number; canEdit: boolean; save: (snap: S, expectedRevision: number) => Promise<number>; onSaved?: () => void }) {
  const toast = useToast();
  const latest = useRef<S>(opts.initial);
  const [snap, setSnap] = useState<S>(opts.initial);
  const past = useRef<S[]>([]);
  const future = useRef<S[]>([]);
  const lastCoalesce = useRef<{ key: string; at: number } | null>(null);
  const revision = useRef(opts.initialRevision);
  const editVersion = useRef(0);
  const savedVersion = useRef(0);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const timer = useRef<number | null>(null);
  const [save, setSave] = useState<SaveState>('saved');
  const saveFn = useRef(opts.save);
  saveFn.current = opts.save;
  const onSaved = useRef(opts.onSaved);
  onSaved.current = opts.onSaved;
  useUnsavedChanges(opts.key, save !== 'saved' && save !== 'conflict');

  const doSave = useCallback(async (): Promise<boolean> => {
    if (savedVersion.current === editVersion.current) return true;
    const v = editVersion.current;
    setSave('saving');
    try {
      revision.current = await saveFn.current(latest.current, revision.current);
      savedVersion.current = v;
      setSave(editVersion.current === v ? 'saved' : 'pending');
      onSaved.current?.();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'conflict') setSave('conflict');
      else {
        setSave('error');
        toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) });
      }
      return false;
    }
  }, [toast]);

  const flush = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = null;
    chain.current = chain.current.then(doSave, doSave);
    return chain.current;
  }, [doSave]);

  const schedule = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), 800);
  }, [flush]);

  useEffect(
    () => () => {
      if (savedVersion.current !== editVersion.current) void flush();
    },
    [flush],
  );

  const apply = useCallback(
    (s: S) => {
      latest.current = s;
      setSnap(s);
      editVersion.current += 1;
      setSave('pending');
      schedule();
    },
    [schedule],
  );

  const update = useCallback(
    (next: S | ((cur: S) => S), coalesceKey?: string) => {
      if (!opts.canEdit) return;
      const now = Date.now();
      const coalesce = coalesceKey && lastCoalesce.current?.key === coalesceKey && now - lastCoalesce.current.at < 1500;
      if (!coalesce) {
        past.current.push(latest.current);
        if (past.current.length > 80) past.current.shift();
      }
      lastCoalesce.current = coalesceKey ? { key: coalesceKey, at: now } : null;
      future.current = [];
      apply(typeof next === 'function' ? (next as (c: S) => S)(latest.current) : next);
    },
    [apply, opts.canEdit],
  );

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(latest.current);
    lastCoalesce.current = null;
    apply(prev);
  }, [apply]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(latest.current);
    lastCoalesce.current = null;
    apply(next);
  }, [apply]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  return { snap, update, undo, redo, canUndo: past.current.length > 0, canRedo: future.current.length > 0, save, flush, editedInSession: editVersion.current > 0 };
}
