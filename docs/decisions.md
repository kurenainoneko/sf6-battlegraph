# Decisions and validation

## Implementation status

Vite / React / TypeScript の静的 SPA と Buckler import parser を実装した。

- collector bundleをBucklerからorigin検証済み`postMessage`で直接受信できる
- `common.statusCode`、`sid`、ページ情報、replay の必須識別情報を検証する
- 対象ユーザーが各 replay の player 1 / player 2 の一方に存在することを確認する
- ページ数、試合数、期間、battle type、warning を同期前に表示する
- Firebase未設定時は認証・同期を無効化し、設定状態を画面に表示する
- parser は React と Firebase に依存しない純粋な TypeScript として実装する
- bundle 内の複数モード・複数ページを検証し、`replay_id` で重複排除する
- 対象ユーザーが player 1 / player 2 のどちらでも `subject` と `opponent` に正規化する
- 互換性・調査目的で複数sourceを読み込んだ場合は、同じreplayの全`sourceTypes`を保持する

Buckler上でbundleを生成するコレクターをChrome拡張へ組み込んだ。現在のBucklerページからbuild ID、locale、ユーザーコードを解決し、全モード合算の総合履歴をページングして、完了後に起点のBattlegraph画面へbundleを直接返す。途中のHTTP・認証・形式エラーでは不完全なbundleを送信しない。

日常のバトルログ取得ではJSONファイルを介さない。BattlegraphからBucklerを開いてwindow参照を確立し、collector protocol version 1のmessageを受信する。受信側はBuckler originを固定検証し、既存parserでユーザーコードと全raw responseを再検証する。Firestoreへの書き込みはFirebase認証を保持するBattlegraph側だけが行う。

取得操作はManifest V3 Chrome拡張で自動化する。content scriptのmatch patternをBuckler Battle Logだけに限定し、Battlegraphの接続fragmentがある場合だけmain worldでcollectorを開始する。通常閲覧では動作しない。導入後はBattlegraphのボタン一回でページ表示、取得、返送まで行う。

Bucklerの`window.opener`が別origin間で維持されることに依存しない。Battlegraph側content script、extension service worker、Buckler側content scriptをruntime messageで接続し、service workerが収集ごとに起点タブとBucklerタブを対応付ける。取得bundleは対応する起点タブだけへ返す。

Manifest V3 service workerは収集中にも休止・再起動し得るため、起点タブとBucklerタブの対応はメモリではなく`chrome.storage.session`へ保持する。データはブラウザセッション内だけに存在し、収集タブを閉じた時点で削除する。Buckler側のcollector例外は汎用timeoutにせず、500文字以内の診断messageとして起点Battlegraphへ返す。

Buckler側のisolated world bridgeは`document_start`で先に待機し、main world collectorは開始時に`started` statusを返す。Battlegraphは開始前30秒と開始後2分のtimeoutを区別するため、content script未実行、収集中の停止、collector例外を別のエラーとして表示できる。

管理者がBattlegraphから取得を開始した場合、完全bundleの受信と検証成功を契機にFirestore同期を自動開始する。成功後は保存済みデータへ表示を切り替える。認証・権限不足時は同期を開始せず、同期失敗時は検証済みbundleを画面に保持して手動再試行を可能にする。

Bucklerの収集タブは`active: false`で背面に開き、Battlegraphからフォーカスを移さない。bundleの返送成功後に収集タブを閉じる。

Chrome拡張はブラウザへ一度導入すればセッションをまたいで維持されるため、接続カードを通常画面へ常設しない。取得・同期操作は管理者ヘッダーへ集約する。配布ZIPのダウンロード名にはversionと日時を含め、ZIP内はバージョン付き単一フォルダにする。導入・更新リンクを押した後は、展開、旧拡張の削除、新フォルダの読み込みという3手順を画面内に表示する。

Buckler認証切れで接続フラグ付き要求がBattle Log以外のBuckler画面へ遷移した場合、拡張は`authentication-required`を起点タブへ通知し、収集タブを前面へ出す。ログイン後に元のBattle Logへ戻れば既存のタブ対応を維持したまま収集を再開する。認証情報は拡張へ保存しない。

拡張の許可originはmanifestへ固定記述せず、`VITE_CONNECTOR_ORIGINS`からビルド時生成する。アプリは期待するmanifest versionと導入済み拡張が通知するversionを比較し、未導入または不一致の場合だけ更新リンクを表示する。unpacked extensionはChromeが自動更新しないため、更新zipの展開と拡張再読み込みは管理者が行う。

