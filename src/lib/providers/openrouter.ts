import "server-only";
import type {
  ChatCompletionOptions,
  ChatMessageInput,
  ChatProvider,
  EmbeddingProvider,
  TokenUsage,
  TranscriptionProvider,
  VisionProvider,
} from "./types";
import { PROVIDER_TIMEOUT_STATUS, ProviderError } from "./types";

interface OpenRouterConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  dimensions?: number;
}

/** OpenRouter rejects oversized batches; embed in slices. */
const EMBED_BATCH_SIZE = 64;
const EMBED_CONCURRENCY = 3;

/**
 * Every call ends by this time unless the caller asks for less. Vercel stops a
 * function at 60 seconds without a response, which the browser can only report
 * as "failed before it was saved"; an aborted call is an error a route can name.
 */
const DEFAULT_TIMEOUT_MS = 45_000;

function isTimeout(error: unknown) {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function timeoutError(timeoutMs: number) {
  return new ProviderError(
    `Model provider did not answer within ${Math.round(timeoutMs / 1000)}s`,
    PROVIDER_TIMEOUT_STATUS,
  );
}

/**
 * Only hosts that do not collect what is sent. OpenRouter's default is "allow",
 * which lets a host keep a request and train on it, and what goes through here
 * is people's own files, notes, photos, and voice. It is added in `postJson`,
 * so no call can be written without it.
 */
const DATA_POLICY = { data_collection: "deny" } as const;

async function postJson<T>(
  url: string,
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  // The signal also covers reading the body, so a stalled stream aborts too.
  const signal = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        // Optional OpenRouter attribution headers.
        "X-Title": "ScopePilot",
      },
      body: JSON.stringify({ ...body, provider: DATA_POLICY }),
      signal,
    });
  } catch (cause) {
    if (isTimeout(cause)) throw timeoutError(timeoutMs);
    const err = cause as Error & { cause?: { code?: string } };
    const detail = err.cause?.code ? `${err.message} (${err.cause.code})` : err.message;
    throw new ProviderError(`Could not reach the model provider: ${detail}`);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new ProviderError(
      `Model provider returned ${response.status}: ${text.slice(0, 500)}`,
      response.status,
    );
  }

  try {
    return (await response.json()) as T;
  } catch (cause) {
    if (isTimeout(cause)) throw timeoutError(timeoutMs);
    throw cause;
  }
}

interface EmbeddingsResponse {
  data: Array<{ embedding: number[]; index: number }>;
}

export class OpenRouterEmbeddingProvider implements EmbeddingProvider {
  readonly modelName: string;
  readonly dimensions: number;

  constructor(private readonly config: OpenRouterConfig) {
    this.modelName = config.model;
    this.dimensions = config.dimensions ?? 1536;
  }

  async embed(texts: string[], options?: { timeoutMs?: number }): Promise<number[][]> {
    if (texts.length === 0) return [];

    const batches: string[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
      batches.push(texts.slice(i, i + EMBED_BATCH_SIZE));
    }

    // A few batches in flight at once: strictly sequential batches made a long
    // document spend most of its time budget waiting on the network.
    const out: number[][] = [];
    for (let i = 0; i < batches.length; i += EMBED_CONCURRENCY) {
      const results = await Promise.all(
        batches.slice(i, i + EMBED_CONCURRENCY).map((batch) => this.embedBatch(batch, options?.timeoutMs)),
      );
      for (const vectors of results) out.push(...vectors);
    }

    return out;
  }

  private async embedBatch(batch: string[], timeoutMs?: number): Promise<number[][]> {
    const json = await postJson<EmbeddingsResponse>(
      `${this.config.baseUrl}/embeddings`,
      this.config.apiKey,
      {
        model: this.config.model,
        input: batch,
        // Gemini Embedding 2 defaults to 3072; the DB column is fixed-width.
        dimensions: this.dimensions,
      },
      timeoutMs,
    );

    if (!Array.isArray(json.data) || json.data.length !== batch.length) {
      throw new ProviderError(
        `Embedding provider returned ${json.data?.length ?? 0} vectors for ${batch.length} inputs`,
      );
    }

    // The API may return results out of order; `index` is authoritative.
    const ordered = [...json.data].sort((a, b) => a.index - b.index);
    return ordered.map((item) => {
      if (item.embedding.length !== this.dimensions) {
        throw new ProviderError(
          `Embedding model "${this.config.model}" returned ${item.embedding.length} dimensions but the database column expects ${this.dimensions}. ` +
            `Set EMBEDDING_DIMENSIONS to match and re-run migrations.`,
        );
      }
      return item.embedding;
    });
  }
}

interface ChatResponse {
  choices?: Array<{
    message?: { content?: string | Array<{ type?: string; text?: string }> };
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
}

function readUsage(usage: ChatResponse["usage"]): TokenUsage | null {
  if (!usage) return null;
  const promptTokens = usage.prompt_tokens;
  const completionTokens = usage.completion_tokens;
  if (typeof promptTokens !== "number" || typeof completionTokens !== "number") return null;
  const totalTokens =
    typeof usage.total_tokens === "number" ? usage.total_tokens : promptTokens + completionTokens;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(typeof usage.cost === "number" ? { costCredits: usage.cost } : {}),
  };
}

