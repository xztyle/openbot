# Finish the Atelier apps on the Mac

This guide takes the Atelier phone app from the repository to your iPhone (first) and your Android
phone (second). Everything runs on your MacBook. The plan behind the app is in
[mobile-apps-plan.md](mobile-apps-plan.md).

What you need before you start:

- the Access change in [mobile-apps-plan.md › Zero Trust](mobile-apps-plan.md#zero-trust) applied, or
  the app cannot sign in to `bots.delynith.com`;
- about 30 GB free on the Mac (Xcode, Android Studio and the builds);
- for the iPhone: an Apple Developer Program membership (99 USD a year);
- for Android: a free Google account for Firebase.

## 1. Prepare the Mac (once)

1. Install **Xcode 26.4 or newer** from the App Store. Open it once, accept the licence, and let it
   install the iOS platform. In Xcode › Settings › Accounts, add your Apple ID.
2. Install the command-line tools the project uses. In Terminal:

   ```bash
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   brew install node@24 cocoapods watchman
   curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"
   ```

   Close Terminal and open it again, so the new commands are found.
3. Get the code and install its packages:

   ```bash
   git clone https://github.com/xztyle/openbot.git atelier
   cd atelier
   bun install --frozen-lockfile
   ```

## 2. iPhone

### 2.1 Apple Developer setup (once)

Xcode can create all of this by itself with automatic signing (step 2.2). Do it by hand only if Xcode
reports a missing identifier.

In [developer.apple.com › Certificates, IDs & Profiles](https://developer.apple.com/account/resources/identifiers/list):

1. **App Group**: Identifiers › + › App Groups › `group.com.delynith.atelier`.
2. **App ID** `com.delynith.atelier` with the capabilities **Push Notifications**, **App Groups**
   (select the group above) and **Time Sensitive Notifications**.
3. Three more App IDs, each with **App Groups** (the same group):
   - `com.delynith.atelier.ExpoWidgetsTarget` (the Live Activity),
   - `com.delynith.atelier.NotificationService` (opens the private text of a notification and adds
     the reminders),
   - `com.delynith.atelier.ShareExtension` (share to Atelier).
4. **APNs key** (for the server to send notifications): Keys › + › name it `Atelier push`, tick
   **Apple Push Notifications service (APNs)**, Continue, Register, **Download** the `.p8` file (Apple
   lets you download it once). Write down the **Key ID** shown on the page, and your **Team ID** (top
   right of the developer site, or Membership details).
5. Send the `.p8` file, the Key ID and the Team ID to the operator privately (not by chat in plain
   text). The operator stores them on the server (section 4). The app works without them, but the
   server cannot send notifications until they are set.

### 2.2 Build and install on your iPhone

1. Connect the iPhone with a cable. On the iPhone: Settings › Privacy & Security › **Developer Mode** ›
   on (it restarts). Trust the Mac when asked.
2. Make the iOS project:

   ```bash
   cd apps/mobile
   bun x expo prebuild -p ios
   open ios/Atelier.xcworkspace
   ```

   `prebuild` writes the `ios` folder and installs the pods. Run it again after each `git pull` that
   changes `apps/mobile/app.json`, `plugins/` or native packages.
3. In Xcode, for **each** of the four targets (`Atelier`, `AtelierNotificationService`,
   `ExpoWidgetsTarget`, `expo-sharing-extension`): select the target › **Signing & Capabilities** ›
   tick **Automatically manage signing** › Team: your team. The `Atelier` target must list Push
   Notifications, App Groups and Time Sensitive Notifications; the others App Groups.
4. Top bar: select the scheme **Atelier** and your iPhone. Product › Scheme › Edit Scheme › Run ›
   Build Configuration: **Release** (faster, and it does not need the development server).
5. Press **Run** (▶). The first build takes 10 to 20 minutes.
6. If the iPhone says the developer is not trusted: Settings › General › VPN & Device Management ›
   your Apple ID › Trust.

A build installed this way uses Apple's **development** push environment, which is the default of the
project. For TestFlight or the App Store, make the project with
`ATELIER_APNS_ENV=production bun x expo prebuild -p ios` instead.

To skip the team choice in step 3, give the team when you make the project:
`ATELIER_APPLE_TEAM_ID=<Team ID> bun x expo prebuild -p ios`. All four targets then use that team.

### 2.2.1 With a free Apple ID (no membership)

A free Apple ID signs with a **Personal Team**. Apple refuses a profile for such a team when the app
asks for Push Notifications or Time Sensitive Notifications, so make the project without them:

```bash
cd apps/mobile
ATELIER_APPLE_TEAM_ID=<Personal Team ID> ATELIER_PERSONAL_TEAM=1 bun x expo prebuild -p ios
```

Xcode › Settings › Apple Accounts shows the account; the Personal Team ID is in
`defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier`. Then build and install as in 2.2.
On the iPhone, the first start needs Settings › General › VPN & Device Management › your Apple ID ›
**Trust**.

Such a build:

- expires after **7 days**: build and install it again from the Mac;
- installs only on phones connected to your Mac (other people need their own Mac and Apple ID);
- gets **no notifications from the server**. The reminders that the app schedules itself still ring,
  for the Needs you items it saw while it was open, but they do not break through Focus;
- shows the **Live Activity** while the app keeps it current; the server cannot update it.

### 2.3 Check that it works

1. Open Atelier. **Server address**: `bots.delynith.com` (already filled in). Enter your email, then
   the code from the email.
2. Allow notifications when asked. In Settings › Notifications, keep **Live Activities** on.
3. Chat list: your agents. Open one and send a message.
4. **Needs you**: when an agent waits for you, a "Te necesitan" row shows at the top of the chat list.
   It opens the list of **chat cards** (decisions, questions, approvals, browser steps in a chat) and
   **pinned cards** (Motion tickets waiting for you). A pinned card can be approved or declined right
   there; a chat card opens its chat.
5. Lock the phone while an agent works: the Lock Screen shows the Live Activity with the agents that
   work and the Needs you count.
6. Reminders: leave a Needs you item unanswered. A reminder comes after 5 min, 15 min, 30 min, 1 h,
   then every 2 h for a day, never during the quiet hours you set in Atelier on the web. After an hour they break through Focus. A pinned card that asks for
   an OK has **Aprobar** / **Rechazar** buttons: they ask for Face ID or your code, open Atelier and
   send the answer.
7. Push from the server (after section 4): close the app, have an agent ask you something from the
   web. A notification comes within seconds.

## 3. Android

### 3.1 Firebase (once)

1. [console.firebase.google.com](https://console.firebase.google.com) › Add project › name `Atelier`
   (Analytics can be off).
2. Project overview › Add app › **Android** › package name `com.delynith.atelier` › Register. Download
   **google-services.json** and put it at `apps/mobile/google-services.json` in the repository. It
   holds public identifiers only.
3. Project settings › **Cloud Messaging**: check that **Firebase Cloud Messaging API (V1)** is
   enabled.
4. Project settings › **Service accounts** › **Generate new private key**. This downloads a JSON key
   that can send notifications: send it to the operator privately (section 4) and delete your copy.

### 3.2 Build and install

1. Install **Android Studio** (it brings JDK 17 and the Android SDK). Open it once, and in the SDK
   Manager install Android SDK Platform 36 and the Build-Tools.
2. Add to `~/.zshrc`, then open a new Terminal:

   ```bash
   export ANDROID_HOME="$HOME/Library/Android/sdk"
   export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
   export PATH="$ANDROID_HOME/platform-tools:$PATH"
   ```

3. On the phone: Settings › About phone › tap **Build number** 7 times, then Developer options › **USB
   debugging** on. Connect it and accept the Mac's key. `adb devices` lists it.
4. Build and install:

   ```bash
   cd apps/mobile
   bun x expo prebuild -p android
   bun x expo run:android --variant release --device
   ```

   The release build is signed with the project's debug key, which is fine for your own phone. For
   Google Play you would make an upload key first.
5. On the phone, allow notifications, and in Settings › Apps › Atelier › Battery choose
   **Unrestricted**, so reminders and pushes are not delayed.

Android shows an ongoing notification, "Agentes trabajando · Te necesitan", while the app runs; it is
the Android stand-in for the iPhone Live Activity. The rest works as on the iPhone (2.3).

## 4. Server keys (the operator)

On the server, from `/opt/openbot/source` (the Worker is `delynith-openbot`). Each command asks for the
value; paste it, never put it on the command line.

```bash
cd /opt/openbot/source
W=node_modules/.bin/wrangler
$W secret put APNS_PRIVATE_KEY --name delynith-openbot   # the whole .p8 file, BEGIN/END lines included
$W secret put APNS_KEY_ID --name delynith-openbot        # e.g. ABC123DEFG
$W secret put APNS_TEAM_ID --name delynith-openbot       # e.g. 9XYZ12345A
$W secret put APNS_TOPIC --name delynith-openbot         # com.delynith.atelier
$W secret put FCM_SERVICE_ACCOUNT --name delynith-openbot # the whole Firebase service account JSON
```

Nothing else changes: the host already relays notifications through these Worker routes, and they
send nothing while the keys are missing. Store the files root-only in `/opt/openbot/secrets/` as for
Discord, and delete the downloaded copies.

## 5. When something does not work

| What you see | Why, and what to do |
| --- | --- |
| Sign-in says the account service cannot be reached | Access still blocks the app. Apply the Access change, then try again. |
| Sign-in says the account is not allowed | Only the emails in the server's allow list can sign in. |
| No notifications on the iPhone | Section 4 not done, or a production build with development keys: rebuild with the right `ATELIER_APNS_ENV`. Check Settings › Notifications › Atelier on the phone. |
| No notifications on Android | `google-services.json` missing when you built, or `FCM_SERVICE_ACCOUNT` not set. Rebuild after adding the file. |
| A reminder for something already answered | You answered on the web while the app was closed. Open the app once: it removes the reminders of answered items. (The server cannot tell the phone yet; see the plan's gaps.) |
| Xcode: "No profiles for com.delynith.atelier…" | Signing & Capabilities › choose your team for that target; Xcode creates the profile. |
| Xcode: "Personal development teams … do not support the … Push Notifications capabilities" | A free Apple ID. Make the project as in 2.2.1. |
| iPhone: "Unable to launch … profile has not been explicitly trusted" | Settings › General › VPN & Device Management › your Apple ID › Trust. |
| Xcode: pods errors after a pull | `cd apps/mobile && bun x expo prebuild -p ios --clean`. |
