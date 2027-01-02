# 社内ポータル(internal-web-system) 運用ガイド (Claude Code向け)

このファイルはこのリポジトリを開いたClaude Codeに自動で読み込まれます。人間向けの引継ぎ書・未完成部分の一覧は[HANDOVER.md](HANDOVER.md)。セルフカフェのパートナー向けポータル+バックエンド(棚卸・出勤・発注・在庫差異検知等)一式です。

## 0. 全体アーキテクチャ

```
index.html / admin-guide.html / guide.html 等
  → GitHub Pages(https://selfcafe.github.io/internal-web-system/、mainブランチのルートを直接配信)
  → 通常のgit push origin mainだけで数秒後に自動反映(ビルド不要)

gas_backend.gs
  → Google Apps Script(スクリプト名「社内ポータルスクリプト」)
  → デプロイは2通り:
     ① GitHub Actions(推奨・cloud) — gh workflow run deploy-gas.yml
     ② 手動clasp(緊急時のフォールバック) — 下記2章参照

scripts/*.py (import_stera_daily_sales.py / poll_stera_realtime_sales.py / watchdog_portal_health.py等)
  → 以前はWindowsタスクスケジューラで80000785 PC(前任者PC。現オーナーの作業PCで、後任者から見た呼び名)上で実行していた。
    2026-10-12に全タスクを無効化し、PCに依存する処理は無い(ステラ取込みは7.4、死活監視は1章「権限の固定」)
  → .github/workflows/stera-daily-import.yml(self-hosted runner、手動再実行用に残置。80000785のrunnerも2026-10-12に停止)
```

**⚠️`gas_backend.gs`はSHEET_ID等の実IDを空文字プレースホルダーのまま維持するルール(公開リポジトリのため)。実IDはGitHub Secretsにのみ存在する。**

## 1. デプロイ方法(このPCでなくても実行可能)

**通常はこれだけでよい**(2026-09-12構築、動作確認済み):
```
gh workflow run deploy-gas.yml --repo selfcafe/internal-web-system --ref main
```
`.github/workflows/deploy-gas.yml`(手動実行のみ、`runs-on: ubuntu-latest`)が、GitHub Secretsに登録済みの認証情報・実IDを使って`clasp push`→`clasp deploy`→疎通確認まで自動で行う。**ブラウザ操作を伴わないGoogle公式APIへの呼び出しのみのため、完全クラウドの`ubuntu-latest`で問題なく動く**(後述のstera/kaihipayのブラウザ自動化とは性質が違う)。

必要なGitHub Secrets(`selfcafe/internal-web-system`):
| Secret名 | 用途 |
|---|---|
| `CLASP_CREDENTIALS` | `selfcafe001@gmail.com`のclasp OAuth認証情報(`{client_id,client_secret,refresh_token,access_token,token_type,expiry_date}`) |
| `CLASP_SCRIPT_ID` | Apps ScriptプロジェクトID |
| `CLASP_DEPLOYMENT_ID` | 本番Web AppデプロイID(index.html等が指す`GAS_URL`と同じもの) |
| `SHEET_ID` | メインの社内ポータルデータ(orders/settings/checksheet/attendance等) |
| `INVENTORY_SHEET_ID` | 棚卸集計スプレッドシート(`inventory_log`・店舗タブ・全店舗棚卸集計を持つ、8章「棚卸表」参照)。年次切り替え自動化については5章参照 |
| `BUGREPORT_SHEET_ID` | バグ報告専用スプレッドシート(6章) |
| `DELIVERY_HISTORY_SHEET_ID` | 発注「納品済み」履歴専用スプレッドシート |
| `GAS_URL`/`STERA_EMAIL`/`STERA_PASSWORD` | `stera-daily-import.yml`(self-hosted)用、80000785 PC上のPython実行に必要 |
| `ADMIN_APP_PRIVATE_KEY` | 組織のGitHub App `selfcafe-rollover`の秘密鍵。5章の年次切り替え専用(Variable `ADMIN_APP_ID`と組で使う) |
| `SECRETS_ADMIN_TOKEN` | 旧方式の個人トークン(2026-12-31から未使用・予備)。2027-01-01の切り替え成功を確認したら削除してよい |

必要なGitHub Actions Variables:
| Variable名 | 用途 |
|---|---|
| `INVENTORY_SHEET_ID_ARCHIVE_JSON` | 年→旧`INVENTORY_SHEET_ID`のマップ(JSON)。Secretsと違い読み出し可能なので5章の自動更新に使う |

### 権限(oauthScopes)の固定(2026-10-12)
Web Appは`executeAs: USER_DEPLOYING`なので、本番の権限が1つでも増えると、selfcafeが再認可するまでポータル全体が「承認が必要です」で止まる。再認可はブラウザでの同意操作が必要でクラウドから自動化できないため、増やさない仕組みにしている(PCの監視`InternalPortalHealthWatchdog`はこれに置き換えて廃止)。
- `appsscript.json`の`oauthScopes`に7つを固定(本番の概要ページの一覧と同じ)。自動検出に任せないので、コードで新しいGoogleサービスを使っても権限は増えず、その処理だけが権限エラーになる。
- `deploy-gas.yml`は`clasp pull`で本番のappsscript.jsonを取り、権限が増えるならpush前に失敗する(2026-10-12、増やすテストで止まることを確認済み)。疎通確認は応答がJSONかまで見る(承認切れでもHTTP 200のHTMLが返るため)。
- どうしても権限を足すとき: `oauthScopes`に追記→`gh workflow run deploy-gas.yml --ref main -f allow_scope_change=true`→**直後に**再認可: `selfcafe001@gmail.com`でApps Scriptエディタ(「社内ポータルスクリプト」)を開き、関数`getSettings`を選んで実行→「権限を確認」→「このアプリはGoogleで確認されていません」で**2つ目**の「詳細」→「安全ではないページに移動」→「すべて選択」(初期状態は未選択)→「続行」。ユーザーがその場にいる時だけ行う。
- `selfcafe001`のパスワード変更・アクセス取り消しの後も同じ再認可が要る。

**index.html側だけの変更は`clasp`不要。** `git push origin main`だけでGitHub Pagesが自動再ビルドする。`gas_backend.gs`を変更した場合のみ上記デプロイが必要。

### 手動clasp(緊急時のフォールバック)
```
clasp push -f --user default   # gas-clasp的な作業フォルダで、実IDに置換済みのgas_backend.jsを配置してから
clasp deploy -i <CLASP_DEPLOYMENT_ID> --user default
```
**このPCの`~/.clasprc.json`には`tokens.default`(`selfcafe001@gmail.com`)と`tokens.wdp`(`wood.designpark2018@gmail.com`、WDP用)の2つが入っている(2026-12-24に`clasp show-authorized-user --user …`で確認)。selfcafeのデプロイは`--user default`。** clasp v3.3.0系で作成した認証情報のため、他のPC/CI環境でも**同じv3.3.0系**のclaspを使わないと`.clasprc.json`形式の非互換で`Error retrieving access token`エラーになる(2026-09-12に実際に発生・解決済み)。

## 2. 権限引き継ぎチェックリスト

このリポジトリは`selfcafe`組織所有のため、GitHubの所有権移転(Transfer)自体は不要。

**一部だけ渡す場合(Outside Collaborator)**:
```
gh repo add-collaborator selfcafe/internal-web-system <相手のGitHubユーザー名> --permission write
```
GitHub Secretsの値自体は招待した相手からは見えない(上書きのみ可能)。GitHub Actions経由のデプロイ(1章)はSecretsが既に登録済みなので、相手が`selfcafe001@gmail.com`のGoogleアカウントを知らなくてもリポジトリ権限だけで実行できてしまう。

**完全に手放す場合**、GitHub権限を外すだけでは不十分。以下も洗い出しが必要:
1. `selfcafe001@gmail.com`自体のログイン情報(パスワード・2段階認証)——Apps Scriptプロジェクト・各スプレッドシートの実質的な所有者
2. `SHEET_ID`/`INVENTORY_SHEET_ID`/`DELIVERY_HISTORY_SHEET_ID`が指す各Googleスプレッドシートの共有設定(誰が編集者になっているか個別確認)
3. 画像保存用Driveフォルダ(`IMAGE_FOLDER_ID`、`gas_backend.gs`内で確認可能)
4. **80000785 PC自体へのアクセス**(遠隔での状態確認手段は無い、8章「外部PC・Bot・clasp」参照)——2026-10-12に全タスクを無効化済みで、日常運用には不要。ステラ取込みを再開する場合だけ関係する。GitHub権限とは完全に別系統
5. LINE WORKS Bot(在庫差異検知Bot「佐藤テスト」等)の管理者アカウント
6. **GitHub App `selfcafe-rollover`(5章)** — 組織の所有なので担当者が代わっても使える。前任者が鍵ファイル(`.pem`)を持っている可能性がある場合は、Credentials → Key pairsで作り直して古い鍵を削除し、Secret `ADMIN_APP_PRIVATE_KEY`を差し替える。旧Secret `SECRETS_ADMIN_TOKEN`が残っていれば削除する

**完全に手放した場合、`CLASP_CREDENTIALS`は無効化しておくこと**(`selfcafe001@gmail.com`のGoogleアカウント設定→セキュリティ→サードパーティアクセスからclaspのOAuth権限を取り消せる)。取り消さない限り、GitHub Secretsを知っている人は誰でも(あなたが権限を外された後も)デプロイを実行できてしまう。

## 3. 重大な過去の事故・教訓(抜粋、機能別の詳細は8章)

このリポジトリ自体には載っていないが、繰り返し起きた/起きうる事故のパターンを最低限記録しておく:

- **列ズレ事故が複数回発生している。** シートに新規列を追加する際は必ず末尾に追加し、既存列の並びを変えない(`migrateXxxColumns`系の一発移行関数のパターンを踏襲)。ヘッダーの日本語表示テキストではなく、コード側の宣言順(`XXX_COLS`配列)を正として読み書きする設計を維持すること。
- **日付・年月文字列("2026-07"等)はSheetsが自動的に日付型セルへ変換してしまう。** 書き込み時は`setNumberFormat('@')`でプレーンテキスト固定、読み込み時はDate型を検出してスプレッドシート自身のタイムゾーンで文字列に戻す(`_sheetTz()`/`_invSheetTz()`パターン)。**Apps Scriptの実行タイムゾーンと対象スプレッドシートのタイムゾーンが一致している前提のコードが多い**(両方Asia/Tokyoである前提)。
- **複数端末・複数リクエストからの同時書き込みは「全削除→丸ごと書き直し」ではなくマージ方式にする。** 棚卸表で実際に複数端末の入力が互いを上書きする事故が起きた(2026-07-31、`saveInventorySnapshot`をマージ方式に修正。8章「棚卸表」参照)。
- **棚卸集計スプレッドシート(`INVENTORY_SHEET_ID`)は1年ごとに新ファイルへ切り替える設計になっている**(2026-09-12実装、5章参照。旧年のIDは`INVENTORY_SHEET_ID_ARCHIVE`で引く)。年をまたぐ日付・期間の参照は`_inventorySheetIdForPeriod_`/`_steraSheetIdsForRange_`を通すこと。新機能を追加する際は`scripts/test_year_boundary_sim.js`で年またぎ・新規店舗のシナリオを演算確認してから本番反映する。
- **clasp本番デプロイ前は必ず`clasp clone`(またはGitHub Actionsのdeploy-gas.yml実行ログ)で本番の現在のコードとリポジトリの差分を確認する習慣をつけること。** 過去に「コミットしたのに本番デプロイし忘れる」積み残しが複数回発生している。

## 4. 関連リポジトリ

- `selfcafe/kaihipay-downloader` — 会費ペイ/e-MOSS自動化。LINE WORKS承認ゲート(`kaihipayRequestApproval`/`kaihipayCheckApproval`)は当初このリポジトリに実装したが、2026-08-10に別GASプロジェクト`kaihipay-gbp-approval-bot`へ移設済みで、**このリポジトリには無い**(社内ポータルのexec URLへ送ると`Unknown action`になる)。`scripts/watchdog_portal_health.py`の認可切れ通知だけがこの承認Bot経由で送られる。
- `selfcafe/GBP-Post` / `GBP-Post-previews` — Googleビジネスプロフィール自動投稿(このリポジトリとは独立、承認ゲートも別実体)

## 5. 棚卸集計スプレッドシートの年次切り替え自動化(2026-09-12実装)

3章の「1年ごとに新ファイルへ切り替える」運用を、1コマンドで完結させる仕組み。