/**
 * Models whose thinking cannot be switched off. OpenRouter refuses
 * `reasoning: { enabled: false }` for them with a 400, and usually accepts the
 * lowest effort, which spent next to no thinking tokens on GLM 5.3 Flash. The
 * off switch is still tried first because the lowest effort is not off
 * everywhere: DeepSeek V4 Flash kept thinking at it, and was slower.
 *
 * "Usually" because OpenRouter spreads one model over many hosts (34 for GLM
 * 5.3 Flash) and some refuse the lowest effort too. The last resort is to send
 * no setting at all — the model's default thinking, slower but never refused,
 * and still inside the call's time limit.
 */
const mandatoryReasoning = new Set<string>();

const THINKING_OFF = { enabled: false } as const;
const THINKING_MINIMAL = { effort: "minimal" } as const;
type ReasoningSetting = typeof THINKING_OFF | typeof THINKING_MINIMAL | undefined;

function isReasoningMandatory(error: unknown) {
  return (
    error instanceof ProviderError &&
    error.status === 400 &&
    /reasoning is mandatory/i.test(error.message)
  );
}

export class OpenRouterChatProvider implements ChatProvider {
  readonly modelName: string;

  constructor(private readonly config: OpenRouterConfig) {
    this.modelName = config.model;
  }

  async complete(
    messages: ChatMessageInput[],
    options: ChatCompletionOptions = {},
  ): Promise<string> {
    const { model } = this.config;
    const send = (reasoning: ReasoningSetting) =>
      postJson<ChatResponse>(
        `${this.config.baseUrl}/chat/completions`,
        this.config.apiKey,
        {
          model,
          messages,
          temperature: options.temperature ?? 0,
          max_tokens: options.maxTokens ?? 1200,
          ...(options.jsonMode ? { response_format: { type: "json_object" } } : {}),
          ...(reasoning ? { reasoning } : {}),
        },
        options.timeoutMs,
      );
    // Each setting is tried only after the one before it was refused as
    // "reasoning is mandatory"; any other failure is reported as it is.
    const sendFirstAccepted = async ([reasoning, ...rest]: ReasoningSetting[]): Promise<ChatResponse> => {
      try {
        return await send(reasoning);
      } catch (error) {
        if (rest.length === 0 || !isReasoningMandatory(error)) throw error;
        if (reasoning === THINKING_OFF) mandatoryReasoning.add(model);
        return sendFirstAccepted(rest);
      }
    };

    const json = await sendFirstAccepted(
      options.reasoning !== false
        ? [undefined]
        : mandatoryReasoning.has(model)
          ? [THINKING_MINIMAL, undefined]
          : [THINKING_OFF, THINKING_MINIMAL, undefined],
    );

    const usage = readUsage(json.usage);
    if (usage) options.onUsage?.(usage);

    const choice = json.choices?.[0];
    const content = choice?.message?.content;
    if (typeof content !== "string" || content.trim() === "") {
      // "length" here means a reasoning model spent the whole max_tokens budget
      // thinking and never wrote an answer — a budget problem, not an outage,
      // and the log should say which.
      throw new ProviderError(
        `Model returned an empty response (finish_reason: ${choice?.finish_reason ?? "unknown"})`,
      );
    }
    return content;
  }
}

/**
 * Transcription through an audio-capable chat model: OpenRouter takes audio as
 * an `input_audio` content part, base64-encoded (no URLs). The formats it
 * documents are wav, mp3, aiff, aac, ogg, flac, m4a, pcm16, and pcm24 — not
 * webm, which is why the browser converts a recording to WAV first.
 */
export class OpenRouterTranscriptionProvider implements TranscriptionProvider {
  readonly modelName: string;

  constructor(private readonly config: OpenRouterConfig) {
    this.modelName = config.model;
  }

  async transcribe(audio: Buffer, format: "wav", instructions: string): Promise<string> {
    const json = await postJson<ChatResponse>(
      `${this.config.baseUrl}/chat/completions`,
      this.config.apiKey,
      {
        model: this.config.model,
        temperature: 0,
        max_tokens: 2000,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: instructions },
              { type: "input_audio", input_audio: { data: audio.toString("base64"), format } },
            ],
          },
        ],
      },
    );
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new ProviderError("Transcription returned no text");
    }
    return content.trim();
  }
}

/**
 * Note photos through a vision-capable chat model. OpenRouter takes the image
 * as a data URL; the browser has already turned HEIC into JPEG.
 */
export class OpenRouterVisionProvider implements VisionProvider {
  readonly modelName: string;

  constructor(private readonly config: OpenRouterConfig) {
    this.modelName = config.model;
  }

  async readImage(image: Buffer, mimeType: string, instructions: string): Promise<string> {
    const json = await postJson<ChatResponse>(
      `${this.config.baseUrl}/chat/completions`,
      this.config.apiKey,
      {
        model: this.config.model,
        temperature: 0,
        max_tokens: 2000,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: instructions },
              {
                type: "image_url",
                image_url: { url: `data:${mimeType};base64,${image.toString("base64")}` },
              },
            ],
          },
        ],
      },
    );
    const content = json.choices?.[0]?.message?.content;
    const text = messageText(content);
    if (!text) throw new ProviderError("Photo reading returned no text");
    return text;
  }
}

function messageText(content: unknown): string | null {
  if (typeof content === "string") {
    const text = content.trim();
    return text || null;
  }
  if (!Array.isArray(content)) return null;
  const text = content
    .map((part) =>
      part && typeof part === "object" && "text" in part && typeof part.text === "string"
        ? part.text
        : "",
    )
    .join("")
    .trim();
  return text || null;
}
