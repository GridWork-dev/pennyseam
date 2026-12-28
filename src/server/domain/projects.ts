import type { Project } from "../../shared/types.ts";
import type { Ctx } from "./context.ts";
import { AppError, invalid, notFound } from "./errors.ts";
import { getProject } from "./reference.ts";

export const MAX_PROJECTS = 30;

/** Longest slug the monthly dev-spend summary schema accepts. */
export const MAX_SLUG = 40;

const trimDashes = (s: string): string => s.replace(/^-+|-+$/g, "");

export function slugify(name: string): string {
  return trimDashes(
    trimDashes(
      name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9]+/g, "-"),
    ).slice(0, MAX_SLUG),
  );
}

/** `base` with a "-n" suffix, truncating the base so the whole slug stays ≤ MAX_SLUG. */
export function suffixedSlug(base: string, n: number): string {
  const suffix = `-${n}`;
  return `${trimDashes(base.slice(0, MAX_SLUG - suffix.length))}${suffix}`;
}

/** Creates a project. Its slug is fixed at creation: the monthly dev-spend summary keys on it. */
export function createProject(ctx: Ctx, input: { name: string; color: string }): Project {
  const { db } = ctx;
  return db.transaction(() => {
    const count = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM projects").get()?.n ?? 0;
    if (count >= MAX_PROJECTS) throw invalid(`at most ${MAX_PROJECTS} projects`);
    const base = slugify(input.name);
    if (base.length === 0) throw invalid("name needs at least one letter or digit");
    let slug = base;
    for (let n = 2; db.query("SELECT 1 FROM projects WHERE slug = ?1").get(slug); n += 1) {
      slug = suffixedSlug(base, n);
    }
    const order =
      db.query<{ m: number | null }, []>("SELECT MAX(sort_order) AS m FROM projects").get()?.m ?? 0;
    const row = db
      .query<{ id: number }, [string, string, string, number]>(
        "INSERT INTO projects (slug, name, color, is_overhead, active, sort_order) VALUES (?1, ?2, ?3, 0, 1, ?4) RETURNING id",
      )
      .get(slug, input.name, input.color, order + 1);
    const project = row ? getProject(db, row.id) : null;
    if (!project) throw new Error("project insert failed");
    return project;
  })();
}

export function updateProject(
  ctx: Ctx,
  id: number,
  patch: { name?: string | undefined; color?: string | undefined; active?: boolean | undefined },
): Project {
  const { db } = ctx;
  return db.transaction(() => {
    const p = getProject(db, id);
    if (!p) throw notFound("project");
    if (patch.active === false && p.isOverhead) {
      throw new AppError(409, "conflict", "shared overhead cannot be archived");
    }
    if (patch.active === false) {
      const inUse = db
        .query<{ n: number }, [number]>(
          `SELECT
             (SELECT COUNT(*) FROM accounts WHERE default_project_id = ?1) +
             (SELECT COUNT(*) FROM rules WHERE project_id = ?1 AND enabled = 1) AS n`,
        )
        .get(id);
      if ((inUse?.n ?? 0) > 0) {
        throw new AppError(
          409,
          "conflict",
          "this project is an account default or used by an enabled rule; change those first",
        );
      }
    }
    db.query("UPDATE projects SET name = ?2, color = ?3, active = ?4 WHERE id = ?1").run(
      id,
      patch.name ?? p.name,
      patch.color ?? p.color,
      (patch.active ?? p.active) ? 1 : 0,
    );
    const next = getProject(db, id);
    if (!next) throw notFound("project");
    return next;
  })();
}
