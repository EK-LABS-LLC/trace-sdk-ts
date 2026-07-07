import type { Trace } from "../types";

type OtlpAnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: OtlpAnyValue[] } }
  | { kvlistValue: { values: OtlpKeyValue[] } };

interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

interface OtlpSpan {
  traceId: string;
  spanId: string;
  name: string;
  kind: "SPAN_KIND_CLIENT";
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  status: {
    code: "STATUS_CODE_OK" | "STATUS_CODE_ERROR";
    message?: string;
  };
}

export interface OtlpTracePayload {
  resourceSpans: Array<{
    resource: {
      attributes: OtlpKeyValue[];
    };
    scopeSpans: Array<{
      scope: {
        name: string;
      };
      spans: OtlpSpan[];
    }>;
  }>;
}

const SCOPE_NAME = "@eklabs/pulse-sdk";
const MAX_ATTRIBUTE_STRING_LENGTH = 4096;

function toUnixNano(dateIso: string): bigint {
  const milliseconds = Date.parse(dateIso);
  const safeMilliseconds = Number.isFinite(milliseconds) ? milliseconds : Date.now();
  return BigInt(safeMilliseconds) * 1_000_000n;
}

function toAttributeValue(value: unknown): OtlpAnyValue | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value === "string") {
    return { stringValue: value.slice(0, MAX_ATTRIBUTE_STRING_LENGTH) };
  }

  if (typeof value === "boolean") {
    return { boolValue: value };
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return undefined;
    }

    if (Number.isInteger(value)) {
      return { intValue: String(value) };
    }

    return { doubleValue: value };
  }

  if (typeof value === "bigint") {
    return { intValue: value.toString() };
  }

  if (Array.isArray(value)) {
    const values = value
      .map((item) => toAttributeValue(item))
      .filter((item): item is OtlpAnyValue => item !== undefined);

    return { arrayValue: { values } };
  }

  if (typeof value === "object") {
    const values = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => attribute(key, item))
      .filter((item): item is OtlpKeyValue => item !== undefined);

    return { kvlistValue: { values } };
  }

  return { stringValue: String(value).slice(0, MAX_ATTRIBUTE_STRING_LENGTH) };
}

function attribute(key: string, value: unknown): OtlpKeyValue | undefined {
  const attributeValue = toAttributeValue(value);
  return attributeValue ? { key, value: attributeValue } : undefined;
}

function attributes(entries: Array<[string, unknown]>): OtlpKeyValue[] {
  return entries
    .map(([key, value]) => attribute(key, value))
    .filter((item): item is OtlpKeyValue => item !== undefined);
}

function metadataAttributes(metadata: Record<string, unknown> | undefined): OtlpKeyValue[] {
  if (!metadata) {
    return [];
  }

  return Object.entries(metadata)
    .map(([key, value]) => attribute(`pulse.metadata.${key}`, value))
    .filter((item): item is OtlpKeyValue => item !== undefined);
}

function buildSpan(trace: Trace): OtlpSpan {
  const endTimeUnixNano = toUnixNano(trace.timestamp);
  const latencyUnixNano = BigInt(Math.max(0, trace.latency_ms)) * 1_000_000n;
  const startTimeUnixNano =
    endTimeUnixNano > latencyUnixNano ? endTimeUnixNano - latencyUnixNano : endTimeUnixNano;
  const errorMessage =
    typeof trace.error?.message === "string" ? trace.error.message : trace.status;

  return {
    traceId: trace.trace_id,
    spanId: trace.span_id,
    name: trace.trace_name ?? `${trace.provider}.provider_call`,
    kind: "SPAN_KIND_CLIENT",
    startTimeUnixNano: startTimeUnixNano.toString(),
    endTimeUnixNano: endTimeUnixNano.toString(),
    attributes: [
      ...attributes([
        ["gen_ai.operation.name", "chat"],
        ["gen_ai.provider.name", trace.provider],
        ["gen_ai.system", trace.provider],
        ["gen_ai.request.model", trace.model_requested],
        ["gen_ai.response.model", trace.model_used],
        ["gen_ai.usage.input_tokens", trace.input_tokens],
        ["gen_ai.usage.output_tokens", trace.output_tokens],
        ["pulse.source", "sdk"],
        ["pulse.kind", "llm_call"],
        ["pulse.event_type", "provider_request"],
        ["pulse.span.type", "provider_call"],
        ["pulse.trace.id", trace.trace_id],
        ["pulse.trace_id", trace.trace_id],
        ["pulse.span.id", trace.span_id],
        ["pulse.span_id", trace.span_id],
        ["pulse.provider", trace.provider],
        ["pulse.model.requested", trace.model_requested],
        ["pulse.model.used", trace.model_used],
        ["pulse.provider.request_id", trace.provider_request_id],
        ["pulse.tokens.input", trace.input_tokens],
        ["pulse.tokens.output", trace.output_tokens],
        ["pulse.cost.cents", trace.cost_cents],
        ["pulse.latency.ms", trace.latency_ms],
        ["pulse.status", trace.status],
        ["pulse.finish_reason", trace.finish_reason],
        ["pulse.session.id", trace.session_id],
        ["pulse.session_id", trace.session_id],
        ["pulse.session.name", trace.session_name],
        ["pulse.trace.name", trace.trace_name],
        ["pulse.prompt.preview", trace.prompt_preview],
      ]),
      ...metadataAttributes(trace.metadata),
    ],
    status:
      trace.status === "error"
        ? { code: "STATUS_CODE_ERROR", message: errorMessage }
        : { code: "STATUS_CODE_OK" },
  };
}

export function buildOtlpTracePayload(traces: Trace[]): OtlpTracePayload {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: attributes([
            ["service.name", "pulse-typescript-sdk"],
            ["telemetry.sdk.name", SCOPE_NAME],
            ["telemetry.sdk.language", "typescript"],
            ["pulse.sdk.name", SCOPE_NAME],
          ]),
        },
        scopeSpans: [
          {
            scope: {
              name: SCOPE_NAME,
            },
            spans: traces.map((trace) => buildSpan(trace)),
          },
        ],
      },
    ],
  };
}

/**
 * Send buffered traces to the Pulse OTLP HTTP endpoint.
 */
export async function sendTraces(apiUrl: string, apiKey: string, traces: Trace[]): Promise<void> {
  if (traces.length === 0) {
    return;
  }

  const url = `${apiUrl}/v1/traces`;
  const payload = buildOtlpTracePayload(traces);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unknown error");
      console.error(`Pulse SDK: failed to send traces (${response.status}): ${errorText}`);
    }
  } catch (error) {
    console.error("Pulse SDK: network error sending traces:", error);
  }
}
