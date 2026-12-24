import type { LanguageModelV4CallOptions, SharedV4ProviderOptions } from "@ai-sdk/provider";

/** What a vendor's models accept, where it differs from a Responses request. */
export interface VendorRules {
  toolChoice: "any" | "auto"; // "auto": the vendor cannot force a tool
  structuredOutput: "schema" | "json-object" | "none";
  sampling: boolean; // false: drop temperature and top_p
  images: boolean;
  files: boolean; // PDF and text files
  strictTools: boolean; // false: drop `strict` from every tool
  /**
   * The tool call ids the vendor accepts, such as `/^[\w-]{1,64}$/`. Another id,
   * made by another vendor, is replaced in the call and its result by lowercase
   * letters and digits, at most 13 and as many as match. Absent: ids go as they
   * are.
   */
  toolCallIds?: RegExp;
  /**
   * The tool names the vendor accepts, such as `/^[\w-]{1,64}$/`. A model can
   * make up a name, and the call stays in the history: one that does not match
   * goes out under a similar name that does. The names of the tools offered in
   * the request never change. Absent: names go as they are.
   */
  toolNames?: RegExp;
  /**
   * For a vendor that refuses an assistant message with tool calls and no
   * reasoning: what to send as the reasoning that was lost or never kept. The
   * SDKs drop an empty text; a single space gets through. Absent: nothing.
   */
  missingReasoning?: string;
  /**
   * True for a vendor whose SDK joins a message's texts into one string: a
   * blank line then goes between them. Never for Claude, which ties its
   * thinking to the exact text before it.
   */
  separateTexts?: boolean;
  /** The plugin itself sends `parallel_tool_calls`: the SDK has no setting for it. */
  parallelToolCalls?: boolean;
  /**
   * The image types the vendor takes, such as "image/png", when it or its SDK
   * refuses the others. An address that does not tell its image's type counts as
   * refused. Absent: every type goes out.
   */
  imageTypes?: readonly string[];
  /** Fixed options for every call, such as { xai: { store: false } }. */
  providerOptions?: SharedV4ProviderOptions;
  /** Adds the vendor's cache markers to the finished call options. */
  cache?(options: LanguageModelV4CallOptions): LanguageModelV4CallOptions;
}
