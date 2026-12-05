import { useEffect, useSyncExternalStore } from "react";

const MERMAID_REMOTE_CONTENT_HINT = /img|image|icon|sprite|href|src|url|import|http|\/\/|\\|&#/iu;

function mermaidMayLoadRemoteContent(source: string): boolean {
  return MERMAID_REMOTE_CONTENT_HINT.test(source);
}

/** A diagram that the renderer drew: an SVG for the zoomable canvas and a PNG for the chat card. */
export type MermaidDiagram =
  | { status: "drawing" }
  | { status: "ready"; svgUrl: string; pngUrl: string | null; width: number; height: number }
  | { status: "failed" }
  | { status: "held" };

export interface MermaidJob {
  id: string;
  source: string;
  dark: boolean;
  open: boolean;
}

export interface MermaidResult {
  id: string;
  /** The SVG as an image URL, or null when Mermaid could not parse the source. */
  svgUrl: string | null;
  /** A raster copy for a native image, or null when the web view could not make one. */
  pngUrl: string | null;
  width: number;
  height: number;
}

// One web view draws every diagram once, and each card and screen reads the result from here, so
// a diagram that scrolls back into view or opens on its own screen shows at once. The cap keeps a
// long session from holding every image.
const DIAGRAM_LIMIT = 40;
const DRAWING: MermaidDiagram = { status: "drawing" };
const HELD: MermaidDiagram = { status: "held" };
const diagrams = new Map<string, MermaidDiagram>();
const jobKeys = new Map<string, string>();
/** How many mounted cards and screens show each diagram. The cache never lets one of these go. */
const consumers = new Map<string, number>();
const listeners = new Set<() => void>();
const loadedSources = new Set<string>();
let jobs: readonly MermaidJob[] = [];
let jobCount = 0;

function diagramKey(source: string, dark: boolean, open: boolean): string {
  return `${dark ? "dark" : "light"}:${open ? "open" : "strict"}:${source}`;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Lets go of the oldest unused diagrams until the cache is at its limit. A diagram that is still
 * drawing has a job that will report to it, and a diagram on screen is in use, so both stay: while
 * every diagram is in use, the cache grows past its limit, and it shrinks again when they leave.
 */
function trim(): void {
  for (const [key, diagram] of diagrams) {
    if (diagrams.size <= DIAGRAM_LIMIT) return;
    if (diagram.status === "drawing" || consumers.has(key)) continue;
    diagrams.delete(key);
  }
}

function requestMermaidDiagram(source: string, dark: boolean, open: boolean): void {
  const key = diagramKey(source, dark, open);
  if (diagrams.has(key)) return;
  diagrams.set(key, DRAWING);
  jobCount += 1;
  const id = String(jobCount);
  jobKeys.set(id, key);
  jobs = [...jobs, { id, source, dark, open }];
  trim();
  emit();
}

/** Marks a diagram as on screen and draws it if needed. The returned function releases it. */
function retainMermaidDiagram(source: string, dark: boolean, open: boolean): () => void {
  const key = diagramKey(source, dark, open);
  consumers.set(key, (consumers.get(key) ?? 0) + 1);
  requestMermaidDiagram(source, dark, open);
  return () => {
    const count = (consumers.get(key) ?? 1) - 1;
    if (count > 0) consumers.set(key, count);
    else consumers.delete(key);
    trim();
  };
}

/** Stores what the renderer drew and removes its job. */
export function receiveMermaidResult(result: MermaidResult): void {
  const key = jobKeys.get(result.id);
  jobKeys.delete(result.id);
  jobs = jobs.filter((job) => job.id !== result.id);
  if (key)
    diagrams.set(
      key,
      result.svgUrl
        ? {
            status: "ready",
            svgUrl: result.svgUrl,
            pngUrl: result.pngUrl,
            width: result.width,
            height: result.height,
          }
        : { status: "failed" },
    );
  trim();
  emit();
}

/** The diagrams that wait for the renderer. */
export function useMermaidJobs(): readonly MermaidJob[] {
  return useSyncExternalStore(subscribe, () => jobs);
}

/** Marks a diagram that references remote content as approved to load for this session. */
export function loadMermaidDiagram(source: string): void {
  if (loadedSources.has(source)) return;
  loadedSources.add(source);
  emit();
}

function useMermaidAccess(source: string, remoteContent: boolean): { held: boolean; open: boolean } {
  const loaded = useSyncExternalStore(subscribe, () => loadedSources.has(source));
  const remote = mermaidMayLoadRemoteContent(source);
  return { held: remote && !remoteContent && !loaded, open: remote && (remoteContent || loaded) };
}

export function useMermaidHeld(source: string, remoteContent: boolean): boolean {
  return useMermaidAccess(source, remoteContent).held;
}

/**
 * The diagram of a source, drawn on first use. With `enabled: false` nothing is drawn: a diagram
 * that is drawn already still shows, and any other is undefined.
 */
export function useMermaidDiagram(
  source: string,
  dark: boolean,
  remoteContent: boolean,
  enabled = true,
): MermaidDiagram | undefined {
  const { held, open } = useMermaidAccess(source, remoteContent);
  const key = diagramKey(source, dark, open);
  const diagram = useSyncExternalStore(subscribe, () => diagrams.get(key));
  const drawn = enabled && !held;
  useEffect(() => (drawn ? retainMermaidDiagram(source, dark, open) : undefined), [drawn, source, dark, open]);
  if (held) return HELD;
  return drawn ? (diagram ?? DRAWING) : diagram;
}
