# sf6-battlegraph

[![Deploy](https://github.com/dyoshimitsu/sf6-battlegraph/actions/workflows/pages.yml/badge.svg)](https://github.com/dyoshimitsu/sf6-battlegraph/actions/workflows/pages.yml)
[![Release](https://img.shields.io/github/v/release/dyoshimitsu/sf6-battlegraph)](https://github.com/dyoshimitsu/sf6-battlegraph/releases/latest)

**[Live demo](https://dyoshimitsu.github.io/sf6-battlegraph/)**

Chrome拡張は[Chromeウェブストア](https://chromewebstore.google.com/detail/ihjpclgibnpcnddoieikhnapmfnkdfkc)からインストールできます。手動インストール用ZIPは[最新のGitHub Release](https://github.com/dyoshimitsu/sf6-battlegraph/releases/latest)からダウンロードできます。変更履歴は[CHANGELOG](CHANGELOG.md)を参照してください。

![SF6 Battlegraph](docs/social-preview.png)

Street Fighter 6 の Buckler's Boot Camp から自分のバトルログを取得し、長期間保存してグラフや集計として閲覧するためのセルフホスト型 Web アプリケーションです。

Buckler で参照できる対戦履歴には件数上限があるため、定期的に履歴を取り込み、過去の試合を失わずに蓄積することを目的としています。

> [!NOTE]
> このプロジェクトは非公式であり、株式会社カプコンおよび Street Fighter 6 とは関係ありません。

## Status

`v1.1.1`を最新の安定版として公開しています。Chrome拡張からBucklerの総合履歴を直接取得し、検証、`replay_id`による重複排除、対象プレイヤー基準の正規化、Firestore同期までをボタン一回で実行できます。保存後は期間・Act・実際の対戦モード・使用キャラクターによる絞り込み、保存済みバージョンが複数ある場合のゲームバージョン絞り込み、全期間の戦績集計、1P・2P別勝率、直近14日の日別記録、キャラクター別のランクマッチにおけるLP/MR直近100試合を表示します。Actは`uploaded_at`とメンテナンス終了日時から判定します。LP/MRの初期対象は、最新のランクマッチで使用したキャラクターです。

現在のデフォルト対象はユーザーコード`1134991793`です。環境変数を変更すれば、cloneした利用者が自身のユーザーコードとFirebaseプロジェクトでセルフホストできます。

## First-time setup

1. FirebaseプロジェクトでWebアプリ、Cloud Firestore、Google Authenticationを有効にする
2. `firestore.rules`をFirebase ConsoleまたはFirebase CLIで対象プロジェクトへ反映する
3. `.env.example`を`.env.local`へコピーし、自分のユーザーコード、Firebase Web設定、配信originを入力する
4. `npm run dev`でBattlegraphを開いてGoogleログインし、Firebase ConsoleのAuthentication → Usersで自分のUIDを確認する
5. そのUIDと同じdocument IDで`admins/{uid}`をFirestore Consoleから作成し、Battlegraphを再読み込みする
6. Chromeウェブストアから拡張をインストールする。セルフホスト先のoriginがストア版に含まれない場合は、`npm run build`を実行して`dist/extension`をChromeへ読み込む
7. Battlegraphの「Bucklerから再取得・同期」を押す

Chrome拡張の詳しい導入・更新方法は[Chrome connector](docs/chrome-extension.md)を参照してください。

## Development

Node.js 26以降を使用します。Firestore Security RulesのテストにはJava 21以降も必要です。

```sh
npm install
npm run dev
```

検証コマンド:

```sh
npm run check
npm test
npm run test:store
npm run test:rules
npm run typecheck
npm run build
```

コード整形には`npm run format`、変更を加えないフォーマット・Lint検査には`npm run check`を使用します。開発規約と変更手順は[Contributing](CONTRIBUTING.md)を参照してください。

管理者ログイン後にChrome拡張から受信したbundleを検証し、既存履歴と`replay_id`で統合して、raw snapshot、完全な試合、全履歴のquery chunk、manifestをFirestoreへ同期します。次回以降は`private`構成では管理者ログイン後、`public`構成ではページ表示時に保存済み戦績を自動表示します。日常の同期にJSONファイルのダウンロードや選択は必要ありません。

管理者は画面上部の「全データをバックアップ」から、Firestoreに保存したplayer、完全match、raw snapshot/page/part、query chunk、manifest、sync記録を単一JSONへ書き出せます。バックアップ時だけ全対象documentを読み取るため、実行前に確認画面を表示します。ダウンロード前に必須document、対象ユーザー、パス重複、rawのバイト数とSHA-256、分割partの連続性を検証します。

「バックアップを復元」では検証済みJSONだけを同じユーザーコードへ復元します。既存documentを一括削除せず、同じパスをmerge更新します。データ層を最大450 writeずつ保存し、すべて成功した後にmanifestを最後に切り替えます。

「保存データをリセット」は、対象ユーザーのplayer、完全match、raw snapshot/page/part、query chunk、manifest、sync記録をFirestoreからすべて削除します。ユーザーコードを入力して確定すると、まず全データのバックアップをダウンロードし、それから削除を始めます。元に戻すには、そのバックアップを「バックアップを復元」で読み込みます。`settings/deployment`と`admins`は削除しません。

データを消さずに記録を数え直したいときは、管理メニューの「新しいシーズンを作成」で名前と開始日時を指定して区切りを追加します。開始日時には直近の試合一覧の日時（例：`2026/12/19 8:04`）をそのまま貼り付けられます。「表示期間」で選んだシーズンが、直近の試合、LP・MRの推移、戦績分析、プレイ傾向のすべてに反映されます。初期表示は最新のシーズンで、「全期間を表示」で区切りを無視した表示に切り替えられます。区切りの削除も管理メニューから行い、表示中のシーズンが対象になります。削除しても試合は消えません。

Firebaseを接続する場合は`.env.example`を`.env.local`へコピーし、Firebase Consoleで登録したWebアプリの設定と対象ユーザーコードを入力します。

```sh
cp .env.example .env.local
```

Google認証をFirebase Consoleで有効にし、Authenticationの承認済みドメインへローカル開発用の`localhost`と、デプロイ先の`<account>.github.io`を登録してください。管理者として利用するAuthentication UIDと同じIDで、Firestoreに`admins/{uid}`ドキュメントをFirebase Consoleから作成します。管理者ドキュメントをアプリ自身が新規作成する機能はありません。

設定項目:

- `VITE_PLAYER_USER_CODE`: 保存対象のSF6ユーザーコード
- `VITE_DEPLOYMENT_VISIBILITY`: `private`または`public`
- `VITE_CONNECTOR_ORIGINS`: Battlegraphを配信するoriginをカンマ区切りで指定（パス不可）
- `VITE_CONNECTOR_STORE_ID`: 任意。公開済みChromeウェブストア拡張のID。未設定の場合は手動ZIPを案内
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_APP_ID`

Firebase Web設定はブラウザへ配信される公開設定です。サービスアカウント鍵や秘密鍵は使用しないでください。

`npm run build`はWebアプリに加えて、Buckler上で自動実行する`dist/extension`と配布用`dist/sf6-battlegraph-connector-v<version>.zip`を生成します。ZIP名と展開後の単一フォルダ名は同じです。導入手順は[Chrome connector](docs/chrome-extension.md)を参照してください。

## GitHub Pages deployment

`master`へのpush時にGitHub Actionsがテスト、Firestore Security Rulesテスト、型検査、本番ビルドを行います。Pagesへのデプロイを有効にする場合は、GitHub上でリポジトリの **Settings → Pages → Build and deployment → Source** を **GitHub Actions** に設定し、**Settings → Secrets and variables → Actions → Variables** に`ENABLE_PAGES_DEPLOY=true`を追加してください。

`ENABLE_PAGES_DEPLOY`が未設定の間は検証だけを実行し、Pages jobはスキップします。privateリポジトリでPagesを利用できない期間もCIを成功状態に保てます。

Pagesを有効にする前に、同じRepository Variables画面へ以下も設定します。これらはFirebase Webクライアントへ配信される公開設定であり、Secretsへ入れる必要はありません。

```text
VITE_PLAYER_USER_CODE
VITE_DEPLOYMENT_VISIBILITY
VITE_FIREBASE_API_KEY
VITE_FIREBASE_AUTH_DOMAIN
VITE_FIREBASE_PROJECT_ID
VITE_FIREBASE_APP_ID
VITE_CONNECTOR_ORIGINS
```

`ENABLE_PAGES_DEPLOY=true`なのに必須変数が不足している場合、workflowはFirebase未接続のartifactを公開せず、検証jobを失敗させます。

Pull Requestでは検証だけを行い、Pagesへのデプロイは行いません。Actions画面から手動実行することもできます。

公開時は`VITE_CONNECTOR_ORIGINS=https://<account>.github.io`を設定し、リポジトリをpublicへ変更してからPagesのSourceをGitHub Actionsへ切り替え、最後に`ENABLE_PAGES_DEPLOY=true`を設定する。この順序なら、private期間中に公開用artifactを誤ってデプロイしない。

GitHub FreeでPagesを無料利用する場合、リポジトリをpublicにする必要があります。privateのままPagesを利用できるかはGitHubの契約プランに依存します。

## Goals

- ランク、カジュアル、ルーム、バトルハブを含む全対戦モードを保存する
- Buckler の取得レスポンスを欠損なく保存する
- 1試合単位の履歴を欠損なく保存する
- 日付、使用キャラクター、モードで絞り込む
- 日本語と英語を切り替えて利用できる
- LP / MR 推移、勝率、キャラクター別戦績などをブラウザで集計する
- GitHub Pages と Firebase の無料枠で個人運用できるようにする
- リポジトリを公開した際に、各利用者がcloneしてセルフホストできるようにする

## Architecture

```text
Buckler's Boot Camp
  └─ Chrome connector
       ├─ 現在の Next.js buildId を取得
       ├─ 全モード合算履歴の全ページを取得
       └─ bundleをBattlegraphへ直接送信
                    │
                    ▼
GitHub Pages
  └─ React SPA
       ├─ Firebase Authentication
       ├─ origin検証とbundle検証
       ├─ 試合データの正規化
       ├─ Firestore への同期
       └─ JavaScript による集計とグラフ表示
                    │
                    ▼
Cloud Firestore
  ├─ raw snapshots
  ├─ normalized matches
  ├─ query chunks
  └─ manifests
```

現在の技術構成は次のとおりです。

- React
- TypeScript
- Vite
- Firebase Authentication
- Cloud Firestore
- Vitest
- GitHub Pages
- GitHub Actions

GitHub Pages は静的ホスティングであるため、Buckler の取得処理をサーバーとして配置しません。Battlegraphから開いたログイン済みBucklerページ上でコレクターを実行し、取得bundleをファイルを介さず起点の画面へ返します。Buckler の Cookie や CAPCOM ID の認証情報はアプリ、Firestore、GitHub Secretsへ保存しません。

詳細は以下を参照してください。

- [Architecture](docs/architecture.md)
- [Chrome connector](docs/chrome-extension.md)
- [Collector export format](docs/collector-format.md)
- [Data model](docs/data-model.md)
- [Decisions and validation](docs/decisions.md)
- [Release procedure](docs/releasing.md)
- [Repository instructions for Codex](AGENTS.md)
- [Contributing and coding conventions](CONTRIBUTING.md)

## Visibility and security

デプロイごとに次の2モードを選択できます。

- `private`: 管理者だけが読み書きできる
- `public`: 誰でも読み取れ、管理者だけが書き込める

Buckler の raw レスポンスには Cookie やアクセストークンを含めません。raw データも保存対象かつ公開可能なデータとして扱いますが、通常画面では通信量と Firestore の読み取り数を抑えるため読み込みません。

認証情報、Firebase サービスアカウント鍵、Buckler Cookie、個人用エクスポートはリポジトリへコミットしません。

## Data acquisition

Buckler は Next.js の JSON エンドポイントを使用しています。URL に含まれる `buildId` はデプロイごとに変わる可能性があるため固定せず、Buckler ページの `__NEXT_DATA__.buildId` から取得します。

Bucklerの総合履歴は全対戦モードを合算した直近100試合を返すものとして扱い、コレクターは総合履歴の全ページだけを取得します。取得元は`all`ですが、各試合のモードはレスポンス内のbattle type IDと名称からランク、カジュアル、ルーム、バトルハブへ正規化します。未知の種別は`unknown`として完全データとrawへ保持します。

取得した試合の対戦相手について、コレクターは現在のActの最高MRをキャラクター別に取得します。直近の試合には取得時点の最高MRとキャラクターを表示し、レスポンス全体と取得日時も保存します。対戦時点の値ではなく、APIから取得できなかった場合やMRが未記録の場合は表示しません。既存の最高MRは再取得で上書きしません。

## Aggregation policy

詳細分析では、フィルター後の試合を使ってラウンド、相手MR帯・MR差、対面、曜日・時間帯（日本時間の1時間単位）を集計します。連戦は同一相手・モードで前の試合から10分以内という推定で、履歴欠落やキャラクター変更は考慮しません。MRの試合前後の時点は未検証です。プレイ傾向は画面表示時に直近10回の同期から最大10件のプロフィールを追加読み取りし、Bucklerの過去100戦平均を取得時点で比較します。重複する期間を含むため、その差は期間中だけの戦績ではありません。最後に使ったキャラクターのMRランキング上位3人のプロフィールも取得し、その平均と自分の値の差を表示します。上位のデータは、キャラクターを変えたときか100試合ごとにだけ更新します（Bucklerの値はプレイヤー単位と推定）。

Firestore に多数の事前集計を作るのではなく、軽量な試合データを複数試合単位の `queryChunks` にまとめ、ブラウザの JavaScript で集計します。

1試合1ドキュメントを全件読む方式と比べてFirestoreの読み取り数を抑えながら、集計軸を後から柔軟に追加できます。通常画面はquery chunkだけを読み、完全な試合とraw responseはバックアップ、再解析、障害調査のために保存します。

## License

[MIT](LICENSE)

## 対戦相手のMR履歴

管理者で通常同期を済ませ、同じビルドのChrome拡張（1.1.10）を読み込みます。「対戦相手のMR履歴」を開き「このページを補完」を押すと、全期間の保存済み対戦から抽出した相手を新着順に5人ずつ扱います。確認後はそのページの未取得分と更新対象を自動で処理します。現在Actの取得済みデータは24時間後に更新候補になります。チェックを入れた場合だけ更新します。5人分の最高と直近で10件です。Actが切り替わった場合、前Act中に取得した記録は終了後に再確認します。「対象の内訳」で相手、Act、最高・直近を確認できます。ログイン切れの場合はBucklerでログイン後に再試行してください。通常同期で現在のActを更新してください。

「全ページを自動補完」を押して確認すると、表示中のページにかかわらず先頭から5人ずつ保存状況を確認します。取得済みの終了Actと24時間以内に取得した現在Actはスキップします。進捗には確認済みの保存分を含みます。「今回保存」は実行中に保存した件数です。処理対象は拡張にまとめて依頼した単位で表示します。どちらの補完も最大8件ずつ処理し、保存後に次の通信まで3秒以上待ちます。Battlegraphのタブを開いたままにしてください。拡張が開くBucklerタブは応答後に自動で閉じます。

「一時停止」を押すと処理中の分を保存して止まります。「全ページの補完を再開」、または再読み込み後の「全ページを自動補完」で保存済みの続きから取得できます。Bucklerのタイムアウトや一時的な通信エラーで保存件数が増えない場合は10秒後、30秒後に件数を減らして再試行します。アクセス制限や認証エラー、保存失敗時は停止します。原因を確認してから再開してください。

相手を開くとAct・キャラごとの最高と直近を確認できます。Act 1〜10は「機能導入前」と表示し、直近だけを取得します。Act 14時点の初回補完は1人あたり18件です。直近MRの最大値は最高到達MRと分けて表示します。全キャラ最高と対戦キャラ最高は取得済み範囲の最高到達MRです。直近は終了時確定値とは限りません。MRゼロは「記録なし」、取得失敗や未処理のデータは未取得のままです。ランクマ未参加とは判定しません。

「既存のJSONバックアップから最高MRを補完」は同じ本人のバックアップから通常同期の相手最高MRの観測記録を抽出します。対戦の復元やBucklerへの通信は行いません。終了後に未確認のActは補完対象に残ります。履歴入りバックアップは形式2で出力し、復元にはこの版以降が必要です。従来の形式1も読めます。公開設定では保存した履歴も公開されます。管理者のデータリセット対象にも含まれます。
