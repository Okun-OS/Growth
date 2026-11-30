/**
 * Feldzuordnung (I24, I25): Quell- und Zielfelder, Pflichtfelder, Statusmapping, Richtung, führendes System und
 * Konfliktregel; Vorschau mit Testdatensatz (jüngster Testlead oder gekennzeichnete Beispieldaten).
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { apiGet } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Badge, Button, Field, Input, Modal, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import type { FieldMappingData, MappingConfig } from './types';

const DIRECTION: Record<MappingConfig['direction'], string> = { to_external: 'Nur ausgehend (OKUN → CRM)', from_external: 'Nur eingehend (CRM → OKUN)', bidirectional: 'Beidseitig' };
const CONFLICT: Record<MappingConfig['conflictRule'], string> = { manual_review: 'Konflikte zur Prüfung vorlegen', leading_system_wins: 'Führendes System gewinnt (je Feld)', newest_wins: 'Neueste Änderung gewinnt' };

export function FieldMappingModal({ connectionId, title, onClose, canEdit }: { connectionId: string; title: string; onClose: () => void; canEdit: boolean }) {
  const q = useQuery({ queryKey: ['field-mapping', connectionId], queryFn: () => apiGet<FieldMappingData>(`/api/integrations/${connectionId}/field-mapping`) });
  return (
    <Modal open onClose={onClose} wide title={`Feldzuordnung: ${title}`}>
      {!q.data ? <Skeleton height={320} /> : <Editor data={q.data} onClose={onClose} canEdit={canEdit} />}
    </Modal>
  );
}

function Editor({ data, onClose, canEdit }: { data: FieldMappingData; onClose: () => void; canEdit: boolean }) {
  const [object, setObject] = useState<'contact' | 'deal'>('contact');
  const [cfg, setCfg] = useState<Record<'contact' | 'deal', MappingConfig>>({ contact: data.contact, deal: data.deal });
  const save = useActionMutation('integration.saveFieldMapping', { invalidate: [['field-mapping', data.connection.id], ['integration-center']], onSuccess: onClose });
  const c = cfg[object];
  const set = (patch: Partial<MappingConfig>) => setCfg({ ...cfg, [object]: { ...c, ...patch } });
  const sources = data.sources[object];
  const sample = data.sample[object];
  const preview = useMemo(() => {
    const out: Record<string, string> = {};
    const missing: string[] = [];
    for (const m of c.mappings) {
      let v = sample[m.source];
      if (object === 'deal' && m.source === 'stage') v = c.statusMapping[String(v)] || String(v ?? '');
      const s = v === undefined || v === null ? '' : String(v);
      out[m.target || '(ohne Ziel)'] = s;
      if (m.required && !s) missing.push(m.target || m.source);
    }
    return { out, missing };
  }, [c, sample, object]);
  const targets = c.mappings.map((m) => m.target.trim().toLowerCase());
  const dup = targets.some((t, i) => t && targets.indexOf(t) !== i);
  const emptyTarget = c.mappings.some((m) => !m.target.trim());
  const needsKey = object === 'contact' && !c.mappings.some((m) => m.source === 'email' || m.source === 'phone');
  const ro = !canEdit;
  return (
    <div className="stack" style={{ gap: 14 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <Segmented label="Objekt" value={object} options={[{ value: 'contact', label: 'Kontakte' }, { value: 'deal', label: 'Deals & Status' }]} onChange={setObject} />
        {c.saved ? <Badge tone="success">gespeichert</Badge> : <Badge tone="neutral">Standardzuordnung – noch nicht gespeichert</Badge>}
      </div>
      <div className="grid grid--2">
        <Field label="Synchronisierungsrichtung">
          {(p) => (
            <Select {...p} value={c.direction} disabled={ro} onChange={(e) => set({ direction: e.target.value as MappingConfig['direction'] })}>
              {Object.entries(DIRECTION).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Konfliktregel">
          {(p) => (
            <Select {...p} value={c.conflictRule} disabled={ro} onChange={(e) => set({ conflictRule: e.target.value as MappingConfig['conflictRule'] })}>
              {Object.entries(CONFLICT).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      {c.direction !== 'to_external' ? (
        <Notice tone="warning">Eingehende Synchronisierung (CRM → OKUN) wird mit dem jeweiligen Live-Adapter aktiv. Bis dahin überträgt OKUN Growth bei „nur eingehend“ nichts und bei „beidseitig“ nur Felder mit führendem System OKUN.</Notice>
      ) : null}
      <div className="table-wrap">
        <table className="table ic-maptable">
          <thead>
            <tr>
              <th scope="col">OKUN-Feld</th>
              <th scope="col">Zielfeld im CRM</th>
              <th scope="col">Pflicht</th>
              <th scope="col">Führend</th>
              <th scope="col" aria-label="Entfernen" />
            </tr>
          </thead>
          <tbody>
            {c.mappings.map((m, i) => (
              <tr key={i}>
                <td>
                  <Select aria-label={`OKUN-Feld ${i + 1}`} value={m.source} disabled={ro} onChange={(e) => set({ mappings: c.mappings.map((x, j) => (j === i ? { ...x, source: e.target.value } : x)) })}>
                    {sources.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                </td>
                <td>
                  <Input aria-label={`Zielfeld ${i + 1}`} value={m.target} maxLength={80} readOnly={ro} onChange={(e) => set({ mappings: c.mappings.map((x, j) => (j === i ? { ...x, target: e.target.value } : x)) })} />
                </td>
                <td>
                  <input type="checkbox" aria-label={`Pflichtfeld ${i + 1}`} checked={m.required} disabled={ro} onChange={(e) => set({ mappings: c.mappings.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) })} />
                </td>
                <td>
                  <Select aria-label={`Führendes System ${i + 1}`} value={m.leading} disabled={ro} onChange={(e) => set({ mappings: c.mappings.map((x, j) => (j === i ? { ...x, leading: e.target.value as 'okun' | 'external' } : x)) })}>
                    <option value="okun">OKUN Growth</option>
                    <option value="external">CRM</option>
                  </Select>
                </td>
                <td>
                  {!ro ? <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Zeile ${i + 1} entfernen`} onClick={() => set({ mappings: c.mappings.filter((_, j) => j !== i) })} /> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!ro && c.mappings.length < 40 ? (
        <Button size="sm" variant="ghost" icon={<Plus size={14} />} onClick={() => set({ mappings: [...c.mappings, { source: sources[0]!.key, target: '', required: false, leading: 'okun' }] })}>
          Feld hinzufügen
        </Button>
      ) : null}
      {object === 'deal' ? (
        <div>
          <span className="field__label">Statusmapping (OKUN-Phase → Phase im CRM)</span>
          <div className="ic-statusmap">
            {data.stages.map((s) => (
              <Field key={s.key} label={s.label}>
                {(p) => <Input {...p} value={c.statusMapping[s.key] ?? ''} placeholder={s.key} readOnly={ro} onChange={(e) => set({ statusMapping: { ...c.statusMapping, [s.key]: e.target.value } })} />}
              </Field>
            ))}
          </div>
        </div>
      ) : null}
      <div className="ic-preview">
        <strong className="small">
          Vorschau mit {data.sample.kind === 'test_lead' ? 'deinem jüngsten Testlead' : 'Beispieldaten (fiktiv)'}
        </strong>
        <pre>{JSON.stringify(preview.out, null, 2)}</pre>
        {preview.missing.length ? <p className="small text-warning">Pflichtfeld ohne Wert: {preview.missing.join(', ')} – ein solcher Datensatz würde nicht übertragen.</p> : null}
      </div>
      {dup ? <Notice tone="error">Zielfelder sind doppelt belegt.</Notice> : null}
      {needsKey ? <Notice tone="error">Mindestens E-Mail oder Telefon muss zugeordnet sein, damit Dubletten erkannt werden.</Notice> : null}
      {canEdit ? (
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={dup || emptyTarget || needsKey || !c.mappings.length}
            onClick={() => save.mutate({ connectionId: data.connection.id, object, direction: c.direction, conflictRule: c.conflictRule, mappings: c.mappings.map((m) => ({ ...m, target: m.target.trim() })), statusMapping: Object.fromEntries(Object.entries(c.statusMapping).filter(([, v]) => v.trim())) })}
          >
            {object === 'contact' ? 'Kontakt-Zuordnung speichern' : 'Deal-Zuordnung speichern'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