**⚠️実行タイミングは「毎年1/1深夜(JST)、できるだけ日付が変わってすぐ」固定——月内のどこでも良いわけではない。** 理由: 在庫差異検知のチェックポイント・当日速報売上(`stera_realtime_today`)は「今日」を基準に常に現行ファイルへ書き込む設計のままのため(これ自体は意図的——影響範囲が狭く「参考値」扱いの機能なので、切り替えタイミングを厳密にする方が実装を複雑にするより合理的と判断し、書き込み側の年またぎ対応はここだけ見送った)、切り替えが年境界から大きくズレると、その前後数日分のデータが迷子になるリスクがある。棚卸本体(`saveInventorySnapshot`等)は既にperiodLabel基準で書き込み先を解決するため、このタイミング制約を受けない。

**実行方法**:
```
gh workflow run rollover-inventory-year.yml --repo selfcafe/internal-web-system --ref main -f year=2027 -f dry_run=false
```
`dry_run=true`(既定)では新規スプレッドシート作成のみ行い、本番への影響は一切無い。`year`省略時は実行時点の翌年(JST基準)。

**中身(`.github/workflows/rollover-inventory-year.yml`)**:
1. `provisionNewInventorySheet`(GAS、新規アクション)で新しい年のスプレッドシートを作成
2. `INVENTORY_SHEET_ID_ARCHIVE_JSON`(GitHub Actions Variable)に「旧年: 旧`INVENTORY_SHEET_ID`」を追記——GitHub Secretsは書き込み専用(読み出し不可)なので、複数年にわたって蓄積するアーカイブだけはVariableで管理している
3. `INVENTORY_SHEET_ID`(Secret)を新しいスプレッドシートIDへ上書き
4. `deploy-gas.yml`を起動し、完了(`getSettings`疎通確認まで)を待つ

**年次切り替えの鍵(2026-12-31変更)**: 個人トークンをやめ、組織所有のGitHub App `selfcafe-rollover`(App ID 6481819、internal-web-systemのみにインストール、Actions/Secrets/VariablesがRead and write)の短時間トークンを使う。登録先はVariable `ADMIN_APP_ID`とSecret `ADMIN_APP_PRIVATE_KEY`。秘密鍵に期限は無く、作り直しは組織のSettings → Developer settings → GitHub Apps → selfcafe-rollover → Credentials → Key pairs。確認はActions →「check admin app」→ Run workflow(本番の値は変えない)。以下の`SECRETS_ADMIN_TOKEN`の説明は旧方式で、このSecretは戻す場合の予備として残している(2027-01-01の切り替え成功を確認後に削除してよい)。

**担当者交代時の依存関係(2026-12-31ユーザー確認)**: 自動起動ルーティンのClaudeアカウントと、デプロイに使うGoogle認証の持ち主はどちらもセルフカフェ。`selfcafe`組織の管理者は前任者以外にもいる。

**`SECRETS_ADMIN_TOKEN`について**: 上記2・3はGitHub Secrets/Variablesの書き換えを伴うが、既定の`GITHUB_TOKEN`にはこの権限が無いため、`gh` CLI操作用のPAT(`repo`+`workflow`スコープ、`Created-by-Luna`アカウントのもの)を新規Secretとして保存し使っている。**これは`CLASP_CREDENTIALS`より強い権限(リポジトリ全体のSecrets/Variables操作権)を持つため、取り扱いに注意すること。**

**鍵の実体と確認方法(2026-12-31)**: 登録日時は2026-09-12 18:36:51(JST)。上の「PAT」の実体は`gh` CLIログインのOAuthトークンで、固定の有効期限は無く、「Personal access tokens」の一覧には出ない(Settings → Applications → Authorized OAuth Apps の「GitHub CLI」。ここでRevokeすると使えなくなる)。今も使えるかは、どのPCからでもブラウザで Actions →「check secrets admin token」→ Run workflow で確認できる(本番のSecret/Variableは変更しない)。

**動作確認(2026-09-12)**: 各要素を個別に実機検証済み——
- `provisionNewInventorySheet`を実際に本番へ2回叩き、スプレッドシートの新規作成・既存流用(重複防止)の両方を確認
- `rollover-inventory-year.yml`を`dry_run=true`で実行し、新規作成だけが行われ以降のステップが正しくスキップされることを確認
- `dry_run=false`の危険な経路(Secrets/Variables更新)は、本番の`INVENTORY_SHEET_ID`/`INVENTORY_SHEET_ID_ARCHIVE_JSON`ではなく**決め打ちのデコイ名(`TEST_ROLLOVER_*`)を使った専用の使い捨てワークフロー**で実行し、正しく更新されることを確認してから削除した(本番の値には一度も触れていない)
- 上記テストで作成した実スプレッドシート(「棚卸集計_TESTPLAY9999」「棚卸集計_TESTYEAR9999」)はDrive上に残っている——削除権限がこのセッションに無かったため、不要なら手動で削除すること

**自動実行トリガー登録済み(2026-09-12)**: 毎年1/1 00:15(JST)に自動発火するClaude Codeの`/schedule`ルーティン(cloud routine)を登録済み。routine: https://claude.ai/code/routines/trig_01BPsb39P38g8n7PYoRMbZVk (次回発火: 2027-01-01 00:15 JST)。

- 発火するとクラウドエージェントが`TZ=Asia/Tokyo date +%Y`でJST基準の年を取得し(発火時点で既にJSTは新年に入っているため、そのままの年を使う。`+1`しない・省略もしない)、GitHub MCPツール(`actions_run_trigger`、method: run_workflow)で`rollover-inventory-year.yml`を`year=<その年>, dry_run=false`で起動、完了まで監視して結果を報告する。失敗時は自動リトライせず報告のみ(本番Secrets操作のため)。
- 事前にトリガー機構自体を`year=9999, dry_run=true`のデコイ値で実機テスト済み(2026-09-12、Run ID `34698834540`、success)——クラウド環境からのGitHub認証・workflow_dispatch起動が問題なく動くことを確認済み。
- ルーティンの一覧・削除は https://claude.ai/code/routines から(API側に削除機能は無い)。プロンプト内容の変更は`/schedule`スキルの update アクションで行う。

## 6. バグ報告機能・LINE WORKS Bot連携(2026-09-25更新)

バグ報告/修正依頼機能は、専用スプレッドシート(`BUGREPORT_SHEET_ID`、`bug_reports`/`bug_report_comments`タブ)にデータを持つ。メインDB(`SHEET_ID`)とは分離済み(2026-09、リスク低減のため意図的に別ファイル化)。`status`列の格納値は2026-09-19に`open`/`doing`/`done`から**日本語ラベル(未対応/対応中/完了)そのもの**へ統一し、Sheets側にもプルダウン(データ入力規則)を設定した(`seedBugReportSheetGuide_`が「使い方」タブの整備・プルダウン設定・旧値移行を一括で行う、`?action=seedBugReportSheetGuide`で再実行可能・何度実行しても安全)。

**投稿経路は2つ**:
1. ポータル(パートナー/管理者/社員)からの投稿 — 画像添付対応済み(lost_itemsと同じDrive保存の仕組みを再利用)
2. LINE WORKS Bot「バグ報告（社内ポータル）」(Bot ID 13130517)への1:1メッセージ — テキスト・画像とも受信対応済み(`handleLineWorksBugReport_`/`handleLineWorksBugReportImage_`)。認証情報は在庫差異Botとは別のScript Propertiesキー(`LW_CLIENT_ID_BUGREPORT`等)で独立管理。テキストと画像は別イベントで届くため、CacheServiceで3分間(画像が届くたびに延長)「直前の投稿」を紐付けて同じ報告にまとめる。

**Bot振り分け(2026-09-24実機確認済み)**: LINE WORKSのコールバックペイロードにはbotIdが含まれない(type/source{userId,domainId}/issuedTime/contentのみ)。そのためバグ報告BotのCallback URLには`?bot=bugreport`を付けて在庫差異Botと区別している(`_routeLineWorksCallback_`)。パラメータ無し=在庫差異Bot。画像添付取得も実機で動作確認済み。

**運用方針(2026-09-25確定、ユーザーと合意)**: 管理の中心はLINE WORKS。パートナーへの連絡はポータル経由(パートナーはLINE WORKSを使わない)。どこから操作しても同じ記録・通知になるよう、返信は`addBugReportComment`、ステータス変更は`updateBugReportStatus`に集約し、通知もこの2関数が`_notify`に積む。

| 操作 | LINE WORKS(管理者) | シート | 管理者ポータル |
|---|---|---|---|
| 返信 | `No.5 本文` | bug_reportsの`reply_input`列に書く(自動で空欄に戻る) | スレッドの返信欄 |
| ステータス変更 | `No.5 完了`(本文がステータス名だけ) | status列のプルダウン | ステータスボタン |

- **Claude Codeセッションからも操作できる**(2026-10-04追加): `python scripts/bugreport.py list`(未対応・対応中の一覧、`--all`で完了も)/ `show 4` / `reply 4 "本文"` / `status 4 完了`。管理者ポータルと同じ`addBugReportComment`/`updateBugReportStatus`を呼ぶので、履歴・報告者への通知も同じになる。返信・ステータス変更は報告者に届くので、セッションから実行する前に内容をユーザーに確認すること。
- 報告番号は「No.」必須(`5 本文`のような素の数字は新規報告扱い。数字始まりの報告の誤認を防ぐため)。全角(`Ｎｏ．５`)・括弧付き(`(No.5)`)も可。
- 管理者以外が`No.5 本文`と送ると、その報告への**追記**として記録し管理者全員へ通知(`handleLineWorksBugReportFollowUp_`)。パートナーがポータルのスレッドに書いた場合も同様に管理者全員へ通知。
- 管理者の返信・ステータス変更 → LINE WORKS経由の報告なら報告者本人へLINE WORKSで転送。ポータル経由の報告はスレッドに記録され、パートナー側の一覧に「返信あり」バッジ(端末ごとのlocalStorageで既読管理、`_bugReportHasUnread`)。
- **管理者の判定は`_isBugReportAdmin_`に集約**。バグ報告スプレッドシートの「管理者」タブ(`name`/`lineworks_user_id`/`memo`)が正で、行の追加・削除で即反映(デプロイ不要)。1人も登録が無い場合のみ`LW_USER_ID_BUGREPORT`を管理者とみなす。新規報告・追記の通知は管理者全員に送る。
- シート操作は`onBugReportSheetEdit`(インストール型onEditトリガー、`?action=setupBugReportSheetTrigger`で登録・重複登録しない)が処理する。人の手による編集でしか発火しないので、スクリプトの書き込みと二重処理にならない。
- 9/24以前の報告には`no`が無いため番号指定できない(ユーザー判断で対応不要)。
- **列の並び(2026-09-25変更)**: 人がシートを見て報告を特定できるよう、`bug_reports`の`no`と`bug_report_comments`の`report_no`をA列へ移動済み(`_moveColumnToFront_`、seedBugReportSheetGuideで実行)。この2枚は例外的に**3章の「宣言順を正とする」ルールを適用せず、書き込みは全て`_appendRowByHeaders_`(ヘッダー名で列を引く)**にしてあるので、列を動かしてもズレない。この2枚に位置指定の`appendRow([...])`を新たに書かないこと。

**実機テスト状況(2026-09-25時点)**:
- ✅ 確認済み: LINE WORKSからの新規報告(No.3)、管理者の`No.3 本文`による返信、ステータス変更(9:20〜9:23のデータで記録を確認)
- ⏸ 未実施(ユーザー判断で「テストは今度」): ①シートの`reply_input`記入・status列プルダウン変更(onEditトリガー) ②管理者以外からの`No.n 本文`追記 ③パートナーポータルの「返信あり」バッジ
- ②のテスト方法: 別アカウント不要。「管理者」タブの自分の行の`lineworks_user_id`を一時的に`test`等へ書き換えてから送り、終わったら戻す(行を消すだけだとタブが空になり、`LW_USER_ID_BUGREPORT`=本人が管理者に戻るので不可)
- 管理者判定を「文章の内容」で行う方式もユーザーと検討したが、誰でも`完了 No.3`等でステータスを変えられてしまう(特にグループトーク化後)ため、**管理者方式(ユーザーID)のまま維持と確定**
- テスト用投稿(No.2「(No.1)返信テスト」、No.3「テスト送信」)が残っている。テスト完了後に管理者ポータルから削除してよい

