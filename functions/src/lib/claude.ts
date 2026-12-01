// Shared Claude API wrapper — gets structured JSON output via tool-calling
// (the model is told to call the one tool we give it, so its "input" is
// already parsed, schema-shaped JSON, not free text to hope-and-parse). Used by
// parseBodyScan, generateProgram, and generateMealPlan.
import Anthropic from "@anthropic-ai/sdk";
import type { ZodIssue, ZodSchema } from "zod";
import * as logger from "firebase-functions/logger";
import { estimateCostUsd } from "./pricing";

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not configured.");
    client = new Anthropic({ apiKey });
  }
  return client;
}

// Exported so callers that persist the model id alongside generated content
// (e.g. generateProgram.ts's `model:` field) reference this single source of
// truth instead of redeclaring the literal — a future model bump only needs
// to change it here.
export const MODEL = "claude-sonnet-5-5";

// For small, narrow calls where speed and cost matter more than depth (the
// Program page's exercise-swap suggestions).
export const FAST_MODEL = "claude-haiku-5-5";

// The lowest thinking setting each model accepts: Sonnet 5.5 turns thinking
// off with "between_tools" (it rejects "disabled"), Haiku 5.5 with
// "disabled". The SDK's types predate "between_tools", hence the cast.
function lowestThinking(model: string): Anthropic.Messages.ThinkingConfigParam {
  return (model.startsWith("claude-haiku") ? { type: "disabled" } : { type: "between_tools" }) as unknown as Anthropic.Messages.ThinkingConfigParam;
}

// Ceiling for the larger max_tokens a truncated call is retried with. Kept
// under the non-streaming request limits the SDK enforces.
const MAX_TOKENS_CEILING = 16000;

export class StructuredOutputError extends Error {
  constructor(message: string, readonly issues: ZodIssue[]) {
    super(message);
    this.name = "StructuredOutputError";
  }
}

interface ExtractJsonParams<T> {
  system: string;
  userText?: string;
  pdfBase64?: string; // if provided, sent as a document content block alongside userText
  toolName: string;
  toolDescription: string;
  /** JSON-Schema (not zod) describing the tool's expected input shape — this is what constrains the model's output. */
  inputSchema: Record<string, unknown>;
  /** Zod schema used to validate the model's output server-side before trusting it. */
  validator: ZodSchema<T>;
  maxTokens?: number;
  /** Overrides the default model (e.g. to try a faster/cheaper tier for a lower-stakes call). */
  model?: string;
}

/**
 * The tool input with any string that holds a JSON array or object replaced by
 * its parsed value, at any depth. The model sometimes sends a nested array as
 * an encoded string (`"sessionLoads": "[{...}]"`) despite the input schema;
 * the value is right, only its wrapping isn't. Only used once the raw input has
 * failed validation, so a genuine string field is never touched otherwise.
 */
export function decodeStringifiedJson(value: unknown): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^[[{]/.test(trimmed)) return value;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed !== null && typeof parsed === "object" ? decodeStringifiedJson(parsed) : value;
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map(decodeStringifiedJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeStringifiedJson(v)]));
  }
  return value;
}

/**
 * Calls Claude with a single tool and validates the tool call it makes.
 * Retries once if the first attempt fails: a response cut off at max_tokens
 * is retried from scratch with double the token limit (the same limit would
 * just get cut off again); any other failure (no tool call, or input that
 * fails the zod validator) is fed back to the model to correct. Output is
 * still schema-constrained by the tool definition, but zod catches semantic
 * issues (e.g. an out-of-range number) the JSON Schema alone might miss.
 */
