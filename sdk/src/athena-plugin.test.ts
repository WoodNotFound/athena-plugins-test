import assert from "node:assert/strict";
import test from "node:test";
import {
  fieldOrigin,
  localizedText,
  ManifestError,
  parseManifest,
  selectOptions,
  type PluginField,
  type SelectOption,
} from "./athena-plugin";

const manifest = {
  manifestVersion: 1,
  id: "com.example.provider",
  version: "1.0.0",
  engines: { athenaPluginApi: "^1.0.0" },
  meta: { name: { en: "Provider" } },
  main: "dist/index.js",
  contributes: {
    providers: [
      {
        id: "provider",
        name: { en: "Provider" },
        supports: ["chat"],
        instances: {
          fields: {
            baseUrl: { type: "url", required: true },
            apiKey: { type: "secret", sendTo: "baseUrl" },
          },
        },
      },
    ],
  },
};

test("parseManifest accepts provider fields and records optional warnings", () => {
  const parsed = parseManifest(manifest);
  assert.ok(!(parsed instanceof ManifestError));
  if (!(parsed instanceof ManifestError))
    assert.equal(parsed.manifest.contributes.providers[0]?.id, "provider");
});

test("parseManifest rejects a secret without sendTo", () => {
  const parsed = parseManifest({
    ...manifest,
    contributes: {
      providers: [
        {
          ...manifest.contributes.providers[0],
          instances: { fields: { key: { type: "secret" } } },
        },
      ],
    },
  });
  assert.ok(parsed instanceof ManifestError);
  if (parsed instanceof ManifestError) assert.equal(parsed.code, "secret_send_to_required");
});

test("parseManifest rejects unsupported contribution categories", () => {
  for (const supported of [manifest.contributes, {}]) {
    const parsed = parseManifest({
      ...manifest,
      contributes: { ...supported, futureType: [{ id: "fixture" }] },
    });
    assert.ok(parsed instanceof ManifestError);
    assert.equal(parsed.code, "unsupported_contribution");
  }
});

test("at load an unsupported contribution is marked unavailable and the rest still loads", () => {
  const parsed = parseManifest(
    {
      ...manifest,
      contributes: {
        providers: manifest.contributes.providers,
        imChannels: [{ id: "channel" }],
      },
    },
    { mode: "load" },
  );
  assert.ok(!(parsed instanceof ManifestError));
  assert.equal(parsed.manifest.contributes.providers[0]?.id, "provider");
  assert.deepEqual(parsed.unavailableContributions, [
    { type: "imChannels", id: "channel", reason: "unsupported_contribution" },
  ]);
});
test("an unknown field type makes that contribution unavailable", () => {
  const parsed = parseManifest(
    {
      ...manifest,
      contributes: {
        providers: [
          {
            ...manifest.contributes.providers[0],
            instances: { fields: { baseUrl: { type: "oauth" } } },
          },
        ],
      },
    },
    { mode: "load" },
  );
  assert.ok(!(parsed instanceof ManifestError));
  if (!(parsed instanceof ManifestError))
    assert.equal(
      parsed.manifest.contributes.providers[0]?.unavailable?.reason,
      "unsupported_field_type",
    );
});
test("unknown optional fields are ignored with a warning", () => {
  const parsed = parseManifest({
    ...manifest,
    settings: { region: { type: "text", future: true } },
  });
  assert.ok(!(parsed instanceof ManifestError));
  if (!(parsed instanceof ManifestError)) assert.equal(parsed.warnings.length, 1);
});
test("ids with '/', '..', upper case or one segment are rejected", () => {
  for (const id of ["com/example", "com..example", "Com.example", "example"])
    assert.ok(parseManifest({ ...manifest, id }) instanceof ManifestError);
});
test("a user plugin with an ai.phi. id is rejected", () => {
  assert.equal(
    (parseManifest({ ...manifest, id: "ai.phi.user" }, { mode: "install" }) as ManifestError).code,
    "reserved_id",
  );
});
test("manifestVersion other than 1 is rejected", () => {
  assert.ok(parseManifest({ ...manifest, manifestVersion: 2 }) instanceof ManifestError);
});