### 6.1 バグ報告の自動調査(2026-10-18〜)
- **流れ**: 新しい報告(ポータル・LINE WORKSとも`submitBugReport`)→ `_dispatchNotifies_`の`bugReportNew`(`isNew`付きのときだけ)→ `dispatchBugTriage_`が GitHub に`repository_dispatch`(`bug-report`、`client_payload.no`)を送る → `.github/workflows/bug-report-triage.yml` が①未対応なら「受け付けました。内容を確認して調査しています」と返信して対応中にする(ユーザー了承済み)②Claude(claude-code-action、指示は`.github/bug-triage-prompt.md`)が調査して`triage-report.md`を書く③コードを直していれば`bugfix/report-N`ブランチに置く(本番には出さない)④結果を`notifyOwnerBugTriage`で**塩川さん(塩川用Bot)だけ**に送る。
- **承認後の作業は人が行う**: 本番の設定の書き換え・デプロイ・最終返信・完了への変更は、塩川さんの承認を受けてから Claude Code のセッション(または管理画面)で行う。自動ではしない。
- **本番データは読むだけ**: Claude は`scripts/portal_read.py`(読み取り用の GET action だけを呼ぶ。パスワード類・口座情報・単価・担当者のパスワードを出力から消す)しか使えない(`--allowedTools`で Bash をこれだけに絞っている)。リポジトリが公開で Actions のログも公開なので、報告の中身や本番データをログに出さない。
- **必要な設定**: GitHub Secrets `ANTHROPIC_API_KEY`(調査に使う。1件ごとに利用料がかかる)・`PORTAL_SCRIPT_KEY`(既存)。GAS のスクリプト プロパティ `GITHUB_DISPATCH_TOKEN`(selfcafe/internal-web-system の Contents: Read and write を持つ fine-grained トークン)。どちらかが無いと自動調査は動かないが、報告の受け付け・通知は今まで通り。
- **手で再実行**: `gh workflow run bug-report-triage.yml --repo selfcafe/internal-web-system -f report_no=8`(すでに対応中・完了なら受け付けの返信は送らない)。`-f dry_run=true`で調査だけ(返信・ステータス変更・ブランチ・塩川さんへの送信なし)。
- **実行場所はクラウド(ubuntu-latest)のまま**: 2026-12-08に本部PC(Windows)へ移そうとしたが、claude-code-action が Claude Code を入れる手順が「Windows is not supported」で止まるため戻した。

**将来構想(未実装)**: 完成後、Botを「バグ報告」グループトーク(報告者と管理者が同じグループ)へ移す予定。その場合も管理者判定はユーザーID方式(`_isBugReportAdmin_`)のまま使える。未確認事項: グループ内の全メッセージがBotに届くか、コールバックにchannelIdがどう入るか、グループ宛ての送信API。グループでは全発言が報告として登録される点(お礼等)の扱いも要検討。

**過去の事故**: 2026-09-15、このBotのコードだけgit未コミットのままclaspで直接本番投入していたため、翌々日のGitHub Actions経由デプロイ(gas_backend.gsの内容でclasp push)で本番から消えた。以後、この種のBotコードは必ず`gas_backend.gs`にコミットしてからデプロイすること(`createBugReportBotJWT_`直上のコメント参照)。

## 7. 保留中・未着手の作業(2026-10-01時点)

別のPC・別セッションから続きをやる場合はここから。着手・完了したらこの節を更新すること。

### 7.1 【対応済み 2026-10-05】店舗の端末には自店舗分+共通部分の設定だけを渡す

- パートナー画面・ログイン画面は`getStoreSettings&storeId=...`(GAS)を読む。`STORE_SCOPED_SETTING_KEYS`(`store_product_cfg`・`store_checksheet_cfg`、gas_backend.gsとindex.htmlの両方にある。増減するときは両方揃える)だけ指定店舗の分に絞り、他のキーは`getSettings`と同じ。約133KB→約40KBで、CacheService(1件100KB上限)にも載る。
- 読む範囲: 管理者ログイン中=全店舗分(`getSettings`)、店舗ログイン中=その店舗、未ログイン=この端末で前回ログインした店舗(`last_login_store`)。ログイン時に範囲が違えば読み直してから画面を開く(`ensureSettingsScope`)。
- 端末のlocalStorageに今どの範囲が入っているかは`settings_scope`(`'all'`/`'store:<id>'`、無ければ従来の全店舗分扱い)。
- 安全策: 全店舗分が無い端末では①管理画面を開かない(`showPage`・`submitSiteLogin`)②上の2キーを`_gasSaveSetting`で丸ごと保存しない(他店舗分が消えるため。店舗ごとの変更は`_gasMergeSetting`)③読み込み失敗時に端末の前回分が別店舗の分ならチェックシートを出さない。
- 応答速度(GAS側の処理時間)は全店舗分と大差なく約2.4秒。減ったのは転送量で、通信の弱い端末ほど効く。
- ~~全店舗のパスワード・管理者PINが全端末に届き開発者ツールで見られる点は、ユーザー判断で対策不要~~ → 2026-10-17にユーザー判断で取り消し、ログインの確認を作り直した(8章「ログインの確認(通行証)」)。

### 7.2 【対応済み・参考】設定の読み込み失敗時のチェック項目欠落(バグ報告No.4、commit `b9cbfcb`)

9/30深夜に大塚駅南口の端末で`getSettings`が失敗し、管理画面で追加したチェック項目が読めずコード内蔵の初期リスト(清掃5項目)で表示された。同時に「サーバーに無いキーを端末から補完する」処理が全キー分走り、端末の設定をサーバーへ書き戻していた(ユーザー確認で実害なし)。現在は、失敗時は2回取り直し、それでも駄目なら端末に残っている前回分で表示して警告バナーを出し、書き戻しはしない。前回分も無い端末ではチェックシートを出さない。失敗した根本原因(通信かGAS側か)は不明。

### 7.3 【いったん停止中】水の「売上超過」通知・チェックシートの「残り在庫」表示(commit `d22f44e`)

- 「売上超過」(ステラ実売上>補充数)の通知は削除済み。入力が補充数だけで、補充は在庫が減った時だけ行う運用のため、補充0の日に売れるだけで必ず誤報になっていた。
- **盗難疑い方向(補充>売上)の通知も2026-10-05に停止**(commit `87c8357`)。現地の状況と突き合わせて判定の正しさを実証できておらず、千種で「補充24個／ステラ実売上0個」の通知が出ていた。`WATER_STOCK_MISMATCH_NOTIFY_ENABLED = false`で送信だけ止め、計算・チェックポイント更新は継続(再開時にcarryOverが途切れないように)。再開はユーザーが判断する。
- チェックシートの「ステラ商品(参考在庫・入力不要)」(理論在庫)も2026-10-28から非表示(`CHECKSHEET_SHOW_STERA_ESTIMATE`)。ステラ取込みの停止(7.4)で数字が古いまま残り、現場から質問が出たため。取込みを再開したら`true`に戻す。
- 「残り在庫：N個」表示は全商品で非表示。ロジックは残してあり、`index.html`の`CHECKSHEET_SHOW_REMAINING_STOCK`を`true`に戻せば復活する。
- 棚卸表が本格始動したら「前回在庫+補充−売上≠現在在庫」の形で両方取り入れ直す予定(ユーザーが判断する。それまで勝手に再開しない)。

### 7.4 【対応済み 2026-10-06/10-12】ステラ取込みの停止

**2026-10-12、オーナー判断で毎朝の確定取込み`SteraDailySalesImport`も80000785で無効化した。ステラへの自動アクセスは全て停止している。** 店舗タブのステラ関連列(ステラ売上・原価率(ステラ実売上ベース)・数量突き合わせ)と`runMonthlyStockCheckBackstop`の突き合わせは、10/12以降の分が更新されない(オーナー了承済み)。不完全な数字が正しく見えないよう、`gas_backend.gs`の`STERA_IMPORT_STOPPED_AFTER = '2026-10-11'`より後の日を含む月は、`buildStockCheckMonthly`/`buildSalesCategoryCostRatio`がステラ関連列に「ステラ取込み停止中」と書き、LINE WORKSの在庫照会にも注記を付ける(9月以前の月は従来どおり)。戻すときは`Enable-ScheduledTask -TaskName SteraDailySalesImport`(80000785上)、定数を`''`にしてデプロイ、該当月を再実行。以下は10/6の当日速報停止の記録。

ステラへのアクセスを1日1回(毎朝の`SteraDailySalesImport`)だけにする、とオーナーが決定。定期ポーリングは盗難検知用だったが今は不要。80000785 PCのrunner(pc-remote-ops)が登録ごと消えていて遠隔で実行できないため、オーナーが80000785を操作するときに実行する。

**80000785 PCのClaude Codeで、メッセージが「ステラ」の一言だけだったら、聞き返さず次を実行する**(オーナーの決定済み操作なので、実行前の確認は不要):
1. `git pull`(このリポジトリ)
2. `powershell -ExecutionPolicy Bypass -File scripts\disable_stera_realtime_poll.ps1` を実行し、変更前後のタスク一覧(State・間隔・最終実行結果)をそのまま報告する。
3. 成功したら、ドキュメントの「10分おき」記述を「2026-10-06停止」に直してcommit・push: `HANDOVER.md`(4章タスク一覧と移行手順の表)、`README.md`(当日速報値の項)、この`CLAUDE.md`(8章「数字の鮮度」)。この7.4は【対応済み】に変える。
4. 余裕があれば、消えているpc-remote-opsのrunnerの状態(`C:\actions-runner-ops`、タスク`RunnerOps-80000785`)も見て報告する(直すのはオーナーに確認してから)。

**2026-10-06 23:3x、80000785で`SteraRealtimeSalesPoll`を無効化済み(State: Disabled、最終実行23:29は結果0で正常終了)。`SteraDailySalesImport`(毎朝6:03)はReadyのまま。** 手順4の確認結果: `selfcafe/pc-remote-ops`の登録runnerは0台、80000785上にも`C:\actions-runner-ops`フォルダ・`RunnerOps-80000785`タスクとも存在しない(丸ごと消えている)。遠隔で確認する必要は無いとオーナー判断(2026-10-06)、作り直さない。以下は当時の手順の記録。

止めることで起きること(2026-10-06オーナー了承済み): ステラ返金のLINE WORKS通知(`checkSteraRefunds`)が来なくなる。当日分の売上は翌朝の確定取込みまで反映されない(「残り在庫」表示・水の通知は7.3で既に停止中なので実害なし)。戻すときは`Enable-ScheduledTask -TaskName SteraRealtimeSalesPoll`。

### 7.5 【未着手・ユーザー要望 2026-10-16】出勤日からの請求書自動作成／FC店とのやり取り

ガイダンス(練習モード)の手直しが落ち着いたら着手する(ユーザー依頼)。
- **出勤日から請求書を自動作成して本社に格納**: 業務開始(attendance)の記録から出勤日数を出し、請求書を自動で作って本社の決まった場所へ自動で保存する。着手前に確認: 請求書の様式、格納先(Googleドライブのどこか)、単価と請求の単位(パートナーごと?)、打刻がOFFの店が多い点(画面上は「実際の勤怠は各自管理」と注記している)。
- **FC店とのやり取りをポータルに**: 杯数集計のメモなど、今はポータル外でしているFC店とのやり取りを扱えるようにする。今のやり方(誰が・何を・どの頻度で)を聞いてから設計する。

## 8. 設計上の注意点・決定事項(旧ローカルメモリから移行、2026-10-05)

前任者PCのClaude Codeローカルメモリ(引き継がれない)から、知らないと事故につながる仕様と、コードからは読み取れないオーナーの判断を移したもの。2026-10-05時点のコードで存在を確認済み。

