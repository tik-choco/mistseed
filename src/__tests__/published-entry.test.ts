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
const isCoreModule = (id: string) => normalize(id).startsWith(coreDir) || normalize(id) === transport;
const options: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  strict: true,
  skipLibCheck: false,
  types: [],
};

function consumerDiagnostics(specifier: string) {
  // Present exactly the installed package to TS, but hide its optional peer.
  // The dependency is physically installed for this repository's development tests.
  const source = `import { createDidIdentity, didSignerFromIdentity, type DidSigner } from ${JSON.stringify(specifier)};\nconst signer: Promise<DidSigner> = createDidIdentity().then(didSignerFromIdentity);\nvoid signer;`;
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
  expect(resolved && normalize(resolved.resolvedFileName)).toBe(coreTypes);
  const program = ts.createProgram([entry], options, host);
  return ts.getPreEmitDiagnostics(program).map(d => ({ code: d.code, file: d.file?.fileName, message: ts.flattenDiagnosticMessageText(d.messageText, "\n") }));
}

it("type-checks the published identity core without the optional peer", () => {
  expect(consumerDiagnostics(core)).toEqual([]);
});

it("bundles the published identity core with unresolved imports treated as errors", async () => {
  // Resolve no bare dependencies: this fixture has only mistseed installed.
  // Resolve the consumer's public subpath to its actual built export target.
  const bundle = await rolldown({
    input: "virtual:identity-consumer",
    resolve: { modules: ["identity-core-no-peer-modules"] },
    plugins: [{
      name: "identity-consumer",
      async resolveId(id) {
        if (id === "virtual:identity-consumer") return id;
        if (id === core) {
          const target = await this.resolve(id, entry, { skipSelf: true });
          expect(target).not.toBeNull();
          expect(normalize(target!.id)).toBe(coreEntry);
          return target;
        }
        if (!id.startsWith("./") && !id.startsWith("../")) throw new Error(`Unexpected core dependency: ${id}`);
      },
      load(id) {
        if (id === "virtual:identity-consumer") return `export * from ${JSON.stringify(core)};`;
        expect(isCoreModule(id), `Unexpected core module: ${id}`).toBe(true);
      },
      moduleParsed(info) {
        for (const id of [...info.importedIds, ...info.dynamicallyImportedIds]) {
          expect(isCoreModule(id), `Unexpected dependency of ${info.id}: ${id}`).toBe(true);
        }
      },
    }],
    onLog(level, log, handler) { handler(log.code === "UNRESOLVED_IMPORT" ? "error" : level, log); },
  });
  try { await bundle.generate({ format: "esm" }); }
  finally { await bundle.close(); }
});
