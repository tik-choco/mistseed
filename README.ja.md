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
| **DID アイデンティティ** | 1 つの Ed25519 `did:key` をアプリ間で共有し、デバイスへの委任とコードによるペアリングに対応 |
| **ピア証明** | DID をルームとトランスポートのピア ID に紐づけ、トランスポートから報告された情報と照合して検証 |
| **mistai アダプタ** | 共有ノードを `createNode` ファクトリとして `@tik-choco/mistai` で使う |

## 導入

```sh
npm install @tik-choco/mistseed @tik-choco/mistlib-web
```

唯一のピア依存は `@tik-choco/mistlib-web` 0.3.1-beta.4、または互換性のある 0.3.x である。Web Crypto の Ed25519、Web Storage、mistlib のブラウザランタイムが使えるブラウザを使うこと。バスとマニフェストは mistlib を初期化しない。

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

## `./node`

- `configureNode({ app, nodeIdKey?, config?, onReady?, onError? })` — ノードやノード ID を取得する前に呼ぶこと。設定は最初の利用時に固定される。`config` は `mistSignalingConfig()` の上に浅くマージされる。`onReady(node)` は非同期でもよく、初期化が成功するたびに呼ばれる。フック内で `ensureNode()` を await してはならない。`onError(error)` は現在の有効化世代での初期化失敗（キャンセルを除く）を受け取るが、元の Promise の拒否を置き換えるものではない。
- `ensureNode()` は唯一の実ノードを遅延ロードして初期化する。同時に呼び出された場合は同じ初期化の完了を待つ。`currentNodeId()` は sessionStorage に保持されたタブごとの ID を返す（ストレージが使えない場合はメモリ内に保持）。
- `subscribeRoom(roomId, handler)` は購読解除関数を返す。そのルームのタグが付いたイベントだけが届く。ルームに紐づかないトポロジーのヒントはデータではなく `(4, "", null)` の更新通知になる。ノードの `onEvent`/`onRawMessage` スロットを自分で置き換えてはならない。
- `ensureNode()` の後に `acquireRoom(roomId)` を呼ぶと、リース `{ ready: Promise<void> | null, release(): void }` が返る。送信前に `ready` を await すること。解放は冪等であり、最後のリースを解放すると所有しているルームから退出するが、ノードがすでに独自に参加していたルームからは決して退出しない。`acquireExtraRoom(node, roomId)` は下位レベルの構造的なヘルパーである。
- ネットワークは初期状態で有効。`setNetworkEnabled(false)` は `onNetworkDisabled(callback)` で登録したリスナーを登録順の逆順で呼び、保留中の初期化とリースを無効にし、`leaveAllRooms()` でノードを破棄する。再び `ensureNode()` を呼ぶ前に有効化すること。通知が不要になったら `onNetworkDisabled` が返した購読解除関数を呼ぶこと。
- `toBytes(payload)` は型付きビュー、ArrayBuffer、有効なバイト配列を正規化するか、`null` を返す。

## `./mistai`

オプションのイベントコード `{ raw, connected, disconnected }` を `createSharedMistaiNode` の第 2 引数に渡すことで、利用側の定数に合わせられる。省略したコードには mistlib の値を使い、それ以外のイベント種別は無視する。

`MistNodeLike` は構造的なトランスポートインターフェースであり、`@tik-choco/mistai` のものと同じ形なので、ハンドルはどちらのパッケージでも使える。`EVENT_RAW`、`EVENT_PEER_CONNECTED`、`EVENT_PEER_DISCONNECTED`、`DELIVERY_*` は mistlib-web と同じ値を持つ。`createSharedMistaiNode` を `createNode` ファクトリとして渡す（mistai の `Network` または `pairWithDevice`）。呼び出すたびに共有ノードに対する新しい `MistNodeLike` ハンドルが返り、別のエンジンが作られるわけではない。要求した ID は無視し、`currentNodeId()` を使う。ハンドルはルームのリースを共有し、イベントと送信をルームごとに振り分け、非同期の参加処理中はルームごとに最大 32 件の送信メッセージをバッファする。ハンドルから退出しても他の利用側が破棄されることはない。

## `./signaling`

