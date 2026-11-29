/**
 * Anthropic-Adapter (Messages API) für Strategie, Texte, komplexe Analysen und Setter (S. 117).
 * - Modell-IDs aus dem Modellregister (Superadmin konfigurierbar), Referenz: claude-opus-5-5,
 *   claude-sonnet-5-5, claude-haiku-5-5.
 * - Adaptive Thinking ist bei diesen Modellen Standard; die Tiefe wird über output_config.effort gesteuert.
 * - Für Opus/Sonnet sind serverseitige Fallbacks bei Ablehnungen aktiviert (fallbacks: "default").
 * - Assistenten-Inhalte werden unverändert (inkl. Thinking-Blöcke) zurückgespielt.
 * Nicht live getestet: Es liegt kein API-Schlüssel vor.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { AiChatMessage, AiChatRequest, AiChatResponse, AiJsonRequest, AiUsage, ChatProvider } from './types.js';
import { ExternalServiceError } from '../types.js';

type BetaParam = Anthropic.Beta.BetaMessageParam;

function supportsServerFallback(model: string): boolean {
  return /^claude-(opus|sonnet)-5-5|^claude-fable/.test(model);
}

function toAnthropicMessages(messages: AiChatMessage[]): BetaParam[] {
  const out: BetaParam[] = [];
  let pendingToolResults: Anthropic.Beta.BetaToolResultBlockParam[] = [];
  const flushTools = () => {
    if (pendingToolResults.length) {
      out.push({ role: 'user', content: pendingToolResults });
      pendingToolResults = [];
    }
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      pendingToolResults.push({ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) });
      continue;
    }
    flushTools();
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'system') out.push({ role: 'system', content: m.content });
    else if (m.role === 'assistant') {
      if (m.provider === 'anthropic' && Array.isArray(m.providerBlocks)) {
        // Unverändert zurückspielen (append-only Historie, Thinking-Blöcke erhalten)
        out.push({ role: 'assistant', content: m.providerBlocks as Anthropic.Beta.BetaContentBlockParam[] });
      } else {
        const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const call of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.input as Record<string, unknown> });
        out.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '…' }] });
      }
    }
  }
  flushTools();
  return out;
}

function usageOf(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null } | undefined): AiUsage {
  return { inputTokens: u?.input_tokens ?? 0, outputTokens: u?.output_tokens ?? 0, cachedInputTokens: u?.cache_read_input_tokens ?? 0 };
}

function mapError(err: unknown): never {
  if (err instanceof Anthropic.RateLimitError) throw new ExternalServiceError('anthropic', 'rate_limited', 'Anthropic: Ratenlimit erreicht', true, false, 429);
  if (err instanceof Anthropic.AuthenticationError) throw new ExternalServiceError('anthropic', 'auth', 'Anthropic: Authentifizierung fehlgeschlagen', false, false, 401);
  if (err instanceof Anthropic.BadRequestError) throw new ExternalServiceError('anthropic', 'bad_request', `Anthropic: ${err.message}`, false, false, 400);
  if (err instanceof Anthropic.APIError) throw new ExternalServiceError('anthropic', `http_${err.status ?? 'unknown'}`, `Anthropic: ${err.message}`, (err.status ?? 500) >= 500);
  if (err instanceof Anthropic.APIConnectionError) throw new ExternalServiceError('anthropic', 'network', 'Anthropic: Verbindung fehlgeschlagen', true, true);
  throw err;
}

export class AnthropicChatProvider implements ChatProvider {
  readonly id = 'anthropic' as const;
  readonly mode = 'live' as const;
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey, maxRetries: 2 });
  }

  async chat(req: AiChatRequest): Promise<AiChatResponse> {
    const fallback = supportsServerFallback(req.model);
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens ?? 16000,
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: toAnthropicMessages(req.messages),
          tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema })),
          ...(req.effort ? { output_config: { effort: req.effort } } : {}),
          ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { signal: req.signal },
      );
      const message = await stream.finalMessage();
      const text = message.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
      const toolCalls = message.stop_reason === 'refusal'
        ? []
        : message.content
            .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
            .map((b) => ({ id: b.id, name: b.name, input: b.input }));
      const stop = message.stop_reason;
      return {
        text,
        toolCalls,
        stopReason: stop === 'end_turn' ? 'end_turn' : stop === 'tool_use' ? 'tool_use' : stop === 'max_tokens' ? 'max_tokens' : stop === 'refusal' ? 'refusal' : 'other',
        usage: usageOf(message.usage),
        model: message.model,
        providerBlocks: message.content,
        ...(stop === 'refusal'
          ? { refusal: { category: message.stop_details?.category ?? null, explanation: message.stop_details?.explanation ?? null } }
          : {}),
      };
    } catch (err) {
      mapError(err);
    }
  }

  async json<T>(req: AiJsonRequest): Promise<{ data: T; usage: AiUsage; model: string }> {
    const fallback = supportsServerFallback(req.model);
    try {
      const message = await this.client.beta.messages.create({
        model: req.model,
        max_tokens: req.maxTokens ?? 16000,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
        output_config: { format: { type: 'json_schema', schema: req.schema }, ...(req.effort ? { effort: req.effort } : {}) },
        ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      });
      if (message.stop_reason === 'refusal') {
        throw new ExternalServiceError('anthropic', 'refusal', 'Die Anfrage wurde vom Modell abgelehnt.', false);
      }
      if (message.stop_reason === 'max_tokens') {
        throw new ExternalServiceError('anthropic', 'max_tokens', 'Antwort wurde abgeschnitten (max_tokens).', true);
      }
      const text = message.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
      return { data: JSON.parse(text) as T, usage: usageOf(message.usage), model: message.model };
    } catch (err) {
      if (err instanceof ExternalServiceError || err instanceof SyntaxError) throw err;
      mapError(err);
    }
  }
}
