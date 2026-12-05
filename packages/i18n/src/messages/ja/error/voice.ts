import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/voice";

export const messages = {
  "error.voice.downloadFailed": "音声モデルをダウンロードできませんでした。もう一度お試しください。",
  "error.voice.downloadStopped": "音声モデルのダウンロードを停止しました。",
  "error.voice.removeBusy": "音声文字起こしが終わってから、モデルを削除してください。",
  "error.voice.removeFailed": "音声モデルを削除できませんでした。もう一度お試しください。",
  "error.voice.runtimeUnavailable": "このプラットフォームではローカル音声文字起こしを使用できません。",
  "error.voice.busy": "音声文字起こしはすでに実行中です。",
  "error.voice.modelUnavailable": "音声モデルを使用できません。",
  "error.voice.transcriptionTimedOut": "音声文字起こしがタイムアウトしました。",
  "error.voice.prepareRequired":
    "ローカル音声文字起こしを使用できません。`bun run voice:prepare` を実行し、Atelier を再起動してください。",
  "error.voice.transcriptionFailed": "Atelier はこの録音を文字起こしできませんでした。",
  "error.voice.cloud.keyRequired": "設定 → 音声 で ElevenLabs の API キーを追加してください。",
  "error.voice.cloud.keyRejected":
    "ElevenLabs が API キーを受け付けませんでした。設定 → 音声 でキーを確認してください。",
  "error.voice.cloud.quotaExceeded": "ElevenLabs の利用枠を使い切りました。",
  "error.voice.cloud.rateLimited": "ElevenLabs が混み合っています。しばらくしてからもう一度お試しください。",
  "error.voice.cloud.termsRequired": "ElevenLabs のアカウントで利用規約に同意してから、もう一度お試しください。",
  "error.voice.cloud.streamEnded": "音声入力の送信が終了しました。もう一度録音してください。",
  "error.voice.cloud.tooLong": "録音が長すぎます。",
  "error.voice.cloud.keySaveFailed": "ElevenLabs の API キーを保存できませんでした。",
  "error.voice.speech.runtimeUnavailable": "このプラットフォームではローカル音声合成を利用できません。",
  "error.voice.speech.modelRequired": "設定 → 音声 で音声合成モデルをダウンロードしてください。",
  "error.voice.speech.timedOut": "返信の読み上げがタイムアウトしました。",
  "error.voice.speech.failed": "Atelier は返信を読み上げられませんでした。",
  "error.voice.recordingNotKept": "Atelier は音声録音を保存できませんでした。",
  "error.voice.videoModelMissing": "設定 → 音声 で録音用の音声認識モデルが設定されていません。",
  "error.voice.videoModelMissingServer":
    "このサーバーには音声認識モデルが設定されていません。オーナーまたは管理者が、サーバーの設定の「音声認識」でモデルを設定できます。",
  "error.voice.speech.providerFailed": "{provider} から音声が送信されませんでした。もう一度お試しください。",
  "error.voice.speech.providerRefused": "{provider} が音声の作成を拒否しました: {reason}",
  "error.voice.speech.providerUnreachable": "{provider} に接続できませんでした。接続を確認してください。",
  "error.voice.live.timedOut": "Codex ライブ音声が時間内に開始しませんでした。もう一度お試しください。",
  "error.voice.live.failed": "ライブ音声が停止しました: {reason}",
  "error.voice.live.disconnected": "ライブ音声の接続が切れました。",
  "error.voice.live.connectionLost": "ライブ音声の接続が切れました。マイクのミュートを解除すると再開します。",
  "error.voice.live.startFailed":
    "ライブ音声を開始できませんでした。しばらくしてからもう一度お試しいただくか、設定 でライブ音声をオフにして音声で話してください。理由: {reason}",
  "error.voice.live.hostFailed":
    "サーバーがライブ音声を開始できませんでした。サーバーの Atelier が古いバージョンの場合は、オーナーにそのコンピューターの Atelier を更新するよう依頼してから、もう一度お試しください。または、設定 でライブ音声をオフにして音声で話してください。",
  "error.voice.live.signIn": "ライブ音声を使うには、ChatGPT アカウントで Codex にサインインしてください。",
  "error.voice.live.chooseAccount":
    "この ChatGPT アカウントではライブ音声を使えません。設定 → 音声で、プランに音声が含まれるアカウントを選んでください。",
  "error.voice.live.unavailable":
    "OpenAI がライブ音声を開始できませんでした。OpenAI 側の問題です。しばらくしてからもう一度お試しください。",
  "error.voice.live.refused":
    "OpenAI がライブ音声の開始を拒否しました。しばらくしてからもう一度お試しいただくか、設定 でライブ音声をオフにして音声で話してください。",
  "error.voice.live.off": "Codex ライブ音声はオフです。設定 → 音声 でオンにしてください。",
  "error.voice.server.routeOff": "音声サーバーがこれに対応していません。設定 → 音声 を確認してください。",
  "error.voice.server.keyRefused": "{host} が API キーを拒否しました。",
  "error.voice.server.invalidAnswer": "{host} から OpenAI 互換の応答が返されませんでした。",
  "error.voice.server.invalidAudio":
    "{host} から Atelier で再生できない音声が送信されました。WAV を送信するサーバーを使ってください。",
  "error.voice.server.tooLarge": "{host} からの応答が大きすぎます。",
  "error.voice.server.modelUnsupported":
    "{host} は {model} で文字起こしできません。設定 → 音声 で、音声サーバーの別の音声入力モデルを選んでください。",
  "error.voice.host.preparing": "サーバーが音声認識モデルをダウンロードしています。数分後にもう一度お試しください。",
  "error.voice.host.notSetUp":
    "このサーバーでは音声認識が設定されていません。所有者に 設定 → 音声 で設定するよう依頼してください。",
  "error.voice.host.invalidRecording": "録音が無効です。もう一度録音してください。",
  "error.voice.host.tooLong": "録音が長すぎます。2 分以内で話してください。",
} as const satisfies PartialTranslation<typeof source>;