test("manifest fields accept the supported declaration types and reject a bad select", () => {
  const parsed = parseManifest({
    ...manifest,
    settings: {
      text: { type: "text" },
      url: { type: "url" },
      secret: { type: "secret", sendTo: "url" },
      select: { type: "select", options: ["one"] },
      switch: { type: "switch" },
      number: { type: "number", min: 1, max: 5 },
      choice: { type: "modelChoice", needs: ["vision"] },
    },
  });
  assert.ok(!(parsed instanceof ManifestError));
  assert.ok(
    parseManifest({
      ...manifest,
      settings: { select: { type: "select", options: "one" } },
    }) instanceof ManifestError,
  );
  for (const needs of ["text", ["text", "smell"]])
    assert.ok(
      parseManifest({
        ...manifest,
        settings: { choice: { type: "modelChoice", needs } },
      }) instanceof ManifestError,
    );
});

test("secret sendTo accepts only a same-level URL field or a fixed HTTPS origin", () => {
  assert.ok(
    parseManifest({
      ...manifest,
      settings: { key: { type: "secret", sendTo: "http://example.com" } },
    }) instanceof ManifestError,
  );
  assert.ok(
    parseManifest({
      ...manifest,
      settings: { key: { type: "secret", sendTo: "https://example.com/path" } },
    }) instanceof ManifestError,
  );
});

const sites: SelectOption[] = [
  { value: "cn", label: { en: "China" }, origin: "https://api.moonshot.cn" },
  { value: "intl", label: { en: "Other" }, origin: "https://api.moonshot.ai/" },
];
const siteSettings = (site: Record<string, unknown>) => ({
  ...manifest,
  settings: {
    // Ahead of the field it names, as a manifest may write it.
    key: { type: "secret", sendTo: "site" },
    site: { type: "select", required: true, options: sites, ...site },
  },
});

test("a secret may be sent where a required select's option says", () => {
  for (const mode of ["install", "load"] as const) {
    const parsed = parseManifest(siteSettings({}), { mode });
    if (parsed instanceof ManifestError) assert.fail(parsed.message);
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(selectOptions(parsed.manifest.settings!.site!), sites);
  }
});

test("a select that decides where a secret goes needs an https origin on every option", () => {
  const [cn] = sites as [Extract<SelectOption, object>];
  const cases: Record<string, unknown>[] = [
    { options: [cn, { value: "intl" }] },
    { options: [cn, "intl"] },
    { options: ["cn", "intl"] },
    { options: [] },
    // The second could be shown and chosen, and the first one's address used.
    { options: [cn, { value: "cn", origin: "https://api.moonshot.ai" }] },
    { required: false },
    { required: undefined },
  ];
  for (const site of cases) {
    const parsed = parseManifest(siteSettings(site));
    assert.ok(parsed instanceof ManifestError, JSON.stringify(site));
    assert.equal(parsed.code, "invalid_secret_send_to", JSON.stringify(site));
  }
});

test("a malformed select option is refused, and an unknown part of one is a warning", () => {
  const withOption = (option: unknown) =>
    parseManifest({
      ...manifest,
      settings: { site: { type: "select", options: ["plain", option] } },
    });
  for (const option of [
    1,
    null,
    {},
    { value: "" },
    { value: 1 },
    { value: "cn", label: "China" },
    { value: "cn", label: { en: "x".repeat(201) } },
    { value: "cn", origin: 1 },
    { value: "cn", origin: "http://api.moonshot.cn" },
    { value: "cn", origin: "https://api.moonshot.cn/v1" },
    { value: "cn", origin: "https://api.moonshot.cn?a=b" },
    { value: "cn", origin: "https://user:pass@api.moonshot.cn" },
    { value: "cn", origin: "https://" },
    { value: "cn", origin: "api.moonshot.cn" },
  ]) {
    const parsed = withOption(option);
    assert.ok(parsed instanceof ManifestError, JSON.stringify(option));
    assert.equal(parsed.code, "invalid_field", JSON.stringify(option));
  }
  const parsed = withOption({ value: "cn", orgin: "https://x.example" });
  assert.ok(!(parsed instanceof ManifestError));
  assert.deepEqual(parsed.warnings, ["unknown option part site.orgin"]);
});

test("a select written as a list of strings is read as before", () => {
  // Installed plugins may have these, and must keep loading.
  for (const options of [["a", "b"], ["a", "a"], [""], []])
    for (const mode of ["install", "load"] as const) {
      const parsed = parseManifest(
        { ...manifest, settings: { mode: { type: "select", options } } },
        { mode },
      );
      if (parsed instanceof ManifestError) assert.fail(parsed.message);
      const field = parsed.manifest.settings!.mode!;
      assert.deepEqual(field, { type: "select", options });
      assert.deepEqual(
        selectOptions(field),
        options.map((value) => ({ value })),
      );
    }
});

