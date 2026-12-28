import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { createApp } from "../src/server/app.ts";
import { buildWebAssets } from "../src/server/assets.ts";
import { openDatabase } from "../src/server/db/schema.ts";
import { fixedClock } from "../src/server/domain/context.ts";
import { SessionStore } from "../src/server/security.ts";
import { DEFAULT_PROJECT_COLOR } from "../src/web/pages/Settings.tsx";

const REPO_ROOT = resolve(import.meta.dir, "..");
const WEB_ROOT = join(REPO_ROOT, "src", "web");
const THEME_CSS = join(WEB_ROOT, "theme", "instrument.css");
const FONT_FILES = [
  {
    family: "GT C Sans",
    relPath: "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  },
  {
    family: "GT C Mono",
    relPath:
      "node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
  },
] as const;

const LOCAL_HOST = "127.0.0.1:4317";

const EXPECTED_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const CONTRACT_ROLES = [
  "bg",
  "surface",
  "surface-raised",
  "surface-sunken",
  "text",
  "text-muted",
  "text-faint",
  "border",
  "border-strong",
  "accent",
  "accent-hover",
  "accent-contrast",
  "link",
  "focus",
  "scrim",
  "danger",
  "warning",
  "success",
  "info",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  "font-sans",
  "font-mono",
] as const;

const POLARITY_DEPENDENT_ROLES = CONTRACT_ROLES.filter(
  (r) => r !== "font-sans" && r !== "font-mono",
);

const ALLOWED_FONT_STACK_VALUES = new Set([
  "var(--gt-font-sans)",
  "var(--gt-font-mono)",
  "var(--gt-font-display)",
  "var(--gt-font-label)",
  "var(--gt-kpi-font)",
  "inherit",
]);

// Complete CSS Color Module Level 4 named colours (excluding transparent and currentColor).
const CSS_NAMED_COLORS = new Set([
  "aliceblue",
  "antiquewhite",
  "aqua",
  "aquamarine",
  "azure",
  "beige",
  "bisque",
  "black",
  "blanchedalmond",
  "blue",
  "blueviolet",
  "brown",
  "burlywood",
  "cadetblue",
  "chartreuse",
  "chocolate",
  "coral",
  "cornflowerblue",
  "cornsilk",
  "crimson",
  "cyan",
  "darkblue",
  "darkcyan",
  "darkgoldenrod",
  "darkgray",
  "darkgreen",
  "darkgrey",
  "darkkhaki",
  "darkmagenta",
  "darkolivegreen",
  "darkorange",
  "darkorchid",
  "darkred",
  "darksalmon",
  "darkseagreen",
  "darkslateblue",
  "darkslategray",
  "darkslategrey",
  "darkturquoise",
  "darkviolet",
  "deeppink",
  "deepskyblue",
  "dimgray",
  "dimgrey",
  "dodgerblue",
  "firebrick",
  "floralwhite",
  "forestgreen",
  "fuchsia",
  "gainsboro",
  "ghostwhite",
  "gold",
  "goldenrod",
  "gray",
  "green",
  "greenyellow",
  "grey",
  "honeydew",
  "hotpink",
  "indianred",
  "indigo",
  "ivory",
  "khaki",
  "lavender",
  "lavenderblush",
  "lawngreen",
  "lemonchiffon",
  "lightblue",
  "lightcoral",
  "lightcyan",
  "lightgoldenrodyellow",
  "lightgray",
  "lightgreen",
  "lightgrey",
  "lightpink",
  "lightsalmon",
  "lightseagreen",
  "lightskyblue",
  "lightslategray",
  "lightslategrey",
  "lightsteelblue",
  "lightyellow",
  "lime",
  "limegreen",
  "linen",
  "magenta",
  "maroon",
  "mediumaquamarine",
  "mediumblue",
  "mediumorchid",
  "mediumpurple",
  "mediumseagreen",
  "mediumslateblue",
  "mediumspringgreen",
  "mediumturquoise",
  "mediumvioletred",
  "midnightblue",
  "mintcream",
  "mistyrose",
  "moccasin",
  "navajowhite",
  "navy",
  "oldlace",
  "olive",
  "olivedrab",
  "orange",
  "orangered",
  "orchid",
  "palegoldenrod",
  "palegreen",
  "paleturquoise",
  "palevioletred",
  "papayawhip",
  "peachpuff",
  "peru",
  "pink",
  "plum",
  "powderblue",
  "purple",
  "rebeccapurple",
  "red",
  "rosybrown",
  "royalblue",
  "saddlebrown",
  "salmon",
  "sandybrown",
  "seagreen",
  "seashell",
  "sienna",
  "silver",
  "skyblue",
  "slateblue",
  "slategray",
  "slategrey",
  "snow",
  "springgreen",
  "steelblue",
  "tan",
  "teal",
  "thistle",
  "tomato",
  "turquoise",
  "violet",
  "wheat",
  "white",
  "whitesmoke",
  "yellow",
  "yellowgreen",
]);

const CSS_SYSTEM_COLORS = new Set([
  // CSS Color Module Level 4 system colours (lowercase for case-insensitive matching)
  "accentcolor",
  "accentcolortext",
  "activetext",
  "buttonborder",
  "buttonface",
  "buttontext",
  "canvas",
  "canvastext",
  "field",
  "fieldtext",
  "graytext",
  "highlight",
  "highlighttext",
  "linktext",
  "mark",
  "marktext",
  "selecteditem",
  "selecteditemtext",
  "visitedtext",
  // Deprecated CSS2 system colours
  "activeborder",
  "activecaption",
  "appworkspace",
  "background",
  "buttonhighlight",
  "buttonshadow",
  "captiontext",
  "inactiveborder",
  "inactivecaption",
  "inactivecaptiontext",
  "infobackground",
  "infotext",
  "menu",
  "menutext",
  "scrollbar",
  "threeddarkshadow",
  "threedface",
  "threedhighlight",
  "threedlightshadow",
  "threedshadow",
  "window",
  "windowframe",
  "windowtext",
]);

// Properties whose values contain CSS property names, font names, or identifiers rather than colours.
const NON_COLOR_CSS_PROPERTIES = new Set([
  "animation",
  "animation-name",
  "content",
  "counter-increment",
  "counter-reset",
  "cursor",
  "font-family",
  "grid-area",
  "grid-column",
  "grid-row",
  "grid-template-areas",
  "list-style-type",
  "transition",
  "transition-property",
  "will-change",
]);

const TSX_COLOR_PROP_RE =
  /\b(color|background(?:Color|Image)?|border(?:(?:Top|Right|Bottom|Left|Block|Inline)(?:Start|End)?)?(?:Color)?|outline(?:Color)?|fill|stroke|boxShadow|textShadow|caretColor|accentColor|columnRuleColor|textDecorationColor)\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)\s*\})/g;

