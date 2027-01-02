// Streaming chat over two wire formats: the OpenAI-compatible
// `/chat/completions` (local servers, gateways) and the Anthropic Messages
// API. Both turn into one event stream: text deltas, tool calls, the end.
import type { AiConfig } from "./ai-config.ts";

export type ToolCall = { id: string; name: string; args: Record<string, unknown> };

/** An image sent with a message. `data` is base64 and stays in memory: a kept conversation holds only the name. */
export type TurnImage = { name: string; mime: string; data?: string };

export type ChatTurn =
  | { role: "user"; text: string; images?: TurnImage[]; /** When it was sent, which also tells it from others; not for the provider. */ at?: number }
  | { role: "assistant"; text: string; toolCalls?: ToolCall[] }
  | { role: "tool"; callId: string; name: string; result: string };

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "tool"; call: ToolCall }
  /** The model thinks; what it thinks is neither shown nor kept. */
  | { type: "thinking" }
  /** The model began to write a tool call, which can take a while before it is whole. */
  | { type: "calling"; name: string }
  | { type: "done"; reason: string };

export type ChatRequest = {
  config: AiConfig;
  key: string;
  system: string;
  turns: ChatTurn[];
  tools: ToolSpec[];
  signal?: AbortSignal;
  fetch?: typeof fetch;
};

/** A failure with a sentence of the app's own for the user; nothing the provider wrote is in it. */
export class ProviderError extends Error {
  readonly status?: number;
  readonly kind?: ProblemKind;
  constructor(message: string, status?: number, kind?: ProblemKind) { super(message); this.name = "ProviderError"; this.status = status; this.kind = kind; }
}

/** Splits a server-sent-events body into its `data:` payloads. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  const flush = function* () {
    if (data.length) yield data.join("\n");
    data = [];
  };
  for (;;) {
    const { value, done } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let newline: number;
    while ((newline = buffer.search(/\r?\n/)) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + (buffer[newline] === "\r" ? 2 : 1));
      if (line === "") yield* flush();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (done) break;
  }
  if (buffer.startsWith("data:")) data.push(buffer.slice(5).replace(/^ /, ""));
  yield* flush();
}

function trimSlash(url: string) { return url.replace(/\/+$/, ""); }

function parseArgs(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : { value };
  } catch {
    return { _unparsed: text };
  }
}

/** What went wrong, as far as the app can tell. */
export type ProblemKind = "key" | "allowed" | "missing" | "model" | "busy" | "credit" | "overloaded" | "long" | "images" | "request";

const SAID: Record<ProblemKind, string> = {
  key: "The provider refused the key.",
  allowed: "The provider does not allow this with your key.",
  missing: "The address or model was not found.",
  model: "The provider does not have this model.",
  busy: "The provider is rate limiting; try again shortly.",
  credit: "The account at the provider has no credit left.",
  overloaded: "The provider is overloaded; try again shortly.",
  long: "The conversation is too long for this model. Start a new chat, or attach less.",
  images: "The model does not take images.",
  request: "The provider did not accept the request.",
};
/** The names providers give their errors. Anything else is not repeated. */
const NAMED: Record<string, ProblemKind> = {
  invalid_api_key: "key", authentication_error: "key", permission_error: "allowed", permission_denied: "allowed",
  model_not_found: "model", not_found_error: "missing", rate_limit_error: "busy", rate_limit_exceeded: "busy",
  insufficient_quota: "credit", billing_error: "credit", billing_hard_limit_reached: "credit",
  overloaded_error: "overloaded", server_overloaded: "overloaded", context_length_exceeded: "long", request_too_large: "long",
  exceed_context_size_error: "long", invalid_request_error: "request",
};
/** What a server without such names says, in a sentence and not a quoted request. Only which one matched is used, never the words. */
const WORDED: [RegExp, ProblemKind][] = [
  [/context (length|window|size)|maximum context|too many tokens|prompt is too long/i, "long"],
  [/\b(images?|vision|multimodal|modalit\w*)\b/i, "images"],
  [/\bmodel\b.{0,80}\b(not found|does not exist|not exist)\b/i, "model"],
];
const STATUS: Record<number, ProblemKind> = { 401: "key", 402: "credit", 403: "key", 404: "missing", 413: "long", 429: "busy", 503: "overloaded", 529: "overloaded" };

/**
 * A provider's failure in the app's own words, with the status. Some servers
 * quote the request or the key in what they say, and an error is shown, kept
 * with the chat and listed under Connections: so nothing they write is passed on.
 */
