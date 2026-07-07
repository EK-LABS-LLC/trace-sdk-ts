import type { Trace, Provider, TraceStatus, NormalizedResponse, ObserveOptions } from "../types";
import { generateSpanId, generateTraceId } from "../lib/uuid";
import { calculateCost } from "../lib/pricing";

export interface TraceMetadata {
  sessionId?: string;
  sessionName?: string;
  traceName?: string;
  promptPreview?: string;
  metadata?: Record<string, unknown>;
}

export function extractPulseParams(body: Record<string, unknown>): {
  cleanBody: Record<string, unknown>;
  pulseSessionId?: string;
  pulseSessionName?: string;
  pulseTraceName?: string;
  pulsePromptPreview?: string;
  pulseMetadata?: Record<string, unknown>;
} {
  const {
    pulseSessionId,
    pulseSessionName,
    pulseTraceName,
    pulsePromptPreview,
    pulseMetadata,
    ...cleanBody
  } = body;
  return {
    cleanBody,
    pulseSessionId: pulseSessionId as string | undefined,
    pulseSessionName: pulseSessionName as string | undefined,
    pulseTraceName: pulseTraceName as string | undefined,
    pulsePromptPreview: pulsePromptPreview as string | undefined,
    pulseMetadata: pulseMetadata as Record<string, unknown> | undefined,
  };
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }

  return undefined;
}

function metadataString(
  metadata: Record<string, unknown> | undefined,
  ...keys: string[]
): string | undefined {
  if (!metadata) {
    return undefined;
  }

  return firstString(...keys.map((key) => metadata[key]));
}

export function resolveTraceMetadata(
  observeOptions?: TraceMetadata,
  pulseSessionId?: string,
  pulseMetadata?: Record<string, unknown>,
  pulseSessionName?: string,
  pulseTraceName?: string,
  pulsePromptPreview?: string
): TraceMetadata {
  const mergedMetadata = pulseMetadata
    ? { ...observeOptions?.metadata, ...pulseMetadata }
    : observeOptions?.metadata;

  return {
    sessionId: pulseSessionId ?? observeOptions?.sessionId,
    sessionName: firstString(
      pulseSessionName,
      observeOptions?.sessionName,
      metadataString(mergedMetadata, "sessionName", "session_name", "pulse.session_name")
    ),
    traceName: firstString(
      pulseTraceName,
      observeOptions?.traceName,
      metadataString(mergedMetadata, "traceName", "trace_name", "pulse.trace_name")
    ),
    promptPreview: firstString(
      pulsePromptPreview,
      observeOptions?.promptPreview,
      metadataString(mergedMetadata, "promptPreview", "prompt_preview", "pulse.prompt_preview")
    ),
    metadata: mergedMetadata,
  };
}

/**
 * Calculates elapsed time in milliseconds from a start timestamp
 *
 * @param startTime - High-resolution timestamp from performance.now() or Date.now()
 * @returns Elapsed time in milliseconds
 */
export function calculateElapsedTime(startTime: number): number {
  const endTime = typeof performance !== "undefined" ? performance.now() : Date.now();
  return Math.round(endTime - startTime);
}

/**
 * Gets the current high-resolution timestamp
 * Prefers performance.now() for better precision, falls back to Date.now()
 *
 * @returns Current timestamp in milliseconds
 */
export function getStartTime(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function textFromContent(content: unknown): string | undefined {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    const parts = content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }

        if (part && typeof part === "object") {
          const record = part as Record<string, unknown>;
          return firstString(record.text, record.content);
        }

        return undefined;
      })
      .filter((part): part is string => Boolean(part));

    return parts.length > 0 ? parts.join(" ") : undefined;
  }

  return undefined;
}

function extractPromptPreview(request: Record<string, unknown>): string | undefined {
  const directPrompt = textFromContent(request.prompt);
  if (directPrompt) {
    return directPrompt.slice(0, 200);
  }

  const messages = request.messages;
  if (!Array.isArray(messages)) {
    return undefined;
  }

  const userMessage =
    messages.find(
      (message) =>
        message &&
        typeof message === "object" &&
        (message as Record<string, unknown>).role === "user"
    ) ?? messages[0];

  if (!userMessage || typeof userMessage !== "object") {
    return undefined;
  }

  const preview = textFromContent((userMessage as Record<string, unknown>).content);
  return preview?.slice(0, 200);
}

/**
 * Builds a trace object from request/response data
 *
 * @param request - The original request body sent to the LLM provider
 * @param response - The normalized response from the LLM provider (null if error)
 * @param provider - The provider name (openai, anthropic, openrouter)
 * @param latencyMs - Request latency in milliseconds
 * @param options - Additional trace options (session ID, metadata)
 * @returns A complete Trace object ready for buffering
 */
export function buildTrace(
  request: Record<string, unknown>,
  response: NormalizedResponse | null,
  provider: Provider,
  latencyMs: number,
  options?: TraceMetadata
): Trace {
  const modelRequested = (request.model as string) ?? "unknown";

  // Calculate cost from response data or use provider-supplied cost
  let costCents: number | undefined;
  if (response) {
    // Prefer provider-supplied cost (e.g., OpenRouter)
    if (response.costCents !== undefined) {
      costCents = response.costCents;
    } else if (response.inputTokens !== null && response.outputTokens !== null) {
      // Calculate cost based on model and token usage
      const calculated = calculateCost(response.model, response.inputTokens, response.outputTokens);
      if (calculated !== null) {
        costCents = calculated;
      }
    }
  }

  const trace: Trace = {
    trace_id: generateTraceId(),
    span_id: generateSpanId(),
    timestamp: new Date().toISOString(),
    provider,
    model_requested: modelRequested,
    model_used: response?.model,
    request_body: request,
    response_body: response ? { ...response } : undefined,
    input_tokens: response?.inputTokens ?? undefined,
    output_tokens: response?.outputTokens ?? undefined,
    output_text: response?.content ?? undefined,
    finish_reason: response?.finishReason ?? undefined,
    status: response ? "success" : "error",
    latency_ms: latencyMs,
    cost_cents: costCents,
    session_id: options?.sessionId,
    session_name: options?.sessionName,
    trace_name: options?.traceName,
    prompt_preview: options?.promptPreview ?? extractPromptPreview(request),
    metadata: options?.metadata,
  };

  return trace;
}

/**
 * Builds a trace object for an error response
 *
 * @param request - The original request body sent to the LLM provider
 * @param error - The error that occurred
 * @param provider - The provider name (openai, anthropic, openrouter)
 * @param latencyMs - Request latency in milliseconds
 * @param options - Additional trace options (session ID, metadata)
 * @returns A complete Trace object with error details
 */
export function buildErrorTrace(
  request: Record<string, unknown>,
  error: Error,
  provider: Provider,
  latencyMs: number,
  options?: TraceMetadata
): Trace {
  const modelRequested = (request.model as string) ?? "unknown";

  const trace: Trace = {
    trace_id: generateTraceId(),
    span_id: generateSpanId(),
    timestamp: new Date().toISOString(),
    provider,
    model_requested: modelRequested,
    request_body: request,
    status: "error",
    error: {
      name: error.name,
      message: error.message,
      stack: error.stack,
    },
    latency_ms: latencyMs,
    session_id: options?.sessionId,
    session_name: options?.sessionName,
    trace_name: options?.traceName,
    prompt_preview: options?.promptPreview ?? extractPromptPreview(request),
    metadata: options?.metadata,
  };

  return trace;
}