更新: 同期可能な拡張versionは、明示した最低互換versionからサイトのmanifest versionまでとする。互換性が失われた場合は最低versionを引き上げる。任意の`VITE_CONNECTOR_STORE_ID`が設定されたサイトはChromeウェブストアへ誘導し、未設定のサイトは手動ZIPを案内する。ストア版の更新はChromeが担当するが、ストア審査・配信は別途必要。

通常画面の情報階層は、ヘッダーのプレイヤー文脈と取得操作、フィルタ対象外の直近100試合、フィルタを内包する戦績分析の順とする。バックアップ・復元・ログアウトは管理メニューへ退避する。同期状態は右上の通知として本文から分離し、成功通知だけ6秒後に閉じ、エラーと再認証要求は残す。

LP・MR推移はランクマッチだけを対象とし、選択キャラクターについてフィルタ後の直近100試合を表示する。初期対象は最新のランクマッチで使用したキャラクターとし、手動選択後はその選択を維持する。カジュアルやバトルハブのレスポンスにLP・MR現在値が含まれていても推移には使用しない。日別記録は最新対戦日を終点とする直近14暦日を表示し、対戦しなかった日も0試合として含める。

正規化済み試合に対するクライアント集計も実装した。

- 期間は `Asia/Tokyo` の暦日で両端を含めて絞り込む
- モードと使用キャラクターを日付範囲と組み合わせて絞り込む
- 総合履歴の各試合は`replay_battle_type`と名称から実際のモードへ正規化する。過去に`all`で保存したquery matchも読み込み時に同じ規則で補正する
- 全体、使用キャラクター別、相手キャラクター別の勝敗と勝率を計算する
- 追跡対象が1P側・2P側のどちらだったかを試合一覧へ表示し、各sideの勝率を別々に集計する。query chunk schema v2以降で`subjectSide`を保持し、旧chunkは誤推定せず不明として扱う
- 旧query chunkに`subjectSide`がない場合、通常閲覧では追加readを行わない。次の管理者同期時だけ不足する完全matchを最大30 IDずつ問い合わせ、sideを補完した新generationへ移行する
- 相手キャラクターは0戦を含む全rosterを表示し、対戦済みは対戦数降順、0戦は指定roster順に並べる。未知の新キャラクターはRANDOM直前に置く
- 使用キャラクターと相手キャラクターは、キャラ名・大きな対戦数・勝敗・勝率バーの共通カードUIで表示する
- 東京時間の日別に試合数、勝敗、勝率を集計し、選択中フィルターを反映した直近14暦日のトレンドを表示する
- 勝率の母数は勝敗を判定できた試合とし、draw / unknown は別に表示する
- 直近100試合を正規化済みデータから表示し、各ラウンドの勝敗と決着方法を併記する
- query chunkを東京時間の月単位、最大250試合、UTF-8実測700 KiB以下で新しいgenerationへ分割する
- query chunkには現在の一覧・集計・LP/MRグラフ・ラウンド表示を再構築できるフィールドを保持する

`round_results` は Buckler 公式表示が参照する `icon_result{code}_{side}.png` を確認し、`0=敗者側`、`1=V（通常KO）`、`2=C（削り）`、`3=T（タイムオーバー）`、`4=D（ドロー）`、`5=OD`、`6=SA`、`7=CA`、`8=P（パーフェクト）` として表示する。未知のコードは捨てずに `#<code>` と表示する。

GitHub Pagesの検証・デプロイworkflowを実装した。`master`へのpushと手動実行で、テスト、Firestore Rulesテスト、型検査、Webアプリ、Chrome拡張のビルドがすべて成功した場合だけPages artifactをデプロイする。Pull Requestでは検証だけを実行する。

Firebase Web設定はVite環境変数から読み込み、必須4項目の一部だけが設定された状態をエラーにする。未設定時は認証・同期を無効化する。設定済みの場合はGoogleポップアップ認証を使い、`admins/{uid}`ドキュメントの存在で同期管理者を判定する。初期管理者はFirebase Consoleで作成し、クライアントからの自己登録は許可しない。

Firestore Security Rulesは`settings/deployment.visibility`を参照し、`private`では管理者だけに読み取りを許可し、`public`ではplayer配下の読み取りを公開する。書き込みはどちらのモードでも`admins/{uid}`登録者だけに許可する。管理者ドキュメントはクライアントから作成・変更・削除できない。Rules EmulatorのテストをCIで実行し、成功後にだけPagesをデプロイする。

