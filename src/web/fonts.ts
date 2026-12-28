import geistMonoUrl from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2";
import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";

const LATIN_UNICODE_RANGE =
  "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";

export interface ThemeFontSpec {
  readonly family: string;
  readonly sourceUrl: string;
  readonly descriptors: {
    readonly style: "normal";
    readonly weight: "100 900";
    readonly display: "swap";
    readonly unicodeRange: string;
  };
}

export const THEME_FONTS: readonly ThemeFontSpec[] = [
  {
    family: "GT C Sans",
    sourceUrl: interUrl,
    descriptors: {
      style: "normal",
      weight: "100 900",
      display: "swap",
      unicodeRange: LATIN_UNICODE_RANGE,
    },
  },
  {
    family: "GT C Mono",
    sourceUrl: geistMonoUrl,
    descriptors: {
      style: "normal",
      weight: "100 900",
      display: "swap",
      unicodeRange: LATIN_UNICODE_RANGE,
    },
  },
];

/**
 * Registers the self-hosted variable fonts via the standard FontFace
 * API. Never blocks initial render and never throws; if loading fails, the
 * theme's system fallback stacks take over silently.
 */
export function registerThemeFonts(): void {
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) {
    return;
  }
  for (const spec of THEME_FONTS) {
    try {
      const face = new FontFace(spec.family, `url("${spec.sourceUrl}") format("woff2")`, {
        style: spec.descriptors.style,
        weight: spec.descriptors.weight,
        display: spec.descriptors.display,
        unicodeRange: spec.descriptors.unicodeRange,
      });
      document.fonts.add(face);
      void face.load().catch(() => undefined);
    } catch {
      // Fall back silently to the theme's system font stacks.
    }
  }
}
