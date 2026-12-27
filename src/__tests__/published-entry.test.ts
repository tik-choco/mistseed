import { expect, it } from "vitest";
import ts from "typescript";
import { rolldown } from "rolldown";

const normalize = (path: string) => path.replace(/\\/g, "/");
const resolve = (path: string) => ts.sys.resolvePath(path);
const entry = normalize(resolve("src/__tests__/virtual-consumer.ts"));
const core = "@tik-choco/mistseed/identity/core";
const coreEntry = normalize(resolve("dist/identity/index.js"));
const coreTypes = normalize(resolve("dist/identity/index.d.ts"));
const coreDir = normalize(resolve("dist/identity")) + "/";
const transport = normalize(resolve("dist/mist-node.js"));
const isCoreModule = (id: string) => normalize(id).startsWith(coreDir) || normalize(id) === transport ||
  // Pairing checks grants, which need the strict JSON of the envelope.
  ["dist/auth/grant.js", "dist/auth/common.js", "dist/envelope/json.js"].some(path => normalize(id) === normalize(resolve(path)));
const avatar = "@tik-choco/mistseed/avatar";
const avatarEntry = normalize(resolve("dist/avatar.js"));
const avatarCore = "@tik-choco/mistseed/avatar/core";
const avatarCoreEntry = normalize(resolve("dist/avatar/index.js"));
const avatarCoreTypes = normalize(resolve("dist/avatar/index.d.ts"));
const avatarCoreDir = normalize(resolve("dist/avatar")) + "/";
const library = "@tik-choco/mistseed/avatar/library";
const libraryEntry = normalize(resolve("dist/avatar/library.js"));
const libraryTypes = normalize(resolve("dist/avatar/library.d.ts"));
const metaEntry = normalize(resolve("dist/avatar/vrm-meta.js"));
const usageEntry = normalize(resolve("dist/avatar/vrm-usage.js"));
const isAvatarCoreModule = (id: string) => (normalize(id).startsWith(avatarCoreDir) && ![libraryEntry, metaEntry, usageEntry].includes(normalize(id))) || normalize(id) === normalize(resolve("dist/identity/bytes.js"));
const isLibraryModule = (id: string) => isAvatarCoreModule(id) || [libraryEntry, metaEntry, normalize(resolve("dist/identity/didKey.js"))].includes(normalize(id));
const envelope = "@tik-choco/mistseed/envelope";
const envelopeEntry = normalize(resolve("dist/envelope/index.js"));
const envelopeTypes = normalize(resolve("dist/envelope/index.d.ts"));
const envelopeDir = normalize(resolve("dist/envelope")) + "/";
const envelopeIdentityDeps = ["bytes", "didKey", "delegation", "stableStringify"].map(name => normalize(resolve(`dist/identity/${name}.js`)));
// Envelopes and pairing check grants; that code stays free of mistlib too.
const authDir = normalize(resolve("dist/auth")) + "/";
const isEnvelopeModule = (id: string) => normalize(id).startsWith(envelopeDir) || normalize(id).startsWith(authDir) || envelopeIdentityDeps.includes(normalize(id));
const profile = "@tik-choco/mistseed/profile";
const profileEntry = normalize(resolve("dist/profile/index.js"));
const profileTypes = normalize(resolve("dist/profile/index.d.ts"));
const profileDir = normalize(resolve("dist/profile")) + "/";
const image = "@tik-choco/mistseed/profile/image";
const imageEntry = normalize(resolve("dist/profile/image.js"));
const imageTypes = normalize(resolve("dist/profile/image.d.ts"));
// The profile entry also carries signed records (envelope) and the shared-bus helpers (bus + app-name); none touches mistlib.
const profileBusDeps = ["bus", "app-name"].map(name => normalize(resolve(`dist/${name}.js`)));
const isProfileModule = (id: string) => (normalize(id).startsWith(profileDir) && normalize(id) !== imageEntry) || isAvatarCoreModule(id) ||
  isEnvelopeModule(id) || profileBusDeps.includes(normalize(id));
