// CE namespaces: [a-z0-9-]{3,32}, chosen once. Reserved names are compared case-insensitively and also
// after removing every non-alphanumeric character (so "Run-X", "c.y.w" or "Pikara_" are caught too).
import type { Env } from "./env";
import { products } from "./env";

export const NAMESPACE_RE = /^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/;

export const namespaceKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const FIXED = ["cyw", "cyws", "cywce", "official", "admin", "system"];
const PREFIXES = ["pikara", "createyourworld", "runx"];

export function isReservedName(env: Env, name: string): boolean {
  const k = namespaceKey(name.normalize("NFKC"));
  if (k === "") return true;
  if (FIXED.includes(k)) return true;
  if (PREFIXES.some((p) => k.startsWith(p))) return true;
  for (const p of Object.values(products(env))) {
    if (k === namespaceKey(p.id) || k === namespaceKey(p.name)) return true;
  }
  return false;
}

/** Returns an error message, or null when the namespace is acceptable. */
export function namespaceProblem(env: Env, ns: unknown): string | null {
  if (typeof ns !== "string") return "namespace must be a string";
  if (!NAMESPACE_RE.test(ns) || ns.includes("--")) return "namespace must be 3-32 of a-z, 0-9 and single '-' (not at the ends)";
  if (isReservedName(env, ns)) return "this namespace is reserved";
  return null;
}
