import { Button } from "@openbot/ui/button";
import { Text } from "@openbot/ui/typography";
import { cx, prefersReducedMotion } from "@openbot/ui/utils";
import { type JSX, Portal } from "@solidjs/web";
import { createEffect, createSignal, createUniqueId, onCleanup, Show, untrack } from "solid-js";
import type { SettingsDrafts } from "../../settings";
import { useText } from "../../text";

/** Where a settings page puts its parts, when the settings show as a page of the window. */
export interface SettingsPagePlacement {
  /** The element that holds the section list. Absent when the page draws one list for every settings panel. */
  nav?: HTMLElement | undefined;
  /** The element that holds the panel. */
  content: HTMLElement;
}

interface SettingsDialogShellProps {
  open: boolean;
  title: JSX.Element;
  description: JSX.Element;
  sidebar: JSX.Element;
  /** A note under the title, such as "Only on this device" on a panel this device keeps for itself. */
  note?: JSX.Element;
  contentKey: string;
  children: JSX.Element;
  class?: string;
  footer?: JSX.Element;
  /**
   * Content the shell places over the end of the panel, such as an error toast. It is the caller's
   * to position, and the caller sets `--settings-modal-floating-space` on the modal element with its
   * height, so the panel keeps its last control above it.
   */
  floatingContent?: JSX.Element;
  onContentElement?: (element: HTMLElement) => void;
  restoreFocusTarget?: HTMLElement | null | undefined;
  /** Where the settings show, or nothing while their page is not on screen. The page has no close button. */
  page: SettingsPagePlacement | undefined;
}

function durationToMilliseconds(value: string, fallback: number): number {
  const duration = value.trim();
  if (duration.endsWith("ms")) return Number.parseFloat(duration) || fallback;
  if (duration.endsWith("s")) return (Number.parseFloat(duration) || fallback / 1_000) * 1_000;
  return fallback;
}

/** The collapse clock when the stylesheet cannot answer, so a closing bar always leaves the tree. */
const SAVE_BAR_CLOSE_FALLBACK = 250;

function saveBarCloseDuration(element: HTMLElement | undefined): number {
  if (!element || prefersReducedMotion()) return 0;
  return durationToMilliseconds(getComputedStyle(element).getPropertyValue("--acc-collapse"), SAVE_BAR_CLOSE_FALLBACK);
}

interface SaveBarDockProps<T> {
  /** What the bar reports, or `null` when there is nothing to save. The dock holds the last one it got. */
  value: T | null;
  /** The bar itself. It is called with the held value, so it keeps its content through the close. */
  children: (value: () => T) => JSX.Element;
}

/**
 * A dock for a settings save bar: the bar grows out of the bottom edge when there is something to
 * save and shrinks back into it when there is not. The dock is a grid track that opens from `0fr` to
 * `1fr`, so the bar's own height is what the transition tweens and no pixel value is measured.
 *
 * Any `SettingsDialogShell` footer can use it. The bar mounts closed, because an element that mounts
 * already open cannot transition, and it stays mounted through the close, because a bar that leaves
 * the tree at once has nothing left to shrink. It is `inert` while closed, so a bar on its way out
 * cannot take focus.
 *
 * ```tsx
 * footer={
 *   <SaveBarDock value={dirty() ? true : null}>
 *     {() => <SettingsSaveBar label={…} onReset={…} onSave={…} />}
 *   </SaveBarDock>
 * }
 * ```
 */
