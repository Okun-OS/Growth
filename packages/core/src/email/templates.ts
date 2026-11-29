/**
 * Zentrale E-Mail-Vorlagen (API08) – deutsch, Du-Ansprache.
 * Auth-Links enthalten keine Tracking-Parameter.
 */

export type EmailTemplate =
  | 'verify_email'
  | 'reset_password'
  | 'register_existing'
  | 'password_changed'
  | 'invite'
  | 'notification';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
  containsAuthLink: boolean;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function layout(title: string, paragraphs: string[], cta?: { label: string; url: string }, footer?: string): string {
  const body = paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(p)}</p>`).join('');
  const button = cta
    ? `<p style="margin:24px 0"><a href="${escapeHtml(cta.url)}" style="background:#FF7900;color:#080A0D;padding:12px 20px;border-radius:12px;text-decoration:none;font-weight:600;display:inline-block">${escapeHtml(cta.label)}</a></p><p style="font-size:12px;color:#9CA3AF;word-break:break-all">Falls der Button nicht funktioniert: ${escapeHtml(cta.url)}</p>`
    : '';
  return `<!doctype html><html lang="de"><body style="margin:0;background:#080A0D;color:#F5F6F7;font-family:Inter,system-ui,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:32px 24px">
<p style="color:#FF7900;font-weight:700;letter-spacing:.2em;font-size:12px;margin:0 0 24px">OKUN GROWTH</p>
<h1 style="font-size:22px;margin:0 0 16px">${escapeHtml(title)}</h1>${body}${button}
<p style="font-size:12px;color:#9CA3AF;margin-top:32px">${escapeHtml(footer ?? 'Diese E-Mail wurde automatisch von OKUN Growth versendet.')}</p>
</div></body></html>`;
}

export function renderEmail(template: EmailTemplate, data: Record<string, string>): RenderedEmail {
  switch (template) {
    case 'verify_email': {
      const paragraphs = [
        `Hallo ${data.name || ''},`.replace(/ ,$/, ','),
        'bitte bestätige deine E-Mail-Adresse, damit du OKUN Growth nutzen kannst.',
        'Der Link ist 24 Stunden gültig. Falls du dich nicht registriert hast, kannst du diese E-Mail ignorieren.',
      ];
      return {
        subject: 'Bestätige deine E-Mail-Adresse',
        text: `${paragraphs.join('\n\n')}\n\n${data.url}`,
        html: layout('E-Mail-Adresse bestätigen', paragraphs, { label: 'E-Mail bestätigen', url: data.url! }),
        containsAuthLink: true,
      };
    }
    case 'reset_password': {
      const paragraphs = [
        'du hast angefordert, dein Passwort zurückzusetzen.',
        'Der Link ist 60 Minuten gültig und kann nur einmal verwendet werden. Falls du das nicht warst, ignoriere diese E-Mail – dein Passwort bleibt unverändert.',
      ];
      return {
        subject: 'Passwort zurücksetzen',
        text: `Hallo,\n\n${paragraphs.join('\n\n')}\n\n${data.url}`,
        html: layout('Passwort zurücksetzen', ['Hallo,', ...paragraphs], { label: 'Neues Passwort festlegen', url: data.url! }),
        containsAuthLink: true,
      };
    }
    case 'register_existing': {
      const paragraphs = [
        'jemand hat versucht, mit deiner E-Mail-Adresse ein neues OKUN-Growth-Konto zu erstellen.',
        'Du hast bereits ein Konto. Melde dich einfach an oder setze dein Passwort zurück, falls du es vergessen hast.',
      ];
      return {
        subject: 'Du hast bereits ein OKUN-Growth-Konto',
        text: `Hallo,\n\n${paragraphs.join('\n\n')}\n\n${data.loginUrl}`,
        html: layout('Konto bereits vorhanden', ['Hallo,', ...paragraphs], { label: 'Zur Anmeldung', url: data.loginUrl! }),
        containsAuthLink: false,
      };
    }
    case 'password_changed': {
      const paragraphs = ['dein Passwort wurde soeben geändert. Alle bestehenden Sitzungen wurden abgemeldet.', 'Warst du das nicht? Setze dein Passwort sofort zurück und kontaktiere den Support.'];
      return {
        subject: 'Dein Passwort wurde geändert',
        text: `Hallo,\n\n${paragraphs.join('\n\n')}`,
        html: layout('Passwort geändert', ['Hallo,', ...paragraphs]),
        containsAuthLink: false,
      };
    }
    case 'invite': {
      const paragraphs = [
        `${data.inviter} hat dich eingeladen, im Unternehmen „${data.tenant}“ in OKUN Growth mitzuarbeiten (Rolle: ${data.role}).`,
        'Die Einladung ist 7 Tage gültig.',
      ];
      return {
        subject: `Einladung zu ${data.tenant} in OKUN Growth`,
        text: `Hallo,\n\n${paragraphs.join('\n\n')}\n\n${data.url}`,
        html: layout('Du wurdest eingeladen', ['Hallo,', ...paragraphs], { label: 'Einladung annehmen', url: data.url! }),
        containsAuthLink: true,
      };
    }
    case 'notification': {
      const paragraphs = [data.body ?? ''];
      return {
        subject: data.title ?? 'Neue Benachrichtigung',
        text: `${data.title}\n\n${data.body}${data.url ? `\n\n${data.url}` : ''}`,
        html: layout(data.title ?? 'Benachrichtigung', paragraphs, data.url ? { label: 'In OKUN Growth öffnen', url: data.url } : undefined, 'Du erhältst diese E-Mail aufgrund deiner Benachrichtigungseinstellungen. Du kannst sie im Profilmenü anpassen.'),
        containsAuthLink: false,
      };
    }
  }
}
