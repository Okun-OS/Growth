#!/usr/bin/env node
/**
 * Erzeugt docs/FUNKTIONSMATRIX.md aus
 *  (a) dem Textauszug des Masterkonzepts (Funktions-IDs, Titel, Seiten) und
 *  (b) docs/funktionsstatus.json (Modul, Status, Umsetzung, Tests, Hinweise je ID oder ID-Bereich).
 * Die Produktunterlagen werden nur gelesen, nie verändert.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const extract = readFileSync(path.join(root, 'OKUN_Growth_Development_Package/01_Produktkonzept/Masterkonzept_Textauszug.md'), 'utf8');
const statusFile = path.join(root, 'docs/funktionsstatus.json');
const status = JSON.parse(readFileSync(statusFile, 'utf8'));

const PREFIXES = ['SA', 'LC', 'WA', 'API', 'AI', 'D', 'K', 'C', 'E', 'P', 'S', 'F', 'L', 'A', 'U', 'I', 'B', 'O', 'T'];
const ID_RE = new RegExp(`^(${PREFIXES.join('|')})(\\d{2})(\\.\\d)?$`);
const INLINE_RE = /^(AI|API)(\d{2}) – (.+)$/;

const entries = new Map();
let page = 0;
const lines = extract.split('\n').map((l) => l.trim());
for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  const pm = line.match(/^# PDF-Seite (\d+)/);
  if (pm) {
    page = Number(pm[1]);
    continue;
  }
  let id = null;
  let title = null;
  const inline = line.match(INLINE_RE);
  if (inline) {
    id = `${inline[1]}${inline[2]}`;
    title = inline[3];
  } else {
    const m = line.match(ID_RE);
    if (m) {
      id = line;
      title = lines[i + 1] ?? '';
    }
  }
  if (!id || !title) continue;
  const prev = entries.get(id);
  if (prev) {
    if (!prev.pages.includes(page)) prev.pages.push(page);
    prev.title = title; // spätere Präzisierung hat Vorrang
  } else {
    entries.set(id, { id, title, pages: [page] });
  }
}

function idKey(id) {
  const m = id.match(/^([A-Z]+)(\d{2})(?:\.(\d))?$/);
  return { prefix: m[1], num: Number(m[2]), sub: Number(m[3] ?? 0) };
}

function expand(rangeKey) {
  // "D01-D06" oder "D01"
  const [a, b] = rangeKey.split('-');
  if (!b) return [a];
  const ka = idKey(a);
  const kb = idKey(b);
  const out = [];
  for (let n = ka.num; n <= kb.num; n++) out.push(`${ka.prefix}${String(n).padStart(2, '0')}`);
  return out;
}

const statusById = new Map();
for (const [key, val] of Object.entries(status.items)) {
  for (const id of expand(key)) {
    for (const e of entries.values()) {
      if (e.id === id || e.id.startsWith(`${id}.`)) statusById.set(e.id, { ...(statusById.get(e.id) ?? {}), ...val });
    }
  }
}

const GROUPS = [
  ['D', 'Dashboard & Growth AI (S. 9–19)'],
  ['K', 'Kampagnenübersicht (S. 20–22)'],
  ['C', 'Kampagnen-Workspace (S. 23–27)'],
  ['E', 'Kampagnenerstellung (S. 28–33)'],
  ['P', 'Kampagnenplattform, Anzeigenmanager & Publishing (S. 34–35, 64–70)'],
  ['S', 'Creative Studio (S. 36, 41–47)'],
  ['F', 'Leadformular- & Quiz-Builder (S. 37, 48–54)'],
  ['L', 'KI-Landingpage-Builder (S. 38, 55–61)'],
  ['A', 'Growth Autopilot, Tracking & Optimierung (S. 39, 62–63)'],
  ['T', 'Technischer Freigabeplan (S. 40)'],
  ['LC', 'Lead Center (S. 71–77)'],
  ['WA', 'KI-WhatsApp-Setter (S. 78–84)'],
  ['U', 'Unternehmensprofil & Wissensbasis (S. 85–91)'],
  ['I', 'Integrationscenter (S. 92–98)'],
  ['B', 'Abrechnung & Preismodelle (S. 99–101)'],
  ['O', 'Kunden-Onboarding (S. 102–107)'],
  ['SA', 'Superadmin (S. 108–113)'],
  ['AI', 'KI-Modelle & API (S. 117–120)'],
  ['API', 'Externe APIs (S. 121–125)'],
];

const LABEL = {
  umgesetzt: '✅ umgesetzt',
  teilweise: '🟡 teilweise',
  simuliert: '🧪 Testadapter',
  offen: '⬜ offen',
  blockiert: '⛔ blockiert',
  dokumentiert: '📄 dokumentiert',
};

const counts = {};
let md = `# Funktionsmatrix OKUN Growth\n\n`;
md += `Automatisch erzeugt aus dem Textauszug des Masterkonzepts V0.25 und \`docs/funktionsstatus.json\` (\`pnpm matrix\`). Stand: ${status.updated}.\n\n`;
md += `**Statuslegende:** ✅ umgesetzt (Daten, Logik, UI bzw. API und Tests vorhanden) · 🟡 teilweise (Kern vorhanden, Lücken in „Hinweis“) · 🧪 Testadapter (vollständige Kette, externe Anbindung nur simuliert bzw. ohne Live-Zugang) · ⛔ blockiert (externer Zugang/Entscheidung fehlt) · 📄 dokumentiert (Prozess-/Freigabepunkt, keine Software) · ⬜ offen (noch nicht umgesetzt).\n\n`;
md += `Ein Testadapter ist kein Nachweis einer funktionierenden Produktionsintegration.\n\n`;

const summaryRows = [];
for (const [prefix, label] of GROUPS) {
  const list = [...entries.values()].filter((e) => idKey(e.id).prefix === prefix).sort((a, b) => idKey(a.id).num - idKey(b.id).num || idKey(a.id).sub - idKey(b.id).sub);
  if (!list.length) continue;
  const local = {};
  md += `## ${label}\n\n| ID | Funktion | Seite(n) | Modul | Status | Umsetzung | Tests | Hinweis |\n|---|---|---|---|---|---|---|---|\n`;
  for (const e of list) {
    const s = statusById.get(e.id) ?? { status: 'offen' };
    const st = s.status ?? 'offen';
    counts[st] = (counts[st] ?? 0) + 1;
    local[st] = (local[st] ?? 0) + 1;
    const esc = (v) => String(v ?? '').replace(/\|/g, '\\|');
    md += `| ${e.id} | ${esc(e.title)} | ${e.pages.join(', ')} | ${esc(s.module)} | ${LABEL[st] ?? st} | ${esc(s.impl)} | ${esc(s.tests)} | ${esc(s.note)} |\n`;
  }
  md += '\n';
  summaryRows.push(`| ${label} | ${list.length} | ${Object.entries(local).map(([k, v]) => `${LABEL[k] ?? k}: ${v}`).join(' · ')} |`);
}

const total = [...entries.values()].length;
const summary = `## Zusammenfassung\n\n${total} Funktions-IDs erkannt. ${Object.entries(counts).map(([k, v]) => `${LABEL[k] ?? k}: ${v}`).join(' · ')}\n\n| Bereich | IDs | Status |\n|---|---|---|\n${summaryRows.join('\n')}\n\n`;
md = md.replace('Ein Testadapter ist kein Nachweis einer funktionierenden Produktionsintegration.\n\n', `Ein Testadapter ist kein Nachweis einer funktionierenden Produktionsintegration.\n\n${summary}`);

writeFileSync(path.join(root, 'docs/FUNKTIONSMATRIX.md'), md);
console.log(`FUNKTIONSMATRIX.md erzeugt: ${total} IDs`, counts);
