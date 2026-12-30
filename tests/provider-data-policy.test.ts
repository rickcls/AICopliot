import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  OpenRouterChatProvider,
  OpenRouterEmbeddingProvider,
  OpenRouterTranscriptionProvider,
  OpenRouterVisionProvider,
} from "@/lib/providers/openrouter";

/**
 * OpenRouter lets a host keep and train on a request unless the request says
 * otherwise. What goes through these providers is people's own files, notes,
 * photos, and voice, so every kind of call has to say otherwise.
 */

const config = { apiKey: "test-key", baseUrl: "https://provider.test", model: "test-model" };
const chat = { choices: [{ message: { content: "ok" } }] };

const calls: Array<[string, unknown, () => Promise<unknown>]> = [
  [
    "a chat completion",
    chat,
    () => new OpenRouterChatProvider(config).complete([{ role: "user", content: "hi" }]),
  ],
  [
    "an embedding",
    { data: [{ index: 0, embedding: [0, 0] }] },
    () => new OpenRouterEmbeddingProvider({ ...config, dimensions: 2 }).embed(["hi"]),
  ],
  [
    "a voice memo",
    chat,
    () => new OpenRouterTranscriptionProvider(config).transcribe(Buffer.from("a"), "wav", "write it"),
  ],
  [
    "a note photo",
    chat,
    () => new OpenRouterVisionProvider(config).readImage(Buffer.from("a"), "image/png", "read it"),
  ],
];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("provider data policy", () => {
  it.each(calls)("refuses data collection on %s", async (_name, reply, call) => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json(reply));
    vi.stubGlobal("fetch", fetchMock);

    await call();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.provider).toEqual({ data_collection: "deny" });
  });
});
