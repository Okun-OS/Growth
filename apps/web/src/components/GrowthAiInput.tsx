/**
 * Growth-AI-Eingabe (D07/D08, D07.1–D07.4): Text, Datei-Upload, professionelle Spracheingabe.
 * Enter sendet, Shift+Enter neue Zeile; leere Eingabe deaktiviert den Pfeil; Entwurf bleibt bei
 * Navigation erhalten. Transkription erscheint editierbar im Feld – nie automatisches Absenden.
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Mic, Paperclip, Sparkles, Square, X } from 'lucide-react';
import { apiUpload, errorMessage } from '../app/api';
import { Notice } from './ui';

export interface Attachment {
  assetId: string;
  name: string;
  mimeType: string;
}

interface Props {
  /** Markierung für die Produkttour (data-tour) */
  tourId?: string;
  draftKey: string;
  placeholder?: string;
  onSend: (text: string, attachments: Attachment[], transcribed: boolean) => void;
  busy?: boolean;
  compact?: boolean;
  autoFocus?: boolean;
}

function readDraft(key: string): string {
  try {
    return sessionStorage.getItem(`okun-ai-draft:${key}`) ?? '';
  } catch {
    return '';
  }
}

export function GrowthAiInput({ draftKey, placeholder = 'Sag einfach, was du erreichen möchtest …', onSend, busy, compact, autoFocus, tourId }: Props) {
  const [text, setText] = useState(() => readDraft(draftKey));
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [transcribed, setTranscribed] = useState(false);
  const [recording, setRecording] = useState<{ started: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(`okun-ai-draft:${draftKey}`, text);
    } catch {
      /* ignorieren */
    }
  }, [draftKey, text]);

  useEffect(() => {
    if (!recording) return;
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - recording.started) / 1000)), 250);
    return () => clearInterval(t);
  }, [recording]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(220, el.scrollHeight)}px`;
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (!value || busy) return;
    onSend(value, attachments, transcribed);
    setText('');
    setAttachments([]);
    setTranscribed(false);
  };

  const startRecording = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Spracheingabe wird von diesem Browser nicht unterstützt. Bitte nutze die Texteingabe.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunks.current = [];
      rec.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks.current, { type: rec.mimeType || 'audio/webm' });
        if (!blob.size) return;
        setTranscribing(true);
        try {
          const form = new FormData();
          form.append('audio', blob, 'diktat.webm');
          const res = await apiUpload<{ text: string }>('/api/ai/transcribe', form);
          setText((prev) => (prev ? `${prev}\n\n${res.text}` : res.text));
          setTranscribed(true);
          areaRef.current?.focus();
        } catch (err) {
          setError(errorMessage(err));
        } finally {
          setTranscribing(false);
        }
      };
      recorder.current = rec;
      rec.start();
      setElapsed(0);
      setRecording({ started: Date.now() });
    } catch {
      setError('Der Mikrofonzugriff wurde nicht erlaubt. Du kannst deine Nachricht als Text eingeben.');
    }
  };

  const stopRecording = (cancel = false) => {
    const rec = recorder.current;
    if (!rec) return;
    if (cancel) {
      rec.ondataavailable = null;
      rec.onstop = () => rec.stream.getTracks().forEach((t) => t.stop());
    }
    rec.stop();
    recorder.current = null;
    setRecording(null);
  };

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setError(null);
    for (const file of Array.from(files).slice(0, 5)) {
      try {
        const form = new FormData();
        form.append('file', file, file.name);
        form.append('purpose', 'reference');
        const res = await apiUpload<{ assetId: string; name: string; mimeType: string }>('/api/assets', form);
        setAttachments((a) => [...a, res]);
      } catch (err) {
        setError(`${file.name}: ${errorMessage(err)}`);
      }
    }
  };

  const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
  const ss = String(elapsed % 60).padStart(2, '0');

  return (
    <div className="stack" style={{ gap: 8 }}>
      {recording ? (
        <div className="ai-input" role="group" aria-label="Aufnahme läuft" data-tour={tourId}>
          <span className="recording-dot" aria-hidden />
          <span className="eyebrow" style={{ letterSpacing: '0.2em', fontSize: 12 }}>
            Growth AI / Aufnahme läuft
          </span>
          <span className="num" aria-live="off">
            {mm}:{ss}
          </span>
          <span className="spacer" />
          <span className="muted small">Sprich ganz natürlich.</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => stopRecording(true)}>
            Abbrechen
          </button>
          <button type="button" className="btn btn--primary btn--sm" onClick={() => stopRecording(false)}>
            <Square size={14} aria-hidden /> Fertig / Transkribieren
          </button>
        </div>
      ) : (
        <div className="ai-input" style={compact ? { width: '100%' } : undefined} data-tour={tourId}>
          <Sparkles className="ai-input__icon" size={26} aria-hidden />
          <label className="sr-only" htmlFor={`ai-${draftKey}`}>
            Nachricht an Growth AI
          </label>
          <textarea
            id={`ai-${draftKey}`}
            ref={areaRef}
            rows={1}
            value={text}
            autoFocus={autoFocus}
            placeholder={transcribing ? 'Wird transkribiert …' : placeholder}
            disabled={transcribing}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="ai-input__tools">
            <button type="button" className="icon-btn" aria-label="Datei oder Referenz hinzufügen" onClick={() => fileRef.current?.click()}>
              <Paperclip size={20} />
            </button>
            <input ref={fileRef} type="file" hidden multiple accept="image/png,image/jpeg,image/webp,application/pdf,text/plain" onChange={(e) => void upload(e.target.files)} />
            <button type="button" className="icon-btn" aria-label="Spracheingabe starten" onClick={() => void startRecording()} disabled={transcribing}>
              <Mic size={20} />
            </button>
          </div>
          <button type="button" className="ai-input__send" aria-label="An Growth AI senden" disabled={!text.trim() || busy || transcribing} onClick={send}>
            {busy ? <span className="spinner" aria-hidden /> : <ArrowRight size={22} />}
          </button>
        </div>
      )}
      {attachments.length ? (
        <div className="row" style={{ justifyContent: 'center' }}>
          {attachments.map((a) => (
            <span key={a.assetId} className="badge badge--neutral">
              {a.name}
              <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} aria-label={`${a.name} entfernen`} onClick={() => setAttachments((list) => list.filter((x) => x.assetId !== a.assetId))}>
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {transcribed && text ? <p className="muted small" style={{ textAlign: 'center' }}>Transkribierte Nachricht – prüfe und bearbeite sie vor dem Absenden.</p> : null}
      {error ? <Notice tone="warning">{error}</Notice> : null}
    </div>
  );
}
