// Unit tests for extractStructuredJson's retry-after-validation-failure path.
// The Anthropic SDK is mocked at the module boundary — this tests message
// construction, not real API behavior. Regression coverage for a bug where
// a failed tool_use was followed by a plain-text user message instead of a
// tool_result block, which the real API rejects with a 400.
import { vi, describe, it, expect, beforeEach } from "vitest";
import { z } from "zod";

const mockCreate = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create: mockCreate };
  },
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), log: vi.fn() }));
vi.mock("firebase-functions/logger", () => mockLogger);

import { extractStructuredJson, decodeStringifiedJson } from "../src/lib/claude";

const schema = z.object({ value: z.number().min(0) });

beforeEach(() => {
  mockCreate.mockReset();
  mockLogger.info.mockReset();
  mockLogger.warn.mockReset();
  mockLogger.error.mockReset();
  process.env.ANTHROPIC_API_KEY = "test-key";
});

describe("extractStructuredJson", () => {
  it("follows a failed tool_use with a tool_result block, not plain text, on retry", async () => {
    const badToolUse = {
      type: "tool_use" as const,
      id: "toolu_test123",
      name: "record_thing",
      input: { value: -1 }, // fails the zod validator (min(0))
    };
    const goodToolUse = {
      type: "tool_use" as const,
      id: "toolu_test456",
      name: "record_thing",
      input: { value: 5 },
    };
    mockCreate
      .mockResolvedValueOnce({ content: [badToolUse], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } })
      .mockResolvedValueOnce({ content: [goodToolUse], stop_reason: "tool_use", usage: { input_tokens: 12, output_tokens: 5 } });

    const result = await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object", properties: { value: { type: "number" } } },
      validator: schema,
    });

    expect(result).toEqual({ value: 5 });
    expect(mockCreate).toHaveBeenCalledTimes(2);

    const secondCallMessages = mockCreate.mock.calls[1][0].messages;
    // [0] original user turn, [1] assistant tool_use turn, [2] the retry message.
    const retryMessage = secondCallMessages[2];
    expect(retryMessage.role).toBe("user");
    expect(Array.isArray(retryMessage.content)).toBe(true);
    const toolResult = retryMessage.content.find((b: { type: string }) => b.type === "tool_result");
    expect(toolResult).toBeDefined();
    expect(toolResult.tool_use_id).toBe("toolu_test123");
    expect(toolResult.is_error).toBe(true);
  });

  it("retries with plain text (no tool_result needed) when the model didn't call the tool at all", async () => {
    mockCreate
      .mockResolvedValueOnce({ content: [{ type: "text", text: "I refuse." }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "toolu_test789", name: "record_thing", input: { value: 1 } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 12, output_tokens: 5 },
      });

    const result = await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object", properties: { value: { type: "number" } } },
      validator: schema,
    });

    expect(result).toEqual({ value: 1 });
    const secondCallMessages = mockCreate.mock.calls[1][0].messages;
    expect(secondCallMessages[2].role).toBe("user");
    expect(typeof secondCallMessages[2].content).toBe("string");
  });

  it("requests the tool via auto tool_choice and no extended thinking (current models reject forced tool_choice)", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "toolu_a", name: "record_thing", input: { value: 1 } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object", properties: { value: { type: "number" } } },
      validator: schema,
    });

    const req = mockCreate.mock.calls[0][0];
    expect(req.model).toBe("claude-sonnet-5-5");
    expect(req.tool_choice).toEqual({ type: "auto" });
    expect(req.thinking).toEqual({ type: "between_tools" });
    expect(req.system).toContain("record_thing");
  });

  it("turns thinking off with \"disabled\" on Haiku, which doesn't take \"between_tools\"", async () => {
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "toolu_h", name: "record_thing", input: { value: 1 } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object", properties: { value: { type: "number" } } },
      validator: schema,
      model: "claude-haiku-5-5",
    });

    const req = mockCreate.mock.calls[0][0];
    expect(req.model).toBe("claude-haiku-5-5");
    expect(req.thinking).toEqual({ type: "disabled" });
  });

  it("retries a response cut off at max_tokens from scratch with double the limit", async () => {
    mockCreate
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "toolu_cut", name: "record_thing", input: {} }],
        stop_reason: "max_tokens",
        usage: { input_tokens: 10, output_tokens: 3000 },
      })
      .mockResolvedValueOnce({
        content: [{ type: "tool_use", id: "toolu_ok", name: "record_thing", input: { value: 2 } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 10, output_tokens: 3500 },
      });

    const result = await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object", properties: { value: { type: "number" } } },
      validator: schema,
      maxTokens: 3000,
    });

    expect(result).toEqual({ value: 2 });
    expect(mockCreate.mock.calls[0][0].max_tokens).toBe(3000);
    expect(mockCreate.mock.calls[1][0].max_tokens).toBe(6000);
    // No truncated assistant turn or correction message carried into the retry.
    expect(mockCreate.mock.calls[1][0].messages).toHaveLength(1);
  });

  it("caps the retried max_tokens at 16000", async () => {
    mockCreate.mockResolvedValue({ content: [], stop_reason: "max_tokens", usage: { input_tokens: 1, output_tokens: 1 } });

    await expect(
      extractStructuredJson({
        system: "sys",
        userText: "hi",
        toolName: "record_thing",
        toolDescription: "desc",
        inputSchema: { type: "object", properties: { value: { type: "number" } } },
        validator: schema,
        maxTokens: 12000,
      })
    ).rejects.toThrow(/max_tokens/);
    expect(mockCreate.mock.calls[1][0].max_tokens).toBe(16000);
  });

  it("fails fast on a refusal instead of retrying", async () => {
    mockCreate.mockResolvedValueOnce({ content: [], stop_reason: "refusal", usage: { input_tokens: 1, output_tokens: 0 } });

    await expect(
      extractStructuredJson({
        system: "sys",
        userText: "hi",
        toolName: "record_thing",
        toolDescription: "desc",
        inputSchema: { type: "object", properties: { value: { type: "number" } } },
        validator: schema,
      })
    ).rejects.toThrow(/refusal/);
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("accepts a nested array sent as a JSON string without a retry", async () => {
    // Seen in production: a group member layer's sessionLoads came back as
    // "[{...}]" on both attempts and the whole update failed.
    const loadsSchema = z.object({
      note: z.string(),
      sessionLoads: z.array(z.object({ day: z.string(), exercises: z.array(z.object({ name: z.string() })) })),
    });
    const loads = [{ day: "Monday", exercises: [{ name: "Squat" }] }];
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "toolu_str", name: "record_thing", input: { note: "[not json", sessionLoads: JSON.stringify(loads) } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const result = await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object" },
      validator: loadsSchema,
    });

    expect(result).toEqual({ note: "[not json", sessionLoads: loads });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it("leaves a genuine string field alone when the input already validates", async () => {
    const textSchema = z.object({ text: z.string() });
    mockCreate.mockResolvedValueOnce({
      content: [{ type: "tool_use", id: "toolu_txt", name: "record_thing", input: { text: "[1,2]" } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 10, output_tokens: 5 },
    });

    const result = await extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object" },
      validator: textSchema,
    });

    expect(result).toEqual({ text: "[1,2]" });
  });
});

