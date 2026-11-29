/**
 * Schutz vor Verlust ungespeicherter Änderungen (D01, C01, S05, F08, L05).
 * Editoren melden ihren „dirty“-Zustand; Navigation fragt dann nach.
 */
import { useEffect } from 'react';

const dirtySources = new Set<string>();

export function confirmLeaveIfDirty(): boolean {
  if (dirtySources.size === 0) return true;
  return window.confirm('Es gibt ungespeicherte Änderungen. Möchtest du die Seite trotzdem verlassen?');
}

export function useUnsavedChanges(key: string, dirty: boolean) {
  useEffect(() => {
    if (dirty) dirtySources.add(key);
    else dirtySources.delete(key);
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtySources.size > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      dirtySources.delete(key);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [key, dirty]);
}