const nodeDeps = ["node", "node-id", "app-name", "signaling"].map(name => normalize(resolve(`dist/${name}.js`)));
const isImageModule = (id: string) => normalize(id) === imageEntry || isProfileModule(id) || nodeDeps.includes(normalize(id));
const isAvatarModule = (id: string) => isAvatarCoreModule(id) || [avatarEntry, metaEntry, usageEntry, ...nodeDeps].includes(normalize(id));
const mistlibWeb = "@tik-choco/mistlib-web";
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  strict: true,
  skipLibCheck: false,
  types: [],
};

function consumerDiagnostics(specifier: string, source: string, expectedTypes: string) {
  // Present exactly the installed package to TS, but hide mistlib-web.
  // It is always installed; hiding it proves that these entries never load it.
  const host = ts.createCompilerHost(options);
  const isPeerPath = (path: string) => /(?:^|\/)@tik-choco\/mistlib-web(?:\/|$)/.test(normalize(path));
  const originalFileExists = host.fileExists.bind(host);
  const originalDirectoryExists = host.directoryExists!.bind(host);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.fileExists = path => normalize(path) === entry || (!isPeerPath(path) && originalFileExists(path));
  host.directoryExists = path => !isPeerPath(path) && originalDirectoryExists(path);
  host.getSourceFile = (path, languageVersion, onError, shouldCreateNewSourceFile) => normalize(path) === entry
    ? ts.createSourceFile(path, source, languageVersion)
    : originalGetSourceFile(path, languageVersion, onError, shouldCreateNewSourceFile);
  expect(ts.resolveModuleName("@tik-choco/mistlib-web", entry, options, host).resolvedModule).toBeUndefined();
  const resolved = ts.resolveModuleName(specifier, entry, options, host).resolvedModule;
  expect(resolved && normalize(resolved.resolvedFileName)).toBe(expectedTypes);
  const program = ts.createProgram([entry], options, host);
  return ts.getPreEmitDiagnostics(program).map(d => ({ code: d.code, file: d.file?.fileName, message: ts.flattenDiagnosticMessageText(d.messageText, "\n") }));
}

it("type-checks the published identity core without mistlib-web", () => {
  const source = `import { createDidIdentity, didSignerFromIdentity, type DidSigner } from ${JSON.stringify(core)};\nconst signer: Promise<DidSigner> = createDidIdentity().then(didSignerFromIdentity);\nvoid signer;`;
  expect(consumerDiagnostics(core, source, coreTypes)).toEqual([]);
});

it("type-checks the published avatar core without mistlib-web", () => {
  const source = `import { sealAvatar, unsealAvatar, withTimeout, type SealedAvatar } from ${JSON.stringify(avatarCore)};\nconst sealed: Promise<SealedAvatar> = sealAvatar(new Uint8Array(1));\nvoid withTimeout(sealed.then(({bytes, key}) => unsealAvatar(bytes, key)), 10);`;
  expect(consumerDiagnostics(avatarCore, source, avatarCoreTypes)).toEqual([]);
});

it("type-checks the published avatar library without mistlib-web", () => {
  const source = `import { openVrmLibrary, normalizeVrmMeta, type VrmModelV1, type VrmLibraryOptions, type VrmLibrary } from ${JSON.stringify(library)};
const options: VrmLibraryOptions = { budgetBytes: 1024 };
const lib: VrmLibrary = openVrmLibrary(options);
const meta = normalizeVrmMeta({extensions: { VRMC_vrm: {meta: {authors: []}} }});
declare const model: VrmModelV1;
if (meta) void lib.putLocal(new Uint8Array(1), { name: model.name, meta });
void lib.putForeign("cid", new Uint8Array(33), model);
void lib.list({ origin: "local" }); void lib.resolveAlias("record", ["app", "old-id"]);`;
  expect(consumerDiagnostics(library, source, libraryTypes)).toEqual([]);
});

it("type-checks the published envelope entry without mistlib-web", () => {
  const source = `import { signEnvelope, verifyEnvelope, createNonceCache, type DidSigner, type VerifiedEnvelope, type PeerEnvelopeV2 } from ${JSON.stringify(envelope)};
declare const signer: DidSigner;
const nonces = createNonceCache({ capacity: 16 });
const verified: Promise<unknown> = signEnvelope(signer, { kind: "peer", type: "app:x", roomId: "r", peerId: "p", toPeerId: null, body: {} })
  .then(e => verifyEnvelope(JSON.stringify(e), { channel: "peer", roomId: "r", senderPeerId: "p", selfPeerId: "s", nonces }))
  .then(r => { if (r.ok) { const ok: VerifiedEnvelope<PeerEnvelopeV2> = r; nonces.admit(ok.envelope); } });
void verified;`;
  expect(consumerDiagnostics(envelope, source, envelopeTypes)).toEqual([]);
});

