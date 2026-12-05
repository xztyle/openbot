import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/voice";

export const messages = {
  "error.voice.downloadFailed": "Не удалось загрузить голосовую модель. Повторите попытку.",
  "error.voice.downloadStopped": "Загрузка голосовой модели остановлена.",
  "error.voice.removeBusy": "Дождитесь окончания расшифровки голоса, затем удалите модель.",
  "error.voice.removeFailed": "Не удалось удалить голосовую модель. Повторите попытку.",
  "error.voice.runtimeUnavailable": "Локальная расшифровка голоса недоступна на этой платформе.",
  "error.voice.busy": "Расшифровка голоса уже выполняется.",
  "error.voice.modelUnavailable": "Голосовая модель недоступна.",
  "error.voice.transcriptionTimedOut": "Время расшифровки голоса истекло.",
  "error.voice.prepareRequired":
    "Локальная расшифровка голоса недоступна. Выполните `bun run voice:prepare` и перезапустите Atelier.",
  "error.voice.transcriptionFailed": "Atelier не смог расшифровать эту запись.",
  "error.voice.cloud.keyRequired": "Добавьте API-ключ ElevenLabs в разделе «Настройки» → «Голос».",
  "error.voice.cloud.keyRejected": "ElevenLabs не принял API-ключ. Проверьте ключ в разделе «Настройки» → «Голос».",
  "error.voice.cloud.quotaExceeded": "Квота ElevenLabs исчерпана.",
  "error.voice.cloud.rateLimited": "ElevenLabs перегружен. Повторите попытку чуть позже.",
  "error.voice.cloud.termsRequired": "Примите условия ElevenLabs в своём аккаунте ElevenLabs и повторите попытку.",
  "error.voice.cloud.streamEnded": "Передача диктовки прервалась. Запишите ещё раз.",
  "error.voice.cloud.tooLong": "Запись слишком длинная.",
  "error.voice.cloud.keySaveFailed": "Не удалось сохранить API-ключ ElevenLabs.",
  "error.voice.speech.runtimeUnavailable": "Локальный синтез речи недоступен на этой платформе.",
  "error.voice.speech.modelRequired": "Скачайте модель синтеза речи в разделе «Настройки» → «Голос».",
  "error.voice.speech.timedOut": "Время чтения ответа вслух истекло.",
  "error.voice.speech.failed": "Atelier не смог прочитать ответ вслух.",
  "error.voice.recordingNotKept": "Atelier не смог сохранить голосовую запись.",
  "error.voice.videoModelMissing":
    "В разделе «Настройки» → «Голос» не настроена модель распознавания речи для записей.",
  "error.voice.videoModelMissingServer":
    "На этом сервере не настроена модель распознавания речи. Владелец или администратор может настроить модель в настройках сервера, в разделе «Распознавание речи».",
  "error.voice.speech.providerFailed": "{provider} не отправил аудио. Попробуйте ещё раз.",
  "error.voice.speech.providerRefused": "{provider} отказался создать аудио: {reason}",
  "error.voice.speech.providerUnreachable": "Не удалось подключиться к {provider}. Проверьте подключение.",
  "error.voice.live.timedOut": "Живой голос Codex не запустился вовремя. Попробуйте ещё раз.",
  "error.voice.live.failed": "Живой голос остановлен: {reason}",
  "error.voice.live.disconnected": "Живой голос отключён.",
  "error.voice.live.connectionLost": "Живой голос потерял соединение. Включите микрофон, чтобы запустить его снова.",
  "error.voice.live.startFailed":
    "Не удалось запустить живой голос. Повторите попытку позже или выключите живой голос в Настройках, чтобы говорить голосом. Причина: {reason}",
  "error.voice.live.hostFailed":
    "Сервер не смог запустить живой голос. Если на нём старая версия Atelier, попросите владельца обновить Atelier на этом компьютере, затем попробуйте снова. Или выключите живой голос в Настройках, чтобы говорить голосом.",
  "error.voice.live.signIn": "Войдите в Codex с аккаунтом ChatGPT, чтобы использовать живой голос.",
  "error.voice.live.chooseAccount":
    "Этот аккаунт ChatGPT не может использовать живой голос. В разделе Настройки → Голос выберите аккаунт, тариф которого включает голос.",
  "error.voice.live.unavailable":
    "OpenAI не удалось запустить живой голос. Проблема на стороне OpenAI. Повторите попытку позже.",
  "error.voice.live.refused":
    "Запуск живого голоса отклонён на стороне OpenAI. Повторите попытку позже или выключите живой голос в Настройках, чтобы говорить голосом.",
  "error.voice.live.off": "Живой голос Codex выключен. Включите его в Настройки → Голос.",
  "error.voice.server.routeOff": "Голосовой сервер не настроен для этого. Проверьте Настройки → Голос.",
  "error.voice.server.keyRefused": "{host} отклонил ключ API.",
  "error.voice.server.invalidAnswer": "{host} отправил ответ, несовместимый с OpenAI.",
  "error.voice.server.invalidAudio":
    "{host} отправил аудио, которое Atelier не может воспроизвести. Используйте сервер, отправляющий WAV.",
  "error.voice.server.tooLarge": "Ответ от {host} слишком большой.",
  "error.voice.server.modelUnsupported":
    "{host} не может распознавать речь с моделью {model}. В Настройки → Голос выберите другую модель диктовки для голосового сервера.",
  "error.voice.host.preparing": "Сервер скачивает модель распознавания речи. Попробуйте снова через несколько минут.",
  "error.voice.host.notSetUp":
    "Распознавание речи не настроено на этом сервере. Попросите владельца настроить его в разделе «Настройки» → «Голос».",
  "error.voice.host.invalidRecording": "Запись недействительна. Запишите снова.",
  "error.voice.host.tooLong": "Запись слишком длинная. Говорите не дольше 2 минут.",
} as const satisfies PartialTranslation<typeof source>;