export function SaveBarDock<T>(props: SaveBarDockProps<T>) {
  const [held, setHeld] = createSignal<T | null>(null);
  const [open, setOpen] = createSignal(false);
  let dock: HTMLDivElement | undefined;
  let closeTimer: number | undefined;

  createEffect(
    () => props.value,
    (next) => {
      window.clearTimeout(closeTimer);
      if (next !== null) {
        setHeld(() => next);
        // Reading a layout property settles the closed state before the open attribute lands.
        window.requestAnimationFrame(() => {
          void dock?.offsetHeight;
          setOpen(true);
        });
        return;
      }
      setOpen(false);
      closeTimer = window.setTimeout(() => setHeld(null), saveBarCloseDuration(dock));
    },
  );

  onCleanup(() => window.clearTimeout(closeTimer));

  return (
    <Show when={held()}>
      {(value) => (
        <div ref={dock} class="settings-modal-save-dock t-acc" data-open={open() ? "true" : "false"} inert={!open()}>
          <div class="t-acc-panel">
            <div class="t-acc-panel-inner">{props.children(value)}</div>
          </div>
        </div>
      )}
    </Show>
  );
}

export interface SettingsSaveBarProps {
  /** The accessible name of the bar, such as "Unsaved workspace changes". */
  label: string;
  /** The line beside the buttons. "Changes not saved" when absent. */
  message?: string | undefined;
  /** The message is a failure: it shows in the danger color and is announced. */
  failed?: boolean | undefined;
  saving?: boolean | undefined;
  saveDisabled?: boolean | undefined;
  resetDisabled?: boolean | undefined;
  onReset: () => void;
  onSave: () => void;
}

/**
 * The one save bar of a settings page (docs/ux/standard.md § 5): what is not saved, then Reset and
 * Save. Put it in a `SaveBarDock`, which shows it only while the form holds a change.
 */