it("type-checks the published profile entry without mistlib-web", () => {
  const source = `import { validateProfileBody, validateAvatarBody, nextProfileRevision, normalizeTcLinkaiProfile, type ProfileBody, type AvatarBody } from ${JSON.stringify(profile)};
const body: ProfileBody = { displayName: "Tea", updatedAt: 0 };
const avatar: AvatarBody = { vrmRef: "cid" };
void nextProfileRevision(undefined, body, 1);
void validateProfileBody(body); void validateAvatarBody(avatar); void normalizeTcLinkaiProfile({ name: "Tea" });`;
  expect(consumerDiagnostics(profile, source, profileTypes)).toEqual([]);
});

it("type-checks the published profile image entry without mistlib-web", () => {
  const source = `import { createProfileImageSource, makeProfileImage, sniffImage, checkProfileImage, type ProfileImage, type ProfileImageSourceOptions } from ${JSON.stringify(image)};
const options: ProfileImageSourceOptions = { fetch: async (_cid, _maxBytes) => new Uint8Array(), store: async (_name, _bytes, _pin) => "cid" };
const source = createProfileImageSource(options);
const made: Promise<ProfileImage> = makeProfileImage(new Blob());
void made.then(({ bytes }) => source.publish("profile", bytes));
void source.get("cid").then(checkProfileImage); void sniffImage(new Uint8Array());`;
  expect(consumerDiagnostics(image, source, imageTypes)).toEqual([]);
});

async function bundleCore(specifier: string, expectedEntry: string, isAllowedModule: (id: string) => boolean, lazyPeer = false) {
  // Resolve no bare dependencies: this fixture has only mistseed installed.
  // Resolve the consumer's public subpath to its actual built export target.
  const bundle = await rolldown({
    input: "virtual:identity-consumer",
    resolve: { modules: ["identity-core-no-peer-modules"] },
    // The image entry has optional lazy default transport operations. No
    // other bare dependency (or any static peer import) is allowed.
    external: lazyPeer ? [mistlibWeb] : [],
    plugins: [{
      name: "identity-consumer",
      async resolveId(id) {
        if (id === "virtual:identity-consumer") return id;
        if (id === specifier) {
          const target = await this.resolve(id, entry, { skipSelf: true });
          expect(target).not.toBeNull();
          expect(normalize(target!.id)).toBe(expectedEntry);
          return target;
        }
        if (!id.startsWith("./") && !id.startsWith("../")) throw new Error(`Unexpected core dependency: ${id}`);
      },
      load(id) {
        if (id === "virtual:identity-consumer") return `export * from ${JSON.stringify(specifier)};`;
        expect(isAllowedModule(id), `Unexpected core module: ${id}`).toBe(true);
      },
      moduleParsed(info) {
        for (const id of info.importedIds) {
          expect(isAllowedModule(id), `Unexpected dependency of ${info.id}: ${id}`).toBe(true);
        }
        for (const id of info.dynamicallyImportedIds) {
          expect(isAllowedModule(id) || (lazyPeer && id === mistlibWeb), `Unexpected dynamic dependency of ${info.id}: ${id}`).toBe(true);
        }
      },
    }],
    onLog(level, log, handler) { handler(log.code === "UNRESOLVED_IMPORT" ? "error" : level, log); },
  });
  try { return await bundle.generate({ format: "esm", ...(lazyPeer ? { codeSplitting: false } : {}) }); }
  finally { await bundle.close(); }
}

it("bundles the published identity core with unresolved imports treated as errors", async () => {
  await bundleCore(core, coreEntry, isCoreModule);
});

it("bundles the published avatar core with unresolved imports treated as errors", async () => {
  await bundleCore(avatarCore, avatarCoreEntry, isAvatarCoreModule);
});

