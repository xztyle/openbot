import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import Constants from "expo-constants";

/**
 * The APNs environment of this build, which the server's relay uses to reach Apple. `app.config.js`
 * sets it with the entitlement (`ATELIER_APNS_ENV`), so the two match. Development builds always get
 * their tokens from the APNs sandbox.
 */
export function pushEnvironment(): "production" | "development" {
  if (__DEV__ || process.env.EXPO_PUBLIC_APP_ENV === "development") return "development";
  const atelier = Constants.expoConfig?.extra?.atelier;
  return isDynamicRecord(atelier) && atelier.apnsEnvironment === "production" ? "production" : "development";
}
