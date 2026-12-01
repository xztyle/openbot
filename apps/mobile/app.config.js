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

/** @param {{ config: import('expo/config').ExpoConfig }} context */
module.exports = ({ config }) => {
  const plugins = (config.plugins ?? []).map((plugin) =>
    Array.isArray(plugin) && plugin[0] === "expo-notifications"
      ? [plugin[0], { ...plugin[1], mode: APNS_ENVIRONMENT }]
      : plugin,
  );
  const extra = { ...config.extra, atelier: { ...config.extra?.atelier, apnsEnvironment: APNS_ENVIRONMENT } };
  const android = existsSync(join(__dirname, GOOGLE_SERVICES_FILE))
    ? { ...config.android, googleServicesFile: GOOGLE_SERVICES_FILE }
    : config.android;
  return { ...config, plugins, extra, android };
};