it("loads the published avatar usage helpers without mistlib-web", async () => {
  const { output } = await bundleCore(avatar, avatarEntry, isAvatarModule, true);
  expect(output).toHaveLength(1);
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  expect(chunk.imports).toEqual([]);
  const moduleUrl = "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code);
  const loaded = await import(/* @vite-ignore */ moduleUrl) as typeof import("../avatar.js");
  const meta = loaded.normalizeVrmMeta({ metaVersion: "0", allowedUserName: "Everyone" });
  expect(loaded.chooseVrmDisplayMode(loaded.classifyVrmUsage(meta))).toBe("local-only-with-fallback");
  expect(loaded.vrmUsageItems(meta, { lang: "ja" }).find(item => item.id === "redistribution"))
    .toMatchObject({ label: "再配布", verdict: "denied" });
});

it("bundles and loads the published avatar library without mistlib-web", async () => {
  const { output } = await bundleCore(library, libraryEntry, isLibraryModule);
  expect(output).toHaveLength(1);
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  expect(chunk.imports).toEqual([]);
  expect(chunk.dynamicImports).toEqual([]);
  const moduleUrl = "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code);
  const loaded = await import(/* @vite-ignore */ moduleUrl) as typeof import("../avatar/library.js");
  expect(loaded.normalizeVrmMeta({ metaVersion: "0", author: "A" })).toEqual({ vrmVersion: "0.x", authors: ["A"], avatarPermission: "unknown" });
  expect(await loaded.openVrmLibrary({ indexedDB: null }).list()).toEqual([]);
});

it("bundles the published envelope entry with unresolved imports treated as errors", async () => {
  await bundleCore(envelope, envelopeEntry, isEnvelopeModule);
});

it("bundles and loads the published profile entry without mistlib-web", async () => {
  const { output } = await bundleCore(profile, profileEntry, isProfileModule);
  expect(output).toHaveLength(1);
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  expect(chunk.imports).toEqual([]);
  expect(chunk.dynamicImports).toEqual([]);
  const moduleUrl = "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code);
  const loaded = await import(/* @vite-ignore */ moduleUrl) as typeof import("../profile/index.js");
  const body = { displayName: "Tea", updatedAt: 1 };
  expect(loaded.validateProfileBody(body)).toEqual({ ok: true, body });
  // The signed-record and shared-bus helpers are part of the same dependency-free chunk.
  const signer = await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", signer.publicKey));
  const { didKeyFromEd25519PublicKey, didSignerFromCryptoKey } = await import("../identity/didKey.js");
  const didSigner = didSignerFromCryptoKey(didKeyFromEd25519PublicKey(raw), signer.privateKey);
  const record = await loaded.buildProfileEnvelope(didSigner, { body: { displayName: "Tea" }, now: 1_000 });
  expect(await loaded.acceptProfileRecord(JSON.stringify(record), { now: 1_000 })).toMatchObject({ ok: true, person: didSigner.did, body: { displayName: "Tea", updatedAt: 1_000 } });
  expect(loaded.USER_PROFILE_STORAGE_KEY).toBe("tc-shared-user-profile-v1");
  expect(loaded.publishSharedProfile).toEqual(expect.any(Function));
});

it("type-checks the signed profile helpers of the published profile entry", () => {
  const source = `import { buildProfileEnvelope, buildAvatarMessage, acceptProfileRecord, acceptAvatarMessage, publishSharedProfile, readSharedProfile, subscribeSharedProfile } from ${JSON.stringify(profile)};
declare const signer: Parameters<typeof buildProfileEnvelope>[0];
const built = buildProfileEnvelope(signer, { body: { displayName: "Tea" }, now: 1 })
  .then(e => acceptProfileRecord(JSON.stringify(e), {})).then(r => { if (r.ok) { const name: string = r.body.displayName; void name; } });
const avatar = buildAvatarMessage(signer, { roomId: "r", peerId: "p", body: { vrmRef: "cid" }, now: 1 })
  .then(m => acceptAvatarMessage(JSON.stringify(m), { roomId: "r", senderPeerId: "p", selfPeerId: "s" })).then(r => { if (r.ok) { const ref: string = r.body.vrmRef; void ref; } });
publishSharedProfile("cid"); const pointer = readSharedProfile(); const off = subscribeSharedProfile(record => void record.cid);
void built; void avatar; void pointer; void off;`;
  expect(consumerDiagnostics(profile, source, profileTypes)).toEqual([]);
});

