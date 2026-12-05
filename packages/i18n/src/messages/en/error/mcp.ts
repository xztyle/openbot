import { defineMessages } from "../../../message";

export const messages = defineMessages("error.mcp", {
  "error.mcp.chatUnknown": "This chat is no longer available.",
  "error.mcp.chatConnectionGone": "An app account is unavailable or selected twice. Reload the choices.",
  "error.mcp.chatUnreachable": "This app could not be reached.",
  "error.mcp.chatDenied": "This chat does not allow this app action.",
  // MCP sign-in errors, and the sign-in page in the browser.
  "error.mcp.redirectByName": "This address is not reachable by name.",
  "error.mcp.redirectGetOnly": "This address answers GET only.",
  "error.mcp.redirectNotSignIn": "This address is not part of a sign-in.",
  "error.mcp.redirectRefused": "The sign-in was refused. Go back to Atelier and try again.",
  "error.mcp.redirectNoSignIn": "No sign-in is waiting for this. It may have ended.",
  "error.mcp.redirectSignedIn": "Atelier is signed in. You can close this window.",
  "error.mcp.signInFileUnreadable": "The MCP sign-in file is unreadable.",
  "error.mcp.signInFileTooLarge": "The MCP sign-in file is too large.",
  "error.mcp.unsupported": "MCP servers are not supported by this server.",
  "error.mcp.signInOnHost": "Sign-in to an MCP server works only in Atelier on the host computer.",
  "error.mcp.signInAppUnsupported": "This server does not support sign-in apps. Update Atelier on the host.",
  "error.mcp.redirectRelayed": "Atelier sent the sign-in to the server. You can close this window.",
  "error.mcp.relayEnded": "This sign-in ended. Start it again.",
  "error.mcp.relayNoState":
    "The server's sign-in page does not protect its return address, so Atelier does not open it on this computer.",
  "error.mcp.relayAddressInvalid":
    "This is not the address at the end of this sign-in. Copy the full address from the browser.",
  "error.mcp.redirectNotWaiting":
    "Atelier on this computer is not waiting for this sign-in. If you started it in the Atelier web app, in the phone app or on another computer, copy the full address of this page from the address bar and paste it in the sign-in window there. If you started it on this computer, go back to Atelier and start the sign-in again.",
  "error.mcp.redirectNotSaved": "The sign-in did not finish. Go back to Atelier to see why.",
});