export function providerProblem(status: number | undefined, body: unknown, images = false): ProviderError {
  const record = (value: unknown) => value && typeof value === "object" ? value as Record<string, unknown> : {};
  const whole = record(body), error = record(whole.error);
  const named = [error.code, error.type, whole.code].flatMap((name) => typeof name === "string" && Object.hasOwn(NAMED, name) ? [NAMED[name]] : []);
  const words = [error.message, whole.message, whole.error, body].find((text) => typeof text === "string") as string | undefined ?? "";
  const worded = words.length > 400 ? undefined : WORDED.find(([pattern, kind]) => (kind !== "images" || images) && pattern.test(words))?.[1];
  const byStatus = status === undefined ? undefined : STATUS[status];
  const kind = named.find((name) => name !== "request" && name !== "missing") ?? (byStatus && byStatus !== "missing" ? byStatus : undefined) ?? worded ?? byStatus ?? named[0];
  const answered = status === undefined ? "" : `The provider answered ${status}.`;
  return new ProviderError(kind ? [SAID[kind], status === undefined ? "" : `(${status})`].filter(Boolean).join(" ") : answered || "The provider reported an error.", status, kind);
}

async function failure(response: Response, images = false): Promise<ProviderError> {
  const text = await response.text().catch(() => "");
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* not JSON: its words are only looked at */ }
  return providerProblem(response.status, body, images);
}

const hasImages = (request: ChatRequest) => request.turns.some((turn) => turn.role === "user" && turn.images?.some((image) => image.data));

async function send(request: ChatRequest, url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  const run = request.fetch ?? globalThis.fetch.bind(globalThis);
  const sent = JSON.stringify(body);
  let response: Response;
  try {
    response = await run(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: sent, signal: request.signal });
  } catch (error) {
    if ((error as Error)?.name === "AbortError") throw error;
    throw new ProviderError("Could not reach the provider. Check the address, that it is running, and that it allows requests from this app (CORS).");
  }
  if (!response.ok) {
    const problem = await failure(response, hasImages(request));
    // Some servers give no reason a program can read when a chat is too long for the model.
    throw problem.status === 400 && (!problem.kind || problem.kind === "request") && sent.length > 300_000 ? providerProblem(413, null) : problem;
  }
  if (!response.body) throw new ProviderError("The provider sent no answer.");
  return response;
}

const gone = (image: TurnImage) => `[The image ${image.name} was sent earlier and is not kept.]`;

/** What the model is told about a call that was never answered: the reply was stopped, or the app closed. */
export const UNFINISHED = "This did not finish: the reply was stopped or the app was closed. It may have been done or not. Look first before doing it again.";

/**
 * The turns as every provider takes them. They refuse a chat, each time and
 * with a plain 400, when a tool call has no result, a result has no call, or
 * a message of the model is empty.
 */
export function wholeTurns(turns: readonly ChatTurn[]): ChatTurn[] {
  const out: ChatTurn[] = [];
  for (let index = 0; index < turns.length; index++) {
    const turn = turns[index];
    if (turn.role === "tool") continue;
    if (turn.role === "user") { out.push(turn); continue; }
    if (!turn.text && !turn.toolCalls?.length) continue;
    out.push(turn);
    const results = new Map<string, ChatTurn>();
    for (let next = turns[index + 1]; next?.role === "tool"; next = turns[++index + 1]) if (!results.has(next.callId)) results.set(next.callId, next);
    for (const call of turn.toolCalls ?? []) out.push(results.get(call.id) ?? { role: "tool", callId: call.id, name: call.name, result: UNFINISHED });
  }
  return out;
}