const HEX_COLOR_RE = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const DISALLOWED_COLOR_FN_RE =
  /(?<![A-Za-z0-9_-])(?:rgba?|hsla?|hwb|oklab|oklch|lab|lch|color)\s*\(/gi;
const MARK_ONLY_TOKEN_RE = /--gt-(?:series|cat|missing)(?:-[A-Za-z0-9_-]+)?\b/g;
const CSS_IDENT_TOKEN_RE = /(?<![A-Za-z0-9_-])[A-Za-z][A-Za-z0-9_-]*(?![A-Za-z0-9_-])/g;

function findLiteralColorTokensInValue(value: string): string[] {
  const hits: string[] = [];
  for (const m of value.matchAll(HEX_COLOR_RE)) hits.push(`literal hex ${m[0]}`);
  for (const m of value.matchAll(DISALLOWED_COLOR_FN_RE)) hits.push(`literal color fn ${m[0]}`);
  // Strip quoted strings, url(...), and custom property names (--gt-foo), while keeping
  // color-mix(...) arguments and var(--gt-foo, fallback) fallbacks visible.
  const sanitized = value
    .replace(/"[^"]*"|'[^']*'/g, " ")
    .replace(/url\([^)]*\)/gi, " ")
    .replace(/--[A-Za-z0-9_-]+/g, " ");
  for (const m of sanitized.matchAll(CSS_IDENT_TOKEN_RE)) {
    const token = m[0].toLowerCase();
    if (CSS_NAMED_COLORS.has(token)) hits.push(`named color ${m[0]}`);
    else if (CSS_SYSTEM_COLORS.has(token)) hits.push(`system color ${m[0]}`);
  }
  return hits;
}

interface FlatCssRule {
  selector: string;
  decls: { prop: string; val: string }[];
}

function collectAllCssRules(css: string): { rules: FlatCssRule[]; mediaHeaders: string[] } {
  const cleaned = stripCssComments(css);
  const rules: FlatCssRule[] = [];
  const mediaHeaders: string[] = [];

  function walk(text: string): void {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const header = text.slice(i, open).trim();
      let depth = 0;
      let j = open;
      for (; j < text.length; j++) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") {
          depth--;
          if (depth === 0) break;
        }
      }
      const body = text.slice(open + 1, j);
      i = j + 1;
      if (header.startsWith("@media")) {
        mediaHeaders.push(header);
        walk(body);
        continue;
      }
      if (header.startsWith("@")) continue;
      const decls: { prop: string; val: string }[] = [];
      for (const part of body.split(";")) {
        const colon = part.indexOf(":");
        if (colon < 0) continue;
        const prop = part.slice(0, colon).trim().toLowerCase();
        const val = part.slice(colon + 1).trim();
        if (prop) decls.push({ prop, val });
      }
      for (const sel of header.split(",")) {
        const selector = sel.trim();
        if (selector) rules.push({ selector, decls });
      }
    }
  }

  walk(cleaned);
  return { rules, mediaHeaders };
}

