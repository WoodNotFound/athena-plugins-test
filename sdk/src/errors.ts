/** A request that a provider cannot be asked in its own format. */
export class ConvertError extends Error {
  constructor(
    public readonly code:
      | "append_only_tools"
      | "web_search"
      | "unsupported_provider_capability"
      | "invalid_request",
    message: string,
  ) {
    super(message);
    this.name = "ConvertError";
  }
}

/**
 * Whether an error is of the class with this name. Athena and every plugin
 * carry their own copy of these classes, so `instanceof` says nothing about an
 * error from the other side.
 */
export function isErrorNamed<E extends Error>(error: unknown, name: string): error is E {
  return error instanceof Error && error.name === name;
}
