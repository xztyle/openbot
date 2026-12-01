const { withXcodeProject } = require("expo/config-plugins");

// Expo sets `ios.appleTeamId` on the app target, and `expo-widgets` and the notification service copy
// it, but `expo-sharing` does not. This plugin gives every target that makes a bundle the same team, so
// Xcode signs the app and all its extensions with no team chosen by hand.
// `app.config.js` adds it only when `ATELIER_APPLE_TEAM_ID` is set.

/** @type {import('expo/config-plugins').ConfigPlugin<{ teamId: string }>} */
module.exports = (config, { teamId }) =>
  withXcodeProject(config, (mod) => {
    const sections = mod.modResults.pbxXCBuildConfigurationSection();
    for (const [key, section] of Object.entries(sections)) {
      if (key.endsWith("_comment") || !section.buildSettings?.PRODUCT_BUNDLE_IDENTIFIER) continue;
      section.buildSettings.DEVELOPMENT_TEAM = teamId;
    }
    return mod;
  });
