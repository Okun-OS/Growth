/**
 * Anbieterneutrale KI-Schnittstellen (AI01). Konkrete Adapter: OpenAI (Responses/Images/Audio),
 * Anthropic (Messages), Google Vertex (Veo, vorbereitet) und ein klar gekennzeichneter Testadapter.
 */
import type { AdapterMode } from '../types.js';

export interface AiToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AiToolCall {
  id: string;
  name: string;
  input: unknown;
}

export type AiChatMessage =
  | { role: 'user'; content: string }
  /** Mid-Conversation-Systemnachricht (z. B. aktueller Datenkontext); bleibt unverändert in der Historie */
  | { role: 'system'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: AiToolCall[]; providerBlocks?: unknown; provider?: string; model?: string }
  | { role: 'tool'; toolCallId: string; toolName: string; content: string; isError?: boolean };

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export interface AiChatRequest {
  model: string;
  system: string;
  messages: AiChatMessage[];
  tools: AiToolSpec[];
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  signal?: AbortSignal;
}

export interface AiChatResponse {
  text: string;
  toolCalls: AiToolCall[];
  stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';
  usage: AiUsage;
  model: string;
  /** Native Blöcke für die exakte Wiedergabe im nächsten Request (z. B. Thinking-Blöcke) */
  providerBlocks?: unknown;
  refusal?: { category: string | null; explanation: string | null };
}

export interface AiJsonRequest {
  model: string;
  system: string;
  prompt: string;
  /** JSON-Schema der erwarteten Ausgabe */
  schema: Record<string, unknown>;
  schemaName: string;
  maxTokens?: number;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export interface ChatProvider {
  readonly id: 'openai' | 'anthropic' | 'sandbox';
  readonly mode: AdapterMode;
  chat(req: AiChatRequest): Promise<AiChatResponse>;
  json<T>(req: AiJsonRequest): Promise<{ data: T; usage: AiUsage; model: string }>;
}

/** Standardgrößen aller GPT-Bildmodelle */
export type StandardImageSize = '1024x1024' | '1024x1536' | '1536x1024';

export interface ImageRequest {
  model: string;
  prompt: string;
  /** Standardgröße oder exakte Auflösung „BREITExHÖHE“ (Vielfache von 16, sofern das Modell freie Größen unterstützt) */
  size: StandardImageSize | `${number}x${number}` | 'auto';
  /** Standardgröße, falls das Modell die exakte Auflösung ablehnt */
  fallbackSize?: StandardImageSize;
  quality: 'low' | 'medium' | 'high';
  count: number;
  /** Vorlagen (z. B. Logo, Produktfotos) – werden als Bildeingaben mitgegeben */
  referenceImages?: { data: Buffer; mimeType: string }[];
  /** Für Bearbeitung: Basisbild (wird als erstes Bild übergeben) */
  baseImage?: { data: Buffer; mimeType: string };
  /** Kurzer Text für Testbilder im Testmodus (z. B. die Headline) */
  previewText?: string;
}

export interface ImageResult {
  images: { data: Buffer; mimeType: string; width: number; height: number }[];
  model: string;
  isSandbox: boolean;
}

export interface ImageProvider {
  readonly id: 'openai' | 'sandbox';
  readonly mode: AdapterMode;
  generate(req: ImageRequest): Promise<ImageResult>;
}

export interface TranscriptionRequest {
  model: string;
  audio: Buffer;
  mimeType: string;
  language?: string;
  /** Fachbegriffe aus dem Unternehmensprofil als Kontext (D07.2) */
  vocabulary?: string[];
}

export interface TranscriptionProvider {
  readonly id: 'openai' | 'sandbox';
  readonly mode: AdapterMode;
  transcribe(req: TranscriptionRequest): Promise<{ text: string; model: string; isSandbox: boolean }>;
}
