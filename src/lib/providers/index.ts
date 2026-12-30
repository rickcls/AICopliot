import "server-only";
import { getEnv } from "@/lib/env";
import {
  OpenRouterChatProvider,
  OpenRouterEmbeddingProvider,
  OpenRouterTranscriptionProvider,
  OpenRouterVisionProvider,
} from "./openrouter";
import type {
  ChatProvider,
  EmbeddingProvider,
  TranscriptionProvider,
  VisionProvider,
} from "./types";

export type {
  ChatProvider,
  EmbeddingProvider,
  TranscriptionProvider,
  VisionProvider,
} from "./types";
export { isProviderTimeout, ProviderError, trackUsage } from "./types";
export type { TokenUsage } from "./types";

/**
 * Factory seam. Call sites take providers as arguments wherever practical so
 * tests can inject fakes; these helpers are the production default.
 */
export function getEmbeddingProvider(): EmbeddingProvider {
  const env = getEnv();
  return new OpenRouterEmbeddingProvider({
    apiKey: env.OPENROUTER_API_KEY,
    baseUrl: env.OPENROUTER_BASE_URL,
    model: env.OPENROUTER_EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIMENSIONS,
  });
}

export function getChatProvider(): ChatProvider {
  const env = getEnv();
  return new OpenRouterChatProvider({
    apiKey: env.OPENROUTER_API_KEY,
    baseUrl: env.OPENROUTER_BASE_URL,
    model: env.OPENROUTER_CHAT_MODEL,
  });
}

/**
 * The model that runs a background job. A long job needs more judgement than
 * one quick answer, so it can point at a stronger one.
 */
export function getAgentProvider(): ChatProvider {
  const env = getEnv();
  return new OpenRouterChatProvider({
    apiKey: env.OPENROUTER_API_KEY,
    baseUrl: env.OPENROUTER_BASE_URL,
    model: env.OPENROUTER_AGENT_MODEL ?? env.OPENROUTER_CHAT_MODEL,
  });
}

/**
 * The model that writes in the person's voice. Tone is where a small, cheap
 * model shows first, so this can point at a stronger one without moving every
 * other feature onto it.
 */
export function getWritingProvider(): ChatProvider {
  const env = getEnv();
  return new OpenRouterChatProvider({
    apiKey: env.OPENROUTER_API_KEY,
    baseUrl: env.OPENROUTER_BASE_URL,
    model: env.OPENROUTER_WRITING_MODEL ?? env.OPENROUTER_CHAT_MODEL,
  });
}

/** Voice memos. Needs a model that accepts audio input. */
export function getTranscriptionProvider(): TranscriptionProvider {
  const env = getEnv();
  return new OpenRouterTranscriptionProvider({
    apiKey: env.OPENROUTER_API_KEY,
    baseUrl: env.OPENROUTER_BASE_URL,
    model: env.OPENROUTER_TRANSCRIBE_MODEL,
  });
}

/**
 * Note photos. Uses the chat model, which is the one this deployment already
 * runs; a separate transcription model is for audio and may not accept images.
 */
export function getVisionProvider(): VisionProvider {
  const env = getEnv();
  return new OpenRouterVisionProvider({
    apiKey: env.OPENROUTER_API_KEY,
    baseUrl: env.OPENROUTER_BASE_URL,
    model: env.OPENROUTER_CHAT_MODEL,
  });
}
