# Architecture

## Objectives

sf6-battlegraph は、常時稼働するバックエンドを持たず、GitHub Pages と Firebase を利用して運用できるセルフホスト型アプリケーションとする。

設計上の優先順位は次のとおり。

1. Buckler から取得できた情報を失わない
2. 同期を繰り返しても重複や破損を起こさない
3. Firestore の読み取り回数を抑える
4. 集計項目を事前に固定しすぎない
5. Buckler の仕様変更後も raw データから再構築できる
6. clone した利用者が自身の環境へデプロイできる

## Components

### Buckler collector

ログイン済みの Buckler Battle Logページ上でManifest V3 Chrome拡張により自動実行する。

責務:

- `window.__NEXT_DATA__.buildId` から現在の build ID を取得する
- 対象ユーザーコードを確認する
- 全対戦モードを合算した総合履歴の全ページを取得する
- HTTP ステータスとレスポンス形式を検証する
- 取得元、ページ番号、取得日時などのメタデータを付加する
- raw レスポンスを変更せず、`postMessage` で起点のBattlegraph画面へ返す
- 現在のActを確認し、取得した試合の相手ごとにAct最高MRを取得する（失敗時も対戦ログ同期は継続）

コレクターは Firestore に直接書き込まない。Buckler Cookieは公式origin内、Firebase認証はBattlegraph origin内に分離する。Battlegraphは送信originとprotocol versionを確認し、受信bundleを従来と同じparserで検証してから同期する。

### Static web application

React、TypeScript、Viteで構築し、GitHub Pagesに配信する。初期版はルーターを持たない単一ダッシュボードとし、直近の試合、分析フィルター、LP/MR、日別記録、キャラクター別戦績を同じ画面に配置する。同期、バックアップ、復元、保存データのリセットは管理者ヘッダーから実行する。

責務:

- Firebase Authentication による管理者ログイン
- Bucklerからのコレクター出力の受信と事前検証
- 同期前プレビュー
- raw snapshot の保存
- replay の正規化と upsert
- query chunk の生成
- raw、match、chunk、sync記録の書き込み完了確認
- manifest の切り替え
- chunk を使ったフィルタ、集計、可視化
- データのエクスポートと再構築

### Firebase Authentication

Google ログインを初期認証方式とする。書き込み権限は Firestore の `admins/{uid}` に存在する Firebase Authentication UID に限定する。

最初の管理者は Firebase Console から登録する。アプリ自身による無認証の初期管理者作成機能は提供しない。

### Cloud Firestore

以下の用途で利用する。

- Buckler raw レスポンスの完全保存
- 正規化した完全な試合データの保存
- ブラウザ集計用の軽量 chunk の保存
- 同期状態と有効な chunk 世代を示す manifest の保存

Firestore は分析データベースとして使用せず、集計は原則としてブラウザで行う。

## Import pipeline

```text
collector bundle (`postMessage`)
  ↓
origin/protocol/schema validation
  ↓
user code and response status validation
  ↓
raw page size and SHA-256 calculation
  ↓
preserve the complete raw snapshot
  ↓
merge replay lists by replay_id
  ↓
normalize subject/opponent fields
  ↓
upsert complete match documents
  ↓
build a new query chunk generation
  ↓
atomically switch the manifest
  ↓
mark synchronization complete
```

同期画面には少なくとも以下を表示する。

- 取得モードとページ数
- 取得した replay 数
- 新規、更新、重複件数
- 最古、最新の対戦日時
- 書き込み予定件数
- 検証エラーと parser warning

## Consistency

### Idempotency

- match document ID は `replay_id` とする
- raw pageはレスポンスのSHA-256を記録する
- 同じbundleを再取得しても`replay_id`が同じ試合を複数作らない
- 再取得したcomplete matchは最新のraw replayで更新し、過去のraw snapshotは同期単位で維持する

### Chunk generations

表示中に chunk が半端な状態になることを避けるため、既存世代を直接更新しない。

1. 新しい世代 ID で chunk を作成する
2. 全 chunk の保存を確認する
3. manifest の active generation を切り替える
4. 直前のactive generationをロールバック用としてmanifestに残す
5. 2世代以上前のchunkを削除する
6. 削除成功後にmanifestの削除予定リストを空にする
7. sync記録を`complete`へ更新する

