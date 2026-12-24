/**
 * How Athena pins an OpenRouter provider in a model id: an `@` suffix on
 * the model id (e.g. `openai/gpt-oss-120b@cerebras`, or `@cerebras,groq` for an
 * ordered preference list) is split off the wire model and sent as OpenRouter's
 * `provider` routing field (`{ order, allow_fallbacks: false }` — a pin, not a
 * hint). OpenRouter has no slug-suffix syntax of its own (only `:nitro` /
 * `:floor` sort shortcuts), so the suffix must be stripped before the request.
 * Models without `@` pass through untouched.
 */
export interface ModelProviderPin {
  order: string[];
  allow_fallbacks: false;
}

export function splitModelProviderPin(model: string): {
  model: string;
  provider?: ModelProviderPin;
} {
  const at = model.indexOf("@");
  if (at <= 0) return { model };
  const order = model
    .slice(at + 1)
    .split(",")
    .map((slug) => slug.trim())
    .filter((slug) => slug.length > 0);
  if (order.length === 0) return { model: model.slice(0, at) };
  return {
    model: model.slice(0, at),
    provider: { order, allow_fallbacks: false },
  };
}