function openaiMessages(system: string, turns: ChatTurn[]) {
  const out: unknown[] = [{ role: "system", content: system }];
  for (const turn of turns) {
    if (turn.role === "user") out.push({ role: "user", content: turn.images?.length ? [
      ...turn.images.map((image) => image.data ? { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.data}` } }
        : { type: "text", text: gone(image) }),
      { type: "text", text: turn.text },
    ] : turn.text });
    else if (turn.role === "assistant") out.push({
      role: "assistant", content: turn.text || null,
      ...(turn.toolCalls?.length ? { tool_calls: turn.toolCalls.map((call) => ({
        id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) },
      })) } : {}),
    });
    else out.push({ role: "tool", tool_call_id: turn.callId, content: turn.result });
  }
  return out;
}

/** An error in the middle of an answer; some gateways put the status in its code. */
function streamError(error: unknown, request: ChatRequest): ProviderError {
  const code = (error as { code?: unknown } | null)?.code;
  return providerProblem(typeof code === "number" && code >= 400 && code < 600 ? code : undefined, { error }, hasImages(request));
}

async function* openaiStream(request: ChatRequest): AsyncGenerator<StreamEvent> {
  const { config, key } = request;
  const response = await send(request, `${trimSlash(config.baseUrl)}/chat/completions`,
    key ? { authorization: `Bearer ${key}` } : {}, {
      model: config.model, stream: true,
      messages: openaiMessages(request.system, request.turns),
      ...(request.tools.length ? { tools: request.tools.map((tool) => ({ type: "function", function: tool })) } : {}),
    });
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let reason = "stop";
  for await (const data of sseData(response.body!)) {
    if (data === "[DONE]") break;
    let chunk: any;
    try { chunk = JSON.parse(data); } catch { continue; }
    if (chunk?.error) throw streamError(chunk.error, request);
    const choice = chunk?.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};
    // Not part of the common format: DeepSeek, vLLM and llama.cpp use the first name, Ollama and OpenRouter the second.
    if (delta.reasoning_content || delta.reasoning) yield { type: "thinking" };
    if (typeof delta.content === "string" && delta.content) yield { type: "text", delta: delta.content };
    for (const part of delta.tool_calls ?? []) {
      const index = typeof part.index === "number" ? part.index : calls.size;
      const call = calls.get(index) ?? { id: "", name: "", args: "" };
      if (!call.name && part.function?.name) yield { type: "calling", name: part.function.name };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.name += part.function.name;
      if (part.function?.arguments) call.args += part.function.arguments;
      calls.set(index, call);
    }
    if (choice.finish_reason) reason = choice.finish_reason;
  }
  for (const [index, call] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
    if (call.name) yield { type: "tool", call: { id: call.id || `call_${index}`, name: call.name, args: parseArgs(call.args) } };
  }
  yield { type: "done", reason };
}

function anthropicMessages(turns: ChatTurn[]) {
  const out: { role: "user" | "assistant"; content: unknown[] }[] = [];
  const push = (role: "user" | "assistant", block: unknown) => {
    const last = out[out.length - 1];
    if (last?.role === role) last.content.push(block);
    else out.push({ role, content: [block] });
  };
  for (const turn of turns) {
    if (turn.role === "user") {
      for (const image of turn.images ?? []) push("user", image.data
        ? { type: "image", source: { type: "base64", media_type: image.mime, data: image.data } } : { type: "text", text: gone(image) });
      push("user", { type: "text", text: turn.text });
    }
    else if (turn.role === "assistant") {
      if (turn.text) push("assistant", { type: "text", text: turn.text });
      for (const call of turn.toolCalls ?? []) push("assistant", { type: "tool_use", id: call.id, name: call.name, input: call.args });
    } else push("user", { type: "tool_result", tool_use_id: turn.callId, content: turn.result });
  }
  return out;
}

async function* anthropicStream(request: ChatRequest): AsyncGenerator<StreamEvent> {
  const { config, key } = request;
  const response = await send(request, `${trimSlash(config.baseUrl)}/v1/messages`, {
    "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true",
  }, {
    model: config.model, max_tokens: 16_000, stream: true, system: request.system,
    messages: anthropicMessages(request.turns),
    ...(request.tools.length ? { tools: request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })) } : {}),
  });
  const blocks = new Map<number, { id: string; name: string; json: string }>();
  let reason = "end_turn";
  for await (const data of sseData(response.body!)) {
    let event: any;
    try { event = JSON.parse(data); } catch { continue; }
    switch (event?.type) {
      case "content_block_start":
        if (event.content_block?.type === "tool_use") {
          blocks.set(event.index, { id: event.content_block.id, name: event.content_block.name, json: "" });
          yield { type: "calling", name: event.content_block.name };
        } else if (/thinking$/.test(event.content_block?.type ?? "")) {
          yield { type: "thinking" };
        } else if (event.content_block?.type === "text" && event.content_block.text) {
          yield { type: "text", delta: event.content_block.text };
        }
        break;
      case "content_block_delta":
        if (event.delta?.type === "text_delta") yield { type: "text", delta: event.delta.text };
        else if (event.delta?.type === "thinking_delta") yield { type: "thinking" };
        else if (event.delta?.type === "input_json_delta") {
          const block = blocks.get(event.index);
          if (block) block.json += event.delta.partial_json ?? "";
        }
        break;
      case "content_block_stop": {
        const block = blocks.get(event.index);
        if (block) {
          blocks.delete(event.index);
          yield { type: "tool", call: { id: block.id, name: block.name, args: parseArgs(block.json) } };
        }
        break;
      }
      case "message_delta":
        if (event.delta?.stop_reason) reason = event.delta.stop_reason;
        break;
      case "error":
        throw streamError(event.error, request);
    }
  }
  yield { type: "done", reason };
}

export function streamChat(asked: ChatRequest): AsyncGenerator<StreamEvent> {
  const request = { ...asked, turns: wholeTurns(asked.turns) };
  return request.config.provider === "anthropic" ? anthropicStream(request) : openaiStream(request);
}

/** The models the provider lists, for the Settings picker. */
export async function listModels(config: AiConfig, key: string, run: typeof fetch = globalThis.fetch.bind(globalThis)): Promise<string[]> {
  const anthropic = config.provider === "anthropic";
  const url = anthropic ? `${trimSlash(config.baseUrl)}/v1/models` : `${trimSlash(config.baseUrl)}/models`;
  const headers: Record<string, string> = anthropic
    ? { "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }
    : key ? { authorization: `Bearer ${key}` } : {};
  let response: Response;
  try { response = await run(url, { headers }); } catch {
    throw new ProviderError("Could not reach the provider. Check the address, that it is running, and that it allows requests from this app (CORS).");
  }
  if (!response.ok) throw await failure(response);
  const body = await response.json().catch(() => null);
  const list: unknown[] = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  return list.map((item: any) => String(item?.id ?? item?.name ?? "")).filter(Boolean).sort();
}
