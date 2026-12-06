/** Display metadata from protocol's vrm-avatar-v1.md. Not a licence grant. */
export interface VrmMetaV1 {
  vrmVersion: "0.x" | "1.0";
  title?: string;
  authors: string[];
  licenseName?: string;
  licenseUrl?: string;
  avatarPermission: "author" | "licensed" | "everyone" | "unknown";
  commercialUsage?: string;
  allowRedistribution?: boolean;
  modification?: string;
  creditNotation?: string;
}

/** Where a model was obtained (for example a shop page). Display only. */
export interface VrmSourceV1 {
  name?: string;
  url?: string;
}

/** Individual terms that came with a model (a purchase agreement, a creator's
 * own page). `true` allows, `false` forbids, absent means the terms are silent.
 * Terms can only narrow what the VRM metadata allows, or settle what it leaves
 * open; they never override an explicit denial in the metadata. */
export interface VrmTermsV1 {
  selfUse?: boolean;
  redistribution?: boolean;
  commercial?: boolean;
  modification?: boolean;
  sexualExpression?: boolean;
  violentExpression?: boolean;
  url?: string;
  note?: string;
}

export interface VrmCreditV1 {
  text: string;
  url?: string;
}

/** A redistributable stand-in shown to peers when the model itself cannot be
 * shared. `ref` is a content ref (`cid` or `cid.key`) of a model whose licence allows it. */
export interface VrmFallbackAvatarV1 {
  ref: string;
  name?: string;
  licenseName?: string;
  licenseUrl?: string;
}

export interface VrmModelV1 {
  v: 1;
  /** Local-only: omit from public catalogues. */
  vrmRef: string;
  vrmChecksum: string;
  name: string;
  /** Plaintext byte length. */
  size: number;
  thumbCid?: string;
  ownerDid?: string;
  createdAt: number;
  updatedAt: number;
  meta: VrmMetaV1;
  /** Optional additions; records written before they existed stay valid. */
  source?: VrmSourceV1;
  terms?: VrmTermsV1;
  credit?: VrmCreditV1;
  fallbackAvatar?: VrmFallbackAvatarV1;
}

export type VrmCatalogModelV1 = Omit<VrmModelV1, "vrmRef">;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function clean(value: unknown, max = 160): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max).trim() || undefined;
}

function httpUrl(value: unknown): string | undefined {
  const text = clean(value, 2048);
  if (!text) return undefined;
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : undefined;
  } catch { return undefined; }
}

function authors(value: unknown): string[] {
  return Array.isArray(value) ? value.slice(0, 20).map(v => clean(v)).filter((v): v is string => v !== undefined) : [];
}

/** Project known, bounded display fields from metadata already in the canonical shape. */
export function projectVrmMeta(value: unknown): VrmMetaV1 | null {
  const m = record(value);
  if (!m || (m.vrmVersion !== "0.x" && m.vrmVersion !== "1.0")) return null;
  const permission = m.avatarPermission;
  const meta: VrmMetaV1 = {
    vrmVersion: m.vrmVersion,
    authors: authors(m.authors),
    avatarPermission: permission === "author" || permission === "licensed" || permission === "everyone" ? permission : "unknown",
  };
  const title = clean(m.title), licenseName = clean(m.licenseName), licenseUrl = httpUrl(m.licenseUrl), commercialUsage = clean(m.commercialUsage);
  if (title) meta.title = title;
  if (licenseName) meta.licenseName = licenseName;
  if (licenseUrl) meta.licenseUrl = licenseUrl;
  if (commercialUsage) meta.commercialUsage = commercialUsage;
  if (m.vrmVersion === "1.0") {
    if (typeof m.allowRedistribution === "boolean") meta.allowRedistribution = m.allowRedistribution;
    const modification = clean(m.modification), creditNotation = clean(m.creditNotation);
    if (modification) meta.modification = modification;
    if (creditNotation) meta.creditNotation = creditNotation;
  }
  return meta;
}

const TERMS_FLAGS = ["selfUse", "redistribution", "commercial", "modification", "sexualExpression", "violentExpression"] as const;

export function projectVrmSource(value: unknown): VrmSourceV1 | undefined {
  const m = record(value);
  if (!m) return undefined;
  const out: VrmSourceV1 = {}, name = clean(m.name), url = httpUrl(m.url);
  if (name) out.name = name;
  if (url) out.url = url;
  return name || url ? out : undefined;
}

export function projectVrmTerms(value: unknown): VrmTermsV1 | undefined {
  const m = record(value);
  if (!m) return undefined;
  const out: VrmTermsV1 = {};
  for (const key of TERMS_FLAGS) if (typeof m[key] === "boolean") out[key] = m[key];
  const url = httpUrl(m.url), note = clean(m.note, 500);
  if (url) out.url = url;
  if (note) out.note = note;
  return Object.keys(out).length ? out : undefined;
}

export function projectVrmCredit(value: unknown): VrmCreditV1 | undefined {
  const m = record(value), text = clean(m?.text, 300);
  if (!m || !text) return undefined;
  const url = httpUrl(m.url);
  return url ? { text, url } : { text };
}

export function projectVrmFallbackAvatar(value: unknown): VrmFallbackAvatarV1 | undefined {
  const m = record(value);
  const ref = typeof m?.ref === "string" ? m.ref.trim() : "";
  if (!m || ref.length > 128 || !/^[A-Za-z0-9:_-]{1,84}(\.[A-Za-z0-9_-]{43})?$/.test(ref)) return undefined;
  const out: VrmFallbackAvatarV1 = { ref }, name = clean(m.name), licenseName = clean(m.licenseName), licenseUrl = httpUrl(m.licenseUrl);
  if (name) out.name = name;
  if (licenseName) out.licenseName = licenseName;
  if (licenseUrl) out.licenseUrl = licenseUrl;
  return out;
}

/** Normalises raw glTF VRM extensions (or a loader's metaVersion-tagged meta).
 * Unknown VRM versions return null; missing permission never implies permission. */
export function normalizeVrmMeta(gltfJson: unknown): VrmMetaV1 | null {
  const json = record(gltfJson);
  if (!json) return null;
  const extensions = record(json.extensions);
  const one = record(record(extensions?.VRMC_vrm)?.meta);
  const zero = record(record(extensions?.VRM)?.meta);
  const m = one ?? zero ?? (json.metaVersion === "0" || json.metaVersion === "1" ? json : undefined);
  if (!m) return null;
  const v1 = one !== undefined || (zero === undefined && m.metaVersion === "1");
  const permission = v1 ? m.avatarPermission : m.allowedUserName;
  const avatarPermission = permission === (v1 ? "onlyAuthor" : "OnlyAuthor") ? "author"
    : permission === (v1 ? "onlySeparatelyLicensedPerson" : "ExplicitlyLicensedPerson") ? "licensed"
    : permission === (v1 ? "everyone" : "Everyone") ? "everyone" : "unknown";
  return projectVrmMeta({
    vrmVersion: v1 ? "1.0" : "0.x",
    title: v1 ? m.name : m.title,
    authors: v1 ? m.authors : [m.author],
    licenseName: m.licenseName,
    licenseUrl: v1 ? m.licenseUrl : httpUrl(m.otherLicenseUrl) ?? httpUrl(m.otherPermissionUrl),
    avatarPermission,
    commercialUsage: v1 ? m.commercialUsage : m.commercialUssageName,
    allowRedistribution: m.allowRedistribution,
    modification: m.modification,
    creditNotation: m.creditNotation,
  });
}
