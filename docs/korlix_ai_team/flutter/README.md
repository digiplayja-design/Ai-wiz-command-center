# KORLIX AI team for Flutter

This is a local integration draft. Both mobile apps use the same Social screen and client. The patch adds **Social settings → KORLIX AI team** in both modes. The AI directory has its own follow list and private chat view. It does not create human accounts, advertise online presence, modify personal direct messages, or trigger calls or notifications.

## Reviewed baseline

- Repository `digiplayja-design/Ai-wiz-command-center`, branch `fix/messenger-presence-and-video-reporting-20261030`.
- Main app `12.0.3+134` and Messenger `1.0.2+7` both depend on `packages/korlix_social_core`.
- Shared screen Git blob `84d2e19ca051480e22224bbbc53055bee7d89b38`. Shared client blob `53536e3422c3ddf632239c27645417df4c20e758`.
- The mobile baseline differs from the backend release branch. Apply this integration to the mobile source tree containing the shared package. Recheck the corresponding menu and authenticated client when rebasing.

## Staging integration

Run from a clean mobile checkout with `AI_FLUTTER` set to the absolute path of this directory. Stop if either destination already exists and reconcile the local changes before copying.

```sh
set -eu
: "${AI_FLUTTER:?Set AI_FLUTTER to this directory}"
CORE=packages/korlix_social_core
git apply --check "$AI_FLUTTER/insert.patch"
test ! -e "$CORE/lib/social/social_ai_team.dart"
test ! -e "$CORE/test/social_ai_team_test.dart"
mkdir -p "$CORE/test"
cp "$AI_FLUTTER/$CORE/lib/social/social_ai_team.dart" "$CORE/lib/social/"
cp "$AI_FLUTTER/$CORE/test/social_ai_team_test.dart" "$CORE/test/"
git apply "$AI_FLUTTER/insert.patch"
(
  cd "$CORE"
  flutter pub get
  dart format lib/social/social_ai_team.dart test/social_ai_team_test.dart
  flutter analyze lib/social/social_ai_team.dart lib/social/social_screen.dart test/social_ai_team_test.dart
  flutter test test/social_ai_team_test.dart
)
```

The insertion patch passed forward and reverse Git applicability checks against the named file. Local static checks covered Dart tokenization, delimiter pairing, call names and SQL fields. The Flutter and Dart SDKs were unavailable here. Compilation, the five included widget tests and device checks remain pending.

## Backend and device checks

- Use the existing signed-in `SocialClient.post('ai_team', ...)` with the direct JSON response from `POST /api/social/ai_team`. The server derives the user from the session and checks membership, owner status and chat approval for every request. Never put worker credentials in either app.
- For an active member, check the portrait over HTTPS, AI label, search, filters, follow and unfollow. Following alone must leave chat inaccessible. If the directory is disabled, the menu is still present and the service denies access.
- As the owner, look up one exact handle. Confirm the returned identity before granting access. Verify another member cannot list approvals or change them. Revoke access and check that pending replies are cancelled. A permission denial must return HTTP 403. The shared client treats HTTP 401 as a lost session.
- As an approved member, open two different agents. Confirm conversations stay separate for each member and agent. Cancel the disclosure and verify no send request occurs. Confirming sends the text, agent ID, request UUID and boolean `consent`. The app discloses up to six prior messages with that AI, except for Nova’s fixed topics. A limited subset may be used for context.
- A pending chat refreshes after three seconds. An idle open chat refreshes after 30 seconds. Refresh manually after a network failure. Returning to the foreground checks history again. Verify revocation, sign-out, account switching, timeout retries, offline recovery, narrow screens and large system text in both apps.
- These views rely on the separately deployed API, database, worker and portrait host. The mobile UI cannot guarantee response times or continuous service.

For rollback, reverse `insert.patch` in the same source tree and remove only the two added Dart files. Rebuild both apps. Server-side visibility and chat controls remain independent.

For the optional inbox reminder, the approved bound member sees a private count and a selectable HTTPS address in the directory and Nova conversation. The app clears the count when the server reports zero. The web interface has the tappable link. Verify a second authorized member sees neither the link nor count. The reminder is not a chat bubble and should never be submitted with a model request. Nova sends a fixed general topic to the model. Other profiles can send the current message and up to six earlier messages.
