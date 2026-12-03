# ios-dsh-adb：在 iPhone 上用 Wi-Fi ADB 连安卓设备

**没有电脑、没有数据线、不装 `adb` 二进制**，在 iPhone 的 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 里通过 Wi-Fi ADB 连接安卓设备：小米电视、Android TV 盒子、安卓手机。跑 shell、装 APK、拉文件、截图，全程在手机上完成。

典型用途：

- 给电视/盒子**换桌面**，比如装上无广告的 [Aerial](https://github.com/pengchujin/aerial-tv)
- 把手上的 **APK 装到电视或手机**（`pm install`）
- 从设备**拉文件**（截图、录屏、日志），或**推文件**过去
- 跑 `getprop` / `wm size` / `dumpsys` / `logcat` 这类诊断命令

本项目只支持 Wi-Fi，不支持 USB ADB。传统 TCP ADB 不加密，请只在可信局域网内使用，用完关闭网络调试。

> 项目自带 [android-adb Skill](android-adb/SKILL.md)：装好后直接对 DSH Go 说「用 ios-dsh-adb 连接 IP 为 192.168.1.20 的安卓设备」，不用记命令。

[English](README.en.md)

## 快速开始（DSH Go 本机引擎）

1. 在 iPhone 上打开 DSH Go，选择**本机引擎**，并确认它能运行 Node.js 20 或更新版本。让 iPhone 和安卓设备连到同一个 Wi-Fi 网络。若 iOS 提示访问本地网络，请允许。
2. 在安卓设备上启用「ADB 调试」或「网络调试」，记下设备的 IP 和传统 TCP ADB 端口。许多电视和盒子使用 `5555`。
3. 在 iPhone 的 DSH Go 对话里发送下列提示，把示例 IP 换成你的设备 IP。

> 请在这台 iPhone 的 DSH Go 本机引擎中，把 https://github.com/CarzyBilly/ios-dsh-adb 下载到持久化工作区，并安装仓库中 `android-adb` 的 Skill。用 ios-dsh-adb 通过 Wi-Fi 连接 IP 为 192.168.1.20 的安卓设备，告诉我设备型号和 Android 版本。

如果电视弹出「允许 USB 调试吗」，请在电视上确认。只给 IP 时，Skill 默认尝试 `5555`。端口不同就连同 IP 一起告诉 DSH Go，如 `192.168.1.20:5556`。

安装后，在 iPhone 的 DSH Go 对话里直接说：

> 用 ios-dsh-adb 连接 IP 为 192.168.1.20 的安卓设备。

也可以用 `/android-adb` 显式调用 Skill。手动安装时，把 [`android-adb`](android-adb) 整个目录复制到 DSH Go 本机引擎的 `~/.dsh/skills/`，设置了 `DSH_HOME` 时使用其下的 `skills/`。

## 项目起因

朋友家的小米电视广告太多，我想换个桌面，手边又没电脑，就写了 ios-dsh-adb。我用 iPhone 上的 DSH Go 运行它，通过 Wi-Fi 连上电视，成功跑起了 Aerial。

感谢 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 的作者和贡献者，让我能直接在 iPhone 上运行这个工具。也感谢 [aerial-tv](https://github.com/pengchujin/aerial-tv) 的作者和贡献者，为 Android TV 做了一个干净、无广告的桌面。

## 在 DSH Go 本机环境里运行命令

如需手动操作，在 iPhone 的 DSH Go 本机引擎中进入下载好的 `ios-dsh-adb` 目录，再运行下列命令。示例中的本地文件也放在 DSH Go 工作区中。

```sh
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "getprop ro.product.model"
node bin/adb-wifi.mjs push --host 192.168.1.20:5555 --local ./app.apk --remote /data/local/tmp/app.apk
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "pm install -r /data/local/tmp/app.apk"
node bin/adb-wifi.mjs pull --host 192.168.1.20:5555 --remote /sdcard/DCIM/x.jpg --local ./x.jpg
node bin/adb-wifi.mjs stat --host 192.168.1.20:5555 --remote /sdcard/x.jpg
```

所有命令都支持 `--json`。下载时请同时传 `--local`。设备支持 `shell_v2` 时，CLI 会返回远端命令的退出码。旧版 shell 的 JSON 输出中 `exit` 为 `null`。

## 能力

**目前所有真机测试都在 Android 8 以下的设备上完成。** 这个版本的日常连接走传统 TCP ADB。Android 11 及以上系统自带的「无线调试」主端口需要 STLS，目前暂不支持。若设备另有传统 TCP ADB 端口，可以使用那个端口，Android 8 及以上的兼容性待真机验证。 [AOSP 无线 ADB 架构](https://android.googlesource.com/platform/packages/modules/adb/+/HEAD/docs/dev/adb_wifi.md)

| 能力 | 状态 |
|---|---|
| 连接 + RSA 认证 | ✅ 真机验证 |
| `shell` | ✅ 真机验证，`shell_v2` 退出码通过模拟设备测试 |
| `push` / `pull` / `stat` | ✅ 真机验证（100 KB 逐字节一致） |
| 无线配对（SPAKE2） | ⚠️ 实验功能，仅在模拟服务端通过测试 |
| 多设备、端口记忆、mDNS 发现 | ❌ 没做，端口要手填 |
| STLS（ADB 传输加密） | ❌ 没做 |

## 这个项目和其他 ADB 实现的区别

常见的 ADB 库（如 [adbkit](https://github.com/DeviceFarmer/adbkit)）连接的是 `adb server`，通常监听 5037。本项目由 DSH Go 的 Node.js 本机引擎直接连接安卓设备开放的传统 TCP ADB 端口，不需要另开服务器，也不需要安装 npm 依赖。它专注于命令执行和文件传输，不支持多设备、端口转发或投屏。

## 踩过的坑

这些都是真机跑出来才发现的，写给下一个实现的人：

1. **设备通告的 `maxPayload` 可能只有 4096**（不是常说的 256 KB）。不按它切包，大文件会被拒收。
2. **v1 的 `SEND` 没有确认帧**：设备收到 SEND 就直接等 DATA。客户端如果先等状态回包，双方互等死锁。
3. **`DONE` 是 8 字节**，mtime 塞在长度字段里；多发 4 字节会让设备后续命令全部错位（报 `invalid namelen`）。
4. **`STAT` 回复是固定 16 字节**（id/mode/size/mtime），第二个字段是 mode，不是长度。
5. **AUTH 签名的输入是"摘要"不是"消息"**：adbd 用 `RSA_verify(NID_sha1, token, ...)`，token 被当作 SHA-1 摘要本身。用 `sign('sha1', token)` 会签成双重哈希，设备永远验不过，表现是**反复弹「允许USB调试吗」**、每次都要求重发公钥。正确做法是拼 `DigestInfo(sha1) || token` 再做 RSA 私钥加密。

第 5 条最坑：它看起来"能连上"，只是每次都要人工点一下，很容易被误判成"没勾一律允许"。

## 和 adb 命令行的差异

- 没有 `-r`/多设备/`adb devices`，一个进程连一台。
- `pull` 会把整个文件读进内存（原型取舍），超大文件注意。
- 不做 `forward`/`reverse` 端口转发。
- 密钥默认放项目内的 `adbkeys/`（可用 `DSH_ADB_HOME` 或 `--key-dir` 覆盖）。放在项目里是因为 iOS 上 `$HOME` 是临时目录，重启就丢，丢了手机得重新授权。

## 代码结构

```
bin/adb-wifi.mjs     CLI
src/adb/             帧编解码、AUTH、shell、sync、密钥
src/crypto/          ed25519、SPAKE2、AES-128-GCM、X.509、Android 公钥格式
src/pair/pairing.js  无线配对（TLS 1.3 + exporter + SPAKE2）
android-adb/ Agent Skill
tools/               探端口、AUTH 帧诊断、一键验收
test/                离线测试
```

## 测试

```sh
npm test
# 没有 npm 时：
for f in test/*.test.mjs; do node "$f" || exit 1; done
```

不需要安卓设备，六组全离线。有外部锚点：ed25519 对 RFC 8032 官方向量，SPAKE2 的 M/N 点坐标对 BoringSSL 源码公布的数值，其余用假 adbd / 假配对服务器做完整往返，并断言错误路径（错口令、篡改、重放、双重哈希签名）必须失败。

有设备时：

```sh
node tools/verify-device.mjs 192.168.1.20 5555
```

## 关键词

iPhone 连安卓、iPhone 上跑 adb、iOS ADB、无线 ADB、Wi-Fi ADB、免电脑装 APK 到电视、小米电视装第三方桌面、Android TV 调试、adb 替代、DSH Go 本机引擎。

## 致谢与许可

MIT。协议细节参考 AOSP `packages/modules/adb`（Apache-2.0）与 BoringSSL `spake25519.cc`，见 [NOTICE](NOTICE)。