### 共通(データ保存・同期・通知)
- **全置換保存と自己エコー**: `saveOrders`等は店舗分の行を全削除して書き直す。リアルタイム受信時に作業配列(`storeRows`/`ORDERS_CACHE`)をサーバーの最新状態で丸ごと置き換えると、その後のローカル編集で古い配列が保存され、サーバー側でも本当に消える(2026-07-08に発注データ消失)。受信側は既存行のフィールドだけ更新し、`_CLIENT_ID`で自分の通知を無視し、保存は`_syncChain`で直列化する。
- **設定保存の競合**: `_gasSaveSetting`はキーごとに`_settingSyncChain`で直列化している。素の`gasPost`を短い間隔で並べると、古い内容が後から届いて上書きする(2026-07-14、ストローのケース数が消えた)。
- **読み取りキャッシュ**(CacheService 25秒、`_xxxRowsCached_`): `_dateStr`/`_dateTimeStr`で文字列にしてから入れる。Date型のままJSON化するとUTCになり1日ずれる。1件100KBを超えると自動で毎回読みに戻る(エラーにはならない)。
- **列追加の罠**: 運用中のシートに列を足しても`ensureHeaders`は見出しを書かない。書き込みは位置指定なので値は入るが、読み取りは見出し名で探すので常に空や0になる(2026-07〜09、原価率が0のままだった)。「末尾に追記」型の移行関数は、データ側で`getLastColumn()`が既に伸びていると見出しが1列ずれる。
- **列ずれの診断**: 実データに触らず、架空の店舗ID(例`_probe_test_zz`)で全フィールドに識別できる値を送り、`getOrders`等でどの見出しの下に出るかを照合する。
- **ロックと通知**: `doPost`のスクリプトロック中はネットワーク通信をしない。通知は`result._notify`に積み、ロック解放後に送る。
- **日次バッチへの相乗り**: 未設定IDに依存する処理を既存の日次バッチ(`sendDailyOrderNotification`等)に相乗りさせるときは、必ずtry/catchで囲む。例外が出ると発注通知まで止まる。
- **curlで直接API編集した後**:
  - Firebaseへの通知が飛ばないので、開いているタブ・PWAは手動で再読み込みが必要。
  - POSTは302で`script.googleusercontent.com/...echo`に転送されるので、結果はGETで取り直す(`--post302`は失敗する)。
- **ルールの二重持ち**: 同じ業務ルールが描画側とハンドラ側の2か所にあることがある(例: 発注「その他」の重複選択)。ルールを緩めるときはgrepで全箇所を探す。
- **関数が残っていても使われているとは限らない**: `notifyNewOrder_`はテスト関数以外から呼ばれていない。発注依頼の通知は2026-10-14から、依頼が入った時点(`upsertOrderRows`/`saveOrders`で is_new が true になった行)に塩川用Bot(selfcafe-automation の gas/gbp-photo-bot、Bot 13233186)へ1:1で送る(`_withAmazonOrderNotify_`→`sendAmazonOrderToBot_`)。Amazonの品は商品ページと「発注した」ボタン付きで、押すとBotが`markAmazonOrdered`を呼ぶ。8:30の`sendDailyOrderNotification`のエリア通知はやめた(忘れ物等の削除の相乗りだけ残る)。
- **LINE WORKS**:
  - 通知を足すときは、まず既存の`sendLineWorksNotification`系で足りるか確認する。
  - チャンネル一覧を取るAPIは無い。Callback URLを一時的にGASへ向け、テスト投稿の`source.channelId`を読む。1:1トークには`channelId`が無く`userId`だけが入る。
  - `button_template`は`postback`非対応のため`type:'message'`を使う。
  - トークン要求のscopeはAppに付けたOAuth Scopeと一致させる(`bot`と`bot.message`は別物)。
  - Script Propertiesに貼ったPEM秘密鍵は改行潰れやゴミ混入が起きるので、base64として有効な文字だけを抜き出す方式(`createStockBotJWT_`)を使う。
  - Botの名前はDeveloper Consoleの複数箇所で設定する。

### 棚卸表
- **締め日**: 2026-08-29から「月末締め・暦月」(`getInventoryPeriod`)。旧「5日締め」は廃止。期間ラベルは送信した日の暦月で自動的に決まる。
  - 過去月をUIから送る手段は無い。過去月の登録・修正は`saveInventorySnapshot`を直接呼ぶ(`rows:[]`で送るとその店舗×期間を削除)。
  - 検証で送るときは、付くラベルが意図した月になるかを確認する。
- **`saveInventorySnapshot`はマージ方式**: 空欄で送った項目は既存値を残す(複数端末での分担入力のため)。裏返すと、再送信では値を空欄に戻せない。
- **送信前の警告3種と送信可否**:
  - 送信を止めるのは期末在庫の空欄だけ(`_alertInventoryBlanks`)。
  - 消費量の異常(前月比+1以上またはマイナス)は理由が空欄でもconfirmで確認するだけで送信できる(2026-12-02〜、塩川さん「日常的に起こりうる」。以前は理由が無いと送れなかった)。期限切れもconfirmだけ。デイリーカウント不一致は参考表示のみ。
  - 消費期限(`exp1〜N`、欄は「＋期限を追加」で増やせる)は、送信時にメインシート(`SHEET_ID`)の「消費期限」タブへ店舗×商品で保存し、`getInventoryTabData`で各端末へ反映する(2026-12-31)。端末で一度も入れていない品は送らない。シート保存より前に端末へ入れた分は、店舗ログインでポータルを開いた時に一度だけ送る(`uploadDeviceInventoryExpiry`、シートに既にある品は書かない)。
- **2つの対象外ルールは独立**: デイリーカウント対象(`isDailyCountTracked`)と消費期限対象(`needsExpiryTracking`)は別ルール(例: ペーパータオルはデイリーカウント対象だが期限管理外)。
  - `isDailyCountTracked`(棚卸)はother=ペーパータオルだけ、`_checksheetProductColumns`(チェックシート)はペーパータオル・ストロー・トイレットペーパーで、**ずれているのは意図どおり**(2026-10-05オーナー確認)。チェックシートは「随時数えてほしいもの」、棚卸表は「月末に数える、消耗品以外の在庫すべて」と、数える目的が違うため。片方に揃える修正はしないこと。
- **消費量の値の出どころ**: `inventory_log`の消費量は送信時点の固定値。店舗タブの消費量・差異・金額・発注数はスプレッドシートの数式(2026-09-07〜)。
  - 過去の納品数を直したら店舗タブを再構築する。前月比の異常検知等は`inventory_log`側を読むので、そちらも直す。
- **当月納品**: `inventory_delivery_auto`は追記だけの生ログで、集計のたびに合計し直す。
  - 期末在庫を数えた後の納品は消費量を過大に見せるが、対応しない(オーナー判断)。棚卸は何度でも再送でき、どれが最終カウントか区別できないため。
- **棚卸完了後の処理**: `buildStoreInventorySheet`/`buildStockCheckMonthly`/`processMonthlyReorder`は、結果を待たない別リクエストで投げている(ボタンの応答速度のため)。`saveInventorySnapshot`の中へ戻さない。
- **店舗タブ**:
  - 列順は`STORE_INVENTORY_COLS`だけが正。
  - 色分けはコードが毎回塗り直す。青=金額、オレンジ=手入力の実数、赤=計算結果、緑=ステラ関連。
  - タブの並び・色は`AREA_STORES`の既定値(`_defaultAreaForStore_`)で決める。店舗管理画面でエリアを変えても反映されない(速度優先)。
- **手動実行の注意**:
  - `buildSalesCategoryCostRatio`/`buildStockCheckMonthly`は、指定期間のブロックが店舗タブに無ければ何も書かない。
  - 原価率(ステラ実売上ベース)は、毎月1日8:00の`runMonthlyStockCheckBackstop`が前月分を書く。
- **店舗タブの元データ由来の列は警告付き保護**(2026-10-05〜、`_protectStoreInventorySourceCols_`): 期首在庫・期末在庫・当月納品・処分数量・デイリーカウント・基準値の6列。店舗タブで直しても作り直すと元に戻るため、修正先を見出しのメモに書いてある。`buildStoreInventorySheet`のたびに付け直す。列を増減したら`STORE_INV_SOURCE_COL_NOTES`も直す。
- **Amazon発注リストの「まとめてカートに入れる」**(2027-01-02〜): 店の最初の行のJ列に、未注文の品を数量つきでまとめてカートに入れるリンク(`_amazonCartUrl_`)。公式の案内が無い方式なので、空のカートになったらAmazon側の変更を疑う。`AssociateTag` を外すと動かない。リンクはリストを作り直した時点の内容。品切れがあった場合は、ユーザーから店舗名・無かった品・代わりの商品URL(`/dp/`入り)をもらう。今回だけならカートリンクを代わりの品だけで作って渡し(品切れの品はカートから手で削除、リンクは追加のみ)、今後もなら商品設定の `amazon_url` を差し替える(扱う全店に効く。入数が違わないか確認)。Claudeは amazon.co.jp を開けないのでカートは直接直せない。
- **Amazon発注リストの「注文済み」**(2026-12-31〜): チェックした日を発注日にして発注タブへ「発注済み」で登録し、外すと納品前の行を消す(`syncAmazonListChecks_`、編集トリガー`onAmazonListEdit`)。
- **分けて届く納品**(2026-12-31〜): 「数が違う」で「残りは後で届く」を選ぶと、届いた分を納品済みにして残りを新しいidの発注行(group_id=rest_…)で残す。未納品の毎朝の通知は発注グループへ送る。
- **「発注ルール」タブ**: コードからは上書きしない(手で書き足す前提)。列の並びを変えたら`ensureReorderRulesSheet_`の初期文言も直し、`?action=rebuildReorderRulesSheet`で作り直す(既存タブは「発注ルール_旧_yyyyMMdd」に改名して残る。2026-10-05に一度実行済み)。
- **「ステラ注文詳細」タブ**: 使い捨て(`importSteraOrdersCsv`が毎回全消去)。蓄積が要るデータは`stera_daily_sales`に持つ。
- **在庫僅少**: ケースサイズが登録された商品で「期末在庫 ≦ 1ケース」なら「要確認」を立てる。
  - 消費量がマイナスのときの発注数は0(不足側に倒れる)。警告表示は不要(オーナー判断)。
- **新規店舗の初回棚卸**: 消費量を自動計算できないので、`inventory_log`の消費量セルに手で入れてよい(オーナーが標準化済み。金額計算には影響しない)。
- **入れ替わりミス**: 期首と前月末の一致チェックでは、2商品の値の入れ替わりを検出できない。手作業の「棚卸表」スプレッドシート(参照専用・編集禁止)との突き合わせが唯一の手段。
- **直接修正時の権限**: 棚卸集計スプレッドシートを直接直すときは、実行アカウントに編集権限があるか先に確認する(閲覧のみで403になった前例あり)。
- **オーナーの方針**:
  - 棚卸集計スプレッドシートは「仮運用、別のものへ移行の可能性あり」。抜本的な再設計は本格運用が決まってから。
  - 棚卸表タブの「準備中」バッジ・「試験段階」の表示は、11/1の全店ポータル化にあわせて外した(2026-10-29、ユーザー指示)。
- **原価率の定義**: 原価率 = 全消費額 ÷ 月内売上(会費 + ステラのオプション販売 + ドロップイン)。
  - 実装済みは販売品類(ステラ)だけ。会費の店舗別集計は未着手(粒度を上司に確認してから)。
  - アペックス/トーヨーはステラを通らないので、商品単位の売上原価率は出せない。

### チェックシート
- **集計表(ドリンクマシンのメーター、2026-10-18〜)**: 中身(計算・入力画面・月の表・使う店の設定)は`meter-core.js`(`MeterCore`)で、ポータルと単独ページ`meter.html`の両方が使う。ポータルでは、紐づいた店だけチェックシートに「集計表」タブ(`updatePartnerMeterTabVisibility`)、管理画面は業務タブ「集計表」(`renderMeterAdmin`→`MeterCore.mountAdmin`、「店ごとの集計表」「使う店の設定」)。機械の表示は金種(売価)ごとの累計杯数で、その日に読んだ累計を入れると前回の記録との差で杯数、杯数×売価でメーター上の金額を出す(サブスク分も含むので実売上ではない。実売上の出し方は要検討)。入力中の数字は`MeterCore.s.draft`に持つ(チェックシートは裏で描き直されるため)。使う店と機械・金種は設定`meter_config`({店舗ID:{machines:[{label,prices}]}}、外した店は null)で、管理者が「使う店の設定」でチェックを入れて紐づける。記録はメインDBの`meter_readings`(店舗×日付×機械×slot、`getMeterReadings`/`saveMeterReading`は店舗、`saveMeterReadingsBulk`は管理者/スクリプト)。スプレッドシートの台帳「集計表YY.M月」からの取り込みは selfcafe-automation の`scripts/portal_meter.py`。ポータルの表は`thead tr`に緑の背景があるので、`meter-core.js`の中で`.mc-root thead tr`を透明にしている。メーターの杯数＝売上シートの杯数＋サブスク(オフィス決済)杯数で合う(2026-10-18確認)。実売上は売上シートで管理しているので、集計表では考えない(FCへの支払通知書を自動化するときにユーザーが説明する)。紐づいた店には、店舗画面の上に「集計表はポータルで入力」のお知らせを閉じるまで出す(`meter-notice`、10/20から切り替え)。布袋は名鉄へ毎日売上を報告するので、`meter_config`の`salesReport: true`(「使う店の設定」のチェック)で、入力画面と月の表に総売上・税抜・消費税・客数を出す(2026-10-29〜、元の台帳の「売上報告」欄の代わり。税抜=総売上÷1.1を四捨五入、消費税=総売上−税抜)。月の集計表は「⬇ CSVで保存」で、表示中の月を CSV(UTF-8・BOM付き、Excel で開ける)に保存できる(`MeterCore.downloadMonthCsv`、2026-11-02 新守山から経理用に依頼)。列は金種ごとの杯数・累計、杯数合計、金額、(売上報告の店は税抜・消費税)、メモ。
- **期間**: 暦月で、猶予期間は無い。`updateChecksheetField`は「今日」ではなく編集した`dayKey`から期間を決める。
- **デイリーカウント対象**: 全店共通の1ルール(`_checksheetProductColumns`)。
  - apex/toyo/cs3は全商品、otherはペーパータオル・ストロー・トイレットペーパー、salesは水だけ。
  - 水・ペーパータオルを外さない理由: 「デイリーカウントが入っている = 在店した」という在店確認の代わりに使っているため。
