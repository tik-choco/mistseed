# 言語間テストベクター

[TC Signed Envelope v2](../docs/signed-envelope-v2.md)、[ユーザープロフィール v2](../docs/user-profile-v2.md)、
[TCAV v1](../docs/vrm-avatar-v1.md) に対応する独立した相互運用テスト用 JSON。実装には依存せず、
mistseed (TypeScript) / mistl (Rust) の双方から同じファイルを入力として利用できる。
ランタイム参照実装(`reference/`)とは区別し、ここに配置する。

リポジトリルートから Node.js (組み込みモジュールのみ)で生成・確認する:

```sh
node scripts/gen-test-vectors.mjs
node scripts/gen-test-vectors.mjs --check
```

生成スクリプトは正例・負例のすべてを検証し、署名の検証は入力 DID から復元した公開鍵を
使って行う。`--check` は書き込まず、生成内容とファイルのバイト列が異なる/欠落している場合に
非ゼロ終了する。鍵/nonce/時刻/IV は固定の**公開テスト値**であり、実運用に転用しないこと。
JSON ファイル自体は UTF-8 / LF / BOM なしで、末尾に LF 1つ。

## ファイルとケース形式

すべてのファイルに `spec` と `cases` 配列を持ち、各ケースに一意の `id`、`input` (または
`inputHex`)、`expected` を持つ。`expected.accepted` は受理/処理対象かどうか。
`expected.reason` は負例によって検査したい規則を示すテスト用の識別子であり、ワイヤ上の
エラー応答形式ではない。

| ファイル | 入力と検証対象 |
|---|---|
| [canonical-json.json](canonical-json.json) | `input` は未パースの JSON **文字列**、`inputHex` は生バイトの小文字 hex。正例の `expected.canonical` は正規化後の文字列 |
| [signed-envelope-v2.json](signed-envelope-v2.json) | `input` は署名済みエンベロープの生 JSON 文字列。`byteLength` はその UTF-8 バイト数。`context` は受信側の情報、`expected` は本人性・署名文字列・署名・digest または拒否理由 |
| [tc-profile.json](tc-profile.json) | `input` は `tc:profile` の body オブジェクト。本文制約のみを検証する。合計エンベロープサイズ・本人認可のテストは signed-envelope 側 |
| [tcav-v1.json](tcav-v1.json) | `vector` に固定鍵、IV、AAD、平文、ciphertext、tag、エンベロープ、checksum、CID、ref。ケースの `input.envelopeHex` と optional `input.key` で復号/互換読み取りを検証 |
| [auth-session-v1.json](auth-session-v1.json) | **草案**。下の「認証の草案」を参照 |
| [auth-grant-v1.json](auth-grant-v1.json) | **草案**。同上 |
| [auth-state-v1.json](auth-state-v1.json) | **草案**。同上 |
| [vrm-ref.json](vrm-ref.json) | `input` は参照文字列または型不正の値。正例の `expected.ref` はパース結果 (`cid`, optional `key`) |

`canonical-json.json` / `signed-envelope-v2.json` の `input` は外側の fixture JSON をパースして
得た文字列を**そのまま UTF-8 化**する。先に通常の JSON パーサーで解析・再シリアライズ
すると負例の重複キー、指数表記、サイズ等が失われる。`inputHex` は UTF-8 に変換する前の
バイト列として用いる。

### 署名エンベロープのコンテキスト

- `keys.root` / `keys.leaf`: 誰の鍵でもないダミーのテスト鍵。`dummySeedByte` (1 / 2) を32回並べた
  バイト列を Ed25519 seed とし、`did` はその公開鍵の did:key。`delegationV1` に委譲の署名対象と署名も収録。
- `context.channel`: 期待する種類 (`record` / `peer`)。受信経路の上限を決めるテスト用属性。
- `context.roomId`, `senderPeerId`, `selfPeerId`, `now`: 実際の受信ルーム・transport 送信元・
  自分の ID・epoch ms。record の検証では room/sender/self は作者と比較しない。
- `context.seenNonces`: 受理済み nonce キャッシュの初期状態。各要素には roomId, peerId,
  fromId, nonce, ts, acceptedAt (epoch ms)。各ケースは独立し、他のケースの実行順に依存しない。
