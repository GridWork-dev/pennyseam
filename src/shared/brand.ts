/**
 * Project identity. Runtime user-facing titles, environment variable
 * prefixes, cookie names, storage keys and export schema identifiers derive
 * from this file; renaming the project also updates the static titles in
 * src/web/index.html and src/web/static.html, plus package.json and docs.
 */
export const APP = {
  slug: "pennyseam",
  name: "Pennyseam",
  mark: "PS",
  envPrefix: "PENNYSEAM",
  cookieName: "__Host-pennyseam_session",
  storageScopeKey: "pennyseam.scope",
  summarySchema: "pennyseam.dev-spend-summary.v1",
  defaultDbFilename: "pennyseam.sqlite",
} as const;

/** Starts every refusal of an import, in the API and in the page. */
export const NOTHING_IMPORTED = "Nothing from this file was imported.";
