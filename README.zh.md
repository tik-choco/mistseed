<div align="center">

# mistseed

**面向基于 mistlib 的浏览器应用的无界面基础库**

[![npm](https://img.shields.io/npm/v/@tik-choco/mistseed?logo=npm&logoColor=white&label=npm&color=cb3837)](https://www.npmjs.com/package/@tik-choco/mistseed)
[![license](https://img.shields.io/badge/license-MPL--2.0-blue)](LICENSE)

[English](README.md) · [日本語](README.ja.md) · 简体中文

</div>

---

`@tik-choco/mistseed` 是面向 tik-choco P2P 生态中浏览器应用的无界面 TypeScript 基础库。它在每个页面共享一个 MistNode，并提供应用家族共享的发现命名空间、同源通知总线、DID 身份和绑定房间的节点证明。它不提供 UI，也不依赖框架。

## 特性

|  |  |
| --- | --- |
| **每个页面一个节点** | 应用的各个部分共享同一个 MistNode，支持房间租约和按房间路由事件 |
| **共享发现** | 使用应用家族的信令配置，使同一家族的应用能发现彼此的节点 |
| **通知总线** | 通过 localStorage、BroadcastChannel 和 window 事件实现同源发布/订阅 |
| **DID 身份** | 各应用共享同一个 Ed25519 `did:key`，支持设备委托和基于配对码的配对 |
| **节点证明** | 将 DID 绑定到房间和传输层节点 ID，并根据传输层报告的信息进行验证 |
| **mistai 适配器** | 将共享节点用作 `createNode` 工厂函数，供 `@tik-choco/mistai` 使用 |

## 安装

```sh
npm install @tik-choco/mistseed @tik-choco/mistlib-web
```

唯一的对等依赖是 `@tik-choco/mistlib-web` 0.3.1-beta.4 或兼容的 0.3.x 版本。请使用支持 Web Crypto Ed25519、Web Storage 和 mistlib 浏览器运行时的浏览器。总线和清单不会初始化 mistlib。

## 快速开始

```ts
import { configureNode, ensureNode, acquireRoom, subscribeRoom, currentNodeId,
  createSharedBus, ensureSharedDidIdentity, nodeStorageBackend, signPeerProof
} from "@tik-choco/mistseed";
const app = "my-app", room = "demo";
configureNode({ app });
const node = await ensureNode();
const off = subscribeRoom(room, (event, from, payload) => console.log(event, from, payload));
const lease = acquireRoom(room);
await lease.ready;
const identity = await ensureSharedDidIdentity({ app, backend: await nodeStorageBackend() });
const proof = await signPeerProof(identity, { room, peerId: currentNodeId() });
const payload = new TextEncoder().encode(JSON.stringify(proof));
node.sendMessage(null, payload, 0, room);
createSharedBus(app).publish("activity", "", { did: proof.did });
// On room exit: off(); lease.release();
```

## `./node`

- `configureNode({ app, nodeIdKey?, config?, onReady?, onError? })` —— 请在获取节点或节点 ID 之前调用。首次使用时配置即锁定。`config` 浅合并至 `mistSignalingConfig()`，并覆盖相应的项；`onReady(node)` 可以是异步函数，每次初始化成功时都会运行。不要在该钩子内等待 `ensureNode()`。`onError(error)` 用于观察当前启用周期内的初始化失败（不包括取消），不会替代原有的 Promise 拒绝结果。
- `ensureNode()` 延迟加载并初始化唯一的实际节点；并发调用会等待同一次初始化。`currentNodeId()` 返回存储在 sessionStorage 中、各标签页独立的节点 ID（存储受阻时回退到内存）。
- `subscribeRoom(roomId, handler)` 返回取消订阅函数。仅带有该房间标记的事件会传给它；未注明归属房间的拓扑提示转为 `(4, "", null)` 刷新事件，而非数据。不要自行替换节点的 `onEvent`/`onRawMessage` 回调槽位。
- 调用 `ensureNode()` 后，`acquireRoom(roomId)` 返回租约 `{ ready: Promise<void> | null, release(): void }`。发送前请等待 `ready`。释放租约是幂等的；最后一份租约释放时会离开由租约管理的房间，但绝不会离开节点已自行加入的房间。`acquireExtraRoom(node, roomId)` 是更底层的结构类型辅助函数。
- 网络默认启用。`setNetworkEnabled(false)` 按注册顺序的逆序调用 `onNetworkDisabled(callback)` 监听器，使尚未完成的初始化和租约失效，并通过 `leaveAllRooms()` 拆除节点。再次调用 `ensureNode()` 前请重新启用网络。不再需要监听时，请调用 `onNetworkDisabled` 返回的取消订阅函数。
- `toBytes(payload)` 将类型化视图、ArrayBuffer 和有效的字节数组转换为统一的字节表示，否则返回 `null`。

## `./mistai`

可以将可选的 `{ raw, connected, disconnected }` 事件编号作为 `createSharedMistaiNode` 的第二个参数传入，以匹配使用方的常量；未指定的编号使用 mistlib 的值，其他类型的事件会被忽略。

`MistNodeLike` 是基于结构类型的传输接口，与 `@tik-choco/mistai` 的接口结构相同，因此句柄可用于两个包。`EVENT_RAW`、`EVENT_PEER_CONNECTED`、`EVENT_PEER_DISCONNECTED` 和 `DELIVERY_*` 与 mistlib-web 的值一致。将 `createSharedMistaiNode` 作为 `createNode` 工厂函数传入（mistai 的 `Network` 或 `pairWithDevice`）。每次调用都会返回基于共享节点的新 `MistNodeLike` 句柄，而不是独立的引擎。传入的 ID 会被忽略，改用 `currentNodeId()`。各句柄共享房间租约，按房间路由事件和发送操作，并在异步加入房间期间为每个房间缓冲最多 32 条待发送消息。某个句柄离开时绝不会拆除其他使用方。

## `./signaling`

`mistSignalingConfig()` 返回应用家族规范发现配置的新副本。公开的 salt 和邀请码并非凭据。通过 `configureNode` 覆盖传输选项；若需要互操作，覆盖信令本身时必须保持发现配置一致。

## `./bus`

`createSharedBus(appName)` 返回 `publish(topic, cid, meta)`、`read(topic)` 和 `subscribe(topic, callback)`（返回取消订阅函数）。CID 由调用方解析；元数据内联时使用 `""`。订阅方读取最新记录，且可能通过本地事件、BroadcastChannel 和 storage 事件收到多次通知。记录不存在或无效时，`read` 返回 `null`。应用名称由 1–128 个 ASCII 字母、数字、点号、下划线或连字符组成，以字母或数字开头。

## `./manifest`

`writeAppManifest({ app, version?, busVersion?, publishes, consumes, reads })` 会写入 `v: 1` 和 `updatedAt`。`readAppManifest(app)` 和 `listAppManifests()` 读取有效记录。清单是应用自行声明的能力，而非授权。`BUS_VERSION`（来自 `./bus`）是用于诊断的版本号。

## `./identity`

`ensureSharedDidIdentity({ app, backend?, storage?, legacyKeys? })` 在提供后端时先解析共享 CID 记录，再查找应用自身的镜像和旧版键，最后才生成 DID。它会尽力持久化结果，并写入镜像。没有后端时，仅在本地解析。`legacyKeys` 替换默认迁移列表，而非应用自身的镜像。`getStoredDidIdentity({ app, storage? })` 同步读取该镜像；可选的 storage 是实现 `getItem`/`setItem` 的对象。

`await nodeStorageBackend({ retrieve? })` 通过共享节点提供 `storage_add`/`storage_get`，不可用时返回 `undefined`。自定义的 `retrieve(cid)` 可以使用应用的下载队列。持久化的身份包含私钥：请将其保留在同源存储的信任边界内，绝不要将其 CID 或记录放到通知总线上或通过 wire 传输。

`pairWithDevice({ code, leaf, app, timeoutMs?, createNode? })` 与持有根密钥的设备进行 did-delegation.md 规定的配对交换（例如 `mistl key pair`），验证 `leaf` 的委托，保存并返回该委托。`createNode` 默认为 `createSharedMistaiNode`。`pairWithMistl` 是别名。`pairingError(error)` 将失败映射为 `"code" | "timeout" | "rejected" | "network" | "failed"`。

`./identity` 是 `did-identity.md` 和 `did-delegation.md` 的规范 TypeScript 实现。它与 `@tik-choco/mistai/identity`（兼容性测试覆盖两个方向）及 mistl 的 Rust 移植版 wire 兼容。它导出相同的名称、签名、存储键和错误码：

- did:key —— `createDidIdentity`、`parseStoredDidIdentity`、`publicDidIdentity`、`signStringWithDidIdentity`、`verifyStringWithDid`、`publicKeyMultibaseFromEd25519`、`didKeyFromEd25519PublicKey`、`didKeyFromPublicKeyMultibase`、`ed25519PublicKeyFromDidKey`、`isEd25519DidKey`；类型 `DidIdentity`、`PublicDidIdentity`。
- 委托 —— `DelegationV1`、`delegationSigningPayload`、`signDelegation`、`verifyDelegation`、`parseDelegation`、`stableStringify`。
- 共享存储（localStorage `tc-shared-did-delegation-v1`）—— `SHARED_DELEGATION_KEY`、`loadDelegation`、`saveDelegation`、`clearDelegation`、`loadDelegationFor`、`subscribeDelegation`。
- wire 签名 —— `signWireWithDelegation`、`verifyWire`、`resolveWireSender`、`ResolvedSender`。
- 配对 —— `normalizePairingCode`、`formatPairingCode`、`generatePairingCode`、`pairingRoomId`、`pairingMacKey`、`computePairingMac`、`requestDelegation`、`RequestDelegationOptions`、`PairRequest`、`PairResponse`、`PairError`。失败时产生 `IdentityError`，其 `code` 为 `INVALID_PAIRING_CODE`、`PAIRING_TIMEOUT`、`PAIRING_REJECTED`（远端错误码在 `details.code` 中）、`PAIRING_INVALID_DELEGATION` 或 `JOIN_FAILED`。

## `./peer`

`signPeerProof(identity, { room, peerId, context?, delegation? })` 对绑定关系签名。`verifyPeerProof(proof, { room, peerId, contexts? })` 返回 `{ did, leaf }` 或 `null`；请使用实际的房间及传输层提供的发送方 ID，而不是消息中自称的 ID。`parseWireDelegation` 提取受限的委托字段；`proofDid` 用于本地生成且已验证过的委托。`attachProof(profile, proof, { maxBytes? })` 在合并后的 JSON 超出默认 7,800 字节的预算时，仅丢弃委托。详见[节点证明契约](docs/peer-proof.md)。

迁移时，请使用旧版上下文签名，并显式列出接受的上下文（例如 `contexts: ["mistseed/peer-did/v1", "tc-linkai/peer-did/v1"]`）。根入口（`@tik-choco/mistseed`）重新导出各子路径的全部内容。

## 兼容性

这些模块实现 tik-choco 协议现有的数据契约，不会重命名 wire 版本或键。

| 模块 | 契约 / 存储 |
| --- | --- |
| `./node` | 整个页面仅有一个 MistNode；sessionStorage `${app}:node-id`（或 `nodeIdKey`） |
| `./signaling` | `reference/mistSignaling.ts`：`nostr_auto` 模式（可发现 `nostr` 节点；协议参考仍写作 `nostr`），公开的邀请码组合 `tik-choco-v1` / `tik-choco-public-v1`；无存储 |
| `./mistai` | `MistNodeLike` 适配器（结构与 mistai 兼容）；无额外的存储键 |
| `./bus` | `SHARED_BUS.md` v1：localStorage `tc-shared-<topic>-v1`、BroadcastChannel `tc-shared-bus-v1`、window 事件 `tc-shared-bus-local-update` |
| `./manifest` | `app-manifest.md` v1：localStorage `tc-app-manifest:<app>` |
| `./identity` | `did-identity.md`：localStorage `tc-shared-did-identity-cid-v1` 和 `${app}-did-identity-v1`；mistlib 记录以 `tc-shared` 为名存储。迁移会读取下方列出的六个旧版键。 |
| `./identity` 配对 | `did-delegation.md` v1：`tc-shared-did-delegation-v1`（localStorage）和由配对码派生的 `tc-did-pair-…` 配对房间 |
| `./peer` | `did-identity.md` 中的房间/传输层节点证明，支持通用上下文；委托 v1；无存储 |

默认的旧版 DID 键（只读）：`tc-linkai-did-identity-v1`、`tc-storage-did-identity-v1`、`tc-chat-did-identity-v1`、`tc-vrm-viewer-did-identity-v1`、`tc-news-did-identity-v1`、`tc-vrsns2-did-identity-v1`。应用自身的镜像可写。共享总线和清单的值依赖同源信任边界，未进行签名。

## 开发

`npm install`、`npm run build`、`npx tsc --noEmit`、`npm test`、`npm pack --dry-run`。`@tik-choco/mistai` 是仅用于兼容性测试的 devDependency。打包时仅包含编译后的 `dist`、README、LICENSE 和包元数据。

## 状态

仍在积极开发中，1.0 之前 API 尚未稳定。存储键和 wire 格式遵循现有协议契约，不会重命名。

## 许可

[Mozilla Public License 2.0](LICENSE)
