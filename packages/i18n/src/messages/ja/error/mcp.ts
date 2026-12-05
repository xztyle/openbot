import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/mcp";

export const messages = {
  // MCP sign-in errors, and the sign-in page in the browser.
  "error.mcp.redirectByName": "このアドレスには名前でアクセスできません。",
  "error.mcp.redirectGetOnly": "このアドレスは GET のみに応答します。",
  "error.mcp.redirectNotSignIn": "このアドレスはサインインの一部ではありません。",
  "error.mcp.redirectRefused": "サインインが拒否されました。Atelier に戻って、もう一度お試しください。",
  "error.mcp.redirectNoSignIn": "これを待っているサインインはありません。すでに終了した可能性があります。",
  "error.mcp.redirectSignedIn": "Atelier にサインインしました。このウィンドウは閉じてもかまいません。",
  "error.mcp.signInFileUnreadable": "MCP のサインインファイルを読み取れません。",
  "error.mcp.signInFileTooLarge": "MCP のサインインファイルが大きすぎます。",
  "error.mcp.unsupported": "このサーバーは MCP サーバーに対応していません。",
  "error.mcp.signInOnHost": "MCP サーバーへのサインインは、ホストコンピューターの Atelier でのみ行えます。",
  "error.mcp.signInAppUnsupported":
    "このサーバーはサインインアプリに対応していません。ホストの Atelier をアップデートしてください。",
  "error.mcp.redirectRelayed": "Atelier がサインインをサーバーに送信しました。このウィンドウは閉じてかまいません。",
  "error.mcp.relayEnded": "このサインインは終了しました。もう一度開始してください。",
  "error.mcp.relayNoState":
    "サーバーのサインインページは戻り先アドレスを保護していないため、Atelier はこのコンピューターでは開きません。",
  "error.mcp.relayAddressInvalid":
    "これはこのサインインの最後のアドレスではありません。ブラウザーからアドレス全体をコピーしてください。",
  "error.mcp.redirectNotWaiting":
    "このコンピューターの Atelier は、このサインインを待っていません。Atelier の Web アプリ、スマートフォンのアプリ、または別のコンピューターで開始した場合は、アドレスバーからこのページの完全なアドレスをコピーし、そちらのサインイン画面に貼り付けてください。このコンピューターで開始した場合は、Atelier に戻って、もう一度サインインを開始してください。",
  "error.mcp.redirectNotSaved": "サインインは完了しませんでした。Atelier に戻って理由を確認してください。",
} as const satisfies PartialTranslation<typeof source>;