function findCssColorAndThemeViolations(css: string, rel: string): string[] {
  const violations: string[] = [];
  const { rules, mediaHeaders } = collectAllCssRules(css);

  for (const header of mediaHeaders) {
    if (/prefers-color-scheme\s*:/i.test(header)) {
      violations.push(`${rel}: local ${header} block outside instrument.css`);
    }
  }

  for (const rule of rules) {
    const setsDataTheme = /\[data-theme\b/i.test(rule.selector);
    const toneDecl = rule.decls.find((d) => d.prop === "--gt-tone");
    const toneIsMarkOnly = toneDecl ? MARK_ONLY_TOKEN_RE.test(toneDecl.val) : false;
    MARK_ONLY_TOKEN_RE.lastIndex = 0;

    for (const { prop, val } of rule.decls) {
      if (setsDataTheme) {
        if (
          prop === "color" ||
          prop.includes("background") ||
          prop.includes("border") ||
          prop.includes("fill") ||
          prop.includes("stroke") ||
          prop.startsWith("--gt-")
        ) {
          violations.push(`${rel}: local [data-theme] colour rule (${rule.selector} -> ${prop})`);
        }
      }

      if (!NON_COLOR_CSS_PROPERTIES.has(prop)) {
        for (const hit of findLiteralColorTokensInValue(val)) {
          violations.push(`${rel}: ${hit} in ${prop}`);
        }
      }

      if (prop === "color") {
        for (const m of val.matchAll(MARK_ONLY_TOKEN_RE)) {
          violations.push(`${rel}: mark-only token ${m[0]} used as text color`);
        }
        if (toneIsMarkOnly && /\bvar\(\s*--gt-tone\b/.test(val)) {
          violations.push(`${rel}: mark-only --gt-tone used as text color in ${rule.selector}`);
        }
      }

      if (
        prop === "fill" &&
        /(?:^|[\s>+~])(?:text|tspan)(?:$|[\s.#[:>+~])|\.axis-text\b/i.test(rule.selector)
      ) {
        for (const m of val.matchAll(MARK_ONLY_TOKEN_RE)) {
          violations.push(`${rel}: mark-only token ${m[0]} used as SVG text fill`);
        }
      }
    }
  }

  return violations;
}

function findTsxColorViolations(code: string, rel: string): string[] {
  const violations: string[] = [];
  let cleaned = stripTsComments(code);
  // Single explicit exemption: fixed light cat-1 default for newly created projects in Settings.tsx
  // (value itself is pinned to instrument.css :root --gt-cat-1 by its own test).
  if (rel === "src/web/pages/Settings.tsx") {
    cleaned = cleaned.replace(
      /export const DEFAULT_PROJECT_COLOR\s*=\s*"#[0-9a-fA-F]{6}"\s*;/,
      'export const DEFAULT_PROJECT_COLOR = "";',
    );
  }

  for (const m of cleaned.matchAll(HEX_COLOR_RE)) {
    violations.push(`${rel}: literal hex ${m[0]}`);
  }
  for (const m of cleaned.matchAll(DISALLOWED_COLOR_FN_RE)) {
    violations.push(`${rel}: literal color fn ${m[0]}`);
  }

  for (const m of cleaned.matchAll(TSX_COLOR_PROP_RE)) {
    const prop = m[1] ?? "";
    const val = m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6] ?? m[7] ?? "";
    const withoutInterp = val.replace(/\$\{[^}]*\}/g, " ");
    for (const hit of findLiteralColorTokensInValue(withoutInterp)) {
      if (hit.startsWith("literal hex") || hit.startsWith("literal color fn")) continue;
      violations.push(`${rel}: ${hit} in ${prop}`);
    }
    if (prop === "color") {
      for (const tok of val.matchAll(MARK_ONLY_TOKEN_RE)) {
        violations.push(`${rel}: mark-only token ${tok[0]} used as inline text color`);
      }
    }
  }

  // Catch SVG <text fill="var(--gt-series-1)"> or <tspan fill=...>
  for (const m of cleaned.matchAll(
    /<(?:text|tspan)\b[^>]*\bfill\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/g,
  )) {
    const val = m[1] ?? m[2] ?? m[3] ?? "";
    for (const tok of val.matchAll(MARK_ONLY_TOKEN_RE)) {
      violations.push(`${rel}: mark-only token ${tok[0]} used as SVG <text> fill`);
    }
  }

  return violations;
}

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) {
      results.push(...walkFiles(abs));
    } else {
      results.push(abs);
    }
  }
  return results.sort();
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripTsComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

