/**
 * LC23: Lead manuell anlegen oder CSV importieren – mit Feldmapping, Vorschau, Dublettenprüfung
 * (serverseitig) und Fehlerliste. Manuelle Leads und Importe werden nicht automatisch abgerechnet.
 */
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage, newIdempotencyKey, runAction } from '../../app/api';
import { useActionMutation } from '../../app/hooks';
import { Button, Field, Input, Modal, Notice, Textarea } from '../../components/ui';

type Campaign = { id: string; name: string; status: string };

export function ManualLeadModal({ open, onClose, campaigns }: { open: boolean; onClose: () => void; campaigns: Campaign[] }) {
  const empty = { firstName: '', lastName: '', email: '', phone: '', company: '', jobTitle: '', city: '', campaignId: '', note: '' };
  const [f, setF] = useState(empty);
  const create = useActionMutation('lead.createManual', {
    invalidate: [['leads'], ['leads-summary']],
    onSuccess: () => {
      setF(empty);
      onClose();
    },
  });
  const valid = Boolean(f.email.trim() || f.phone.trim() || f.firstName.trim() || f.lastName.trim());
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Lead manuell anlegen"
      wide
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            variant="primary"
            loading={create.isPending}
            disabled={!valid}
            onClick={() =>
              create.mutate({
                firstName: f.firstName,
                lastName: f.lastName,
                email: f.email.trim() || null,
                phone: f.phone.trim() || null,
                company: f.company,
                jobTitle: f.jobTitle,
                city: f.city,
                campaignId: f.campaignId || null,
                note: f.note.trim() || undefined,
              })
            }
          >
            Lead anlegen
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="grid grid--2">
          <Field label="Vorname">{(p) => <Input {...p} value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} />}</Field>
          <Field label="Nachname">{(p) => <Input {...p} value={f.lastName} onChange={(e) => setF({ ...f, lastName: e.target.value })} />}</Field>
          <Field label="E-Mail">{(p) => <Input {...p} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />}</Field>
          <Field label="Telefon">{(p) => <Input {...p} type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />}</Field>
          <Field label="Unternehmen">{(p) => <Input {...p} value={f.company} onChange={(e) => setF({ ...f, company: e.target.value })} />}</Field>
          <Field label="Rolle">{(p) => <Input {...p} value={f.jobTitle} onChange={(e) => setF({ ...f, jobTitle: e.target.value })} />}</Field>
          <Field label="Ort">{(p) => <Input {...p} value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} />}</Field>
          <Field label="Kampagne (optional)">
            {(p) => (
              <select {...p} className="select" value={f.campaignId} onChange={(e) => setF({ ...f, campaignId: e.target.value })}>
                <option value="">Keine Zuordnung</option>
                {campaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Notiz (optional)">{(p) => <Textarea {...p} rows={2} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
        <p className="muted small">Manuell angelegte Leads werden nicht automatisch abgerechnet. Dubletten werden über E-Mail und Telefon erkannt.</p>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- CSV-Import

const TARGETS = [
  { key: 'firstName', label: 'Vorname', guess: ['vorname', 'first name', 'firstname', 'first_name'] },
  { key: 'lastName', label: 'Nachname', guess: ['nachname', 'last name', 'lastname', 'last_name', 'name'] },
  { key: 'fullName', label: 'Vollständiger Name', guess: ['vollständiger name', 'full name', 'fullname', 'full_name'] },
  { key: 'email', label: 'E-Mail', guess: ['e-mail', 'email', 'mail', 'e_mail'] },
  { key: 'phone', label: 'Telefon', guess: ['telefon', 'phone', 'mobil', 'handy', 'tel', 'phone_number'] },
  { key: 'company', label: 'Unternehmen', guess: ['unternehmen', 'firma', 'company', 'company_name'] },
  { key: 'jobTitle', label: 'Rolle', guess: ['rolle', 'position', 'job title', 'jobtitle', 'job_title', 'titel'] },
  { key: 'city', label: 'Ort', guess: ['ort', 'stadt', 'city'] },
  { key: 'submittedAt', label: 'Eingangsdatum', guess: ['datum', 'date', 'created', 'created_time', 'eingang'] },
] as const;
type TargetKey = (typeof TARGETS)[number]['key'];

/** Einfacher CSV-Parser (RFC 4180, Anführungszeichen, Komma oder Semikolon). */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function ImportLeadsModal({ open, onClose, campaigns }: { open: boolean; onClose: () => void; campaigns: Campaign[] }) {
  const qc = useQueryClient();
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState('');
  const [mapping, setMapping] = useState<Record<number, TargetKey | ''>>({});
  const [campaignId, setCampaignId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ created: number; duplicates: number; errors: { row: number; message: string }[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const header = rows?.[0] ?? [];
  const body = useMemo(() => (rows ?? []).slice(1), [rows]);
  const mapped = Object.values(mapping).filter(Boolean) as TargetKey[];
  const hasContact = mapped.includes('email') || mapped.includes('phone');

  const reset = () => {
    setRows(null);
    setMapping({});
    setResult(null);
    setError(null);
    setFileName('');
  };

  const onFile = async (file: File) => {
    reset();
    if (file.size > 5 * 1024 * 1024) {
      setError('Die Datei ist größer als 5 MB.');
      return;
    }
    const text = await file.text();
    const parsed = parseCsv(text.replace(/^﻿/, ''));
    if (parsed.length < 2) {
      setError('Die Datei enthält keine Datenzeilen.');
      return;
    }
    setFileName(file.name);
    setRows(parsed);
    const m: Record<number, TargetKey | ''> = {};
    parsed[0]!.forEach((h, i) => {
      const n = h.trim().toLowerCase();
      const t = TARGETS.find((x) => (x.guess as readonly string[]).includes(n));
      m[i] = t && !Object.values(m).includes(t.key) ? t.key : '';
    });
    setMapping(m);
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    const objects = body.map((r) => {
      const o: Record<string, string> = {};
      Object.entries(mapping).forEach(([idx, key]) => {
        if (key && r[Number(idx)]?.trim()) o[key] = r[Number(idx)]!.trim().slice(0, 240);
      });
      if (o.fullName && !o.firstName && !o.lastName) {
        const parts = o.fullName.split(/\s+/);
        o.lastName = parts.pop() ?? '';
        o.firstName = parts.join(' ');
      }
      return o;
    });
    const total = { created: 0, duplicates: 0, errors: [] as { row: number; message: string }[] };
    try {
      for (let i = 0; i < objects.length; i += 1000) {
        const chunk = objects.slice(i, i + 1000);
        const r = await runAction<{ created: number; duplicates: number; errors: { row: number; message: string }[] }>('lead.import', { rows: chunk, campaignId: campaignId || null, sourceLabel: `CSV-Import ${fileName}`.slice(0, 120) }, newIdempotencyKey());
        total.created += r.data.created;
        total.duplicates += r.data.duplicates;
        total.errors.push(...r.data.errors.map((e) => ({ row: e.row + i, message: e.message })));
      }
      setResult(total);
      await qc.invalidateQueries({ queryKey: ['leads'] });
      await qc.invalidateQueries({ queryKey: ['leads-summary'] });
    } catch (err) {
      setError(`${errorMessage(err)}${total.created ? ` – bereits importiert: ${total.created}` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      title="Leads importieren (CSV)"
      wide
      footer={
        result ? (
          <Button variant="primary" onClick={() => { reset(); onClose(); }}>
            Fertig
          </Button>
        ) : (
          <>
            <Button onClick={() => { reset(); onClose(); }}>Abbrechen</Button>
            <Button variant="primary" loading={busy} disabled={!rows || !hasContact} onClick={() => void run()}>
              {body.length} Zeilen importieren
            </Button>
          </>
        )
      }
    >
      <div className="stack">
        {!rows ? (
          <>
            <label className="dropzone">
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
              <span>CSV-Datei auswählen (Komma oder Semikolon, UTF-8, max. 5 MB)</span>
            </label>
            <p className="muted small">Importierte Kontakte werden nicht automatisch abgerechnet. Bitte nur Daten importieren, für die eine Rechtsgrundlage besteht.</p>
          </>
        ) : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        {rows && !result ? (
          <>
            <p>
              <strong>{fileName}</strong> · {body.length} Datenzeilen. Ordne die Spalten zu:
            </p>
            <div className="table-wrap" style={{ maxHeight: 340, overflow: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Spalte</th>
                    <th scope="col">Zuordnung</th>
                    <th scope="col">Beispiel</th>
                  </tr>
                </thead>
                <tbody>
                  {header.map((h, i) => (
                    <tr key={i}>
                      <th scope="row" style={{ fontWeight: 500 }}>
                        {h || `Spalte ${i + 1}`}
                      </th>
                      <td>
                        <label className="sr-only" htmlFor={`map-${i}`}>
                          Zuordnung für {h}
                        </label>
                        <select id={`map-${i}`} className="select" value={mapping[i] ?? ''} onChange={(e) => setMapping({ ...mapping, [i]: e.target.value as TargetKey | '' })}>
                          <option value="">Nicht importieren</option>
                          {TARGETS.map((t) => (
                            <option key={t.key} value={t.key} disabled={mapped.includes(t.key) && mapping[i] !== t.key}>
                              {t.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="muted small">{body[0]?.[i] ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!hasContact ? <Notice tone="warning">Mindestens E-Mail oder Telefon muss zugeordnet sein.</Notice> : null}
            <Field label="Kampagne zuordnen (optional)">
              {(p) => (
                <select {...p} className="select" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                  <option value="">Keine Zuordnung</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </>
        ) : null}
        {result ? (
          <div className="stack">
            <Notice tone="info" title="Import abgeschlossen">
              {result.created} Leads angelegt, {result.duplicates} Dubletten erkannt, {result.errors.length} Zeilen übersprungen.
            </Notice>
            {result.errors.length ? (
              <div className="table-wrap" style={{ maxHeight: 200, overflow: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Zeile</th>
                      <th scope="col">Fehler</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.errors.map((e) => (
                      <tr key={e.row}>
                        <td className="num">{e.row + 1}</td>
                        <td>{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
