const { withXcodeProject } = require("expo/config-plugins");

// `expo-widgets` and `expo-sharing` each add a group with a file named `Info.plist`. The `xcode`
// package finds an existing reference by its path, so the second group gets the first group's
// reference, and Xcode refuses to open a project where one reference is in two groups. This plugin
// gives every later group its own reference to the file in its own folder. The build itself reads
// `INFOPLIST_FILE`, so only the project navigator changes.

/** @param {Record<string, any>} section */
const entries = (section) => Object.entries(section ?? {}).filter(([key]) => !key.endsWith("_comment"));

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = (config) =>
  withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const objects = project.hash.project.objects;
    const files = objects.PBXFileReference ?? {};
    const owners = new Set();
    for (const [, group] of entries(objects.PBXGroup)) {
      for (const child of group.children ?? []) {
        if (!files[child.value]) continue;
        if (!owners.has(child.value)) {
          owners.add(child.value);
          continue;
        }
        const uuid = project.generateUuid();
        files[uuid] = { ...files[child.value] };
        files[`${uuid}_comment`] = files[`${child.value}_comment`];
        child.value = uuid;
        owners.add(uuid);
      }
    }
    return mod;
  });
