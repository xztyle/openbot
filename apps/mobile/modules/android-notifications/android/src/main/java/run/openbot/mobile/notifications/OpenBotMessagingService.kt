package run.openbot.mobile.notifications

import android.net.Uri
import android.os.Bundle
import android.os.ResultReceiver
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.enums.NotificationPriority
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.triggers.ChannelAwareTrigger
import expo.modules.notifications.notifications.triggers.DateTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.service.NotificationsService
import java.util.Date
import java.util.UUID

/**
 * Receives the notifications of OpenBot hosts from Firebase Cloud Messaging, also while the app does
 * not run. A host sends the agent name and the text through the OpenBot relay and Google, sealed with
 * keys that only this phone and the host know, so the relay and Google see the app name only. This
 * service opens the seal (`SealedNotification`) and gives the notification to `expo-notifications`,
 * which shows it, or asks the app first when the app is on screen. A tap then reaches the app as on
 * iOS. A notification that no key opens shows the app name only, so a host credential alone cannot
 * make the phone show its own text.
 *
 * The relay sends a data message with `sealed` and, unless the notification is silent, `sound`
 * (`android-notification-relay.ts` in the account service). When `kind == "resolved"` or
 * `silent == "1"`, this service cancels matching local reminders and notifications silently without
 * showing an alert. Other messages go to `expo-notifications`.
 */
class OpenBotMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val sealed = remoteMessage.data["sealed"]
    if (sealed == null) {
      super.onMessageReceived(remoteMessage)
      return
    }
    val silent = remoteMessage.data["silent"] == "1"
    val sound = remoteMessage.data["sound"]
    val opened = SealedNotification.open(this, sealed)
    if (opened != null && opened.kind == RESOLVED_KIND) {
      cancelReminders(opened)
      return
    }
    if (silent) return
    val identifier = remoteMessage.messageId ?: UUID.randomUUID().toString()
    val request = NotificationRequest(identifier, content(opened, sound), ChannelAwareTrigger(channelId(sound)))
    val sent = remoteMessage.sentTime
    NotificationsService.receive(this, Notification(request, if (sent > 0) Date(sent) else Date()))
    if (opened != null && waitsForOwner(opened.kind)) scheduleReminders(opened, sound)
  }

  /**
   * Cancels scheduled reminders and presented notifications that match a resolved request.
   * Covers both app-scheduled reminders (`needs-you:`) and native reminders (`native-needs-you:`).
   */
  private fun cancelReminders(resolved: OpenedNotification) {
    NotificationsService.getAllScheduledNotifications(
      this,
      object : ResultReceiver(null) {
        override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
          if (resultCode != NotificationsService.SUCCESS_CODE || resultData == null) return
          @Suppress("DEPRECATION")
          val requests = resultData.getParcelableArrayList<NotificationRequest>(
            NotificationsService.NOTIFICATION_REQUESTS_KEY,
          ) ?: return
          val matching = requests.mapNotNull { request ->
            if (matchesResolved(request, resolved)) request.identifier else null
          }
          if (matching.isNotEmpty()) {
            NotificationsService.removeScheduledNotifications(this@OpenBotMessagingService, matching)
          }
        }
      },
    )
    NotificationsService.getAllPresented(
      this,
      object : ResultReceiver(null) {
        override fun onReceiveResult(resultCode: Int, resultData: Bundle?) {
          if (resultCode != NotificationsService.SUCCESS_CODE || resultData == null) return
          @Suppress("DEPRECATION")
          val presented = resultData.getParcelableArrayList<Notification>(
            NotificationsService.NOTIFICATIONS_KEY,
          ) ?: return
          val matching = presented.mapNotNull { notification ->
            val request = notification.notificationRequest
            if (matchesResolved(request, resolved)) request.identifier else null
          }
          if (matching.isNotEmpty()) {
            NotificationsService.dismiss(this@OpenBotMessagingService, matching.toTypedArray())
          }
        }
      },
    )
  }

  /**
   * A request that waits for the owner (a question, a chat card, an approval, a browser step) gets
   * reminders until the app runs again and plans its own from the host's list
   * (`needs-you-reminders.ts`), which replaces these (ids that start with `native-needs-you:`). They go
   * through the scheduler of `expo-notifications`, so the app sees and removes them.
   */
  private fun scheduleReminders(opened: OpenedNotification, sound: String?) {
    val base = if (opened.requestId != null) {
      "$REMINDER_PREFIX${opened.serverId}:${opened.agentId}:${opened.requestId}"
    } else {
      "$REMINDER_PREFIX${opened.serverId}:${opened.agentId}:${opened.kind}"
    }
    val now = System.currentTimeMillis()
    val quiet = QuietHours.load(this)
    val used = mutableSetOf<Long>()
    REMINDER_OFFSETS_MINUTES.forEachIndexed { index, minutes ->
      var fireAt = now + minutes * 60_000L
      if (quiet != null) fireAt = quiet.after(fireAt)
      val minute = fireAt / 60_000L
      if (!used.add(minute)) return@forEachIndexed
      val content = content(opened, sound, NEEDS_YOU_CATEGORY)
      val trigger = DateTrigger(channelId(sound), fireAt)
      NotificationsService.schedule(this, NotificationRequest("$base:$index", content, trigger))
    }
  }

  private fun content(opened: OpenedNotification?, sound: String?, category: String? = null): NotificationContent {
    val builder = NotificationContent.Builder()
      .setTitle(opened?.title ?: APP_NAME)
      .setText(opened?.body)
      .setSubtitle(opened?.serverName)
      .setPriority(NotificationPriority.HIGH)
      .setAutoDismiss(true)
    // `expo-notifications` gives the app this object as the notification data.
    if (opened != null) builder.setBody(opened.data())
    if (category != null) builder.setCategoryId(category)
    // Android 8 and later play the sound of the channel. Earlier versions play the sound of the content.
    when {
      sound == null -> builder.setSound(null).setVibrationPattern(null)
      SOUND_RESOURCES.containsKey(sound) ->
        builder.setSound(Uri.parse("android.resource://$packageName/raw/${SOUND_RESOURCES.getValue(sound)}"))
    }
    return builder.build()
  }

  companion object {
    /** The title until the app opens the seal. A brand name, so it is the same in every language. */
    private const val APP_NAME = "Atelier"

    /** The reminders of a request, in minutes after the push: the app's first steps. */
    private val REMINDER_OFFSETS_MINUTES = listOf(5L, 15L, 30L, 60L, 120L, 240L, 360L)
    private const val REMINDER_PREFIX = "native-needs-you:"
    private const val APP_REMINDER_PREFIX = "needs-you:"
    private const val RESOLVED_KIND = "resolved"
    /** The Open button that the app registers (`NEEDS_YOU_CATEGORIES.open`). */
    private const val NEEDS_YOU_CATEGORY = "atelier.needs-you"

    private fun waitsForOwner(kind: String): Boolean = kind == "input" || kind == "approval" || kind == "browser"

    private fun matchesResolved(request: NotificationRequest, resolved: OpenedNotification): Boolean {
      val data = request.content.body
      if (data != null && data.opt("serverId") == resolved.serverId) {
        val dataRequestId = data.opt("requestId") as? String
        if (resolved.requestId != null && dataRequestId != null) {
          return dataRequestId == resolved.requestId
        }
        val dataKind = data.opt("kind") as? String ?: ""
        if (dataRequestId == null && resolved.agentId.isNotEmpty() && data.opt("agentId") == resolved.agentId) {
          return waitsForOwner(dataKind)
        }
      }
      val requestId = resolved.requestId ?: return false
      val identifier = request.identifier
      if (identifier.startsWith("$APP_REMINDER_PREFIX${resolved.serverId}:") && identifier.contains(":$requestId:")) {
        return true
      }
      if (identifier.startsWith("$REMINDER_PREFIX${resolved.serverId}:${resolved.agentId}:$requestId:")) {
        return true
      }
      return false
    }

    /** The sounds of `NOTIFICATION_SOUND_FILES`, as `with-notification-sounds.js` names their copies. */
    private val SOUND_RESOURCES = mapOf(
      "openbot" to "openbot_task",
      "warm" to "openbot_warm",
      "mech" to "openbot_mech",
      "bubble" to "openbot_bubble",
      "press" to "openbot_press",
    )

    /** The channel of each sound, which the app creates (`android-notification-channels.ts`). */
    private fun channelId(sound: String?): String = when {
      sound == null -> "openbot.sound.none"
      SOUND_RESOURCES.containsKey(sound) -> "openbot.sound.$sound"
      else -> "openbot.sound.default"
    }
  }
}