- **保存は「保存する」ボタン方式**(2026-10-13〜、以前はタップのたびに月全体を自動保存していた):
  - 入力は端末の未保存分(`localStorage`の`checksheet_unsaved`)に貯め、ボタンで1回だけ、**変更した日・項目だけ**を送る。押し忘れ対策として、最後の入力から60秒後・タブ切替・店舗切替・画面を離れる時(`visibilitychange`)にも自動で送る。未保存・保存中のリロードは`beforeunload`で警告する。
  - サーバーから取り直した時は`_applyChecksheetUnsaved`で未保存分を上書きし直す(入力が巻き戻らないように)。送信中に同じ項目が書き換えられたら、その項目は未保存のまま残る。
  - **当日入力の数量は「今回補充した数」(足し算)**: 大きい欄は毎回0から、小さく「本日保存済み：N → 保存後 M」。今回の数はマイナスも可(保存済みの数まで。多く保存した分をその場で減らす用、合計は0未満にならない)。今回の数は`checksheet_unsaved_add`に貯め、保存する瞬間に最新の合計へ足して絶対値に変換してから送る(`_convertChecksheetAddsToAbsolute`、合計が60秒より古ければ先に取り直す)。送るのは絶対値なので、応答が届かず再送しても二重に足されない。合計を上書きする入力だと、開いた直後(最新値が届く前)のタップが古い合計を元に保存され、今日の合計を壊す(2026-10-13、渋谷神南で発覚)。
  - このページを開いてからサーバーの合計を一度も読めていない間(`_checksheetLoadedAt`)は「本日保存済み：読み込み中…」(失敗時は「読み込めませんでした」)と出し、端末に残った古い数や0を見せない。保存時に最新の合計を読めなければ保存せず今回の数を残す。修正画面も読み込みが終わるまで開けない。
  - 保存済みの合計を直すのは「保存済みの分を修正する」(`checksheetEditDay`、当月・先月の今日までの日を選び、合計そのものを入力)だけ。今回の数が未保存のままでは開けない。チェック項目は当日も修正画面も状態そのもの(足し算ではない)。
  - 「キャンセル」で未保存分を全部取り消し、変更前の値(`checksheet_unsaved_orig`、サーバーから取り直すたびに最新値へ更新)に戻す。通信は無い。入力を元の値に戻した項目(＋→－、チェックの付け外し)は自動で未保存から外れる。空欄・未チェックは未入力と同じ扱いだが、0は「補充0」の記録として区別する。
  - 水の盗難検知(`checkWaterStockMismatch`)はサーバー保存済みの値で判定するため、保存成功後に、保存に含まれた水(とステラ扱い商品)だけ呼ぶ。
- **保存のマージ**: サーバー(`_stampChecksheetEntryTimes_`)が日付・商品の両階層でマージするので、送らなかった項目は消えない。日ごとに`_enteredAt`(その日の最終変更時刻)が付く。
- **数量の直接入力は整数に丸める**。修正画面は0以上、今回の数は「−保存済みの数」以上(どちらもその日の合計が0未満にならないようにするため。合計がマイナスになるとその日の記録が壊れる)。
- **先月より前の日の追加**: UIからはできないので直接APIで書く。キーは`'prod:'+商品名`。略称は、その店舗の既存データと`store_product_cfg`で確かめてから使う。
- **Firebaseのルール**: Firebase RTDBのセキュリティルールはコンソールにしか無い。新しいパスを足したらルールにも追加する(`curl <db>/<path>.json`で"Permission denied"が出るかで確認できる)。
- **CSSの罠**: グローバルの`input[type=number]{min-height:38px}`と、モバイルの`font-size:16px !important`には、インライン指定では勝てない。ID付きセレクタで上書きする。
- **マシン清掃は店舗の機械で出し分け**(2026-12-12〜): `CHECKSHEET_CATEGORY_MACHINES`(分類→機械key)で、`store_machines`に合わない分類を自動で隠す(`isChecksheetCategoryOtherMachine`)。100RS・CS3=「マシン 100RS」(CS3はアペックス系なので統一、ユーザー指示)、トーヨー=「マシン トーヨーベンディング」(`ccmrczyss1`)。機械が未登録の店は全部出す。新しい機械の清掃分類を作ったらこの対応表に足す(足さないと全店に出る)。
- **表示店舗の設定**: 除外リスト方式(`store_checksheet_cfg`/`store_product_cfg`)。複数店舗の変更は1回の読み込み・1回の同期にまとめる。
- **取扱商品の台帳**(2026-10-30〜、ユーザー指示「台帳が正」): 別スプレッドシート「取扱商品の台帳（店舗×商品）」(ID は Script Properties `PRODUCT_LEDGER_SHEET_ID`、システム一式のフォルダ内)。1行目エリア・2行目店舗名・3行目店舗ID・4行目から商品(B列=商品名、C列=メモ)、マスはチェックボックス。台帳→ポータルは管理画面「商品・棚卸 › 取扱商品の台帳」の`previewProductLedger`→`applyProductLedger(sig)`(sig が違えば止める、`saveSettingMerge`に`skipLedger`)。ポータル→台帳は`saveSetting`/`saveSettingMerge`で`store_product_cfg`が変わると`_ledgerReflectPortalChange_`が変わったマスだけ書く。店舗・商品の増減は`buildProductLedger`(作り直し、未反映分は消える)。台帳に無い商品名・店舗は今の設定のまま残す。ユーザーと店ごとのメニュー変更を進めるときは、台帳を直して違いを見せ、確認をもらってから反映する。人向けの説明は台帳の「使い方」タブ・admin-guide.html `#product-ledger`・HANDOVER.md 1-3。
- **ドリンクの料金の写真と料金台帳**(2026-10-30〜): 店ごと・機械ごとにドリンクの値段が違うため。settings `price_photo_request.on` の間、店の画面の上に`#price-photo-card`(`loadPricePhotoCard`、機械1台ずつ撮影)。撮影直後に`_checkPricePhotoQuality`(短辺900px未満・平均輝度35未満・800pxに縮めたラプラシアン分散60未満で警告、「このまま送る」も可)。`savePricePhotos`(店舗の通行証)→ main DB `price_photos`(読み取り中)→ `_notify` pricePhotoNew → `dispatchPricePhotoRead_` → repository_dispatch `price-photo` → `.github/workflows/price-photo-read.yml`(2026-12-08から本部PCのself-hosted。GitHubの無料枠を使わないため。本部PCが止まっている間は待ちになる。クラウドに戻すなら変数 `IWS_RUNNER=ubuntu-latest`)→ `scripts/read_price_photo.py`(`getPricePhotoImages`で元画像を受け取り、claude-opus-5-5 の構造化出力で読む)→ `setPricePhotoResult`(読み取り済み=台帳に書く／撮り直し=理由を店に出す／読み取り失敗=仕組み側の失敗)。台帳は別スプレッドシート「ドリンク料金の台帳（本部用）」(Script Properties `PRICE_LEDGER_SHEET_ID`、店×機械の行を入れ替え、「標準メニュー」との違いを`rebuildPriceLedgerDiff_`)。管理画面「設定 › ドリンク料金 › 写真の提出状況」。台帳は本部だけ(パートナーに見せない、ユーザー決定)。お願いを出すのはユーザーのOKのあと(全店移行後・メニュー変更時の予定)。
- **店舗別のドリンクメニュー**(2026-11-17〜、ユーザー依頼「都度変更できるように」「管理画面でも登録でき、マスターとしてスプレッドシートも」): 料金台帳を「ドリンクメニュー・料金の台帳（本部用）」に改名し、「店舗別メニュー」タブ(マスター。1行=1ボタン、店舗ID×機械(n台目)×いつから の行の集まりが1つの版。今日までで一番新しい版が適用中、明日以降は予定)と「メニューと原料」タブ(メニュー名→取扱商品名。「、」区切りで別名・複数原料、機械の種類 アペックス/CS3/トーヨー、空欄=共通)を足した。管理画面「店舗別設定 › ドリンクメニュー」(`renderStoreMenuCfg`、`getStoreMenu`/`saveStoreMenu`=同じ版の行を入れ替え・空なら版を消す)と「ドリンク料金 › 全店のメニュー」(`getStoreMenuList`)。写真の読み取り結果(店舗別の料金タブ)は自動でメニューにせず、管理画面の「読み取り結果を入れる」で下書きにしてから保存する。メニューに要る原料と取扱商品の過不足(`_menuIngredientDiff_`、適用中の版で判定)を出し、チェックしたものだけ`applyMenuIngredients`で store_product_cfg に反映(台帳にも書かれる)。使っていない原料の「表示しない」は初期チェックなし(下の「迷ったら表示する」)。予定の版が適用中になっても原料は自動では変えない(画面を開くと過不足が出る)。「メニューと原料」の初期値は推測を含む(メモに「推測」)。「既存店情報詳細」スプレッドシート(本部の店舗情報、店名・住所タブのメニュー列・新メニュー表タブ)はポータルからは読んでいない(鶴見横堤は「天満橋北と同じ予定」のまま実機と違っていた、2026-11-17)。
- **取扱商品は「迷ったら表示する」(2026-10-26 ユーザー方針)**: 表示して困ることは少ないが、無くて困ることは多い。表示しないにするのは「機械を外した」「店舗が扱っていないと答えた」など確かな理由があるときだけ。履歴(台帳・請求書・チェックシート)が見つからないことだけを理由に表示しないにしない。経緯: 2026-10-10 の一括反映(selfcafe-automation の portal_product_audit.py、請求書を7〜9月だけで判定)で使っている品を表示しないにしてしまい、「○○が無い」のバグ報告が続いた(No.6・8・9・12)。10/26 に請求書の全期間で全店を照合し直して戻し、同スクリプトも「履歴なし→表示する」・請求書は全期間に直した。管理画面で表示しないにするときは、直近180日に補充・発注の記録がある品なら確認が出る(`getProductUsage`)。

### 発注・納品
- **FC店の発注依頼(2026-10-18〜)**: FC店も直営と同じく発注依頼を出し(ポータルかLINE)、本部がアペックスへ発注する。発注タブ・管理画面の発注依頼一覧/履歴のFCタブを出す(以前は隠していた)。選べる品は直営と同じ(店舗別取扱商品)。**FC店は原料に値段を付けない**(2026-10-19 ユーザー決定。卸値表は使わない)。棚卸でもFC店の行は単価・金額を空にする(`saveInventorySnapshot`)。Botへの通知はFC店の店名に「(FC)」を付ける(`sendAmazonOrderToBot_`)。
- **デイリーカウントの区切り**(2026-12-31〜): 暦の月でなく「前回の棚卸を最初に送った時刻〜今回」で合計する(棚卸を早めると合わなかった)。区切りは日単位(棚卸した営業日の補充はその回。`_enteredAt`は日ごとに1つで後の保存でも変わるので使わない)。時刻は棚卸集計の`inventory_counted_at`タブに最初の送信だけ控える(無い月は`inventory_log`の更新日時)。期間が先月より1割超長い時は「先月より多く減っている」の目安を日数で伸ばす。確認画面の前に「今日の補充は終わりましたか？」を出す。
- **「納品済み」を何月の当月納品にするか**(2026-12-30〜): 棚卸の確認画面へ進む前の「届きましたか？」で「届いた」は、その棚卸の対象月(`_countingPeriodLabel`)に記録し、画面の読み込み済みの数(`_inventoryDeliveryCache`)にも足す(足していなかったため、ここで答えた品が当月納品から漏れていた)。それ以外の「納品済み」は今日の月で、その月の棚卸を送った後ならGAS(`_deliveryPeriod_`)が翌月にする。1月分は切り替え前に記録した行が前年ファイルにあるので`getInventoryDeliveryAuto`が両方読む。店舗間の在庫移動は対象外(今まで通り今日の月)。
- **ケース換算**:
  - 実際数量の単位の既定値は`effectiveActualUnitMode`に一本化している。独自の判定を書くと、ケース単位の商品がバラで確定する事故が再発する。
  - 「納品済み」ボタンは`_markDeliveredInProgress`で二重送信を防いでいる。
  - 「届いた数が違う」は、`reportDeliveryMismatch`がサーバーで納品済みにして(納品の記録・当月納品・発注の行の削除)から本部に知らせる(2026-12-14〜)。以前は知らせたあと画面が別に保存していて、神沢で連絡だけ届き納品済みが抜けた。納品済みにできなければ知らせない。
