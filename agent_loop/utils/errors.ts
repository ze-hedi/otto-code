import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";

export type ProviderErrorCode = "timeout" | "connection" | "rate_limit" | "authentication"
  | "server" | "request" | "stream";

/** SDK retries have already finished by the time this error reaches the runtime. */
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status?: number;

  constructor(cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    super(error.message, { cause });
    this.name = "ProviderError";
    if ("status" in error && typeof error.status === "number") this.status = error.status;
    if (this.status === 408 || error instanceof OpenAI.APIConnectionTimeoutError
      || error instanceof Anthropic.APIConnectionTimeoutError) this.code = "timeout";
    else if (this.status === 429) this.code = "rate_limit";
    else if (this.status === 401 || this.status === 403) this.code = "authentication";
    else if (this.status !== undefined) this.code = this.status >= 500 ? "server" : "request";
    else if (error instanceof OpenAI.APIConnectionError || error instanceof Anthropic.APIConnectionError) this.code = "connection";
    else this.code = "stream";
  }
}
