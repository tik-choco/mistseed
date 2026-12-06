// What may be done with a VRM: for the person who has it, and for sharing it
// with others. Pure functions over VrmMetaV1 and optional individual terms.
// Anything unknown is never treated as permission, and when the VRM metadata and
// the individual terms disagree the stricter reading wins.
import type { VrmCreditV1, VrmMetaV1, VrmTermsV1 } from "./vrm-meta.js";

export type VrmUsageVerdict = "allowed" | "denied" | "unknown";

export type VrmUsageReasonCode =
  | "no-metadata"
  | "avatar-everyone"
  | "avatar-author-only"
  | "avatar-licensed-only"
  | "avatar-unspecified"
  | "redistribution-allowed"
  | "redistribution-denied"
  | "redistribution-unspecified"
  | "redistribution-not-in-vrm0"
  | "terms-allowed"
  | "terms-denied";

export interface VrmUsageReason {
  target: "selfUse" | "distribute";
  code: VrmUsageReasonCode;
  /** What this single reason says on its own, before the factors are combined. */
  verdict: VrmUsageVerdict;
}

export interface VrmUsageClassification {
  /** The holder using the model for themself. */
  selfUse: VrmUsageVerdict;
  /** Sending the model itself to other people. */
  distribute: VrmUsageVerdict;
  reasons: VrmUsageReason[];
}

/** share-model: send the model. local-only-with-fallback: show it only on the
 * holder's own screen and show others a licensed stand-in. blocked: do not use it. */
export type VrmDisplayMode = "share-model" | "local-only-with-fallback" | "blocked";

function flag(value: boolean | undefined): VrmUsageVerdict | undefined {
  return value === true ? "allowed" : value === false ? "denied" : undefined;
}

function decide(factors: VrmUsageVerdict[], terms: VrmUsageVerdict | undefined): VrmUsageVerdict {
  if (terms === "denied" || factors.includes("denied")) return "denied";
  // The individual terms may settle what the metadata leaves open.
  if (terms === "allowed" || (factors.length > 0 && factors.every(f => f === "allowed"))) return "allowed";
  return "unknown";
}

function permissionFactor(meta: VrmMetaV1 | null | undefined): { verdict: VrmUsageVerdict; code: VrmUsageReasonCode } {
  switch (meta?.avatarPermission) {
    case "everyone": return { verdict: "allowed", code: "avatar-everyone" };
    case "author": return { verdict: "denied", code: "avatar-author-only" };
    case "licensed": return { verdict: "unknown", code: "avatar-licensed-only" };
    default: return { verdict: "unknown", code: meta ? "avatar-unspecified" : "no-metadata" };
  }
}

/** Classifies self use and distribution. `terms` are the individual terms that
 * came with the model; they can forbid more, or allow what the metadata leaves
 * open, but never lift a denial. VRM 0.x has no redistribution field, so it is
 * always treated as not distributable. */
export function classifyVrmUsage(meta: VrmMetaV1 | null | undefined, terms?: VrmTermsV1 | null): VrmUsageClassification {
  const reasons: VrmUsageReason[] = [];
  const permission = permissionFactor(meta);

  const selfTerms = flag(terms?.selfUse);
  reasons.push({ target: "selfUse", code: permission.code, verdict: permission.verdict });
  if (selfTerms) reasons.push({ target: "selfUse", code: selfTerms === "allowed" ? "terms-allowed" : "terms-denied", verdict: selfTerms });

  let redistribution: VrmUsageVerdict, redistributionCode: VrmUsageReasonCode;
  if (!meta) { redistribution = "unknown"; redistributionCode = "no-metadata"; }
  else if (meta.vrmVersion === "0.x") { redistribution = "denied"; redistributionCode = "redistribution-not-in-vrm0"; }
  else if (meta.allowRedistribution === true) { redistribution = "allowed"; redistributionCode = "redistribution-allowed"; }
  else if (meta.allowRedistribution === false) { redistribution = "denied"; redistributionCode = "redistribution-denied"; }
  else { redistribution = "unknown"; redistributionCode = "redistribution-unspecified"; }

  const distTerms = flag(terms?.redistribution);
  reasons.push({ target: "distribute", code: permission.code, verdict: permission.verdict });
  reasons.push({ target: "distribute", code: redistributionCode, verdict: redistribution });
  if (distTerms) reasons.push({ target: "distribute", code: distTerms === "allowed" ? "terms-allowed" : "terms-denied", verdict: distTerms });

  return {
    selfUse: decide([permission.verdict], selfTerms),
    distribute: decide([permission.verdict, redistribution], distTerms),
    reasons,
  };
}

