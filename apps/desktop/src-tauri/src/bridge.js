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
