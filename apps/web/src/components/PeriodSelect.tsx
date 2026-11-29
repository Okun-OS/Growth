/** Zeitraum-Auswahl (D17/C04): 7, 30, 90 Tage oder benutzerdefiniert. */
import { useState } from 'react';
import type { PeriodPreset } from '@okun/shared';
import type { usePeriod } from '../app/hooks';
import { Button, Modal, Input, Field } from './ui';

const LABEL: Record<PeriodPreset, string> = { '7d': 'Letzte 7 Tage', '30d': 'Letzte 30 Tage', '90d': 'Letzte 90 Tage', custom: 'Benutzerdefiniert' };

export function PeriodSelect({ value }: { value: ReturnType<typeof usePeriod> }) {
  const [custom, setCustom] = useState(false);
  const [from, setFrom] = useState(value.from ?? '');
  const [to, setTo] = useState(value.to ?? '');
  return (
    <>
      <label className="sr-only" htmlFor="period-select">
        Zeitraum
      </label>
      <select
        id="period-select"
        className="select"
        style={{ width: 'auto', minWidth: 190, borderRadius: 12 }}
        value={value.preset}
        onChange={(e) => {
          const v = e.target.value as PeriodPreset;
          if (v === 'custom') setCustom(true);
          else value.setPeriod(v);
        }}
      >
        {(['7d', '30d', '90d', 'custom'] as const).map((p) => (
          <option key={p} value={p}>
            {p === 'custom' && value.preset === 'custom' && value.from ? `${value.from} – ${value.to}` : LABEL[p]}
          </option>
        ))}
      </select>
      <Modal
        open={custom}
        onClose={() => setCustom(false)}
        title="Zeitraum wählen"
        footer={
          <>
            <Button onClick={() => setCustom(false)}>Abbrechen</Button>
            <Button
              variant="primary"
              disabled={!from || !to || from > to}
              onClick={() => {
                value.setPeriod('custom', { from, to });
                setCustom(false);
              }}
            >
              Übernehmen
            </Button>
          </>
        }
      >
        <div className="grid grid--2">
          <Field label="Von">{(p) => <Input {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="Bis">{(p) => <Input {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          Verglichen wird mit dem gleich langen Vorzeitraum. Tage werden in der Zeitzone deines Unternehmens gezählt.
        </p>
      </Modal>
    </>
  );
}
