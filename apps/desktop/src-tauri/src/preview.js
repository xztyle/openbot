void (() => {
  if (window !== window.top) return;
  if (window.__atelierPreviewBarInstalled) return;
  window.__atelierPreviewBarInstalled = true;

  const PREVIEW_TOKEN = "__ATELIER_PREVIEW_TOKEN__";
  const tauriInternals = window.__TAURI_INTERNALS__;
  const tauriInvoke =
    tauriInternals && typeof tauriInternals.invoke === "function" ? tauriInternals.invoke.bind(tauriInternals) : null;

  const sendPreviewAction = (action) => {
    if (!tauriInvoke) return;
    void tauriInvoke("preview_action", { action, token: PREVIEW_TOKEN }).catch(() => undefined);
  };

  const isEditableTarget = (target) => {
    if (!target || !(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  };

  const formatHost = () => {
    try {
      const parsed = new URL(window.location.href);
      return parsed.host || parsed.href;
    } catch {
      return window.location.hostname || "Preview";
    }
  };

  const mountBar = () => {
    if (!document.documentElement) return;
    if (document.documentElement.querySelector("[data-atelier-preview-host]")) return;

    const host = document.createElement("div");
    host.setAttribute("data-atelier-preview-host", "true");
    host.style.cssText =
      "all:initial;position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;";

    const shadow = host.attachShadow({ mode: "closed" });

    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
      }
      .bar {
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 999px;
        background: rgba(23, 20, 17, 0.88);
        border: 1px solid rgba(244, 239, 230, 0.16);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.42), 0 2px 8px rgba(0, 0, 0, 0.28);
        backdrop-filter: blur(20px) saturate(160%);
        -webkit-backdrop-filter: blur(20px) saturate(160%);
        color: #f4efe6;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif;
        font-size: 12.5px;
        line-height: 1;
        user-select: none;
        -webkit-user-select: none;
        max-width: calc(100vw - 32px);
      }
      .btn {
        appearance: none;
        border: 0;
        background: transparent;
        color: rgba(244, 239, 230, 0.86);
        height: 30px;
        min-width: 30px;
        padding: 0 8px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        cursor: pointer;
        font: inherit;
        font-weight: 500;
        transition: background 120ms ease, color 120ms ease, transform 100ms ease;
      }
      .btn:hover {
        background: rgba(244, 239, 230, 0.12);
        color: #ffffff;
      }
      .btn:active {
        transform: scale(0.96);
      }
      .btn-icon {
        padding: 0;
        width: 30px;
      }
      .divider {
        width: 1px;
        height: 16px;
        background: rgba(244, 239, 230, 0.14);
        flex: 0 0 auto;
      }
      .url-pill {
        max-width: 240px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: rgba(244, 239, 230, 0.78);
        padding: 0 10px;
      }
      .url-pill[data-copied="true"] {
        color: #9be5a6;
      }
      .btn-primary {
        background: #c25932;
        color: #ffffff;
        padding: 0 13px;
        font-weight: 600;
      }
      .btn-primary:hover {
        background: #d3653c;
        color: #ffffff;
      }
      svg {
        width: 15px;
        height: 15px;
        flex: 0 0 auto;
        stroke: currentColor;
        fill: none;
        stroke-width: 2;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
    `;

    const bar = document.createElement("div");
    bar.className = "bar";
    bar.setAttribute("role", "toolbar");
    bar.setAttribute("aria-label", "Atelier link preview controls");

    const makeIcon = (paths) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      for (const d of paths) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.appendChild(path);
      }
      return svg;
    };

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn btn-icon";
    backBtn.title = "Back";
    backBtn.setAttribute("aria-label", "Back");
    backBtn.appendChild(makeIcon(["M15 18l-6-6 6-6"]));
    backBtn.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      window.history.back();
    });

    const forwardBtn = document.createElement("button");
    forwardBtn.type = "button";
    forwardBtn.className = "btn btn-icon";
    forwardBtn.title = "Forward";
    forwardBtn.setAttribute("aria-label", "Forward");
    forwardBtn.appendChild(makeIcon(["M9 18l6-6-6-6"]));
    forwardBtn.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      window.history.forward();
    });

    const urlBtn = document.createElement("button");
    urlBtn.type = "button";
    urlBtn.className = "btn url-pill";
    urlBtn.title = "Copy link";
    urlBtn.textContent = formatHost();
    let copyTimer = null;
    const syncUrlLabel = () => {
      if (urlBtn.dataset.copied === "true") return;
      urlBtn.textContent = formatHost();
    };
    urlBtn.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      const href = window.location.href;
      const showCopied = () => {
        urlBtn.dataset.copied = "true";
        urlBtn.textContent = "Copied link";
        if (copyTimer !== null) clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          delete urlBtn.dataset.copied;
          urlBtn.textContent = formatHost();
          copyTimer = null;
        }, 1400);
      };
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        void navigator.clipboard
          .writeText(href)
          .then(showCopied)
          .catch(() => undefined);
      }
    });

    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "btn btn-primary";
    expandBtn.title = "Open in default browser (⌘O)";
    expandBtn.appendChild(makeIcon(["M14 5h5v5", "M10 14L19 5", "M19 13v6H5V5h6"]));
    const expandLabel = document.createElement("span");
    expandLabel.textContent = "Open in Browser";
    expandBtn.appendChild(expandLabel);
    expandBtn.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      sendPreviewAction("open_browser");
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-icon";
    closeBtn.title = "Close preview (Esc)";
    closeBtn.setAttribute("aria-label", "Close preview");
    closeBtn.appendChild(makeIcon(["M18 6L6 18", "M6 6l12 12"]));
    closeBtn.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      sendPreviewAction("close");
    });

    const div1 = document.createElement("span");
    div1.className = "divider";
    const div2 = document.createElement("span");
    div2.className = "divider";

    bar.append(backBtn, forwardBtn, div1, urlBtn, div2, expandBtn, closeBtn);
    shadow.append(style, bar);
    document.documentElement.appendChild(host);

    const wrapHistory = (method) => {
      const orig = window.history[method];
      if (typeof orig !== "function") return;
      window.history[method] = function (...args) {
        const result = orig.apply(this, args);
        syncUrlLabel();
        return result;
      };
    };
    wrapHistory("pushState");
    wrapHistory("replaceState");
    window.addEventListener("popstate", syncUrlLabel);
    window.addEventListener("hashchange", syncUrlLabel);
  };

  window.addEventListener("keydown", (event) => {
    if (!event.isTrusted || event.defaultPrevented || event.isComposing) return;
    if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      sendPreviewAction("close");
    }
  });

  window.addEventListener(
    "keydown",
    (event) => {
      if (!event.isTrusted || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        sendPreviewAction("open_browser");
      }
    },
    true,
  );

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountBar, { once: true });
  } else {
    mountBar();
  }
})();