/** Chooses how to show a model. A model the holder may not use is blocked; one
 * that may be used but not handed to others stays on the holder's screen. */
export function chooseVrmDisplayMode(usage: Pick<VrmUsageClassification, "selfUse" | "distribute">): VrmDisplayMode {
  if (usage.selfUse !== "allowed") return "blocked";
  return usage.distribute === "allowed" ? "share-model" : "local-only-with-fallback";
}

// ---- Display items (VRoid Hub conditions of use) ----

export type VrmLang = "en" | "ja" | "zh";
export type VrmUsageItemId = "avatar" | "sexual" | "violent" | "commercial" | "redistribution" | "modification" | "credit";

export interface VrmUsageItem {
  id: VrmUsageItemId;
  label: string;
  value: string;
  /** Absent for items that are not a yes/no question (credit). */
  verdict?: VrmUsageVerdict;
  detail?: string;
  url?: string;
}

export interface VrmUsageItemsOptions {
  terms?: VrmTermsV1 | null;
  credit?: VrmCreditV1 | null;
  /** BCP 47 tag or "en" | "ja" | "zh"; anything else falls back to English. */
  lang?: string;
}

export function resolveVrmLang(lang?: string): VrmLang {
  const base = lang?.toLowerCase().split(/[-_]/)[0];
  return base === "ja" || base === "zh" ? base : "en";
}

type Text = Record<VrmLang, string>;
const t = (en: string, ja: string, zh: string): Text => ({ en, ja, zh });

const LABELS: Record<VrmUsageItemId, Text> = {
  avatar: t("Use as an avatar", "アバターとしての利用", "作为虚拟形象使用"),
  sexual: t("Sexual expression", "性的表現", "性表现"),
  violent: t("Violent expression", "暴力表現", "暴力表现"),
  commercial: t("Commercial use", "商用利用", "商业使用"),
  redistribution: t("Redistribution", "再配布", "再分发"),
  modification: t("Modification", "改変", "修改"),
  credit: t("Credit", "クレジット表記", "署名标注"),
};

const VERDICT: Record<VrmUsageVerdict, Text> = {
  allowed: t("Allowed", "許可", "允许"),
  denied: t("Not allowed", "不可", "不允许"),
  unknown: t("Not stated (not treated as allowed)", "記載なし（許可とは扱いません）", "未注明（不视为允许）"),
};
const NOT_STATED = t("Not stated", "記載なし", "未注明");
const TERMS_PREFIX = t("Individual terms: ", "個別規約: ", "个别条款：");
const NOT_IN_VRM0 = t("Not defined in VRM 0.x (treated as not allowed)", "VRM 0.x には項目がないため不可として扱います", "VRM 0.x 没有该项，按不允许处理");

const AVATAR: Record<VrmMetaV1["avatarPermission"], Text> = {
  author: t("Only the author", "作者本人のみ", "仅作者本人"),
  licensed: t("Only people the author has separately licensed", "作者が個別に許諾した人のみ", "仅作者另行授权的人"),
  everyone: t("Everyone", "全員", "所有人"),
  unknown: VERDICT.unknown,
};

const COMMERCIAL: Record<string, { text: Text; verdict: VrmUsageVerdict }> = {
  Disallow: { text: VERDICT.denied, verdict: "denied" },
  Allow: { text: VERDICT.allowed, verdict: "allowed" },
  personalNonProfit: { text: t("Individuals, non-profit only", "個人の非営利利用のみ", "仅限个人非营利"), verdict: "denied" },
  personalProfit: { text: t("Individuals, including for-profit", "個人の営利利用まで", "个人（含营利）"), verdict: "allowed" },
  corporation: { text: t("Individuals and companies", "個人・法人", "个人及企业"), verdict: "allowed" },
};

