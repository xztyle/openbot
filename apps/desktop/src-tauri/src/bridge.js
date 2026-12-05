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

  // Bridge Web Badging API (used by web-title-badge.ts) to the native macOS Dock badge.
  if (typeof navigator !== "undefined") {
    try {
      Object.defineProperty(navigator, "setAppBadge", {
        configurable: true,
        writable: true,
        value: (count) => {
          const parsed = typeof count === "number" && Number.isFinite(count) && count > 0 ? Math.floor(count) : null;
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
      if (typeof this.onclose === "function") {
        this.onclose(new Event("close"));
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

  // Handle two-step `const p = window.open("about:blank", "_blank"); p.location.href = url;`
  // used by MCP / connector OAuth flows so external sign-in opens in the default macOS browser.
  const openExternal = (rawUrl) => {
    if (typeof rawUrl !== "string") return;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed === "about:blank") return;
    try {
      const resolved = new URL(trimmed, window.location.href);
      if (resolved.protocol === "http:" || resolved.protocol === "https:" || resolved.protocol === "mailto:") {
        void invoke("open_external", { url: resolved.toString() });
      }
    } catch {
      // Ignore malformed URLs.
    }
  };

  window.open = (url) => {
    if (typeof url === "string" && url.trim() && url.trim() !== "about:blank") {
      openExternal(url);
      return null;
    }
    let closed = false;
    const locationProxy = {
      get href() {
        return "about:blank";
      },
      set href(next) {
        openExternal(next);
      },
      assign(next) {
        openExternal(next);
      },
      replace(next) {
        openExternal(next);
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
