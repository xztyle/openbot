import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { expoGoDomOptions } from "@/shared/lib/expo-go-dom";
import { type MermaidJob, receiveMermaidResult, useMermaidJobs } from "../model/mermaid-diagrams";
import MermaidRenderer from "./mermaid-renderer.dom";

/** Unmount the hidden WebView after this idle period once all pending diagrams have finished. */
const IDLE_UNMOUNT_MS = 15_000;
/** Fail a stuck diagram job and reset the hidden WebView if it produces no result within this limit. */
const JOB_TIMEOUT_MS = 15_000;
/** Retry an interrupted job once on WebView process termination before marking it failed. */
const MAX_JOB_RETRIES = 1;

function failMermaidJob(id: string): void {
  receiveMermaidResult({ id, svgUrl: null, pngUrl: null, width: 0, height: 0 });
}

/**
 * Starts the Mermaid web view when a diagram needs it, recovers from WebView process termination or
 * hung jobs, and unmounts the hidden web view after an idle period when no jobs remain.
 */
function MermaidRendererInstance({ jobs, strict }: { jobs: readonly MermaidJob[]; strict: boolean }) {
  const [mounted, setMounted] = useState(false);
  const [generation, setGeneration] = useState(0);
  const jobsRef = useRef<readonly MermaidJob[]>(jobs);
  const jobTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const retryCountsRef = useRef(new Map<string, number>());

  if (!mounted && jobs.length > 0) setMounted(true);

  useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  useEffect(() => {
    if (!mounted || jobs.length > 0) return;
    const timer = setTimeout(() => {
      if (jobsRef.current.length === 0) setMounted(false);
    }, IDLE_UNMOUNT_MS);
    return () => clearTimeout(timer);
  }, [mounted, jobs.length]);

  useEffect(() => {
    const activeIds = new Set(jobs.map((job) => job.id));
    for (const [id, timer] of jobTimersRef.current) {
      if (!activeIds.has(id)) {
        clearTimeout(timer);
        jobTimersRef.current.delete(id);
        retryCountsRef.current.delete(id);
      }
    }
    for (const job of jobs) {
      if (jobTimersRef.current.has(job.id)) continue;
      const timer = setTimeout(() => {
        jobTimersRef.current.delete(job.id);
        retryCountsRef.current.delete(job.id);
        failMermaidJob(job.id);
        setGeneration((current) => current + 1);
      }, JOB_TIMEOUT_MS);
      jobTimersRef.current.set(job.id, timer);
    }
  }, [jobs]);

  useEffect(
    () => () => {
      for (const timer of jobTimersRef.current.values()) clearTimeout(timer);
      jobTimersRef.current.clear();
      retryCountsRef.current.clear();
    },
    [],
  );

  const handleProcessTerminated = useCallback(() => {
    const pending = jobsRef.current;
    let remaining = 0;
    for (const job of pending) {
      const retries = retryCountsRef.current.get(job.id) ?? 0;
      if (retries >= MAX_JOB_RETRIES) {
        const timer = jobTimersRef.current.get(job.id);
        if (timer) clearTimeout(timer);
        jobTimersRef.current.delete(job.id);
        retryCountsRef.current.delete(job.id);
        failMermaidJob(job.id);
      } else {
        retryCountsRef.current.set(job.id, retries + 1);
        remaining += 1;
      }
    }
    if (remaining > 0) {
      setGeneration((current) => current + 1);
    } else {
      setMounted(false);
    }
  }, []);

  if (!mounted) return null;
  return (
    <MermaidRenderer
      key={generation}
      jobs={jobs}
      strict={strict}
      onResult={async (result) => receiveMermaidResult(result)}
      dom={{
        ...expoGoDomOptions,
        containerStyle: { flex: 0, height: 1, left: 0, opacity: 0, position: "absolute", top: 0, width: 1 },
        pointerEvents: "none",
        scrollEnabled: false,
        style: { flex: 0, height: 1, width: 1 },
        onContentProcessDidTerminate: handleProcessTerminated,
        onRenderProcessGone: handleProcessTerminated,
      }}
    />
  );
}

export function MermaidRendererHost() {
  const jobs = useMermaidJobs();
  const strictJobs = useMemo(() => jobs.filter((job) => !job.open), [jobs]);
  const openJobs = useMemo(() => jobs.filter((job) => job.open), [jobs]);
  return (
    <>
      <MermaidRendererInstance jobs={strictJobs} strict />
      <MermaidRendererInstance jobs={openJobs} strict={false} />
    </>
  );
}