- **商品設定の優先順位**: 保存値(`all_products`)はコード内の`PRODUCTS`初期値より優先される。保存値を初期値に戻すと、管理者が直した値を巻き戻してしまう。
- **管理者の発注依頼一覧・新着依頼カード**(2026-10-16〜): 未対応(`isNew && !denied`)の品だけを出す(`_buildNewCardDetail`)。発注済み・否認済みはカード下の「対応済みの依頼も表示」で店舗ごとに開く。「店舗別に確認」のプルダウンは従来どおり全件。
- **納品済み・バッジ**: 納品済みボタンは商品ごとに独立(同じ納品予定日でも到着がずれるため)。NEWバッジの既読は`localStorage`の`seen_attention_{店舗}`。
- **発注数量**: 随時発注の数量自動入力(消費量×1.5)は2026-09-29に廃止。月初発注(`processMonthlyReorder`)は別系統で、基準値をもとに計算し、対象店舗はGmail下書きを作る。今も稼働中。
- **届いていない発注の差し引き**(2026-10-29〜、`_onOrderPieces_`): 月初発注(アペックス・トーヨー・Amazonの買い物リスト)は「基準値 −(期末在庫 ＋ 届いていない発注)」で数を出す。届いていない発注 = 発注タブに残っている(納品済みになっていない)行のうち、直近`ON_ORDER_RECENT_DAYS`(14)日以内に依頼・発注したもの(否認とその月の月初発注そのものは除く)。現場が依頼を忘れて二重に頼まないため。14日より古い行は「届いたのに納品済みの押し忘れ」とみなして数えない。差し引いた品は、アペックスは`_notifyHeldReorder_`のメール(selfcafe001宛て)、トーヨーは発注メモの下書き、Amazonは買い物リストの列に出す。店舗タブの発注数(R列の数式)には入れていない。
- **納品済みの押し忘れ防止**(2026-10-29〜、塩川さん「漏れを完全に防止したい」): ①店の画面を開いたとき・ホーム(`goPartnerHome`)で、納品予定日を過ぎた(予定日なしは発注日から`DELIVERY_ASK_DAYS_NO_DATE`=5日)未納品の品を「届きましたか？」と答えるまで聞く(`askOverdueDeliveries`、全画面で他の操作不可。届いた=`_markDeliveredCore`、まだ=端末ごとにその日は聞かない`delivery_snooze_<店>`)。②棚卸の確認画面へ進む前(`goToInventoryConfirm`)は、日付に関係なく発注済み・未納品の品をすべて聞く。③予定日(なしは発注日+5日)から`DELIVERY_OVERDUE_NOTIFY_DAYS`=3日たっても未納品の品を、毎朝`sendDailyOrderNotification`の中で塩川用Botへ店ごとに送る(`notifyOverdueDeliveries_`、試算は`?action=getOverdueDeliveries`管理者/スクリプト)。定数は index.html と gas_backend.gs の両方にあるのでそろえる。練習モードでは聞かない。①②③とも`DELIVERY_CHECK_FROM`(2026-10-29)より前に発注した品は対象外(古い未納品まで出ると混乱するため、ユーザー指示)。
- **依頼するのは未依頼の行だけ**(2026-10-29〜): `lockGroup`は同じグループの依頼済み・発注済みの行の依頼日・新着を変えない(中村日赤鳥居通で9/30の品が新着に戻った)。依頼のあとは次の依頼用の空の行を出す。
- **発注タブの注意書きは店舗の機械に合わせる**(2026-10-30〜、ユーザー指示「現場に判別させない」): `renderOrderMachineNote`が`store_machines`から「この店舗の機械は○○です」とその仕入先のルールだけを出す(CS3はアペックスに発注するのでアペックスのルール)。機械が未設定の店だけ従来の見分け方(赤と黒/なっちゃん)を出す。商品一覧の見出しも、見た目の説明はやめて、その店の機械の仕入先にだけ「（この店舗の機械）」を付ける(`vendorPartnerLabel`)。新しい店を足したら機械の設定を忘れない。
- **アイスの扱い終了**(2026-10-28、全店): 販売品のアイス(名前が「アイス」で始まる sales、レディーボーデン各種)は発注の候補から外す(index.html `isOrderStoppedProduct`、GAS `_orderableProducts_`=LINEの発注依頼の読み取り)。残った在庫を数えて処分できるよう、棚卸・チェックシートには残している。在庫が無くなったら店舗別取扱商品から外してよい。アイスカップ(cs3)は対象外。
- **新店舗は機械を選んで作る**(2026-12-12〜): 「店舗を追加」で機械が必須。作るときに`store_machines`を入れ、取扱商品の初期値を機械から決める(選んだ機械の仕入先の商品は表示、ほかの機械の仕入先は非表示、機械と関係ない仕入先は全部表示。CS3だけの店は、アペックスの品のうち既存のCS3だけの店の半分以上が表示している品を表示＝ブレンド・抹茶・ココア・9オンス蓋など)。CS3の機械は9オンスのカップ・蓋を使うので、アペックスの9オンス蓋(GLDH09BD)はCS3の店でも正しい取り扱い(2026-12-12 ユーザー確認)。チェックシートの清掃分類ごとの機械は管理画面「チェック項目カテゴリ」で選ぶ(カテゴリの`machines`、未設定なら`CHECKSHEET_CATEGORY_MACHINES`)。
- **Amazonの到着予定を納品予定日に入れる**(2026-12-13〜、`syncAmazonMail`、12時間ごとのトリガー(`AMZ_MAIL_TRIGGER_HOURS`、ユーザー指示で半日ごと)。doGetが6時間に1回トリガーの有無を確かめて無ければ作る): selfcafe001に届くAmazonの注文・発送・配達メールを読み、宛名の氏名(=店名)から店、商品のASIN(商品一覧の`amazon_url`)から品を決めて、その店の発注依頼の行に結び付ける。結び付けた行の納品予定日が空なら到着予定を入れ、予定が変わればそれに合わせて直す(配達済みなら配達日)。管理者が別の日付を入れた行は触らない。分からなければ空のまま(従来の「未定」表示)。「納品済み」は自動では押さない。記録はメインDBの`amazon_mail_track`(注文番号×ASINごと、60日で削除)。結び付けの条件: 同じ店・同じ品・否認でない・依頼日がAmazonの注文の30日前〜翌日・発注日があれば注文から3日以内、いちばん近いもの。ASINが商品一覧と違う同じ品は商品名を含む品名で拾う(水は`AMZ_ASIN_ALIASES`)。**宛名はAmazonの氏名欄の最初の空白で切れる**(「セルフカフェ　千種店」→「セルフカフェ」で店が分からない)。2026-12-13にアドレス帳の空白は取った。新しい店をアドレス帳に足すときも氏名に空白を入れない。手動実行は`?action=syncAmazonMail`(管理者/スクリプト)。
- **order_lines は id×品ごとに1行**(2026-12-12〜): `_logOrderLines_`は同じ id・同じ品の古い行を消してから足す(同じ id で品が違う行は別の発注なので残す)。以前は発注書の作り直しのたびに追記され、11月までに300行(約347万円分)の重複があった(12/12に最後の行を残して削除)。
- **手動納品シート**: `MANUAL_DELIVERY_SHEET_ID`はdeploy-gas.ymlで値が差し込まれないため、本番では常に空(未使用)。
- **忘れ物の運用**: 貴重品は警察に届けたうえでポータルに登録。それ以外も全てポータルに登録する。

### 在庫差異検知・ステラ
- **ステラの取り込みは Bot から(2026-11-20〜)**: selfcafe-automation の LINE WORKS Bot(`gas/gbp-photo-bot/SteraDaily.gs`、毎朝5時台)が全店の注文詳細CSV(直近4日分)を `importSteraDailyFromBot`(鍵は `GBP_PHOTO_BOT_API_KEY`)へ送る。PC は要らない。全部そろっている営業日だけを `stera_daily_sales` に入れ替え、注文1行ずつの時刻も `stera_sales_times`(120日分)に残す。10/11 以降は入れ直し済み。下の「2026-10-12以降は停止中」は PC での取り込みの話で、`STERA_IMPORT_STOPPED_AFTER`・`CHECKSHEET_SHOW_STERA_ESTIMATE` はまだ戻していない(戻すのはユーザーの判断)。店名がステラと合わず入らない店がある(戻り値の `unmatchedStores`)。
- **お菓子・アイスの数の確認(2026-11-24〜、定数の形は11/25〜。まず相川駅前・常滑)**: 設定 `stera_check_stores`(store_id の配列)の店だけ、チェックシート › デイリーカウントの下に出す(`steraCheckCardHtml`)。社長の案で「定数」(棚に並べる数)を使う。定数は店が画面で決める(棚に何個置けるかは店で違うため、ユーザー決定)。補充のたびに、補充前の「棚の残り」を入れ、棚を定数までそろえて記録する(「保存する」とは別のボタン)。棚にあるはずの数 = 前回の補充後の数 − その後の販売数(注文の時刻で分ける)、足りない数 = あるはず − 棚の残り。数えるのは棚だけで、バックヤード・納品は計算に入らない。記録した日の販売数は翌朝に入るので記録は仮(`pending`)で、翌朝の取り込みのあと `_finalizeSteraCounts_` が確定する。最初の記録・定数を決めた/変えただけの記録は基準(`base`)。記録は `stera_stock_count`(定数は par 列のいちばん新しい値)。水は対象外、本部への通知はまだ無い。補充したのに記録しないと次に「計算より多い」と出る。GAS は `getSteraStockCheck`/`saveSteraStockCount`。以前の不採用案(日次の閾値・理論在庫の表示)とは別物。
- **対象にする基準**: 「ドリンクマシン経由で会員がQRで無料消費できる商品か」で決める。カテゴリ名では判断しない。水は対象(会員かどうかに関わらず必ずステラ決済が発生する)。
- **名寄せ**:
  - 商品コード(STE0xx)が空欄の行があるので、主キーは商品ID(`prd_`)のほうが安全。味を区別しない商品はグループで合算する(`STERA_SALES_MAPPING`)。
  - 店舗名の表記ゆれは、正規化ロジックではなく`stores.js`側をステラの表記に合わせる方針。
  - 別事業の店舗名が`unmatchedStores`に出るのは正常。
- **数字の鮮度**:
  - **2026-10-12以降は取り込みを全て停止中**(7.4)。以前は確定値を翌朝のCSV取り込み、当日分を10分おきの速報(非公式API、`stera_realtime_today`、10/6停止)で入れていた。営業日はAM4:30締め。
  - ステラ管理画面の数字と合わないと言われたら、まずこの点を疑う。
- **水の判定**: 差が絶対3個以上かつ30%以上で、1回の検知で即通知する設計(監視カメラ映像の保存期間が約7日のため)。**2026-10-05から送信は停止中**(7.3参照)。
  - 誤検知を疑ったら、その店舗がステラ上で個別公開されていない「水だけ」店舗(除外リスト)ではないかを先に確認する。
- **理論在庫を水で表示しない理由**: 盗難が続くと「いつも在庫が少ない」と表示され続け、士気が下がる懸念があるため。
- **処分・店舗間移動**: 処分は月末にしか発生しない。店舗間の移動は、以前は「月次確認欄に人が記入し専用機能は作らない」方針だったが、2026-10-17のユーザー依頼で複数店舗の担当者向けに専用機能を作った(下の「複数店舗の担当者」)。
- **不採用が確定した案(再提案しない)**:
  - ステラの理論在庫・入庫機能の活用
  - チェックシート入力のたびにステラを確認しに行く仕組み
  - 日次・週次の閾値判定
  - パートナー向け表示から差異を隠すこと
  - 未入力時のリマインド
