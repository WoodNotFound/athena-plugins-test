import type {
  AthenaPluginApi,
  PluginToolContext,
  PluginToolResult,
} from "@phi-ai/athena-plugin-sdk/athena-plugin";
import { isRecord, record } from "../../../shared/record";

/** https://docs.tavily.com/documentation/api-reference/endpoint/search */
export async function search(
  api: AthenaPluginApi,
  // Checked against the manifest's inputSchema, whose names are Tavily's own.
  input: Record<string, unknown>,
  { account, signal }: PluginToolContext,
): Promise<PluginToolResult> {
  const response = await api.fetch(
    { account, field: "apiKey", path: "/search" },
    {
      method: "POST",
      signal,
      headers: { "content-type": "application/json" },
      secret: {
        key: "apiKey",
        in: "header",
        name: "authorization",
        prefix: "Bearer ",
      },
      body: JSON.stringify({
        max_results: 5,
        ...input,
        // One credit. The introduction and the tool's description say so.
        search_depth: "basic",
        include_published_date: true,
      }),
    },
  );
  const body = json(await response.text());
  if (!response.ok) throw new Error(refusal(response, body));
  const { results } = record(body);
  if (!Array.isArray(results)) throw new Error("Tavily's answer could not be read.");
  if (!results.length) return { text: "Nothing was found." };
  return { text: results.map(listed).join("\n\n") };
}

function listed(result: unknown, index: number): string {
  const { title, url, published_date, content } = record(result);
  return [
    `${index + 1}. ${text(title)}`,
    text(url),
    published_date ? `Published: ${text(published_date)}` : "",
    text(content),
  ]
    .filter(Boolean)
    .join("\n");
}

/** Why there are no results, for the model to pass on. */
function refusal({ status, headers }: Response, body: unknown): string {
  if (status === 401)
    return "Tavily did not accept the API key. It can be changed in the plugin's settings.";
  if (status === 429) {
    // It may also be a date.
    const [wait] = /^\d+$/.exec(headers.get("retry-after") ?? "") ?? [];
    return `Tavily was asked too many times in a short while. Try again ${wait ? `in ${wait} seconds` : "later"}.`;
  }
  // The plan's or the key's own limit, and that of paying by use.
  if (status === 432 || status === 433)
    return "The credits of the Tavily account are used up, or a limit set there was reached. More are to be had at app.tavily.com.";
  const { detail } = record(body);
  const said = Array.isArray(detail)
    ? detail
        .filter(isRecord)
        .map(({ msg }) => text(msg))
        .join(" ")
    : text(detail) || text(record(detail).error);
  return `Tavily answered with status ${status}. ${said}`.trim();
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
