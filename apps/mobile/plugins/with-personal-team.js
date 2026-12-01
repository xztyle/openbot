const { withEntitlementsPlist } = require("expo/config-plugins");

// A free Apple ID signs with a Personal Team, and Apple refuses to make a profile for an app that asks
// for Push Notifications or Time Sensitive Notifications on such a team. This plugin removes both
// entitlements, so the app installs on the owner's phone from Xcode without a paid membership. Such a
// build gets no notifications from the server; the reminders that the app schedules itself still work.
// `app.config.js` adds it only when `ATELIER_PERSONAL_TEAM=1`.

const REFUSED = ["aps-environment", "com.apple.developer.usernotifications.time-sensitive"];

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = (config) =>
  withEntitlementsPlist(config, (mod) => {
    for (const key of REFUSED) delete mod.modResults[key];
    return mod;
  });
