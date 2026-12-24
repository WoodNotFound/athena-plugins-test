// Bedrock Runtime's Claude and GPT model families, with optional inference-profile prefixes.
export const claudePrefix = "anthropic.claude-";
export const families = [claudePrefix, "openai.gpt-"] as const;