privateリポジトリでPagesを利用できない期間は、Repository Variable `ENABLE_PAGES_DEPLOY`を未設定にして検証jobだけを実行する。Pagesを利用可能になった時点で`true`を設定し、成功した検証artifactだけをデプロイする。

Firestore同期前に純粋なTypeScriptでwrite planを生成する。player metadata、raw snapshot/page、完全match、query chunk、sync記録はmanifestより先に書き、全書き込み成功後にmanifestのactive generationを切り替える。raw pageとcomplete matchには元レスポンス・replay objectを保持する。

raw pageはJSON文字列のUTF-8実測が700 KiB以下ならinlineで保存し、超える場合は700 KiB以下のpartへ分割する。親documentに元のバイト数、part数、SHA-256を保存し、Unicodeを含むJSONも連結して完全復元できることをテストする。

Firestore adapterは1 batchあたり450 writeを上限とし、全data batchのcommit後にmanifestを単独commitする。matchの`sourceSyncIds`は`arrayUnion`で追記し、同期時刻はFirestore server timestampを使用する。同期UIは管理者にだけ表示し、進捗と成功・失敗を通知する。

保存済み戦績の表示では、最初にmanifestを1 document読み、そのactive generationに列挙されたquery chunkだけを読む。generation、chunk数、試合数がmanifestと一致しない不完全な世代は表示しない。`private`では管理者ログイン後、`public`では認証なしで自動読込し、raw snapshotやcomplete matchは通常表示では読まない。

再同期時はactive generationのquery chunkと今回取得した試合を`replay_id`で統合し、全履歴を含む新generationを作る。重複した試合は今回の完全なreplayを優先し、既知のsource typeは和集合で保持する。既存のcomplete matchをquery chunk由来の縮小データで上書きしない。

同期完了時は、今回初めて保存した試合、既存と重複して再取得した試合、今回のBuckler履歴には含まれないが保存を維持した過去試合、保存後の合計件数をトーストで表示する。自動同期の途中に同期前プレビュー画面は挟まない。

通常表示で読み込んだactive generationはブラウザ内に保持し、その後の同期計画にも再利用する。JSON選択後に同じmanifestとquery chunkを再読込せず、同期前から件数内訳を表示する。起動時の読込完了前に同期する場合だけ、安全のため同期直前に既存世代を取得する。

完全matchの詳細画面は初期スコープに含めない。現在の一覧・集計に必要な情報はquery chunkに保持し、完全matchとrawは再解析、デバッグ、将来のエクスポート用途として保存を継続する。

query chunkはactive generationと直前1世代だけを保持する。同期時は新manifestへ直前世代と削除予定IDを先に記録し、2世代以上前を削除してから削除予定を解除する。manifest切替前の失敗では旧activeを維持し、切替後の整理失敗では新activeを利用しながら次回同期で削除を再試行する。

sync記録はdata batchとともに`prepared`で保存し、manifest有効化と旧世代整理の完了後にだけ`complete`へ更新する。途中失敗した記録は`prepared`のまま残し、同期がどの段階で中断したかを後から判別できるようにする。

raw snapshot親documentも最初は`prepared`と`startedAt`を保存し、全pageを含む同期成功後にsync記録と同じ最終batchで`complete`と`completedAt`を保存する。page保存の途中で失敗したsnapshotを完全データとして扱わない。

管理者はFirestoreの全保存層をパス付きdocument配列として単一JSONへバックアップできる。通常表示では実行せず、明示操作と確認後にだけ完全match、raw snapshot/page/partを含む全対象を読み取る。ダウンロード前にformat、version、対象ユーザー、必須document、重複パス、rawのUTF-8バイト数とSHA-256、partの連続性、JSON復元を検証する。integrity metadata導入前に保存したraw pageはlegacy inlineとして許容する。

復元は管理者のファイル選択と確認後にだけ実行する。対象ユーザーコードを一致確認し、既存データを削除せず同じdocument pathへmergeする。JSON化されたFirestore Timestampを元の型へ戻し、全data batchの成功後にmanifestを最後に書くことで、不完全なquery generationを有効化しない。

バックアップ内の`settings/deployment.visibility`は復元しない。復元先アプリの`VITE_DEPLOYMENT_VISIBILITY`を正として設定documentを上書きし、public環境のバックアップをprivate環境へ戻した際に意図せず公開されることを防ぐ。