describe("decodeStringifiedJson", () => {
  it("decodes JSON arrays and objects in strings at any depth, leaving other strings as they are", () => {
    expect(decodeStringifiedJson({
      a: '[{"b":"{\\"c\\":1}"}]',
      d: "plain",
      e: "[not json",
      f: "42",
      g: "null",
      h: [' {"x": true} '],
    })).toEqual({ a: [{ b: { c: 1 } }], d: "plain", e: "[not json", f: "42", g: "null", h: [{ x: true }] });
  });
});

describe("extractStructuredJson validation logging", () => {
  const FAILED = "extractStructuredJson output failed validation";
  const nestedSchema = z.object({
    note: z.string().min(1),
    limiter: z.object({ cause: z.enum(["fatigue", "heat"]) }),
  });
  const toolReply = (input: unknown, stop_reason = "tool_use") => ({
    content: [{ type: "tool_use", id: "toolu_log", name: "record_thing", input }],
    stop_reason,
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  const run = (validator: z.ZodType<unknown> = nestedSchema) =>
    extractStructuredJson({
      system: "sys",
      userText: "hi",
      toolName: "record_thing",
      toolDescription: "desc",
      inputSchema: { type: "object" },
      validator,
    });
  const failedWarns = () => mockLogger.warn.mock.calls.filter((c) => c[0] === FAILED);
  const valid = { note: "ok", limiter: { cause: "fatigue" } };

  it("logs the failed attempt once, with path and code only, when a retry then succeeds", async () => {
    mockCreate
      .mockResolvedValueOnce(toolReply({ note: "", limiter: { cause: "fatigue" } }))
      .mockResolvedValueOnce(toolReply(valid));

    await expect(run()).resolves.toEqual(valid);

    expect(failedWarns()).toEqual([[FAILED, { toolName: "record_thing", attempt: 0, issues: [{ path: "note", code: "too_small" }] }]]);
  });

  it("logs each failed attempt with its attempt number, then still throws StructuredOutputError", async () => {
    mockCreate
      .mockResolvedValueOnce(toolReply({ note: "", limiter: { cause: "fatigue" } }))
      .mockResolvedValueOnce(toolReply({ note: "fine", limiter: { cause: "heat-x" } }));

    await expect(run()).rejects.toMatchObject({
      name: "StructuredOutputError",
      message: expect.stringContaining("Claude output failed validation after retry"),
      issues: [expect.objectContaining({ code: "invalid_enum_value" })],
    });

    expect(failedWarns().map((c) => [c[1].attempt, c[1].issues])).toEqual([
      [0, [{ path: "note", code: "too_small" }]],
      [1, [{ path: "limiter.cause", code: "invalid_enum_value" }]],
    ]);
  });

  it("logs nothing about validation when the first attempt passes", async () => {
    mockCreate.mockResolvedValueOnce(toolReply(valid));
    await run();
    expect(failedWarns()).toEqual([]);
  });

  it("logs no validation failure when a stringified nested value is decoded and accepted", async () => {
    const arraySchema = z.object({ items: z.array(z.object({ n: z.number() })) });
    mockCreate.mockResolvedValueOnce(toolReply({ items: '[{"n":1}]' }));

    await expect(run(arraySchema)).resolves.toEqual({ items: [{ n: 1 }] });

    expect(failedWarns()).toEqual([]);
    expect(mockLogger.warn).toHaveBeenCalledWith("extractStructuredJson decoded stringified tool input", { toolName: "record_thing", attempt: 0 });
  });

  it("logs the path and zod code of a nested failure, never the value or the zod message", async () => {
    const secretCause = "SECRET-X";
    const secretNote = "free text from the athlete: knee pain at km 12";
    mockCreate
      .mockResolvedValueOnce(toolReply({ note: secretNote, limiter: { cause: secretCause } }))
      .mockResolvedValueOnce(toolReply(valid));

    await run();

    expect(failedWarns()).toHaveLength(1);
    const [[, payload]] = failedWarns();
    expect(payload.issues).toEqual([{ path: "limiter.cause", code: "invalid_enum_value" }]);
    const logged = JSON.stringify(failedWarns());
    expect(logged).not.toContain(secretCause);
    expect(logged).not.toContain(secretNote);
    expect(logged).not.toContain("Invalid enum value");
    expect(logged).not.toContain("Expected");
  });

  it("logs no validation failure for a max_tokens cut-off or a missing tool call", async () => {
    mockCreate
      .mockResolvedValueOnce(toolReply({}, "max_tokens"))
      .mockResolvedValueOnce({ content: [{ type: "text", text: "no tool" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } });

    await expect(run()).rejects.toMatchObject({ name: "StructuredOutputError", issues: [] });

    expect(failedWarns()).toEqual([]);
  });
});
