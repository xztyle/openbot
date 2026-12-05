import type { PartialTranslation } from "../../../message";
import type { messages as source } from "../../en/error/mcp";

export const messages = {
  // MCP oturum açma hataları ve tarayıcıdaki oturum açma sayfası.
  "error.mcp.redirectByName": "Bu adrese adıyla ulaşılamıyor.",
  "error.mcp.redirectGetOnly": "Bu adres yalnızca GET isteklerine yanıt verir.",
  "error.mcp.redirectNotSignIn": "Bu adres bir oturum açma işleminin parçası değil.",
  "error.mcp.redirectRefused": "Oturum açma reddedildi. Atelier'ye geri dönün ve tekrar deneyin.",
  "error.mcp.redirectNoSignIn": "Bunun için bekleyen bir oturum açma işlemi yok. Sona ermiş olabilir.",
  "error.mcp.redirectSignedIn": "Atelier oturumu açıldı. Bu pencereyi kapatabilirsiniz.",
  "error.mcp.signInFileUnreadable": "MCP oturum açma dosyası okunamıyor.",
  "error.mcp.signInFileTooLarge": "MCP oturum açma dosyası çok büyük.",
  "error.mcp.unsupported": "MCP sunucuları bu sunucu tarafından desteklenmiyor.",
  "error.mcp.signInOnHost": "Bir MCP sunucusunda oturum açma yalnızca ana makinedeki Atelier'de çalışır.",
  "error.mcp.signInAppUnsupported":
    "Bu sunucu oturum açma uygulamalarını desteklemiyor. Ana makinedeki Atelier'yi güncelleyin.",
  "error.mcp.redirectRelayed": "Atelier oturum açmayı sunucuya gönderdi. Bu pencereyi kapatabilirsiniz.",
  "error.mcp.relayEnded": "Bu oturum açma sona erdi. Yeniden başlatın.",
  "error.mcp.relayNoState":
    "Sunucunun oturum açma sayfası dönüş adresini korumuyor, bu yüzden Atelier onu bu bilgisayarda açmaz.",
  "error.mcp.relayAddressInvalid": "Bu, bu oturum açmanın sonundaki adres değil. Tarayıcıdan tam adresi kopyalayın.",
  "error.mcp.redirectNotWaiting":
    "Bu bilgisayardaki Atelier bu oturum açma işlemini beklemiyor. İşlemi Atelier web uygulamasında, telefon uygulamasında veya başka bir bilgisayarda başlattıysanız, bu sayfanın tam adresini adres çubuğundan kopyalayın ve oradaki oturum açma penceresine yapıştırın. İşlemi bu bilgisayarda başlattıysanız, Atelier'ye dönün ve oturum açmayı yeniden başlatın.",
  "error.mcp.redirectNotSaved": "Oturum açma tamamlanmadı. Nedenini görmek için Atelier'ye dönün.",
} as const satisfies PartialTranslation<typeof source>;
