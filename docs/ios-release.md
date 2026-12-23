# iOS release guide

SPLAT shares one Vue/Capacitor codebase across Android, web, and iOS. The `ios/`
project is a Capacitor 8 target (`com.mickrheault.splat`, iOS 15+). "Migrating to
iOS" is native configuration plus App Store distribution — the app code is
already cross-platform.

## Already configured in the repo

- `ios/App/App/Info.plist` — camera and photo-library usage strings,
  `ITSAppUsesNonExemptEncryption = false`.
- `ios/App/App/PrivacyInfo.xcprivacy` — no tracking, `UserDefaults` (CA92.1)
  required-reason declaration. App Store Connect privacy answers are separate
  (see below).
- iPhone-only device family (`TARGETED_DEVICE_FAMILY = 1`), In-App Purchase
  capability declared.
- RevenueCat iOS SDK key secret `VITE_REVENUECAT_IOS_API_KEY` exists in the
  `Production` GitHub environment. Billing code already picks the iOS key via
  `Capacitor.getPlatform()`.

## 1. Build on the Mac

```bash
git clone https://github.com/MickRheault/splat.git && cd splat
npm ci
cp .env.example .env   # set VITE_API_BASE_URL=https://splat-bills.vercel.app and the RevenueCat keys
npm run build          # REQUIRED before cap sync — cap sync copies dist/
npx cap sync ios
npx cap open ios
```

In Xcode:

1. Select the **App** target → Signing & Capabilities → choose your Team.
   Confirm **In-App Purchase** is listed (it is pre-declared in the project).
2. Run on an iPhone simulator: verify layout, manual split, paywall dialog.
3. Run on a physical iPhone: verify the camera permission prompt, photo picker,
   share sheet, and a sandbox purchase + Restore Purchases.

`npm run dev` serves only the Vite frontend and does not update the native
project; always build then `cap sync`.

## 2. App Store Connect

Create an app record with bundle ID `com.mickrheault.splat`.

Products (must match the server allow-list and RevenueCat entitlements):

- `splat_14day_trip` — 14-day pass. Use a **non-renewing subscription** product
  in the same subscription group (the server grants 14 days from verified
  purchase date).
- `splat_yearly_pro` — **auto-renewable subscription** in the same group
  (`trip` and `yearly` entitlements in RevenueCat).

App Privacy answers to prepare: bill photos sent to the AI provider for OCR,
device identifier (billing/quota), product interaction/usage diagnostics. Check
every item against the current code before submitting.

App Review notes: no login exists; billing is tied to the device ID; purchases
use Apple in-app purchase via RevenueCat. Include a note that no reviewer
account is needed.

## 3. RevenueCat

- Create the iOS app in RevenueCat under the existing project.
- Upload the App Store Connect **in-app purchase key** (`.p8`) and the App Store
  shared secret (needed for receipt validation of auto-renewable products).
- Attach both iOS products to the same `trip` / `yearly` entitlements.
- Add sandbox testers in App Store Connect and test purchase, restore, and
  expiration with a staging-targeted build (`BILLING_ENV=local` or a staging
  API host — never use production for sandbox QA).

## 4. Versioning

`MARKETING_VERSION` (CFBundleShortVersionString) is the user-visible version; it
must increase per App Store release. `CURRENT_PROJECT_VERSION`
(CFBundleVersion) must be unique per upload and is rejected if reused.

Before each archive/upload, bump the build number:

```bash
cd ios/App
agvtool new-version -all $(date +%Y%m%d%H%M)
```

Then archive in Xcode (Product → Archive) and upload to TestFlight, or use:

```bash
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -archivePath build/App.xcarchive archive
xcrun altool --upload-app -f build/App.xcarchive/Products/Applications/App.ipa \
  --type ios -u <apple-id> -p <app-specific-password>
```

(Prefer `xcrun notarytool`/Xcode Organizer upload or a fastlane `pilot` lane once
this is automated.)

## 5. TestFlight and submission

1. Internal testers first, then external (Beta App Review).
2. Screenshots: 6.9-inch iPhone is mandatory (iPad not needed — the target is
   iPhone-only).
3. App Store metadata: name, subtitle, description, keywords, support URL,
   privacy policy `https://splat-bills.vercel.app/privacy.html`, age rating,
   subscription metadata (price, duration, links to Terms/Privacy, Restore
   Purchases — already in-app).
4. Apple "trader status" (EU DSA): without declaring trader contact info the
   app cannot be distributed in the EU.

## Known gaps to decide on

- **Meta attribution**: Android includes the Meta App Events SDK
  (`facebook_app_id`, `META_APP_ID`); iOS has no equivalent, so installs and
  purchases from Meta ad campaigns on iOS are unattributed. Adding the Meta iOS
  SDK also requires `NSUserTrackingUsageDescription` and ATT in App Store
  Connect.
- **OTA updates**: the Capgo JS update flow (`public/updates/update.json`) runs
  on iOS too, but Apple reviews live updates strictly. Keep updates JS-only and
  never change the app's core purpose.
- **Native CI**: `deploy-ota.yml` builds the web bundle only. Add a macOS
  runner job (fastlane `match` + `pilot`) for repeatable TestFlight uploads.
