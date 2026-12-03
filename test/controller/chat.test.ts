import { describe, expect, it } from "vitest";
import type { ChatAttempt } from "./chat.ts";
import { ChatFailed, httpTurns, turnOf } from "./chat.ts";

const ANSWER = {
  choices: [
    {
      message: {
        role: "assistant",
        content: null,
        reasoning_details: [{ type: "reasoning.encrypted", data: "sig" }],
        tool_calls: [{ id: "call_1", type: "function", function: { name: "read_page", arguments: "{}" } }],
        refusal: null,
      },
    },
  ],
  usage: { prompt_tokens: 120, completion_tokens: 8 },
};

describe("chat", () => {
  it("reads tool calls and keeps what the model carries between turns", () => {
    const turn = turnOf(ANSWER);
    expect(turn.calls).toEqual([{ id: "call_1", name: "read_page", arguments: "{}" }]);
    expect(turn.message).toEqual({
      role: "assistant",
      content: null,
      reasoning_details: [{ type: "reasoning.encrypted", data: "sig" }],
      tool_calls: ANSWER.choices[0]!.message.tool_calls,
    });
    expect(turn.usage).toEqual({ input: 120, output: 8 });
  });

  it("asks with the tools and the reasoning effort, again after a server failure", async () => {
    const bodies: Record<string, unknown>[] = [];
    let calls = 0;
    const fake = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      calls++;
      return calls === 1 ? new Response("busy", { status: 503 }) : new Response(JSON.stringify(ANSWER));
    }) as unknown as typeof fetch;
    const tools = [{ name: "read_page", description: "Reads.", parameters: { type: "object", properties: {} } }];
    const turn = await httpTurns(fake)(
      { model: "m", baseUrl: "https://x.test/v1", reasoning: "high" },
      [{ role: "user", content: "hi" }],
      tools,
    );
    expect(calls).toBe(2);
    expect(turn.calls[0]?.name).toBe("read_page");
    expect(bodies[0]).toMatchObject({
      model: "m",
      reasoning: { effort: "high" },
      tool_choice: "auto",
      tools: [{ type: "function", function: { name: "read_page" } }],
    });
  });

  it("turns thinking off with reasoning none", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(ANSWER));
    }) as unknown as typeof fetch;
    await httpTurns(fake)({ model: "m", baseUrl: "https://x.test/v1", reasoning: "none" }, [], []);
    expect(bodies[0]?.reasoning).toEqual({ enabled: false });
  });

  it("passes the provider routing as given", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(ANSWER));
    }) as unknown as typeof fetch;
    const provider = { only: ["some-provider"], allow_fallbacks: false };
    await httpTurns(fake)({ model: "m", baseUrl: "https://x.test/v1", provider }, [], []);
    await httpTurns(fake)({ model: "m", baseUrl: "https://x.test/v1" }, [], []);
    expect(bodies[0]?.provider).toEqual(provider);
    expect(bodies[1]).not.toHaveProperty("provider");
  });

  it("does not ask again after a refusal", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;
    await expect(httpTurns(fake)({ model: "m", baseUrl: "https://x.test/v1" }, [], [])).rejects.toBeInstanceOf(
      ChatFailed,
    );
    expect(calls).toBe(1);
  });

  it("records per-attempt HTTP metadata including requestId, provider, cachedTokens, cost, durationMs, and status", async () => {
    let calls = 0;
    const fake = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("rate limited", { status: 429, headers: { "x-request-id": "s2-req-1" } });
      }
      return new Response(
        JSON.stringify({
          id: "gen-s2-2",
          provider: "DeepSeek",
          choices: [{ message: { role: "assistant", content: "Done." } }],
          usage: {
            prompt_tokens: 5000,
            completion_tokens: 40,
            prompt_tokens_details: { cached_tokens: 4000 },
            cost: 0.0025,
          },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const attempts: ChatAttempt[] = [];
    const turn = await httpTurns(fake, (record) => attempts.push(record))(
      { model: "deepseek/test", baseUrl: "https://x.test/v1", reasoning: "low" },
      [{ role: "user", content: "hi" }],
      [],
    );
    expect(turn.requestId).toBe("gen-s2-2");
    expect(turn.provider).toBe("DeepSeek");
    expect(turn.usage).toEqual({ input: 5000, output: 40, cached: 4000, cost: 0.0025 });
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({
      attempt: 1,
      status: 429,
      ok: false,
      requestId: "s2-req-1",
      model: "deepseek/test",
      reasoning: "low",
    });
    expect(attempts[1]).toMatchObject({
      attempt: 2,
      status: 200,
      ok: true,
      requestId: "gen-s2-2",
      provider: "DeepSeek",
      model: "deepseek/test",
      reasoning: "low",
      inputTokens: 5000,
      outputTokens: 40,
      cachedTokens: 4000,
      cost: 0.0025,
    });
    expect(attempts[1]!.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("isolates throwing onAttempt callbacks across retries, 200 turns, and non-retriable 4xx refusals", async () => {
    let calls = 0;
    const retryThenOk = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("network reset");
      if (calls === 2) return new Response("busy", { status: 503 });
      return new Response(JSON.stringify(ANSWER), { status: 200 });
    }) as unknown as typeof fetch;
    const retrySeen: ChatAttempt[] = [];
    const turn = await httpTurns(retryThenOk, (record) => {
      retrySeen.push(record);
      throw new Error("observer failure");
    })({ model: "m", baseUrl: "https://x.test/v1" }, [{ role: "user", content: "hi" }], []);
    expect(turn.calls[0]?.name).toBe("read_page");
    expect(calls).toBe(3);
    expect(retrySeen).toHaveLength(3);
    expect(retrySeen[0]).toMatchObject({ attempt: 1, ok: false, error: "network reset" });
    expect(retrySeen[1]).toMatchObject({ attempt: 2, status: 503, ok: false });
    expect(retrySeen[2]).toMatchObject({ attempt: 3, status: 200, ok: true });

    let refusalCalls = 0;
    const refusal = (async () => {
      refusalCalls += 1;
      return new Response("bad request", { status: 400 });
    }) as unknown as typeof fetch;
    const refusalSeen: ChatAttempt[] = [];
    await expect(
      httpTurns(refusal, (record) => {
        refusalSeen.push(record);
        throw new Error("observer failure");
      })({ model: "m", baseUrl: "https://x.test/v1" }, [], []),
    ).rejects.toBeInstanceOf(ChatFailed);
    expect(refusalCalls).toBe(1);
    expect(refusalSeen).toHaveLength(1);
    expect(refusalSeen[0]).toMatchObject({ attempt: 1, status: 400, ok: false });
  });
});