const MODIFICATION: Record<string, { text: Text; verdict: VrmUsageVerdict }> = {
  prohibited: { text: VERDICT.denied, verdict: "denied" },
  allowModification: { text: t("Allowed (the modified model may not be redistributed)", "許可（改変物の再配布は不可）", "允许（不可再分发修改版）"), verdict: "allowed" },
  allowModificationRedistribution: { text: t("Allowed, including redistributing the modified model", "許可（改変物の再配布も可）", "允许（可再分发修改版）"), verdict: "allowed" },
};

const CREDIT: Record<string, Text> = {
  required: t("Required", "必要", "需要"),
  unnecessary: t("Not required", "不要", "无需"),
};

function own<T>(table: Record<string, T>, key: string | undefined): T | undefined {
  return key !== undefined && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

function termsPart(verdict: VrmUsageVerdict | undefined, lang: VrmLang): string | undefined {
  return verdict && verdict !== "unknown" ? TERMS_PREFIX[lang] + VERDICT[verdict][lang] : undefined;
}

/** The terms-of-use rows to show, following the VRoid Hub conditions of use:
 * avatar use, sexual and violent expression, commercial use, redistribution,
 * modification and credit. Text is available in English, Japanese and Chinese. */
export function vrmUsageItems(meta: VrmMetaV1 | null | undefined, options: VrmUsageItemsOptions = {}): VrmUsageItem[] {
  const lang = resolveVrmLang(options.lang), terms = options.terms ?? undefined;
  const usage = classifyVrmUsage(meta, terms);
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" / ");
  const items: VrmUsageItem[] = [];
  const label = (id: VrmUsageItemId) => LABELS[id][lang];

  const avatarUrl = terms?.url ?? meta?.licenseUrl;
  items.push({
    id: "avatar", label: label("avatar"), verdict: usage.selfUse,
    value: join(AVATAR[meta?.avatarPermission ?? "unknown"][lang], termsPart(flag(terms?.selfUse), lang)),
    ...(terms?.note && { detail: terms.note }),
    ...(avatarUrl && { url: avatarUrl }),
  });

  for (const [id, key] of [["sexual", "sexualExpression"], ["violent", "violentExpression"]] as const) {
    // VRM metadata as carried here has no sexual/violent fields; only individual terms can state them.
    const verdict = flag(terms?.[key]) ?? "unknown";
    items.push({ id, label: label(id), verdict, value: VERDICT[verdict][lang] });
  }

  const metaCommercial = own(COMMERCIAL, meta?.commercialUsage);
  const commercialTerms = flag(terms?.commercial);
  items.push({
    id: "commercial", label: label("commercial"),
    verdict: decide(metaCommercial ? [metaCommercial.verdict] : [], commercialTerms),
    value: join(metaCommercial ? metaCommercial.text[lang] : meta?.commercialUsage, termsPart(commercialTerms, lang)) || VERDICT.unknown[lang],
  });

  items.push({
    id: "redistribution", label: label("redistribution"), verdict: usage.distribute,
    value: join(
      meta?.vrmVersion === "0.x" ? NOT_IN_VRM0[lang] : meta?.allowRedistribution === undefined ? undefined : VERDICT[meta.allowRedistribution ? "allowed" : "denied"][lang],
      termsPart(flag(terms?.redistribution), lang),
    ) || VERDICT.unknown[lang],
  });

  const metaModification = own(MODIFICATION, meta?.modification);
  const modificationTerms = flag(terms?.modification);
  items.push({
    id: "modification", label: label("modification"),
    verdict: decide(metaModification ? [metaModification.verdict] : [], modificationTerms),
    value: join(metaModification ? metaModification.text[lang] : meta?.modification, termsPart(modificationTerms, lang)) || VERDICT.unknown[lang],
  });

  const credit = options.credit ?? undefined;
  items.push({
    id: "credit", label: label("credit"),
    value: own(CREDIT, meta?.creditNotation)?.[lang] ?? meta?.creditNotation ?? NOT_STATED[lang],
    ...(credit && { detail: credit.text, ...(credit.url && { url: credit.url }) }),
  });
  return items;
}
