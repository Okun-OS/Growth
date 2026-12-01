/**
 * Kalender/Buchung (API09, API10, WA22–WA25): Google Calendar, Microsoft Graph, Cal.com.
 * Ein Termin gilt erst als gebucht, wenn der Anbieter ihn tatsächlich angelegt hat.
 */
import type { AdapterMode } from '../types.js';

export interface CalendarContext {
  connectionId: string;
  provider: 'google_calendar' | 'microsoft_calendar' | 'calcom' | 'sandbox';
  mode: AdapterMode;
  accessToken: string | null;
  /** Google/Microsoft: dauerhafter Zugriff (Refresh-Token), aus dem kurzlebige Zugriffs-Token erzeugt werden */
  refreshToken?: string | null;
  /** Microsoft erneuert Refresh-Tokens bei jeder Verwendung → neuen Token verschlüsselt speichern */
  onRefreshTokenRotated?: (refreshToken: string) => Promise<void>;
  calendarId: string;
}

export interface BusyInterval {
  start: string;
  end: string;
}

export interface CalendarProvider {
  readonly mode: AdapterMode;
  freeBusy(ctx: CalendarContext, input: { from: string; to: string }): Promise<BusyInterval[]>;
  createEvent(ctx: CalendarContext, input: { start: string; end: string; timezone: string; summary: string; description: string; attendeeEmail?: string | null; idempotencyKey: string }): Promise<{ externalEventId: string }>;
  cancelEvent(ctx: CalendarContext, input: { externalEventId: string }): Promise<void>;
}
