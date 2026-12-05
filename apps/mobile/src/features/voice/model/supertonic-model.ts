import { createModelDownload } from "./model-download";
import { SUPERTONIC_MODEL_DIRECTORY, SUPERTONIC_MODEL_FILES } from "./speech-models";
import { speechNative } from "./speech-native";

export const supertonicModel = createModelDownload({
  directory: SUPERTONIC_MODEL_DIRECTORY,
  files: SUPERTONIC_MODEL_FILES,
  unload: async () => {
    await speechNative?.unload();
  },
});

export const useSupertonicModel = supertonicModel.useModel;
