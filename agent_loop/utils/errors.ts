import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";

/** Errors worth another attempt; the rest fail immediately. */
export const RETRYABLE_CODES: ReadonlySet<ProviderErrorCode> = new Set(["rate_limit", "server", "timeout", "connection"]);

/** Adds OpenRouter's upstream provider name and raw message, which carry the real reason. */
export function providerMessage(message: string, body: unknown): string {
  const metadata = (body as { metadata?: { raw?: unknown; provider_name?: unknown } } | undefined)?.metadata;
  const raw = typeof metadata?.raw === "string" ? metadata.raw : metadata?.raw !== undefined ? JSON.stringify(metadata.raw) : undefined;
  const provider = typeof metadata?.provider_name === "string" ? metadata.provider_name : undefined;
  if (!raw && !provider) return message;
  return `${message} (${[provider, raw].filter(Boolean).join(": ")})`;
}

export type ProviderErrorCode = "timeout" | "connection" | "rate_limit" | "authentication"
  | "server" | "request" | "stream";

/** SDK retries have already finished by the time this error reaches the runtime. */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status?: number;
  /** Server-requested wait before retrying, from retry-after headers. */
  readonly retryAfterMs?: number;

  constructor(cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    super(providerMessage(error.message, (error as { error?: unknown }).error), { cause });
    this.name = "ProviderError";
    if ("status" in error && typeof error.status === "number") this.status = error.status;
    const headers = (error as { headers?: Record<string, string> | Headers }).headers;
    const header = (name: string) => headers instanceof Headers ? headers.get(name) : headers?.[name];
    const ms = Number(header("retry-after-ms"));
    const seconds = Number(header("retry-after"));
    if (Number.isFinite(ms) && ms > 0) this.retryAfterMs = ms;
    else if (Number.isFinite(seconds) && seconds > 0) this.retryAfterMs = seconds * 1000;
    if (this.status === 408 || error instanceof OpenAI.APIConnectionTimeoutError
      || error instanceof Anthropic.APIConnectionTimeoutError) this.code = "timeout";
    else if (this.status === 429) this.code = "rate_limit";
    else if (this.status === 401 || this.status === 403) this.code = "authentication";
    else if (this.status !== undefined) this.code = this.status >= 500 ? "server" : "request";
    else if (error instanceof OpenAI.APIConnectionError || error instanceof Anthropic.APIConnectionError) this.code = "connection";
    else this.code = "stream";
  }
}
