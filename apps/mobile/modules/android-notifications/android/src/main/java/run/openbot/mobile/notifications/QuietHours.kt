package run.openbot.mobile.notifications

import android.content.Context
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.Calendar
import java.util.GregorianCalendar
import java.util.TimeZone

/**
 * The owner's quiet hours, as the app writes them into its files folder (`needs-you-quiet.json` in
 * `quiet-hours-file.android.ts`). Matches `QuietHours` in `NotificationService.swift` on iOS.
 */
internal class QuietHours private constructor(
  private val start: Int,
  private val end: Int,
  private val timeZone: TimeZone,
) {
  /** `epochMs`, or the end of the quiet hours that hold it. */
  fun after(epochMs: Long): Long {
    val calendar = GregorianCalendar(timeZone)
    calendar.timeInMillis = epochMs
    val minute = calendar.get(Calendar.HOUR_OF_DAY) * 60 + calendar.get(Calendar.MINUTE)
    val inside = if (start < end) {
      minute >= start && minute < end
    } else {
      minute >= start || minute < end
    }
    if (!inside) return epochMs
    val waitMinutes = (end - minute + 24 * 60) % (24 * 60)
    return epochMs + waitMinutes * 60_000L
  }

  companion object {
    private const val QUIET_FILE = "needs-you-quiet.json"

    fun load(context: Context): QuietHours? {
      val json = try {
        JSONObject(File(context.filesDir, QUIET_FILE).readText(Charsets.UTF_8))
      } catch (error: IOException) {
        return null
      } catch (error: JSONException) {
        return null
      }
      if (json.opt("enabled") != true) return null
      val start = (json.opt("start") as? String)?.let(::minutes) ?: return null
      val end = (json.opt("end") as? String)?.let(::minutes) ?: return null
      if (start == end) return null
      val zone = resolveTimeZone(json.opt("timeZone") as? String)
      return QuietHours(start, end, zone)
    }

    private fun minutes(clock: String): Int? {
      val parts = clock.split(":")
      if (parts.size != 2) return null
      val hour = parts[0].toIntOrNull() ?: return null
      val minute = parts[1].toIntOrNull() ?: return null
      if (hour !in 0..23 || minute !in 0..59) return null
      return hour * 60 + minute
    }

    private fun resolveTimeZone(id: String?): TimeZone {
      if (id.isNullOrBlank()) return TimeZone.getDefault()
      if (id == "GMT" || id == "UTC") return TimeZone.getTimeZone(id)
      val zone = TimeZone.getTimeZone(id)
      // Java falls back to GMT for unrecognized IDs; match iOS by falling back to the device zone.
      return if (zone.id == "GMT" && !id.startsWith("GMT")) TimeZone.getDefault() else zone
    }
  }
}