`mistSignalingConfig()` はアプリ群の正規の発見設定の新しいコピーを返す。公開されている salt と invite code は認証情報ではない。トランスポートのオプションは `configureNode` で上書きすること。シグナリング自体を上書きする場合、相互運用性が必要なら発見設定を一致させたままにする必要がある。

## `./bus`

`createSharedBus(appName)` は `publish(topic, cid, meta)`、`read(topic)`、`subscribe(topic, callback)`（購読解除関数を返す）を返す。CID の解決は呼び出し側が行う。メタデータをインラインで持つ場合は `""` を使うこと。購読側は最新のレコードを読み、ローカルイベント、BroadcastChannel、storage イベントを通じて複数回通知されることがある。`read` はレコードがないか不正な場合に `null` を返す。アプリ名は ASCII の英字、数字、ピリオド、アンダースコア、ハイフンで構成する 1〜128 文字で、先頭は英字または数字であること。

## `./manifest`

`writeAppManifest({ app, version?, busVersion?, publishes, consumes, reads })` は `v: 1` と `updatedAt` を付与する。`readAppManifest(app)` と `listAppManifests()` は有効なレコードを読む。マニフェストはアプリが自己申告する機能であり、認可ではない。`BUS_VERSION`（`./bus` で提供）は診断用のバージョンである。

## `./identity`

`ensureSharedDidIdentity({ app, backend?, storage?, legacyKeys? })` はバックエンドが指定されていれば共有 CID のレコードを解決し、次にアプリ自身のミラーと旧キーを調べ、それでもなければ DID を生成する。結果の永続化とミラーへの書き込みはベストエフォートで行う。バックエンドがなければローカルだけで解決する。`legacyKeys` は既定の移行対象リストを置き換えるものであり、アプリ自身のミラーは置き換えない。`getStoredDidIdentity({ app, storage? })` はそのミラーを同期的に読む。オプションの storage は `getItem`/`setItem` の実装である。

`await nodeStorageBackend({ retrieve? })` は共有ノード経由で `storage_add`/`storage_get` を提供し、利用できなければ `undefined` を返す。独自の `retrieve(cid)` ではアプリのダウンロードキューを使ってもよい。永続化したアイデンティティには秘密鍵が含まれる。同一オリジンのストレージの信頼境界内に留め、その CID やレコードを通知バスや wire 上に決して流さないこと。

`pairWithDevice({ code, leaf, app, timeoutMs?, createNode? })` はルート鍵を持つデバイス（例: `mistl key pair`）との did-delegation.md のペアリング交換を行い、`leaf` に対する委任を検証して保存し、返す。`createNode` の既定値は `createSharedMistaiNode`。`pairWithMistl` はエイリアスである。`pairingError(error)` は失敗を `"code" | "timeout" | "rejected" | "network" | "failed"` に対応づける。

`./identity` は `did-identity.md` と `did-delegation.md` の正規の TypeScript 実装である。`@tik-choco/mistai/identity`（双方向を互換性テストでカバーしている）および mistl の Rust 移植版と wire 互換である。同じ名前、シグネチャ、ストレージキー、エラーコードをエクスポートする:

- did:key — `createDidIdentity`, `parseStoredDidIdentity`, `publicDidIdentity`, `signStringWithDidIdentity`, `verifyStringWithDid`, `publicKeyMultibaseFromEd25519`, `didKeyFromEd25519PublicKey`, `didKeyFromPublicKeyMultibase`, `ed25519PublicKeyFromDidKey`, `isEd25519DidKey`; 型 `DidIdentity`, `PublicDidIdentity`。
- 委任 — `DelegationV1`, `delegationSigningPayload`, `signDelegation`, `verifyDelegation`, `parseDelegation`, `stableStringify`。
- 共有ストア（localStorage `tc-shared-did-delegation-v1`） — `SHARED_DELEGATION_KEY`, `loadDelegation`, `saveDelegation`, `clearDelegation`, `loadDelegationFor`, `subscribeDelegation`。
- 署名付き wire — `signWireWithDelegation`, `verifyWire`, `resolveWireSender`, `ResolvedSender`。
- ペアリング — `normalizePairingCode`, `formatPairingCode`, `generatePairingCode`, `pairingRoomId`, `pairingMacKey`, `computePairingMac`, `requestDelegation`, `RequestDelegationOptions`, `PairRequest`, `PairResponse`, `PairError`。失敗は `IdentityError` で、`code` は `INVALID_PAIRING_CODE`、`PAIRING_TIMEOUT`、`PAIRING_REJECTED`（相手側のコードは `details.code`）、`PAIRING_INVALID_DELEGATION`、`JOIN_FAILED` のいずれか。

