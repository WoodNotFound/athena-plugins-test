/** Whether a value is an object with names, which a list is not. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The value to read names from: an empty object when it has none. */
export const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
