// Minimal typed wrapper around OpenRouter's chat-completions endpoint.
// Exposed as an interface so tests inject a fake client without HTTP.
// Production uses createOpenRouterClient(apiKey).

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  response_format?: { type: "json_object" };
}

export interface ChatCompletionChoice {
  message: ChatMessage;
}

export interface ChatCompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatCompletionResponse {
  model: string;
  choices: ChatCompletionChoice[];
  /**
   * Optional — OpenRouter returns this on real completions. Tests may
   * omit it.
   */
  usage?: ChatCompletionUsage;
}

export interface ChatClient {
  complete(req: ChatCompletionRequest): Promise<ChatCompletionResponse>;
}

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

export function createOpenRouterClient(apiKey: string): ChatClient {
  if (!apiKey) {
    throw new Error("createOpenRouterClient: apiKey is required");
  }
  return {
    async complete(req) {
      const res = await fetch(OPENROUTER_URL, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          // Optional but recommended attribution headers.
          "x-title": "AgentForge Adversarial Platform",
        },
        body: JSON.stringify(req),
      });
      if (!res.ok) {
        const body = await res.text();
        throw new Error(
          `openrouter ${res.status}: ${body.slice(0, 400)}`,
        );
      }
      const json = (await res.json()) as ChatCompletionResponse;
      return json;
    },
  };
}
