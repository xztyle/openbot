# Notifications through Home Assistant

An iPhone app signed with a free Apple ID gets no Apple push (see
[mobile-finish.md](mobile-finish.md)). The host can
send the owner's notifications and a Live Activity through the free Home Assistant companion app
instead. The code is `src/main/home-assistant-relay.ts`.

## What the phone gets

| When | What |
| --- | --- |
| A **chat card** waits (a question, a decision, an approval, a browser step: it stops the agent) | A time-sensitive notification, "An agent is waiting for your answer.", then reminders |
| A **pinned card** waits (a Motion ticket) | A notification, "A task is waiting for your review.", then reminders |
| A card is answered anywhere | Its notification goes; reminders stop |
| Cards wait or agents work | A Live Activity on the Lock Screen and in the Dynamic Island: "1 needs you · 3 working" (dark) or "3 working" with a bar (light) |
| Nothing waits and nothing works | The Live Activity ends |

The text holds **counts and fixed phrases only**. Home Assistant sends it through Google's Firebase
without end-to-end encryption, so `home-assistant-content.ts` takes numbers, never an agent, a card or
a message. A tap on a notification opens the Atelier app. A tap on the Live Activity opens the Home
Assistant app (Home Assistant decides this).

Rings wait while the owner used Atelier in the last 10 minutes, and during the owner's quiet hours and focus. The Live Activity changes without a sound in quiet hours.
Home Assistant takes 500 pushes a day per phone; the Live Activity uses at most 300 of them, at most
one change a minute while only the working agents change.

## Set it up

1. Run Home Assistant 2026.7 or newer where the host can reach it, and give the phone a public address
   without Cloudflare Access (the app cannot pass Access; use Home Assistant's own login with
   two-step codes).
2. Install the Home Assistant app on the phone, sign in, allow notifications, and in iOS allow Live
   Activities for it ("Allow always").
3. In Home Assistant: your profile › Security › Long-lived access tokens › Create token.
4. In the host's environment, then restart the host (a self-hosted server: `/opt/OpenBot/hosted/openbot.env`
   and `sudo openbot restart`; a Docker instance: its `.env` file, see [docker.md](docker.md)):

   ```bash
   OPENBOT_HOME_ASSISTANT_URL=http://172.29.30.21:8123   # as the host reaches it
   OPENBOT_HOME_ASSISTANT_NOTIFY=mobile_app_iphone_de_alejandro   # comma-separated, one per phone
   OPENBOT_HOME_ASSISTANT_TOKEN=<the token>               # a host secret: agents never see it
   OPENBOT_HOME_ASSISTANT_LANGUAGE=es                     # optional; the server's language otherwise
   ```

   The notify actions are in Home Assistant › Developer tools › Actions (`notify.mobile_app_…`).

The relay is off while any of the first three is missing. A wrong value is logged once at start.

## Change the schedules

Minutes after a card starts to wait, and the minutes between rings after the last one (`0` stops
them). Reminders stop after 24 hours.

| Setting | Default |
| --- | --- |
| `OPENBOT_HOME_ASSISTANT_CHAT_CARDS` | `0,5,15,30,60` |
| `OPENBOT_HOME_ASSISTANT_CHAT_CARDS_REPEAT` | `120` |
| `OPENBOT_HOME_ASSISTANT_PINNED_CARDS` | `0,30,120` |
| `OPENBOT_HOME_ASSISTANT_PINNED_CARDS_REPEAT` | `240` |

## Check it

`bun scripts/home-assistant-relay-e2e.ts` runs the relay against a fake Home Assistant and writes
`.openbot-build/home-assistant-relay-e2e/report.json`. It checks both schedules, the holds for presence
and quiet hours, the Live Activity and its throttle, and that no request carries a name, a card's text
or an id.