export async function extractStructuredJson<T>(params: ExtractJsonParams<T>): Promise<T> {
  const anthropic = getClient();
  const content: Array<Anthropic.Messages.TextBlockParam | Anthropic.Messages.DocumentBlockParam> = [];
  if (params.pdfBase64) {
    content.push({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: params.pdfBase64 },
    });
  }
  if (params.userText) {
    content.push({ type: "text", text: params.userText });
  }

  const tool: Anthropic.Messages.Tool = {
    name: params.toolName,
    description: params.toolDescription,
    input_schema: params.inputSchema as Anthropic.Messages.Tool.InputSchema,
  };

  // Current models reject a forced tool_choice ({ type: "tool" }), so the
  // tool call is requested in the system prompt instead and checked below.
  const system = `${params.system}\n\nRespond only by calling the ${params.toolName} tool.`;
  const messages: Anthropic.Messages.MessageParam[] = [{ role: "user", content }];
  let maxTokens = params.maxTokens ?? 4096;
  let lastError = "";
  let lastIssues: ZodIssue[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const startedAt = Date.now();
    const response = await anthropic.messages.create(
      {
        model: params.model ?? MODEL,
        max_tokens: maxTokens,
        system,
        tools: [tool],
        tool_choice: { type: "auto" },
        // Lowest thinking setting: no extended thinking eating into
        // max_tokens, matching how these calls ran on the previous model.
        thinking: lowestThinking(params.model ?? MODEL),
        messages,
      },
      // SDK default is 2 retries — too thin once many users onboard at once
      // and start tripping Anthropic's rate limits together. We run inside a
      // 300s-budget background job (see onProgramGenerationRequested.ts /
      // onMealPlanGenerationRequested.ts), so there's room to let the SDK's
      // built-in exponential backoff absorb a burst instead of failing fast.
      { maxRetries: 6 }
    );
    // Structured so Cloud Logging queries can answer "is our 300s function
    // timeout / 6-minute stale threshold actually fair?" — and now cost
    // questions too — from real traffic, without a one-off synthetic
    // benchmark or manual token pull.
    const model = params.model ?? MODEL;
    const inputTokens = response.usage?.input_tokens ?? null;
    const outputTokens = response.usage?.output_tokens ?? null;
    logger.info("extractStructuredJson call completed", {
      toolName: params.toolName,
      attempt,
      durationMs: Date.now() - startedAt,
      maxTokens,
      model,
      inputTokens,
      outputTokens,
      costUsd: estimateCostUsd(model, inputTokens, outputTokens),
      stopReason: response.stop_reason,
    });

    if (response.stop_reason === "refusal") {
      throw new Error("Claude declined to generate this output (refusal).");
    }
    if (response.stop_reason === "max_tokens") {
      // Cut off mid-output: the tool input is incomplete, so asking the model
      // to "correct" it at the same limit would fail the same way. Start the
      // conversation over with more room instead.
      lastError = `Output was cut off at max_tokens (${maxTokens}).`;
      maxTokens = Math.min(maxTokens * 2, MAX_TOKENS_CEILING);
      continue;
    }

    const toolUse = response.content.find((b): b is Anthropic.Messages.ToolUseBlock => b.type === "tool_use");
    if (toolUse) {
      const parsed = params.validator.safeParse(toolUse.input);
      if (parsed.success) return parsed.data;
      // A nested array or object sent as an encoded string: decode and
      // re-check before spending a retry on it.
      let decodedInput: unknown;
      try {
        decodedInput = decodeStringifiedJson(toolUse.input);
      } catch {
        decodedInput = toolUse.input; // nested too deep to walk; let the retry handle it
      }
      const decoded = params.validator.safeParse(decodedInput);
      if (decoded.success) {
        logger.warn("extractStructuredJson decoded stringified tool input", { toolName: params.toolName, attempt });
        return decoded.data;
      }
      lastError = parsed.error.message;
      lastIssues = parsed.error.issues;
      logger.warn("extractStructuredJson output failed validation", {
        toolName: params.toolName,
        attempt,
        issues: lastIssues.map((issue) => ({ path: issue.path.join("."), code: issue.code })),
      });
    } else {
      lastError = "Model did not return a tool call.";
      lastIssues = [];
    }

    // Feed the failure back as a proper assistant turn before the retry's
    // correction message -- the Anthropic API requires strictly alternating
    // user/assistant roles, so two consecutive `user` messages (the previous
    // version of this loop) get rejected with a 400 instead of retrying.
    //
    // When that assistant turn contains a tool_use block (the model called
    // the tool but its input failed our zod validator), the API additionally
    // requires the very next user message to carry a matching tool_result —
    // a plain-text user message here gets rejected with "tool_use ids were
    // found without tool_result blocks immediately after". Report the
    // validation failure through that tool_result (marked as an error)
    // instead. If the model didn't call the tool at all, there's no tool_use
    // to pair, so plain text is fine.
    messages.push({ role: "assistant", content: response.content });
    messages.push({
      role: "user",
      content: toolUse
        ? [
            {
              type: "tool_result",
              tool_use_id: toolUse.id,
              content: `Your previous response failed validation: ${lastError}. Please call the tool again with corrected values, passing arrays and objects as JSON values, not as encoded strings.`,
              is_error: true,
            },
          ]
        : `Your previous response failed validation: ${lastError}. Please call the tool again with corrected values, passing arrays and objects as JSON values, not as encoded strings.`,
    });
  }

  throw new StructuredOutputError(`Claude output failed validation after retry: ${lastError}`, lastIssues);
}
