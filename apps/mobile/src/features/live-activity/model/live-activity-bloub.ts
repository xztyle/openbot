import { BotEngine } from "@norbert_bodziony/bloub";
import { type AvatarMood, avatarMoodPresentation } from "@openbot/brand/bloub-avatar-motion";
import type { AvatarHue } from "@openbot/contracts/ipc";
import { ImageFormat, Skia } from "@shopify/react-native-skia";
import { bloubActivityGeometry, getBloubAvatarColor } from "@/features/agents/model/bloub-activity";

const AVATAR_PAPER = "#f9f9f9";
/** The bloub view box is 316 units wide, centered on the origin. */
const VIEW_BOX = 316;

/**
 * Draws the agent bloub, with the face of `mood`, as a PNG data URL. The widget extension cannot
 * run the app's SVG views, so the app draws the picture once and the activity shows the file.
 */
export function renderBloubAvatar(seed: string, hue: AvatarHue | null, mood: AvatarMood, size: number): string | null {
  const surface = Skia.Surface.Make(size, size);
  if (!surface) return null;
  const paint = Skia.Paint();
  let body: ReturnType<typeof Skia.Path.MakeFromSVGString> = null;
  let snapshot: ReturnType<typeof surface.makeImageSnapshot> | null = null;
  try {
    const geometry = bloubActivityGeometry(seed, mood);
    const frame = new BotEngine(100, avatarMoodPresentation(mood).state, geometry.radii, geometry.expression).sample(0);
    const color = getBloubAvatarColor(seed, hue);
    const canvas = surface.getCanvas();
    canvas.scale(size / VIEW_BOX, size / VIEW_BOX);
    canvas.translate(VIEW_BOX / 2, VIEW_BOX / 2);
    paint.setAntiAlias(true);
    const setFill = (hex: string, alpha: number) => {
      paint.setColor(Skia.Color(hex));
      paint.setAlphaf(alpha);
    };
    body = Skia.Path.MakeFromSVGString(frame.bodyPath);
    if (body) {
      setFill(color, frame.bodyAlpha);
      canvas.drawPath(body, paint);
    }
    for (const eye of frame.eyes) {
      const path = Skia.Path.MakeFromSVGString(eye.d);
      if (!path) continue;
      const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = eye.matrix.slice(7, -1).split(",").map(Number);
      const matrix = Skia.Matrix([a, c, e, b, d, f, 0, 0, 1]);
      try {
        // Skia 2.14 paths are immutable, so the canvas applies the eye transform.
        canvas.save();
        canvas.concat(matrix);
        setFill(AVATAR_PAPER, eye.alpha);
        canvas.drawPath(path, paint);
        canvas.restore();
      } finally {
        matrix.dispose();
        path.dispose();
      }
    }
    for (const dot of frame.dots) {
      setFill(color, dot.opacity);
      canvas.drawCircle(dot.x, dot.y, dot.r, paint);
    }
    surface.flush();
    snapshot = surface.makeImageSnapshot();
    return `data:image/png;base64,${snapshot.encodeToBase64(ImageFormat.PNG)}`;
  } finally {
    snapshot?.dispose();
    body?.dispose();
    paint.dispose();
    surface.dispose();
  }
}
