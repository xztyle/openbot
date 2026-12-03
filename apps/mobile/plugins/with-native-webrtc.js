const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const MEDIA_PROJECTION_SERVICE = "com.oney.WebRTCModule.MediaProjectionService";

/**
 * Configures native WebRTC for data-channel transport without requesting media permissions.
 *
 * `react-native-webrtc` declares `MediaProjectionService` with `foregroundServiceType="mediaProjection"`
 * in its Android library manifest. Atelier uses WebRTC data channels only, never screen capture, so we
 * strip that service at manifest-merge time to avoid declaring an unused foreground service on Android.
 *
 * @type {import('expo/config-plugins').ConfigPlugin}
 */
const withNativeWebRtc = (config) =>
  withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    manifest.$ = manifest.$ ?? {};
    if (!manifest.$["xmlns:tools"]) {
      manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    }
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.service = application.service ?? [];
    const existing = application.service.find((entry) => entry.$?.["android:name"] === MEDIA_PROJECTION_SERVICE);
    if (existing) {
      existing.$["tools:node"] = "remove";
    } else {
      application.service.push({
        $: {
          "android:name": MEDIA_PROJECTION_SERVICE,
          "tools:node": "remove",
        },
      });
    }
    return mod;
  });

module.exports = withNativeWebRtc;