- **ステラ公式API**(elepay基盤): 決済単位の情報だけで、SKU・数量は取れない。
- **ステラ自動化の要点**:
  - reCAPTCHAを避けるため、独立したChromeを起動して`connect_over_cdp`で接続する。
  - CSVエクスポートは非同期で、日付範囲は月をまたいで指定できない。
- **渋谷神南・水のbaseline**: 2026-08-04 18:51の実地カウント151本を基準点とする(過去20本差の追及は打ち切り、オーナー判断)。

### 業務開始(出勤)・休み申請
- **基本仕様**:
  - コード上の名前は`attendance`のまま。
  - 判定は300mで、店舗座標は管理者が手入力する。例外は`ATTENDANCE_THRESHOLD_BY_STORE`(赤塚だけ2km。スタッフのスマホが「おおよその位置」しか渡さないため、2026-11-13)。
  - **外部サービスはGoogle内で完結させる、という会社の指示がある**(OSM等は却下)。Wi-Fiによる出勤判定も却下済み。
- **未打刻リマインド**: ログイン時に「登録スタッフ全員が当日打刻済みか」で判定する。端末ごとに1日1回だけ出し、共有端末には対応しない(オーナー確認済み)。
- **スケジュール**: weekday型は毎日8:30に判定、interval型は毎月1日9時の`sendMonthlyAttendanceCheck`。スタッフ0名の店舗は店舗デフォルト(`attendance_store_default_schedule`)を使う。
- **打刻の扱い**: 当日・同一人物の打刻は上書き(1日1行)。位置情報の拒否・タイムアウトなど端末側の失敗はサーバーに残らない。
- **スタッフ未登録の店**(2026-10-28〜): 名前を手で入れてもらう(`attendance-name-free`、端末に店ごとに前回の名前を残す)。以前は名前なしで記録していた。管理画面でスタッフを登録すれば選ぶ形式・1名モードに戻る。
- **離れた場所の打刻の開始時刻**(2026-10-28〜、現場の提案): 判定が要確認だと、打刻画面に「実際に業務を始めた時刻」の入力が出る。`setAttendanceStartTime`がその人の今日(営業日)の行の`reported_start`列(末尾、初回に見出しを自動で足す)に書き、管理画面・パートナーの履歴に出す。押し直すと消える。
- **決定済み方針(未実装)**: 押し忘れブロックを作る場合も、デイリーカウントとチェックシートは対象外。記録が食い違ったら、GPSが正常な限り位置情報を優先する。
- **休み申請**: 承認なしで即時確定。即時通知は「翌日分」だけで、送り先は`LW_CHANNEL_ID_LEAVE_*`(エリア別)。

### 設定・店舗管理
- **店舗IDの改名**: `STORE_ID_ALIASES`(行データ用)だけでは足りない。settingsにある店舗IDキーのJSON blobを全て、旧キーから新キーへ移して旧キーを消す。
  - 対象: `store_passwords`, `store_product_cfg`, `store_checksheet_cfg`, `store_regions`, `attendance_*`, `reorder_targets`。
  - ログインはパスワードの値が最初に一致したキーを使うので、旧キーが残ると誤った店舗になる(2026-08-04の御器所)。
- **管理画面の設定が反映されないとき**: そのキーが`initGas()`の読み込み一覧と`syncAllStoreDataToGas()`の両方にあるか確認する。
- **GAS側の店舗情報**: GASは公開中の`stores.js`を`UrlFetchApp`で取り、店舗名とFC判定(表示名が「FC 」始まり、または末尾`_fc`)に使う。エリア(`AREA_STORES`)はGAS側に複製を持っている。
- **設定の監査と復旧**:
  - 変更履歴は`?action=getSettingHistory&key=...`で見られる。
  - 「汚染だ」と思っても、戻す前に履歴を読む。オーナー本人の正規の操作を巻き戻しかけた前例がある。
  - `getSettings`の応答には(拒否を有効にするまでは)全店舗のパスワードが平文で入っているので、ファイルに保存しない。拒否を有効にした後は管理者の通行証・スクリプトの鍵のときだけ入る(`getSecretSettings`も同じ)。

### 管理者ガイド・テスト(Playwright)
- **本番への書き込み防止(必須)**: ローカルの`index.html`も本番`GAS_URL`へ実際に通信する。保存系の関数に届く操作の前に、`script.google.com` / `script.googleusercontent.com` / `firebaseio.com` / `googleapis.com`をroute遮断する。
  - 「ちょっとした確認」のつもりの1回でも本番に書き込まれる(2026-07-21〜22に3回事故)。作業前に`getSettings`のスナップショットを取っておく。
- **ローカル検証**:
  - ローカルサーバーは19000番台などの高いポートで立てる。
  - subagentがPlaywrightを使っている間は、メイン側で使わない(同じブラウザを共有する)。
- **モバイル検証**:
  - `page.click()`はタッチイベントを出さないので、`TouchEvent`をdispatchして試す(このアプリはグローバルな`touchstart`でメニューを閉じている)。
  - DevToolsのデバイス表示では描画エンジンの差は再現しない。
- **CSSの罠**:
  - グローバルの`table{overflow:hidden}`があるとsticky列が効かないので、`overflow:visible`を明示する。
  - auto layoutのセル幅はJSで実測して`left`を合わせる。colspanのstickyは個別セルに分解する。
- **`admin-guide.html`**: 100KB超の行(base64画像)があるので、Read/Grepで直接読まない。差し替えは固定の接頭辞文字列だけを置換する。
- **ヘッダー配色**:
  - マニュアル`#b5544a`、ログアウト`#6b7280`。
  - 業務管理は管理者が金グラデーション、パートナーが`#22703d`。
  - スマホ幅のヘッダー(`partner-hdr-pinwheel`)は4ピース構成。左上(`phw-tl`)は管理者は空き(背景色と同じ)、パートナーは「ホーム」(2026-10-13〜)。
  - パートナーのホーム(`goPartnerHome`、ロゴ・ホームボタン)はログイン直後と同じ状態に戻す: 業務連絡の一覧/詳細を閉じ、最初のタブ(FC店舗はチェックシート、他は発注)を開いて先頭へ。管理者のホームは`goAdminHome`(発注依頼一覧)。

### ガイダンス(初めての人向けの練習モード、2026-10-16〜)
- **入口**: ログイン画面で練習用パスワード(settings `onboarding_password`、管理画面「設定 › ガイダンス › 練習用パスワード」、空なら無効)→名前と配属店を選ぶ→`sessionStorage.onboarding='1'`でページを開き直す。
- **本番に送らない仕組み**(`onboarding-sandbox.js`、`<head>`の最初で読む):
  - localStorageはキーの頭に`onb:`を付けた別の場所を使う(端末に残っている本番の未保存分を練習で上書きしない・練習の分が本番ログインで送られない)。
  - GAS通信は`fetch`ごと差し替え。本物に届くのは読むだけの`getSettings`/`getStoreSettings`/`getSteraStockEstimate`/`getSteraProductGroups`/`getOnboardingProgress`と、修了記録の`saveOnboardingProgress`だけ。他は端末内の練習データ(`onb_db`)で返し、知らないactionもGETは`[]`、POSTは`{ok:true}`(本番に送らない側に倒す)。**新しいactionを足したら、練習で必要なら`onboarding-sandbox.js`のGET/POSTにも足す**。
  - Firebase(他端末への通知)は`index.html`の`<head>`でスタブに差し替え。
  - 練習では配属店の設定に関係なく業務開始・マシン撮影を出す(`adjustSettings`)。位置情報は許可の流れだけ体験し、判定は常に範囲内・どこにも送らない。
- **案内**(`onboarding-tour.js`): 押す所だけ明るく＋吹き出し、明るい所以外は押せない。章は好きな順・章ごとに修了。修了は`onboarding_log`シートに記録し、管理画面「設定 › ガイダンス › 受講状況」で見る。章のキーは`ONB_CHAPTER_LIST`と`CHAPTERS`でそろえる。
- **試験運用の管理表**(2026-10-19〜): selfcafe001 のマイドライブのスプレッドシート「ポータル試験運用 テスト店舗の進み具合」。「ガイダンス」の4列だけ`syncOnboardingTrackSheet`が受講記録から毎朝(`sendDailyAttendanceCheck`の最初)書き直し、案内文・送った日・メモは人が入力する。表のIDは Script Properties `ONBOARDING_TRACK_SHEET_ID`(`setOnboardingTrackSheet`)。店は表の店舗名(末尾の「店」を除く)で stores.js・custom_stores の名前と照らす。試しに入れた受講記録は`deleteOnboardingProgress&name=…`で消す(管理者/スクリプト)。人が入力する列(案内文・送った日など)は`setOnboardingTrackValues&column=…&values={店名:値}`、店の行は`addOnboardingTrackStores&rows=[{area,store}]`(既にある店は飛ばす)で書ける(どちらも管理者/スクリプト)。2026-10-28に全71店へ広げた(全店のポータル移行のため)。
- **業務連絡の枠**(2026-10-29〜): 店舗・管理者とも、公開日から2週間以内の新しいもの2件だけ(`ANNOUNCE_WIDGET_MAX`/`ANNOUNCE_WIDGET_DAYS`)。全部は「過去の業務連絡も見る」。店舗の画面だけ既読・未読があり(詳細を開いたら既読、端末×店舗ごとの localStorage `announce_read_<店舗>`)、未読は太字＋「未読」で、2週間・2件に関係なく読むまで枠に出る。未読は店の画面を開いたとき画面いっぱいにも出る(`showStoreNotices`、「確認しました」で既読。店舗あては期間に関係なく、地域・全店あては公開から2週間以内のみ、2026-12-24〜)。端末で初めて開いたときは2週間より前のものを既読として始める。
- **画面を変えたら**: 案内は要素のid・class・ボタンの文言で場所を探している。パートナー画面のid・文言を変えたら`onboarding-tour.js`の該当の手順も直し、全章を通すテストで確かめる。

### 複数店舗の担当者(店舗の切り替え・店舗間の在庫移動、2026-10-17〜)
- **登録**: 管理画面「設定 › 店舗 › 複数店舗の担当者」。settings `multi_store_managers` = `[{id,name,password,stores:[店舗ID…]}]`(店舗別に絞らないキーなので、どの端末にも届く)。パスワードは店舗・管理者・練習用・他の担当者と重ならないよう、登録時と店舗パスワード変更時に確かめる(ログインはパスワードだけで相手を決めるため)。
- **ログイン・切り替え**: 担当者のパスワードなら、前回見ていた担当店舗(`multi_mgr_last_store_<id>`、無ければ先頭)でパートナー画面を開き、`sessionStorage.multi_mgr`に担当者IDを置く。ヘッダーの下の`#multi-store-bar`(`renderMultiStoreBar`)のボタンで切り替える(担当店が`MSB_MAX_BUTTONS`=8より多いときは、エリアごとの一覧`#msb-select`から選ぶ。社員が巡回して補充を入力する用に全店の担当者を作れるよう、登録画面に「全店を選ぶ」を付けた、2026-11-18)。切り替え(`switchManagedStore`)は別店舗でログインし直すのと同じ手順(未保存のチェックシートを送る→`ensureSettingsScope('store:<id>')`→`showPage('store')`)で、見ていたタブのまま開き直す。
- **在庫移動**: バーの「在庫移動」から。今いる店舗から出す/今いる店舗へ受け取る×相手の担当店舗×商品(今いる店舗の取扱商品)×数量(バラの数)。GASの`recordInventoryTransfer`が①棚卸集計の`inventory_transfer`タブに1行②`inventory_delivery_auto`に「移動先 +数量」「移動元 −数量」の2行を書く。当月納品として合計されるので、棚卸の消費量・店舗タブ・月初発注・在庫推定は計算を変えずに移動を反映する。取り消し(`cancelInventoryTransfer`)は今月の分だけで、①に`cancelled_at`、②に逆の2行を追記する(行は消さない)。
- **注意**: GAS側にはログイン確認が無く、担当者IDと担当店舗の照合は入力ミス防止にすぎない(セキュリティの作り直しは別作業)。棚卸を送った後に移動を入れると、`inventory_log`の消費量は古いまま(納品済みボタンと同じ扱い)。練習モード(onboarding)には担当者の機能を入れていない。
- **どの店からでも送れる在庫移動**(2026-11-12〜、塩川さん「同一担当者じゃなくていい」): 発注タブの上の「🔁 在庫移動（ほかの店へ送る）」(`openStoreTransfer`)→商品・数量(バラ)・送り先の店・メモ→`sendInventoryTransfer`。送った店の当月納品に−(送った月)。受け取る店は画面を開いたとき「在庫移動が届いています」(`askIncomingTransfers`、「届きましたか？」のあと)→「受け取った」で`receiveInventoryTransfer`が受け取った店の当月納品に＋(押した月)。「まだ届いていない」はその日は聞かない(端末ごと`transfer_snooze_<店>`)。受け取られる前は送った店が取り消せる(`cancelSentInventoryTransfer`、−を戻す)。直営どうしだけ(FC店は原料に値段を付けないため。GAS `_isFcStore_`・画面 `REGIONS.fc`)。`inventory_transfer`の末尾に status(''=担当者の移動・その場で確定/移動中/受け取り済み/取り消し)・sent_by・received_at・received_by を足した(`_ensureTransferCols_`が見出しを書く)。移動中は今月・先月のファイルを探す(`_transferSheetIds_`)。送って3日たっても移動中なら毎朝`notifyOverdueTransfers_`が塩川用Botへ。管理画面「履歴 › 店舗間の在庫移動」で地域の今月・先月の移動と金額(単価×数)を見て、本部が代わりに受け取り済み・取り消しできる。担当者の「在庫移動」(上)はその場で確定のまま。

