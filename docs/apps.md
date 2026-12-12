# Phone apps: launch checklist

Status on 29 November 2026: the server and app code is built, tested and in
git. Nothing is live in either store. Building is covered in `app/README.md`.
This page lists what's left before launch, most of it for Consortium.

## Consortium

- [x] D-U-N-S number for Consortium Private Wealth Pty Ltd: **744492032**
      (found 29 November 2026). Apple and Google both need it for an
      organisation account, and the company details on it must match ASIC
      exactly.
- [ ] Apple Developer Program, organisation (about A$149 a year).
- [ ] Google Play Console, organisation (US$25 once). An organisation account
      doesn't need the "12 testers for 14 days" test that new personal
      accounts do.
- [ ] Firebase project, used for Android push only. Give James a service
      account key and `google-services.json`.
- [ ] APNs auth key (`.p8`) and its key ID, from the Apple account.
- [ ] App Store Connect API key, for CI uploads to TestFlight.
- [ ] Rob: does the game offer prizes? If it does, App Store guideline 5.3
      needs official rules in the app and a statement that Apple isn't a
      sponsor. Google Play has a similar rule.
- [ ] Compliance check of the store listings and the privacy wording below.

## Store listings

- **Name:** The Investor Project. **Home-screen name:** Investor Project.
- **Category:** Finance, or Education. Answer the age rating as 18+, with
  simulated trading and no real money.
- **Screenshots:** the tour video's screens (`.local/video/screens`). Apple
  needs 6.9" iPhone and 13" iPad sizes. Leave out the iPad by changing
  `TARGETED_DEVICE_FAMILY` to `1` if iPad screenshots are too much.
- **Apple privacy label / Play Data safety:**
  - Collected: email address, name, user content (chat, questions), and
    in-app activity (trades).
  - Usage counts: aggregate only, not linked.
  - Device ID: the push token.
  - No tracking and no advertising.
- **Play financial features declaration:** none. It's an educational
  simulation with play money only. Consortium is the licensee.
- **Review notes:**
  - Play money only. No real trading, deposits or purchases.
  - Sign in with the review account: `APP_REVIEW_EMAIL`, then enter
    `APP_REVIEW_CODE` on the code page.
  - Account deletion is under Settings > Delete Account (Apple 5.1.1(v)).
  - Native features: push, Face ID lock, share sheet and universal links.
    They matter for Apple's guideline 4.2.

## Privacy policy and terms (for review before launch)

Proposed wording. Don't publish it until Consortium has checked it, and
before the apps are released.

- **Section 2, add:** "If you use our iPhone or Android app and turn on
  notifications, we store a notification token for your phone, which lets
  us send notifications to it, and which kinds of notification you want. If
  you turn on the Face ID or fingerprint lock, that setting stays on your
  phone. Your face or fingerprint never reaches us."
- **Section 6, add:**
  - "**Apple** — notifications to iPhones are delivered by Apple's Push
    Notification service, which receives your phone's notification token
    and the text of each notification."
  - "**Google** — notifications to Android phones are delivered by Firebase
    Cloud Messaging, which receives your phone's notification token and the
    text of each notification. Google doesn't receive anything from iPhones."
- **Section 7, add:** Apple and Google may process notifications outside
  Australia.
- **Section 9, add:** a phone's notification token is deleted when you turn
  notifications off, sign out on that phone, or delete your account.
- **Terms:** say the service is also offered through the iPhone and Android
  apps, and that the app stores' terms also apply to downloading them.

## Test checklist (TestFlight and Play internal testing)

- [ ] Sign in with the code. Then sign in with the emailed link, which should
      open the app and land on the confirm button.
- [ ] An invite link opens the app, and the referral bonus is paid after
      sign-up.
- [ ] Trade, then go back to the game page. The app asks for notifications
      once. An order fill pushes, and tapping the push opens the game.
- [ ] Settings > This phone. The notifications switch and categories work.
      Signing out stops pushes to that phone.
- [ ] Face ID / fingerprint lock: turn it on, leave the app for over 5
      minutes, and it asks again. A cold start asks. The passcode works as a
      fallback.
- [ ] Share my result opens the share sheet. Add to calendar offers Calendar.
      Export My Data saves to Files.
- [ ] Budget Planner (`/tools/budget`): Download offers Files and opens in
      Excel or Numbers, Open a saved budget picks that file up again, and
      Print isn't shown.
- [ ] News, YouTube "Watch on" and Moneysmart links open in the in-app
      browser with Done.
- [ ] Learn videos and lessons play with sound after a tap. The tour video
      plays.
- [ ] The top bar sits below the status bar or notch. The dock sits above the
      home indicator. The ticket sheet opens.
- [ ] Android: back goes back, and minimises from the first page.
- [ ] Airplane mode shows the offline page, and Try again recovers.
