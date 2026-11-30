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