保存データのリセットは、管理者がユーザーコードを入力して確定したときだけ実行する。削除対象はバックアップと同じ走査で列挙した`players/{userCode}`配下の全documentで、`settings/deployment`と`admins`は残す。manifestがあれば、まず検証済みバックアップをダウンロードしてから削除する。削除はmanifestを最初に消して読み込み側が途中の世代を参照しないようにし、残りを子から親の順に最大450件ずつのbatchで消し、player documentを最後に消す。途中で失敗した場合は再実行で残りを消す。その時点ではmanifestがなく完全なバックアップは作れないため、再実行ではバックアップを作らない。

記録を消さずに数え直す手段として、名前付きのシーズン区切りを複数持てる。区切りは管理者が名前と開始日時（日本時間、直近の試合一覧と同じ`2026/12/19 8:04`形式も受け付け、省略時は現在）を指定して追加・削除し、`players/{userCode}/settings/seasons`へ保存する。選んだシーズンは直近の試合、LP・MRの推移、戦績分析の全体に効き、既定は最新のシーズンとする。「全期間」に切り替えると区切りを無視する。同期、バックアップ、マージは常に全履歴を対象とする。LP・MRの同期時点の値は、選んだ期間が現在まで続く場合だけ表示する。プレイ傾向は、選んだシーズンの期間内に取得したプロフィール記録だけを使い、高勝率時の比較もそのシーズンの試合で計算する。過去のシーズンでは、その終了前に始まった同期から最大10件を読み、ランキング上位もその中で最新の同期のものを使う。プロフィールの値はBucklerが返す直近100戦の平均なので、シーズン開始直後の記録には前のシーズンの試合が含まれる。

UIは日本語と英語に対応する。初回はブラウザ言語から選択し、利用者の選択を`localStorage`へ保存する。翻訳は軽量な型付き辞書で管理し、両言語のキーと埋め込み変数が一致することをテストする。デザインはチャコールを基調に、ライムを状態・主要操作のアクセントとして使う。

## Confirmed decisions

### Hosting and persistence

- UI は GitHub Pages にホストする静的 SPA とする
- 永続化には Cloud Firestore を使用する
- Firebase Authentication で管理者を識別する
- 常時稼働する独自バックエンドは初期版に持たない
- 対象ユーザーコードの初期値は `1134991793`

### Acquisition

- Buckler のログイン済みブラウザ上でコレクターを実行する
- Next.js の JSON エンドポイントを使用し、HTML scraping は行わない
- build ID は固定せず `__NEXT_DATA__.buildId` から取得する
- ランク、カジュアル、ルーム、バトルハブを含む全対戦モードを保存する
- 総合履歴は全モード合算の直近100試合を返すものとして扱い、通常は総合履歴だけを取得する
- モード別endpointは通常の収集では使用しない
- Buckler Cookie、CAPCOM ID のパスワード、Firebase Admin 鍵は保存しない

### Storage

- raw レスポンスを完全保存する
- replay object の全フィールドを complete match に保存する
- 検索用の非正規化フィールドを併記する
- raw、matches、query chunks、manifests の各層を持つ
- raw は通常表示で取得しないが、公開可能な保存データとして扱う
- 集計は原則としてブラウザの JavaScript で行う

### Access

- `private`: 管理者だけが読み書き可能
- `public`: 誰でも読み取り可能、管理者だけが書き込み可能
- デプロイ所有者がモードを選択する
- 表示で隠された値がブラウザから確認できること自体は脅威として扱わない。Buckler に正規ログインできる利用者が公式から同じデータを取得できるという前提に立つ
- 書き込みと改ざん防止は別問題として、常に管理者へ限定する

## Observed Buckler response

提供されたサンプルで以下を確認した。

- `pageProps.replay_list` に replay が格納される
- `current_page` と `total_page` が存在する
- 1 ページに 10 replay が含まれる
- サンプルでは `total_page` が 10 で、総合履歴は直近 100 replay
- `replay_id` が存在する
- `uploaded_at` は Unix 秒として扱える
- `battle_version` が存在する
- 対象ユーザーは player 1 または player 2 のどちらにもなり得る
- player は `player.short_id` で識別できる
- LP、MR、ランク、キャラクター、入力タイプ、round results が含まれる
- `common.statusCode` で成功・認証エラーを確認できる
- 未認証リクエストでは 403 レスポンスとなる

