import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/mcp";

export const messages = {
  "error.mcp.redirectByName": "Этот адрес недоступен по имени.",
  "error.mcp.redirectGetOnly": "Этот адрес отвечает только на GET.",
  "error.mcp.redirectNotSignIn": "Этот адрес не относится ко входу.",
  "error.mcp.redirectRefused": "Вход отклонён. Вернитесь в Atelier и повторите попытку.",
  "error.mcp.redirectNoSignIn": "Нет входа, который ждал бы этого. Возможно, он уже завершён.",
  "error.mcp.redirectSignedIn": "Atelier выполнил вход. Это окно можно закрыть.",
  "error.mcp.signInFileUnreadable": "Файл входа MCP не читается.",
  "error.mcp.signInFileTooLarge": "Файл входа MCP слишком большой.",
  "error.mcp.unsupported": "Этот сервер не поддерживает серверы MCP.",
  "error.mcp.signInOnHost": "Войти в сервер MCP можно только в Atelier на компьютере-хосте.",
  "error.mcp.signInAppUnsupported": "Этот сервер не поддерживает приложения входа. Обновите Atelier на хосте.",
  "error.mcp.redirectRelayed": "Atelier отправил вход на сервер. Это окно можно закрыть.",
  "error.mcp.relayEnded": "Этот вход завершён. Начните его снова.",
  "error.mcp.relayNoState":
    "Страница входа сервера не защищает свой обратный адрес, поэтому Atelier не открывает её на этом компьютере.",
  "error.mcp.relayAddressInvalid":
    "Это не тот адрес, которым завершается этот вход. Скопируйте полный адрес из браузера.",
  "error.mcp.redirectNotWaiting":
    "Atelier на этом компьютере не ждёт этот вход. Если вы начали его в веб-приложении Atelier, в приложении на телефоне или на другом компьютере, скопируйте полный адрес этой страницы из адресной строки и вставьте его там в окне входа. Если вы начали его на этом компьютере, вернитесь в Atelier и начните вход заново.",
  "error.mcp.redirectNotSaved": "Вход не завершён. Вернитесь в Atelier, чтобы узнать причину.",
} as const satisfies PartialTranslation<typeof source>;
