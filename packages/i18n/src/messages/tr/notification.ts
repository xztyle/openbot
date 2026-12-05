import type { PartialTranslation } from "../../message";
import type { messages as source } from "../en/notification";

export const messages = {
  "notification.needsInput": "Girdinize ihtiyaç duyuyor.",
  "notification.needsApproval": "Onayınıza ihtiyaç duyuyor.",
  "notification.needsBrowserStep": "Tarayıcıda bir adımı tamamlamanız gerekiyor.",
  "notification.needsApprovalFor": "Onayınıza ihtiyaç duyuyor: {action}",
  "notification.finished": "Çalışmayı tamamladı.",
  // A workflow step that waits for a person to approve or reject it.
  "notification.workflowApproval": "Bir adım onayınızı bekliyor.",
  // A workflow output step that tells the user its result.
  "notification.workflowOutput": "Bir iş akışının yeni bir sonucu var.",
  "notification.failed": "Bir hatayla durdu.",
  "notification.channelTitle": "{channel} kanalında {agent}",
  "notification.teammateTitle": "{agent}: {teammate} sizi bekliyor",
  "notification.channelMessage": "Bir mesaj gönderdi.",
  "notification.conversationTitle": "{conversation} içinde {author}",
  "notification.mentionedYou": "Sizden bahsetti.",
  "notification.directMessage": "Size bir mesaj gönderdi.",
  "notification.threadReply": "Takip ettiğiniz bir konuda yanıt verdi.",
  "notification.newMessages": { other: "{count} yeni mesaj." },
  "notification.usageLimit.title": "{provider} hesabı sınırına ulaştı",
  "notification.usageLimit.body": {
    one: "{count} ajan bekliyor. Atelier daha sonra tekrar deneyecek.",
    other: "{count} ajan bekliyor. Atelier daha sonra tekrar deneyecek.",
  },
  "notification.usageLimit.bodyResets": {
    one: "{count} ajan bekliyor. Sıfırlanma: {reset}.",
    other: "{count} ajan bekliyor. Sıfırlanma: {reset}.",
  },
  "notification.test": "Bildirimler çalışıyor.",
  "notification.welcome": "Bir ajanın size ihtiyacı olduğunda Atelier burada bildirecektir.",
  "notification.toast.region": "Bildirimler",
  "notification.toast.close": "Bildirimi kapat",
  "notification.digest.title": { one: "Ajanlarınızdan {count} güncelleme", other: "Ajanlarınızdan {count} güncelleme" },
  "notification.digest.fromOne": "{agent} tarafından.",
  "notification.digest.fromMany": {
    one: "{agent} ve {count} diğer ajan tarafından.",
    other: "{agent} ve {count} diğer ajan tarafından.",
  },
  "notification.homeAssistant.backupAlert": "Yedekleme uyarısı.",
  "notification.homeAssistant.opsAlert": "Sunucu uyarısı.",
  "notification.machineAlert.disk": "{server}: disk {percent} dolu",
  "notification.machineAlert.memory": "{server}: bellek {percent} kullanımda",
  "notification.machineAlert.cpu": "{server}: CPU {percent} meşgul",
  "notification.machineAlert.body": "{level} uyarı seviyesi aşıldı. Sunucu ayarları > Depolama bölümüne bakın.",
} as const satisfies PartialTranslation<typeof source>;