## `./peer`

`signPeerProof(identity, { room, peerId, context?, delegation? })` は紐づけに署名する。`verifyPeerProof(proof, { room, peerId, contexts? })` は `{ did, leaf }` または `null` を返す。メッセージ内で申告された ID ではなく、実際のルームとトランスポートから得た送信元 ID を使うこと。`parseWireDelegation` は制限内の委任フィールドを取り出す。`proofDid` はローカルで生成され、すでに検証済みの委任に使う。`attachProof(profile, proof, { maxBytes? })` は結合した JSON が既定の 7,800 バイトの上限を超えると、委任だけを落とす。[ピア証明の仕様](docs/peer-proof.md) を参照。

移行時は従来のコンテキストで署名し、受け入れるコンテキストを明示的に列挙すること（例: `contexts: ["mistseed/peer-did/v1", "tc-linkai/peer-did/v1"]`）。ルートエントリ（`@tik-choco/mistseed`）は全サブパスを再エクスポートする。

## 互換性

これらのモジュールは tik-choco プロトコルの既存のデータ仕様を実装する。wire バージョンやキーの名前は一切変更しない。

| モジュール | 仕様 / ストレージ |
| --- | --- |
| `./node` | ページ全体で 1 つの MistNode。sessionStorage `${app}:node-id`（または `nodeIdKey`） |
| `./signaling` | `reference/mistSignaling.ts`: `nostr_auto` モード（`nostr` のピアとも発見し合える。プロトコルのリファレンスはまだ `nostr` と記載）、公開の invite ペア `tik-choco-v1` / `tik-choco-public-v1`。ストレージなし |
| `./mistai` | `MistNodeLike` アダプタ（mistai と互換性のある形）。追加のストレージキーなし |
| `./bus` | `SHARED_BUS.md` v1: localStorage `tc-shared-<topic>-v1`、BroadcastChannel `tc-shared-bus-v1`、window イベント `tc-shared-bus-local-update` |
| `./manifest` | `app-manifest.md` v1: localStorage `tc-app-manifest:<app>` |
| `./identity` | `did-identity.md`: localStorage `tc-shared-did-identity-cid-v1` と `${app}-did-identity-v1`。mistlib のレコードは `tc-shared` という名前で保存。移行時は下記 6 つの旧キーを読む |
| `./identity` のペアリング | `did-delegation.md` v1: `tc-shared-did-delegation-v1`（localStorage）とコードから導出したペアリング用ルーム `tc-did-pair-…` |
| `./peer` | `did-identity.md` のルームとトランスポートのピアに紐づく証明。コンテキストを一般化。委任 v1。ストレージなし |

既定の旧 DID キー（読み取り専用）: `tc-linkai-did-identity-v1`、`tc-storage-did-identity-v1`、`tc-chat-did-identity-v1`、`tc-vrm-viewer-did-identity-v1`、`tc-news-did-identity-v1`、`tc-vrsns2-did-identity-v1`。アプリ自身のミラーは書き込み可能。共有バスとマニフェストの値は同一オリジンの信頼境界に依拠しており、署名されていない。

## 開発

`npm install`、`npm run build`、`npx tsc --noEmit`、`npm test`、`npm pack --dry-run`。`@tik-choco/mistai` は互換性テストだけで使う devDependency である。コンパイル済みの `dist`、README、LICENSE、パッケージのメタデータだけがパッケージに含まれる。

## ステータス

開発途上であり、1.0 未満の API はまだ安定していない。ストレージキーと wire 形式は既存のプロトコル仕様に従い、名前は変更していない。

## ライセンス

[Mozilla Public License 2.0](LICENSE)
