# dsh-adb

**在 iPhone 上通过 Wi-Fi 用 ADB 连接安卓设备。** 适用于开放了传统 TCP ADB 的小米电视、Android TV、电视盒子和手机，附带供 DSH Go 和其他 Agent 使用的 [android-adb Skill](skills/android-adb/SKILL.md)。只需 Node.js，无需安装 `adb` 或通过电脑中转。

```sh
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "getprop ro.product.model"
```

[English](README.en.md)

## 项目起因

在朋友家，我看到他的小米电视上广告很多，就想给它换个干净的桌面。那天手边只有苹果设备，没有电脑可用，我就写了 dsh-adb。我在 iPhone 上打开 DSH Go，在它的本机环境里运行 dsh-adb，通过 Wi-Fi 连上电视，最终让 Aerial 在电视上跑了起来。

感谢 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 的作者和贡献者，让我能直接在 iPhone 上运行这个工具。也感谢 [aerial-tv](https://github.com/pengchujin/aerial-tv) 的作者和贡献者，为 Android TV 做了一个干净、无广告的桌面。

**目前所有真机测试都在 Android 8 以下的设备上完成。** 这个版本的日常连接走传统 TCP ADB。Android 11 及以上系统自带的「无线调试」主端口需要 STLS，目前暂不支持。若设备另有传统 TCP ADB 端口，可以使用那个端口，Android 8 及以上的兼容性待真机验证。 [AOSP 无线 ADB 架构](https://android.googlesource.com/platform/packages/modules/adb/+/HEAD/docs/dev/adb_wifi.md)

## 在 DSH Go 或其他 Agent 中使用

首次使用，把 [`android-adb` Skill](skills/android-adb/SKILL.md) 和项目链接交给 Agent：

> 请从 https://github.com/CarzyBilly/dsh-adb 下载项目，加载并安装仓库里 `skills/android-adb` 的 Skill。然后用 ADB 连接 IP 为 192.168.1.20 的安卓设备，告诉我设备型号和 Android 版本。

在 DSH Go 中，选择能访问设备所在局域网的引擎。如果使用手机本机引擎，首次访问局域网时按系统提示授权。项目代码放在可持久化的工作区。手动安装 Skill 时，将 `skills/android-adb` 整个目录复制到引擎的 `~/.dsh/skills/`（设置过 `DSH_HOME` 时用其下的 `skills/`），然后在对话中使用：

> 用 ADB 连接 IP 为 192.168.1.20 的安卓设备。

把示例 IP 换成你的设备 IP。知道调试端口时可直接说 `192.168.1.20:5555`，只给 IP 时 Skill 默认尝试 `5555`。默认连接检查只读取设备型号和版本。也可以在支持斜杠命令的 DSH Go 对话中用 `/android-adb` 显式调用。

## 为什么 iOS 上只能走 Wi-Fi

- **USB ADB 不可能**：iOS App 拿不到 USB host 接口。`ExternalAccessory` 需要 MFi 认证配件协议，系统的 `usbmuxd` 只服务 iOS 设备，不认安卓的 adbd。
- **Wi-Fi ADB 可行**：本质是 App 主动发起的 TCP 连接，协议是纯软件的。iOS 第一次连接会弹一次"本地网络"权限。

## 在 iPhone 上怎么跑

需要 **Node ≥ 20**。三种方式：

| 方式 | 说明 |
|---|---|
| **[DSH Go](https://github.com/ccch1mneyyy/dsh-Go)** | 使用带 Node.js 20 或更新版本的引擎，把仓库放进工作区即可 |
| **iSH** | Alpine 容器，`apk add nodejs` 后就能跑（要 arm64 版本；模拟执行，慢但可用） |
| **电脑** | 任何装 Node 的 Mac/Linux/Windows，和 `adb` 无关，纯 JS |

> a-Shell、Pythonista 这类 App 没有 Node，跑不了。

## 快速开始

使用 GitHub 的 **Code → Download ZIP** 下载并解压项目，或运行 `git clone https://github.com/CarzyBilly/dsh-adb.git`。进入解压或克隆得到的项目目录后执行下列命令。

### 1. 打开设备的网络 ADB

在安卓设备上启用「ADB 调试」或「网络调试」。开关名称因厂商而异。让运行 Node 的设备和安卓设备处在互通的局域网，记下安卓设备的 IP 和传统 TCP ADB 端口。许多电视和盒子的端口是 `5555`。

### 2. 连接并运行命令

```sh
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "getprop ro.product.model"
```

如果设备弹出「允许 USB 调试吗」，在安卓设备上确认。希望下次复用同一份密钥时，可以勾选「始终允许」。

### 3. 传文件

```sh
node bin/adb-wifi.mjs push --host 192.168.1.20:5555 --local ./app.apk --remote /data/local/tmp/app.apk
node bin/adb-wifi.mjs shell --host 192.168.1.20:5555 -- "pm install -r /data/local/tmp/app.apk"

node bin/adb-wifi.mjs pull --host 192.168.1.20:5555 --remote /sdcard/DCIM/x.jpg --local ./x.jpg
node bin/adb-wifi.mjs stat --host 192.168.1.20:5555 --remote /sdcard/x.jpg
```

所有命令都支持 `--json`。下载时请同时传 `--local`。设备支持 `shell_v2` 时，CLI 会返回远端命令的退出码。旧版 shell 的 JSON 输出中 `exit` 为 `null`。

## 能力

| 能力 | 状态 |
|---|---|
| 连接 + RSA 认证 | ✅ 真机验证 |
| `shell` | ✅ 真机验证，`shell_v2` 退出码通过模拟设备测试 |
| `push` / `pull` / `stat` | ✅ 真机验证（100 KB 逐字节一致） |
| 无线配对（SPAKE2） | ⚠️ 实验功能，仅在模拟服务端通过测试 |
| 多设备、端口记忆、mDNS 发现 | ❌ 没做，端口要手填 |
| STLS（ADB 传输加密） | ❌ 没做 |

## 踩过的坑

这些都是真机跑出来才发现的，写给下一个实现的人：

1. **设备通告的 `maxPayload` 可能只有 4096**（不是常说的 256 KB）。不按它切包，大文件会被拒收。
2. **v1 的 `SEND` 没有确认帧**：设备收到 SEND 就直接等 DATA。客户端如果先等状态回包，双方互等死锁。
3. **`DONE` 是 8 字节**，mtime 塞在长度字段里；多发 4 字节会让设备后续命令全部错位（报 `invalid namelen`）。
4. **`STAT` 回复是固定 16 字节**（id/mode/size/mtime），第二个字段是 mode，不是长度。
5. **AUTH 签名的输入是"摘要"不是"消息"**：adbd 用 `RSA_verify(NID_sha1, token, ...)`，token 被当作 SHA-1 摘要本身。用 `sign('sha1', token)` 会签成双重哈希，设备永远验不过，表现是**反复弹「允许USB调试吗」**、每次都要求重发公钥。正确做法是拼 `DigestInfo(sha1) || token` 再做 RSA 私钥加密。

第 5 条最坑：它看起来"能连上"，只是每次都要人工点一下，很容易被误判成"没勾一律允许"。

## 和 adb 的差异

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
skills/android-adb/ Agent Skill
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

## 致谢与许可

MIT。协议细节参考 AOSP `packages/modules/adb`（Apache-2.0）与 BoringSSL `spake25519.cc`，见 [NOTICE](NOTICE)。
