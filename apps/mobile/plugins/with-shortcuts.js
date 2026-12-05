const fs = require("node:fs");
const path = require("node:path");
const { IOSConfig, withDangerousMod, withXcodeProject } = require("expo/config-plugins");

// Adds Atelier's shortcuts (List Agents, Send Message, Open Agent and Talk to Agent) to the iOS app
// target. The Swift files in `shortcuts/` hold the App Intents, their snippets and the
// `AppShortcutsProvider`. They live in the app target rather than in the pod of `modules/shortcuts`
// because Xcode reads an app's shortcuts from the app target at build time.
//
// The intents read the directory that the app writes to the Atelier App Group
// (`src/features/shortcuts/model/shortcut-directory.ts`). `expo-widgets` and `with-share-target`
// already add the App Group entitlement, so this plugin adds none.

const SOURCE_DIRECTORY = path.join(__dirname, "shortcuts");
const SOURCES = [
  "ShortcutData.swift",
  "ShortcutIntents.swift",
  "ShortcutSnippets.swift",
  "ShortcutVoiceActivity.swift",
];

/** @type {import('expo/config-plugins').ConfigPlugin} */
const withShortcutFiles = (config) =>
  withDangerousMod(config, [
    "ios",
    (mod) => {
      const directory = path.join(mod.modRequest.platformProjectRoot, mod.modRequest.projectName ?? "");
      for (const file of SOURCES) fs.copyFileSync(path.join(SOURCE_DIRECTORY, file), path.join(directory, file));
      return mod;
    },
  ]);

/**
 * Adds the Swift files to the sources of the app target. A project that already has a file keeps
 * it, so `prebuild --no-clean` adds nothing twice.
 *
 * @type {import('expo/config-plugins').ConfigPlugin}
 */
const withShortcutProject = (config) =>
  withXcodeProject(config, (mod) => {
    const projectName = mod.modRequest.projectName;
    if (!projectName) throw new Error("The shortcuts need the name of the Xcode project.");
    for (const file of SOURCES) {
      const filepath = `${projectName}/${file}`;
      if (mod.modResults.hasFile(filepath)) continue;
      mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
        filepath,
        groupName: projectName,
        project: mod.modResults,
      });
    }
    return mod;
  });

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = (config) => withShortcutProject(withShortcutFiles(config));
