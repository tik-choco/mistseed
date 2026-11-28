export type AppManifestV1 = {
  v: 1;
  app: string;
  version?: string;
  busVersion?: number;
  publishes: string[];
  consumes: string[];
  reads: string[];
  updatedAt: string;
};

const manifestKey = (app: string) => `tc-app-manifest:${app}`;

function isAppManifestV1(value: unknown): value is AppManifestV1 {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.v === 1 && typeof record.app === "string" &&
    (record.version === undefined || typeof record.version === "string") &&
    (record.busVersion === undefined || typeof record.busVersion === "number") &&
    Array.isArray(record.publishes) && record.publishes.every(item => typeof item === "string") &&
    Array.isArray(record.consumes) && record.consumes.every(item => typeof item === "string") &&
    Array.isArray(record.reads) && record.reads.every(item => typeof item === "string") &&
    typeof record.updatedAt === "string";
}

export function writeAppManifest(input: Omit<AppManifestV1, "v" | "updatedAt">): void {
  const manifest: AppManifestV1 = { ...input, v: 1, updatedAt: new Date().toISOString() };
  try { localStorage.setItem(manifestKey(input.app), JSON.stringify(manifest)); }
  catch (error) { console.warn(`tc-app-manifest: failed to persist manifest for "${input.app}"`, error); }
}

export function readAppManifest(app: string): AppManifestV1 | null {
  try {
    const raw = localStorage.getItem(manifestKey(app));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isAppManifestV1(parsed) ? parsed : null;
  } catch { return null; }
}

export function listAppManifests(): AppManifestV1[] {
  const manifests: AppManifestV1[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("tc-app-manifest:")) continue;
      const manifest = readAppManifest(key.slice("tc-app-manifest:".length));
      if (manifest) manifests.push(manifest);
    }
  } catch { /* storage unavailable */ }
  return manifests;
}
