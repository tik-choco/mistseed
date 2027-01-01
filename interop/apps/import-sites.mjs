// Finds where an app imports mistseed, by the rules of "Apps in use" in docs/app-checks.md. Nothing of the app is run.
import { posix } from "node:path";
import ts from "typescript";

const PACKAGE = "@tik-choco/mistseed";
export const CODE = /\.[cm]?[jt]sx?$/;
const ENDINGS = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"];

/** The modules that one file loads, without those it takes only types from: `{ specifier, line }`. */
export function loadedModules(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true), found = [];
  const add = (node, at) => {
    if (node && ts.isStringLiteralLike(node)) found.push({ specifier: node.text, line: source.getLineAndCharacterOfPosition(at.getStart()).line + 1 });
  };
  const onlyTypes = names => names !== undefined && names.elements.length > 0 && names.elements.every(({ isTypeOnly }) => isTypeOnly);
  const visit = node => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause, names = clause?.namedBindings;
      const types = clause && (clause.isTypeOnly || !clause.name && names && ts.isNamedImports(names) && onlyTypes(names));
      if (!types) add(node.moduleSpecifier, node);
    } else if (ts.isExportDeclaration(node)) {
      const names = node.exportClause;
      if (!node.isTypeOnly && !(names && ts.isNamedExports(names) && onlyTypes(names))) add(node.moduleSpecifier, node);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0], node);
    } else if (ts.isNewExpression(node) && node.expression.getText() === "URL" && node.arguments?.[1]?.getText() === "import.meta.url") {
      // Workers: new Worker(new URL("./x.ts", import.meta.url)). Any other file named this way is not code and is not read.
      add(node.arguments[0], node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Follows the imports from the scripts of `index.html`. `files` is the set of paths of the app, `read` gives the text of one.
 * `sites` are the imports of mistseed, `unresolved` the app's own modules that were not found: with any of those, the list may be incomplete.
 */
export function importSites(files, read) {
  const sites = [], unresolved = [], seen = new Set();
  const follow = (specifier, from, line) => {
    const name = specifier.replace(/[?#].*$/, "");
    const target = name.startsWith("/") ? name.slice(1) : posix.join(posix.dirname(from), name);
    const path = [...ENDINGS.map(ending => target + ending), target.replace(/\.([cm]?)js(x?)$/, ".$1ts$2"), target.replace(/\.js$/, ".tsx")].find(path => files.has(path));
    if (!path) unresolved.push({ path: from, line, specifier });
    else if (CODE.test(path) && !seen.has(path)) {
      seen.add(path);
      for (const { specifier, line } of loadedModules(path, read(path))) {
        if (specifier === PACKAGE || specifier.startsWith(`${PACKAGE}/`)) sites.push({ path, line, entry: specifier.replace("@tik-choco/", "") });
        // Besides paths, the prefixes that are only ever aliases. An alias cannot be followed, so it is reported.
        else if (/^(\.{0,2}\/|\.{1,2}$)/.test(specifier)) follow(specifier, path, line);
        else if (/^(@\/|~|#)/.test(specifier)) unresolved.push({ path, line, specifier });
      }
    }
  };
  const html = read("index.html").replace(/<!--[\s\S]*?-->/g, "");
  const scripts = [...html.matchAll(/<script\b[^>]*?\ssrc=["']([^"']+)["']/gi)].map(([, src]) => src).filter(src => !/^([a-z]+:)?\/\//i.test(src));
  if (!scripts.length) throw new Error("index.html names no script of the app");
  for (const src of scripts) follow(src.startsWith("/") ? src : `./${src}`, "index.html", 0);
  sites.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line);
  return { sites, unresolved, entries: [...new Set(sites.map(({ entry }) => entry))].sort(), files: new Set(sites.map(({ path }) => path)).size };
}

/** What "Apps in use" records for the private apps: the commit, the entry points and the number of files. */
export function recordedImports(markdown) {
  const section = markdown.split(/^## /m).find(part => part.startsWith("Apps in use\n")) ?? "";
  return [...section.matchAll(/^\| (\S+) \(private\) \| `([0-9a-f]{40})` \|[^|]*\|[^|]*\| (.*?); (\d+) files?, not named \|/gm)]
    .map(([, name, commit, entries, files]) => ({ name, commit, entries: [...entries.matchAll(/`([^`]+)`/g)].map(([, entry]) => entry).sort(), files: Number(files) }));
}