- `context.seenDigests`: 既知の record digest。`duplicate-digest` は重複のため適用しないことを
  表し、暗号的に無効という意味ではない。
- 正例の `expected.identity` は `{ leaf, person, delegated }`、`signingString` は LF を含む
  署名対象、`signature` は base64url、`digest` は署名込み正規 JSON の SHA-256 hex。
  peer の digest はテスト比較用で、peer の重複排除は nonce によって行う。
- `tc:test` は汎用エンベロープの動作(サイズ境界、tombstone、入れ子の record)を検査する
  fixture 専用の型で、実運用での認可/型を定義するものではない。`mergeCases` は
  受理済み record のケース ID を比較し、`expectedWinner` の ID が勝者となることを示す。

### TCAV の固定値

`mistseed/src/__tests__/avatar-seal.test.ts` の tc-linkai 由来の参照値を再使用している。
CID は元テストの固定参照文字列で、ここで TCAV のバイト列から CID を採番するわけではない。
小さな平文は暗号化形式のテスト用バイト列であり、完全な VRM ファイルやライセンスのテストではない。

### 認証の草案

`auth-*-v1.json` は、草案([docs/plans/auth/](../../plans/auth/README.md))のベクタで、`status` が
`draft` になっている。細部が確定するまでに値が変わることがある。生成は `scripts/auth-vectors.mjs` にあり、
`gen-test-vectors.mjs` から実行される。

`keys` は名前ごとのダミー鍵。`dummySeedByte` を 32 回並べた byte 列が Ed25519 の seed になる。`expected.reason` は、
仕様に書いた順に検査して最初に落ちた理由。

**auth-session-v1.json** — ケースの `kind` ごとに入力が違う。

| `kind` | 入力と結果 |
|---|---|
| `session` | 片側(`receiver`)から見た 1 つのセッション。`self` と `peer` はノード ID で、`incoming` のフレーム(hex)はすべて `peer` から `room` に届いたとする。`receiver` が `initiator` なら、最初に `purpose` と `sidHex` で INIT を作る(`expected.init`)。自分の DID 鍵は `dummySeedByte` |
| `prologue` | プロローグの組み立て。値の範囲外は `field`、知らない用途は `purpose` |
| `preferred` | 送信に使うセッションの選択。`sessions` は確立した順(`initiated` は自分が始めたか、`establishedMs` は確立した時刻)。結果の `index` は 0 始まり |

`session` の `expected.results` は、届いたフレームごとの結果。

| `outcome` | 意味 |
|---|---|
| `reply` | 握手を進め、`frameHex` を返す |
| `established` | 相手の束縛を確かめた。`peerDid` と `handshakeHash` を持つ。答える側は `frameHex`(ACCEPT)も返す |
| `message` | メッセージ 1 つを受け取った(`dataHex`) |
| `partial` | 分割した一部を受け取り、続きを待つ |
| `reset` | 知らないセッションの DATA。`frameHex`(RESET)を返す |
| `dropped` | 捨てた。`reason` は仕様の名前 |

`accepted` は、捨てたフレームも RESET も無く、セッションが確立したときだけ真。時間に関わる規則(期限、流量)と
RESET の受信は、ベクタに含めない。

`dummyStaticByte` と `dummyEphemeralByte` は、その 1 byte を 32 回並べたものを X25519 のダミー鍵として使う。
誰の鍵でもない。一時鍵を固定するのは byte 列を再現するためで、
**製品で一時鍵を固定してはならない**。

**auth-grant-v1.json** — `input` は未パースの Grant。`context` の `states` は、検証の前に時刻 `now` で順に取り込む状態記録
(未パース)。`keys` の全員を知っている root とする。ほかの `context` は仕様の「検証」の表のとおり。`signing` に署名対象の例がある。

**auth-state-v1.json** — `kind` が `merge` のケースは、`knownRoots` と `now` の下で `records` を空の状態から順に取り込む。
`outcomes` は記録ごとの結果、`stores` は root ごとの最後の状態(DID と ID は昇順)。落ちた記録があればそこで止め、
その位置を `index` に入れる。`anyOrder` が真なら、どの順に並べ替えても、`latestSeq` と `latestDigest` を除く
`stores` の値は同じになる。`mistsign-revocation` のケースは、状態記録から作る `tc-sign:revocation` v1 とその署名対象。
失効した端末が無ければ `empty`。
