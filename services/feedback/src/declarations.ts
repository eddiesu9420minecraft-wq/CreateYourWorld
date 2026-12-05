// cyw.declarations/v1 — optional author declarations sent with a CE submission. Validated for types and sizes,
// stored with the submission and shown to reviewers as untrusted data. Nothing in it can approve anything.
import type { Env } from "./env";
import { products } from "./env";
import { ApiError } from "./http";
import { namespaceKey } from "./reserved";

export const DECLARATION_PERMISSIONS = [
  "network",
  "filesystem.user",
  "filesystem.any",
  "process.spawn",
  "camera",
  "microphone",
  "location",
  "clipboard",
  "notifications",
  "background",
] as const;

export interface Declarations {
  schema: "cyw.declarations/v1";
  project: { name: string; version: string; repo: string; commit: string };
  license: { expression: string; license_file_sha256: string; changed_from: string | null };
  third_party: { name: string; version: string; license: string; source: string }[];
  permissions: string[];
  data_collection: {
    collects: boolean;
    data_types: string[];
    purposes: string[];
    shared_with_third_parties: boolean;
    privacy_policy: { url: string | null; file: string | null; sha256: string } | null;
  };
  endorsement: { claims_official: boolean; flagged_phrases: string[] };
  artifacts: { file: string; target: string; sha256: string }[];
  author_review: { state: string; approved_by: string | null; approved_at: number | null; record_hash: string };
}

const bad = (field: string, msg: string) => new ApiError(400, "invalid_declarations", `declarations.${field}: ${msg}`);
const HEX64 = /^[0-9a-fA-F]{64}$/;
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001F\u007F]/;

function obj(v: unknown, field: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw bad(field, "must be an object");
  return v as Record<string, unknown>;
}
function s(v: unknown, field: string, max: number, opts: { optional?: boolean; min?: number } = {}): string | null {
  if ((v === undefined || v === null) && opts.optional) return null;
  if (typeof v !== "string") throw bad(field, "must be a string");
  if (v.length > max) throw bad(field, `must be at most ${max} characters`);
  if (v.length < (opts.min ?? 1)) throw bad(field, "must not be empty");
  if (CTRL.test(v)) throw bad(field, "must not contain control characters");
  return v;
}
function b(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw bad(field, "must be a boolean");
  return v;
}
function hex(v: unknown, field: string): string {
  if (typeof v !== "string" || !HEX64.test(v)) throw bad(field, "must be a 64-character hex SHA-256");
  return v.toLowerCase();
}
function strArr(v: unknown, field: string, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) throw bad(field, "must be an array");
  if (v.length > maxItems) throw bad(field, `at most ${maxItems} entries`);
  return v.map((x, i) => s(x, `${field}[${i}]`, maxLen)!);
}
function arr(v: unknown, field: string, maxItems: number): unknown[] {
  if (!Array.isArray(v)) throw bad(field, "must be an array");
  if (v.length > maxItems) throw bad(field, `at most ${maxItems} entries`);
  return v;
}

