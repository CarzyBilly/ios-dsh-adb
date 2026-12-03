# ios-dsh-adb: ADB on iPhone over Wi-Fi

**No computer, no USB cable, no `adb` binary.** Connect from an iPhone running [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) to Android devices over Wi-Fi ADB — Xiaomi TVs, Android TV boxes, phones. Run shell commands, install APKs, transfer files, take screenshots, all on the phone.

What people use it for:

- **Replace the TV launcher** with an ad-free one such as [Aerial](https://github.com/pengchujin/aerial-tv)
- **Sideload an APK** onto a TV or phone (`pm install`)
- **Pull files** off a device (screenshots, recordings, logs) or push files to it
- Run `getprop` / `wm size` / `dumpsys` / `logcat` for diagnostics

This project supports Wi-Fi, not USB ADB. Legacy TCP ADB is unencrypted: use it only on a trusted local network and turn off network debugging when finished.

> The repo ships an [android-adb Skill](android-adb/SKILL.md), so after setup you can just say "use ios-dsh-adb to connect to the Android device at 192.168.1.20".

[中文说明](README.md)

## Quick start in DSH Go on iPhone

1. Open DSH Go on your iPhone and select its **local engine** with Node.js 20 or later. Connect the iPhone and Android device to the same Wi-Fi network. Grant local network access if iOS prompts you.
2. Enable **ADB debugging** or **network debugging** on the Android device. Note its IP address and legacy TCP ADB port. Many TVs and TV boxes use `5555`.
3. Paste the following into a DSH Go chat on your iPhone, replacing the example IP with your device's address.

> In DSH Go's local engine on this iPhone, download https://github.com/CarzyBilly/ios-dsh-adb into a persistent workspace and install the Skill from `android-adb`. Use ios-dsh-adb to connect over Wi-Fi to the Android device at 192.168.1.20 and tell me its model and Android version.

Approve the debugging prompt on the Android device if it appears. The Skill tries `5555` when you supply only an IP address. If your device uses a different port, give DSH Go the full address, such as `192.168.1.20:5556`.

After setup, say this in a DSH Go chat on your iPhone:

> Use ios-dsh-adb to connect to the Android device at 192.168.1.20.

You can also call the Skill directly with `/android-adb`. To install it manually, copy the [`android-adb`](android-adb) directory to `~/.dsh/skills/` in the DSH Go local engine, or to `$DSH_HOME/skills/` when configured.

## Why I built it

I wanted to replace the ad-filled launcher on a friend's Xiaomi TV and had no computer handy, so I wrote ios-dsh-adb. I ran it in DSH Go on my iPhone, connected to the TV over Wi-Fi, and got Aerial running.

Thanks to the authors and contributors of [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) for making it possible to run this tool directly on my iPhone, and to the authors and contributors of [aerial-tv](https://github.com/pengchujin/aerial-tv) for building a clean, ad-free Android TV launcher.

## Run commands in the DSH Go local engine

To run the client manually, open the downloaded `ios-dsh-adb` folder in the DSH Go local engine on your iPhone. Use workspace paths for local files.

```sh
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "getprop ro.product.model"
node bin/adb-wifi.mjs push --host 192.168.1.20:5555 --local ./app.apk --remote /data/local/tmp/app.apk
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "pm install -r /data/local/tmp/app.apk"
node bin/adb-wifi.mjs pull --host 192.168.1.20:5555 --remote /sdcard/x.jpg --local ./x.jpg
node bin/adb-wifi.mjs stat --host 192.168.1.20:5555 --remote /sdcard/x.jpg
```

Every command accepts `--json`. Pass `--local` when downloading. The CLI returns the remote command's exit status when the device advertises `shell_v2`. JSON output from legacy shell sessions has `exit: null`.

## Status

**All hardware testing so far used devices running Android versions below 8.** This release connects to legacy TCP ADB. Android 11 and later require STLS on the system Wireless debugging connection port, which this release does not support. Devices that expose a separate legacy TCP ADB port can use that port. Compatibility on Android 8 and later still needs hardware testing. [AOSP ADB Wi-Fi architecture](https://android.googlesource.com/platform/packages/modules/adb/+/HEAD/docs/dev/adb_wifi.md)

| Feature | State |
|---|---|
| Connect + RSA auth | verified on hardware |
| `shell` | verified on hardware. `shell_v2` exit status tested with a simulated device |
| `push` / `pull` / `stat` | verified on hardware (100 KB byte-exact) |
| Wireless pairing (SPAKE2) | experimental, tested against a simulated server |
| mDNS discovery, multiple devices | not implemented |
| STLS (encrypted ADB transport) | not implemented |

## How it differs from other ADB implementations

Some ADB libraries, such as [adbkit](https://github.com/DeviceFarmer/adbkit), talk to an adb server, usually on port 5037. This project connects directly to the Android device’s legacy TCP ADB port from DSH Go’s local Node.js engine. It needs no separate server or npm dependencies and focuses on shell commands and file transfer rather than multiple devices, port forwarding, or screen mirroring.

## Protocol traps worth knowing

Found the hard way, on a Mi Box 4 running Android 6.0.1:

1. The device may advertise **`maxPayload` of only 4096**, not the usual 256 KB. Ignore it and large transfers are rejected.
2. **`SEND` has no acknowledgement in v1.** The device goes straight to reading `DATA`; waiting for a status reply deadlocks both sides.
3. **`DONE` is 8 bytes**, with the mtime packed into the length field. Four extra bytes desynchronise every later command (`invalid namelen`).
4. **`STAT` replies are a fixed 16 bytes** (id/mode/size/mtime); the second field is the mode, not a length.
5. **The AUTH signature input is a digest, not a message.** adbd calls `RSA_verify(NID_sha1, token, ...)`, which treats the token as the SHA-1 digest. Signing `sha1(token)` produces a double-hashed signature that never verifies — the symptom is the Android device **re-prompting "Allow USB debugging?" on every connection** while everything else still works.

## Tests

```sh
npm test
```

Six fully offline suites. External anchors: ed25519 against RFC 8032 vectors, SPAKE2's M/N points against the coordinates published in BoringSSL's source. The rest run against a stub adbd and a stub pairing server, and assert that the failure paths fail (wrong code, tampering, replay, double-hashed signatures).

With a device attached:

```sh
node tools/verify-device.mjs 192.168.1.20 5555
```

## Keywords

adb on iphone, ios adb, wireless adb, wifi adb, adb without computer, sideload apk to android tv, xiaomi tv launcher, android tv debugging, adb alternative, DSH Go local engine.

## License

MIT. Protocol details were derived from AOSP `packages/modules/adb` (Apache-2.0) and BoringSSL `spake25519.cc`; see [NOTICE](NOTICE).
