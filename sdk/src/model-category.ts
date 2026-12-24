export const MODEL_CATEGORIES = [
  "thinking",
  "instant",
  "decision",
  "guard",
  "vision",
  "memory",
  "image",
  "embedding",
  "listen",
  "voice",
] as const;

export type ModelCategory = (typeof MODEL_CATEGORIES)[number];
