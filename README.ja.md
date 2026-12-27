<div align="center">

# mistseed

**mistlib を使うブラウザアプリ向けのヘッドレスなアプリ基盤**

[![npm](https://img.shields.io/npm/v/@tik-choco/mistseed?logo=npm&logoColor=white&label=npm&color=cb3837)](https://www.npmjs.com/package/@tik-choco/mistseed)
[![license](https://img.shields.io/badge/license-MPL--2.0-blue)](LICENSE)

[English](README.md) · 日本語 · [简体中文](README.zh.md)

</div>

---

`@tik-choco/mistseed` は tik-choco の P2P エコシステムに属するブラウザアプリ向けのヘッドレスな TypeScript 基盤である。ページごとに 1 つの MistNode を共有するほか、アプリ群の発見用名前空間、同一オリジンの通知バス、DID アイデンティティ、ルームに紐づくピア証明を共有する。UI やフレームワークへの依存はない。

## 特徴

|  |  |
| --- | --- |
| **1 ページに 1 ノード** | アプリの各部で 1 つの MistNode を共有。ルームのリースとルームごとのイベント振り分けを提供 |
| **発見の共有** | アプリ群のシグナリング設定を使うことで、同じアプリ群のアプリ同士が互いのピアを発見する |
| **通知バス** | localStorage、BroadcastChannel、window イベントを使った同一オリジン内の publish/subscribe |
| **DID アイデンティティ** | 1 つの Ed25519 `did:key` をアプリ間で共有し、コードによる端末のペアリングに対応 |
| **権限** | 用途・資源・期限を限った権限（Grant）、サーバー不要の失効、`peer.person` / `peer.can` |
| **ピア証明** | DID をルームとトランスポートのピア ID に紐づけ、トランスポートから報告された情報と照合して検証 |
| **導入は 1 つだけ** | 組み合わせを検証した版の mistlib、mistai、mistvault、mistsign、mistlib-mcp が mistseed と一緒に入る |
| **公開ロビー** | ゲームの公開部屋を一覧にし、参加者の席を確保する。ゲームサーバーは不要 |
| **mistai アダプタ** | 共有ノードを `createNode` ファクトリとして `@tik-choco/mistai` で使う |

## 導入

```sh
npm install --save-exact @tik-choco/mistseed@0.4.4
```

アプリに入れるパッケージはこれ 1 つでよい。mistlib、mistai、mistvault、mistsign、mistlib-mcp も固定した版で一緒に入り、`@tik-choco/mistseed/...` から import できる（[同梱ライブラリ](#同梱ライブラリ)）。同梱する MistLib エンジンは 0.8.0-beta.10 である。同じルームのピアはすべて同じエンジン版を読み込む必要がある。

これらのライブラリをすでに直接入れているアプリでは、それらをアンインストールし、mistseed からの import に置き換える。別の版が残るとエンジンが二重に読み込まれるが、mistlib が 1 ページで動かせるノードは 1 つだけである。

使う入口だけを import すればよい。たとえば `@tik-choco/mistseed/identity/core` は Web Crypto の Ed25519 と Web Storage だけを使い、mistlib を読み込まない。バスとマニフェストも mistlib を初期化しない。

AI エージェント向け: [llms.txt](llms.txt) はパッケージの要約、[skills/mistseed](skills/mistseed/SKILL.md) はアプリに組み込むための [Agent Skill](https://agentskills.io)、[AGENTS.md](AGENTS.md) はこのリポジトリを変更するときの手引きである。前の 2 つは npm パッケージにも含まれる（英語）。

## クイックスタート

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

## 同梱ライブラリ

| ライブラリ | 版 | `@tik-choco/mistseed` からの import |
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

const transport = fromMistseed(node); // mistlib-mcp を共有ノードで使う
```

- 各入口は、元のライブラリの入口が公開するものをすべて、同じ実体のまま公開する。`./mistlib` はブラウザ用ラッパー（`MistNode`、ストレージ、メディア）、`./mistlib/engine` は WASM の低レベル API である。API の詳細は各ライブラリの README を参照。
- 名前が重なるものがあるため、パッケージのルートからはライブラリを再公開しない。サブパスを使う。
- `./mistai/preact` と `./mistvault/preact` は Preact アプリ向けで、アプリ側の `preact` 10 を使う。`./mistvault/testing` はテスト用で、`vitest` が必要である。`./testing` にはアプリ側の Playwright を渡す。ほかの入口に追加のパッケージは要らない。
- `./mistsign` は、分離署名の作成と検証、信頼の判定、複数人の合意、RFC 3161 タイムスタンプの検証を扱う。`./identity` の `DidSigner` をそのまま渡せる。mistsign の `preact`、`elements`、`transport` はまだ中身がないため、mistseed からは公開しない。
- Vite では追加設定なしで動く。`optimizeDeps.exclude` を使っている場合、`./mistlib-mcp` を使うなら `@tik-choco/mistseed` を加えないこと。依存する CommonJS の `ajv` に事前バンドルが必要なためである。`@tik-choco/mistlib` と `@tik-choco/mistlib-web` は除外してもよい。

## `./node`

- `configureNode({ app, nodeId?, nodeIdKey?, config?, onReady?, onError? })` — ノードやノード ID を取得する前に呼ぶこと。設定は最初の利用時に固定される。`config` は `mistSignalingConfig()` の上に浅くマージされる。`onReady(node)` は非同期でもよく、初期化が成功するたびに呼ばれる。フック内で `ensureNode()` を await してはならない。`onError(error)` は現在の有効化世代での初期化失敗（キャンセルを除く）を受け取るが、元の Promise の拒否を置き換えるものではない。
- `nodeId` でノード ID の決め方を選ぶ。ID はページを開いている間は変わらず、`setNetworkEnabled` で切り替えても同じである。
  - `"tab"`（既定）: 乱数の ID を `sessionStorage` の `nodeIdKey`（既定は `<app>:node-id`）に保存する。再読み込みしても変わらない。ストレージが使えない場合はメモリ内に保持する。
  - `"page"`: ページを読み込むたびに新しい乱数の ID にし、何も保存しない。再読み込みしたページを、相手に以前のページと同じノードとして扱わせたくないアプリ向け。
  - `{ did }`: Ed25519 の `did:key` から導く。mistai の `nodeIdForDid(did)` と同じ ID になる。DID は `configureNode` の前に、ノードを必要としない保存先から読み込むこと。別のタブも含め、同時に開いている 2 つのページで同じ DID を使ってはならない。ノード ID が衝突する。
- `ensureNode()` は唯一の実ノードを遅延ロードして初期化する。同時に呼び出された場合は同じ初期化の完了を待つ。`currentNodeId()` は初期化の前でも後でもノード ID を返す。
- `subscribeRoom(roomId, handler)` は購読解除関数を返す。そのルームのタグが付いたイベントだけが届く。ルームに紐づかないトポロジーのヒントはデータではなく `(4, "", null)` の更新通知になる。ノードの `onEvent`/`onRawMessage` スロットを自分で置き換えてはならない。
- `subscribeRoomMedia(roomId, handler)` は購読解除関数を返す。購読者は何人でもよく、それぞれがそのルームで接続中のピアのトラックについて `(eventType, payload)` を受け取る。`100` は追加、`101` は削除（`./mistlib` の `MEDIA_EVENT_TRACK_ADDED` / `_REMOVED`）、`payload` は mistlib の `MediaEventPayload` である。`acquireRoom()` の前に呼ぶこと。ページで最初に呼ぶより前に届いたトラックは失われる。2 人目以降の購読者には、有効なトラックが呼び出しの直後に届く。ノードの `onMediaEvent`/`onRemoteTrack` と併用してはならない。
  - mistlib はトラックがどのルームから届いたかを知らせず、ローカルトラックを参加中のすべてのルームに公開する。そのため、このページと複数のルームを共有するピアのトラックは、そのすべてのルームに届く。同じ `trackId` が、共有するルームごとに別の `track` オブジェクトで届くこともある。ルームを権限の判断に使わず、トラックを受け取る相手は `node.setLocalTrackAudience()` で制限すること。
  - 公開する前に受信相手を指定すること。`registerLocalTrack` は、既定ではその場で全員に公開する。先にルームに参加し、次の順に呼ぶ。

    ```ts
    node.registerLocalTrack("camera", track, { publish: false });
    node.setLocalTrackAudience("camera", allowedNodeIds); // 誰にも送らないなら []
    node.publishLocalTrack("camera");
    ```

    ピアの node ID は、認証してから（[`./auth`](#auth) を参照）リストに加えること。ルームにいることや名乗った名前だけで許可してはならない。切断したらリストから外し、戻ってきたら認証し直す。別のルームに参加するときは、先に `node.unpublishLocalTrack()` を呼び、参加後に登録からやり直す。
  - ピアが切断しても、mistlib は通常 `101` を通知しない。`subscribeRoom` で `EVENT_PEER_DISCONNECTED` を受けたら、そのピアのトラックを片付けること。再接続すると、改めて追加として届く。
- `ensureNode()` の後に `acquireRoom(roomId)` を呼ぶと、リース `{ ready: Promise<void> | null, release(): void }` が返る。送信前に `ready` を await すること。解放は冪等であり、最後のリースを解放すると所有しているルームから退出するが、ノードがすでに独自に参加していたルームからは決して退出しない。第 2 引数に `{ timeoutMs }` を渡すと非同期の参加に期限を設けられる。期限までに参加が完了しなければ、そのリースの `ready` は `RoomJoinTimeoutError` で reject され、リースは自動的に解放される。待っているリースがなくなると、止まった参加から退出し、次の取得では参加をやり直す。`timeoutMs` を省くと、リースは mistlib の参加処理が終わるまで待つ。`acquireExtraRoom(node, roomId, options?)` は下位レベルの構造的なヘルパーである。
- ネットワークは初期状態で有効。`setNetworkEnabled(false)` は `onNetworkDisabled(callback)` で登録したリスナーを登録順の逆順で呼び、保留中の初期化とリースを無効にし、`leaveAllRooms()` でノードを破棄する。再び `ensureNode()` を呼ぶ前に有効化すること。通知が不要になったら `onNetworkDisabled` が返した購読解除関数を呼ぶこと。
- `toBytes(payload)` は型付きビュー、ArrayBuffer、有効なバイト配列を正規化するか、`null` を返す。

## `./mistai`

`@tik-choco/mistai` のすべてと、mistai を共有ノードにつなぐ `createSharedMistaiNode` を公開する。パッケージのルートが公開するのはアダプタだけである。

オプションのイベントコード `{ raw, connected, disconnected }` を `createSharedMistaiNode` の第 2 引数に渡すことで、利用側の定数に合わせられる。省略したコードには mistlib の値を使い、それ以外のイベント種別は無視する。

`MistNodeLike` は構造的なトランスポートインターフェースであり、`@tik-choco/mistai` のものと同じ形なので、ハンドルはどちらのパッケージでも使える。`EVENT_RAW`、`EVENT_PEER_CONNECTED`、`EVENT_PEER_DISCONNECTED`、`DELIVERY_*` は mistlib-web と同じ値を持つ。`createSharedMistaiNode` を `createNode` ファクトリとして渡す（mistai の `Network` または `pairWithDevice`）。呼び出すたびに共有ノードに対する新しい `MistNodeLike` ハンドルが返り、別のエンジンが作られるわけではない。要求した ID は無視し、`currentNodeId()` を使う。ハンドルはルームのリースを共有し、イベントと送信をルームごとに振り分け、非同期の参加処理中はルームごとに最大 32 件の送信メッセージをバッファする。第 2 引数に `joinTimeoutMs` を渡すと各ルームの参加に期限を設けられる。期限切れのルームはバッファした送信を破棄し、次の `joinRoom()` で参加し直す。ハンドルから退出しても他の利用側が破棄されることはない。

ハンドルは mistai の任意メソッド `requireNodeId(nodeId)` を実装している。`peerAuth` を使う `Network` は DID 由来のノード ID を渡してこれを呼び、それが `currentNodeId()` でなければ例外を投げる。これにより、すべてのリモートピアが DID hello を拒否する（`node_mismatch`）事態を防ぐ。`peerAuth` を使うには、`configureNode` に `nodeId: { did }` を渡す。`peerAuth` なしでは、要求した ID はこれまでどおり無視される。

mistai は mistseed なしでも使える。mistai 自身の `createSharedNodeScope(createRealNode)` は別の問題を解く:

| | `createSharedMistaiNode` | mistai `createSharedNodeScope` |
| --- | --- | --- |
| スコープ | ページごとに 1 ノード。mistseed が所有 | 呼び出しごとに 1 スコープ。1 プロセスに分離したスコープを複数置ける |
| wire ID | `currentNodeId()`。要求した ID は無視 | 最初のハンドルの ID |
| ノードの所有 | mistseed。破棄するのは `setNetworkEnabled(false)` だけ | `createRealNode` を渡したアプリ。スコープはノードを破棄せず `leaveRoom(room)` だけを呼ぶ |
| ルームの分離 | ルームごとのリース、イベント、送信 | ハンドルごとのルームと参照カウント |
| 選ぶ場面 | ページで他の mistseed エントリも使う、または複数のライブラリで 1 ノードを共有する | ノードを自分で管理する、または別々の ID が必要（テスト、別個のピア） |

スコープの `createRealNode` に `createSharedMistaiNode` を渡すこともできる。mistai 0.11.0 は `requireNodeId` をスコープ自身の ID とだけ照合するため、`peerAuth` を使う場合はファクトリの中でページのノードを確認する。このスコープのハンドルは、すべて `currentNodeId()` を指定して作る:

```ts
const createNode = createSharedNodeScope(id => {
  const node = createSharedMistaiNode(id);
  node.requireNodeId?.(id);
  return node;
});
```

## `./signaling`

`mistSignalingConfig()` はアプリ群の正規の発見設定の新しいコピーを返す。公開されている salt と invite code は認証情報ではない。トランスポートのオプションは `configureNode` で上書きすること。シグナリング自体を上書きする場合、相互運用性が必要なら発見設定を一致させたままにする必要がある。

## `./bus`

`createSharedBus(appName)` は `publish(topic, cid, meta)`、`read(topic)`、`subscribe(topic, callback)`（購読解除関数を返す）を返す。CID の解決は呼び出し側が行う。メタデータをインラインで持つ場合は `""` を使うこと。購読側は最新のレコードを読み、ローカルイベント、BroadcastChannel、storage イベントを通じて複数回通知されることがある。`read` はレコードがないか不正な場合に `null` を返す。アプリ名は ASCII の英字、数字、ピリオド、アンダースコア、ハイフンで構成する 1〜128 文字で、先頭は英字または数字であること。

## `./manifest`

`writeAppManifest({ app, version?, busVersion?, publishes, consumes, reads })` は `v: 1` と `updatedAt` を付与する。`readAppManifest(app)` と `listAppManifests()` は有効なレコードを読む。マニフェストはアプリが自己申告する機能であり、認可ではない。`BUS_VERSION`（`./bus` で提供）は診断用のバージョンである。

## `./identity`

`ensureSharedDidIdentity({ app, backend?, storage?, legacyKeys?, allowReplacement? })` はバックエンドが指定されていれば共有 CID のレコードを解決し、次にアプリ自身のミラーと旧キーを調べ、それでもなければ DID を生成する。結果の永続化とミラーへの書き込みはベストエフォートで行う。バックエンドがなければローカルだけで解決する。代わりになるミラーがなく、共有レコードがあるのに読めない場合、`ensureSharedDidSigner` が記録した DID がある場合、localStorage か IndexedDB の失敗でその有無を確かめられない場合は、別の DID を作らずに `DidKeyStoreError` を投げる（`KEY_STORE_UNAVAILABLE` は後で再試行、`KEY_MISSING` は見つからない）。`allowReplacement: true` は、元の DID を失うことに利用者が同意した後にだけ渡す。`legacyKeys` は既定の移行対象リストを置き換えるものであり、アプリ自身のミラーは置き換えない。`getStoredDidIdentity({ app, storage? })` はそのミラーを同期的に読む。オプションの storage は `getItem`/`setItem` の実装である。

`ensureSharedDidSigner({ app, shareWithLegacyApps, backend?, ... })` は同じ DID を解決するが、秘密鍵を取り出し不可の鍵として IndexedDB に置き、`{ identity, signer, persisted }` を返す。`signer` は `DidSigner` を受け取る関数にそのまま渡せる。同一オリジンの全アプリがこの関数に移るまでは `shareWithLegacyApps: true` にする。`false` では IndexedDB の外に秘密鍵を書かない。別の DID を黙って作ることはなく、代わりに `DidKeyStoreError`（`KEY_STORE_UNAVAILABLE`、`KEY_MISSING`）を投げる。`getStoredPublicDid({ app, storage? })` は公開情報を同期的に読む。[鍵ストアと移行手順](docs/identity-key-store.md) を参照。

`await nodeStorageBackend()` はこの端末の mistlib の key-value 領域にレコードを保存し、共有ノードを利用できなければ `undefined` を返す。この領域は peer から読めない。以前の版が `storage_add` で保存したレコードはここへ移し、元のブロックを削除する。peer に問い合わせることはない。レコードは秘密鍵を含むため、`storage_add` に渡したり、CID や内容を通知バスや通信に載せたりしないこと。このレコード専用なので、プロフィールなど他のデータはアプリ自身の `storage_add` で保存する。

`pairWithDevice({ code, leaf, app, use?, timeoutMs?, createNode? })` はルート鍵を持つデバイス（例: `mistl key pair`）とペアリングし、`leaf` に対する [Grant](docs/auth.md) を検証して保存し、返す。`use` は求める用途で、既定は `chat`、`profile`、`ai`、`escrow`。`createNode` の既定値は `createSharedMistaiNode`。`pairWithMistl` はエイリアスである。`pairingError(error)` は失敗を `"code" | "timeout" | "rejected" | "network" | "failed"` に対応づける。

`sharedDidRenewal({ did, backend })` は、共有 DID の鍵の作り直しを利用者に案内するか（`ask`）を返す。`postponeSharedDidRenewal({ did })` は、同一オリジンの全アプリで案内を 7 日間止める。`renewSharedDid({ app, did, agreed: true, backend, signal? })` は、同一オリジンの全アプリで DID を置き換える。案内を出す版はまだない。[詳細](docs/identity-key-store.md#renewing-the-shared-did)。

`pairAsNewDevice({ code, leaf, app, store, agreed: true, shareWithLegacyApps, backend?, signal?, ... })` は、root に解除された端末のためのもの。新しい DID でペアリングし、成功すると同一オリジンの全アプリで `leaf` を置き換えて、新しい `SharedDidSigner` を返す。失敗すれば何も変わらない。`agreed: true` は、利用者がこの変更に同意した後にだけ渡す。[詳細](docs/auth.md#using-a-removed-device-again)。

`./identity` は `did-identity.md` の正規の TypeScript 実装である。DID と署名の部品は、`@tik-choco/mistai/identity`（双方向を互換性テストでカバーしている）および mistl の Rust 移植版と wire 互換である:

- did:key — `createDidIdentity`, `parseStoredDidIdentity`, `publicDidIdentity`, `signStringWithDidIdentity`, `verifyStringWithDid`, `publicKeyMultibaseFromEd25519`, `didKeyFromEd25519PublicKey`, `didKeyFromPublicKeyMultibase`, `ed25519PublicKeyFromDidKey`, `isEd25519DidKey`; 型 `DidIdentity`, `PublicDidIdentity`。
- 旧形式の委任（読み取り専用） — `DelegationV1`, `delegationSigningPayload`, `verifyDelegation`, `parseDelegation`, `SHARED_DELEGATION_KEY`, `loadDelegation`, `clearDelegation`。端末を root 本人として扱う根拠にはならない。[変更点](docs/auth.md#delegationv1-is-not-accepted) を参照。
- 正規の文字列化 — `stableStringify`。
- 署名付き wire — `signWire`, `verifyWire`, `resolveWireSender`, `ResolvedSender`。
- ペアリング — `normalizePairingCode`, `formatPairingCode`, `generatePairingCode`, `pairingRoomId`, `pairingMacKey`, `computePairingMac`, `requestGrants`, `RequestGrantsOptions`, `PairRequest`, `PairResponse`, `PairError`。失敗は `IdentityError` で、`code` は `INVALID_PAIRING_CODE`、`PAIRING_TIMEOUT`、`PAIRING_REJECTED`（相手側のコードは `details.code`）、`PAIRING_INVALID_GRANT`、`JOIN_FAILED` のいずれか。

`stableStringify` はロケールに関係なく、キーを UTF-16 のコード単位順に並べる。0.4.1 までは `localeCompare` を使っていたため、同じ位置で大文字・小文字や記号が異なるキー（`updatedAt` と `updated_at`、`dataUrl` と `database` など）では順序が変わり、そのような wire の署名は新旧の版の間で検証に失敗する。ペアリングの形式は影響を受けない。`ed25519PublicKeyFromDidKey`、`isEd25519DidKey` と、それらを使う処理は、正規でない符号化の公開鍵と位数の小さい公開鍵を拒否する。

## `./peer`

`signPeerProof(identity, { room, peerId, context? })` は紐づけに署名する。`verifyPeerProof(proof, { room, peerId, contexts? })` は `{ did, leaf }` または `null` を返す。メッセージ内で申告された ID ではなく、実際のルームとトランスポートから得た送信元 ID を使うこと。どちらも署名した DID で、受け取った証明に付いた旧形式の委任は無視する。証明は、見た人なら誰でも再び提示できる。新しいコードでは、認証済みセッションと [`./auth`](#auth) を使うこと。`attachProof(profile, proof, { maxBytes? })` は結合した JSON が既定の 7,800 バイトの上限を超えると、旧形式の委任を落とす。[ピア証明の仕様](docs/peer-proof.md) を参照。

移行時は従来のコンテキストで署名し、受け入れるコンテキストを明示的に列挙すること（例: `contexts: ["mistseed/peer-did/v1", "tc-linkai/peer-did/v1"]`）。ルートエントリ（`@tik-choco/mistseed`）は全サブパスを再エクスポートする。

## `./auth`

相手が誰で、何をしてよいかを判断する。使い方と protocol の仕様へのリンクは [docs/auth.md](docs/auth.md) にある。仕様は草案の段階で、相手側の対応も要る。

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

- `createAuthRoom(options)` は 1 つの部屋をまとめてつなぐ。Grant の提示と保存、失効の交換を行い、アプリのメッセージより先に検証を済ませる。`peer(node)` で `person` と `can(use)`、`status()` でこの端末がまだ本人の端末として扱われるかが分かり、`reconnect()` は root を探し直す。期限切れの `tunnel` が `restore: "confirm"` なら mistl に再開を頼み、`status().reopen` で返答を確認できる。`sessions` には [`RoomSessions`](docs/auth.md#what-the-session-library-supplies) を渡す。mistseed には含まれない。
- `openAuthState()` は、オリジンの状態記録を IndexedDB に保存する。読めないときは、空の状態で始めずに `AuthError` を投げる。
- `peer.unconfirmed` は、Grant の期限が切れた端末が、最後に誰の端末だったかを示す。表示専用。`./auth/elements` の `peerLabel(peer, nameOf, locale?)` は、名前に「未確認」を付けて返す。
- `deviceStatus(leaf, { uses?, store?, rootReachable? })` は、部屋が無くても状態を返す。値は `none`、`active`、`expiring`、`expired`、`revoked`、`replaced`。
- `createPeer(room, sessions, policy)` は `createAuthRoom` の内側の部品で、 `person`、`holder`、`can(use, act?, res?)`、`present(grant)` を持つ。`sessions.did(purpose)` は、認証済みセッションで確かめた DID を返すこと。セッション自体は mistseed に含まれない。セッションが無ければ `person` は未定義、`can` は偽になる。
- `issueGrant(signer, { aud, rel, use, act?, res, nbf?, ttlMs?, par?, to?, lim? })` は、自分の端末（`rel: "device"`）かほかの人（`"guest"`）への Grant に署名する。`verifyGrant(raw, request, store)` は検証し、通らなければ `AuthError` を投げる。資源は `grantResource(...segments)` で書く。操作と期限は `GRANT_PURPOSES` にある。期限は最長 14 日、`tunnel` と `agreement` は 24 時間。既定は `chat` と `profile` が 14 日、ほかの軽い用途が 7 日。
- `saveGrants`、`loadGrantFor(leaf, use, { res? })`、`grantsToRenew`、`subscribeGrants`、`clearGrants` は、このブラウザが受け取った Grant を扱う。
- `StateStore` は、知っている root の状態記録（端末、失効、root の引き継ぎ）を保存する。作成には `issueState`、`issueSuccession`、`nextRootCommitment`、`mistsignRevocation` を使う。
- `createAuthGossip` は確立済みのセッションで記録と Grant を交換し、`createStatePublisher` は自分の記録を新しく保つ。
- `createSessionMemory()` は、セッションを使う相手を覚える。その相手を名乗る未認証のメッセージを捨てるために使う。

### `./auth/elements`

読み込むと、2 つの Web Components を定義する。スタイルシートは要らない。色は `--mist-*`（`fg`、`bg`、`muted`、`border`、`accent`、`warn`、`danger`）に従い、言語は `locale`（`en`、`ja`、`zh`。既定はページの言語）で選ぶ。

- `<mist-device-status>` は、問題が無い間は何も出さない。期限が近づくと期限を、切れると「再接続が必要」とボタンを、解除されるとその旨を出す。`pairAsNew` も渡すと、解除された端末にもボタンを出す。新しい DID で同一オリジンの全アプリの名義が変わることを説明し、利用者が同意した場合だけ[つなぎ直す](docs/auth.md#using-a-removed-device-again)。`source`（`createAuthRoom` の結果）と `pair` を渡す。ボタンはまず root を探し、だめなときだけペアリングを開く。高さは変わらず、ページのほかの部分には触れない。
- `<mist-pairing>` はペアリングのフォームだけを出す。`pair` を渡す。成功すると `mist-paired` を発火する。

## `./avatar`

- `sealAvatar(plain)` は `{ bytes, key }` を返し、`unsealAvatar(bytes, key?)` は復号または従来の平文アバターを読み出す。`isSealedAvatar`、`SEALED_AVATAR_NAME`、`formatAvatarRef(cid, key?)`、`parseAvatarRef(value)`、`avatarRefCid(ref)` は TCAV v1 と `cid.base64url(key)` の互換性を維持する（CID のみなら従来の平文）。保存された転送データを保護するもので、DRM ではない。これらと `withTimeout(task, ms)`、`bounded(task, ms)`、`AvatarUnavailableError`、`AVATAR_FETCH_TIMEOUT_MS` は mistlib-web 不要の `./avatar/core` からも使える。
- `createAvatarSource(options?)` は `get(cid)`、`publish(name, bytes, { pin?, fromVault? }?)`、`retain(cid)`、`release(cid)`、`clear()` を返す。既定では設定済みの共有ノードを使い、mistlib-web は遅延ロードする。`fetch`、`store`、`pin`、`networkEnabled`、`offlineGet`、`offlinePin` を注入してアプリのキューや保管庫と連携できる。LRU はインスタンスごとに既定 48 MiB（粗いポインターでは 32 MiB）、64 件。`cacheBytes`、`maxEntries`、`timeoutMs`（既定 30 秒）で変更できる。取得した配列は共有の読み取り専用。タイムアウトで転送や pin 操作は中断せず、`clear()` は完了済みキャッシュのみを消去する。保管庫からの公開はキャッシュしない（既定バックエンドはバッファーの所有権を取得）。オフラインでキャッシュにもローカルバックエンドにもないデータは取得できず、ローカル pin がなければ pin 操作も失敗する。

### VRM の利用条件（`./avatar`）

- `normalizeVrmMeta(gltfJson)` は VRM 0.x / 1.0 の表示用メタデータを読み取る。`./avatar/library` からも使える。`projectVrmMeta(value)` はライブラリ形式のメタデータを検証する。
- `classifyVrmUsage(meta, terms?)` は `{ selfUse, distribute, reasons }` を返す。値は `"allowed"` / `"denied"` / `"unknown"` で、不明を許可とは扱わない。`terms`（`VrmTermsV1`: `selfUse`、`redistribution`、`commercial`、`modification`、`sexualExpression`、`violentExpression`、`url`、`note`）は購入したモデルなどの個別規約。制限を足すか、メタデータが決めていない項目を確定させることはできるが、メタデータの「不可」を覆すことはできない（食い違うときは厳しいほう）。VRM 0.x には再配布の項目がないため、常に配布不可。理由は `redistribution-not-in-vrm0` などの固定コードで返す。
- `chooseVrmDisplayMode(usage)` は `"share-model"`（本体を共有）、`"local-only-with-fallback"`（自分の画面だけに表示し、相手には許諾された `fallbackAvatar` を見せる）、`"blocked"`（自分での利用も不可）を返す。
- `vrmUsageItems(meta, { terms?, credit?, lang? })` は VRoid Hub の利用条件の項目（`avatar`、`sexual`、`violent`、`commercial`、`redistribution`、`modification`、`credit`）を英語・日本語・中国語で返す（`lang`: `"en"`、`"ja"`、`"zh"` または `"ja-JP"` などのタグ）。ここで扱うメタデータには性的・暴力表現の項目がないため、個別規約で示されない限り「記載なし」になる。
- `VrmModelV1` に任意項目 `source`（購入元）、`terms`、`credit`、`fallbackAvatar`（`{ ref, name?, licenseName?, licenseUrl? }`。共有が許諾されたモデルを指す ref）を追加した。これらがない既存のレコードもそのまま読め、後の書き込みで省略した場合はライブラリが以前の値を保つ。購入元や規約は非公開にしたい場合があるため、その場合は公開カタログに載せない。

## `./avatar/library`

[VRM アバター v1](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/vrm-avatar-v1.md) の同一オリジン IndexedDB ライブラリ（`tc-vrm-library` v1）。mistlib-web は不要。

- `openVrmLibrary({ indexedDB?, crypto?, budgetBytes?, dbName? })` は遅延オープンするライブラリを返す。`putLocal(bytes, { meta, name?, pin?, pending?, ... })` は非抽出可能な AES-256-GCM 鍵で TCAV 化し、`local:<SHA-256 checksum>` または `null` を返す。平文は 50 MiB 以下。`putForeign(cid, envelopeBytes, meta?)` は受信 TCAV を `cid:<cid>` にそのまま保存し、鍵や `vrmRef` は保存しない。カタログ情報が未取得の場合は不明な checksum と `meta` を省略する。ヘッダ・サイズの検査は認証ではないため、使用前に受信バイト・鍵・checksum を検証すること。
- `get(id)` は自己モデルの平文または外来 TCAV を返し、LRU を更新する。`getMeta(id)`、`list({ origin? })`（各要素に `storageId`）、`remove(id)`、`touch(id)`、`setPinned(id, pin)`、`usage()` で管理する。容量は TCAV バイト数で計算し、既定 200 MiB の外来モデルだけをタブ間で整合して LRU 削除する。`pin` / `pending` はアップロード状態で、外来キャッシュの削除除外ではない。ストレージや暗号 API が利用できない場合は `null`、`false`、`[]`、または使用量 0 に縮退する。平文保存にフォールバックしない。
- `addAlias(kind, value, id)` / `resolveAlias(kind, value)` は `"checksum"`、`"cid"`、`"record"`（値は `[appName, oldId]`）を扱う。checksum alias は自動生成する。`normalizeVrmMeta(gltfJson)` は VRM 0.x / 1.0 の表示用メタデータを正規化し、バージョン不明なら `null` を返す。型は `VrmModelV1`、`VrmCatalogModelV1`、`LibraryMetadataV1` など。`vrmRef` はローカル専用で、公開カタログには載せない。旧 DB の読み出し・移行は各アプリで行う。

## `./envelope`

mistl などの tc アプリと共有する署名付き JSON の [TC Signed Envelope v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/signed-envelope-v2.md)。mistlib-web は不要。

- `parseStrictJson(text | bytes)` は不正な UTF-8、BOM、重複キー、孤立サロゲート、安全な整数以外の数値を拒否する。`canonicalJson(value)` はキーを UTF-16 コード単位順に並べる。失敗は `reason` 付きの `StrictJsonError`。
- `signEnvelope(signer, { kind: "record" | "peer", ... })` は `DidIdentity` / `DidSigner`、任意の端末用 `grant` を受け取り、peer の `nonce` を生成する。`envelopeSigningBytes(envelope)` は `tc-signed-envelope/v2\n` + `signature` を除いた正規 JSON。
- `verifyEnvelope(raw, context)` はサイズ、厳密パース、スキーマ、ルーム/送信元/宛先/鮮度または record の未来時刻、署名、Grant（record は `ts`、peer は `now` で評価）、再送の順に検査し、`{ ok: true, leaf, person, delegated, legacyDelegation, envelope, digest }` か `{ ok: false, reason }` を返す。無効な Grant を leaf に縮退させない。Grant 付きのエンベロープには `context.grants: { store, verifier?, request(envelope) }` が要る。`request` は、そのエンベロープが表す用途・操作・資源を返す。本人は `envelope.personId` ではなく `person` で見る。`type` ごとの認可はアプリ側で行う。
- `createNonceCache({ capacity })`: `admit(envelope, now)` は認可後にだけ呼ぶ。容量不足時は有効なエントリを捨てずに新規を拒否する。`recordDigest(envelope)` と `compareRecords(a, b)` は `(rev, ts, digest)` のマージ順序。サイズ上限は `PEER_ENVELOPE_MAX_BYTES`、`RECORD_ENVELOPE_MAX_BYTES`、`ENVELOPE_ID_MAX_BYTES`、`ENVELOPE_GRANT_MAX_BYTES`、`ENVELOPE_DELEGATION_MAX_BYTES`。

プロトコルの言語間テストベクターは `npm run sync-vectors`（比較のみは `-- --check`）でコピーし、`npm test` で実行する。v1 の wire と peer proof は変更しない。

## `./profile`

[ユーザープロフィール v2](https://github.com/tik-choco-lab/protocol/blob/main/docs/data-contracts/docs/user-profile-v2.md) は 2D の `tc:profile` レコードとルーム内 3D の `tc:avatar` peer メッセージを分離する。mistlib-web は不要。

- `validateProfileBody(body)` / `validateAvatarBody(body)` は `{ ok: true, body }`（既知フィールドのみ）または `{ ok: false, reason }` を返す。型は `ProfileBody` / `AvatarBody`。未知フィールドは無視するがプロフィールの5予約名は拒否する。署名検証・中継には受信した元の JSON を保持する。
- `nextProfileRevision(previous, body, now)` は完全なスナップショットを作り、`rev` を 1 増やす（初回1）。既知の内容が変更された場合のみ `updatedAt` を単調増加させる。optional フィールドの省略はクリアを意味する。
- 出典別の `normalize…Profile(value)`（例: `normalizeTcLinkaiProfile`、`normalizeMistlIpcProfile`、`normalizeTcChatPeerProfile`）は `{ body?, vrmRef?, inlineImage?, aliases }` を返す。不正値は省略し、インライン画像と VRM ref は本文に入れない。署名付きレガシーは元の仕様で検証し、本人が新規 v2 に署名してから共有する。

本文検証だけではエンベロープを認可できないため、署名付きメッセージ用ヘルパーを使う（いずれも mistlib-web 不要）。

- `buildProfileEnvelope(signer, { personId?, grant?, previous?, body, now })` は本文を検証し、次の `tc:profile` レコード（`recordId = personId`、`op: "put"`、`rev`/`updatedAt` は `nextProfileRevision`）に署名する。不正な本文や署名込み 7,800 UTF-8 バイト超は `ProfileError`（`reason` は本文の理由または `"profile-size"`）、構造上の問題は `EnvelopeError`。連続更新は `previous: { rev: envelope.rev, body: envelope.body }` を渡す。
- `buildAvatarMessage(signer, { roomId, peerId, toPeerId?, body, grant?, now })` は `validateAvatarBody` 後にルーム束縛の `tc:avatar` peer メッセージに署名する。
- `acceptProfileRecord(raw, { now?, isKnownDigest?, grants? })` / `acceptAvatarMessage(raw, { roomId, senderPeerId, selfPeerId, now?, nonces?, grants? })` は `verifyEnvelope` の後にアプリ規則を適用し、`verifyEnvelope` の成功オブジェクトに検証済み `body` を加えて返す。失敗は `{ ok: false, reason }`（エンベロープの理由、`profile-authorisation` / `profile-size` / `avatar-authorisation` / `type`、または本文の理由）。`acceptProfileEnvelope(raw, context)` は `type` で両チャネルを扱う。nonce・digest の登録は適用後に呼び出し側が行う（`nonces.admit(envelope)`）。
- `publishSharedProfile(cid)` / `readSharedProfile()` / `subscribeSharedProfile(callback)` は共有バスの `user-profile` トピック（localStorage キー `tc-shared-user-profile-v1`、`meta: {}`）を使う。CID は最新の署名済み `tc:profile` エンベロープ JSON のもので、保存と検証は呼び出し側が行う。バスの `from` / `updatedAt` は認証にならない。末尾に任意の `{ bus?, app? }` を取る。

VRM ref はルームに束縛された peer メッセージでのみ送り、`user-profile` バスや中継レコードには載せない。

## `./profile/image`

- `makeProfileImage(blob | bytes)` は中央クロップ・縮小・再エンコードし、256 px 以下の正方形、128 KiB 以下の `{ bytes, mime }`（WebP、JPEG フォールバック）を返す。ブラウザの `createImageBitmap` と OffscreenCanvas または DOM canvas が必要。
- `sniffImage(bytes)` は PNG/JPEG/WebP の MIME または `null`、`await checkProfileImage(bytes)` はサイズ・magic bytes・デコード寸法を検証して `{ mime, width, height }` または `null` を返す。
- `createProfileImageSource({ fetch?, store?, timeoutMs? })` の `get(cid)` / `publish(name, bytes, { pin? }?)` は画像を検証し、不正な画像では reject する（既定で pin）。mistlib-web なしでも読み込め、既定処理は設定済み共有ノードを遅延利用する。独自の `fetch(cid, maxBytes)` / `store(name, bytes, pin)` を注入できる。現在の `storage_get` は一括取得のみなので、既定処理は取得直後・デコード前にバイト数を制限する。

## `./achievements`

アプリごとのプレイ時間、プレイ回数、初回と最終のプレイ日時、実績解除を記録する。オフラインで動き、本人の複数の端末の記録を統合できる。mistlib-web は不要。**数値は自己申告であり、mistseed はその正しさを保証しない。署名で分かるのは、誰が申告したかだけである。** [データ形式と制限](docs/achievements.md)を参照。UI、ランキング、マッチングは含まない。

```ts
import { achievementsVaultAdapter, openAchievements, sharePlayHistory, verifyPlayHistory } from "@tik-choco/mistseed/achievements";
import { createVault } from "@tik-choco/mistseed/mistvault";

const store = openAchievements({ app: "my-game" });
const stop = store.trackPlayTime();
if (store.unlock("first-win") === "unlocked") showToast("first-win"); // showToast: アプリ側の UI
const { playMs, playCount, firstPlayedAt, lastPlayedAt, achievements } = store.history();

// 本人の端末間の同期。本人が保管庫を有効にすると動く。
const vault = createVault({ adapter: achievementsVaultAdapter(store), transport });

// 本人が項目と相手を選ぶまでは非公開。
store.setSharing({ to: [friendDid], fields: ["playCount", "achievements"] });
const shared = await sharePlayHistory(identity, store, { viewer: friendDid }); // 許可がなければ undefined
if (shared) sendInSession(JSON.stringify(shared));

// 相手の端末で
const result = await verifyPlayHistory(received, { self: friendDid }); // { ok: true, person, history, ... } | { ok: false, reason }
```

- `openAchievements({ app, storage? })` は localStorage にあるアプリの記録を開く。1 ページで 1 回だけ開いて共有する。ここでのアプリ名は 64 文字以下。
- `trackPlayTime()` はページが表示されている間だけ計測し、計測を止める関数を返す。15 秒ごとと、ページが隠れたとき・閉じたときに保存する。プレイ回数も数える。リロードなどで 5 分（`sessionGapMs`）以内に戻った場合は、同じ 1 回とみなす。
- `unlock(id)` は `"unlocked"`、`"already-unlocked"`、`"not-saved"` のいずれかを返し、最初の解除時刻を保つ。保存するのは ID だけで、名前やアイコンはアプリが持つ。
- `history()` は同期済みの全端末の合計を返す。日時は、分からない間は `null`。`read()` は同じ内容を従来の形 `{ v, app, playMs, updatedAt, achievements: [{ id, unlockedAt }] }` で返す。`listPlayHistories()` と `listAchievementRecords()` は同一オリジンの全アプリを対象とする。
- `achievementsVaultAdapter(store)` は `./mistvault` の `createVault` に渡す。[transport の作り方](#同梱ライブラリ)を参照。本人の端末どうしを別の経路でつなぐときは `snapshot()` と `merge(snapshot)` を使う。同じものを何度統合しても二重に数えない。
- `sharePlayHistory(signer, store, { viewer?, grant?, now? })` は、`setSharing` で許可された項目だけに署名する。`verifyPlayHistory(raw, { self, now?, grants? })` はそれを検証し、他人あてのものを拒否する。
- `signAchievements(signer, record, { grant?, now? })` は従来の形の署名済みエンベロープを返す。`sharing()` を確認しないので、`sharePlayHistory` を優先する。`verifyAchievements(raw, { now?, grants? })` は受け取った JSON を検証する。`person` が想定した DID と一致するかは呼び出し側で比べる。

## `./lobby`

ゲームの公開部屋を一覧にし、席を割り当てる。ゲームサーバーは不要。[通信形式と制限](docs/lobby.md)を参照。自動での組み合わせ、ランキング、UI は含まない。友人と遊ぶだけなら、部屋のリンクで足りる。

```ts
import { configureNode, acquireRoom } from "@tik-choco/mistseed/node";
import { openLobby } from "@tik-choco/mistseed/lobby";
import { verifyPeerProof } from "@tik-choco/mistseed/peer";

configureNode({ app: "my-game" });
const lobby = await openLobby({ app: "my-game", signer: identity, onChange: () => render(lobby.rooms()) }); // render: アプリ側の UI

// 部屋を立てる側
const room = lobby.host({ capacity: 4, mode: "duel", title: "Anyone welcome" });
acquireRoom(room.roomId);
// 試合部屋で、参加者のピア証明を受け取るたびに:
const player = await verifyPeerProof(proof, { room: room.roomId, peerId: fromId });
if (player && room.claim({ peerId: fromId, person: player.did })) startPlaying(fromId);

// 参加する側
const seat = await lobby.join(lobby.rooms()[0]);
if (seat.ok) acquireRoom(seat.roomId); // 続けて signPeerProof(identity, { room: seat.roomId, peerId: currentNodeId() }) を seat.hostPeerId へ送る
```

- ロビーを開くと見知らぬ相手と直接つながり、IP アドレスを知られうる。公開部屋を探すことを本人が選んだあとにだけ開くこと。`host()` を呼ぶまでは何も告知しない。
- `openLobby({ app, version?, signer, grant?, store?, isBlocked?, onChange?, transport? })` は共有ノードでロビーに入る。`app`、`version`、MistLib エンジンの版が同じプレイヤーだけが出会う。`isBlocked(did)` が true を返した相手は、部屋を隠し、参加の申し込みを断る。
- `rooms()` は他の人の部屋を `{ id, host, hostPeerId, mode, title, capacity, open, lastSeenAt }[]` で返す。`title` は信頼できない文字列である。最後の告知から 35 秒で一覧から消える。
- `host({ capacity, mode?, title?, holdMs? })` は部屋を 1 つ告知する。`capacity`（2〜64）は立てた本人を含む。`{ id, roomId, seats(), claim(player), release(peerId), close() }` を返す。席は `claim()` で参加者を確定するまで、既定で 30 秒だけ確保される。参加者が抜けたら `release()`、試合を始めたら `close()` を呼ぶ。確保済みの席は `close()` のあとも確定できる。
- `join(room, { timeoutMs? })` は `{ ok: true, roomId, host, hostPeerId, holdMs }` か `{ ok: false, reason }` を返す。`reason` は `"full"`、`"closed"`、`"refused"`、`"timeout"`、`"lobby-closed"` のいずれか。
- `close()` はロビーから退出し、立てた部屋の告知を取り下げる。試合部屋には影響しない。`setNetworkEnabled(false)` でもロビーは閉じる。

## `./testing`

アプリのコードではなく、Node.js で動かす試験のための入口である。`checkRoom({ browserType, url, join, send, received, leave, ... })` は、アプリを 2 つの Chromium プロセスで開き、ルームへの参加、双方向の送受信、再読み込み後の復帰、退出を確かめる。mistlib と WebRTC は実物を使う。リレーは試験の中で動き、外部とは通信しない。Playwright 1.48 以降をアプリ側に入れて渡す。`LocalRelays` と `isolatedArgs` を使うと、自分でブラウザを開く試験でも同じリレーを使える。手順、例、確かめられない範囲は [docs/room-check.md](docs/room-check.md) を参照。

## 互換性

これらのモジュールは tik-choco プロトコルの既存のデータ仕様を実装する。wire バージョンやキーの名前は一切変更しない。

| モジュール | 仕様 / ストレージ |
| --- | --- |
| `./node` | ページ全体で 1 つの MistNode。`nodeId: "tab"` のときだけ sessionStorage `${app}:node-id`（または `nodeIdKey`） |
| `./signaling` | `reference/mistSignaling.ts`: `nostr_auto` モード（`nostr` のピアとも発見し合える。プロトコルのリファレンスはまだ `nostr` と記載）、公開の invite ペア `tik-choco-v1` / `tik-choco-public-v1`。ストレージなし |
| `./mistai` | `MistNodeLike` アダプタ（mistai と互換性のある形）と `@tik-choco/mistai`。アダプタによる追加のストレージキーなし |
| `./mistlib`、`./mistvault`、`./mistsign`、`./mistlib-mcp` | そのままの再公開。仕様とストレージは各ライブラリに従う |
| `./bus` | `SHARED_BUS.md` v1: localStorage `tc-shared-<topic>-v1`、BroadcastChannel `tc-shared-bus-v1`、window イベント `tc-shared-bus-local-update` |
| `./manifest` | `app-manifest.md` v1: localStorage `tc-app-manifest:<app>` |
| `./identity` | `did-identity.md`: localStorage `tc-shared-did-identity-cid-v1` と `${app}-did-identity-v1`。mistlib のレコードは `tc-shared` という名前で保存。移行時は下記 6 つの旧キーを読む。[`docs/identity-key-store.md`](docs/identity-key-store.md) v1（mistseed 独自の新規仕様）: IndexedDB `tc-shared-did-keys` v1、localStorage `${app}-did-public-v1` と `tc-shared-did-public-v1` |
| `./identity` のペアリング | [`docs/auth.md`](docs/auth.md#pairing-version-2) のペアリング v2。コードから導出したルーム `tc-did-pair-…` を使う。旧形式の `tc-shared-did-delegation-v1`（localStorage）は読み取りと消去だけ |
| `./peer` | `did-identity.md` のルームとトランスポートのピアに紐づく証明。コンテキストを一般化。ストレージなし |
| `./auth` | protocol の Grant v1 と状態記録 v1（草案）、[`docs/auth.md`](docs/auth.md): localStorage `tc-shared-did-grants-v1`、`mistseed-auth-sessions-v1`、`mistseed-auth-persons-v1`、IndexedDB `mistseed-auth` v1。mistlib-web 不要 |
| `./avatar/library` | `vrm-avatar-v1.md`: IndexedDB `tc-vrm-library` v1（`models`、`metadata`、`keys`、`aliases`）。mistlib-web 不要 |
| `./envelope` | `signed-envelope-v2.md`: 署名ドメイン `tc-signed-envelope/v2`、正規 JSON、フィールド `grant`。ストレージなし、mistlib-web 不要 |
| `./profile` / `./profile/image` | `user-profile-v2.md`: `tc:profile` / `tc:avatar` 本文、CID 参照画像。新規ストレージキーなし |
| `./achievements` | [`docs/achievements.md`](docs/achievements.md) v1（mistseed 独自の新しい仕様）: localStorage `tc-shared-achievements-v1:<app>` と `tc-shared-achievements-history-v1:<app>`、保管庫の app `mistseed-achievements.<app>`、エンベロープの type `mistseed:achievements` と `mistseed:play-history`。mistlib-web 不要 |
| `./lobby` | [`docs/lobby.md`](docs/lobby.md) v1（mistseed 独自の新しい仕様）: ルーム `mistseed/lobby/v1/…` と `mistseed/match/v1/…`、エンベロープの type `mistseed:lobby-*`。ストレージなし |

既定の旧 DID キー（読み取り専用）: `tc-linkai-did-identity-v1`、`tc-storage-did-identity-v1`、`tc-chat-did-identity-v1`、`tc-vrm-viewer-did-identity-v1`、`tc-news-did-identity-v1`、`tc-vrsns2-did-identity-v1`。アプリ自身のミラーは書き込み可能。共有バスとマニフェストの値は同一オリジンの信頼境界に依拠しており、署名されていない。

## 開発

`npm install`、`npm run build`、`npx tsc --noEmit`、`npm test`、`npm pack --dry-run`。`npm run test:interop` は公開済みの `@tik-choco/mistai` と `@tik-choco/mistvault` との相互運用を試験する。`npm run test:room` は同梱の mistlib を実際の 2 つのブラウザで確かめる。コンパイル済みの `dist`、`llms.txt`、`skills`、README、LICENSE、パッケージのメタデータだけがパッケージに含まれる。`src/__tests__/agent-docs.test.ts` は、README、`llms.txt`、スキルに書いた固定版、エントリポイント、リンクが `package.json` と一致することを確かめる。

**公開の準備。** `develop` で `just publish status` を使って現在の版を確認し、`just publish stable --dry-run` または `just publish beta --dry-run` で手順を確認する。`just publish stable` または `just publish beta` は CI と同じ検査を実行し、版を上げた場合は `guru` で push する。指定したチャネルの未公開版があればその版を使う。`--push` を付けると `main` へマージして push する。CI が安定版は `latest`、ベータ版は `next` として npm にステージし、メンテナーが承認する。

## ステータス

開発途上であり、1.0 未満の API はまだ安定していない。ストレージキーと wire 形式は既存のプロトコル仕様に従い、名前は変更していない。

## ライセンス

[Mozilla Public License 2.0](LICENSE)
