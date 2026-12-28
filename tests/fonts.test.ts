import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildWebAssets } from "../src/server/assets.ts";
import { registerThemeFonts, THEME_FONTS } from "../src/web/fonts.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const FONT_FILES = [
  {
    family: "GT C Sans",
    relPath: "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
    licensePath: "node_modules/@fontsource-variable/inter/LICENSE",
  },
  {
    family: "GT C Mono",
    relPath:
      "node_modules/@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2",
    licensePath: "node_modules/@fontsource-variable/geist-mono/LICENSE",
  },
] as const;

const EXPECTED_UNICODE_RANGE =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";

function sha256Hex(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

describe("self-hosted theme fonts", () => {
  test("both npm font .woff2 files and their licence texts exist, with no vendored fonts in src/web/fonts", () => {
    expect(existsSync(join(REPO_ROOT, "src/web/fonts"))).toBe(false);
    for (const entry of FONT_FILES) {
      const absPath = join(REPO_ROOT, entry.relPath);
      expect(existsSync(absPath)).toBe(true);
      const bytes = readFileSync(absPath);
      expect(bytes.byteLength).toBeGreaterThan(1000);
      // WOFF2 signature: "wOF2"
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("wOF2");
      expect(existsSync(join(REPO_ROOT, entry.licensePath))).toBe(true);
    }
  });

  test("THEME_FONTS describes GT C Sans and GT C Mono with exact descriptors", () => {
    expect(THEME_FONTS.map((f) => f.family)).toEqual(["GT C Sans", "GT C Mono"]);
    for (const spec of THEME_FONTS) {
      expect(spec.sourceUrl.endsWith(".woff2")).toBe(true);
      expect(spec.sourceUrl).not.toMatch(/^https?:|^data:/);
      expect(spec.descriptors).toEqual({
        style: "normal",
        weight: "100 900",
        display: "swap",
        unicodeRange: EXPECTED_UNICODE_RANGE,
      });
    }
  });

  test("registerThemeFonts is a safe no-op without a DOM", () => {
    expect(() => registerThemeFonts()).not.toThrow();
  });

  test("built JS binds Inter digest asset to GT C Sans and Geist Mono digest asset to GT C Mono", async () => {
    const digestByFamily = new Map<string, string>(
      FONT_FILES.map((entry) => [
        sha256Hex(readFileSync(join(REPO_ROOT, entry.relPath))),
        entry.family,
      ]),
    );
    const assets = await buildWebAssets({ production: true });

    const expectedPathByFamily = new Map<string, string>();
    for (const [assetPath, asset] of assets) {
      if (!assetPath.endsWith(".woff2")) continue;
      const family = digestByFamily.get(sha256Hex(asset.body));
      expect(family).toBeDefined();
      if (family) expectedPathByFamily.set(family, `.${assetPath}`);
    }
    expect(expectedPathByFamily.size).toBe(2);

    const decoder = new TextDecoder();
    const allJs = [...assets.entries()]
      .filter(([path]) => path.endsWith(".js"))
      .map(([, a]) => decoder.decode(a.body))
      .join("\n");

    const woff2Vars = new Map<string, string>();
    for (const m of allJs.matchAll(
      /\b(?:var|let|const)\s+([A-Za-z0-9_$]+)\s*=\s*"(\.\/[^"]+\.woff2)"/g,
    )) {
      if (m[1] && m[2]) woff2Vars.set(m[1], m[2]);
    }

    const registeredByFamily = new Map<string, string>();
    for (const m of allJs.matchAll(
      /family\s*:\s*"(GT C (?:Sans|Mono))"\s*,\s*sourceUrl\s*:\s*(?:"(\.\/[^"]+\.woff2)"|([A-Za-z0-9_$]+))/g,
    )) {
      const family = m[1];
      const literalUrl = m[2];
      const varName = m[3];
      const resolvedUrl = literalUrl ?? (varName ? woff2Vars.get(varName) : undefined);
      if (family && resolvedUrl) registeredByFamily.set(family, resolvedUrl);
    }

    expect(registeredByFamily.get("GT C Sans")).toBe(expectedPathByFamily.get("GT C Sans") ?? "");
    expect(registeredByFamily.get("GT C Mono")).toBe(expectedPathByFamily.get("GT C Mono") ?? "");
    expect(registeredByFamily.get("GT C Sans")).not.toBe(registeredByFamily.get("GT C Mono"));
  });

  test('built HTML font preloads carry rel="preload", as="font", type="font/woff2", and crossorigin', async () => {
    const assets = await buildWebAssets({ production: true });
    const htmlAsset = assets.get("/");
    expect(htmlAsset).toBeDefined();
    const html = htmlAsset ? new TextDecoder().decode(htmlAsset.body) : "";

    const woff2Links = [...html.matchAll(/<link\b[^>]*\.woff2[^>]*>/gi)].map((m) => m[0]);
    expect(woff2Links.length).toBe(2);

    const seenHrefs = new Set<string>();
    for (const tag of woff2Links) {
      expect(tag).toMatch(/\brel="preload"/i);
      expect(tag).toMatch(/\bas="font"/i);
      expect(tag).toMatch(/\btype="font\/woff2"/i);
      expect(tag).toMatch(/\bcrossorigin(?:\s*=\s*"(?:anonymous)?")?(?=[\s/>])/i);
      const href = /\bhref="([^"]+)"/i.exec(tag)?.[1];
      expect(href).toBeDefined();
      if (href) seenHrefs.add(href);
    }
    expect(seenHrefs.size).toBe(2);
  });
});