test("fieldOrigin is a url's origin or the chosen option's", () => {
  const url: PluginField = { type: "url" };
  const site: PluginField = { type: "select", options: sites };
  assert.equal(fieldOrigin(url, "https://a.example/v1"), "https://a.example");
  assert.equal(fieldOrigin(url, "http://127.0.0.1:11434/"), "http://127.0.0.1:11434");
  for (const value of [undefined, null, "", "not a url", 1, "data:,x"])
    assert.equal(fieldOrigin(url, value), undefined, String(value));
  assert.equal(fieldOrigin(site, "cn"), "https://api.moonshot.cn");
  assert.equal(fieldOrigin(site, "intl"), "https://api.moonshot.ai");
  for (const value of [undefined, null, "gone", "https://api.moonshot.cn"])
    assert.equal(fieldOrigin(site, value), undefined, String(value));
  assert.equal(fieldOrigin({ type: "select", options: ["a"] }, "a"), undefined);
  assert.equal(fieldOrigin({ type: "text" }, "https://a.example"), undefined);
});

for (const mode of ["install", "load", undefined] as const) {
  test(`reserved plugin IDs require builtin in ${mode ?? "default"} mode`, () => {
    const candidate = { ...manifest, id: "ai.phi.fixture" };
    assert.equal((parseManifest(candidate, { mode }) as ManifestError).code, "reserved_id");
    assert.ok(!(parseManifest(candidate, { mode, trusted: true }) instanceof ManifestError));
  });

  test(`duplicate contribution IDs are rejected in ${mode ?? "default"} mode`, () => {
    const entry = manifest.contributes.providers[0];
    const result = parseManifest(
      {
        ...manifest,
        contributes: { providers: [entry, entry] },
      },
      { mode },
    );
    assert.equal((result as ManifestError).code, "duplicate_contribution_id");
  });
}

for (const name of ["label", "_internal", "1field", "with-hyphen", "with space"]) {
  test(`invalid field name ${name} is rejected at both levels`, () => {
    const fields = { [name]: { type: "text" } };
    const plugin = parseManifest({ ...manifest, settings: fields });
    assert.equal((plugin as ManifestError).code, "invalid_field_name");
    const instance = parseManifest({
      ...manifest,
      contributes: {
        providers: [{ ...manifest.contributes.providers[0], instances: { fields } }],
      },
    });
    assert.equal((instance as ManifestError).code, "invalid_field_name");
  });
}

test("load marks each invalid contribution ID unavailable without a duplicate error", () => {
  const entry = manifest.contributes.providers[0];
  const result = parseManifest(
    {
      ...manifest,
      contributes: {
        providers: [
          { ...entry, id: "INVALID" },
          { ...entry, id: "invalid/id" },
          { ...entry, id: "unavailable" },
        ],
      },
    },
    { mode: "load" },
  );
  if (result instanceof ManifestError) assert.fail(result.code);
  assert.deepEqual(
    result.manifest.contributes.providers.map((provider) => provider.unavailable?.reason),
    ["invalid_contribution_id", "invalid_contribution_id", undefined],
  );
  assert.deepEqual(result.manifest.contributes.providers[2]?.supports, ["chat"]);
});

test("field labels are recognized localized manifest properties", () => {
  const result = parseManifest({
    ...manifest,
    settings: { region: { type: "text", label: { en: "Region" } } },
  });
  assert.ok(!(result instanceof ManifestError));
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.manifest.settings?.region?.label, { en: "Region" });
});

test("model category request kinds have a shared export", async () => {
  const { CATEGORY_KIND } = await import("./model-provider");
  const { MODEL_CATEGORIES } = await import("./model-category");
  assert.deepEqual(Object.keys(CATEGORY_KIND).sort(), [...MODEL_CATEGORIES].sort());
  assert.equal(CATEGORY_KIND.vision, "responses");
  assert.equal(CATEGORY_KIND.embedding, "embeddings");
});

test("field descriptions are localized manifest properties", () => {
  const description = { en: "A region", zh_CN: "区域" };
  const result = parseManifest({
    ...manifest,
    settings: { region: { type: "text", description } },
  });
  assert.ok(!(result instanceof ManifestError));
  assert.deepEqual(result.manifest.settings?.region?.description, description);
  assert.deepEqual(result.warnings, []);
  assert.ok(
    parseManifest({
      ...manifest,
      settings: { region: { type: "text", description: { en: 42 } } },
    }) instanceof ManifestError,
  );
});