export function parseDeclarations(v: unknown): Declarations {
  const d = obj(v, "(root)");
  if (d.schema !== "cyw.declarations/v1") throw bad("schema", 'must be "cyw.declarations/v1"');
  if (JSON.stringify(d).length > 48 * 1024) throw bad("(root)", "is larger than 48 KiB");

  const project = obj(d.project, "project");
  const commit = s(project.commit, "project.commit", 64)!;
  if (!/^[0-9a-f]{7,64}$/.test(commit)) throw bad("project.commit", "must be a hex commit id");
  const repo = s(project.repo, "project.repo", 140)!;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw bad("project.repo", "must be owner/name");

  const license = obj(d.license, "license");
  const thirdParty = arr(d.third_party, "third_party", 1000).map((x, i) => {
    const o = obj(x, `third_party[${i}]`);
    return {
      name: s(o.name, `third_party[${i}].name`, 200)!,
      version: s(o.version, `third_party[${i}].version`, 100)!,
      license: s(o.license, `third_party[${i}].license`, 200)!,
      source: s(o.source, `third_party[${i}].source`, 300)!,
    };
  });
  const permissions = strArr(d.permissions, "permissions", DECLARATION_PERMISSIONS.length, 32);
  for (const p of permissions) {
    if (!(DECLARATION_PERMISSIONS as readonly string[]).includes(p)) throw bad("permissions", `unknown permission ${p}`);
  }
  if (new Set(permissions).size !== permissions.length) throw bad("permissions", "duplicates");

  const dc = obj(d.data_collection, "data_collection");
  let privacy: Declarations["data_collection"]["privacy_policy"] = null;
  if (dc.privacy_policy !== undefined && dc.privacy_policy !== null) {
    const pp = obj(dc.privacy_policy, "data_collection.privacy_policy");
    const url = s(pp.url, "data_collection.privacy_policy.url", 300, { optional: true });
    if (url !== null && !/^https:\/\/[^\s]+$/.test(url)) throw bad("data_collection.privacy_policy.url", "must be https");
    privacy = {
      url,
      file: s(pp.file, "data_collection.privacy_policy.file", 200, { optional: true }),
      sha256: hex(pp.sha256, "data_collection.privacy_policy.sha256"),
    };
  }

  const en = obj(d.endorsement, "endorsement");
  const ar = obj(d.author_review, "author_review");
  const approvedAt = ar.approved_at;
  if (approvedAt !== undefined && approvedAt !== null && (typeof approvedAt !== "number" || !Number.isInteger(approvedAt) || approvedAt < 0)) {
    throw bad("author_review.approved_at", "must be unix seconds");
  }

  return {
    schema: "cyw.declarations/v1",
    project: {
      name: s(project.name, "project.name", 100)!,
      version: s(project.version, "project.version", 64)!,
      repo,
      commit,
    },
    license: {
      expression: s(license.expression, "license.expression", 200)!,
      license_file_sha256: hex(license.license_file_sha256, "license.license_file_sha256"),
      changed_from: s(license.changed_from, "license.changed_from", 200, { optional: true }),
    },
    third_party: thirdParty,
    permissions,
    data_collection: {
      collects: b(dc.collects, "data_collection.collects"),
      data_types: strArr(dc.data_types, "data_collection.data_types", 50, 100),
      purposes: strArr(dc.purposes, "data_collection.purposes", 50, 200),
      shared_with_third_parties: b(dc.shared_with_third_parties, "data_collection.shared_with_third_parties"),
      privacy_policy: privacy,
    },
    endorsement: {
      claims_official: b(en.claims_official, "endorsement.claims_official"),
      flagged_phrases: strArr(en.flagged_phrases, "endorsement.flagged_phrases", 50, 200),
    },
    artifacts: arr(d.artifacts, "artifacts", 20).map((x, i) => {
      const o = obj(x, `artifacts[${i}]`);
      return { file: s(o.file, `artifacts[${i}].file`, 200)!, target: s(o.target, `artifacts[${i}].target`, 64)!, sha256: hex(o.sha256, `artifacts[${i}].sha256`) };
    }),
    author_review: {
      state: s(ar.state, "author_review.state", 32)!,
      approved_by: s(ar.approved_by, "author_review.approved_by", 100, { optional: true }),
      approved_at: (approvedAt as number | null | undefined) ?? null,
      record_hash: hex(ar.record_hash, "author_review.record_hash"),
    },
  };
}

/** True if the text names an official product (compared without case and non-alphanumerics). */
export function mentionsOfficialProduct(env: Env, text: string): boolean {
  const k = namespaceKey(text.normalize("NFKC"));
  for (const p of Object.values(products(env))) {
    for (const n of [p.id, p.name]) {
      const nk = namespaceKey(n);
      if (nk.length >= 4 && k.includes(nk)) return true;
    }
  }
  return false;
}
