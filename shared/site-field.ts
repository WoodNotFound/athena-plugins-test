/** The manifest binds each site's origin to the key saved for that site. */
export function siteOf(settings: Record<string, unknown>): "cn" | "intl" {
  if (settings.site === "cn" || settings.site === "intl") return settings.site;
  throw new Error("site_required");
}