## Opponent Act peak

ユーザー提供の`/api/profile/play/act/highest/master_rating_info`レスポンスと説明に基づき、`peak: false`で指定Actのキャラクター別最高MRを取得する。コレクターはプロフィールの`current_season_id`を取得し、相手ごとに同じActを一度だけ問い合わせる。0は未記録として扱い、取得日時、Act、最高MRとキャラクターを保存する。これは対戦時点ではなく取得時点の最高値であり、再取得時には最初に保存した値を維持する。profile APIの仕様、rate limit、過去Actの可用性は未検証で、取得失敗時も対戦ログの同期を継続する。

ユーザー提供のplayレスポンスでは`play.character_league_infos`のケンとジェイミーのLPが画面上の現在値と一致し、`league_point: -1`は画面上「--- LP」だった。同期時のプロフィール全体を生データとして保存し、キャラクター別の正のLP・MRを取得時点の値としてmanifestにも保存する。グラフの末尾に取得時点の点を加えるが、試合直後の確定値とはみなさず、フィルターがそのキャラクターの保存済み最新ランクマッチを含まない場合は表示しない。プロフィール取得失敗時は古い現在値を引き継がない。

## Master rating ranking leaders

観察：ログイン済みのBucklerで、`/ranking/master`のNext.js JSON（`character_filter=4&character_id=<tool_name>&platform=1&home_filter=1&home_category_id=0&home_id=0&page=1&season_type=1`）は`pageProps.master_rating_ranking`に`current_page`、`total_page`、`total_count`、`my_ranking_info`、`ranking_fighter_list`を返した。各要素には`order`、`rating`、`master_rating_ranking`と、`fighter_banner_info.personal_info.short_id`が含まれた。未ログインではこのデータを取得できなかった。上位プレイヤーの`/profile/<short_id>/play.json`も、自分のプロフィールと同じキーの`play.battle_stats`を返した。

推測・未検証：クエリの各パラメーター（`platform`、`home_filter`、`season_type`など）の意味は、ユーザーが提示したURLをそのまま使っており確認していない。`battle_stats`はキャラクター別ではなくプレイヤー単位の直近100戦だとユーザーは推定しており、その前提で扱う（未検証）。

コレクターは最新の試合（モードを問わない）で使用したキャラクターのランキング1ページ目を取得し、自分を除く`order`順の上位3人の`play.json`を取得する。上位の値は頻繁に変わらないため、manifestの`rankingLeaders`に記録した前回取得からキャラクターが変わった場合、または前回取得後の試合が100試合以上になった場合だけ取得する。Battlegraphは前回のキャラクター、取得時刻、取得後の保存済み試合数をBucklerを開くURL fragmentで渡し、コレクターは今回取得した試合のうち既知IDを除いた取得後の試合を加えて判定する。取得に失敗しても対戦ログの同期は継続し、前回の上位データを使い続ける。ランキングと上位3人のプロフィールは生レスポンスのまま同期スナップショットへ保存し、画面では`rankingLeaders`が指す同期の上位プロフィールの平均と、自分の最新値との差をプレイ傾向に表示する。上位プレイヤーのプロフィールは他のプレイヤーのデータであり、`public`構成では閲覧者も読み取れる。

## Act and game-version filters

Act 14は公式アカウントの告知に従い2026年11月1日16:00（日本時間）開始とした。Act 13以前の開始時刻12:00とは異なる。

観察：Bucklerプロフィールの`play.current_season_id`と`play.season_ids`はActの番号を返すが、開始日時は含まない。同期時に取得したプロフィールが報告する現在のAct番号と取得日時をmanifestの`currentAct`に保存し、同じ番号は最初の観測を維持する。開始日時を確認したActはマスターへ追加する。マスターにない番号が観測された場合は、直前のActの45日以上後で最初の2月・5月・8月・11月1日16:00を開始と推定し、観測日時より後にはしない。推定したActはフィルターに「開始日時は推定」と表示する。

BucklerのバトルログにはAct番号が含まれない。そのためActは`uploaded_at`と、`Asia/Tokyo`で定義したMaster League Act開始日時のマスターからクライアント側で導出する。日付だけではなく、各メンテナンス終了日時を境界にして、開始時刻以上・次のAct開始時刻未満をそのActとして扱う。期間外の試合はActフィルターの対象外にする。

