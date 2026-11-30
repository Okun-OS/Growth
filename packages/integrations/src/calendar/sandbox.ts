/**
 * KALENDER-TESTADAPTER – bucht keine echten Termine. Belegte Zeiten können für Tests
 * (Kalenderkonflikt → Alternativtermin) gezielt gesetzt werden.
 */
import { randomUUID } from 'node:crypto';
import type { BusyInterval, CalendarContext, CalendarProvider } from './types.js';

export class SandboxCalendar implements CalendarProvider {
  readonly mode = 'sandbox' as const;
  readonly busy: BusyInterval[] = [];
  readonly events = new Map<string, { start: string; end: string; summary: string; idempotencyKey: string; cancelled: boolean }>();
  /** Für Tests: Slot wird zwischen Angebot und Buchung durch Dritte belegt */
  raceConflictOnce = false;
  /** Für Tests: nächste Stornierung schlägt fehl (Kalender nicht erreichbar) */
  failNextCancel = false;

  async freeBusy(_ctx: CalendarContext, input: { from: string; to: string }): Promise<BusyInterval[]> {
    const events = [...this.events.values()].filter((e) => !e.cancelled).map((e) => ({ start: e.start, end: e.end }));
    return [...this.busy, ...events].filter((b) => b.end > input.from && b.start < input.to);
  }

  async createEvent(_ctx: CalendarContext, input: { start: string; end: string; summary: string; idempotencyKey: string }) {
    for (const [id, e] of this.events) if (e.idempotencyKey === input.idempotencyKey) return { externalEventId: id };
    if (this.raceConflictOnce) {
      this.raceConflictOnce = false;
      this.busy.push({ start: input.start, end: input.end });
    }
    const conflict = (await this.freeBusy(_ctx, { from: input.start, to: input.end })).length > 0;
    if (conflict) {
      const err = new Error('Zeitfenster ist inzwischen belegt.');
      (err as Error & { code?: string }).code = 'slot_taken';
      throw err;
    }
    const id = `sbx_evt_${randomUUID().slice(0, 10)}`;
    this.events.set(id, { start: input.start, end: input.end, summary: input.summary, idempotencyKey: input.idempotencyKey, cancelled: false });
    return { externalEventId: id };
  }

  async cancelEvent(_ctx: CalendarContext, input: { externalEventId: string }) {
    if (this.failNextCancel) {
      this.failNextCancel = false;
      throw new Error('Testkalender: Stornierung nicht möglich (simulierte Störung)');
    }
    const e = this.events.get(input.externalEventId);
    if (e) e.cancelled = true;
  }
}
