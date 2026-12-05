import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { ImageRemoveButton, Spinner } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { type Accessor, createEffect, createMemo, createSignal, For, Show } from "solid-js";

const CLOSE_FALLBACK_MS = 400;

export interface ComposerPendingImage {
  id: string;
  name: string;
  url: string;
}

export function ComposerStackCard<T>(props: {
  when: T | false | null | undefined;
  children: (value: Accessor<NonNullable<T>>) => JSX.Element;
}) {
  const open = () => Boolean(props.when);
  const last = createMemo<T | false | null | undefined>((previous) => props.when || previous);
  const [closed, setClosed] = createSignal(true);
  createEffect(open, (isOpen) => {
    if (isOpen) {
      setClosed(false);
      return;
    }
    const timer = window.setTimeout(() => setClosed(true), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  });
  return (
    <Show when={open() || !closed() ? last() : undefined}>
      {(value) => (
        <div
          class="composer-stack-card"
          data-open={open() ? "true" : "false"}
          aria-hidden={open() ? undefined : "true"}
          inert={open() ? undefined : true}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === "grid-template-rows" && !open()) {
              setClosed(true);
            }
          }}
        >
          <div class="composer-stack-card-inner">{props.children(value)}</div>
        </div>
      )}
    </Show>
  );
}

export function ComposerAttachmentRow(props: {
  attachments: readonly AttachmentSummary[];
  pending?: readonly ComposerPendingImage[] | undefined;
  onRemove: (attachment: AttachmentSummary) => void;
}) {
  const { t } = useText();
  return (
    <Show when={props.attachments.length > 0 || (props.pending?.length ?? 0) > 0}>
      <div class="composer-attachments">
        <For each={props.attachments}>
          {(attachment) => (
            <div class="composer-attachment ui-removable-image" data-kind={attachment.kind}>
              <Show when={attachment.previewUrl}>
                {(url) => (
                  <span class="composer-attachment-preview">
                    <img src={url()} alt={attachment.name} />
                  </span>
                )}
              </Show>
              <ImageRemoveButton
                label={t("composer.attachment.remove", { name: attachment.name })}
                onClick={() => props.onRemove(attachment)}
              />
            </div>
          )}
        </For>
        <For each={props.pending ?? []}>
          {(image) => (
            <div class="composer-attachment" data-kind="image" data-pending="">
              <span class="composer-attachment-preview">
                <img src={image.url} alt="" />
              </span>
              <Spinner size="sm" label={t("common.loading")} />
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