it("loads the published profile image entry with mistlib-web absent", async () => {
  const { output } = await bundleCore(image, imageEntry, isImageModule, true);
  expect(output).toHaveLength(1);
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  // A data URL has no package resolution context, so mistlib-web
  // cannot be resolved. The entry still loads and its pure helpers are usable.
  expect(chunk.imports).toEqual([]);
  expect(chunk.dynamicImports).toContain(mistlibWeb);
  const moduleUrl = "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code);
  const loaded = await import(/* @vite-ignore */ moduleUrl) as typeof import("../profile/image.js");
  expect(loaded.sniffImage(Uint8Array.of(0xff, 0xd8, 0xff))).toBe("image/jpeg");
  expect(loaded.createProfileImageSource({ fetch: async () => new Uint8Array(), store: async () => "cid" }))
    .toEqual({ get: expect.any(Function), publish: expect.any(Function) });
});

const achievements = "@tik-choco/mistseed/achievements";
const achievementsEntry = normalize(resolve("dist/achievements/index.js"));
const achievementsTypes = normalize(resolve("dist/achievements/index.d.ts"));
const achievementsDir = normalize(resolve("dist/achievements")) + "/";

it("type-checks the published achievements entry without mistlib-web", () => {
  const source = `import { openAchievements, listAchievementRecords, signAchievements, verifyAchievements, sharePlayHistory, achievementsVaultAdapter, type AchievementRecordV1, type PlayHistory, type UnlockResult } from ${JSON.stringify(achievements)};
declare const signer: Parameters<typeof signAchievements>[0];
const store = openAchievements({ app: "game" });
const stop: () => void = store.trackPlayTime(); stop();
const result: UnlockResult = store.unlock("first-win"); void result;
const all: AchievementRecordV1[] = listAchievementRecords(); void all;
const history: PlayHistory = store.history(); store.merge(store.snapshot()); void history;
const schema: string = achievementsVaultAdapter(store).schema; void schema; void sharePlayHistory(signer, store, { viewer: "did" });
void signAchievements(signer, store.read()).then(e => verifyAchievements(JSON.stringify(e))).then(r => { if (r.ok) { const ms: number = r.record.playMs; void ms; } });`;
  expect(consumerDiagnostics(achievements, source, achievementsTypes)).toEqual([]);
});

it("bundles and loads the published achievements entry without mistlib-web", async () => {
  const { output } = await bundleCore(achievements, achievementsEntry, id => normalize(id).startsWith(achievementsDir) || isEnvelopeModule(id));
  expect(output).toHaveLength(1);
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  expect(chunk.imports).toEqual([]);
  expect(chunk.dynamicImports).toEqual([]);
  const moduleUrl = "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code);
  const loaded = await import(/* @vite-ignore */ moduleUrl) as typeof import("../achievements/index.js");
  expect(loaded.openAchievements({ app: "game" }).read()).toMatchObject({ app: "game", playMs: 0 });
});

it("bundles and loads the published auth entry without mistlib-web", async () => {
  const { output } = await bundleCore("@tik-choco/mistseed/auth", normalize(resolve("dist/auth/index.js")), isEnvelopeModule);
  expect(output).toHaveLength(1);
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  expect([...chunk.imports, ...chunk.dynamicImports]).toEqual([]);
  const loaded = await import(/* @vite-ignore */ "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code)) as typeof import("../auth/index.js");
  expect(loaded.grantResource("a/b", "c")).toBe("a%2Fb/c");
});

it("bundles the published auth elements without mistlib-web, and loads them outside a page", async () => {
  const specifier = "@tik-choco/mistseed/auth/elements";
  const { output } = await bundleCore(specifier, normalize(resolve("dist/auth/elements.js")), id => normalize(id).startsWith(authDir) || normalize(id).startsWith(envelopeDir) || isCoreModule(id));
  const chunk = output[0];
  if (chunk.type !== "chunk") throw new Error("Expected an ESM chunk");
  const loaded = await import(/* @vite-ignore */ "data:text/javascript;charset=utf-8," + encodeURIComponent(chunk.code)) as typeof import("../auth/elements.js");
  expect(loaded.peerLabel({ person: "did", unconfirmed: undefined }, () => "Tea")).toBe("Tea");
});
