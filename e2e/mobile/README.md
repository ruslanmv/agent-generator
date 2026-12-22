# Mobile E2E (Maestro)

Smoke flows that exercise the Android shell against an emulator or a
physical device. Maestro is YAML-driven, runs against the same APK
the `mobile.yml` workflow produces, and prints a deterministic
transcript per flow so flakes are obvious.

## Run locally

```sh
# Install Maestro CLI (one-time)
curl -Ls "https://get.maestro.mobile.dev" | bash

# Build the debug APK
( cd ../../shells/mobile && npm install && npx cap sync \
  && cd android && ./gradlew assembleDebug )

# Install on the connected device / emulator
adb install -r ../../shells/mobile/android/app/build/outputs/apk/debug/app-debug.apk

# Run all flows
maestro test flows/
```

## Run in CI

The `mobile (Maestro)` job in `.github/workflows/e2e.yml` opens `/dev/kvm` to the runner
user, boots an `android-x86_64` emulator with `reactivecircus/android-emulator-runner`,
installs the debug APK it builds from `frontend/` and runs every flow in `flows/`.

## Flows

| Flow               | What it asserts |
|--------------------|-----------------|
| `cold-launch.yaml` | The APK starts, the bundled web app loads, and with no server to reach it shows "Can't reach the Agent Generator server" with a working **Try again** (never sample data) |

The CI build has no backend. Flows that create and run agents on Android need a server the
emulator can reach over HTTPS (the shell refuses cleartext) and an APK built with
`VITE_API_URL` pointing at it.