interface ParsedRule {
  selector: string;
  order: number;
  decls: Map<string, string>;
}

/** Parses top-level style rules (excluding @-rules) in source order. */
function parseTopLevelRules(css: string): ParsedRule[] {
  const cleaned = stripCssComments(css);
  const rules: ParsedRule[] = [];
  let order = 0;
  let i = 0;
  while (i < cleaned.length) {
    const open = cleaned.indexOf("{", i);
    if (open < 0) break;
    const rawHeader = cleaned.slice(i, open).trim();
    let depth = 0;
    let j = open;
    for (; j < cleaned.length; j++) {
      if (cleaned[j] === "{") depth++;
      else if (cleaned[j] === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    const body = cleaned.slice(open + 1, j);
    i = j + 1;
    if (rawHeader.startsWith("@")) continue;
    const decls = new Map<string, string>();
    for (const part of body.split(";")) {
      const colon = part.indexOf(":");
      if (colon < 0) continue;
      const prop = part.slice(0, colon).trim().toLowerCase();
      const val = part.slice(colon + 1).trim();
      if (prop) decls.set(prop, val);
    }
    for (const sel of rawHeader.split(",")) {
      const selector = sel.trim();
      if (selector) rules.push({ selector, order: order++, decls });
    }
  }
  return rules;
}

/** Calculates CSS selector specificity [ids, classes/attrs/pseudo-classes, types/pseudo-elements]. */
function selectorSpecificity(selector: string): [number, number, number] {
  const withoutArgs = selector.replace(/:(?:not|is|where)\(([^)]*)\)/g, (full, inner: string) => {
    if (full.startsWith(":where(")) return "";
    return inner;
  });
  const withoutPseudoEls = withoutArgs.replace(/::[a-z-]+/gi, " __el__");
  const ids = (withoutPseudoEls.match(/#[A-Za-z_-][A-Za-z0-9_-]*/g) ?? []).length;
  const classes = (withoutPseudoEls.match(/\.[A-Za-z_-][A-Za-z0-9_-]*/g) ?? []).length;
  const attrs = (withoutPseudoEls.match(/\[[^\]]+\]/g) ?? []).length;
  const pseudoClasses = (withoutPseudoEls.match(/:[a-z-]+(?:\([^)]*\))?/gi) ?? []).length;
  const stripped = withoutPseudoEls
    .replace(/#[A-Za-z_-][A-Za-z0-9_-]*/g, " ")
    .replace(/\.[A-Za-z_-][A-Za-z0-9_-]*/g, " ")
    .replace(/\[[^\]]+\]/g, " ")
    .replace(/:[a-z-]+(?:\([^)]*\))?/gi, " ");
  const types = (stripped.match(/\b[a-z][a-z0-9_-]*\b/gi) ?? []).length;
  return [ids, classes + attrs + pseudoClasses, types];
}

function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

/** Extracts the brace-delimited body immediately following a matched prefix. */
function extractBlockBody(css: string, openBraceIndex: number): string {
  let depth = 0;
  for (let i = openBraceIndex; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return css.slice(openBraceIndex + 1, i);
    }
  }
  throw new Error("Unbalanced braces in CSS");
}