`battle_version`はquery chunkにすでに含まれている。ゲームバージョンのフィルターは保存済みデータに2種類以上の値がある時だけ表示し、1種類だけの間は不要な選択肢を表示しない。どちらのフィルターも既存query chunkをブラウザで絞り込むため、通常表示のFirestore read数は増加しない。

## Items to validate during implementation

以下は未確認のため、推測を固定仕様にしない。

### Endpoints

- 総合、ランク、カジュアル、ルーム、バトルハブの正確な JSON endpoint path
- 各 endpoint の query parameters
- 総合履歴が常に全モード合算100試合であるか

### Battle semantics

- 未観測の `replay_battle_type` と全 `replay_battle_sub_type` の対応
- LP / MR が試合前と試合後のどちらを表すか
- placement、Master、Legend、特殊対戦でのフィールド差
- replay ID の安定性と一意性

未知の値は raw のまま保存し、正規化側では `unknown` と warning を生成する。

### Limits and reliability

- raw page の実際の UTF-8 サイズ
- Firestore document 分割の安全なサイズ
- Buckler のレート制限
- ページ取得中に新しい試合が追加された場合の重複・欠落
- セッション失効時のレスポンス
- build ID 変更時の動作
- Firestore batch write の分割単位

## Time policy

- 正本の時刻は Firestore Timestamp と Unix 秒で保持する
- 画面表示は `Asia/Tokyo`
- 日付フィルタと `playedDate` も `Asia/Tokyo` 基準
- 日付範囲は開始を含み、終了翌日の 00:00 未満とする

## Operational constraints

Bucklerの総合履歴上限を越えてから同期すると、その間のreplayを復元できない可能性がある。全対戦モードを漏れなく蓄積するには、合算で100試合を越える前に同期する必要がある。

初回同期は既知のreplayがないため総合履歴の全ページを取得する。2回目以降は保存済み履歴の新しい20 replay IDをURL fragmentでcollectorへ渡し、いずれかが現れたページを丸ごと保存して取得を終了する。境界IDが削除・変動して見つからない場合は従来どおり最終ページまで取得する。bundleには正常な早期終了理由と実際に発見したIDを記録し、parserがそのIDの存在を再検証する。

manifestへ最終同期日時を保存し、画面では7日経過で注意、14日経過で強い警告を表示する。既存manifestに同期日時がない場合は、時刻を含む同期IDから復元する。この警告は試合数を直接把握できないための安全側の目安であり、短期間に100試合以上プレイする場合はより頻繁に同期する。

### Long-term scale target

全期間集計の初期目標を10,000試合とする。合成データによる回帰テストでは、全期間集計と絞り込み、およびFirestore query chunk生成をそれぞれ2秒以内、manifestを含む初期読み込みを50 reads以内に制限する。2026-08-13の開発VMでは集計・絞り込み93ms、chunk生成171msだった。実端末やブラウザでの時間を保証する値ではないが、アルゴリズムの大幅な性能劣化をCIで検出する基準として使う。

初期版は管理者がBattlegraphのボタンを押して開始する同期とする。取得、検証、Firestore保存はChrome拡張とWebアプリが自動で継続する。GitHub ActionsにBuckler Cookieを保存する無人同期は行わない。

Buckler の JSON endpoint は公開 API として提供されているものではない。取得頻度を抑え、仕様変更やアクセス停止を通常の障害として扱えるようにする。

## 詳細分析の解釈

分析画面は、概況、推移（LP・MR、日別）、時間帯と連続プレイ、対戦相手（相手キャラクター一覧と相手の傾向）、ラウンドと決着、プレイ傾向の順に並べる。詳細分析は答える問いごとにカードを分ける。


