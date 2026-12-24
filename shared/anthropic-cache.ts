import type {
  LanguageModelV4CallOptions,
  LanguageModelV4Message,
  LanguageModelV4Prompt,
  SharedV4ProviderOptions,
} from "@ai-sdk/provider";

function marked<T extends { providerOptions?: SharedV4ProviderOptions }>(part: T): T {
  return {
    ...part,
    providerOptions: {
      ...part.providerOptions,
      anthropic: {
        ...part.providerOptions?.anthropic,
        cacheControl: { type: "ephemeral" },
      },
    },
  };
}

/**
 * Asks Claude to keep the tools, the system prompt and the conversation so far:
 * a mark on the last part of each. The marks go on copies, so the caller's
 * request stays as it is.
 */
export function withCacheMarks(options: LanguageModelV4CallOptions): LanguageModelV4CallOptions {
  const prompt: LanguageModelV4Prompt = options.prompt.map((message, index, messages) => {
    const lastSystem =
      message.role === "system" &&
      !messages.slice(index + 1).some((item) => item.role === "system");
    if (lastSystem) return marked(message);
    if (index !== messages.length - 1 || message.role === "system" || message.content.length === 0)
      return message;
    return {
      ...message,
      content: [...message.content.slice(0, -1), marked(message.content.at(-1)!)],
    } as LanguageModelV4Message;
  });
  const tools = options.tools?.map((tool, index, all) =>
    index === all.length - 1 && tool.type === "function" ? marked(tool) : tool,
  );
  return { ...options, prompt, tools };
}
