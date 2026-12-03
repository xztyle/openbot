import type { Brand } from "./faces/agent-hue";

export interface AtelierSymbolColors {
  ink: string;
  accent: string;
  paper: string;
}

/** Default Atelier symbol colors for each workspace theme and color mode. */
export const ATELIER_SYMBOL_PALETTE: Readonly<
  Record<Brand, { light: AtelierSymbolColors; dark: AtelierSymbolColors }>
> = {
  craft: {
    light: { ink: "#1f1a15", accent: "#b4441f", paper: "#f6f1e7" },
    dark: { ink: "#f3ece1", accent: "#ec8358", paper: "#171411" },
  },
  modern: {
    light: { ink: "#0b0b0c", accent: "#2e3bff", paper: "#fafaf9" },
    dark: { ink: "#f4f4f5", accent: "#8a93ff", paper: "#0b0b0c" },
  },
  riso: {
    light: { ink: "#1d2a6b", accent: "#d81b74", paper: "#f3efe6" },
    dark: { ink: "#f3efe6", accent: "#ff5aae", paper: "#121428" },
  },
};

export const ATELIER_SYMBOL_VIEWBOX = "0 0 64 64";

/**
 * Pure SVG string for the Atelier symbol of a workspace theme, matching `AtelierSymbol.tsx`:
 * compass A (Craft Studio), arched door (Modern Atelier), or A with registration dot (Riso Press).
 * Zero DOM dependencies, so mobile (`react-native-svg` / Skia) and web share the exact mark.
 */
export function atelierSymbolSvg(theme: Brand, colors: AtelierSymbolColors): string {
  const { ink, accent, paper } = colors;
  if (theme === "modern") {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ATELIER_SYMBOL_VIEWBOX}">` +
      `<path fill="${ink}" d="M9 58V31a23 23 0 0 1 46 0v27H41V40.5a9 9 0 0 0-18 0V58Z"/>` +
      `<path fill="${accent}" d="M23 58V40.5a9 9 0 0 1 18 0V58Z"/>` +
      `</svg>`
    );
  }
  if (theme === "riso") {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ATELIER_SYMBOL_VIEWBOX}">` +
      `<g fill="none" stroke-linecap="round" stroke-linejoin="round">` +
      `<path stroke="${ink}" d="M15.5 55L32 10.5L48.5 55" stroke-width="7.4"/>` +
      `<circle fill="${accent}" cx="33.6" cy="40.4" r="8.2"/>` +
      `<path stroke="${paper}" d="M33.6 29.6v21.6M22.8 40.4h21.6" stroke-width="1.5"/>` +
      `<circle stroke="${paper}" cx="33.6" cy="40.4" r="4.4" stroke-width="1.5"/>` +
      `</g></svg>`
    );
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ATELIER_SYMBOL_VIEWBOX}">` +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">` +
    `<circle stroke="${ink}" cx="32" cy="12.5" r="5.6" stroke-width="5"/>` +
    `<path stroke="${ink}" d="M28.8 18L15.5 55.5M35.2 18L48.5 55.5" stroke-width="6.6"/>` +
    `<path stroke="${accent}" d="M19.4 41.2Q32 49.6 44.6 41.2" stroke-width="5.4"/>` +
    `</g></svg>`
  );
}