test("localized labels and descriptions enforce their value length limits", () => {
  for (const [key, limit] of [
    ["label", 200],
    ["description", 500],
  ] as const) {
    const withField = (length: number) =>
      parseManifest({
        ...manifest,
        settings: {
          region: { type: "text", [key]: { en: "x".repeat(length) } },
        },
      });
    assert.ok(!(withField(limit) instanceof ManifestError));
    assert.ok(withField(limit + 1) instanceof ManifestError, key);
  }
});

test("locale maps allow at most 32 entries without imposing a new name length limit", () => {
  const locales = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`locale${index}`, "x"]));
  for (const key of ["label", "description"] as const) {
    const withField = (count: number) =>
      parseManifest({
        ...manifest,
        settings: { region: { type: "text", [key]: locales(count) } },
      });
    assert.ok(!(withField(32) instanceof ManifestError));
    assert.ok(withField(33) instanceof ManifestError, key);
  }
  assert.ok(
    !(
      parseManifest({
        ...manifest,
        meta: { name: { en: "x".repeat(501) } },
      }) instanceof ManifestError
    ),
  );
  assert.ok(
    !(parseManifest({ ...manifest, meta: { name: locales(32) } }) instanceof ManifestError),
  );
  assert.ok(parseManifest({ ...manifest, meta: { name: locales(33) } }) instanceof ManifestError);
  const withInstanceLabel = (label: Record<string, string>) =>
    parseManifest({
      ...manifest,
      contributes: {
        providers: [
          {
            ...manifest.contributes.providers[0],
            instances: { fields: {}, label },
          },
        ],
      },
    });
  const accepted = withInstanceLabel({ en: "x".repeat(200) });
  assert.ok(!(accepted instanceof ManifestError));
  assert.equal(accepted.manifest.contributes.providers[0]?.instances?.label?.en?.length, 200);
  for (const label of [{ en: "x".repeat(201) }, locales(33)]) {
    const result = withInstanceLabel(label);
    assert.ok(!(result instanceof ManifestError));
    assert.equal(result.manifest.contributes.providers[0]?.instances?.label, undefined);
  }
});

test("REQUEST_KINDS accepts image and images.edit", () => {
  const parsed = parseManifest({
    ...manifest,
    contributes: {
      providers: [
        {
          ...manifest.contributes.providers[0],
          supports: ["image", "images.edit"],
        },
      ],
    },
  });
  assert.ok(!(parsed instanceof ManifestError));
  assert.deepEqual(parsed.manifest.contributes.providers[0]?.supports, ["image", "images.edit"]);
});

const described = (meta: Record<string, unknown>, provider: Record<string, unknown> = {}) =>
  parseManifest({
    ...manifest,
    meta: { ...manifest.meta, ...meta },
    contributes: {
      providers: [{ ...manifest.contributes.providers[0], ...provider }],
    },
  });

test("parseManifest keeps summary, category and offers", () => {
  const summary = { en: "A provider", zh_CN: "一个提供方" };
  const offers = ["chat", "vision", "embedding", "image", "speech", "listen", "decision"];
  for (const category of ["vendor", "cloud", "local", "decision"]) {
    const parsed = described({ summary, category }, { offers });
    assert.ok(!(parsed instanceof ManifestError));
    assert.deepEqual(parsed.manifest.meta.summary, summary);
    assert.equal(parsed.manifest.meta.category, category);
    assert.deepEqual(parsed.manifest.contributes.providers[0]?.offers, offers);
    assert.deepEqual(parsed.warnings, []);
  }
});

test("a summary is limited to 80 characters in every language", () => {
  assert.ok(!(described({ summary: { en: "x".repeat(80) } }) instanceof ManifestError));
  for (const summary of [
    { en: "x".repeat(81) },
    { en: "ok", zh_CN: "长".repeat(81) },
    "plain text",
  ]) {
    const parsed = described({ summary });
    assert.ok(parsed instanceof ManifestError);
    assert.equal(parsed.code, "invalid_meta");
  }
});