同期が途中で失敗した場合、通常画面は以前の active generation を継続して読む。
manifest切替後の整理に失敗した場合、新世代はそのまま利用でき、削除予定IDは次回同期で再試行する。
sync記録とraw snapshot親documentは準備開始時に`prepared`で作成し、manifest切替と整理がすべて成功した最後に同じbatchで`complete`にする。

## Read path

通常の表示では次の順序で読み取る。

1. active manifest
2. manifestに列挙されたactive generationのquery chunks
3. JavaScript でフィルタ・集計

例外として、プロフィールのプレイ傾向比較は画面表示時に最新10件の同期を調べて最大10件の `profile_play` raw snapshot（分割時はpartsを含む）を追加で読み取る。所有者・レスポンス状態と完全性を確認し、見つからなければ欠損として表示する。manifestの`rankingLeaders`が指す同期からは、MRランキング上位3人の`ranking_profile_001`〜`003`（分割partsを含む）も読み取る。表示時と同期ごとに追加のFirestore読み取りが発生する。
4. JavaScriptで全期間を集計し、表示項目ごとの直近範囲を適用する

初期版は全期間の集計を復元するためactive generationを一括で読む。10,000試合の回帰テストではmanifestを含む初期読み込みを50 reads以内に制限する。LP/MRはランクマッチだけを対象とし、選択キャラクターの直近100試合を表示する。初期対象は最新のランクマッチで使用したキャラクターとする。日別記録は最新データを終点とする直近14暦日を表示する。

raw snapshots は再解析、障害調査、エクスポート時にのみ読む。

## Visibility

デプロイ単位で次のモードを選択可能にする。

- `private`: 管理者のみ読み書き可能
- `public`: 読み取りは公開、書き込みは管理者のみ

raw は Cookie やアクセストークンを含まないことをインポート時に検証する。公開モードでも通常画面が raw を読み込まない理由は秘匿ではなく、読み取り数、通信量、処理量を抑えるためである。

公開モードは Buckler 上で消える過去の履歴も長期間公開する。この性質をデプロイ所有者が理解したうえで選択するものとする。

## Deployment

- push 時に GitHub Actions で型検査、テスト、build を実行する
- `master` branch の成功した build artifact を GitHub Pages へデプロイする
- Pull Request では検証だけを行い、デプロイ権限を付与しない
- Pages の書き込み権限と OIDC token は deploy job だけに付与する
- Firebase Web 設定とユーザーコードはデプロイ環境から注入する
- Firebase サービスアカウント鍵や Buckler Cookie は使用しない

将来の自動同期では、現在と同じ parser と repository interface を Node.js から再利用できるよう、domain logic を React や Firebase SDK に依存させない。
# プロフィールの現在値

コレクターがAct取得に使用する `play.json` を再利用し、生レスポンスとキャラクター別現在値を保存する。グラフは現在値を同期時点の別の点として表示し、過去期間等のフィルターには混ぜない。

## Opponent MR history

履歴パネルを開いた時だけ5人分の保存済み応答を読み、ブラウザで集計する。通常同期のbundleと別に、URLフラグメントで依頼ID、本人、観測済みAct、最大28対象を送る。拡張はBuckler同一オリジンで750ms間隔を置いて直列取得し、90秒で追加要求を止める。429や認証エラーでは停止し、成功分を返す。アプリは依頼IDと対象を照合し、トランザクションで最大20件ずつ保存する。試合、query chunk、manifestを変更しない。通常同期時の現在Act最高MR取得は従来どおり独立して行う。

管理者がこのページまたは全ページの補完を開始した場合は対象者を新着順に5人ずつ既存の履歴を読み、未取得・更新対象を最大8件ずつ同じ拡張に依頼する。保存済みデータを再開位置の判定に使う。一時停止時は進行中の依頼の成功分を保存し、次の依頼を送らない。通常は依頼間に3秒以上待ち、Bucklerのタイムアウト・通信エラーで進展がない場合の連続再試行は最大2回（10秒後に最大4件、30秒後に最大2件）とする。HTTPエラーや保存エラーでは自動処理を停止する。補完時のFirestore読み書きは各60秒で待機を打ち切る。送信済みの書き込みは完了する可能性があるため再開時に保存状況を照合する。

補完対象は未取得と終了後の再確認を基本とし、今期の保存から24時間経過した分は利用者が選択した場合のみ更新する。処理中の表示は拡張への依頼単位で、各リクエストの実行順や個別完了を示すものではない。
