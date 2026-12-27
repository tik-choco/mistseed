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
| **DID 身份** | 各应用共享同一个 Ed25519 `did:key`，支持用配对码配对设备 |
| **权限** | 限定用途、资源和期限的授权（Grant）、无需服务器的吊销，以及 `peer.person` / `peer.can` |
| **节点证明** | 将 DID 绑定到房间和传输层节点 ID，并根据传输层报告的信息进行验证 |
| **只需安装一个包** | mistlib、mistai、mistvault、mistsign 和 mistlib-mcp 以经过组合测试的版本随 mistseed 一起安装 |
| **公开大厅** | 列出游戏的公开房间并为来宾保留座位，无需游戏服务器 |
| **mistai 适配器** | 将共享节点用作 `createNode` 工厂函数，供 `@tik-choco/mistai` 使用 |

## 安装

```sh
npm install --save-exact @tik-choco/mistseed@0.4.4
```

应用只需安装这一个包。mistlib、mistai、mistvault、mistsign 和 mistlib-mcp 会以固定版本一起安装，并可从 `@tik-choco/mistseed/...` 导入（见[内置库](#内置库)）。内置的 MistLib 引擎为 0.8.0-beta.10。同一房间内的所有对等端必须加载相同的引擎版本。

如果应用已经直接安装了这些库，请将其卸载，改为从 mistseed 导入。若残留其他版本，会加载第二个引擎，而 mistlib 在每个页面只支持一个活动节点。

只需导入用到的入口。例如 `@tik-choco/mistseed/identity/core` 只使用 Web Crypto Ed25519 和 Web Storage，不会加载 mistlib。总线和清单也不会初始化 mistlib。

面向 AI 代理：[llms.txt](llms.txt) 是本包的摘要，[skills/mistseed](skills/mistseed/SKILL.md) 是用于将其集成到应用中的 [Agent Skill](https://agentskills.io)，[AGENTS.md](AGENTS.md) 说明如何修改本仓库。前两者也包含在 npm 包中（英文）。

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

## 内置库

| 库 | 版本 | 从 `@tik-choco/mistseed` 导入 |
| --- | --- | --- |
| mistlib | `@tik-choco/mistlib-web` 0.3.1-beta.9, `@tik-choco/mistlib` 0.8.0-beta.10 | `./mistlib`, `./mistlib/engine` |
| mistai | `@tik-choco/mistai` 0.11.0 | `./mistai`, `./mistai/preact`, `./mistai/dom`, `./mistai/llm-config`, `./mistai/identity`, `./mistai/service-api`, `./mistai/ui.css` |
| mistvault | `@tik-choco/mistvault` 0.4.2 | `./mistvault`, `./mistvault/preact`, `./mistvault/elements`, `./mistvault/testing`, `./mistvault/ui.css`, `./mistvault/elements.css` |
| mistsign | `@tik-choco/mistsign` 0.1.2 | `./mistsign`, `./mistsign/trust`, `./mistsign/agreement`, `./mistsign/timestamp`, `./mistsign/testing` |
| mistlib-mcp | `@tik-choco/mistlib-mcp` 0.2.0 | `./mistlib-mcp`, `./mistlib-mcp/mcp`, `./mistlib-mcp/wire`, `./mistlib-mcp/mistseed` |

```ts
import * as node from "@tik-choco/mistseed/node";
import { MistNode } from "@tik-choco/mistseed/mistlib";
import { Network, createSharedMistaiNode } from "@tik-choco/mistseed/mistai";
import { createMistVaultTransport } from "@tik-choco/mistseed/mistvault";
import { createProvider } from "@tik-choco/mistseed/mistlib-mcp";
import { fromMistseed } from "@tik-choco/mistseed/mistlib-mcp/mistseed";
import "@tik-choco/mistseed/mistai/ui.css";

const transport = fromMistseed(node); // 在共享节点上使用 mistlib-mcp
```

- 每个入口都会原样导出对应库入口的全部内容，且是同一对象。`./mistlib` 是浏览器封装（`MistNode`、存储、媒体），`./mistlib/engine` 是底层 WASM 绑定。API 详情请参阅各库的 README。
- 由于部分名称重复，包根入口不会重新导出这些库，请使用子路径。
- `./mistai/preact` 和 `./mistvault/preact` 面向 Preact 应用，使用应用自身的 `preact` 10。`./mistvault/testing` 用于测试，需要 `vitest`。`./testing` 需传入应用自身的 Playwright。其他入口无需额外安装任何包。
- `./mistsign` 用于创建和验证分离签名、判定信任、处理多方协议以及验证 RFC 3161 时间戳，可直接传入 `./identity` 的 `DidSigner`。mistsign 的 `preact`、`elements` 和 `transport` 入口目前仍为空，因此 mistseed 不导出它们。
- Vite 无需额外配置。如果配置中使用了 `optimizeDeps.exclude`，在使用 `./mistlib-mcp` 时不要加入 `@tik-choco/mistseed`，因为它依赖的 CommonJS 包 `ajv` 需要预打包。排除 `@tik-choco/mistlib` 和 `@tik-choco/mistlib-web` 没有问题。

## `./node`

- `configureNode({ app, nodeId?, nodeIdKey?, config?, onReady?, onError? })` —— 请在获取节点或节点 ID 之前调用。首次使用时配置即锁定。`config` 浅合并至 `mistSignalingConfig()`，并覆盖相应的项；`onReady(node)` 可以是异步函数，每次初始化成功时都会运行。不要在该钩子内等待 `ensureNode()`。`onError(error)` 用于观察当前启用周期内的初始化失败（不包括取消），不会替代原有的 Promise 拒绝结果。
- `nodeId` 选择节点 ID 的生成方式。页面打开期间 ID 保持不变，切换 `setNetworkEnabled` 也不会改变。
  - `"tab"`（默认）：随机 ID，保存在 `sessionStorage` 的 `nodeIdKey`（默认 `<app>:node-id`）中，刷新后保持不变。存储受阻时保存在内存中。
  - `"page"`：每次加载页面都生成新的随机 ID，不保存任何内容。适用于不希望对等方把刷新后的页面当作先前节点的应用。
  - `{ did }`：由 Ed25519 `did:key` 派生，与 mistai 的 `nodeIdForDid(did)` 相同。请在调用 `configureNode` 之前，从不依赖节点的存储中读取 DID。同时打开的两个页面（包括不同标签页）不得使用同一个 DID，否则节点 ID 会冲突。
- `ensureNode()` 延迟加载并初始化唯一的实际节点；并发调用会等待同一次初始化。`currentNodeId()` 在初始化前后均可返回节点 ID。
- `subscribeRoom(roomId, handler)` 返回取消订阅函数。仅带有该房间标记的事件会传给它；未注明归属房间的拓扑提示转为 `(4, "", null)` 刷新事件，而非数据。不要自行替换节点的 `onEvent`/`onRawMessage` 回调槽位。
- `subscribeRoomMedia(roomId, handler)` 返回取消订阅函数。订阅者数量不限，每个订阅者都会收到该房间内已连接对等方的轨道事件 `(eventType, payload)`：`100` 为添加，`101` 为移除（即 `./mistlib` 的 `MEDIA_EVENT_TRACK_ADDED` / `_REMOVED`），`payload` 为 mistlib 的 `MediaEventPayload`。请在 `acquireRoom()` 之前调用；页面首次调用之前到达的轨道会丢失，之后的订阅者会在调用返回后立即收到仍然有效的轨道。不要与节点的 `onMediaEvent`/`onRemoteTrack` 同时使用。
  - mistlib 不说明轨道来自哪个房间，并且会把本地轨道发布到所有已加入的房间。因此，与本页面共享多个房间的对等方，其轨道会出现在每个共享房间中；同一 `trackId` 也可能按共享房间各到达一次，且 `track` 对象不同。不要把房间当作权限依据；请用 `node.setLocalTrackAudience()` 限制轨道的接收者。
  - 请在发布之前指定接收者。`registerLocalTrack` 默认会立即向所有人发布。请先加入房间，再按以下顺序调用：

    ```ts
    node.registerLocalTrack("camera", track, { publish: false });
    node.setLocalTrackAudience("camera", allowedNodeIds); // 不发送给任何人时用 []
    node.publishLocalTrack("camera");
    ```

    请先认证对等方（参见 [`./auth`](#auth)），再把它的节点 ID 加入列表；不能仅凭它在房间内或自报的名称就允许接收。对等方断开时将其移出列表，回来后重新认证。要加入另一个房间时，请先调用 `node.unpublishLocalTrack()`，加入后再从注册开始重做。
  - 对等方断开时，mistlib 通常不会发出 `101`。请在 `subscribeRoom` 收到 `EVENT_PEER_DISCONNECTED` 时清理其轨道。重新连接后，轨道会再次以添加事件送达。
- 调用 `ensureNode()` 后，`acquireRoom(roomId)` 返回租约 `{ ready: Promise<void> | null, release(): void }`。发送前请等待 `ready`。释放租约是幂等的；最后一份租约释放时会离开由租约管理的房间，但绝不会离开节点已自行加入的房间。第二个参数可传入 `{ timeoutMs }` 为异步加入设置期限：若到期仍未完成，该租约的 `ready` 会以 `RoomJoinTimeoutError` 拒绝，租约自动释放；当不再有租约等待时，会离开卡住的加入，之后的获取将重新加入。不传 `timeoutMs` 时，租约会一直等待 mistlib 的加入结果。`acquireExtraRoom(node, roomId, options?)` 是更底层的结构类型辅助函数。
- 网络默认启用。`setNetworkEnabled(false)` 按注册顺序的逆序调用 `onNetworkDisabled(callback)` 监听器，使尚未完成的初始化和租约失效，并通过 `leaveAllRooms()` 拆除节点。再次调用 `ensureNode()` 前请重新启用网络。不再需要监听时，请调用 `onNetworkDisabled` 返回的取消订阅函数。
- `toBytes(payload)` 将类型化视图、ArrayBuffer 和有效的字节数组转换为统一的字节表示，否则返回 `null`。

## `./mistai`

导出 `@tik-choco/mistai` 的全部内容，以及将 mistai 接入共享节点的 `createSharedMistaiNode`。包根入口只导出该适配器。

可以将可选的 `{ raw, connected, disconnected }` 事件编号作为 `createSharedMistaiNode` 的第二个参数传入，以匹配使用方的常量；未指定的编号使用 mistlib 的值，其他类型的事件会被忽略。

`MistNodeLike` 是基于结构类型的传输接口，与 `@tik-choco/mistai` 的接口结构相同，因此句柄可用于两个包。`EVENT_RAW`、`EVENT_PEER_CONNECTED`、`EVENT_PEER_DISCONNECTED` 和 `DELIVERY_*` 与 mistlib-web 的值一致。将 `createSharedMistaiNode` 作为 `createNode` 工厂函数传入（mistai 的 `Network` 或 `pairWithDevice`）。每次调用都会返回基于共享节点的新 `MistNodeLike` 句柄，而不是独立的引擎。传入的 ID 会被忽略，改用 `currentNodeId()`。各句柄共享房间租约，按房间路由事件和发送操作，并在异步加入房间期间为每个房间缓冲最多 32 条待发送消息。可在第二个参数中传入 `joinTimeoutMs` 为每个房间的加入设置期限；超时的房间会丢弃已缓冲的消息，并在下一次 `joinRoom()` 时重新加入。某个句柄离开时绝不会拆除其他使用方。

句柄实现了 mistai 的可选方法 `requireNodeId(nodeId)`：带 `peerAuth` 的 `Network` 会用由 DID 派生的节点 ID 调用它，若该 ID 不是 `currentNodeId()` 就抛出错误，避免所有远端对等方拒绝 DID hello（`node_mismatch`）。要使用 `peerAuth`，请向 `configureNode` 传入 `nodeId: { did }`。不使用 `peerAuth` 时，传入的 ID 仍会被忽略。

mistai 也可以脱离 mistseed 单独使用。mistai 自带的 `createSharedNodeScope(createRealNode)` 解决的是另一个问题：

| | `createSharedMistaiNode` | mistai `createSharedNodeScope` |
| --- | --- | --- |
| 范围 | 每个页面一个节点，由 mistseed 持有 | 每次调用一个作用域；同一进程可有多个相互隔离的作用域 |
| wire ID | `currentNodeId()`；传入的 ID 被忽略 | 第一个句柄的 ID |
| 节点归属 | mistseed；只有 `setNetworkEnabled(false)` 会拆除它 | 提供 `createRealNode` 的应用；作用域从不拆除节点，只调用 `leaveRoom(room)` |
| 房间隔离 | 按房间的租约、事件和发送 | 按句柄的房间及引用计数 |
| 适用场景 | 页面还使用其他 mistseed 入口，或多个库需共享一个节点 | 自行管理节点，或需要相互独立的身份（测试、不同的对等方） |

作用域也可以把 `createSharedMistaiNode` 作为其 `createRealNode`。mistai 0.11.0 只用作用域自身的 ID 核对 `requireNodeId`，因此使用 `peerAuth` 时，请在工厂函数中核对页面节点。该作用域的所有句柄都必须用 `currentNodeId()` 创建：

```ts
const createNode = createSharedNodeScope(id => {
  const node = createSharedMistaiNode(id);
  node.requireNodeId?.(id);
  return node;
});
```

## `./signaling`

`mistSignalingConfig()` 返回应用家族规范发现配置的新副本。公开的 salt 和邀请码并非凭据。通过 `configureNode` 覆盖传输选项；若需要互操作，覆盖信令本身时必须保持发现配置一致。

## `./bus`

`createSharedBus(appName)` 返回 `publish(topic, cid, meta)`、`read(topic)` 和 `subscribe(topic, callback)`（返回取消订阅函数）。CID 由调用方解析；元数据内联时使用 `""`。订阅方读取最新记录，且可能通过本地事件、BroadcastChannel 和 storage 事件收到多次通知。记录不存在或无效时，`read` 返回 `null`。应用名称由 1–128 个 ASCII 字母、数字、点号、下划线或连字符组成，以字母或数字开头。

## `./manifest`

`writeAppManifest({ app, version?, busVersion?, publishes, consumes, reads })` 会写入 `v: 1` 和 `updatedAt`。`readAppManifest(app)` 和 `listAppManifests()` 读取有效记录。清单是应用自行声明的能力，而非授权。`BUS_VERSION`（来自 `./bus`）是用于诊断的版本号。

## `./identity`

`ensureSharedDidIdentity({ app, backend?, storage?, legacyKeys?, allowReplacement? })` 在提供后端时先解析共享 CID 记录，再查找应用自身的镜像和旧版键，最后才生成 DID。它会尽力持久化结果，并写入镜像。没有后端时，仅在本地解析。如果没有可替代的镜像，并且共享记录存在但无法读取、`ensureSharedDidSigner` 已在此记录 DID，或因 localStorage 或 IndexedDB 出错而无法确认是否有此记录，则抛出 `DidKeyStoreError`（`KEY_STORE_UNAVAILABLE`：稍后重试；`KEY_MISSING`：未找到），而不会生成另一个 DID。只有在用户同意失去原 DID 后才能传入 `allowReplacement: true`。`legacyKeys` 替换默认迁移列表，而非应用自身的镜像。`getStoredDidIdentity({ app, storage? })` 同步读取该镜像；可选的 storage 是实现 `getItem`/`setItem` 的对象。

`ensureSharedDidSigner({ app, shareWithLegacyApps, backend?, ... })` 解析同一个 DID，但将私钥作为不可导出的密钥保存在 IndexedDB 中，并返回 `{ identity, signer, persisted }`。凡是接受 `DidSigner` 的地方都可以传入 `signer`。在同源的所有应用都改用此函数之前，请设置 `shareWithLegacyApps: true`；设为 `false` 时，绝不会在 IndexedDB 之外写入私钥。它不会悄悄创建另一个 DID，而是抛出 `DidKeyStoreError`（`KEY_STORE_UNAVAILABLE`、`KEY_MISSING`）。`getStoredPublicDid({ app, storage? })` 同步读取公开身份信息。详见[密钥存储与迁移步骤](docs/identity-key-store.md)。

`await nodeStorageBackend()` 将记录保存在本设备 mistlib 的键值存储中，共享节点不可用时返回 `undefined`。peer 无法读取该存储。早期版本用 `storage_add` 保存的记录会移到这里，原有的块会被删除，且不会向 peer 查询。记录包含私钥：不要把它传给 `storage_add`，也不要把它的 CID 或内容放到通知总线或网络上。它只接受这条记录；个人资料等其他数据请由应用自行调用 `storage_add` 保存。

`pairWithDevice({ code, leaf, app, use?, timeoutMs?, createNode? })` 与持有根密钥的设备配对（例如 `mistl key pair`），验证 `leaf` 的 [Grant](docs/auth.md)，保存并返回。`use` 为请求的用途，默认为 `chat`、`profile`、`ai` 和 `escrow`。`createNode` 默认为 `createSharedMistaiNode`。`pairWithMistl` 是别名。`pairingError(error)` 将失败映射为 `"code" | "timeout" | "rejected" | "network" | "failed"`。

`sharedDidRenewal({ did, backend })` 返回是否应向用户提供更换共享 DID 密钥的选项（`ask`）；`postponeSharedDidRenewal({ did })` 让同源的所有应用在 7 天内不再询问；`renewSharedDid({ app, did, agreed: true, backend, signal? })` 在同源的所有应用中替换 DID。目前尚无版本提供此选项。[详情](docs/identity-key-store.md#renewing-the-shared-did)。

`pairAsNewDevice({ code, leaf, app, store, agreed: true, shareWithLegacyApps, backend?, signal?, ... })` 用于已被 root 移除的设备。它以新 DID 配对，成功后在同源的所有应用中替换 `leaf`，并返回新的 `SharedDidSigner`；失败时不做任何更改。只有在用户同意此更改后才能传入 `agreed: true`。[详情](docs/auth.md#using-a-removed-device-again)。

`./identity` 是 `did-identity.md` 的规范 TypeScript 实现。其 DID 和签名部分与 `@tik-choco/mistai/identity`（兼容性测试覆盖两个方向）及 mistl 的 Rust 移植版 wire 兼容：

- did:key —— `createDidIdentity`、`parseStoredDidIdentity`、`publicDidIdentity`、`signStringWithDidIdentity`、`verifyStringWithDid`、`publicKeyMultibaseFromEd25519`、`didKeyFromEd25519PublicKey`、`didKeyFromPublicKeyMultibase`、`ed25519PublicKeyFromDidKey`、`isEd25519DidKey`；类型 `DidIdentity`、`PublicDidIdentity`。
- 旧格式的委托（只读）—— `DelegationV1`、`delegationSigningPayload`、`verifyDelegation`、`parseDelegation`、`SHARED_DELEGATION_KEY`、`loadDelegation`、`clearDelegation`。它不再能让设备代表其 root；参见[变更说明](docs/auth.md#delegationv1-is-not-accepted)。
- 规范文本 —— `stableStringify`。
- wire 签名 —— `signWire`、`verifyWire`、`resolveWireSender`、`ResolvedSender`。
- 配对 —— `normalizePairingCode`、`formatPairingCode`、`generatePairingCode`、`pairingRoomId`、`pairingMacKey`、`computePairingMac`、`requestGrants`、`RequestGrantsOptions`、`PairRequest`、`PairResponse`、`PairError`。失败时产生 `IdentityError`，其 `code` 为 `INVALID_PAIRING_CODE`、`PAIRING_TIMEOUT`、`PAIRING_REJECTED`（远端错误码在 `details.code` 中）、`PAIRING_INVALID_GRANT` 或 `JOIN_FAILED`。

`stableStringify` 按 UTF-16 代码单元对键排序，与区域设置无关。0.4.1 及更早版本使用 `localeCompare`；如果键在同一位置上大小写或标点不同（如 `updatedAt` 与 `updated_at`、`dataUrl` 与 `database`），排序结果会改变，此类 wire 的签名无法在新旧版本之间通过验证。配对格式不受影响。`ed25519PublicKeyFromDidKey`、`isEd25519DidKey` 以及基于它们的功能会拒绝非规范编码的公钥和小阶公钥。

## `./peer`

`signPeerProof(identity, { room, peerId, context? })` 对绑定关系签名。`verifyPeerProof(proof, { room, peerId, contexts? })` 返回 `{ did, leaf }` 或 `null`；请使用实际的房间及传输层提供的发送方 ID，而不是消息中自称的 ID。两者都是签名的 DID；收到的证明中附带的旧格式委托会被忽略。任何见过证明的人都可以再次出示它，因此新代码应使用已认证的会话和 [`./auth`](#auth)。`attachProof(profile, proof, { maxBytes? })` 在合并后的 JSON 超出默认 7,800 字节的预算时，会丢弃旧格式的委托。详见[节点证明契约](docs/peer-proof.md)。

迁移时，请使用旧版上下文签名，并显式列出接受的上下文（例如 `contexts: ["mistseed/peer-did/v1", "tc-linkai/peer-did/v1"]`）。根入口（`@tik-choco/mistseed`）重新导出各子路径的全部内容。

## `./auth`

判断对方是谁、可以做什么。用法和 protocol 规范的链接见 [docs/auth.md](docs/auth.md)。规范目前是草案，对方也需要支持。

```ts
import { createAuthRoom, openAuthState } from "@tik-choco/mistseed/auth";
import "@tik-choco/mistseed/auth/elements";

const auth = createAuthRoom({
  room: roomId, self: myDid, sessions, state: await openAuthState(), allow: person => friends.has(person),
  onMessage: (peer, node, use, data) => { if (peer.can(use)) show(peer.person, data); },
});
const status = document.querySelector("mist-device-status");
status.source = auth;
status.pair = code => pairWithDevice({ code, leaf: myDid, app: "my-app" });
```

- `createAuthRoom(options)` 把一个房间的各部分连接起来：出示并保存 Grant、交换吊销记录，并在处理应用消息之前完成验证。`peer(node)` 给出 `person` 和 `can(use)`，`status()` 说明此设备是否仍算本人的设备，`reconnect()` 重新寻找 root。若过期的 `tunnel` 显示 `restore: "confirm"`，则向 mistl 请求批准，可通过 `status().reopen` 查看回复。`sessions` 需传入 [`RoomSessions`](docs/auth.md#what-the-session-library-supplies)，mistseed 不包含它。
- `openAuthState()` 把本源的状态记录保存在 IndexedDB 中。无法读取时抛出 `AuthError`，不会从空状态开始。
- `peer.unconfirmed` 表示 Grant 已过期的设备最后代表的是谁，仅供显示。`./auth/elements` 的 `peerLabel(peer, nameOf, locale?)` 返回带“未确认”标记的名字。
- `deviceStatus(leaf, { uses?, store?, rootReachable? })` 无需房间即可返回状态：`none`、`active`、`expiring`、`expired`、`revoked` 或 `replaced`。
- `createPeer(room, sessions, policy)` 是 `createAuthRoom` 内部的部件，提供 `person`、`holder`、`can(use, act?, res?)` 和 `present(grant)`。`sessions.did(purpose)` 必须返回在已认证会话中证明过的 DID；mistseed 不包含会话本身。没有会话时，`person` 为 undefined，`can` 为 false。
- `issueGrant(signer, { aud, rel, use, act?, res, nbf?, ttlMs?, par?, to?, lim? })` 为自己的设备（`rel: "device"`）或他人（`"guest"`）签署 Grant。`verifyGrant(raw, request, store)` 进行验证，不通过时抛出 `AuthError`。资源用 `grantResource(...segments)` 书写。操作和期限见 `GRANT_PURPOSES`：最长 14 天，`tunnel` 和 `agreement` 为 24 小时。默认值：`chat` 和 `profile` 为 14 天，其他轻量用途为 7 天。
- `saveGrants`、`loadGrantFor(leaf, use, { res? })`、`grantsToRenew`、`subscribeGrants`、`clearGrants` 处理本浏览器收到的 Grant。
- `StateStore` 保存已知 root 的状态记录（设备、吊销、root 继承）。用 `issueState`、`issueSuccession`、`nextRootCommitment` 和 `mistsignRevocation` 创建记录。
- `createAuthGossip` 在已建立的会话上交换记录和 Grant，`createStatePublisher` 让自己的记录保持最新。
- `createSessionMemory()` 记住使用会话的对方，以便丢弃冒用其名义的未认证消息。

### `./auth/elements`

导入后会定义两个 Web Components，无需样式表。颜色遵循 `--mist-*`（`fg`、`bg`、`muted`、`border`、`accent`、`warn`、`danger`），语言由 `locale` 指定（`en`、`ja`、`zh`，默认使用页面语言）。

- `<mist-device-status>` 在一切正常时不显示任何内容；快到期时显示期限，过期后显示“需要重新连接”和按钮，被移除时给出提示。如果还设置了 `pairAsNew`，被移除的设备也会显示按钮：说明新 DID 会改变同源所有应用中的身份，只有用户同意后才[重新配对](docs/auth.md#using-a-removed-device-again)。请设置 `source`（`createAuthRoom` 的结果）和 `pair`。按钮先寻找 root，失败时才打开配对。它的高度不变，也不改动页面的其他部分。
- `<mist-pairing>` 只显示配对表单。请设置 `pair`；成功后触发 `mist-paired`。

## `./avatar`

- `sealAvatar(plain)` 返回 `{ bytes, key }`；`unsealAvatar(bytes, key?)` 解密或读取旧版明文形象。`isSealedAvatar`、`SEALED_AVATAR_NAME`、`formatAvatarRef(cid, key?)`、`parseAvatarRef(value)`、`avatarRefCid(ref)` 保持 TCAV v1 和 `cid.base64url(key)` 兼容（只有 CID 表示旧版明文）。密封保护已存储的传输数据，并非 DRM。这些原语以及 `withTimeout(task, ms)`、`bounded(task, ms)`、`AvatarUnavailableError`、`AVATAR_FETCH_TIMEOUT_MS` 也可从无需 mistlib-web 的 `./avatar/core` 导入。
- `createAvatarSource(options?)` 返回 `get(cid)`、`publish(name, bytes, { pin?, fromVault? }?)`、`retain(cid)`、`release(cid)`、`clear()`。默认使用已配置的共享节点，延迟加载 mistlib-web；可注入 `fetch`、`store`、`pin`、`networkEnabled`、`offlineGet` 和 `offlinePin` 接入应用队列或本地存储。每个实例的 LRU 默认限制为 48 MiB（粗精度指针为 32 MiB）和 64 项，可通过 `cacheBytes`、`maxEntries`、`timeoutMs`（默认 30 秒）调整。返回的数组是共享只读数据。超时不会取消传输或改变 pin 操作顺序；`clear()` 仅清除已完成的缓存。从本地存储发布的数据不缓存（默认后端接管缓冲区所有权）。离线时若缓存未命中且无本地读取后端则拒绝；没有本地 pin 后端时 pin 操作也会拒绝。

### VRM 使用条件（`./avatar`）

- `normalizeVrmMeta(gltfJson)` 读取 VRM 0.x / 1.0 的显示元数据，也可从 `./avatar/library` 使用。`projectVrmMeta(value)` 验证采用库格式的元数据。
- `classifyVrmUsage(meta, terms?)` 返回 `{ selfUse, distribute, reasons }`，取值为 `"allowed"`、`"denied"` 或 `"unknown"`，未知绝不视为允许。`terms`（`VrmTermsV1`：`selfUse`、`redistribution`、`commercial`、`modification`、`sexualExpression`、`violentExpression`、`url`、`note`）是随购买的模型附带的个别条款：可以增加限制，或确定元数据未规定的项目，但不能推翻元数据中的“不允许”（冲突时取更严格者）。VRM 0.x 没有再分发字段，因此始终视为不可分发。理由以 `redistribution-not-in-vrm0` 等固定代码返回。
- `chooseVrmDisplayMode(usage)` 返回 `"share-model"`（共享模型本体）、`"local-only-with-fallback"`（仅在自己的画面显示，向对方显示获得许可的 `fallbackAvatar`）或 `"blocked"`（自己也不可使用）。
- `vrmUsageItems(meta, { terms?, credit?, lang? })` 按 VRoid Hub 使用条件返回显示项目（`avatar`、`sexual`、`violent`、`commercial`、`redistribution`、`modification`、`credit`），提供英文、日文和中文文本（`lang`：`"en"`、`"ja"`、`"zh"` 或 `"ja-JP"` 等标签）。此处的元数据没有性表现和暴力表现字段，除非个别条款说明，否则显示“未注明”。
- `VrmModelV1` 新增可选字段 `source`（购买来源）、`terms`、`credit` 和 `fallbackAvatar`（`{ ref, name?, licenseName?, licenseUrl? }`，ref 须指向许可共享的模型）。没有这些字段的旧记录仍可读取；之后的写入省略它们时，库会保留原值。购买来源和条款可能不宜公开，此时请不要放入公开目录。

## `./avatar/library`

[VRM 形象 v1](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/vrm-avatar-v1.md) 的同源 IndexedDB 模型库（`tc-vrm-library` v1），无需 mistlib-web。

- `openVrmLibrary({ indexedDB?, crypto?, budgetBytes?, dbName? })` 返回延迟打开的模型库。`putLocal(bytes, { meta, name?, pin?, pending?, ... })` 使用不可导出的 AES-256-GCM 密钥加密为 TCAV，返回 `local:<SHA-256 checksum>` 或 `null`；明文不超过 50 MiB。`putForeign(cid, envelopeBytes, meta?)` 将收到的 TCAV 原样保存到 `cid:<cid>`，不保存密钥或 `vrmRef`。若尚无目录信息，省略未知的 checksum 与 `meta`。头部和大小检查不等于认证，使用前需验证收到的字节、密钥与 checksum。
- `get(id)` 返回本地模型明文或外来 TCAV，并更新 LRU；`getMeta(id)`、`list({ origin? })`（条目包含 `storageId`）、`remove(id)`、`touch(id)`、`setPinned(id, pin)` 和 `usage()` 管理模型库。容量按 TCAV 字节计算，默认 200 MiB 预算仅针对外来模型，以跨标签页原子事务执行 LRU 淘汰。`pin` / `pending` 保留上传状态，并不阻止外来缓存淘汰。存储或加密 API 不可用时退化为 `null`、`false`、`[]` 或零用量；绝不回退到明文存储。
- `addAlias(kind, value, id)` / `resolveAlias(kind, value)` 支持 `"checksum"`、`"cid"` 和 `"record"`（值为 `[appName, oldId]`）；自动创建 checksum 别名。`normalizeVrmMeta(gltfJson)` 规范化 VRM 0.x / 1.0 的显示元数据，无法识别版本时返回 `null`。类型包括 `VrmModelV1`、`VrmCatalogModelV1` 和 `LibraryMetadataV1`；`vrmRef` 仅限本地，不放入公开目录。旧数据库的读取和迁移由各应用负责。

## `./envelope`

与 mistl 等 tc 应用共享的签名 JSON 格式 [TC Signed Envelope v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/signed-envelope-v2.md)。无需 mistlib-web。

- `parseStrictJson(text | bytes)` 拒绝无效 UTF-8、BOM、重复键、孤立代理项以及非安全整数的数值；`canonicalJson(value)` 按 UTF-16 码元顺序排序键。失败时抛出带 `reason` 的 `StrictJsonError`。
- `signEnvelope(signer, { kind: "record" | "peer", ... })` 接受 `DidIdentity` 或 `DidSigner`、可选的设备 `grant`，并生成 peer 的 `nonce`。`envelopeSigningBytes(envelope)` 为 `tc-signed-envelope/v2\n` + 去掉 `signature` 的规范 JSON。
- `verifyEnvelope(raw, context)` 依次检查大小、严格解析、结构、房间/发送方/接收方/时效或 record 的未来时间上限、签名、Grant（record 按 `ts`，peer 按 `now`）和重放，返回 `{ ok: true, leaf, person, delegated, legacyDelegation, envelope, digest }` 或 `{ ok: false, reason }`。无效的 Grant 不会退回为 leaf 身份。带 Grant 的信封需要 `context.grants: { store, verifier?, request(envelope) }`，其中 `request` 返回该信封所代表的用途、操作和资源。请使用 `person`，而不是 `envelope.personId`。各 `type` 的授权由应用负责。
- `createNonceCache({ capacity })`：仅在授权后调用 `admit(envelope, now)`；容量不足时拒绝新条目，而不是淘汰仍有效的条目。`recordDigest(envelope)` 与 `compareRecords(a, b)` 实现 `(rev, ts, digest)` 合并顺序。大小上限导出为 `PEER_ENVELOPE_MAX_BYTES`、`RECORD_ENVELOPE_MAX_BYTES`、`ENVELOPE_ID_MAX_BYTES`、`ENVELOPE_GRANT_MAX_BYTES`、`ENVELOPE_DELEGATION_MAX_BYTES`。

协议的跨语言测试向量通过 `npm run sync-vectors` 复制（仅比较用 `-- --check`），并由 `npm test` 运行。v1 wire 与 peer proof 保持不变。

## `./profile`

[用户资料 v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/user-profile-v2.md) 将 2D 的 `tc:profile` 记录与房间内 3D 的 `tc:avatar` peer 消息分离。无需 mistlib-web。

- `validateProfileBody(body)` / `validateAvatarBody(body)` 返回 `{ ok: true, body }`（仅含已知字段）或 `{ ok: false, reason }`，对应类型为 `ProfileBody` / `AvatarBody`。忽略未知字段，但拒绝资料中的五个保留名称；签名验证和转发仍保留收到的原始 JSON。
- `nextProfileRevision(previous, body, now)` 创建完整快照，`rev` 加 1（首次为 1），仅在已知内容变化时单调更新 `updatedAt`。省略可选字段表示清除。
- 按来源选择的 `normalize…Profile(value)`（如 `normalizeTcLinkaiProfile`、`normalizeMistlIpcProfile`、`normalizeTcChatPeerProfile`）返回 `{ body?, vrmRef?, inlineImage?, aliases }`。省略无效字段，内联图像和 VRM ref 不进入资料正文。旧版签名数据须按原规范验证，再由本人签署新的 v2 记录后共享。

仅验证正文不能授权信封，请使用签名消息辅助函数（均无需 mistlib-web）：

- `buildProfileEnvelope(signer, { personId?, grant?, previous?, body, now })` 验证正文并签署下一条 `tc:profile` 记录（`recordId = personId`、`op: "put"`，`rev`/`updatedAt` 来自 `nextProfileRevision`）。正文无效或含签名超过 7,800 UTF-8 字节时抛出 `ProfileError`（`reason` 为正文原因或 `"profile-size"`），结构问题抛出 `EnvelopeError`。连续更新时传入 `previous: { rev: envelope.rev, body: envelope.body }`。
- `buildAvatarMessage(signer, { roomId, peerId, toPeerId?, body, grant?, now })` 在 `validateAvatarBody` 之后签署绑定房间的 `tc:avatar` peer 消息。
- `acceptProfileRecord(raw, { now?, isKnownDigest?, grants? })` / `acceptAvatarMessage(raw, { roomId, senderPeerId, selfPeerId, now?, nonces?, grants? })` 先执行 `verifyEnvelope`，再应用应用层规则，返回 `verifyEnvelope` 的成功对象加上已验证的 `body`；失败为 `{ ok: false, reason }`（信封原因、`profile-authorisation` / `profile-size` / `avatar-authorisation` / `type`，或正文原因）。`acceptProfileEnvelope(raw, context)` 按 `type` 同时处理两种通道。nonce、digest 的登记由调用方在应用之后进行（`nonces.admit(envelope)`）。
- `publishSharedProfile(cid)` / `readSharedProfile()` / `subscribeSharedProfile(callback)` 使用共享总线的 `user-profile` 主题（localStorage 键 `tc-shared-user-profile-v1`，`meta: {}`）。CID 指向最新已签名的 `tc:profile` 信封 JSON，其存储与验证由调用方负责；总线的 `from` / `updatedAt` 不构成认证。末尾可选参数 `{ bus?, app? }`。

VRM ref 只通过绑定到房间的 peer 消息发送，不放入 `user-profile` 总线或可中继的记录。

## `./profile/image`

- `makeProfileImage(blob | bytes)` 居中裁剪、缩小并重新编码，返回边长不超过 256 px、大小不超过 128 KiB 的正方形图像 `{ bytes, mime }`（优先 WebP，回退 JPEG）。需要浏览器的 `createImageBitmap` 与 OffscreenCanvas 或 DOM canvas。
- `sniffImage(bytes)` 返回 PNG/JPEG/WebP 的 MIME 或 `null`；`await checkProfileImage(bytes)` 检查大小、magic bytes 与解码尺寸，返回 `{ mime, width, height }` 或 `null`。
- `createProfileImageSource({ fetch?, store?, timeoutMs? })` 提供 `get(cid)` 和 `publish(name, bytes, { pin? }?)`（默认 pin），无效图像会被拒绝。无需 mistlib-web 即可加载入口，默认操作延迟使用已配置的共享节点。可注入 `fetch(cid, maxBytes)` 和 `store(name, bytes, pin)`；目前 `storage_get` 仅支持完整获取，因此默认在获取后、解码前检查字节上限。

## `./achievements`

按应用记录游玩时间、游玩次数、首次与最近游玩时间以及成就解锁。可离线使用，并能合并本人多台设备的记录。无需 mistlib-web。**这些数值由用户端自行申报，mistseed 不保证其正确性；签名只能说明是谁申报的。** 参见[数据格式与限制](docs/achievements.md)。不包含 UI、排行榜和匹配功能。

```ts
import { achievementsVaultAdapter, openAchievements, sharePlayHistory, verifyPlayHistory } from "@tik-choco/mistseed/achievements";
import { createVault } from "@tik-choco/mistseed/mistvault";

const store = openAchievements({ app: "my-game" });
const stop = store.trackPlayTime();
if (store.unlock("first-win") === "unlocked") showToast("first-win"); // showToast: 应用自己的 UI
const { playMs, playCount, firstPlayedAt, lastPlayedAt, achievements } = store.history();

// 在本人的设备之间同步。本人启用保管库后生效。
const vault = createVault({ adapter: achievementsVaultAdapter(store), transport });

// 在本人选择共享的字段和对象之前，一律不公开。
store.setSharing({ to: [friendDid], fields: ["playCount", "achievements"] });
const shared = await sharePlayHistory(identity, store, { viewer: friendDid }); // 未获允许时为 undefined
if (shared) sendInSession(JSON.stringify(shared));

// 在对方的设备上
const result = await verifyPlayHistory(received, { self: friendDid }); // { ok: true, person, history, ... } | { ok: false, reason }
```

- `openAchievements({ app, storage? })` 打开 localStorage 中该应用的记录。每个页面只打开一次并共用。此处的应用名不超过 64 个字符。
- `trackPlayTime()` 仅在页面可见时计时，并返回用于停止计时的函数。每 15 秒以及页面隐藏或关闭时保存。同时统计游玩次数：在 5 分钟（`sessionGapMs`）内返回（例如刷新页面）仍算同一次。
- `unlock(id)` 返回 `"unlocked"`、`"already-unlocked"` 或 `"not-saved"`，并保留首次解锁时间。只存储 ID，名称和图标由应用自行保管。
- `history()` 返回所有已同步设备的合计；时间未知时为 `null`。`read()` 以原有格式 `{ v, app, playMs, updatedAt, achievements: [{ id, unlockedAt }] }` 返回同样的内容。`listPlayHistories()` 和 `listAchievementRecords()` 涵盖同源下的所有应用。
- `achievementsVaultAdapter(store)` 用于 `./mistvault` 的 `createVault`，参见 [transport 的创建方法](#内置库)。若通过其他通道连接本人的设备，请使用 `snapshot()` 和 `merge(snapshot)`：重复合并不会重复计数。
- `sharePlayHistory(signer, store, { viewer?, grant?, now? })` 只对 `setSharing` 允许的字段签名。`verifyPlayHistory(raw, { self, now?, grants? })` 验证该记录，并拒绝发给他人的记录。
- `signAchievements(signer, record, { grant?, now? })` 返回原有格式的已签名信封。它不检查 `sharing()`，请优先使用 `sharePlayHistory`。`verifyAchievements(raw, { now?, grants? })` 验证收到的 JSON；请自行比较 `person` 与预期的 DID。

## `./lobby`

列出游戏的公开房间并分配座位，无需游戏服务器。参见[消息格式与限制](docs/lobby.md)。不包含自动匹配、排行榜和 UI。只和朋友一起玩时，分享房间链接即可。

```ts
import { configureNode, acquireRoom } from "@tik-choco/mistseed/node";
import { openLobby } from "@tik-choco/mistseed/lobby";
import { verifyPeerProof } from "@tik-choco/mistseed/peer";

configureNode({ app: "my-game" });
const lobby = await openLobby({ app: "my-game", signer: identity, onChange: () => render(lobby.rooms()) }); // render: 应用自己的 UI

// 房主
const room = lobby.host({ capacity: 4, mode: "duel", title: "Anyone welcome" });
acquireRoom(room.roomId);
// 在对局房间中，每次收到来宾的节点证明时：
const player = await verifyPeerProof(proof, { room: room.roomId, peerId: fromId });
if (player && room.claim({ peerId: fromId, person: player.did })) startPlaying(fromId);

// 来宾
const seat = await lobby.join(lobby.rooms()[0]);
if (seat.ok) acquireRoom(seat.roomId); // 然后将 signPeerProof(identity, { room: seat.roomId, peerId: currentNodeId() }) 发送给 seat.hostPeerId
```

- 打开大厅会与陌生人直接连接，对方可能得知用户的 IP 地址。请仅在用户主动选择查找公开房间后打开。调用 `host()` 之前不会发布任何内容。
- `openLobby({ app, version?, signer, grant?, store?, isBlocked?, onChange?, transport? })` 在共享节点上加入大厅。只有 `app`、`version` 和 MistLib 引擎版本都相同的玩家才能相遇。`isBlocked(did)` 返回 true 时，会隐藏该用户的房间并拒绝其请求。
- `rooms()` 以 `{ id, host, hostPeerId, mode, title, capacity, open, lastSeenAt }[]` 返回其他人的房间。`title` 是不可信的文本。最后一次发布后 35 秒，房间会从列表中消失。
- `host({ capacity, mode?, title?, holdMs? })` 发布一个房间；`capacity`（2–64）包含房主。返回 `{ id, roomId, seats(), claim(player), release(peerId), close() }`。在用 `claim()` 确认来宾之前，座位默认保留 30 秒。来宾离开时调用 `release()`，对局开始时调用 `close()`；已保留的座位之后仍可确认。
- `join(room, { timeoutMs? })` 返回 `{ ok: true, roomId, host, hostPeerId, holdMs }` 或 `{ ok: false, reason }`，`reason` 为 `"full"`、`"closed"`、`"refused"`、`"timeout"` 或 `"lobby-closed"`。
- `close()` 离开大厅并撤下自己发布的房间，不影响对局房间。`setNetworkEnabled(false)` 也会关闭大厅。

## `./testing`

供在 Node.js 中运行的测试使用，不用于应用代码。`checkRoom({ browserType, url, join, send, received, leave, ... })` 会在两个 Chromium 进程中打开应用，检查加入房间、双向收发消息、刷新后恢复连接以及离开房间。mistlib 和 WebRTC 都是真实的；中继在测试进程内运行，不与外部通信。Playwright 1.48 或更高版本由应用安装并传入。自行打开浏览器的测试可通过 `LocalRelays` 和 `isolatedArgs` 使用同样的中继。检查步骤、示例和局限请参阅 [docs/room-check.md](docs/room-check.md)。

## 兼容性

这些模块实现 tik-choco 协议现有的数据契约，不会重命名 wire 版本或键。

| 模块 | 契约 / 存储 |
| --- | --- |
| `./node` | 整个页面仅有一个 MistNode；仅在 `nodeId: "tab"` 时使用 sessionStorage `${app}:node-id`（或 `nodeIdKey`） |
| `./signaling` | `reference/mistSignaling.ts`：`nostr_auto` 模式（可发现 `nostr` 节点；协议参考仍写作 `nostr`），公开的邀请码组合 `tik-choco-v1` / `tik-choco-public-v1`；无存储 |
| `./mistai` | `MistNodeLike` 适配器（结构与 mistai 兼容）和 `@tik-choco/mistai`；适配器无额外的存储键 |
| `./mistlib`、`./mistvault`、`./mistsign`、`./mistlib-mcp` | 原样重新导出；契约和存储以各库为准 |
| `./bus` | `SHARED_BUS.md` v1：localStorage `tc-shared-<topic>-v1`、BroadcastChannel `tc-shared-bus-v1`、window 事件 `tc-shared-bus-local-update` |
| `./manifest` | `app-manifest.md` v1：localStorage `tc-app-manifest:<app>` |
| `./identity` | `did-identity.md`：localStorage `tc-shared-did-identity-cid-v1` 和 `${app}-did-identity-v1`；mistlib 记录以 `tc-shared` 为名存储。迁移会读取下方列出的六个旧版键。[`docs/identity-key-store.md`](docs/identity-key-store.md) v1（mistseed 专有的新规范）：IndexedDB `tc-shared-did-keys` v1，localStorage `${app}-did-public-v1` 和 `tc-shared-did-public-v1` |
| `./identity` 配对 | [`docs/auth.md`](docs/auth.md#pairing-version-2) 的配对 v2，使用由配对码派生的 `tc-did-pair-…` 房间；旧的 `tc-shared-did-delegation-v1`（localStorage）仅供读取和清除 |
| `./peer` | `did-identity.md` 中的房间/传输层节点证明，支持通用上下文；无存储 |
| `./auth` | protocol 的 Grant v1 和状态记录 v1（草案）、[`docs/auth.md`](docs/auth.md)：localStorage `tc-shared-did-grants-v1`、`mistseed-auth-sessions-v1`、`mistseed-auth-persons-v1`，IndexedDB `mistseed-auth` v1；无需 mistlib-web |
| `./avatar/library` | `vrm-avatar-v1.md`：IndexedDB `tc-vrm-library` v1（`models`、`metadata`、`keys`、`aliases`）；无需 mistlib-web |
| `./envelope` | `signed-envelope-v2.md`：签名域 `tc-signed-envelope/v2`、规范 JSON、字段 `grant`；无存储，无需 mistlib-web |
| `./profile` / `./profile/image` | `user-profile-v2.md`：`tc:profile` / `tc:avatar` 正文、CID 引用的图像；不新增存储键 |
| `./achievements` | [`docs/achievements.md`](docs/achievements.md) v1（mistseed 自有的新契约）：localStorage `tc-shared-achievements-v1:<app>` 和 `tc-shared-achievements-history-v1:<app>`、保管库 app `mistseed-achievements.<app>`、信封 type `mistseed:achievements` 和 `mistseed:play-history`；无需 mistlib-web |
| `./lobby` | [`docs/lobby.md`](docs/lobby.md) v1（mistseed 自有的新契约）：房间 `mistseed/lobby/v1/…` 和 `mistseed/match/v1/…`，信封 type `mistseed:lobby-*`；无存储 |

默认的旧版 DID 键（只读）：`tc-linkai-did-identity-v1`、`tc-storage-did-identity-v1`、`tc-chat-did-identity-v1`、`tc-vrm-viewer-did-identity-v1`、`tc-news-did-identity-v1`、`tc-vrsns2-did-identity-v1`。应用自身的镜像可写。共享总线和清单的值依赖同源信任边界，未进行签名。

## 开发

`npm install`、`npm run build`、`npx tsc --noEmit`、`npm test`、`npm pack --dry-run`。`npm run test:interop` 测试与已发布的 `@tik-choco/mistai` 和 `@tik-choco/mistvault` 的互操作性。`npm run test:room` 在两个真实浏览器中检查内置的 mistlib。打包时仅包含编译后的 `dist`、`llms.txt`、`skills`、README、LICENSE 和包元数据。`src/__tests__/agent-docs.test.ts` 检查 README、`llms.txt` 和技能中固定的版本、入口点和链接是否与 `package.json` 一致。

**发布准备。** 在 `develop` 上用 `just publish status` 查看当前版本，用 `just publish stable --dry-run` 或 `just publish beta --dry-run` 预览发布流程。`just publish stable` 或 `just publish beta` 运行与 CI 相同的检查，并在版本升级后通过 `guru` 推送。若所选渠道已有未发布的版本，则沿用该版本。加上 `--push` 会合并并推送到 `main`。CI 将稳定版以 `latest`、测试版以 `next` 暂存到 npm，等待维护者批准。

## 状态

仍在积极开发中，1.0 之前 API 尚未稳定。存储键和 wire 格式遵循现有协议契约，不会重命名。

## 许可

[Mozilla Public License 2.0](LICENSE)