describe("production build serving and theme integrity", () => {
  const builtPromise = buildWebAssets({ production: true });

  test("asset map serves both self-hosted fonts with exact sizes, digests, and FontFace wiring", async () => {
    const assets = await builtPromise;

    const woff2Entries = [...assets.entries()].filter(([path]) => path.endsWith(".woff2"));
    expect(woff2Entries.length).toBe(2);

    const expectedByDigest = new Map(
      FONT_FILES.map((entry) => {
        const bytes = readFileSync(join(REPO_ROOT, entry.relPath));
        return [sha256Hex(bytes), { family: entry.family, bytes: bytes.byteLength }];
      }),
    );
    const seenPaths: string[] = [];
    for (const [path, asset] of woff2Entries) {
      expect(asset.type).toBe("font/woff2");
      const digest = sha256Hex(asset.body);
      const expected = expectedByDigest.get(digest);
      expect(expected).toBeDefined();
      expect(asset.body.byteLength).toBe(expected?.bytes ?? -1);
      seenPaths.push(path);
    }

    const jsEntries = [...assets.entries()].filter(([path]) => path.endsWith(".js"));
    const cssEntries = [...assets.entries()].filter(([path]) => path.endsWith(".css"));
    const htmlAsset = assets.get("/");
    expect(jsEntries.length).toBeGreaterThan(0);
    expect(cssEntries.length).toBeGreaterThan(0);
    expect(htmlAsset).toBeDefined();

    const decoder = new TextDecoder();
    const html = htmlAsset ? decoder.decode(htmlAsset.body) : "";
    const allJs = jsEntries.map(([, a]) => decoder.decode(a.body)).join("\n");
    const allCss = cssEntries.map(([, a]) => decoder.decode(a.body)).join("\n");

    // Built JS registers both exact family names and references both exact asset paths.
    expect(allJs).toContain("GT C Sans");
    expect(allJs).toContain("GT C Mono");
    for (const assetPath of seenPaths) {
      const relativePath = `.${assetPath}`;
      expect(allJs).toContain(relativePath);
    }

    // Preload hrefs in built HTML match the built JS paths byte-for-byte.
    const preloadHrefs = [
      ...html.matchAll(/<link\b[^>]*\brel="preload"[^>]*\bas="font"[^>]*>/g),
    ].map((m) => /\bhref="([^"]+)"/.exec(m[0])?.[1] ?? "");
    expect(preloadHrefs.length).toBe(2);
    const jsWoff2Paths = [
      ...new Set([...allJs.matchAll(/\.\/[A-Za-z0-9._-]+\.woff2/g)].map((m) => m[0])),
    ];
    expect([...preloadHrefs].sort()).toEqual([...jsWoff2Paths].sort());
    for (const href of preloadHrefs) {
      expect(assets.has(href.replace(/^\./, ""))).toBe(true);
    }

    // No data URLs for fonts and no CSS @font-face in built assets.
    expect(allCss).not.toMatch(/data:(?:application\/)?font/i);
    expect(allJs).not.toMatch(/data:(?:application\/)?font/i);
    expect(allCss).not.toContain("@font-face");

    // No external http(s) font or stylesheet URLs in any built output.
    expect(allCss).not.toMatch(/https?:/i);
    for (const output of [html, allCss, allJs]) {
      expect(output).not.toMatch(/https?:\/\/[^\s"'`)<>]+\.(?:woff2?|ttf|otf|eot|css)\b/i);
    }
  });

  test("built CSS keeps all three theme states and all 24 contract roles", async () => {
    const assets = await builtPromise;
    const decoder = new TextDecoder();
    const allCss = [...assets.entries()]
      .filter(([path]) => path.endsWith(".css"))
      .map(([, a]) => decoder.decode(a.body))
      .join("\n");

    const rootMatch = /(?:^|[}])\s*:root\s*\{/.exec(allCss);
    expect(rootMatch).not.toBeNull();
    const rootOpen = (rootMatch?.index ?? 0) + (rootMatch?.[0].length ?? 1) - 1;
    const rootBlock = extractBlockBody(allCss, rootOpen);

    const mediaMatch = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{/.exec(allCss);
    expect(mediaMatch).not.toBeNull();
    const mediaOpen = (mediaMatch?.index ?? 0) + (mediaMatch?.[0].length ?? 1) - 1;
    const mediaBlock = extractBlockBody(allCss, mediaOpen);
    const mediaInnerMatch = /:root:not\(\[data-theme=["']?light["']?\]\)\s*\{/.exec(mediaBlock);
    expect(mediaInnerMatch).not.toBeNull();
    const mediaInnerOpen = (mediaInnerMatch?.index ?? 0) + (mediaInnerMatch?.[0].length ?? 1) - 1;
    const mediaDarkBlock = extractBlockBody(mediaBlock, mediaInnerOpen);

    const attrMatch = /:root\[data-theme=["']?dark["']?\]\s*\{/.exec(allCss);
    expect(attrMatch).not.toBeNull();
    const attrOpen = (attrMatch?.index ?? 0) + (attrMatch?.[0].length ?? 1) - 1;
    const attrDarkBlock = extractBlockBody(allCss, attrOpen);

    for (const role of CONTRACT_ROLES) {
      expect(rootBlock).toContain(`--gt-${role}:`);
    }
    for (const role of POLARITY_DEPENDENT_ROLES) {
      expect(mediaDarkBlock).toContain(`--gt-${role}:`);
      expect(attrDarkBlock).toContain(`--gt-${role}:`);
    }
  });

  test("in-memory app serves fonts with font/woff2, nosniff, matching Cache-Control, and unchanged CSP", async () => {
    const assets = await builtPromise;
    const app = createApp({
      ctx: { db: openDatabase(":memory:"), now: fixedClock("2026-12-18T12:00:00Z") },
      sessions: new SessionStore(),
      assets,
      port: () => 4317,
    });

    const get = (path: string, extra: Record<string, string> = {}): Promise<Response> =>
      app.fetch(
        new Request(`http://127.0.0.1:4317${path}`, {
          headers: { host: LOCAL_HOST, ...extra },
        }),
      );

    const page = await get("/", { "sec-fetch-dest": "document" });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toBe(EXPECTED_CSP);

    const jsPath = [...assets.keys()].find((k) => k.endsWith(".js"));
    const cssPath = [...assets.keys()].find((k) => k.endsWith(".css"));
    const fontPaths = [...assets.keys()].filter((k) => k.endsWith(".woff2"));
    expect(jsPath).toBeDefined();
    expect(cssPath).toBeDefined();
    expect(fontPaths.length).toBe(2);

    const jsRes = await get(jsPath ?? "/missing.js");
    const cssRes = await get(cssPath ?? "/missing.css");
    expect(jsRes.status).toBe(200);
    expect(cssRes.status).toBe(200);
    const expectedCache = jsRes.headers.get("cache-control");
    expect(expectedCache).toBe("public, max-age=31536000, immutable");
    expect(cssRes.headers.get("cache-control")).toBe(expectedCache);

    for (const fontPath of fontPaths) {
      const asset = assets.get(fontPath);
      expect(asset).toBeDefined();
      const res = await get(fontPath);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("font/woff2");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe(expectedCache);
      expect(res.headers.get("content-security-policy")).toBe(EXPECTED_CSP);
      const body = new Uint8Array(await res.arrayBuffer());
      expect(body.byteLength).toBe(asset?.body.byteLength ?? -1);
    }
  });
});

describe("src/web token, colour, and font source guards", () => {
  const themeCss = readFileSync(THEME_CSS, "utf8");
  const declaredGtTokens = new Set<string>();
  for (const m of themeCss.matchAll(/(--gt-[A-Za-z0-9_-]+)\s*:/g)) {
    if (m[1]) declaredGtTokens.add(m[1]);
  }
  declaredGtTokens.add("--gt-tone");

  const webFiles = walkFiles(WEB_ROOT).filter((abs) => {
    if (abs === THEME_CSS) return false;
    const ext = extname(abs);
    return ext === ".css" || ext === ".ts" || ext === ".tsx" || ext === ".html";
  });

  test("no custom property outside instrument.css is declared or referenced without --gt- prefix", () => {
    const violations: string[] = [];
    for (const abs of webFiles) {
      const rel = relative(REPO_ROOT, abs);
      const raw = readFileSync(abs, "utf8");
      const ext = extname(abs);
      if (ext === ".css") {
        const cleaned = stripCssComments(raw);
        for (const m of cleaned.matchAll(
          /(?:var\(\s*|[{;\s])(--[A-Za-z0-9_-]+)(?:\s*:|\s*[,)])/g,
        )) {
          const name = m[1];
          if (name && !name.startsWith("--gt-")) violations.push(`${rel}: ${name}`);
        }
      } else if (ext === ".ts" || ext === ".tsx") {
        const cleaned = stripTsComments(raw);
        for (const m of cleaned.matchAll(/["'`](--[A-Za-z][A-Za-z0-9_-]*)["'`]/g)) {
          const name = m[1];
          if (name && !name.startsWith("--gt-")) violations.push(`${rel}: ${name}`);
        }
        for (const m of cleaned.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
          const name = m[1];
          if (name && !name.startsWith("--gt-")) violations.push(`${rel}: var(${name})`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  test("every --gt-* token referenced in src/web is declared by instrument.css", () => {
    const unknown: string[] = [];
    for (const abs of webFiles) {
      const rel = relative(REPO_ROOT, abs);
      const raw = readFileSync(abs, "utf8");
      const cleaned = extname(abs) === ".css" ? stripCssComments(raw) : stripTsComments(raw);
      for (const m of cleaned.matchAll(/--gt-[A-Za-z0-9_-]+/g)) {
        const name = m[0];
        if (!declaredGtTokens.has(name)) unknown.push(`${rel}: ${name}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  test("no literal colour, system colour, mark-as-text, or local theme override appears outside instrument.css", () => {
    const violations: string[] = [];
    for (const abs of webFiles) {
      const ext = extname(abs);
      if (ext !== ".css" && ext !== ".ts" && ext !== ".tsx") continue;
      const rel = relative(REPO_ROOT, abs);
      const raw = readFileSync(abs, "utf8");
      if (ext === ".css") {
        violations.push(...findCssColorAndThemeViolations(raw, rel));
      } else {
        violations.push(...findTsxColorViolations(raw, rel));
      }
    }
    expect(violations).toEqual([]);
  });

  test("source guards catch every closed gap and allow valid tokens and keywords", () => {
    // Named colour inside color-mix(), var() fallback, and shorthands
    expect(
      findCssColorAndThemeViolations(
        ".a { background: color-mix(in srgb, red 14%, var(--gt-surface)); }",
        "probe.css",
      ),
    ).toEqual(["probe.css: named color red in background"]);
    expect(
      findCssColorAndThemeViolations(".a { background: var(--gt-surface, white); }", "probe.css"),
    ).toEqual(["probe.css: named color white in background"]);
    expect(
      findCssColorAndThemeViolations(
        ".a { text-shadow: 0 1px 2px black; border-inline-start: 2px solid orange; }",
        "probe.css",
      ),
    ).toEqual([
      "probe.css: named color black in text-shadow",
      "probe.css: named color orange in border-inline-start",
    ]);

    // Disallowed colour functions (only color-mix is allowed)
    expect(
      findCssColorAndThemeViolations(
        ".a { color: color(srgb 1 0 0); background: oklch(0.6 0.1 200); border-color: hwb(120 10% 20%); outline-color: lab(50% 20 -30); fill: lch(50% 40 120); stroke: oklab(0.5 0.1 -0.1); }",
        "probe.css",
      ).length,
    ).toBe(6);

    // CSS system colours (case-insensitive)
    expect(
      findCssColorAndThemeViolations(
        ".a { background: Canvas; color: canvastext; border-color: ButtonFace; outline-color: LinkText; }",
        "probe.css",
      ).length,
    ).toBe(4);

    // Mark-only tokens used as text colour or SVG <text> fill
    expect(
      findCssColorAndThemeViolations(
        ".a { color: var(--gt-series-2); } .b { --gt-tone: var(--gt-cat-1); color: var(--gt-tone); } svg text { fill: var(--gt-series-1); } .d { color: var(--gt-missing); }",
        "probe.css",
      ).length,
    ).toBe(4);
    expect(
      findTsxColorViolations(
        '<text fill="var(--gt-series-1)">hi</text><span style={{ color: "var(--gt-cat-2)" }} />',
        "probe.tsx",
      ).length,
    ).toBe(2);

    // Local prefers-color-scheme or [data-theme] colour rules outside instrument.css
    expect(
      findCssColorAndThemeViolations(
        "@media (prefers-color-scheme: dark) { .a { color: var(--gt-text); } }",
        "probe.css",
      ).length,
    ).toBe(1);
    expect(
      findCssColorAndThemeViolations(
        ':root[data-theme="dark"] .a { color: var(--gt-text); }',
        "probe.css",
      ).length,
    ).toBe(1);

    // Inline TSX colour string literals across colour-bearing properties
    expect(
      findTsxColorViolations(
        `<div style={{ color: "red", backgroundColor: "Canvas", borderTopColor: "navy", boxShadow: "0 1px 2px black", textDecorationColor: "teal", accentColor: "purple", caretColor: "gold", columnRuleColor: "silver", textShadow: "0 1px white", outlineColor: "green" }} />`,
        "probe.tsx",
      ).length,
    ).toBe(10);

    // Safe values, class names, comments, URLs, and var(--gt-*) names are never flagged
    expect(
      findCssColorAndThemeViolations(
        `/* red Canvas #fff */ .red-card { background: color-mix(in srgb, var(--gt-accent) var(--gt-tint), var(--gt-surface)); color: currentColor; border-color: transparent; outline: none; fill: inherit; stroke: unset; caret-color: initial; background-image: url("./red-bg.png"); transition: background var(--gt-duration-fast) var(--gt-ease); }`,
        "safe.css",
      ),
    ).toEqual([]);
  });

  test("no non-theme font-family, no CSS @font-face, and no stray .woff2 references", () => {
    const violations: string[] = [];
    for (const abs of webFiles) {
      const rel = relative(REPO_ROOT, abs);
      const ext = extname(abs);
      const raw = readFileSync(abs, "utf8");
      const cleaned = ext === ".css" ? stripCssComments(raw) : stripTsComments(raw);

      if (ext === ".css") {
        if (cleaned.includes("@font-face")) {
          violations.push(`${rel}: forbidden @font-face in CSS`);
        }
        for (const m of cleaned.matchAll(/\bfont-family\s*:\s*([^;{}]+)/gi)) {
          const val = m[1]?.trim() ?? "";
          if (!ALLOWED_FONT_STACK_VALUES.has(val)) {
            violations.push(`${rel}: disallowed font-family: ${val}`);
          }
        }
        for (const m of cleaned.matchAll(/(?:^|[;{\s])font\s*:\s*([^;{}]+)/gim)) {
          const val = m[1]?.trim() ?? "";
          if (val !== "inherit" && !ALLOWED_FONT_STACK_VALUES.has(val)) {
            violations.push(`${rel}: disallowed font shorthand: ${val}`);
          }
        }
      } else if (ext === ".ts" || ext === ".tsx") {
        if (/\bfontFamily\b/.test(cleaned)) {
          violations.push(`${rel}: inline fontFamily in TSX`);
        }
      }

      if (
        cleaned.includes(".woff2") &&
        rel !== "src/web/fonts.ts" &&
        rel !== "src/web/assets.d.ts" &&
        rel !== "src/web/index.html" &&
        rel !== "src/web/static.html"
      ) {
        violations.push(`${rel}: unexpected .woff2 reference`);
      }
    }
    expect(violations).toEqual([]);
  });

  test("disabled button styling overrides colour and background for every .btn.<variant> rule", () => {
    const css = readFileSync(join(WEB_ROOT, "styles.css"), "utf8");
    const rules = parseTopLevelRules(css);
    const visualProps = ["color", "background", "background-color", "border-color"];

    const variantRules = rules.filter(
      (r) => /^\.btn\.[a-z-]+$/i.test(r.selector) && visualProps.some((p) => r.decls.has(p)),
    );
    expect(variantRules.length).toBeGreaterThanOrEqual(3);

    const disabledRules = rules.filter((r) => /^\.btn(?:\.[a-z-]+)*:disabled$/i.test(r.selector));
    expect(disabledRules.length).toBeGreaterThan(0);

    const uncovered: string[] = [];
    for (const variant of variantRules) {
      const variantSpec = selectorSpecificity(variant.selector);
      const variantClasses = new Set(variant.selector.match(/\.[a-z-]+/gi) ?? []);
      for (const prop of visualProps) {
        if (!variant.decls.has(prop)) continue;
        const overridden = disabledRules.some((dis) => {
          if (!dis.decls.has(prop)) return false;
          // Disabled rule must apply to this variant (every class on dis must be in variantClasses).
          const disClasses = dis.selector.match(/\.[a-z-]+/gi) ?? [];
          if (!disClasses.every((c) => variantClasses.has(c))) return false;
          const cmp = compareSpecificity(selectorSpecificity(dis.selector), variantSpec);
          return cmp > 0 || (cmp === 0 && dis.order > variant.order);
        });
        if (!overridden) {
          uncovered.push(`${variant.selector} (${prop}) is not overridden by a :disabled rule`);
        }
      }
    }
    expect(uncovered).toEqual([]);
  });

  test(".badge keeps text-transform: capitalize for scope and overhead copy", () => {
    const css = readFileSync(join(WEB_ROOT, "styles.css"), "utf8");
    const badgeRule = parseTopLevelRules(css).find((r) => r.selector === ".badge");
    expect(badgeRule?.decls.get("text-transform")).toBe("capitalize");
  });

  test("generic .money does not force right alignment (drawer hero stays left; KPI and table cells align right)", () => {
    const css = readFileSync(join(WEB_ROOT, "styles.css"), "utf8");
    const rules = parseTopLevelRules(css);
    const moneyRule = rules.find((r) => r.selector === ".money");
    const statValueRule = rules.find((r) => r.selector === ".stat-value");
    const tableNumRule = rules.find((r) => r.selector === ".data-table .num");

    expect(moneyRule?.decls.get("font-variant-numeric")).toBe("tabular-nums");
    expect(moneyRule?.decls.has("text-align")).toBe(false);
    expect(statValueRule?.decls.get("text-align")).toBe("right");
    expect(tableNumRule?.decls.get("text-align")).toBe("right");
  });

  test("new-project default colour is fixed to light instrument.css --gt-cat-1 and ignores viewer theme", () => {
    const lightRootMatch = /(?:^|\n):root\s*\{/.exec(themeCss);
    expect(lightRootMatch).not.toBeNull();
    const openIdx = (lightRootMatch?.index ?? 0) + (lightRootMatch?.[0].length ?? 1) - 1;
    const lightRootBody = extractBlockBody(themeCss, openIdx);
    const cat1Light = /--gt-cat-1:\s*(#[0-9a-fA-F]{6})\s*;/.exec(lightRootBody)?.[1];
    expect(cat1Light).toBe("#3263c3");

    const settingsSrc = readFileSync(join(WEB_ROOT, "pages", "Settings.tsx"), "utf8");
    expect(settingsSrc).not.toContain("getComputedStyle");
    expect(DEFAULT_PROJECT_COLOR).toBe(cat1Light ?? "");
  });
});
