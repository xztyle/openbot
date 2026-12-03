import { useCSSVariable } from "uniwind";

/**
 * The colors of the sign-in controls. The active Atelier workspace accent marks the primary action
 * and input focus ring, defaulting to Atelier Craft terracotta (`#b4441f`) with crisp contrast text.
 */
export function useSignInColors() {
  const surface = useCSSVariable("--openbot-bg-control-active");
  const brand = useCSSVariable("--openbot-accent");
  const onBrand = useCSSVariable("--openbot-text-on-accent");
  const text = useCSSVariable("--openbot-text-primary");
  const muted = useCSSVariable("--openbot-text-muted");
  const danger = useCSSVariable("--openbot-danger");
  const success = useCSSVariable("--openbot-success");
  const radius = useCSSVariable("--openbot-radius-lg");
  return {
    surface: String(surface ?? "#efe8da"),
    brand: String(brand ?? "#b4441f"),
    onBrand: String(onBrand ?? "#ffffff"),
    text: String(text ?? "#1f1a15"),
    muted: String(muted ?? "#6a5e50"),
    danger: String(danger ?? "#b3261e"),
    success: String(success ?? "#2f7a47"),
    radius: Number.parseFloat(String(radius ?? "12")),
  };
}

export type SignInColors = ReturnType<typeof useSignInColors>;

/** The height of every sign-in control, so a button and the field that replaces it match. */
export const SIGN_IN_CONTROL_HEIGHT = 52;
