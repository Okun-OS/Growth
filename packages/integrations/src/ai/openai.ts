/**
 * OpenAI-Adapter (S. 117): Hauptchat mit Tool-Aufrufen (Responses API), Bildgenerierung/-bearbeitung
 * (Images API, gpt-image-2.6-*) und professionelle Transkription (gpt-transcribe).
 * - store: false → keine serverseitige Speicherung der Antworten bei OpenAI; verschlüsselte
 *   Reasoning-Inhalte werden für den nächsten Turn mitgeführt.
 * Nicht live getestet: Es liegt kein API-Schlüssel vor.
 */
import OpenAI, { toFile } from 'openai';
import type {
  AiChatMessage,
  AiChatRequest,
  AiChatResponse,
  AiJsonRequest,
  AiUsage,
  ChatProvider,
  ImageProvider,
  ImageRequest,
  ImageResult,
  TranscriptionProvider,
  TranscriptionRequest,
} from './types.js';
import { ExternalServiceError } from '../types.js';

type InputItem = OpenAI.Responses.ResponseInputItem;

function toInput(messages: AiChatMessage[]): InputItem[] {
  const items: InputItem[] = [];
  for (const m of messages) {
    if (m.role === 'user') items.push({ role: 'user', content: m.content });
    else if (m.role === 'system') items.push({ role: 'developer', content: m.content });
    else if (m.role === 'tool') items.push({ type: 'function_call_output', call_id: m.toolCallId, output: m.content });
    else if (m.role === 'assistant') {
      if (m.provider === 'openai' && Array.isArray(m.providerBlocks)) {
        for (const item of m.providerBlocks as InputItem[]) items.push(item);
      } else {
        if (m.content) items.push({ role: 'assistant', content: m.content });
        for (const call of m.toolCalls ?? []) {
          items.push({ type: 'function_call', call_id: call.id, name: call.name, arguments: JSON.stringify(call.input ?? {}) });
        }
      }
    }
  }
  return items;
}

function usageOf(u: OpenAI.Responses.ResponseUsage | undefined | null): AiUsage {
  return {
    inputTokens: u?.input_tokens ?? 0,
    outputTokens: u?.output_tokens ?? 0,
    cachedInputTokens: u?.input_tokens_details?.cached_tokens ?? 0,
  };
}

function mapError(err: unknown): never {
  if (err instanceof OpenAI.RateLimitError) throw new ExternalServiceError('openai', 'rate_limited', 'OpenAI: Ratenlimit erreicht', true, false, 429);
  if (err instanceof OpenAI.AuthenticationError) throw new ExternalServiceError('openai', 'auth', 'OpenAI: Authentifizierung fehlgeschlagen', false, false, 401);
  if (err instanceof OpenAI.BadRequestError) throw new ExternalServiceError('openai', 'bad_request', `OpenAI: ${err.message}`, false, false, 400);
  if (err instanceof OpenAI.APIConnectionError) throw new ExternalServiceError('openai', 'network', 'OpenAI: Verbindung fehlgeschlagen', true, true);
  if (err instanceof OpenAI.APIError) throw new ExternalServiceError('openai', `http_${err.status ?? 'unknown'}`, `OpenAI: ${err.message}`, (err.status ?? 500) >= 500);
  throw err;
}

const EFFORT_MAP: Record<string, 'low' | 'medium' | 'high'> = { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };

export class OpenAiChatProvider implements ChatProvider {
  readonly id = 'openai' as const;
  readonly mode = 'live' as const;
  constructor(private readonly client: OpenAI) {}

  async chat(req: AiChatRequest): Promise<AiChatResponse> {
    try {
      const response = await this.client.responses.create(
        {
          model: req.model,
          instructions: req.system,
          input: toInput(req.messages),
          tools: req.tools.map((t) => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.inputSchema, strict: false })),
          max_output_tokens: req.maxTokens ?? 16000,
          store: false,
          include: ['reasoning.encrypted_content'],
          ...(req.effort ? { reasoning: { effort: EFFORT_MAP[req.effort] } } : {}),
        },
        { signal: req.signal },
      );
      const toolCalls = response.output
        .filter((o): o is OpenAI.Responses.ResponseFunctionToolCall => o.type === 'function_call')
        .map((o) => {
          let input: unknown = {};
          try {
            input = JSON.parse(o.arguments || '{}');
          } catch {
            input = { __invalid_json: o.arguments };
          }
          return { id: o.call_id, name: o.name, input };
        });
      const refusal = response.output
        .filter((o): o is OpenAI.Responses.ResponseOutputMessage => o.type === 'message')
        .flatMap((m) => m.content)
        .find((c): c is OpenAI.Responses.ResponseOutputRefusal => c.type === 'refusal');
      const incomplete = response.status === 'incomplete' && response.incomplete_details?.reason === 'max_output_tokens';
      return {
        text: response.output_text ?? '',
        toolCalls,
        stopReason: refusal ? 'refusal' : toolCalls.length ? 'tool_use' : incomplete ? 'max_tokens' : 'end_turn',
        usage: usageOf(response.usage),
        model: response.model,
        providerBlocks: response.output,
        ...(refusal ? { refusal: { category: null, explanation: refusal.refusal } } : {}),
      };
    } catch (err) {
      mapError(err);
    }
  }

  async json<T>(req: AiJsonRequest): Promise<{ data: T; usage: AiUsage; model: string }> {
    try {
      const response = await this.client.responses.create({
        model: req.model,
        instructions: req.system,
        input: [{ role: 'user', content: req.prompt }],
        text: { format: { type: 'json_schema', name: req.schemaName, schema: req.schema, strict: false } },
        max_output_tokens: req.maxTokens ?? 16000,
        store: false,
        ...(req.effort ? { reasoning: { effort: EFFORT_MAP[req.effort] } } : {}),
      });
      return { data: JSON.parse(response.output_text) as T, usage: usageOf(response.usage), model: response.model };
    } catch (err) {
      if (err instanceof SyntaxError) throw new ExternalServiceError('openai', 'invalid_json', 'OpenAI lieferte kein gültiges JSON.', true);
      mapError(err);
    }
  }
}

