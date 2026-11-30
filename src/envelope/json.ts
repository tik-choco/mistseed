// Strict JSON parsing and canonical JSON per TC Signed Envelope v2 (protocol
// docs/data-contracts/docs/signed-envelope-v2.md). Mistlib-free.

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

/** Reason codes match the cross-language fixtures (canonical-json.json). */
export type StrictJsonReason = "utf8" | "bom" | "syntax" | "number" | "duplicate-key" | "surrogate" | "depth" | "json-value";

export class StrictJsonError extends Error {
  readonly reason: StrictJsonReason;
  constructor(reason: StrictJsonReason, message = `Invalid JSON: ${reason}`) {
    super(message);
    this.name = "StrictJsonError";
    this.reason = reason;
  }
}

/** serde_json's default recursion limit; keeps deep input from overflowing the stack. */
export const MAX_JSON_DEPTH = 128;

const MAX_INT = 9007199254740991n;
const NUMBER_TOKEN = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const INTEGER_TOKEN = /^(?:0|-?[1-9][0-9]*)$/;
const fail = (reason: StrictJsonReason): never => { throw new StrictJsonError(reason); };

/** Rejects lone surrogates; well-formed pairs pass. */
function scalarString(s: string): string {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail("surrogate");
    } else if (c >= 0xdc00 && c <= 0xdfff) fail("surrogate");
  }
  return s;
}

function defineValue(target: JsonObject, key: string, value: JsonValue): void {
  // Own data property, so "__proto__" stays ordinary data.
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Parses JSON while checking the original tokens: rejects invalid UTF-8, a BOM,
 * duplicate keys (after unescaping), lone surrogates and any number that is not
 * a safe integer in shortest form. Throws StrictJsonError.
 */
export function parseStrictJson(input: string | Uint8Array): JsonValue {
  let source: string;
  if (typeof input === "string") source = input;
  else {
    try { source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input); }
    catch { return fail("utf8"); }
  }
  if (source.charCodeAt(0) === 0xfeff) fail("bom");
  let p = 0;
  const ws = () => {
    for (let c = source.charCodeAt(p); c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d; c = source.charCodeAt(++p)) { /* skip */ }
  };
  const take = (char: string) => { ws(); if (source[p] === char) { p++; return true; } return false; };
  const expect = (char: string) => { if (!take(char)) fail("syntax"); };

  function string(): string {
    ws();
    if (source[p] !== '"') fail("syntax");
    const start = p++;
    while (p < source.length) {
      const c = source[p++];
      if (c === "\\") { p++; continue; }
      if (c === '"') {
        let decoded: unknown;
        // JSON.parse validates escapes and rejects raw control characters.
        try { decoded = JSON.parse(source.slice(start, p)); } catch { return fail("syntax"); }
        return scalarString(decoded as string);
      }
    }
    return fail("syntax");
  }

  function value(depth: number): JsonValue {
    ws();
    if (source[p] === '"') return string();
    if (source[p] === "{" || source[p] === "[") {
      if (depth >= MAX_JSON_DEPTH) fail("depth");
      if (take("{")) {
        const out: JsonObject = {};
        if (take("}")) return out;
        do {
          const key = string();
          if (Object.prototype.hasOwnProperty.call(out, key)) fail("duplicate-key");
          expect(":");
          defineValue(out, key, value(depth + 1));
        } while (take(","));
        expect("}");
        return out;
      }
      p++;
      const out: JsonValue[] = [];
      if (take("]")) return out;
      do { out.push(value(depth + 1)); } while (take(","));
      expect("]");
      return out;
    }
    for (const [literal, decoded] of [["true", true], ["false", false], ["null", null]] as const) {
      if (source.startsWith(literal, p)) { p += literal.length; return decoded; }
    }
    NUMBER_TOKEN.lastIndex = p;
    const token = NUMBER_TOKEN.exec(source)?.[0];
    if (token === undefined) return fail("syntax");
    if (!INTEGER_TOKEN.test(token)) fail("number");
    const n = BigInt(token);
    if (n < -MAX_INT || n > MAX_INT) fail("number");
    p += token.length;
    return Number(n);
  }

  const result = value(0);
  ws();
  if (p !== source.length) fail("syntax");
  return result;
}

const ESCAPES: Record<string, string> = { '"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
const NEEDS_ESCAPE = /["\\\u0000-\u001f]/g;
const quote = (s: string) => '"' + scalarString(s).replace(NEEDS_ESCAPE,
  c => ESCAPES[c] ?? `\\u00${c.charCodeAt(0).toString(16).padStart(2, "0")}`) + '"';

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Canonical JSON: keys sorted by unsigned UTF-16 code units, no whitespace,
 * minimal escaping, safe integers only. Throws StrictJsonError ("number",
 * "surrogate", "json-value") for values JSON cannot represent canonically,
 * including `undefined` properties (omit optional fields instead).
 */
export function canonicalJson(value: unknown): string {
  return canonical(value, 0);
}

function canonical(value: unknown, depth: number): string {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "string") return quote(value);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || Object.is(value, -0)) fail("number");
    return String(value);
  }
  if (typeof value !== "object") return fail("json-value");
  if (depth >= MAX_JSON_DEPTH) fail("depth");
  // Array.from turns holes into undefined, which is rejected.
  if (Array.isArray(value)) return `[${Array.from(value, item => canonical(item, depth + 1)).join(",")}]`;
  if (!isPlainObject(value)) fail("json-value");
  const record = value as Record<string, unknown>;
  // Array#sort without a comparator compares UTF-16 code units.
  return `{${Object.keys(record).sort().map(k => `${quote(k)}:${canonical(record[k], depth + 1)}`).join(",")}}`;
}
