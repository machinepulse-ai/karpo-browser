/**
 * The MCP server as tear properties: `serve` reads messages from stdin, one a
 * line, and answers on stdout, so a fake stdin/stdout drives it like a client
 * would -
 *
 * - every answer is a JSON-RPC 2.0 message with the id of its request, and a
 *   notification is answered with nothing;
 * - a line that is not JSON is refused as a parse error (id null), and the
 *   server goes on with the next line;
 * - the protocol version negotiated is stable: initializing with the version
 *   answered asks for the same one;
 * - the tools listed are named once each, with a description and a schema;
 * - an unknown tool or unusable arguments is refused by params, and the
 *   server goes on;
 * - a message split anywhere in its bytes, even inside a character, is read
 *   whole.
 */

import { PassThrough } from "node:stream";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect, it, vi } from "vitest";
import { serve } from "../../src/mcp.ts";

/** A line that is not JSON, as the server reads it. */
const NOT_JSON = "this is not json";
/** The protocol versions the server speaks (mcp.ts PROTOCOL_VERSIONS), and one it does not. */
const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const UNSUPPORTED_PROTOCOL_VERSION = "1999-01-01";
/** The JSON-RPC version every message carries. */
const JSONRPC_VERSION = "2.0";
/** The JSON-RPC error codes the server answers with (mcp.ts). */
const PARSE_ERROR = -32700;
const INVALID_PARAMS = -32602;

interface Answer {
  jsonrpc?: string;
  id?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
  method?: string;
}

const ping = (id: unknown) => JSON.stringify({ jsonrpc: JSONRPC_VERSION, id, method: "ping" });
/** An id and its message whose UTF-8 takes several bytes, and the least offset a split can be at. */
const MULTIBYTE_ID = "é😀𝄞";
const MULTIBYTE_LINE = Buffer.from(`${ping(MULTIBYTE_ID)}\n`, "utf8");
const MIN_SPLIT_OFFSET = 1;

/** Serves the messages written (`lines`, each ending a line unless it is bytes), and answers read. */
async function exchange(lines: (string | Uint8Array)[]): Promise<Answer[]> {
  const input = new PassThrough();
  const written: string[] = [];
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
  Object.defineProperty(process, "stdin", { value: input, configurable: true });
  const write = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    written.push(String(chunk));
    return true;
  }) as never);
  try {
    const served = serve();
    for (const line of lines) {
      input.write(line);
      // One write read at a time: the server's framing, not the stream's buffering, must join them.
      await new Promise((resolve) => setImmediate(resolve));
    }
    input.end();
    await served;
  } finally {
    write.mockRestore();
    if (stdin) Object.defineProperty(process, "stdin", stdin);
  }
  return written.map((text) => JSON.parse(text) as Answer);
}

const one = (answers: Answer[]) => answers[0]!;

describe("the MCP server", () => {
  propTest(
    "answers each request with its id, in JSON-RPC, and a notification with nothing",
    property(gen.constantFrom(1, "seven", 0), async (id) => {
      const answers = await exchange([
        `${ping(id)}\n`,
        `${JSON.stringify({ jsonrpc: JSONRPC_VERSION, method: "notifications/initialized" })}\n`,
      ]);
      expect(answers).toHaveLength(1);
      expect(one(answers).jsonrpc).toBe(JSONRPC_VERSION);
      expect(one(answers).id).toBe(id);
      expect(one(answers).result).toEqual({});
    }),
  );

  propTest(
    "refuses a line that is not JSON, then serves the next one",
    property(gen.constantFrom(1, 2, "x"), async (id) => {
      const answers = await exchange([`${NOT_JSON}\n`, `${ping(id)}\n`]);
      expect(answers).toHaveLength(2);
      expect(one(answers).id).toBeNull();
      expect(one(answers).error?.code).toBe(PARSE_ERROR);
      expect(answers[1]!.id).toBe(id);
      expect(answers[1]!.result).toEqual({});
    }),
  );

  propTest(
    "negotiates a protocol version that asks for itself",
    property(gen.constantFrom(...SUPPORTED, UNSUPPORTED_PROTOCOL_VERSION, ""), async (asked) => {
      const initialize = (version: string) =>
        JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 1, method: "initialize", params: { protocolVersion: version } });
      const first = one(await exchange([`${initialize(asked)}\n`]));
      const version = (first.result as { protocolVersion: string }).protocolVersion;
      const again = one(await exchange([`${initialize(version)}\n`]));
      expect((again.result as { protocolVersion: string }).protocolVersion).toBe(version);
      // The three versions the server knows (mcp.ts PROTOCOL_VERSIONS) are echoed as asked.
      if (SUPPORTED.includes(asked)) expect(version).toBe(asked);
    }),
  );

  it("lists each tool once, described and schema'd", async () => {
    const answers = await exchange([`${JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 1, method: "tools/list" })}\n`]);
    const tools = (one(answers).result as { tools: { name: string; description: string; inputSchema: unknown }[] })
      .tools;
    expect(tools.length).toBeGreaterThan(0);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.name).not.toBe("");
      expect(tool.description).not.toBe("");
      expect(tool.inputSchema).toBeDefined();
    }
  });

  propTest(
    "refuses an unknown tool or unusable arguments by params, then serves on",
    property(
      gen.constantFrom(
        { name: "no_such_tool", arguments: {} },
        { name: "click", arguments: {} },
        { name: "click", arguments: { element: "the first" } },
        { name: "type", arguments: { element: 2 } },
        { name: "select", arguments: { element: 2, option: "" } },
        { name: "press_enter", arguments: {} },
        { name: "scroll", arguments: { direction: "sideways" } },
      ),
      async (call) => {
        const answers = await exchange([
          `${JSON.stringify({ jsonrpc: JSONRPC_VERSION, id: 1, method: "tools/call", params: call })}\n`,
          `${ping(2)}\n`,
        ]);
        // A call is answered from its queue, after the ping that came later.
        const called = answers.find((answer) => answer.id === 1);
        expect(called?.error?.code).toBe(INVALID_PARAMS);
        const later = answers.find((answer) => answer.id === 2);
        expect(later?.result).toEqual({});
      },
    ),
  );

  propTest(
    "reads a message split anywhere in its bytes, even inside a character",
    property(gen.int(MIN_SPLIT_OFFSET, MULTIBYTE_LINE.length - 1), async (cut) => {
      const answers = await exchange([MULTIBYTE_LINE.subarray(0, cut), MULTIBYTE_LINE.subarray(cut)]);
      expect(answers).toHaveLength(1);
      expect(one(answers).id).toBe(MULTIBYTE_ID);
      expect(one(answers).result).toEqual({});
    }),
  );
});