/** Abmessungen aus dem PNG-Kopf (IHDR); null bei anderen Formaten */
export function pngDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function sizeDims(size: ImageRequest['size']): [number, number] {
  const m = /^(\d+)x(\d+)$/.exec(size);
  return m ? [Number(m[1]), Number(m[2])] : [1024, 1024];
}

const EXT_OF: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export class OpenAiImageProvider implements ImageProvider {
  readonly id = 'openai' as const;
  readonly mode = 'live' as const;
  constructor(private readonly client: OpenAI) {}

  private async request(req: ImageRequest, size: ImageRequest['size']) {
    const refs = req.baseImage ? [req.baseImage, ...(req.referenceImages ?? [])] : (req.referenceImages ?? []);
    // Mit Vorlagen (Basisbild, Logo, Produktfotos) über den Bearbeitungs-Endpunkt; das erste Bild ist das Basisbild
    return refs.length
      ? this.client.images.edit({
          model: req.model,
          prompt: req.prompt,
          image: await Promise.all(refs.slice(0, 16).map((r, i) => toFile(r.data, `bild-${i + 1}.${EXT_OF[r.mimeType] ?? 'png'}`, { type: r.mimeType }))),
          size,
          quality: req.quality,
          n: req.count,
          output_format: 'png',
        })
      : this.client.images.generate({ model: req.model, prompt: req.prompt, size, quality: req.quality, n: req.count, output_format: 'png' });
  }

  async generate(req: ImageRequest): Promise<ImageResult> {
    try {
      let size = req.size;
      let result;
      try {
        result = await this.request(req, size);
      } catch (err) {
        // Exakte Auflösung nicht unterstützt → einmalig mit der Standardgröße wiederholen
        const sizeRejected = err instanceof OpenAI.BadRequestError && (err.param === 'size' || /size|resolution|dimension|aufl/i.test(err.message) || err.message.includes(String(size)));
        if (!sizeRejected || !req.fallbackSize || req.fallbackSize === size) throw err;
        size = req.fallbackSize;
        result = await this.request(req, size);
      }
      const [w, h] = sizeDims(size);
      const images = (result.data ?? [])
        .filter((d) => d.b64_json)
        .map((d) => {
          const data = Buffer.from(d.b64_json!, 'base64');
          const dims = pngDimensions(data);
          return { data, mimeType: 'image/png', width: dims?.width ?? w, height: dims?.height ?? h };
        });
      if (!images.length) throw new ExternalServiceError('openai', 'no_image', 'OpenAI lieferte kein Bild.', true);
      return { images, model: req.model, isSandbox: false };
    } catch (err) {
      if (err instanceof ExternalServiceError) throw err;
      mapError(err);
    }
  }
}

export class OpenAiTranscriptionProvider implements TranscriptionProvider {
  readonly id = 'openai' as const;
  readonly mode = 'live' as const;
  constructor(private readonly client: OpenAI) {}

  async transcribe(req: TranscriptionRequest): Promise<{ text: string; model: string; isSandbox: boolean }> {
    try {
      const ext = req.mimeType.includes('webm') ? 'webm' : req.mimeType.includes('ogg') ? 'ogg' : req.mimeType.includes('wav') ? 'wav' : req.mimeType.includes('mp4') ? 'mp4' : 'mp3';
      const result = await this.client.audio.transcriptions.create({
        model: req.model,
        file: await toFile(req.audio, `diktat.${ext}`, { type: req.mimeType }),
        language: req.language ?? 'de',
        ...(req.vocabulary?.length ? { prompt: `Fachbegriffe: ${req.vocabulary.slice(0, 50).join(', ')}` } : {}),
      });
      return { text: result.text, model: req.model, isSandbox: false };
    } catch (err) {
      mapError(err);
    }
  }
}

export function createOpenAiClient(apiKey: string): OpenAI {
  return new OpenAI({ apiKey, maxRetries: 2 });
}
