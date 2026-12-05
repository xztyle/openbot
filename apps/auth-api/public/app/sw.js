// The service worker of the OpenBot web app. It does one thing: it shows the push notification that
// the user's own OpenBot host sent, also when no page of the app is open, and opens the chat when the
// user taps it. It has no fetch handler and keeps no cache, so it never sees or stores a request
// to /api/browser/*, and the app always loads from the network.
//
// The message was encrypted by the host for this browser. It holds the name of the agent or the author,
// the name of the conversation, a fixed phrase for the kind of event, ids, and the address of the place.
// It never holds the text of a chat.
//
// Each push shows a notification. WebKit (iPhone and iPad) takes back the push permission of a site that
// receives a push and shows nothing. So a push that arrives while the user looks at the app shows its
// notification and closes it at once.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("push", (event) => {
  event.waitUntil(showNotification(event));
});

// The push service gave the browser another address. The page tells the host the new one: the host cannot
// reach this browser until then. A page that is not open does it when it opens, as it does at each connect.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(tellPages());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data ?? {};
  event.waitUntil(openChat(data));
});

function text(value, limit) {
  return typeof value === "string" ? value.slice(0, limit) : "";
}

// The address of the place the event is about, such as `/app/s/<host>/<space>/c/<channel>/t/<root>/m/<message>`.
// Only a path of the web client: a push names no other page.
function appPath(value) {
  const path = text(value, 1024);
  return /^\/app(?:\/[\w%.~-]+)*$/u.test(path) ? path : "";
}

function isAppWindow(client) {
  try {
    return /^\/app(?:\/.*)?$/u.test(new URL(client.url).pathname);
  } catch {
    return false;
  }
}

function windowHostId(client) {
  try {
    const match = /^\/app\/s\/([^/]+)/u.exec(new URL(client.url).pathname);
    return match ? decodeURIComponent(match[1]) : "";
  } catch {
    return "";
  }
}

function targetChatUrl(hostId, agentId, threadId, path) {
  if (path) return new URL(path, self.location.origin).href;
  const url = new URL("/app", self.location.origin);
  if (hostId && agentId) {
    url.searchParams.set("host", hostId);
    url.searchParams.set("chat", agentId);
    if (threadId) url.searchParams.set("thread", threadId);
  }
  return url.href;
}

function postOpenChat(page, payload) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.onmessage = null;
      channel.port1.close();
      resolve(false);
    }, 250);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close();
      resolve(Boolean(event.data?.handled));
    };
    try {
      page.postMessage(payload, [channel.port2]);
    } catch {
      clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close();
      resolve(false);
    }
  });
}

async function showNotification(event) {
  let message = {};
  try {
    message = event.data ? event.data.json() : {};
  } catch {
    // A message that is not JSON still shows the app name.
  }
  const hostId = text(message.hostId, 128);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // Only a focused /app window for this host (or an unscoped /app window) suppresses the system notice.
  const watched = windows.some((client) => {
    if (client.visibilityState !== "visible" || !client.focused || !isAppWindow(client)) return false;
    const clientHost = windowHostId(client);
    return !hostId || !clientHost || clientHost === hostId;
  });
  const agentId = text(message.agentId, 128);
  // One notification for each conversation, as the host names it: a newer event of the same conversation
  // replaces the older one. A host from before conversation tags names the agent only.
  const tag = text(message.tag, 256) || (agentId ? `agent:${agentId}` : "openbot");
  // The host counts the messages of a burst in one more notice, which replaces the first one quietly.
  const update = message.update === true;
  await self.registration.showNotification(text(message.title, 120) || "Atelier", {
    body: text(message.body, 200),
    icon: "/icon-192x192.png",
    tag,
    renotify: !watched && !update,
    silent: watched || update,
    data: {
      hostId,
      agentId,
      threadId: text(message.threadId, 128),
      path: appPath(message.path),
    },
  });
  if (!watched) return;
  for (const notification of await self.registration.getNotifications({ tag })) notification.close();
}

async function tellPages() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of windows) client.postMessage({ type: "openbot:push-changed", scope: self.registration.scope });
}

// Opens the place of the event: the address it names, else the agent's chat, or the channel of the agent's
// thread (`threadId`), which the page finds in its channel list.
async function openChat(data) {
  const hostId = text(data.hostId, 128);
  const agentId = text(data.agentId, 128);
  const threadId = text(data.threadId, 128);
  const path = appPath(data.path);
  const targetUrl = targetChatUrl(hostId, agentId, threadId, path);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  // Prefer a focused/visible /app window already on this host.
  const scoreWindow = (client) => {
    const clientHost = windowHostId(client);
    const hostScore = hostId && clientHost === hostId ? 4 : !clientHost ? 2 : 0;
    const visibilityScore = client.focused ? 2 : client.visibilityState === "visible" ? 1 : 0;
    return hostScore + visibilityScore;
  };
  const page = windows.filter(isAppWindow).sort((a, b) => scoreWindow(b) - scoreWindow(a))[0];
  if (page) {
    let focused = false;
    try {
      await page.focus();
      focused = true;
    } catch {
      // Focus can reject if the tab is closing or cannot be foregrounded; fall back below.
    }
    if (focused) {
      const handled = await postOpenChat(page, { type: "openbot:open-chat", hostId, agentId, threadId, path });
      if (handled) return;
      if (typeof page.navigate === "function" && (path || (hostId && agentId))) {
        try {
          await page.navigate(targetUrl);
          return;
        } catch {
          // Fall back to opening a new window if navigation fails.
        }
      } else {
        return;
      }
    }
  }
  await self.clients.openWindow(targetUrl);
}
