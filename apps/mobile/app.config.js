const { existsSync } = require("node:fs");
const { join } = require("node:path");

// Android notifications come through Firebase Cloud Messaging, which needs the Firebase file of the
// app. The file is optional, so the app builds before the Firebase project exists, and such a build
// gets no notifications on Android. The file has public identifiers only; the account service has the
// key that sends.
const GOOGLE_SERVICES_FILE = "./google-services.json";

// The APNs environment of the build: `development` (the default) for a build that Xcode installs on a
// phone with a development profile, `production` for TestFlight and the App Store. The entitlement and
// the environment that the app tells its server must match, or Apple refuses every notification.
const APNS_ENVIRONMENT = process.env.ATELIER_APNS_ENV === "production" ? "production" : "development";

// The Apple team that signs the app and its three extensions, so Xcode needs no team chosen by hand.
const APPLE_TEAM_ID = process.env.ATELIER_APPLE_TEAM_ID || undefined;

// A free Apple ID (Personal Team) cannot sign push or time-sensitive notifications; see
// `plugins/with-personal-team.js`. Such a build lasts 7 days and gets no push from the server.
const PERSONAL_TEAM = process.env.ATELIER_PERSONAL_TEAM === "1";

/** @param {{ config: import('expo/config').ExpoConfig }} context */
module.exports = ({ config }) => {
  const plugins = (config.plugins ?? []).map((plugin) => {
    if (!Array.isArray(plugin)) return plugin;
    if (plugin[0] === "expo-notifications") return [plugin[0], { ...plugin[1], mode: APNS_ENVIRONMENT }];
    // Without the push entitlement, iOS refuses a Live Activity that asks for a push token. Without
    // push, the app starts a plain one and keeps it current itself.
    if (plugin[0] === "expo-widgets" && PERSONAL_TEAM)
      return [plugin[0], { ...plugin[1], enablePushNotifications: false }];
    return plugin;
  });
  // Expo runs entitlement changes from the last plugin to the first, so the first one has the last word.
  if (PERSONAL_TEAM) plugins.unshift("./plugins/with-personal-team");
  if (APPLE_TEAM_ID) plugins.unshift(["./plugins/with-apple-team", { teamId: APPLE_TEAM_ID }]);
  const extra = { ...config.extra, atelier: { ...config.extra?.atelier, apnsEnvironment: APNS_ENVIRONMENT } };
  const ios = APPLE_TEAM_ID ? { ...config.ios, appleTeamId: APPLE_TEAM_ID } : config.ios;
  const android = existsSync(join(__dirname, GOOGLE_SERVICES_FILE))
    ? { ...config.android, googleServicesFile: GOOGLE_SERVICES_FILE }
    : config.android;
  return { ...config, plugins, extra, ios, android };
};
