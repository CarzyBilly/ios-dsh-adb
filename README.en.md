# dsh-adb

**ADB over Wi-Fi from an iPhone.** A Node.js client for Xiaomi TVs, Android TV boxes, and other Android devices with a legacy TCP ADB port. It includes the [android-adb Agent Skill](skills/android-adb/SKILL.md) for DSH Go and other agents. It runs without the `adb` binary, USB, or a desktop relay.

```sh
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "getprop ro.product.model"
```

[中文说明](README.md)

## Why I built it

When I was at a friend's place, I noticed how many ads his Xiaomi TV showed and wanted to give it a cleaner home screen. I only had Apple devices with me and no computer, so I wrote dsh-adb. I ran it in DSH Go's local environment on my iPhone, connected to the TV over Wi-Fi, and got Aerial running on the TV.

Thanks to the authors and contributors of [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) for making it possible to run this tool directly on my iPhone, and to the authors and contributors of [aerial-tv](https://github.com/pengchujin/aerial-tv) for building a clean, ad-free Android TV launcher.

**All hardware testing so far used devices running Android versions below 8.** This release connects to legacy TCP ADB. Android 11 and later require STLS on the system Wireless debugging connection port, which this release does not support. Devices that expose a separate legacy TCP ADB port can use that port. Compatibility on Android 8 and later still needs hardware testing. [AOSP ADB Wi-Fi architecture](https://android.googlesource.com/platform/packages/modules/adb/+/HEAD/docs/dev/adb_wifi.md)

## Use with DSH Go or another agent

For first-time setup, give your agent the repository link and the [`android-adb` Skill](skills/android-adb/SKILL.md):

> Download https://github.com/CarzyBilly/dsh-adb and install the Skill from `skills/android-adb`. Connect to the Android device at 192.168.1.20 using ADB and tell me its model and Android version.

In DSH Go, select an engine that can reach the device over the local network. If you use the phone's local engine, grant local network access when the OS prompts you. Keep the project in a persistent workspace. To install the Skill manually in DSH Go, copy the `skills/android-adb` directory to the engine's `~/.dsh/skills/` directory, or `$DSH_HOME/skills/` if configured. Then say:

> Use ADB to connect to the Android device at 192.168.1.20.

Replace the example IP with your device's address. Include the port if you know it. The Skill tries `5555` when you supply only an IP. Its default connection check reads the device model and Android version. In DSH Go conversations with slash commands, you can also invoke it with `/android-adb`.

## Why Wi-Fi is the only option on iOS

- **USB ADB is impossible.** iOS apps get no USB host access: `ExternalAccessory` needs an MFi-certified accessory protocol, and the system `usbmuxd` only speaks to iOS devices, not to Android's adbd.
- **Wi-Fi ADB works.** It is an ordinary outbound TCP connection initiated by the app, and the protocol is pure software. iOS asks for Local Network permission once.

## Running it on an iPhone

Requires **Node >= 20**. Three options:

| Option | Notes |
|---|---|
| **[DSH Go](https://github.com/ccch1mneyyy/dsh-Go)** | Put the repository in the workspace of an engine running Node.js 20 or later |
| **iSH** | Alpine container: `apk add nodejs`. Emulated, slow but functional (arm64 build) |
| **A computer** | Any macOS/Linux/Windows machine with Node. Nothing here depends on `adb` |

> Apps like a-Shell or Pythonista have no Node runtime and cannot run this.

## Quick start

Download and extract the ZIP from GitHub under **Code → Download ZIP**, or run `git clone https://github.com/CarzyBilly/dsh-adb.git`. Run these commands from the project directory.

1. Enable **ADB debugging** or **network debugging** on the target device. Note the device IP and legacy TCP ADB port. Many TVs and TV boxes use `5555`. The Node.js runtime needs network access to the device.
2. Connect and run a command:

   ```sh
   node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "getprop ro.product.model"
   ```

   If the device shows an “Allow USB debugging?” prompt, approve it on the device. You can select “Always allow” to keep using the same key on later connections.

3. Transfer files:

   ```sh
   node bin/adb-wifi.mjs push --host 192.168.1.20:5555 --local ./app.apk --remote /data/local/tmp/app.apk
   node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "pm install -r /data/local/tmp/app.apk"
   node bin/adb-wifi.mjs pull --host 192.168.1.20:5555 --remote /sdcard/x.jpg --local ./x.jpg
   ```

Every command accepts `--json`. Pass `--local` when downloading with JSON output. The CLI returns the remote command's exit status when the device advertises `shell_v2`. JSON output from legacy shell sessions has `exit: null`.

## Status

| Feature | State |
|---|---|
| Connect + RSA auth | verified on hardware |
| `shell` | verified on hardware. `shell_v2` exit status tested with a simulated device |
| `push` / `pull` / `stat` | verified on hardware (100 KB byte-exact) |
| Wireless pairing (SPAKE2) | experimental, tested against a simulated server |
| mDNS discovery, multiple devices | not implemented |
| STLS (encrypted ADB transport) | not implemented |

## Protocol traps worth knowing

Found the hard way, on a Mi Box 4 running Android 6.0.1:

1. The device may advertise **`maxPayload` of only 4096**, not the usual 256 KB. Ignore it and large transfers are rejected.
2. **`SEND` has no acknowledgement in v1.** The device goes straight to reading `DATA`; waiting for a status reply deadlocks both sides.
3. **`DONE` is 8 bytes**, with the mtime packed into the length field. Four extra bytes desynchronise every later command (`invalid namelen`).
4. **`STAT` replies are a fixed 16 bytes** (id/mode/size/mtime); the second field is the mode, not a length.
5. **The AUTH signature input is a digest, not a message.** adbd calls `RSA_verify(NID_sha1, token, ...)`, which treats the token as the SHA-1 digest. Signing `sha1(token)` produces a double-hashed signature that never verifies — the symptom is the phone **re-prompting "Allow USB debugging?" on every connection** while everything else still works.

## Tests

```sh
npm test
```

Six fully offline suites. External anchors: ed25519 against RFC 8032 vectors, SPAKE2's M/N points against the coordinates published in BoringSSL's source. The rest run against a stub adbd and a stub pairing server, and assert that the failure paths fail (wrong code, tampering, replay, double-hashed signatures).

With a device attached:

```sh
node tools/verify-device.mjs 192.168.1.20 5555
```

## License

MIT. Protocol details were derived from AOSP `packages/modules/adb` (Apache-2.0) and BoringSSL `spake25519.cc`; see [NOTICE](NOTICE).
