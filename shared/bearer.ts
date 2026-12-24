/** The saved `apiKey` as a bearer token, for `api.fetch` and `context.fetch`. */
export const bearer = {
  key: "apiKey",
  in: "header",
  name: "authorization",
  prefix: "Bearer ",
} as const;

/** The same, for a server that may have no key. */
export const optionalBearer = { ...bearer, optional: true } as const;