日別のLP・MR増減は、ランクマッチで同じキャラクターの直前の試合からの差を後の試合の日に計上した推定値である。記録値が試合前か試合後かは未検証のため、1試合分ずれる可能性がある。連続プレイ中の試合順は、前の試合から30分以上空いたら新しいプレイとして数える推定であり、取り込み漏れがあると区切りがずれる。試合順ごとの件数は後半ほど少なく、区間に分けると区間ごとの差が偶然のばらつきに埋もれるため、1試合ごとの勝率を点（大きさは件数）で示し、前後3試合でならした線と、勝敗を目的変数にした最小二乗の傾き（10試合あたり、全体勝率の二項分散から求めた標準誤差つき）を表示する。傾きの絶対値が標準誤差の2倍未満なら傾向なしと表示する。相手の操作タイプは`battle_input_type`の0をクラシック、1をモダン、2をダイナミックとして表示する（既存の表示に合わせた対応で、2の意味は未検証）。連勝・連敗は引分と勝敗不明で途切れる。ユーザーの説明によると、ランクマッチは同じ相手と最大2戦（BO2、途中で抜けることはできる）で、セット中にキャラクターは変更できない。そのため同じ相手との連戦は、ランクマッチでは直前の試合が同じ相手の1戦目なら2戦目として時間に関係なく数え、2戦目の次は新しいセットとする。連戦の集計はランクマッチだけを対象にし、セット結果（2勝・1勝1敗・2敗・1戦で終了）の割合と、1戦目の勝敗別の2戦目の勝率も表示する。相手との実力差は、マスターリーグ外で双方にLPがあるランクマッチについて、相手LP−自分LPを±300・±1000で区切って集計する。LPの記録時点は未検証で、ランクの区切りとLPの対応は確認していないため、ランク名では区切らない。

Bucklerプロフィールの`character_win_rates_by_rival_character`は使用キャラクターごとに相手キャラクター別の`battle_count`と`win_count`を持つ。観察した時点では、あるキャラクターの相手別`battle_count`の合計が`character_win_rates`の同キャラクターの`battle_count`のちょうど2倍で、保存済みの試合数より少なかった。集計範囲と数え方が不明なため、画面には表示していない。


ドライブゲージ内訳の `gauge_rate_drive_guard` をドライブパリィ、`gauge_rate_drive_other` をダメージとして表示する対応はフィールド名と表示項目からの推定であり、同一時点のBuckler表示との照合が必要。高勝率時の比較は直近10回の保存済みプロフィールのうち、取得時点以前の保存済み対戦が100件以上あるものを対象にし、それぞれの直近100件の勝率で選ぶ。Bucklerの集計対象や履歴欠落により、表示した戦績と公式の100戦平均が完全に一致するとは限らない。

ラウンド情報が双方に揃い、既知のコードだけを含む試合を分析する。MR帯と差は履歴上の正のMRに限定し、試合前後の時点は未検証とする。連戦は同じ相手・モードで前試合から10分以内という推定であり、欠落やキャラクター変更を考慮しない。曜日・時間帯は日本時間の1時間単位で、表は月曜始まり、各曜日の行は6時から翌朝5時59分までとし、0〜5時台は前日の曜日の行に入れる。時間別の勝率は暦どおりの時刻で集計する。勝率と試合数を併記し、勝敗が判明した試合が5件未満のセルを薄く表示する。プロフィール傾向は画面表示時に直近10同期から最大10件の保存済みprofile_playを読み、過去100戦平均のスナップショットを比較する。サンプルの重なりにより差を期間内の実績とみなさない。

## Repository publication policy

将来リポジトリを public にしても、以下はコミットしない。

- Buckler Cookie
- Firebase サービスアカウント秘密鍵
- 実際の raw battle log
- 個人用エクスポート
- ローカルの認証セッション

リポジトリには `.env.example`、Firestore Rules、indexes、セットアップ手順を含め、clone した利用者が自身の Firebase プロジェクトとユーザーコードを設定できるようにする。

## 2026-12-19 相手MRの取得範囲

本人提供のAct 13の通信と画面で、キンバリーの最高1532がmaster_rating_info、直近1514がleagueinfoに一致した。どちらもtargetSeasonId 13、peak false。後者のPOST先は /6/buckler/api/profile/play/act/leagueinfo。peak trueの意味、直近と終了時確定値の同一性、他人や古いActの対応範囲は未検証。is_played が true でもMRが0の例がある。未参加判定や終了時MRへの転記は行わない。最新の通常同期が観測したActに従い、取得種別ごとにキャッシュする。

### 最高MRの対象はAct 11以降

[2025年12月16日の更新内容の転載](https://www.perfectly-nintendo.com/street-fighter-6-switch-2-all-the-updates/) に従い、Act 1〜10の最高MRは機能導入前として補完・最高値集計から除外する。旧バックアップと保存済み応答の読み取りは維持する。直近MRは全Actから独立して集計する。実機で相手1人についてAct 1〜14の28要求が再試行込みで成功し、Act 4〜7では直近のみ正の値があった。Act 14時点の新規補完は直近14件と最高4件。1回の上限28件は複数人に共通。
