// Feedback boards: "official" (Pikara software, official staff) or a CE software id "ce:<namespace>/<Name>"
// (that software's members). Security reports are visible to the reporter and the board's admins only.
import type { Principal } from "./auth";
import type { Env } from "./env";
import { ApiError } from "./http";
import { CATEGORIES } from "./validate";

export interface BoardAccess {
  /** may triage: status, labels, official replies, environment block and attachments */
  staff: boolean;
  /** may also read security reports */
  admin: boolean;
}

export const CE_ID_RE = /^ce:([a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9])\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;

export const isCeBoard = (board: string) => board.startsWith("ce:");

export interface SoftwareRow {
  id: string;
  id_lc: string;
  developer_id: string;
  namespace: string;
  name: string;
  kind: string;
  repo: string;
  license: string;
  homepage: string | null;
  tagline: string;
  description: string;
  feedback_json: string;
  categories_json: string;
  templates_json: string;
  security_json: string;
  status: "draft" | "listed" | "delisted";
  owner_nonce: string;
  created_at: number;
  updated_at: number;
}

export async function getSoftware(env: Env, id: string): Promise<SoftwareRow | null> {
  if (typeof id !== "string" || id.length > 120) return null;
  return env.DB.prepare("SELECT * FROM ce_software WHERE id_lc = ?").bind(id.toLowerCase()).first<SoftwareRow>();
}

export async function memberRole(env: Env, softwareId: string, userId: string): Promise<string | null> {
  const r = await env.DB.prepare("SELECT role FROM ce_members WHERE software_id = ? AND user_id = ?")
    .bind(softwareId, userId)
    .first<{ role: string }>();
  return r?.role ?? null;
}

export async function boardAccess(env: Env, p: Principal, board: string): Promise<BoardAccess> {
  if (p.kind !== "user") return { staff: false, admin: false };
  if (board === "official") {
    return {
      staff: p.roles.has("official_staff") || p.roles.has("official_maintainer"),
      admin: p.roles.has("official_maintainer"),
    };
  }
  if (!isCeBoard(board)) return { staff: false, admin: false };
  const sw = await getSoftware(env, board);
  if (!sw) return { staff: false, admin: false };
  const role = await memberRole(env, sw.id, p.user.id);
  const ceAdmin = p.roles.has("ce_admin");
  return { staff: role !== null || ceAdmin, admin: role === "owner" || role === "maintainer" || ceAdmin };
}

export interface BoardConfig {
  mode: "cyw" | "github" | "external";
  url: string | null;
  categories: { id: string; label: string }[];
  templates: { bug?: string; feature?: string };
  security: { private_reports: boolean; contact_url: string | null };
}

const OFFICIAL_CATEGORY_LABELS: Record<string, string> = {
  bug: "錯誤",
  feature: "功能建議",
  performance: "效能",
  compatibility: "相容性",
  general: "一般",
};

export async function boardConfig(env: Env, board: string): Promise<{ config: BoardConfig; software: SoftwareRow | null }> {
  if (board === "official") {
    return {
      config: {
        mode: "cyw",
        url: null,
        categories: CATEGORIES.map((id) => ({ id, label: OFFICIAL_CATEGORY_LABELS[id] })),
        templates: {},
        security: { private_reports: true, contact_url: null },
      },
      software: null,
    };
  }
  const sw = isCeBoard(board) ? await getSoftware(env, board) : null;
  if (!sw || sw.status !== "listed") throw new ApiError(404, "not_found", "Board not found");
  const fb = JSON.parse(sw.feedback_json) as { mode: BoardConfig["mode"]; url?: string | null };
  const cats = JSON.parse(sw.categories_json) as { id: string; label: string }[];
  const sec = JSON.parse(sw.security_json) as { private_reports: boolean; contact_url?: string | null };
  return {
    config: {
      mode: fb.mode,
      url: fb.url ?? null,
      categories: cats.length ? cats : CATEGORIES.map((id) => ({ id, label: OFFICIAL_CATEGORY_LABELS[id] })),
      templates: JSON.parse(sw.templates_json),
      security: { private_reports: !!sec.private_reports, contact_url: sec.contact_url ?? null },
    },
    software: sw,
  };
}
