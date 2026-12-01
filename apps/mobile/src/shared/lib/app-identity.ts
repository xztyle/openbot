import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import Constants from "expo-constants";

/**
 * The identity of the Atelier app. `app.json` names the same values for the native build: the App
 * Group of the app and its extensions (Live Activity widget, Notification Service Extension, share
 * extension), and the server that the first screen suggests.
 */
export const APP_GROUP = "group.com.delynith.atelier";

/** The server address the sign-in screen suggests, from `expo.extra.atelier.defaultServer`. */
export function defaultServerAddress(): string {
  const atelier = Constants.expoConfig?.extra?.atelier;
  return isDynamicRecord(atelier) && isString(atelier.defaultServer) ? atelier.defaultServer : "";
}
