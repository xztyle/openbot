void (() => {
  if (window.location.hostname !== "bots.delynith.com") return;
  if (window.__atelierDesktopBridgeInstalled) return;
  window.__atelierDesktopBridgeInstalled = true;

  const invoke = (cmd, args) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") {
      return Promise.resolve();
    }
    return internals.invoke(cmd, args).catch(() => undefined);
  };

  const invokeStrict = (cmd, args) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals || typeof internals.invoke !== "function") {
      return Promise.reject(new Error("Tauri IPC unavailable"));
    }
    return internals.invoke(cmd, args);
  };

  // Defer blob URL revocation while an in-flight download is reading that blob URL,
  // so callers that revoke immediately after link.click() do not cancel the read.
  const activeBlobDownloads = new Map();
  const deferredBlobRevokes = new Set();
  const originalRevokeObjectURL =
    typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function" ? URL.revokeObjectURL.bind(URL) : null;

  if (originalRevokeObjectURL) {
    try {
      URL.revokeObjectURL = (blobUrl) => {
        if (typeof blobUrl === "string" && (activeBlobDownloads.get(blobUrl) || 0) > 0) {
          deferredBlobRevokes.add(blobUrl);
          return;
        }
        originalRevokeObjectURL(blobUrl);
      };
    } catch {
      // Ignore if URL.revokeObjectURL is non-writable.
    }
  }

  const retainBlobUrl = (blobUrl) => {
    if (typeof blobUrl !== "string" || !blobUrl.startsWith("blob:")) return;
    activeBlobDownloads.set(blobUrl, (activeBlobDownloads.get(blobUrl) || 0) + 1);
  };

  const releaseBlobUrl = (blobUrl) => {
    if (typeof blobUrl !== "string" || !blobUrl.startsWith("blob:")) return;
    const next = (activeBlobDownloads.get(blobUrl) || 1) - 1;
    if (next <= 0) {
      activeBlobDownloads.delete(blobUrl);
      if (deferredBlobRevokes.delete(blobUrl) && originalRevokeObjectURL) {
        originalRevokeObjectURL(blobUrl);
      }
    } else {
      activeBlobDownloads.set(blobUrl, next);
    }
  };

  const DOWNLOAD_CHUNK_BYTES = 1_536_000;

  const bytesToBase64 = (bytes) => {
    let binary = "";
    const sliceSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += sliceSize) {
      const sub = bytes.subarray(offset, Math.min(offset + sliceSize, bytes.length));
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  };

  const fileNameFromHeader = (headerValue) => {
    if (typeof headerValue !== "string" || !headerValue) return "";
    const starMatch = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;\r\n]+)/i.exec(headerValue);
    if (starMatch?.[1]) {
      try {
        return decodeURIComponent(starMatch[1].trim().replace(/^["']|["']$/g, ""));
      } catch {
        return starMatch[1].trim();
      }
    }
    const quotedMatch = /filename\s*=\s*"([^"]+)"/i.exec(headerValue);
    if (quotedMatch?.[1]) return quotedMatch[1].trim();
    const bareMatch = /filename\s*=\s*([^;\r\n]+)/i.exec(headerValue);
    if (bareMatch?.[1]) return bareMatch[1].trim();
    return "";
  };

  const fileNameFromUrl = (resolvedUrl) => {
    try {
      const segments = resolvedUrl.pathname.split("/").filter(Boolean);
      const last = segments.length > 0 ? segments[segments.length - 1] : "";
      return last ? decodeURIComponent(last) : "";
    } catch {
      return "";
    }
  };

  const saveResponseViaBridge = async (response, fallbackName) => {
    const headerName = fileNameFromHeader(response.headers?.get("content-disposition") || "");
    const fileName = (fallbackName || headerName || "download").trim() || "download";
    const id = await invokeStrict("begin_download", { fileName });
    try {
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        let buffer = new Uint8Array(0);
        const flushChunks = async (force) => {
          while (buffer.length >= DOWNLOAD_CHUNK_BYTES || (force && buffer.length > 0)) {
            const size = Math.min(buffer.length, DOWNLOAD_CHUNK_BYTES);
            const slice = buffer.subarray(0, size);
            await invokeStrict("append_download_chunk", {
              id,
              chunkBase64: bytesToBase64(slice),
            });
            buffer = size < buffer.length ? buffer.subarray(size) : new Uint8Array(0);
          }
        };
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          if (buffer.length === 0) {
            buffer = value;
          } else {
            const merged = new Uint8Array(buffer.length + value.byteLength);
            merged.set(buffer, 0);
            merged.set(value, buffer.length);
            buffer = merged;
          }
          if (buffer.length >= DOWNLOAD_CHUNK_BYTES) {
            await flushChunks(false);
          }
        }
        await flushChunks(true);
      } else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        for (let offset = 0; offset < bytes.length; offset += DOWNLOAD_CHUNK_BYTES) {
          const slice = bytes.subarray(offset, Math.min(offset + DOWNLOAD_CHUNK_BYTES, bytes.length));
          await invokeStrict("append_download_chunk", {
            id,
            chunkBase64: bytesToBase64(slice),
          });
        }
      }
      await invokeStrict("finish_download", { id, cancel: false });
    } catch (err) {
      await invoke("finish_download", { id, cancel: true });
      throw err;
    }
  };

  const triggerDownload = (anchor) => {
    const rawHref = (anchor.getAttribute("href") || anchor.href || "").trim();
    if (!rawHref) return false;
    let resolved;
    try {
      resolved = new URL(rawHref, window.location.href);
    } catch {
      return false;
    }
    const suggestedName = (anchor.getAttribute("download") || "").trim();
    const protocol = resolved.protocol;

    if (protocol === "blob:" || protocol === "data:") {
      const targetHref = resolved.href;
      retainBlobUrl(targetHref);
      void (async () => {
        try {
          const response = await fetch(targetHref);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          await saveResponseViaBridge(response, suggestedName || "download");
        } catch {
          void invoke("show_notification", {
            title: "Download failed",
            body: suggestedName || "File",
          });
        } finally {
          releaseBlobUrl(targetHref);
        }
      })();
      return true;
    }

    if (protocol === "http:" || protocol === "https:") {
      const fallbackName = suggestedName || fileNameFromUrl(resolved);
      if (resolved.origin === window.location.origin) {
        void (async () => {
          try {
            const response = await fetch(resolved.href, { credentials: "include" });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            await saveResponseViaBridge(response, fallbackName);
          } catch {
            void invoke("download_url", {
              url: resolved.href,
              fileName: fallbackName || null,
            });
          }
        })();
      } else {
        void invoke("download_url", {
          url: resolved.href,
          fileName: fallbackName || null,
        });
      }
      return true;
    }

    return false;
  };

  // Intercept programmatic <a download>.click() calls (including detached anchors used for
  // blob/data/ticket downloads), because macOS WKWebView ignores blob/data <a download> clicks
  // and routes target="_blank" download links through on_new_window instead of downloading.
  const originalAnchorClick = HTMLAnchorElement.prototype.click;
  try {
    HTMLAnchorElement.prototype.click = function click(...args) {
      if (this instanceof HTMLAnchorElement && this.hasAttribute("download")) {
        if (triggerDownload(this)) return;
      }
      return originalAnchorClick.apply(this, args);
    };
  } catch {
    // Ignore if HTMLAnchorElement.prototype.click is non-writable.
  }

  // Intercept direct user clicks on rendered <a download> elements.
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
      let anchor = null;
      for (const node of path) {
        if (node instanceof HTMLAnchorElement && node.hasAttribute("download")) {
          anchor = node;
          break;
        }
        if (node instanceof Element) {
          const found = node.closest("a[download]");
          if (found instanceof HTMLAnchorElement) {
            anchor = found;
            break;
          }
        }
      }
      if (!anchor) return;
      if (triggerDownload(anchor)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  // Track modifier keys from user clicks so Cmd+Click or Shift+Click skips Glance preview
  // and opens directly in the default macOS browser.
  let lastBypassPreviewAt = 0;
  const recordModifierClick = (event) => {
    if (event.metaKey || event.shiftKey || event.button === 1) {
      lastBypassPreviewAt = Date.now();
    }
  };
  window.addEventListener("mousedown", recordModifierClick, true);
  window.addEventListener("click", recordModifierClick, true);

  // Bridge Web Badging API (used by web-title-badge.ts) to the native macOS Dock badge.
  if (typeof navigator !== "undefined") {
    try {
      Object.defineProperty(navigator, "setAppBadge", {
        configurable: true,
        writable: true,
        value: (count) => {
          let parsed = null;
          if (count === undefined) {
            parsed = 1;
          } else if (typeof count === "number" && Number.isFinite(count) && count > 0) {
            parsed = Math.floor(count);
          }
          return invoke("set_badge_count", { count: parsed });
        },
      });
      Object.defineProperty(navigator, "clearAppBadge", {
        configurable: true,
        writable: true,
        value: () => invoke("set_badge_count", { count: null }),
      });
    } catch {
      // Ignore if navigator properties are non-configurable.
    }
  }

  window.addEventListener("pagehide", () => {
    void invoke("set_badge_count", { count: null });
  });

  // Bridge Web Notification API (used by web-notifications.ts) to native macOS Notification Center.
  class AtelierNotification extends EventTarget {
    static permission = "granted";

    static requestPermission(callback) {
      if (typeof callback === "function") callback("granted");
      return Promise.resolve("granted");
    }

    constructor(title, options = {}) {
      super();
      this.title = String(title ?? "Atelier");
      this.body = typeof options.body === "string" ? options.body : "";
      this.tag = typeof options.tag === "string" ? options.tag : "";
      this.onclick = null;
      this.onclose = null;
      this.onerror = null;
      this.onshow = null;
      void invoke("show_notification", {
        title: this.title,
        body: this.body,
      });
    }

    close() {
      const event = new Event("close");
      this.dispatchEvent(event);
      if (typeof this.onclose === "function") {
        this.onclose(event);
      }
    }
  }

  try {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: AtelierNotification,
    });
  } catch {
    // Ignore if Notification is non-configurable.
  }

  const openLink = (rawUrl, { forceExternal }) => {
    if (typeof rawUrl !== "string") return;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === "about:blank") return;
    try {
      const resolved = new URL(trimmed, window.location.href);
      if (resolved.protocol === "mailto:") {
        void invoke("open_external", { url: resolved.toString() });
        return;
      }
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
        return;
      }
      const bypassPreview = forceExternal || Date.now() - lastBypassPreviewAt < 500;
      const command = bypassPreview ? "open_external" : "open_preview";
      void invoke(command, { url: resolved.toString() });
    } catch {
      // Ignore malformed URLs.
    }
  };

  // Normal links open in the floating Glance preview; Cmd/Shift+Click and two-step
  // `window.open("about:blank")` OAuth popups open directly in the default macOS browser.
  window.open = (url) => {
    if (typeof url === "string" && url.trim() && url.trim() !== "about:blank") {
      openLink(url, { forceExternal: false });
      return null;
    }
    let closed = false;
    const locationProxy = {
      get href() {
        return "about:blank";
      },
      set href(next) {
        openLink(next, { forceExternal: true });
      },
      assign(next) {
        openLink(next, { forceExternal: true });
      },
      replace(next) {
        openLink(next, { forceExternal: true });
      },
    };
    return {
      get closed() {
        return closed;
      },
      location: locationProxy,
      focus() {},
      close() {
        closed = true;
      },
    };
  };
})();