export function SettingsSaveBar(props: SettingsSaveBarProps): JSX.Element {
  const { t } = useText();
  return (
    <section class="settings-modal-save-bar" aria-label={props.label}>
      <Show
        when={props.failed}
        fallback={
          <Text variant="caption" tone="muted">
            {props.message ?? t("server.settings.changesNotSaved")}
          </Text>
        }
      >
        <Text variant="caption" tone="danger" role="alert">
          {props.message}
        </Text>
      </Show>
      <div class="settings-modal-save-actions">
        <Button type="button" size="sm" variant="ghost" disabled={props.resetDisabled} onClick={() => props.onReset()}>
          {t("server.settings.reset")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          loading={props.saving}
          loadingLabel={t("common.saving")}
          disabled={props.saveDisabled}
          onClick={() => props.onSave()}
        >
          {t("common.save")}
        </Button>
      </div>
    </section>
  );
}

/**
 * The save bar of a settings surface whose text forms register in `drafts`: it shows while one of
 * them holds a change, saves them all with Save, and puts them back with Reset.
 */
export function SettingsDraftsSaveBar(props: { drafts: SettingsDrafts; label: string }): JSX.Element {
  return (
    <SaveBarDock value={props.drafts.dirty() ? true : null}>
      {() => (
        <SettingsSaveBar
          label={props.label}
          message={props.drafts.error() ?? undefined}
          failed={props.drafts.error() !== null}
          saving={props.drafts.saving()}
          resetDisabled={props.drafts.saving()}
          onReset={() => props.drafts.reset()}
          onSave={() => void props.drafts.save()}
        />
      )}
    </SaveBarDock>
  );
}

export function SettingsDialogShell(props: SettingsDialogShellProps) {
  const titleId = createUniqueId();
  const [canScrollUp, setCanScrollUp] = createSignal(false);
  const [canScrollDown, setCanScrollDown] = createSignal(false);
  let shown = untrack(() => props.open);
  let restoreTarget: HTMLElement | null = untrack(() => props.restoreFocusTarget ?? null);
  let restoreFrame: number | undefined;
  let scrollElement: HTMLDivElement | undefined;
  let scrollResizeObserver: ResizeObserver | undefined;
  let scrollMutationObserver: MutationObserver | undefined;
  const observedScrollChildren = new Set<Element>();

  /** Puts the focus back on the opener, unless the page that replaced this one took the focus. */
  function restoreFocus(): void {
    if (!restoreTarget?.isConnected) return;
    const target = restoreTarget;
    restoreFrame = window.requestAnimationFrame(() => {
      restoreFrame = window.requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        target.focus();
      });
    });
  }

  function updateScrollFades(): void {
    if (!scrollElement) return;
    setCanScrollUp(scrollElement.scrollTop > 1);
    setCanScrollDown(scrollElement.scrollTop + scrollElement.clientHeight < scrollElement.scrollHeight - 1);
  }

  function syncObservedScrollChildren(): void {
    if (!scrollElement || !scrollResizeObserver) return;
    const current = new Set(Array.from(scrollElement.children));
    for (const child of observedScrollChildren) {
      if (!current.has(child)) {
        scrollResizeObserver.unobserve(child);
        observedScrollChildren.delete(child);
      }
    }
    for (const child of current) {
      if (!observedScrollChildren.has(child)) {
        scrollResizeObserver.observe(child);
        observedScrollChildren.add(child);
      }
    }
  }

  function registerScrollElement(element: HTMLDivElement): void {
    scrollResizeObserver?.disconnect();
    scrollMutationObserver?.disconnect();
    observedScrollChildren.clear();
    scrollElement = element;
    if (typeof ResizeObserver !== "undefined") {
      scrollResizeObserver = new ResizeObserver(updateScrollFades);
      scrollResizeObserver.observe(element);
      syncObservedScrollChildren();
    }
    if (typeof MutationObserver !== "undefined") {
      scrollMutationObserver = new MutationObserver(() => {
        syncObservedScrollChildren();
        updateScrollFades();
      });
      scrollMutationObserver.observe(element, { childList: true });
    }
    queueMicrotask(updateScrollFades);
  }

  createEffect(
    () => props.contentKey,
    () => {
      if (scrollElement) scrollElement.scrollTop = 0;
      queueMicrotask(updateScrollFades);
    },
  );

  createEffect(
    () => ({ open: props.open, restoreFocusTarget: props.restoreFocusTarget }),
    ({ open, restoreFocusTarget }) => {
      if (open) {
        if (restoreFocusTarget) restoreTarget = restoreFocusTarget;
        if (!shown) restoreTarget ??= document.activeElement instanceof HTMLElement ? document.activeElement : null;
        shown = true;
        return;
      }
      if (!shown) return;
      shown = false;
      restoreFocus();
    },
  );

  onCleanup(() => {
    scrollResizeObserver?.disconnect();
    scrollMutationObserver?.disconnect();
    observedScrollChildren.clear();
    if (restoreFrame !== undefined) window.cancelAnimationFrame(restoreFrame);
  });

  return (
    <Show when={props.open && props.page}>
      {(page) => (
        <>
          <Show when={page().nav}>
            {(nav) => (
              <Portal mount={nav()}>
                <div class="settings-page-nav-group">{props.sidebar}</div>
              </Portal>
            )}
          </Show>
          <Portal mount={page().content}>
            <section
              ref={(element) => props.onContentElement?.(element)}
              class={cx("settings-modal settings-modal-page", props.class)}
              aria-labelledby={titleId}
            >
              <div class="settings-modal-main">
                <header class="settings-modal-header">
                  <div>
                    <h2 id={titleId} class="settings-modal-title">
                      {props.title}
                    </h2>
                    <p class="settings-modal-description">{props.description}</p>
                    <Show when={props.note}>
                      <div class="settings-modal-note">{props.note}</div>
                    </Show>
                  </div>
                </header>
                <div
                  class="settings-modal-scroll-frame"
                  data-scroll-up={canScrollUp() ? "" : undefined}
                  data-scroll-down={canScrollDown() ? "" : undefined}
                >
                  <div ref={registerScrollElement} class="settings-modal-content" onScroll={updateScrollFades}>
                    {props.children}
                  </div>
                </div>
                <div class="settings-modal-footer">{props.footer}</div>
                {props.floatingContent}
              </div>
            </section>
          </Portal>
        </>
      )}
    </Show>
  );
}
