/**
 * Auswahl der KI-Adapter. Ohne Schlüssel wird für den jeweiligen Anbieter der Testadapter verwendet –
 * das Ergebnis ist dann immer als Testmodus gekennzeichnet (provider = "sandbox").
 */
import {
  AnthropicChatProvider,
  createOpenAiClient,
  OpenAiChatProvider,
  OpenAiImageProvider,
  OpenAiTranscriptionProvider,
  SandboxChatProvider,
  SandboxImageProvider,
  SandboxTranscriptionProvider,
  type ChatProvider,
  type ImageProvider,
  type TranscriptionProvider,
} from '@okun/integrations';
import type { AppConfig } from '../config.js';

export interface AiAdapters {
  chat: { openai?: ChatProvider; anthropic?: ChatProvider; sandbox: ChatProvider };
  images: { openai?: ImageProvider; sandbox: ImageProvider };
  transcription: { openai?: TranscriptionProvider; sandbox: TranscriptionProvider };
}

export function createAiAdapters(config: AppConfig): AiAdapters {
  const openaiClient = config.OPENAI_API_KEY ? createOpenAiClient(config.OPENAI_API_KEY) : null;
  return {
    chat: {
      ...(openaiClient ? { openai: new OpenAiChatProvider(openaiClient) } : {}),
      ...(config.ANTHROPIC_API_KEY ? { anthropic: new AnthropicChatProvider(config.ANTHROPIC_API_KEY) } : {}),
      sandbox: new SandboxChatProvider(),
    },
    images: { ...(openaiClient ? { openai: new OpenAiImageProvider(openaiClient) } : {}), sandbox: new SandboxImageProvider() },
    transcription: { ...(openaiClient ? { openai: new OpenAiTranscriptionProvider(openaiClient) } : {}), sandbox: new SandboxTranscriptionProvider() },
  };
}