test("an unknown category or offer is dropped with a warning", () => {
  const parsed = described({ category: "hardware" }, { offers: ["chat", "video"] });
  assert.ok(!(parsed instanceof ManifestError));
  assert.equal("category" in parsed.manifest.meta, false);
  const provider = parsed.manifest.contributes.providers[0];
  assert.deepEqual(provider?.offers, ["chat"]);
  assert.equal(provider?.unavailable, undefined);
  assert.equal(parsed.warnings.length, 2);

  const notList = described({}, { offers: "chat" });
  assert.ok(!(notList instanceof ManifestError));
  assert.equal("offers" in (notList.manifest.contributes.providers[0] ?? {}), false);
  assert.equal(notList.warnings.length, 1);
});

test("an icon is an .svg or .png file inside the package", () => {
  for (const icon of ["icon.svg", "ui/icon.png", "ui/icons/my icon.png"]) {
    const parsed = described({ icon });
    assert.ok(!(parsed instanceof ManifestError), icon);
    assert.equal(parsed.manifest.meta.icon, icon);
  }
  for (const icon of [
    "../a.svg",
    "/a.svg",
    "https://x/a.svg",
    "data:a.svg",
    "ui/../a.svg",
    "ui\\a.svg",
    "icon.html",
  ]) {
    const parsed = described({ icon });
    assert.ok(parsed instanceof ManifestError, icon);
    assert.equal(parsed.code, "invalid_meta", icon);
  }
});

test("a manifest without the descriptive fields parses as before", () => {
  const parsed = parseManifest(manifest);
  assert.ok(!(parsed instanceof ManifestError));
  assert.deepEqual(parsed.manifest, manifest);
  assert.deepEqual(parsed.warnings, []);
});

test("localizedText falls back from the language to its base, English, any", () => {
  const text = { fr: "fr", en: "en", zh: "zh", zh_CN: "zh_CN" };
  assert.equal(localizedText(text, "zh_CN"), "zh_CN");
  assert.equal(localizedText(text, "zh_TW"), "zh");
  assert.equal(localizedText(text, "zh-HK"), "zh");
  assert.equal(localizedText(text, "de"), "en");
  assert.equal(localizedText({ ja: "ja", fr: "fr" }, "de"), "ja");
  assert.equal(localizedText({}, "constructor"), "");
});

const badDescription = {
  ...manifest,
  meta: {
    ...manifest.meta,
    icon: "https://x/a.svg",
    summary: { en: "x".repeat(81) },
  },
};

test("loading an installed plugin drops a bad icon or summary with a warning", () => {
  const parsed = parseManifest(badDescription, { mode: "load" });
  assert.ok(!(parsed instanceof ManifestError));
  assert.deepEqual(parsed.manifest.meta, manifest.meta);
  assert.equal(parsed.warnings.length, 2);
});

test("installing a plugin with a bad icon or summary is an error", () => {
  for (const key of ["icon", "summary"] as const) {
    const meta = { ...manifest.meta, [key]: badDescription.meta[key] };
    const parsed = parseManifest({ ...manifest, meta }, { mode: "install" });
    assert.ok(parsed instanceof ManifestError, key);
    assert.equal(parsed.code, "invalid_meta", key);
  }
});

test("a url's default must be an address the host would accept", () => {
  const withDefault = (value: unknown, mode?: "install" | "load") =>
    parseManifest({ ...manifest, settings: { url: { type: "url", default: value } } }, { mode });
  for (const value of [
    "https://api.example.com/v1",
    "http://127.0.0.1:11434",
    "http://[::1]:11434",
    "http://192.168.1.5",
    "http://localhost:11434",
  ]) {
    const parsed = withDefault(value);
    if (parsed instanceof ManifestError) assert.fail(value);
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(parsed.manifest.settings!.url, {
      type: "url",
      default: value,
    });
  }
  for (const value of [
    1,
    null,
    "",
    "api.example.com",
    "ftp://127.0.0.1",
    "http://api.example.com",
    "http://192.0.2.1",
    "http://localhost.example.com",
    "https://user:pass@api.example.com",
  ]) {
    const parsed = withDefault(value);
    assert.ok(parsed instanceof ManifestError, String(value));
    assert.equal(parsed.code, "invalid_field", String(value));
    // One installed before the option had a meaning keeps loading, without it.
    const loaded = withDefault(value, "load");
    if (loaded instanceof ManifestError) assert.fail(String(value));
    assert.deepEqual(loaded.manifest.settings!.url, { type: "url" });
    assert.equal(loaded.warnings.length, 1);
  }
  const text = parseManifest({
    ...manifest,
    settings: { name: { type: "text", default: "x" } },
  });
  assert.ok(!(text instanceof ManifestError));
  assert.deepEqual(text.warnings, ["unknown field option name.default"]);
});
