import { afterEach, describe, expect, it } from "bun:test";
import { Provider, type Trace } from "../src/types";
import { buildTrace, resolveTraceMetadata } from "../src/providers/base";
import { buildOtlpTracePayload, sendTraces } from "../src/transport/http";

const originalFetch = globalThis.fetch;

function sampleTrace(overrides: Partial<Trace> = {}): Trace {
  return {
    trace_id: "11111111111111111111111111111111",
    span_id: "2222222222222222",
    timestamp: "2026-07-07T12:00:00.250Z",
    provider: Provider.OpenAI,
    model_requested: "gpt-4o-mini",
    model_used: "gpt-4o-mini-2024-07-18",
    request_body: { model: "gpt-4o-mini" },
    response_body: { model: "gpt-4o-mini-2024-07-18" },
    input_tokens: 10,
    output_tokens: 20,
    output_text: "Hello",
    finish_reason: "stop",
    status: "success",
    latency_ms: 250,
    cost_cents: 0.002,
    session_id: "session-123",
    session_name: "Support chat",
    trace_name: "First answer",
    prompt_preview: "Say hello",
    metadata: { tenant: "acme", retry: false },
    ...overrides,
  };
}

function readAttribute(
  span: ReturnType<
    typeof buildOtlpTracePayload
  >["resourceSpans"][number]["scopeSpans"][number]["spans"][number],
  key: string
): unknown {
  const value = span.attributes.find((item) => item.key === key)?.value;

  if (!value) {
    return undefined;
  }

  if ("stringValue" in value) return value.stringValue;
  if ("boolValue" in value) return value.boolValue;
  if ("intValue" in value) return value.intValue;
  if ("doubleValue" in value) return value.doubleValue;

  return value;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("buildOtlpTracePayload", () => {
  it("resolves trace naming from observe options, pulse params, and metadata", () => {
    const metadata = resolveTraceMetadata(
      {
        sessionId: "observe-session",
        sessionName: "Observe session",
        traceName: "Observe trace",
        metadata: { traceName: "Metadata trace", prompt_preview: "Metadata prompt" },
      },
      "call-session",
      { session_name: "Metadata session" },
      undefined,
      "Call trace"
    );

    expect(metadata).toEqual({
      sessionId: "call-session",
      sessionName: "Observe session",
      traceName: "Call trace",
      promptPreview: "Metadata prompt",
      metadata: {
        traceName: "Metadata trace",
        prompt_preview: "Metadata prompt",
        session_name: "Metadata session",
      },
    });
  });

  it("uses OTel-compatible IDs from constructed traces", () => {
    const trace = buildTrace(
      {
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "Explain OTLP traces" }],
      },
      {
        content: "OTLP exports telemetry.",
        inputTokens: 11,
        outputTokens: 7,
        finishReason: "stop",
        model: "gpt-4o-mini",
      },
      Provider.OpenAI,
      125,
      { sessionId: "session-123" }
    );

    expect(trace.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(trace.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(trace.prompt_preview).toBe("Explain OTLP traces");
  });

  it("serializes traces as OTLP HTTP JSON spans", () => {
    const payload = buildOtlpTracePayload([sampleTrace()]);
    const span = payload.resourceSpans[0]?.scopeSpans[0]?.spans[0];

    expect(span).toBeDefined();
    expect(span?.traceId).toBe("11111111111111111111111111111111");
    expect(span?.spanId).toBe("2222222222222222");
    expect(span?.name).toBe("First answer");
    expect(span?.kind).toBe("SPAN_KIND_CLIENT");
    expect(span?.status.code).toBe("STATUS_CODE_OK");
    expect(span?.startTimeUnixNano).toBe("1783425600000000000");
    expect(span?.endTimeUnixNano).toBe("1783425600250000000");
    expect(readAttribute(span!, "gen_ai.system")).toBe("openai");
    expect(readAttribute(span!, "gen_ai.request.model")).toBe("gpt-4o-mini");
    expect(readAttribute(span!, "gen_ai.response.model")).toBe("gpt-4o-mini-2024-07-18");
    expect(readAttribute(span!, "gen_ai.usage.input_tokens")).toBe("10");
    expect(readAttribute(span!, "gen_ai.usage.output_tokens")).toBe("20");
    expect(readAttribute(span!, "pulse.span.type")).toBe("provider_call");
    expect(readAttribute(span!, "pulse.cost.cents")).toBe(0.002);
    expect(readAttribute(span!, "pulse.session.id")).toBe("session-123");
    expect(readAttribute(span!, "pulse.session.name")).toBe("Support chat");
    expect(readAttribute(span!, "pulse.trace.name")).toBe("First answer");
    expect(readAttribute(span!, "pulse.prompt.preview")).toBe("Say hello");
    expect(readAttribute(span!, "pulse.metadata.tenant")).toBe("acme");
    expect(readAttribute(span!, "pulse.metadata.retry")).toBe(false);
  });

  it("marks error spans with an OTLP error status", () => {
    const payload = buildOtlpTracePayload([
      sampleTrace({
        status: "error",
        error: { message: "provider unavailable" },
        model_used: undefined,
        input_tokens: undefined,
        output_tokens: undefined,
      }),
    ]);
    const span = payload.resourceSpans[0]?.scopeSpans[0]?.spans[0];

    expect(span?.status).toEqual({
      code: "STATUS_CODE_ERROR",
      message: "provider unavailable",
    });
  });
});

describe("sendTraces", () => {
  it("posts OTLP JSON to /v1/traces", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return Promise.resolve(new Response(null, { status: 200 }));
    }) as typeof fetch;

    await sendTraces("https://pulse.example", "pulse_sk_test", [sampleTrace()]);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://pulse.example/v1/traces");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({
      Authorization: "Bearer pulse_sk_test",
      "Content-Type": "application/json",
    });

    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.resourceSpans[0].scopeSpans[0].spans).toHaveLength(1);
  });
});