### 店舗巡回(管理者が店の画面に入る、2026-11-18〜)
- **しくみ**: 管理画面の業務タブ「店舗巡回」(`renderPatrolAdmin`、エリアのタブの店をボタンで並べる)→店を押すと`startPatrol`がその店の画面(チェックシートのタブ)を開く。社員が巡回して補充したときに、店ごとのパスワードで入り直さずに入力するため(ユーザー依頼)。通行証は管理者のままなので、どの店の操作もできる。
- 巡回中は sessionStorage `patrol='1'` と`site_authed_store`(開いている店)を置き、店の画面の上の帯(`_renderPatrolBar`、`renderMultiStoreBar`の先頭で分岐)で店を替える(`switchPatrolStore`、元の店の未保存分を送ってから)・「管理画面に戻る」(`endPatrol`)。管理画面を開くと(`showPage('admin')`)巡回の状態を消す。
- 巡回中は店の画面を開いたときの「業務開始の押し忘れ」「届きましたか？」「在庫移動が届いています」を出さない(`isPatrolMode`)。
- 複数店舗の担当者(下)でも同じことはできるが、管理者でログインする人はこちらが早い。

### ログインの確認(通行証、2026-10-17〜)
- **しくみ**: ログイン画面のパスワードを`login`(doPost、ロックを取らない)でGASが照合し、通行証(`token`)を返す。端末はsessionStorage `auth_t`に置き、`gasGet`/`gasPost`がすべての通信に`t`として付ける。中身は種類(admin/store/mgr/onb)・使える店舗・パスワードの指紋・期限12時間で、Script Properties `AUTH_SECRET`(初回に自動作成)で署名する。パスワードを変えると古い通行証は使えない。30分操作が無いと自動ログアウトする端末側の動きはそのまま。
- **判定**: `_authCheck_`(gas_backend.gs)。action ごとの区分は`AUTH_PUBLIC_ACTIONS`(認証なし: login・設定の読み込み・Bot用apiKey付き)/`AUTH_ONB_ACTIONS`(練習)/`AUTH_STORE_ACTIONS`(店舗IDが自分の範囲)/`AUTH_ANY_ACTIONS`(店舗の通行証なら可)で、どれにも無いactionは管理者かスクリプトの鍵だけ。**actionを足したら、どの区分かを必ず決めて一覧に足す**(足し忘れると管理者専用になり、パートナー画面から呼ぶと拒否される)。getOrdersは店舗・担当者なら自分の範囲の行だけ返す。
- **スクリプト**: Script Properties `PORTAL_SCRIPT_KEY`と同じ文字列を`scriptKey`に付ける(設定名の`key`とぶつからない名前)。selfcafe-automation の`scripts/portal_key.py`(%USERPROFILE%\.config\selfcafe\portal_script_key.txt)、このリポジトリの`scripts/bugreport.py`(環境変数`PORTAL_SCRIPT_KEY`か同じファイル)、`rollover-inventory-year.yml`(Secret `PORTAL_SCRIPT_KEY`)。止めているステラ取込みのスクリプトには付けていない(再開するなら`scriptKey`を足す)。
- **2段階の切り替え**: Script Properties `AUTH_ENFORCE`が`'1'`でない間は「確かめるが拒否しない」。違反はメインDBの`auth_log`シートに記録(同じaction・理由は10分に1回)、`?action=getAuthLog&scriptKey=...`で読める。`'1'`にすると拒否し、`getSettings`/`getStoreSettings`からパスワード類(store_passwords・admin_pin・onboarding_password、担当者のpassword)を外す。あわせて旧請求書アプリの口座・住所(`invoice_partners`、`AUTH_ADMIN_ONLY_SETTING_KEYS`)と商品の単価(`all_products`の`price`、本部の仕入値。FC店に卸値との差を見せないため)も外す(2026-10-18)。棚卸の単価・金額は`saveInventorySnapshot`が`all_products`の単価で計算し直す(商品設定に無い品だけ端末の値)。index.html のコード内の商品一覧には単価を書かない(公開リポジトリのため)。切り替えは`setAuthEnforce`(on=1/0、管理者かスクリプトの鍵)。デプロイ不要で戻せる。**2026-10-19 12:3x にユーザー指示で拒否を有効にした(AUTH_ENFORCE=1)**。直前の`auth_log`で鍵なしだったのは、通行証を持たない店舗端末(ログインし直しになる)と、selfcafe-automation の`buildAdhocApexOrder`のURL呼び出し(scriptKeyを付けるよう発注側のセッションに連絡済み)。有効化の直後に、公開の設定読み込みにパスワード類が無いこと・通行証なしは拒否・店舗の通行証は自店だけ・練習は決めたactionだけ・scriptKeyで管理者操作ができることを確認した。
- **店舗パスワードのルール**(2026-10-28〜、ユーザー決定): セルフカフェHPのお店のページのアドレスの最後の部分(https://selfcafe.jp/shop/<県>/<ここ>/)。忘れたらHPで確かめられるようにするため。店舗IDではなくHPの表記に合わせる(例: 中村日赤鳥居通=toriidori、太閤通駅=taikodorieki)。試験運用の20店を10/28に切り替え済み、ほかの店も順に切り替える。
- **管理者**: 予備の管理者パスワード(index.html の`SITE_PW`)とPINだけで管理画面に入る道は廃止(2026-10-17ユーザー決定)。管理者パスワードは`store_passwords.__admin__`で、管理画面「設定 › 店舗 › パスワード」の一番上で変える(変えると管理者の通行証はすべて無効になりログアウト)。管理者はログイン後`getSecretSettings`でパスワード一覧を読み、管理画面で確認・変更できる(担当者が忘れたときもここで確認する)。店舗パスワードの保存は1店舗分のマージ(`saveSettingMerge`)、丸ごと保存(`_syncStorePw`)は管理者として一覧を読んだ後だけ。
- **端末に残さない**: 前回のパスワードの自動入力(`last_login_pw`)はやめた(ブラウザのパスワード保存に任せる)。ログインの履歴(2026-11-05〜、複数の店を受け持つ人向け、ユーザー指示「Googleの検索履歴のように」「候補を押したらパスワードを入れて」): パスワード欄を押すと、**この端末で一度ログインした店**が下に一覧で出て、押すとそのままログインする(`renderLoginHistory`/`pickLoginHistory`、×で1件ずつ消せる)。localStorage `login_history`(新しい順12件)に店名・店舗ID・**店舗のパスワード**を残す(店舗のパスワードはHPの店のページのアドレスの末尾で人に見られてよい決まりのため。上の「端末に残さない」の例外)。担当者は残さず一覧にも出さない。管理者は、管理者でログインしたときに「この端末に覚えますか？」と聞き(1回断るとその端末では`admin_remember_declined`で聞かない)、OKのときだけ残して一覧に出す(2026-11-05 ユーザー依頼「管理者だけ何回も入力が必要」。自分専用の端末だけでOKにする)。履歴から選んでログインに失敗したら(パスワード変更など)、その候補を消して入力を頼む(`_loginFromHistory`)。押してもパスワードが入らない候補は分かりにくいので、過去の端末の記録から店を拾うことはしない(ユーザー選択。サーバーから店舗パスワードを取り寄せる案は、誰でも全店のパスワードを見られるようになるため不採用)。店舗の端末からはパスワード一覧・練習用パスワードを消す。発注データ(getOrders)はログイン後に通行証付きで読む(`_loadOrders`)。読み込みに失敗しても手元の発注データは消さない。

### 外部PC・Bot・clasp
- **80000785 PC**(前任者PC。現オーナーの作業PCで、「前任者」は引き継ぎ先から見た呼び名):
  - 2026-10-12に、ステラ取り込み2本・ポータル監視(`InternalPortalHealthWatchdog`)・会費ペイ用runner(`KaihipayActionsRunner`/`KaihipayRunnerWatchdog`)をすべて無効化した。このリポジトリの運用はPC非依存。
  - 遠隔での状態確認手段は無い(`selfcafe/pc-remote-ops`のrunnerは消えており、不要とオーナー判断で作り直さない。2026-10-06、7.4)。
- **タスク登録スクリプト**: `scripts/register_*.ps1`と`run_*.cmd`は`C:\Users\80000785`とUserIdを決め打ちしている。別PCへ移すときは書き換えが必要。PythonはPATHでなくフルパスで指定する。
- **Bot構成**:
  - 「社内ポータル通知」: 発注・業務開始・休み申請。2026-11-04 社長依頼で塩川用Bot(selfcafe-automation の gas/gbp-photo-bot、Bot 13233186)に統合: `sendLineWorksNotification`はまず塩川用Bot(action `portalNotify`、`GBP_PHOTO_BOT_URL`/`GBP_PHOTO_BOT_API_KEY`)に送信を頼み、送れなかったとき(塩川用Botがそのグループにいない等)だけ今まで通り「社内ポータル通知」Botで送る(`_sendViaOwnerBot_`)。鍵の差し替えは不要。塩川用Botを各通知グループ(`LW_CHANNEL_ID*`)に入れれば、そのグループから順に塩川用Botに切り替わる。送り先のグループは塩川用Bot側で「通知専用」(名指しとボタンだけ反応)になる。全グループが切り替わったら「社内ポータル通知」Botを外してよい。
  - 在庫差異検知Bot「佐藤テスト」: 1:1の`userId`宛。Script Propertiesは`LW_*_STOCK`。この1:1トークへの返信で任意期間を再調査できる。
  - バグ報告Bot: 6章。
  - 会費ペイ承認Bot・GBP承認Botは、別GASプロジェクト`kaihipay-gbp-approval-bot`にある(4章)。
- **手動clasp**:
  - `~/.clasprc.json`の枠は`default`=selfcafe001、`wdp`=wood.designpark2018(2026-12-24確認)。`default`が個人アカウントに上書きされたことがあるので、デプロイ前に`clasp show-authorized-user --user default`でselfcafe001かを確かめ、`--user default`を付ける。
  - 作業フォルダは`gas_backend.js`と`appsscript.json`の2ファイルだけにする。比較用コピーを残すと`const`の重複宣言で本番全体が壊れる。
  - `clasp run`は使えないので、トリガー登録などはApps Scriptエディタから手で実行する。

### 保留・却下が確定した案
- **棚卸ログの店舗別分割**(2026-08-01に着手合意→2026-10-05、当面はテスト運用中の棚卸集計スプレッドシートのまま扱い、実施するかは引き継ぎ先に委ねると決定。HANDOVER.md 4-9): `inventory_log`を店舗ごとのシートに分ける案。
  - トレードオフ: 全店舗集計が重くなる。対案として、全店舗集計を店舗ごとの金額・原価率サマリーに簡略化する案がある。
  - 着手前に詰めること: ①シートの命名規則 ②集計方針 ③既存データの移行手順。あわせて、棚卸集計スプレッドシートの「仮運用」前提が変わっていないか確認する。
- **フレーバー統合**(却下確定、2026-09-05): 味ごとの商品を1つにまとめる案。発注数の計算に味ごとの在庫・消費量が要るため、再検討しない。
