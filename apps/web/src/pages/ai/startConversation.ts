import { apiPost } from '../../app/api';

export interface PendingMessage {
  text: string;
  focus?: string;
  attachments: { assetId: string; name: string; mimeType: string }[];
  transcribed: boolean;
}

/** Legt ein Gespräch an und übergibt die erste Nachricht an den Workspace (dort wird gesendet). */
export async function startConversation(input: { contextType: string; contextId?: string | null; message: string; focus?: string; attachments?: PendingMessage['attachments']; transcribed?: boolean }): Promise<string> {
  const { id } = await apiPost<{ id: string }>('/api/ai/conversations', { contextType: input.contextType, contextId: input.contextId ?? null });
  const pending: PendingMessage = { text: input.message, focus: input.focus, attachments: input.attachments ?? [], transcribed: input.transcribed ?? false };
  if (!pending.text.trim()) return id;
  try {
    sessionStorage.setItem(`okun-ai-pending:${id}`, JSON.stringify(pending));
  } catch {
    /* ignorieren */
  }
  return id;
}

export function takePending(id: string): PendingMessage | null {
  try {
    const raw = sessionStorage.getItem(`okun-ai-pending:${id}`);
    if (!raw) return null;
    sessionStorage.removeItem(`okun-ai-pending:${id}`);
    return JSON.parse(raw) as PendingMessage;
  } catch {
    return null;
  }
}
