# Phone push notifications

Ankita can alert a paired phone when an agent needs approval or finishes a turn.
Delivery uses the Expo push service; the desktop sends directly to Expo and the
phone only registers a token with its paired computer.

## What is sent

- Title: `Ankita needs approval` or `Ankita finished a reply`.
- Body: teammate name · computer name.
- Data: protocol version, kind and the teammate session id.

No message text, tool arguments, results, URLs or credentials are included. The
phone opens that Computer session when the alert is tapped.

## Scope and limits

- **This teammate** (default): alerts only for the teammate assigned at pairing.
- **All teammates**: alerts for every teammate on this computer.
- No alert while the phone is actively watching that session (the app is open).
- One alert per device per turn/approval, a 20-second per-device floor, and at
  most 30 alerts per device per hour.
- Tokens Expo reports as `DeviceNotRegistered` are removed automatically.
- Revoking a phone deletes its token.

## Setup (required before alerts work)

1. Add an Expo project id:

   ```bash
   npx eas-cli project:init
   ```

   Put the id in `app.json` (`expo.extra.eas.projectId`) or export
   `EXPO_PUBLIC_EAS_PROJECT_ID` when building the app.
2. Configure Android FCM push credentials in EAS (`npx eas-cli credentials`).
3. Build a development client or release app. Remote push is not available in
   Expo Go for SDK 53 and later.
4. Pair the phone, then Settings → Connections → Desktop computer → Computer
   notifications → turn alerts on.

## Verification limits

Payload construction, token/scope validation, dedupe, scope filtering, the
per-device interval and `DeviceNotRegistered` cleanup are covered by node tests.
Actual APNs/FCM delivery and tap-to-cold-start navigation require a real device
and cannot be verified in this repository.
