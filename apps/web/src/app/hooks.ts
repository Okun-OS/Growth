import { useCallback } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { PeriodPreset } from '@okun/shared';
import { errorMessage, newIdempotencyKey, runAction, type ActionResult } from './api';
import { useToast } from '../components/ui';

/** Zeitraum (D17/C04/K-Zeitraum) im URL-Zustand – bleibt beim Navigieren und Teilen erhalten. */
export function usePeriod(defaultPreset: PeriodPreset = '30d') {
  const [params, setParams] = useSearchParams();
  const preset = (params.get('period') as PeriodPreset) || defaultPreset;
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  const setPeriod = useCallback(
    (p: PeriodPreset, range?: { from: string; to: string }) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set('period', p);
          if (p === 'custom' && range) {
            next.set('from', range.from);
            next.set('to', range.to);
          } else {
            next.delete('from');
            next.delete('to');
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  return { preset, from, to, setPeriod, query: { period: preset, from: preset === 'custom' ? from : undefined, to: preset === 'custom' ? to : undefined } };
}

/**
 * Aktion ausführen mit Toast, Fehleranzeige und Query-Invalidierung.
 * Der Idempotenzschlüssel wird pro Auslösung erzeugt; die Schaltfläche ist währenddessen gesperrt.
 */
export function useActionMutation<TInput = unknown, TData = unknown>(
  name: string,
  opts: { invalidate?: string[][]; successToast?: boolean | ((r: ActionResult<TData>) => string); onSuccess?: (r: ActionResult<TData>) => void } = {},
) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (input: TInput) => runAction<TData>(name, input, newIdempotencyKey()),
    onSuccess: async (r) => {
      for (const key of opts.invalidate ?? []) await qc.invalidateQueries({ queryKey: key });
      if (opts.successToast !== false) {
        toast.push({ tone: 'success', title: typeof opts.successToast === 'function' ? opts.successToast(r) : r.summary });
      }
      opts.onSuccess?.(r);
    },
    onError: (err) => toast.push({ tone: 'error', title: 'Nicht gespeichert', text: errorMessage(err) }),
  });
}
