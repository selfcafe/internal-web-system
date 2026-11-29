// ============================================================
// セルフカフェ社内ポータル - Google Apps Script バックエンド
// ============================================================
// ⚠️ このファイル内の *_SHEET_ID 定数（SHEET_ID/INVENTORY_SHEET_ID/MANUAL_DELIVERY_SHEET_ID/
// DELIVERY_HISTORY_SHEET_ID）は全て空文字のまま維持すること。本リポジトリはGitHub公開リポジトリのため、
// 実IDは絶対にここへコミットしない。実IDはApps Scriptエディタ側（本番デプロイ環境）にのみ設定する。
// 【設定】デプロイ前に以下2行を入力してください
const SHEET_ID        = '';  // GoogleスプレッドシートのID
// 画像保存用DriveフォルダのID。フォルダ自体の共有設定を「リンクを知っている全員：閲覧者」に
// している（2026-08-12）ため、このフォルダ内に新しく作るファイルは何もしなくても
// リンクで閲覧可能になる。非公開にしたいファイルは絶対にこのフォルダへ保存しないこと（別フォルダを使う）
const IMAGE_FOLDER_ID = '1adg7TQIYXSkWIo19ohVo93raDY2HsTW_';
// 棚卸完了の送信先（別Driveの「棚卸集計」スプレッドシート、この実行アカウントに編集権限で共有しておくこと）
const INVENTORY_SHEET_ID = '';  // 棚卸集計スプレッドシートのID
// 棚卸集計スプレッドシートは店舗数の増加・データ蓄積に伴い1年ごとに新規ファイルへ切り替える運用を
// 予定している(2026-09-12、ユーザー確認済み)。切り替えた年の最初の期間(例: 翌年1月分)は「前期間」
// (前年12月分)が旧ファイル側にしか存在しないため、年をまたぐ「前期間」読み取り(期首在庫の自動入力・
// 前月比較の異常検知・「先月の棚卸を見る」)だけ自動的に旧ファイルへフォールバックさせる仕組み
// (_inventorySheetIdForPeriod_/getInventoryHistory参照)。
// 【設定】新しい年のファイルへ切り替える際、旧INVENTORY_SHEET_IDの値をここに追加してから
// INVENTORY_SHEET_ID自体を新ファイルのIDに差し替えること。実IDは他の*_SHEET_ID定数と同じく
// このリポジトリには絶対にコミットしない(空のプレースホルダーのまま維持、本番Apps Scriptエディタ側にのみ設定)。
const INVENTORY_SHEET_ID_ARCHIVE = {
  // '2026': '',  // 例: 2027年に新ファイルへ切り替える際、2026年分の旧INVENTORY_SHEET_IDをここに追加する
};
// 🔁【年またぎ対応チェックリスト、2026-09-12】このスプレッドシート(INVENTORY_SHEET_ID)配下に
// 新しい機能・新しいシートを追加するたびに、年をまたいでも動き続けるよう以下を確認すること
// (棚卸本体だけでなくstera_daily_sales/在庫差異検知等、後から追加した機能すべてに同じ考え方を適用済み。
// 詳細な実例は各関数のコメント、シミュレーション検証はscratchpad/year_boundary_sim.js参照——
// セッションが替わって手元に無い場合は、この設計思想に沿って同等のテストを再構築すればよい)。
// 1. periodLabel("2026-07"等)でデータを引く/書く機能 → 生の`SpreadsheetApp.openById(INVENTORY_SHEET_ID)`
//    ではなく`SpreadsheetApp.openById(_inventorySheetIdForPeriod_(periodLabel))`を使う(読み書き両方)。
//    店舗タブ・全店舗棚卸集計等、periodLabelで書き込み先が決まるものは特に注意——現行ファイル固定のまま
//    書くと、年をまたいだ期間のデータが旧ファイル側の同名タブと分裂する。
// 2. 日付範囲(fromDateExclusive/toDateInclusive、stera_daily_salesのような日次蓄積シート)で読む機能 →
//    `_steraSheetIdsForRange_(from, to)`で対象ファイル一覧を求め、全ファイル分を合算する
//    (getSteraDailyTotal_/getSteraStockEstimate参照)。
// 3. 新しいシートを開くヘルパー(getXxxSheet_的なもの)は、getInventorySheet/getSteraDailySheet_/
//    getDeliveryAutoSheetと同じく`sheetId`引数を取り、省略時はINVENTORY_SHEET_ID(現行ファイル)を
//    デフォルトにする——1・2のような年をまたぐ呼び出し側から後で渡せるようにしておく。
// 4. 「その店舗の直近の実績を探す」系(getLatestConsumptionByCode/getSteraStockEstimate) →
//    現行ファイルに何も無ければアーカイブの新しい年から順にフォールバックする(店舗がまだ今年
//    棚卸を1件も送っていないケース対応)。ただし現行・全アーカイブいずれにも無い場合
//    (新規店舗で本当にデータが存在しない)は、それ以上の無駄な全ファイル読み取りをせず
//    早期returnすること(2026-09-12、getSteraStockEstimateで実際に無駄読みが発生し修正済み)。
// 5. 逆に対応不要なもの: その日/現在の状態だけを持つ「today限定」シート(stera_realtime_today等)、
//    使い捨てで毎回まるごと上書きする「使い捨てスナップショット」タブ(ステラ注文詳細等)、
//    現在の設定・ルールを持つだけの管理系タブ(発注ルール等)、店舗タブへの一発移行・掃除用の
//    管理者ツール関数——これらは意図的に現行ファイル固定のままでよい。
// 実装後は年またぎシナリオ(店舗が旧年にはデータがあり今年はまだ無い/新規店舗で旧年に一切データが
// 無い、の両方)を上記シミュレーション手法で演算確認してから本番反映すること。
// 月初納品分など、アプリを通さず本部が直接手配・受領した納品を本部が手入力するスプレッドシート
// （棚卸集計とは別。この実行アカウントに編集権限で共有しておくこと。列は「期間ラベル/店舗ID/商品コード/数量」）
const MANUAL_DELIVERY_SHEET_ID = '';  // 手動納品入力スプレッドシートのID
// 発注を「納品済み」にした際の履歴ログ専用スプレッドシート（2026-07-18追加）。メインのSHEET_ID側は
// 過去に複数回の事故（部署マスター誤上書き、注文データの巻き戻り削除、設定の競合消失）を起こしている
// ため、消えては困る履歴ログはあえて別ファイルに分離する（この実行アカウントに編集権限で共有しておくこと）
const DELIVERY_HISTORY_SHEET_ID = '';  // 発注履歴スプレッドシートのID
// バグ報告(bug_reports/bug_report_comments)専用スプレッドシート(2026-09-19追加)。ユーザーの
// 「データ量が増えても本番のメインDBに影響してほしくない・人が直接触るリスクを避けたい」との
// 要望により、メインのSHEET_IDから分離した。provisionBugReportSheet_()で既存データを含めて
// 新規作成し、このIDに切り替えてから使う(切替後はSHEET_ID側の元タブは手動で削除してよい)
const BUGREPORT_SHEET_ID = '';  // バグ報告専用スプレッドシートのID

const SHEET_ORDERS     = 'orders';
const SHEET_SETTINGS   = 'app_settings';
const SHEET_LOST       = 'lost_items';
const SHEET_CHECKSHEET = 'checksheet_data';
const SHEET_INVENTORY  = 'inventory_log';
const SHEET_ATTENDANCE = 'attendance';
// app_settingsの上書き前の値を追記専用で残しておく履歴ログ。2026-07-14に消耗品カテゴリの
// 商品データが保存の競合で丸ごと消え、Google Driveの古いコピーから手作業で復旧する羽目に
// なったため追加。以後は同じ事故が起きても最新の履歴行から直前の値をすぐ確認・復元できる
const SHEET_SETTINGS_HISTORY = 'settings_history';
const SETTINGS_HISTORY_COLS = ['timestamp', 'key', 'old_value'];
// 円表示の数値書式(棚卸集計シートの金額列など)。2026-10-05に請求書機能を削除した際、INVOICE_YEN_FORMATから改名
const YEN_FORMAT = '¥#,##0';

const ORDER_COLS = [
  'id','store_id','group_id','product','label','qty','actual_qty','unit',
  'case_unit','unit_mode','note','locked','is_new','request_date','order_date',
  'delivery_date','created_at','denied','image_url','actual_unit_mode'
];
const LOST_COLS = ['id','store_id','found_date','note','image_url','added_at'];
// マシン庫内点検写真（5カテゴリ：フィルター正面/カップ庫内/原料タンク/庫内全体/フィルター残り）。
// 店舗によってマシン台数が異なり(1台〜複数台)、カテゴリごとに台数分の写真が必要なため、
// 固定列ではなくphotos_json列に{カテゴリキー:[url,...]}のJSONで可変枚数を保持する
const SHEET_MACHINE_PHOTOS = 'machine_photos';
const MACHINE_PHOTO_COLS = ['id','store_id','machine_index','uploaded_at','photos_json'];
// 発注を「納品済み」にした際のログ。1回の操作で1行追加（append-onlyのログシート、
// ordersのような全件削除→再送信はしない。自動削除もしない——消えては困る記録のため）
const SHEET_DELIVERY_HISTORY = 'delivery_history';
const DELIVERY_HISTORY_COLS = [
  'id','store_id','group_id','product','label','qty','actual_qty','unit',
  'case_unit','unit_mode','actual_unit_mode','note','request_date','order_date',
  'delivery_date','delivered_at'
];
// 店舗×年月で1行、その月の日別データはJSON文字列として1セルに保存する
// （日ごと・項目ごとに行を分けると増え続けて管理しづらいため、月単位でまとめる）
const CHECKSHEET_COLS = ['store_id','period_label','data','updated_at'];
// 店舗×年月×商品で1行。同じ店舗×年月で再送信した場合はその行を上書きする
// anomaly_noteは2026-07-15追加。daily_count/matchedは2026-07-10に一旦廃止したものを
// 2026-07-21に「盗難・カウントミスの早期発見用に本部側の記録としても残したい」との要望で復活。
// いずれも既存の運用中シートには自動で列が増えないため、migrateInventoryColumns()で末尾に追加する
// （列の並び順を変えると位置ズレで既存データが壊れるため、新規列は必ずINVENTORY_COLSの末尾に足すこと）
// label列は2026-07-28に削除（product列との重複——PRODUCTS配列は全商品でlabel:nameと同値を入れて
// いるだけで実質常に同じ値だったため、product側だけ残した。既存シートのE列(label)は
// removeInventoryLabelColumn()のワンショット移行で物理削除済み・削除する必要がある）
const INVENTORY_COLS = ['period_label','store_id','code','product','open_stock','delivery','end_stock','consumption','disposed_qty','price','amount','remarks','updated_at','anomaly_note','daily_count','matched','store_type'];
// シート上の見出し表示専用（INVENTORY_ROLLUP_HEADERS_JAと同じパターン）。INVENTORY_COLSと同じ順序・
// 同じ長さを保つこと——列の読み書きはヘッダーのテキストではなく、この配列の「位置」を正として行う
// （新規列は必ずINVENTORY_COLSの末尾に足す運用のため、物理的な列位置と宣言順は常に一致する前提）。
// 2026-07-28、見出しを日本語表示に変更（inventory_log本体もこの前提で書き換えたため対象に含めた）
const INVENTORY_HEADERS_JA = ['期間','店舗ID','商品コード','商品名','期首在庫','当月納品','期末在庫','消費量','処分数量','単価','期末在庫額','備考','更新日時','異常メモ','デイリーカウント','一致','店舗区分'];
// 出勤打刻ログ。1回の打刻で1行追加（append-onlyのログシート、ordersのような全件削除→再送信はしない）
const ATTENDANCE_COLS = ['id','store_id','name','clocked_at','lat','lng','within_range'];
// 基準座標からこの距離(m)以内なら出勤OKと判定する（全店舗共通の固定値、2026-07-15確定）
const ATTENDANCE_THRESHOLD_M = 300;
// 休み申請ログ。1回の申請で1行追加（append-only、承認ステップなしで即時確定）
const SHEET_ATTENDANCE_LEAVE = 'attendance_leave';
const ATTENDANCE_LEAVE_COLS = ['id','store_id','name','leave_date','submitted_at'];
// 初めての人向けガイダンス(練習モード)の章ごとの修了記録(2026-10-16)。練習中の操作は端末内だけで
// 完結し本番には送らないが、修了の記録だけはここに残して管理者画面の「受講状況」で見る
const SHEET_ONBOARDING = 'onboarding_log';
const ONBOARDING_COLS = ['id','name','store_id','chapter','chapter_title','completed_at','device_id'];

// バグ報告・修正依頼掲示板（2026-09-15追加）。issue1件=bug_reportsの1行、スレッドの
// コメント・返信・ステータス変更ログはbug_report_commentsにissue_idで紐づく別行として追記する
// （ステータス変更もposter_type='system'の1行として追記し、対応履歴を別テーブルを持たずに
// スレッド表示だけで自然に見える化する設計。[[project_portal_bug_report_board]]参照）
const SHEET_BUGREPORT = 'bug_reports';
// 2026-09-25: 報告番号(no/report_no)をシートの左端に置くため、このシート2枚への書き込みは
// 全て_appendRowByHeaders_(ヘッダー名で列を引く)にした。シート上の列の並びはこの配列の順番と
// 一致していなくてよい(この配列は空シートに最初のヘッダーを書く時の順番としてだけ使う)
const BUGREPORT_COLS = ['no','id','store_id','store_name','kind','content','poster_type','poster_name','status','created_at','updated_at','image_urls','lineworks_user_id'];
const SHEET_BUGREPORT_COMMENTS = 'bug_report_comments';
const BUGREPORT_COMMENT_COLS = ['report_no','id','issue_id','poster_type','poster_name','store_id','text','created_at'];
// バグ報告Botの管理者(LINE WORKSから返信・ステータス変更できる人)一覧(2026-09-25追加)。
// 行を足す/消すだけで管理者を追加・解除できるよう、Script Propertiesではなくシートで持つ。
// 1行も登録が無い場合だけ、従来のLW_USER_ID_BUGREPORT(1人)を管理者として扱う
const SHEET_BUGREPORT_ADMINS = '管理者';
const BUGREPORT_ADMIN_COLS = ['name','lineworks_user_id','memo'];
// bug_reportsタブでこの列に文字を書くと、その報告への管理者返信として記録・通知して空欄に戻す
// (onBugReportSheetEditトリガー、2026-09-25追加)。BUGREPORT_COLSの末尾より後ろに置く
const BUGREPORT_REPLY_INPUT_COL = 'reply_input';

// 業務連絡（管理者が作成・公開するお知らせ。2026-09-18追加）。scopeは'all'または
// _areaForStore_()が返すエリア名(AREA_STORES参照)をカンマ区切りで保持する
const SHEET_ANNOUNCEMENTS = 'announcements';
const ANNOUNCEMENT_COLS = ['id','title','body','publish_date','scope','status','created_at','updated_at'];

// エリア別店舗ID（デフォルト割り当て。フロントのREGIONS定数と同じ内容。管理者が「店舗管理」画面の
// 「店舗のエリア変更」で個別に上書きした場合は、app_settingsの'store_regions'キー(_areaForStore_内で
// 参照)の方が優先される——このデフォルト自体は基本的に変わらないため、_areaForStore_を通さない
// 単純な用途(通知グループ振り分け以外)ではこのまま直接参照してよい）
const AREA_STORES = {
  '東海': ['sasashima','chikusa','gokiso','tsurumai','kamisawa','nakamura_nisseki','midori_kofubutsu','sakurayama','akatsuka','shin_moriyama','tokoname','hamamatsu','sakae','rokubanchou','nonami','seto_iwayadou','nagakute','meieki_nishi','nadia_sakae','aratamabashi','sako','hotei','kamejima','nakamura_torii','taikodori','kouta','hibino','hoshigaoka','ikeshita','toyota','hara','fujigaoka','gifu_kitagata','narumiyamashita','kisomisaki'],
  '関西': ['tenma','higashiosaka','aikawa','minami_morimachi','abeno','tanimachi9','moriguchi','taishibashi','kyobashi_kita','shinsaibashi','kishi','umeda','kami_shinjyo','osaka_hirano','hikone','aeon_higashiosaka','gamo4','tenmabashi_kita','tsurumi_yokozutsumi'],
  '関東': ['inzai','otsuka','sugamo','umejima','shibuya','kamisato'],
  // 2026-08-24追加。関東ニッカ・FC・業務委託は、既存の東海/関西/関東とは別の新規カテゴリ
  // (関東ニッカは既存の「関東」とは別物——リネームではない、ユーザー明示)。フロントのREGIONS定数と
  // 同じ内容(詳細はそちら側のコメント参照)。新宿西口店(shinjuku_fc)は関東からFCへ移動。
  // 千歳烏山はメニュー表記が「ニッカ関東ニッカカフェデフォルト」のため関東ニッカへ、天満橋北(大阪)は
  // 関西へ、盛岡駅前・盛岡大通(岩手、地理的にはどのエリアにも属さない)はFCとして追加
  '関東ニッカ': ['chitose_karasuyama', 'waseda'],
  'FC': ['shinjuku_fc', 'morioka_ekimae', 'morioka_odori', 'gamagori', 'kariya', 'tottori_ekimae'],
  '業務委託': []
};
// フロントのREGIONS定数のid('tokai'/'kansai'/'kanto'/'kanto_self'/'fc'/'gyomu_itaku')→日本語ラベルの対応
// （store_regions設定の値はid形式のため）
const REGION_ID_LABEL_ = { tokai: '東海', kansai: '関西', kanto: '関東', kanto_self: '関東ニッカ', fc: 'FC', gyomu_itaku: '業務委託' };

// 店舗ID改名の後方互換エイリアス(旧ID→新ID)。2026-08-04、御器所の店舗IDを
// 誤読み"gokaiso"から正しい"gokiso"へ改名した際に追加。各シートに既に書き込み済みの
// 過去データ(store_id列)は書き換えていないため、旧IDのまま残っている行を新IDと
// 同一店舗として扱えるよう、sheetRows()で読み込む際にstore_id列をここで正規化する。
// 2026-08-18、新瑞橋・栄生・鶴舞・鳴海山下の誤読みIDも同様に改名したため追加
// (migrateStoreIdRenames()で既存データ自体も新IDへ書き換え済みだが、旧IDを覚えている
// 端末のキャッシュ・ブックマーク等からの送信に備えてエイリアスは残す)。
const STORE_ID_ALIASES = {
  gokaiso: 'gokiso',
  shinmizuhashi: 'aratamabashi',
  eisei: 'sako',
  tsuruma: 'tsurumai',
  narumi: 'narumiyamashita',
};
function _normalizeStoreId_(id) {
  const key = String(id);
  return Object.prototype.hasOwnProperty.call(STORE_ID_ALIASES, key) ? STORE_ID_ALIASES[key] : id;
}

// STORE_ID_ALIASESに登録した旧ID→新IDの改名を、既存データ(店舗ID改名前に書き込まれた行)
// 自体にも反映するワンショット移行関数(2026-08-18)。メインスプレッドシート(SHEET_ID)と
// 棚卸集計スプレッドシート(INVENTORY_SHEET_ID)の両方について、全シートを走査し「store_id」
// という見出しの列を持つシートだけを対象に、値がSTORE_ID_ALIASESのキーと一致するセルを
// 新IDへ書き換える。個別の関数(saveOrders/saveChecksheetData/inventory_log関連等)を
// 1つずつ直すのではなく、シート側のデータを新IDに揃えてしまうことで、店舗IDで生の文字列
// 比較をしている箇所すべてを一括で正しく動くようにする狙い。store_id列自体を縦結合(merge)
// しているシートは今のところ無いことを確認済み(結合されているのはremarks/updated_at/期間列)。
// 何度実行しても安全(既に新IDになっている行は変更されない)。
// ?action=migrateStoreIdRenames で実行。
function migrateStoreIdRenames() {
  // store_id列を持ちうる全スプレッドシートを対象にする(MANUAL_DELIVERY_SHEET_IDは
  // 現状未設定=空文字のため、設定済みのIDだけに絞る)
  const spreadsheetIds = [SHEET_ID, INVENTORY_SHEET_ID, DELIVERY_HISTORY_SHEET_ID, MANUAL_DELIVERY_SHEET_ID, BUGREPORT_SHEET_ID].filter(Boolean);
  const summary = [];
  spreadsheetIds.forEach(ssId => {
    const ss = SpreadsheetApp.openById(ssId);
    ss.getSheets().forEach(sheet => {
      const lastRow = sheet.getLastRow(), lastCol = sheet.getLastColumn();
      if (lastRow < 2 || lastCol < 1) return;
      const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
      const sidCol = headers.indexOf('store_id') + 1; // 1-based、無ければ0
      if (sidCol < 1) return;
      const range = sheet.getRange(2, sidCol, lastRow - 1, 1);
      const values = range.getValues();
      let changed = 0;
      const newValues = values.map(row => {
        const v = String(row[0]);
        if (Object.prototype.hasOwnProperty.call(STORE_ID_ALIASES, v)) { changed++; return [STORE_ID_ALIASES[v]]; }
        return row;
      });
      if (changed > 0) {
        range.setValues(newValues);
        summary.push({ spreadsheetId: ssId, sheet: sheet.getName(), changed });
      }
    });
  });
  summary.push(..._migrateStoreIdAliasesInSettings_());
  return { ok: true, summary };
}

// シートのstore_id列だけでなく、app_settingsに保存されたstoreIdキーのJSON設定
// (店舗ごとにdict/arrayでキー・値を持つもの)にも旧ID→新IDの改名を反映する(2026-08-24追加)。
// 2026-08-18の改名時にこちらを見落としていたため、対象5店舗の店舗ログインパスワード
// (store_passwords)をはじめ複数の設定が長期間旧IDのまま参照できなくなっていた
// (パスワード欄には旧IDの値が残るが、実際のログイン照合は新IDで行われないため
// 「パスワードが違う」「間違った店舗にログインする」といった形で表面化する)。
// dict形式は新IDに既に値があれば新IDを優先して残し(上書きしない)、無ければ旧IDの値を
// 新IDへ移す。array形式は旧IDを新IDに置き換えて重複を除く。何度実行しても安全。
const STORE_KEYED_SETTINGS_DICT_ = [
  'store_passwords', 'store_regions', 'store_product_cfg', 'store_checksheet_cfg',
  'machine_photo_machine_counts', 'reorder_targets', 'attendance_staff_list',
  'attendance_staff_schedule', 'attendance_store_coords', 'attendance_store_default_schedule',
];
const STORE_KEYED_SETTINGS_ARRAY_ = [
  'machine_photo_disabled_stores', 'attendance_enabled_stores', 'deleted_stores',
];
function _migrateStoreIdAliasesInSettings_() {
  const rows = getSettings();
  const byKey = {};
  rows.forEach(r => byKey[r.key] = r.value);
  const summary = [];

  STORE_KEYED_SETTINGS_DICT_.forEach(key => {
    const raw = byKey[key];
    if (!raw) return;
    let obj;
    try { obj = JSON.parse(raw); } catch (e) { return; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    let changed = 0;
    Object.keys(STORE_ID_ALIASES).forEach(oldId => {
      if (!Object.prototype.hasOwnProperty.call(obj, oldId)) return;
      const newId = STORE_ID_ALIASES[oldId];
      if (!Object.prototype.hasOwnProperty.call(obj, newId)) obj[newId] = obj[oldId];
      delete obj[oldId];
      changed++;
    });
    if (changed > 0) {
      saveSetting(key, JSON.stringify(obj));
      summary.push({ setting: key, renamed: changed });
    }
  });

  STORE_KEYED_SETTINGS_ARRAY_.forEach(key => {
    const raw = byKey[key];
    if (!raw) return;
    let arr;
    try { arr = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(arr)) return;
    let changed = 0;
    const mapped = arr.map(v => {
      if (Object.prototype.hasOwnProperty.call(STORE_ID_ALIASES, v)) { changed++; return STORE_ID_ALIASES[v]; }
      return v;
    });
    const deduped = [...new Set(mapped)];
    if (changed > 0 || deduped.length !== arr.length) {
      saveSetting(key, JSON.stringify(deduped));
      summary.push({ setting: key, renamed: changed });
    }
  });

  return summary;
}

// 棚卸集計スプレッドシート内の店舗タブ(例:「渋谷神南」)を、エリアごとに色分け・グループ化して
// 並べるための設定(2026-08-01、ユーザーから「エリアごとに分けたい、新しい店舗ほど後ろに来て
// ほしい」と依頼を受け追加)。AREA_STORESの並び順(東海→関西→関東、各エリア内は追加された順)を
// そのままタブの正準な並び順として使う——stores.js自体が新規店舗をエリアごとの末尾に追記していく
// 運用のため、この並び順が自然と「新しい店舗ほど後ろ」になる。
// 2026-08-24、関東ニッカ/FC/業務委託を新規カテゴリとして追加(いずれも現時点で0〜1店舗)。
// 色分けの都合上ここに含めるが、実際の並び順・色付けは各エリアの店舗数に応じて自然に反映される
const AREA_TAB_COLORS = { '東海': '#93c47d', '関西': '#6fa8dc', '関東': '#f6b26b', '関東ニッカ': '#f1c232', 'FC': '#c27ba0', '業務委託': '#8e7cc3' }; // 緑/青/オレンジ/黄/ピンク/紫
function _storeTabCanonicalOrder_() {
  return [].concat(AREA_STORES['東海'], AREA_STORES['関西'], AREA_STORES['関東'], AREA_STORES['関東ニッカ'], AREA_STORES['FC'], AREA_STORES['業務委託']);
}
// タブの色分け専用の軽量エリア判定。_areaForStore_()とは意図的に別実装——_areaForStore_()は
// 店舗管理画面でのエリア上書き(_storeRegionOverrides_→getSettings())を反映するため、無関係な
// メインスプレッドシート(SHEET_ID、棚卸集計とは別ファイル)を毎回丸ごと開いてapp_settingsを
// 読みに行ってしまう。2026-08-01、これが原因で棚卸完了の応答が数秒遅くなっていたことが判明
// (buildStoreInventorySheet全体で4〜6秒、うちこの部分だけで約1〜2秒)。タブの色は見た目の
// 整理用途でしかなく、店舗管理画面でのエリア変更に厳密に追従する必要は薄いと判断し、
// AREA_STORESの静的な既定値だけを見る軽量版に切り替えた(コスト高いgetSettings()呼び出しを回避)。
function _defaultAreaForStore_(storeId) {
  for (var areaName in AREA_STORES) {
    if (AREA_STORES[areaName].indexOf(String(storeId)) >= 0) return areaName;
  }
  return null;
}
// 棚卸集計スプレッドシート内の「店舗タブ」だけを対象に、エリア別の色を付け、正準な並び順に揃える。
// 全店舗棚卸集計・棚卸未提出店舗・inventory_log等の非店舗タブは対象外(現在の並びのまま触らない)。
// 既に正しい位置にあるタブはmoveActiveSheetを呼ばない(不要なAPI呼び出しを避ける、
// [[feedback_proactive_perf_flagging]]参照)。buildStoreInventorySheetから毎回呼ばれる想定に加え、
// 既存の店舗タブへ一括で反映するための?action=reorderStoreTabsとしても呼べる
function _applyStoreTabOrderAndColors_(ss) {
  const canonicalOrder = _storeTabCanonicalOrder_();
  const names = _storeNames_();
  const nameToId = {};
  Object.keys(names).forEach(id => { nameToId[names[id]] = id; });

  const sheets = ss.getSheets(); // 1回だけ取得(以前は2回呼んでいた無駄を削減)
  const utilityCount = sheets.filter(sh => !nameToId[sh.getName()]).length;
  const storeEntries = sheets
    .filter(sh => nameToId[sh.getName()])
    .map(sh => ({ sheet: sh, id: nameToId[sh.getName()] }));

  storeEntries.sort((a, b) => {
    const ia = canonicalOrder.indexOf(a.id); const ib = canonicalOrder.indexOf(b.id);
    return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
  });

  storeEntries.forEach((entry, i) => {
    const area = _defaultAreaForStore_(entry.id);
    if (area && AREA_TAB_COLORS[area]) entry.sheet.setTabColor(AREA_TAB_COLORS[area]);
    const targetPos = utilityCount + i + 1; // 1-based
    if (entry.sheet.getIndex() !== targetPos) {
      ss.setActiveSheet(entry.sheet);
      ss.moveActiveSheet(targetPos);
    }
  });
}
// 既存の店舗タブすべてに一括反映するためのワンショット関数。?action=reorderStoreTabsで実行。
// 新規店舗が今後buildStoreInventorySheetで作られる際は自動的にこの処理が走るため、これは
// 「今すでにあるタブ」に遡って反映するための一度きりの手動実行用
function reorderStoreTabs() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  _applyStoreTabOrderAndColors_(ss);
  return { ok: true };
}

// 店舗名マスタ。手動複製で二重管理にせず、GitHub Pagesで公開されているstores.js(フロントの
// 共有ファイル)を都度UrlFetchAppで取得・パースして使う——stores.js側を直せば自動的に反映される。
// 1回の実行(doGet/doPost/トリガー呼び出し)内ではメモリ変数でキャッシュし、何度呼ばれても
// 取得は1回だけにする。さらに実行をまたいだ分はCacheServiceで60秒だけ共有する
// （2026-08-12、getMachinePhotoStatus等が同時アクセスの多いタイミングで毎回GitHub Pagesへ
// 外部fetchし直しており、遅延・失敗の一因になっていたため追加。新規店舗追加の反映が
// 最大60秒遅れる可能性はあるが、頻度が低いため許容——60秒より長いとズレが気になるとの判断）。
// 取得・パースに失敗した場合（GitHub Pagesの一時的な障害等）は店舗名なし(IDのみ)にフォールバック
// し、通知自体は従来通り送る（名前解決の失敗で通知が止まらないようにする）
const STORES_JS_URL = 'https://selfcafe.github.io/internal-web-system/stores.js';
const STORE_NAMES_CACHE_KEY = 'store_names_v1';
let _cachedStoreNames = null;
function _storeNames_() {
  if (_cachedStoreNames) return _cachedStoreNames;
  const cache = CacheService.getScriptCache();
  const cached = cache.get(STORE_NAMES_CACHE_KEY);
  if (cached) { try { _cachedStoreNames = JSON.parse(cached); return _cachedStoreNames; } catch (e) {} }
  try {
    const text = UrlFetchApp.fetch(STORES_JS_URL, { muteHttpExceptions: true }).getContentText();
    // stores.jsは "const STORES = {...};" という単純なJS定義のみのファイル（信頼できる自リポジトリ）
    // なので、Functionコンストラクタでその場限りの関数スコープとして実行しSTORESだけを取り出す
    _cachedStoreNames = new Function(text + '; return STORES;')();
    try { cache.put(STORE_NAMES_CACHE_KEY, JSON.stringify(_cachedStoreNames), 60); } catch (e) {}
  } catch (e) {
    console.error('stores.js取得に失敗、店舗名なしで通知します:', e.message);
    _cachedStoreNames = {};
  }
  return _cachedStoreNames;
}
// LINE WORKS通知メッセージ用：店舗IDに、分かっていれば店舗名を添えた表示用文字列を返す
// （未知のID・custom_stores等でstores.jsに無い店舗、または取得失敗時はIDのみ返す）
function _storeIdLabel_(storeId) {
  const nm = _storeNames_()[storeId];
  return nm ? storeId + '（' + nm + '）' : String(storeId);
}
// FC(フランチャイズ)店舗かどうかの判定（2026-07-25、棚卸集計スプレッドシートのstore_type列用）。
// 2026-08-24、AREA_STORES['FC']への所属で判定するよう変更(店舗管理のFC区分が正になったため)。
// 以前は表示名が「FC 」で始まるか/店舗IDが"_fc"で終わるかという命名規則で判定していたが、
// FC区分に店舗が増えた際(盛岡駅前・クラスポ蒲郡等、名前にもIDにも"FC"を含まない)に
// 判定漏れするため廃止した。店舗のエリア上書き(store_regions)でFCへ移した場合も正しく判定される
// よう_areaForStore_と同じ考え方(上書き優先)にする。該当なしは直営扱い。
function _isFcStore_(storeId) {
  return _areaForStore_(storeId) === 'FC';
}

// ----------------------------------------------------------------
// エントリーポイント
// ----------------------------------------------------------------

function doGet(e) {
  try {
    const a = e.parameter.action;
    // doPost側と同じ理由で、GET経由のstoreIdも旧ID→新IDへ正規化する(STORE_ID_ALIASES参照)
    if (e.parameter.storeId) e.parameter.storeId = _normalizeStoreId_(e.parameter.storeId);
    let result;
    if      (a === '_peekMainSheetTabByGid') result = _peekMainSheetTabByGid_(Number(e.parameter.gid), Number(e.parameter.rows) || 5);
    else if (a === '_listTriggers') result = _listTriggers_();
    else if (a === '_provisionDeliveryHistorySheet') result = _provisionDeliveryHistorySheet_();
    else if (a === '_debugSteraSalesHistory') result = _debugSteraSalesHistory_(e.parameter.storeId, e.parameter.product, e.parameter.days);
    else if (a === '_debugWaterStockMismatch') result = _debugWaterStockMismatch_(e.parameter.storeId, e.parameter.product);
    else if (a === 'getOrders')         result = getOrders();
    else if (a === 'getSettings')       result = getSettings();
    else if (a === 'getStoreSettings')  result = getStoreSettings(e.parameter.storeId);
    else if (a === 'getLostItems')      result = getLostItems(e.parameter.month, e.parameter.storeId);
    else if (a === 'getChecksheetData') result = getChecksheetData(e.parameter.storeId);
    else if (a === 'getSteraStockEstimate') result = getSteraStockEstimate(e.parameter.storeId);
    else if (a === 'getSteraProductGroups') result = getSteraProductGroups();
    else if (a === 'getInventoryHistory') result = getInventoryHistory(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'getLatestConsumptionByCode') result = getLatestConsumptionByCode(e.parameter.storeId);
    else if (a === 'getInventoryDeliveryAuto') result = getInventoryDeliveryAuto(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'getInventoryDeliveryManual') result = getInventoryDeliveryManual(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'getInventoryTabData')       result = getInventoryTabData(e.parameter.storeId, e.parameter.periodLabel, e.parameter.prevPeriodLabel);
    else if (a === 'geocodeStoreAddress')       result = geocodeStoreAddress(e.parameter.query);
    else if (a === 'migrateOrderColumns')       result = migrateOrderColumns();
    else if (a === 'migrateInventoryColumns')   result = migrateInventoryColumns();
    else if (a === 'migrateStoreIdRenames')     result = migrateStoreIdRenames();
    else if (a === 'setupInventoryDisposedHighlight') result = setupInventoryDisposedHighlight();
    else if (a === 'provisionNewInventorySheet') result = provisionNewInventorySheet(e.parameter.label);
    else if (a === 'provisionBugReportSheet')   result = provisionBugReportSheet_();
    else if (a === 'seedBugReportSheetGuide')   result = seedBugReportSheetGuide_();
    else if (a === 'setupBugReportSheetTrigger') result = setupBugReportSheetTrigger();
    else if (a === 'buildInventoryRollup')      result = buildInventoryRollup(e.parameter.periodLabel);
    else if (a === 'buildStoreInventorySheet')  result = buildStoreInventorySheet(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'buildReorderTestPlaySheet') result = buildReorderTestPlaySheet(e.parameter.storeId);
    else if (a === 'processMonthlyReorder')     result = processMonthlyReorder(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'previewBranchReorder')      result = buildBranchReorder(e.parameter.branch, e.parameter.periodLabel, true);
    else if (a === 'buildAmazonList')           result = buildAmazonList(e.parameter.periodLabel);
    else if (a === 'buildBranchReorder')        result = buildBranchReorder(e.parameter.branch, e.parameter.periodLabel, false);
    else if (a === 'previewToyoReorder')        result = buildToyoReorder(e.parameter.store, e.parameter.periodLabel, true);
    else if (a === 'buildToyoReorder')          result = buildToyoReorder(e.parameter.store, e.parameter.periodLabel, false);
    else if (a === 'authStatus')                result = authStatus();
    else if (a === 'debugOrderText')            result = debugOrderText(e.parameter.storeText || '', e.parameter.body || '');
    else if (a === 'buildAdhocApexOrder')       result = buildAdhocApexOrder(e.parameter.branch, e.parameter.items, e.parameter.dryRun === '1' || e.parameter.dryRun === 'true');
    else if (a === 'reorderStoreTabs')          result = reorderStoreTabs();
    else if (a === 'removeInventoryLabelColumn') result = removeInventoryLabelColumn();
    else if (a === 'removeStoreInventoryLowStockColumn') result = removeStoreInventoryLowStockColumn();
    else if (a === 'insertReorderCaseColumnsToAllStoreSheets') result = insertReorderCaseColumnsToAllStoreSheets();
    else if (a === 'relocateCaseSizeColumnAndDropExtraColumns') result = relocateCaseSizeColumnAndDropExtraColumns();
    else if (a === 'ensureReorderRulesSheet') result = ensureReorderRulesSheet_();
    else if (a === 'rebuildReorderRulesSheet') result = rebuildReorderRulesSheet_();
    else if (a === 'protectAllStoreInventorySheets') result = protectAllStoreInventorySheets();
    else if (a === 'updateReorderRulesQFormulaNote') result = updateReorderRulesQFormulaNote();
    else if (a === 'fixReorderRulesColumnLetters') result = fixReorderRulesColumnLetters();
    else if (a === 'pruneBlankStoreInventoryRows') result = pruneBlankStoreInventoryRows(e.parameter.storeId);
    else if (a === 'buildSalesCategoryCostRatio') result = buildSalesCategoryCostRatio(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'backfillSalesCategoryCostRatio') result = backfillSalesCategoryCostRatio(e.parameter.periodLabels);
    else if (a === 'cleanupEmptyStoreTabs') result = cleanupEmptyStoreTabs(e.parameter.storeIds, e.parameter.dryRun);
    else if (a === 'migrateSteraDailySalesColumns') result = migrateSteraDailySalesColumns();
    else if (a === 'buildStockCheckMonthly')    result = buildStockCheckMonthly(e.parameter.storeId, e.parameter.periodLabel);
    else if (a === 'runMonthlyStockCheckBackstop') result = runMonthlyStockCheckBackstop();
    else if (a === 'setMonthlyStockCheckBackstopTrigger') { setMonthlyStockCheckBackstopTrigger(); result = { ok: true }; }
    else if (a === 'purgeOldLeaveRequests')      { purgeOldLeaveRequests(); result = { ok: true }; }
    else if (a === 'deleteAttendance') {
      // doGet経由の書き込みはこの1アクションだけの特例のため、doPostの外側ロックと同様に
      // ここで個別にロックを取る(パートナーの同時打刻(saveAttendance)との競合を防ぐ)
      const _delLock = LockService.getScriptLock();
      _delLock.waitLock(30000);
      try { result = deleteAttendance(e.parameter.id); }
      finally { _delLock.releaseLock(); }
    }
    else if (a === 'setProductStockCap') {
      // 同上の理由(doGet経由の一時的な管理者操作)でここだけ個別にロックを取る
      const _capLock = LockService.getScriptLock();
      _capLock.waitLock(30000);
      try { result = setProductStockCap(e.parameter.code, e.parameter.capCases); }
      finally { _capLock.releaseLock(); }
    }
    else if (a === 'renameProductName') {
      const _renameLock = LockService.getScriptLock();
      _renameLock.waitLock(30000);
      try { result = renameProductName(e.parameter.code, e.parameter.newName); }
      finally { _renameLock.releaseLock(); }
    }
    else if (a === 'findProductNameOccurrences') result = findProductNameOccurrences(e.parameter.productName);
    else if (a === 'fixProductNameInLog') {
      const _fixNameLock = LockService.getScriptLock();
      _fixNameLock.waitLock(30000);
      try { result = fixProductNameInLog(e.parameter.code, e.parameter.oldName, e.parameter.newName); }
      finally { _fixNameLock.releaseLock(); }
    }
    else if (a === 'fixProductNameInStoreTab') {
      const _fixTabNameLock = LockService.getScriptLock();
      _fixTabNameLock.waitLock(30000);
      try { result = fixProductNameInStoreTab(e.parameter.storeId, e.parameter.code, e.parameter.oldName, e.parameter.newName); }
      finally { _fixTabNameLock.releaseLock(); }
    }
    else if (a === 'mergeInventoryLogRemarksBlocks') result = mergeInventoryLogRemarksBlocks();
    else if (a === 'getSettingHistory')         result = getSettingHistory(e.parameter.key, e.parameter.limit);
    else if (a === 'getAttendance')             result = getAttendance(e.parameter.storeId);
    else if (a === 'getLeaveRequests')          result = getLeaveRequests(e.parameter.storeId);
    else if (a === 'getAttendanceTabData')      result = getAttendanceTabData(e.parameter.storeId);
    else if (a === 'getOnboardingProgress')     result = getOnboardingProgress(e.parameter.name);
    else if (a === 'getDeliveryHistory')        result = getDeliveryHistory(e.parameter.storeId, e.parameter.month);
    else if (a === 'getMachinePhotoStatus')     result = getMachinePhotoStatus();
    else if (a === 'getMachinePhotoHistory')    result = getMachinePhotoHistory(e.parameter.storeId);
    else if (a === 'migrateMachinePhotoColumns') result = migrateMachinePhotoColumns();
    else if (a === 'checkNewStoresFromMasterSheet') result = checkNewStoresFromMasterSheet();
    else if (a === 'setNewStoreCheckTrigger')   { setNewStoreCheckTrigger(); result = { ok: true }; }
    else if (a === 'getBugReports')      result = getBugReports(e.parameter.storeId);
    else if (a === 'getBugReportThread') result = getBugReportThread(e.parameter.issueId);
    else if (a === 'getAnnouncements')   result = getAnnouncements(e.parameter.storeId);
    else result = { error: 'Unknown action: ' + a };
    return json(result);
  } catch(err) {
    try {
      sendStockBotNotification_('【システムエラー】doGet action=' + (e.parameter && e.parameter.action || '不明') + '\n' + err.message);
    } catch (notifyErr) {
      console.error('システムエラー通知失敗:', notifyErr.message);
    }
    return json({ error: err.message });
  }
}

function doPost(e) {
  // パートナー請求書の action は全体のロックを取らずに処理する（PDF づくりで他の店の保存を待たせない）
  const invoiceResult = _invoiceRoutePost_(e);
  if (invoiceResult) return json(invoiceResult);
  const lock = LockService.getScriptLock();
  // ロック待ち時間を計測してログに残す（2026-08-12、doPostが同時に何件も来た時に
  // 「ロック待ちで詰まっている」のか「処理自体が遅い」のかを次回切り分けられるようにするため）
  const _lockWaitStart = Date.now();
  lock.waitLock(30000);
  const _lockWaitMs = Date.now() - _lockWaitStart;
  let result;
  let actionForErrorNotify_ = null;
  let exceptionCaught_ = false;
  try {
    const b = JSON.parse(e.postData.contents);
    // 店舗ID改名の後方互換: 旧IDを覚えたままの端末が送ってきても新IDとして扱う
    // (STORE_ID_ALIASES参照。sheetRows()経由の読み取りだけでなく、生のgetValues()で
    // store_id列を直接比較しているsaveOrders/saveChecksheetData等の書き込み系関数も
    // ここで一括して救済する)
    if (b && b.storeId) b.storeId = _normalizeStoreId_(b.storeId);
    actionForErrorNotify_ = b && b.action;
    console.log('doPost action=' + (actionForErrorNotify_ || '(lineworks callback)') + ' storeId=' + (b.storeId || '') + ' lockWaitMs=' + _lockWaitMs);
    if      (isLineWorksCallback_(b))           result = _routeLineWorksCallback_(b, e.parameter.bot);
    else if (b.action === 'saveOrders')         result = saveOrders(b.storeId, b.rows);
    else if (b.action === 'upsertOrders')       result = upsertOrderRows(b.storeId, b.rows);
    else if (b.action === 'deleteOrders')       result = deleteOrderRows(b.ids);
    else if (b.action === 'saveSetting')        result = saveSetting(b.key, b.value);
    else if (b.action === 'saveSettingMerge')   result = saveSettingMerge(b.key, b.value);
    else if (b.action === 'saveLostItem')       result = saveLostItem(b.item, b.imagesBase64, b.imageMime);
    else if (b.action === 'deleteLostItem')     result = deleteLostItem(b.id, b.imageUrl);
    else if (b.action === 'saveOrderImage')     result = saveOrderImage(b.imageBase64, b.imageMime, b.filename);
    else if (b.action === 'saveChecksheetData') result = saveChecksheetData(b.storeId, b.periodLabel, b.data);
    else if (b.action === 'saveInventorySnapshot') result = saveInventorySnapshot(b.storeId, b.periodLabel, b.rows, b.remarks);
    else if (b.action === 'recordInventoryDelivery') result = recordInventoryDelivery(b.storeId, b.periodLabel, b.product, b.qty);
    else if (b.action === 'importSteraOrdersCsv') result = importSteraOrdersCsv(b.csvText);
    else if (b.action === 'importSteraDailySales') result = importSteraDailySales(b.dateStr, b.csvText);
    else if (b.action === 'importSteraDailySalesBulk') result = importSteraDailySalesBulk(b.csvText);
    else if (b.action === 'updateSteraRealtimeToday') result = updateSteraRealtimeToday(b.dateStr, b.rows);
    else if (b.action === 'checkSteraRefunds') result = checkSteraRefunds(b.dateStr, b.refunds);
    else if (b.action === 'checkWaterStockMismatch') result = checkWaterStockMismatch(b.storeId, b.product);
    else if (b.action === 'reportScriptFailure') result = reportScriptFailure(b.message, b.key);
    else if (b.action === 'reportScriptRecovery') result = reportScriptRecovery(b.message, b.key);
    else if (b.action === 'saveAttendance')      result = saveAttendance(b.storeId, b.name, b.lat, b.lng);
    else if (b.action === 'saveLeaveRequest')    result = saveLeaveRequest(b.storeId, b.name, b.leaveDate);
    else if (b.action === 'saveOnboardingProgress') result = saveOnboardingProgress(b.name, b.storeId, b.chapter, b.chapterTitle, b.deviceId);
    else if (b.action === 'deleteLeaveRequest')  result = deleteLeaveRequest(b.id);
    else if (b.action === 'deleteAttendance')    result = deleteAttendance(b.id);
    else if (b.action === 'saveDeliveryHistory') result = saveDeliveryHistory(b.storeId, b.row);
    else if (b.action === 'clearDeliveryHistory') result = clearDeliveryHistory(b.storeId);
    else if (b.action === 'saveMachinePhotoSet') result = saveMachinePhotoSet(b.storeId, b.machineIndex, b.imagesByCategory, b.imageMime);
    else if (b.action === 'submitBugReport')      result = submitBugReport(b.storeId, b.kind, b.content, b.posterType, b.posterName, b.imagesBase64, b.imageMime);
    else if (b.action === 'addBugReportComment')  result = addBugReportComment(b.issueId, b.posterType, b.posterName, b.storeId, b.text);
    else if (b.action === 'updateBugReportStatus') result = updateBugReportStatus(b.issueId, b.newStatus, b.adminName);
    else if (b.action === 'deleteBugReport')      result = deleteBugReport(b.issueId);
    else if (b.action === 'saveAnnouncement')   result = saveAnnouncement(b.id, b.title, b.body, b.publishDate, b.scope, b.status, b.adminName);
    else if (b.action === 'deleteAnnouncement') result = deleteAnnouncement(b.id);
    else if (b.action === 'markAmazonOrdered')  result = markAmazonOrdered(b.apiKey, b.ids);
    else if (b.action === 'markAmazonDenied')   result = markAmazonDenied(b.apiKey, b.ids, b.reason);
    else if (b.action === 'previewOrderText')   result = previewOrderText(b.apiKey, b.storeText, b.body);
    else if (b.action === 'createOrderRequest') result = createOrderRequest(b.apiKey, b.storeId, b.items);
    else if (b.action === 'getProductAlternatives') result = getProductAlternatives(b.apiKey, b.text);
    else if (b.action === 'registerApexOrder')  result = registerApexOrder(b.storeId, b.items, b.source, b.document);
    else result = { error: 'Unknown action: ' + b.action };
  } catch(err) {
    result = { error: err.message };
    exceptionCaught_ = true;
  } finally {
    lock.releaseLock();
  }
  // 実行時例外はここで既にresult.errorに入っている。開発者が気付けるよう佐藤テストBotへ
  // 1:1で即時通知する（2026-08-09、忘れ物画像保存がDrive API未有効化で失敗した際に誰も
  // 気付けなかったことを受けて追加。ロック解放後に送るので保存処理自体の速度には影響しない）。
  // 「Unknown action」（クライアント側のtypo等、例外ではない通常のエラー応答）はノイズになる
  // だけなので対象外——exceptionCaught_で実際にcatchされた場合のみに絞る
  if (result && result.error && exceptionCaught_) {
    try {
      sendStockBotNotification_('【システムエラー】doPost action=' + (actionForErrorNotify_ || '不明') + '\n' + result.error);
    } catch (notifyErr) {
      console.error('システムエラー通知失敗:', notifyErr.message);
    }
  }
  // LINE WORKS通知はシートの読み書きと競合しないため、ロック解放後に送る（2026-07-24、
  // 打刻・休み申請の保存処理がロックを保持する時間を通知の通信時間分だけ短縮する狙い。
  // 各保存関数がresult._notifyに要否を積んでおき、ここで種類ごとに振り分けて送信する）。
  // 1回の処理で複数件(例: 送信者への受信確認＋管理者への新規報告通知)送りたい場合は
  // 配列で積んでおける(2026-09-19、LINE WORKS経由バグ報告の追加に合わせて対応)
  _dispatchNotifies_(result);
  return json(result);
}

// result._notifyに積まれた通知を送り、resultからは取り除く。doPostに加えて、シート編集トリガー
// (onBugReportSheetEdit)からも同じ振り分けを使うため関数に切り出した(2026-09-25)
function _dispatchNotifies_(result) {
  if (!result || !result._notify) return;
  const notifies = Array.isArray(result._notify) ? result._notify : [result._notify];
  delete result._notify;
  notifies.forEach(n => {
    try {
      if      (n.type === 'attendanceGpsIssue')    notifyAttendanceGpsIssue_(n.storeId, n.name);
      else if (n.type === 'leaveRequestTomorrow')  notifyLeaveRequestTomorrow_(n.storeId, n.name, n.leaveDate);
      else if (n.type === 'leaveRequestToday')     notifyLeaveRequestToday_(n.storeId, n.name, n.leaveDate);
      else if (n.type === 'leaveRequestCancelled') notifyLeaveRequestCancelled_(n.storeId, n.name, n.leaveDate);
      else if (n.type === 'stockInquiryReply')     sendStockBotNotification_(n.message, n.userId);
      // 管理者向け(新規報告・追記)は登録済みの管理者全員へ送る(2026-09-25、管理者の複数人化に合わせて変更)
      else if (n.type === 'bugReportNew') {
        _bugReportAdminUserIds_().forEach(uid => sendBugReportBotNotification_(n.message, uid));
        sendBugReportToOwnerBot_(n.message);
      }
      else if (n.type === 'bugReportLineWorksAck') sendBugReportBotNotification_(n.message, n.userId);
      else if (n.type === 'amazonOrderNew')        sendAmazonOrderToBot_(n.storeId, n.items, n.toyo);
    } catch (e) {
      console.error('LINE WORKS通知エラー(ロック解放後):', e.message);
    }
  });
}

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

// ----------------------------------------------------------------
// シートヘルパー
// ----------------------------------------------------------------

function getSheet(name) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

// DELIVERY_HISTORY_SHEET_IDが一度も設定されず、「納品済み」操作がdelivery_historyへの保存に
// 常に失敗してlocalStorageへのフォールバックになっていた問題(2026-07-28発覚)への対応。
// 実行アカウント自身の所有としてスプレッドシートを新規作成する(この方法なら追加の共有設定が不要)。
// 一度だけ実行し、返ってきたspreadsheetIdをデプロイ用のDELIVERY_HISTORY_SHEET_IDに設定すること。
// 既に同名のファイルが無いか一応確認してから作る(何度も誤って複数作成しないための軽い安全策)。
function _provisionDeliveryHistorySheet_() {
  const existing = DriveApp.getFilesByName('delivery_history（納品済み履歴・自動作成）');
  if (existing.hasNext()) {
    const f = existing.next();
    return { ok: true, alreadyExisted: true, spreadsheetId: f.getId(), url: f.getUrl() };
  }
  const ss = SpreadsheetApp.create('delivery_history（納品済み履歴・自動作成）');
  const sheet = ss.getSheets()[0];
  sheet.setName(SHEET_DELIVERY_HISTORY);
  sheet.appendRow(DELIVERY_HISTORY_COLS);
  return { ok: true, alreadyExisted: false, spreadsheetId: ss.getId(), url: ss.getUrl() };
}

// 棚卸集計スプレッドシートの年次切り替え自動化用(2026-09-12、[[feature_inventory_year_rollover]]参照)。
// _provisionDeliveryHistorySheet_と全く同じ手法——この実行アカウント(selfcafe001@gmail.com)の
// 所有として新規作成するため、追加の共有設定なしで直ちに読み書きできる。この関数はスプレッドシートを
// 用意するところまでだけを担当し、INVENTORY_SHEET_ID自体の切り替え(GitHub Secrets更新・再デプロイ)は
// 別途(rollover-inventory-year.ymlワークフロー側)で行う。
// ?action=provisionNewInventorySheet&label=2027 で実行。既に同名のファイルが無いか確認してから
// 作る(誤って複数回実行しても複製が増えないための軽い安全策)。
function provisionNewInventorySheet(label) {
  if (!label) return { error: 'labelは必須です(例: 2027)' };
  const name = '棚卸集計_' + label;
  const existing = DriveApp.getFilesByName(name);
  if (existing.hasNext()) {
    const f = existing.next();
    return { ok: true, alreadyExisted: true, spreadsheetId: f.getId(), url: f.getUrl() };
  }
  const ss = SpreadsheetApp.create(name);
  return { ok: true, alreadyExisted: false, spreadsheetId: ss.getId(), url: ss.getUrl() };
}

// bug_reports/bug_report_commentsをメインのSHEET_IDから分離するための一度きりの移行用関数
// (2026-09-19、ユーザーが「本番メインDBと同居させるリスクが怖い」ため分離を要望)。
// _provisionDeliveryHistorySheet_と違い、こちらは既存データが既にあるため「空で新規作成」では
// なく、メインのSHEET_ID側の現在のシートをcopyTo()でそのまま複製する(既存の投稿・スレッドを
// 失わないため)。メインのSHEET_ID側の元タブは削除しない(このあと動作確認してから、必要なら
// 手動で削除する)。
// ?action=provisionBugReportSheet で実行。既に同名ファイルがあれば作り直さない(安全策)。
// 実行後: 返ってきたspreadsheetIdをGitHub SecretsのBUGREPORT_SHEET_IDに設定し、
// gas_backend.gs内のBUGREPORT_SHEET_ID(空文字のまま)がそのまま使われるよう再デプロイすること。
function provisionBugReportSheet_() {
  const name = 'セルフカフェ バグ報告データベース';
  const existing = DriveApp.getFilesByName(name);
  if (existing.hasNext()) {
    const f = existing.next();
    return { ok: true, alreadyExisted: true, spreadsheetId: f.getId(), url: f.getUrl() };
  }
  const ss = SpreadsheetApp.create(name);
  const mainSs = SpreadsheetApp.openById(SHEET_ID);
  const copiedNames = [];

  [SHEET_BUGREPORT, SHEET_BUGREPORT_COMMENTS].forEach(sheetName => {
    const src = mainSs.getSheetByName(sheetName);
    if (src) {
      const copied = src.copyTo(ss);
      copied.setName(sheetName);
      copiedNames.push(sheetName);
    } else {
      // 元シートが無ければ(=まだ1件も投稿が無い)ヘッダーだけの空シートを作る
      ss.insertSheet(sheetName).appendRow(sheetName === SHEET_BUGREPORT ? BUGREPORT_COLS : BUGREPORT_COMMENT_COLS);
    }
  });

  // SpreadsheetApp.create()直後は自動で空のデフォルトタブ(「シート1」等)が1枚残っているため、
  // 他にシートがある場合のみ削除する(最後の1枚しかない状態で削除しようとするとエラーになる)
  const defaultSheet = ss.getSheets().find(s => s.getName() === 'シート1' || s.getName() === 'Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) ss.deleteSheet(defaultSheet);

  return { ok: true, alreadyExisted: false, spreadsheetId: ss.getId(), url: ss.getUrl(), copiedSheets: copiedNames };
}

// バグ報告専用スプレッドシートに「使い方」タブと記入例を追加する(2026-09-19、メインDB側の
// 元タブを削除した後、ユーザーから「セルを直接触ってもエラーにならないような記入例と、
// 対応中/完了への変更方法の説明が欲しい」との要望)。
// 2026-09-19追記: 「使い方」タブの説明文はガイドなので毎回内容を上書きして最新化する(データが
// 入っているbug_reports/bug_report_commentsタブは触らない=事故リスクが無い箇所のみ)。また
// このタイミングでstatus列にデータ入力規則(プルダウン)を設定し、旧値(open/doing/done)が
// 残っていれば日本語ラベルへ移行する(このスプレッドシートは記入例1行しか無いため安全)。
// 記入例行(先頭に【記入例】が付く行)は既にあれば増殖させない。
// ?action=seedBugReportSheetGuide で実行
function seedBugReportSheetGuide_() {
  const ss = SpreadsheetApp.openById(BUGREPORT_SHEET_ID);
  const marker = '【記入例】';
  let guideCreated = false;

  let guide = ss.getSheetByName('使い方');
  if (!guide) {
    guideCreated = true;
    guide = ss.insertSheet('使い方', 0);
  }
  guide.clear();
  // 2026-09-25: シート編集トリガー(onBugReportSheetEdit)の導入により、status列の変更・返信入力列
  // への記入はポータル操作と同じく履歴記録・通知されるようになったため、説明文を全面的に書き直した
  const lines = [
    ['⚠️ このスプレッドシートは実データそのものです(ポータル・LINE WORKSと同じデータを見ています)'],
    ['　✓ 下の「シートから操作する」の方法なら、ポータルやLINE WORKSから操作したのと同じく履歴が残り、報告者にも通知されます'],
    ['　✗ それ以外の列(content・store_id等)を直接書き換えても、履歴・通知は残りません(表示だけが変わります)'],
    ['　✗ no・report_no・id・issue_id列は書き換えないでください(報告とコメントの紐付けが切れます)'],
    [''],
    ['■ 新しいバグ報告・修正依頼を作るには'],
    ['パートナー: ポータルの「バグ報告」タブから投稿します。'],
    ['社員: LINE WORKSのバグ報告Botにメッセージを送ります(画像は続けて3分以内に送ると同じ報告にまとまります)。'],
    ['どちらの経路でも、新しい報告は「管理者」タブに登録された全員のLINE WORKSへ「【新規バグ報告】(No.5)…」の形で通知されます。'],
    [''],
    ['■ 返信・ステータス変更のやり方(3通り、どれでも同じ結果になります)'],
    ['① LINE WORKS(管理者のみ): バグ報告Botに「No.5 返信本文」と送る → No.5への返信'],
    ['　　　　　　　　　　　　 「No.5 対応中」「No.5 完了」のように本文がステータス名だけ → ステータス変更'],
    ['② シート: bug_reportsタブの報告の行で、reply_input列に返信を書く → 返信として記録され、セルは自動で空欄に戻ります'],
    ['　　　　 status列をプルダウンで変える → ステータス変更として記録されます'],
    ['③ 管理者ポータル: 「バグ報告」画面で対象の投稿をクリックし、返信欄・ステータスボタンから操作'],
    ['→ 返信・ステータス変更はbug_report_commentsタブに記録され、ポータルのスレッドにも表示されます。'],
    ['→ LINE WORKSから来た報告は、報告者本人にLINE WORKSで届きます。ポータルから来た報告は、ポータルの一覧に「返信あり」と表示されます。'],
    ['→ 報告者が「No.5 追加情報…」(LINE WORKS)やポータルのスレッドで追記した場合は、管理者全員に通知されます。'],
    [''],
    ['■ 管理者の追加・解除'],
    ['「管理者」タブに1人1行で、name(名前)とlineworks_user_id(LINE WORKSのユーザーID)を登録します。行を削除すれば解除です。'],
    ['ユーザーIDが分からない場合は、その人にバグ報告Botへ何か1通送ってもらうと、bug_reportsタブのlineworks_user_id列で確認できます(確認後、その報告は削除して構いません)。'],
    ['「管理者」タブに1人も登録が無い場合は、初期設定の管理者1名(スクリプトの設定値)だけが管理者として扱われます。'],
    [''],
    ['■ bug_reportsタブの各列'],
    ['no: 報告番号(A列。LINE WORKSで「No.5」のように指定する番号、自動採番)'],
    ['id: 投稿の一意なID(自動生成、編集不要)'],
    ['store_id / store_name: 投稿元の店舗(空欄=全店舗共通/社内、またはLINE WORKS経由)'],
    ['kind: bug(バグ報告) / request(修正依頼)'],
    ['content: 投稿内容'],
    ['poster_type: partner(パートナー) / staff(社員) / admin(管理者) / lineworks(LINE WORKS経由)'],
    ['status: 未対応 / 対応中 / 完了 (プルダウンから選択)'],
    ['image_urls: 添付画像のURL(カンマ区切り、Drive上に保存)'],
    ['lineworks_user_id: LINE WORKS経由の投稿の場合、送信者のユーザーID(通知先として使用)'],
    ['reply_input: 返信の入力欄(書くと返信として送られ、自動で空欄に戻ります)'],
    [''],
    ['■ bug_report_commentsタブの各列(1行=返信1件、またはステータス変更1回)'],
    ['report_no: どの報告(No.)へのコメントか(A列、自動記入。9/24以前の報告と記入例は空欄)'],
    ['issue_id: どの報告へのコメントか(bug_reportsタブのid列の値、プログラムの紐付け用)'],
    ['poster_type: admin(管理者の返信) / partner(パートナーの返信) / lineworks(LINE WORKSでの追記) / system(ステータス変更の自動記録)'],
    ['poster_name: 返信した人の表示名 / text: 本文 / created_at: 日時'],
    ['このタブは自動で記録される場所です。返信は上の①〜③の方法で行い、このタブに直接行を追加しないでください。'],
    [''],
    ['「' + marker + '」で始まる行(bug_reports・bug_report_commentsの両タブ)は記入例です。管理者ポータルの'],
    ['「バグ報告」画面から記入例の報告を削除すると、記入例のコメントも一緒に消えます。'],
  ];
  guide.getRange(1, 1, lines.length, 1).setValues(lines);
  guide.setColumnWidth(1, 720);
  lines.forEach((l, i) => { if (/^■/.test(l[0])) guide.getRange(i + 1, 1).setFontWeight('bold'); });
  guide.getRange(1, 1).setFontWeight('bold').setFontColor('#dc2626');
  guide.setFrozenRows(1);

  // 管理者タブ。初回だけ作成し、既定の通知先(LW_USER_ID_BUGREPORT)を1行目の管理者として登録する
  let adminsCreated = false;
  let admins = ss.getSheetByName(SHEET_BUGREPORT_ADMINS);
  if (!admins) {
    adminsCreated = true;
    admins = ss.insertSheet(SHEET_BUGREPORT_ADMINS);
    admins.appendRow(BUGREPORT_ADMIN_COLS);
    const defaultAdmin = PropertiesService.getScriptProperties().getProperty('LW_USER_ID_BUGREPORT');
    if (defaultAdmin) admins.appendRow(['管理者(初期登録)', defaultAdmin, '既定の通知先から自動登録']);
    admins.setFrozenRows(1);
  }

  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  ensureHeaders(sheet, BUGREPORT_COLS);
  _ensureColumnExists_(sheet, 'no');
  _ensureColumnExists_(sheet, BUGREPORT_REPLY_INPUT_COL);
  // 報告番号をシート上で一目で分かるよう左端(A列)へ移す(2026-09-25、ユーザー要望)。書き込みは
  // 全て_appendRowByHeaders_/ヘッダー名引きなので列の移動でズレない。移動済みなら何もしない
  const movedNo = _moveColumnToFront_(sheet, 'no');
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const contentIdx = hdrs.indexOf('content');
  const statusIdx = hdrs.indexOf('status');
  const data = sheet.getLastRow() > 1 ? sheet.getDataRange().getValues() : [];

  // 旧値(open/doing/done)が残っていれば日本語ラベルへ移行する(記入例1行のみが対象の想定)
  const legacyToNew = { open: '未対応', doing: '対応中', done: '完了' };
  let migrated = 0;
  if (statusIdx >= 0) {
    for (let i = 1; i < data.length; i++) {
      const cur = data[i][statusIdx];
      if (legacyToNew[cur]) {
        sheet.getRange(i + 1, statusIdx + 1).setValue(legacyToNew[cur]);
        migrated++;
      }
    }
    if (migrated > 0) _invalidateBugReportsCache_();
  }

  // status列にプルダウン(データ入力規則)を設定する。将来の行も見越して余裕を持った範囲に設定
  if (statusIdx >= 0) {
    const rule = SpreadsheetApp.newDataValidation().requireValueInList(BUGREPORT_STATUSES, true).build();
    const numRows = Math.max(sheet.getMaxRows() - 1, 500);
    sheet.getRange(2, statusIdx + 1, numRows, 1).setDataValidation(rule);
  }

  // image_urls列を折り返し表示にする(2026-09-24追加)。複数枚の画像URLはカンマ区切りで
  // 1セルに入るため、折り返しを付けないと列幅の都合で1枚目しか見えていないように見えてしまう
  // (実データ自体は複数枚とも正しく入っている、実機テストで確認済み)
  const imageUrlsIdx = hdrs.indexOf('image_urls');
  if (imageUrlsIdx >= 0) {
    const numRows = Math.max(sheet.getMaxRows() - 1, 500);
    sheet.getRange(2, imageUrlsIdx + 1, numRows, 1).setWrap(true);
  }

  const idIdx = hdrs.indexOf('id');
  const exampleRow = data.slice(1).find(r => String(r[contentIdx] || '').indexOf(marker) === 0);
  const alreadySeeded = !!exampleRow;
  let exampleIssueId = exampleRow ? exampleRow[idIdx] : null;
  if (!alreadySeeded) {
    const now = new Date();
    exampleIssueId = Utilities.getUuid();
    _appendRowByHeaders_(sheet, {
      id: exampleIssueId, kind: 'bug',
      content: marker + 'これはサンプルの投稿です。「使い方」タブを確認したら、管理者ポータルの「バグ報告」画面から削除して構いません。',
      poster_type: 'staff', status: '未対応', created_at: now, updated_at: now
    });
    _invalidateBugReportsCache_();
  }

  // bug_report_commentsにも報告番号(report_no)を左端に追加し、既存行はissue_idから番号を埋める
  // (2026-09-25、issue_id(UUID)だけではどの報告へのコメントか人が見て分からなかったため)
  const commentSheet = getBugReportSheetFile_(SHEET_BUGREPORT_COMMENTS);
  ensureHeaders(commentSheet, BUGREPORT_COMMENT_COLS);
  _ensureColumnExists_(commentSheet, 'report_no');
  const movedReportNo = _moveColumnToFront_(commentSheet, 'report_no');
  const reportNoFilled = _backfillCommentReportNo_(commentSheet, sheet);

  // bug_report_commentsの記入例(2026-09-25追加)。上の記入例の報告に紐づく「管理者の返信」と
  // 「ステータス変更の自動記録」の2行で、実際の運用で並ぶ行の見え方をそのまま示す
  const cHdrs = commentSheet.getRange(1, 1, 1, commentSheet.getLastColumn()).getValues()[0].map(String);
  const cTextIdx = cHdrs.indexOf('text');
  const cData = commentSheet.getLastRow() > 1 ? commentSheet.getDataRange().getValues() : [];
  const commentsSeeded = cData.slice(1).some(r => String(r[cTextIdx] || '').indexOf(marker) === 0);
  if (!commentsSeeded && exampleIssueId) {
    const now = new Date();
    _appendRowByHeaders_(commentSheet, { id: Utilities.getUuid(), issue_id: exampleIssueId, poster_type: 'admin', poster_name: '管理者',
      text: marker + '確認しました。本日中に修正します。(管理者の返信の例。LINE WORKSで「No.5 確認しました…」と送る、reply_input列に書く、ポータルの返信欄から送る、のどれでもこの形で記録されます)', created_at: now });
    _appendRowByHeaders_(commentSheet, { id: Utilities.getUuid(), issue_id: exampleIssueId, poster_type: 'system', poster_name: '管理者',
      text: marker + 'ステータスを「対応中」に変更しました(ステータス変更の自動記録の例)', created_at: now });
  }

  return { ok: true, guideCreated, adminsCreated, exampleAdded: !alreadySeeded, commentExamplesAdded: !commentsSeeded && !!exampleIssueId,
    statusMigrated: migrated, movedNo, movedReportNo, reportNoFilled };
}

// 指定列をA列へ移動する。既にA列なら何もしない(戻り値: 移動したらtrue)。データ入力規則・
// 書式も列ごと一緒に動く。移動中に別の書き込みが割り込まないようスクリプトロックを取る
function _moveColumnToFront_(sheet, colName) {
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const idx = hdrs.indexOf(colName);
  if (idx <= 0) return false;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    sheet.moveColumns(sheet.getRange(1, idx + 1, 1, 1), 1);
  } finally {
    lock.releaseLock();
  }
  sheet.setFrozenColumns(1);
  return true;
}

// bug_report_commentsのreport_noが空欄の行を、issue_idからbug_reportsのnoを引いて埋める。
// 元の報告にnoが無い(9/24以前・記入例)行は空欄のまま(戻り値: 埋めた行数)
function _backfillCommentReportNo_(commentSheet, reportSheet) {
  if (commentSheet.getLastRow() <= 1) return 0;
  const noById = {};
  sheetRows(reportSheet, ['id', 'no']).forEach(r => { if (r.no) noById[String(r.id)] = r.no; });
  const cData = commentSheet.getDataRange().getValues();
  const cHdrs = cData[0].map(String);
  const noIdx = cHdrs.indexOf('report_no'), issueIdx = cHdrs.indexOf('issue_id');
  if (noIdx < 0 || issueIdx < 0) return 0;
  let filled = 0;
  for (let i = 1; i < cData.length; i++) {
    const no = noById[String(cData[i][issueIdx])];
    if (!cData[i][noIdx] && no) {
      commentSheet.getRange(i + 1, noIdx + 1).setValue(no);
      filled++;
    }
  }
  return filled;
}

// 調査用の一時的な読み取り専用ヘルパー(2026-07-28、「納品済み履歴」の実データがどのタブ・列構成
// かを確認するため)。書き込みは一切行わない。用が済んだら削除してよい。
function _peekMainSheetTabByGid_(gid, numRows) {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  const sheet = ss.getSheets().find(s => s.getSheetId() === gid);
  if (!sheet) return { error: `gid ${gid} のタブが見つかりません` };
  const lastRow = Math.min(sheet.getLastRow(), numRows + 1);
  const lastCol = sheet.getLastColumn();
  const values = lastRow > 0 ? sheet.getRange(1, 1, lastRow, lastCol).getValues() : [];
  return { name: sheet.getName(), totalRows: sheet.getLastRow(), totalCols: lastCol, sample: values };
}

// デバッグ用: 現在登録されているタイムベーストリガー一覧を返す(2026-09-06追加)。
// clasp runがこのプロジェクトでは使えず、Apps Scriptエディタを開かずにトリガー登録状況を
// 確認する手段が無かったため。読み取り専用。
function _listTriggers_() {
  return ScriptApp.getProjectTriggers().map(t => ({
    handlerFunction: t.getHandlerFunction(),
    eventType: String(t.getEventType()),
    triggerSource: String(t.getTriggerSource())
  }));
}

function ensureHeaders(sheet, cols) {
  if (sheet.getLastRow() === 0) sheet.appendRow(cols);
}

// ensureHeadersは空シートにしか列を作らないため、既存の運用中シートへ後から
// 列を足す場合はこちらを一度だけ叩く。ORDER_COLSのうち既存ヘッダーに無いものだけを
// 末尾に追加する（既存列の並び・データには一切触れない、何度実行しても安全）。
// actual_unit_mode列追加(2026-07-14)のためのワンショット移行用
function migrateOrderColumns() {
  const sheet = getSheet(SHEET_ORDERS);
  if (sheet.getLastRow() === 0) { ensureHeaders(sheet, ORDER_COLS); return { ok: true, added: ORDER_COLS }; }
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const missing = ORDER_COLS.filter(c => hdrs.indexOf(c) < 0);
  if (missing.length) {
    sheet.getRange(1, sheet.getLastColumn() + 1, 1, missing.length).setValues([missing]);
  }
  return { ok: true, added: missing };
}

// "YYYY-MM-DD"のような文字列を書き込むと、スプレッドシートが自動的に
// 日付型セルへ変換してしまい、読み出し時にDate型がUTCへ変換されて
// 1日ずれることがある（JSTでは日付が1日前になる）。読み出し時にDate型を
// 検出し、正しいタイムゾーンの文字列へ戻す。
// ※Session.getScriptTimeZone()はスクリプトプロジェクトの設定であり、
//   スプレッドシート自体のタイムゾーンと一致するとは限らないため、
//   日付型への変換が実際に発生したスプレッドシート側のタイムゾーンを使う。
// リクエスト内で使い回すため、スプレッドシートのタイムゾーンは初回のみ取得してキャッシュする
// （_dateStrは行ごとに呼ばれるため、毎回openByIdし直すと行数分だけ無駄な呼び出しが発生し遅くなる）
let _cachedTz = null;
function _sheetTz() {
  if (!_cachedTz) _cachedTz = SpreadsheetApp.openById(SHEET_ID).getSpreadsheetTimeZone();
  return _cachedTz;
}

function _dateStr(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, _sheetTz(), 'yyyy-MM-dd');
  }
  return v || null;
}

function sheetRows(sheet, cols) {
  if (sheet.getLastRow() <= 1) return [];
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  return data.slice(1).map(row => {
    const obj = {};
    cols.forEach(c => { const i = hdrs.indexOf(c); obj[c] = i >= 0 ? row[i] : null; });
    // 店舗ID改名の後方互換: 過去データに残る旧IDを新IDへ正規化(STORE_ID_ALIASES参照)
    if (obj.store_id !== undefined && obj.store_id !== null && obj.store_id !== '') {
      obj.store_id = _normalizeStoreId_(obj.store_id);
    }
    return obj;
  });
}

// ----------------------------------------------------------------
// orders
// ----------------------------------------------------------------

function getOrders() {
  return sheetRows(getSheet(SHEET_ORDERS), ORDER_COLS).map(r => ({
    id:            r.id,
    store_id:      r.store_id,
    group_id:      r.group_id      || null,
    product:       r.product       || null,
    label:         r.label         || null,
    qty:           (r.qty !== '' && r.qty !== null) ? Number(r.qty) : null,
    actual_qty:    (r.actual_qty !== '' && r.actual_qty !== null) ? Number(r.actual_qty) : null,
    unit:          r.unit          || null,
    case_unit:     r.case_unit     || null,
    unit_mode:     r.unit_mode     || null,
    note:          r.note          || null,
    locked:        r.locked === true || r.locked === 'TRUE',
    is_new:        r.is_new  === true || r.is_new  === 'TRUE',
    request_date:  _dateStr(r.request_date),
    order_date:    _dateStr(r.order_date),
    delivery_date: _dateStr(r.delivery_date),
    created_at:    r.created_at    || null,
    denied:        r.denied === true || r.denied === 'TRUE',
    image_url:     r.image_url     || null,
    actual_unit_mode: r.actual_unit_mode || null,
  }));
}

function saveOrders(storeId, rows) {
  const sheet = getSheet(SHEET_ORDERS);
  ensureHeaders(sheet, ORDER_COLS);

  const wasNew = {};
  if (sheet.getLastRow() > 1) {
    const data   = sheet.getDataRange().getValues();
    const sidIdx = data[0].indexOf('store_id');
    const idIdx  = data[0].indexOf('id');
    const newIdx = data[0].indexOf('is_new');
    const toDel  = [];
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][sidIdx]) === String(storeId)) {
        toDel.push(i + 1);
        if (data[i][newIdx] === true || String(data[i][newIdx]) === 'TRUE') wasNew[String(data[i][idIdx])] = true;
      }
    }
    for (let i = toDel.length - 1; i >= 0; i--) sheet.deleteRow(toDel[i]);
  }

  if (rows.length > 0) {
    const newRows = rows.map(r =>
      ORDER_COLS.map(c => (r[c] === undefined || r[c] === null) ? '' : r[c])
    );
    const startRow = sheet.getLastRow() + 1;
    // request_date/order_date/delivery_dateが自動的に日付型セルへ
    // 変換され、後で読み出す際に1日ずれるのを防ぐため、書き込み前に
    // 該当列をプレーンテキスト形式に固定しておく
    ['request_date', 'order_date', 'delivery_date'].forEach(c => {
      const colIdx = ORDER_COLS.indexOf(c) + 1;
      sheet.getRange(startRow, colIdx, newRows.length, 1).setNumberFormat('@');
    });
    sheet.getRange(startRow, 1, newRows.length, ORDER_COLS.length).setValues(newRows);
  }

  return _withAmazonOrderNotify_({ ok: true }, storeId, rows.filter(r => !wasNew[String(r.id)]));
}

// saveOrdersの「その店舗の行を全削除してから書き込む」という2段階方式は、削除と
// 書き込みの間に一瞬「空」の状態ができてしまい、その瞬間に別のリクエスト（getOrders）が
// 割り込むと、本当は行があるのに0件に見えてしまう（実際にこの隙間が原因でデータが
// 消える事故が発生した）。idで一致する行だけを個別に更新・追加し、他の行には一切
// 触れないため、この種の空白状態が構造的に発生しない。
function upsertOrderRows(storeId, rows) {
  const sheet = getSheet(SHEET_ORDERS);
  ensureHeaders(sheet, ORDER_COLS);
  if (!rows || !rows.length) return { ok: true };

  const idIdx = ORDER_COLS.indexOf('id');
  const idToRowNum = {};
  const wasNew = {};
  if (sheet.getLastRow() > 1) {
    const ids = sheet.getRange(2, idIdx + 1, sheet.getLastRow() - 1, 1).getValues();
    const news = sheet.getRange(2, ORDER_COLS.indexOf('is_new') + 1, sheet.getLastRow() - 1, 1).getValues();
    ids.forEach((r, i) => {
      if (r[0] === '') return;
      idToRowNum[String(r[0])] = i + 2;
      if (news[i][0] === true || String(news[i][0]) === 'TRUE') wasNew[String(r[0])] = true;
    });
  }

  const dateCols = ['request_date', 'order_date', 'delivery_date'];
  const toAppend = [];
  rows.forEach(r => {
    const values = ORDER_COLS.map(c => (r[c] === undefined || r[c] === null) ? '' : r[c]);
    const rowNum = idToRowNum[String(r.id)];
    if (rowNum) {
      sheet.getRange(rowNum, 1, 1, ORDER_COLS.length).setValues([values]);
      dateCols.forEach(c => sheet.getRange(rowNum, ORDER_COLS.indexOf(c) + 1).setNumberFormat('@'));
    } else {
      toAppend.push(values);
    }
  });

  if (toAppend.length) {
    const startRow = sheet.getLastRow() + 1;
    dateCols.forEach(c => {
      const colIdx = ORDER_COLS.indexOf(c) + 1;
      sheet.getRange(startRow, colIdx, toAppend.length, 1).setNumberFormat('@');
    });
    sheet.getRange(startRow, 1, toAppend.length, ORDER_COLS.length).setValues(toAppend);
  }

  return _withAmazonOrderNotify_({ ok: true }, storeId, rows.filter(r => !wasNew[String(r.id)]));
}

// 指定したidの行だけを個別に削除する。他の行（他店舗はもちろん、同じ店舗の
// 他の行も）には一切触れない
function deleteOrderRows(ids) {
  if (!ids || !ids.length) return { ok: true };
  const sheet = getSheet(SHEET_ORDERS);
  if (sheet.getLastRow() <= 1) return { ok: true };
  const idSet = new Set(ids.map(String));
  const data = sheet.getDataRange().getValues();
  const idIdx = ORDER_COLS.indexOf('id');
  const toDelete = [];
  for (let i = 1; i < data.length; i++) {
    if (idSet.has(String(data[i][idIdx]))) toDelete.push(i + 1);
  }
  toDelete.sort((a, b) => b - a).forEach(r => sheet.deleteRow(r));
  return { ok: true };
}

// ----------------------------------------------------------------
// app_settings
// ----------------------------------------------------------------

// ログイン時・getMachinePhotoStatus内の台数設定取得等、複数箇所から毎回シート全体を
// 読み直していたため60秒だけCacheServiceで共有する（2026-08-12、同時アクセスが多い時の
// 負荷軽減のため追加。設定はsaveSetting経由の変更なら即キャッシュ破棄されるので、
// 反映漏れは最大60秒のみ）
const SETTINGS_CACHE_KEY = 'settings_rows_v1';
function getSettings() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(SETTINGS_CACHE_KEY);
  if (cached) { try { return JSON.parse(cached); } catch (e) {} }
  const sheet = getSheet(SHEET_SETTINGS);
  if (sheet.getLastRow() <= 1) return [];
  const data = sheet.getDataRange().getValues();
  const ki = data[0].indexOf('key');
  const vcols = _settingValueCols_(data[0]);
  const rows = data.slice(1).map(r => ({ key: r[ki], value: vcols.map(c => r[c]).join('') }));
  try { cache.put(SETTINGS_CACHE_KEY, JSON.stringify(rows), 60); } catch (e) {}
  return rows;
}

// ===== 長い設定値の分割保存（2026-10-10） =====
// スプレッドシートの1セルは50,000文字までなので、長い値（全店舗分の store_product_cfg など）は
// value, value_2, value_3 ... の列に分けて保存し、読むときにつなぐ。短い値は従来どおり value 列だけ。
const SETTING_CHUNK_ = 45000;
function _settingValueCols_(header) {
  const cols = [];
  header.forEach((h, i) => {
    const m = String(h).match(/^value(?:_(\d+))?$/);
    if (m) cols.push({ i, n: m[1] ? Number(m[1]) : 1 });
  });
  return cols.sort((a, b) => a.n - b.n).map(c => c.i);
}
function _splitSettingValue_(value) {
  const str = String(value === undefined || value === null ? '' : value);
  const out = [];
  for (let i = 0; i < str.length; i += SETTING_CHUNK_) out.push(str.slice(i, i + SETTING_CHUNK_));
  return out.length ? out : [''];
}
// 行rowNum(1始まり)に値を分けて書く。足りない分割列は見出しを足し、使わなくなった分割列は空にする
function _writeSettingValue_(sheet, rowNum, value) {
  const chunks = _splitSettingValue_(value);
  let header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  let vcols = _settingValueCols_(header);
  while (vcols.length < chunks.length) {
    const col = sheet.getLastColumn() + 1;
    sheet.getRange(1, col).setValue('value_' + (vcols.length + 1));
    header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    vcols = _settingValueCols_(header);
  }
  vcols.forEach((c, k) => {
    const cell = sheet.getRange(rowNum, c + 1);
    if (k < chunks.length) cell.setValue(chunks[k]);
    else if (cell.getValue() !== '') cell.setValue('');
  });
}
function _readSettingRow_(data, i) {
  return _settingValueCols_(data[0]).map(c => data[i][c]).join('');
}
function _invalidateSettingsCache_() {
  try {
    const cache = CacheService.getScriptCache();
    cache.remove(SETTINGS_CACHE_KEY);
    // getStoreSettingsの店舗別キャッシュは店舗数分あり個別に消せないので、版番号を変えて無効にする
    cache.put(SETTINGS_VERSION_KEY, String(Date.now()), 21600);
  } catch (e) {}
}

// パートナー画面・ログイン画面用(2026-10-05、CLAUDE.md 7.1)。getSettingsと同じ行を返すが、
// 店舗別の大きい設定は指定店舗の分だけに絞る。全店舗分(約122KB)はCacheServiceの1件100KB上限を
// 超えてキャッシュできず毎回シートを読んでいたが、こちらは小さいので店舗ごとにキャッシュが効く。
// 絞るキーはindex.htmlのSTORE_SCOPED_SETTING_KEYSと揃えること(端末側はこれらを丸ごと保存しない)。
// ?action=getStoreSettings&storeId=... (storeId空=どの店舗の分も含めない、初めての端末のログイン画面用)
const STORE_SCOPED_SETTING_KEYS = ['store_product_cfg', 'store_checksheet_cfg'];
const SETTINGS_VERSION_KEY = 'settings_version';
function getStoreSettings(storeId) {
  const cache = CacheService.getScriptCache();
  const ver = cache.get(SETTINGS_VERSION_KEY) || '0';
  const cacheKey = 'store_settings_' + ver + '_' + (storeId || '');
  const cached = cache.get(cacheKey);
  if (cached) { try { return JSON.parse(cached); } catch (e) {} }
  const rows = getSettings().map(r => {
    if (STORE_SCOPED_SETTING_KEYS.indexOf(r.key) < 0) return r;
    let all;
    try { all = JSON.parse(r.value); } catch (e) { return r; }
    if (!all || typeof all !== 'object' || Array.isArray(all)) return r;
    const scoped = {};
    if (storeId && all[storeId] !== undefined) scoped[storeId] = all[storeId];
    return { key: r.key, value: JSON.stringify(scoped) };
  });
  try { cache.put(cacheKey, JSON.stringify(rows), 60); } catch (e) {}
  return rows;
}

function saveSetting(key, value) {
  const sheet = getSheet(SHEET_SETTINGS);
  ensureHeaders(sheet, ['key', 'value']);
  const data = sheet.getDataRange().getValues();
  const ki = data[0].indexOf('key');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][ki]) === String(key)) {
      _logSettingHistory(key, _readSettingRow_(data, i));
      _writeSettingValue_(sheet, i + 1, value);
      _invalidateSettingsCache_();
      return { ok: true };
    }
  }
  _logSettingHistory(key, '');
  sheet.appendRow([key, '']);
  _writeSettingValue_(sheet, sheet.getLastRow(), value);
  _invalidateSettingsCache_();
  return { ok: true };
}

// {店舗ID: 値, ...}形式の設定（store_product_cfg等）専用。saveSettingは端末側のlocalStorage
// キャッシュ全体をそのまま上書き保存するため、そのキャッシュが古い/空だと他の全店舗ぶんの設定を
// 消してしまう事故につながる(2026-08-29、store_product_cfgが60店舗→1店舗に消えた事故で発覚)。
// この関数はシート側の最新値に対してpatchJsonの内容だけをマージしてから保存するので、
// 呼び出し側が持つキャッシュが古くても他店舗のデータを巻き込まない
function saveSettingMerge(key, patchJson) {
  const sheet = getSheet(SHEET_SETTINGS);
  ensureHeaders(sheet, ['key', 'value']);
  const data = sheet.getDataRange().getValues();
  const ki = data[0].indexOf('key');
  let patch = {};
  try { patch = JSON.parse(patchJson || '{}'); } catch (e) {}
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][ki]) === String(key)) {
      const oldValue = _readSettingRow_(data, i);
      let obj;
      try { obj = JSON.parse(oldValue || '{}'); } catch (e) {
        // 今の値が読めないときは書かない（{}から作り直すと他の店舗の設定が消えるため）
        return { error: 'current_value_unreadable' };
      }
      _logSettingHistory(key, oldValue);
      Object.assign(obj, patch);
      _writeSettingValue_(sheet, i + 1, JSON.stringify(obj));
      _invalidateSettingsCache_();
      return { ok: true };
    }
  }
  _logSettingHistory(key, '');
  sheet.appendRow([key, '']);
  _writeSettingValue_(sheet, sheet.getLastRow(), JSON.stringify(patch));
  _invalidateSettingsCache_();
  return { ok: true };
}

// 上書き前の値を追記専用ログに残す（削除・上書きは一切しない）。事故発生時はこのシートを
// 新しい順に見て、壊れる直前の正しい値をold_valueからそのまま復元できる
function _logSettingHistory(key, oldValue) {
  const sheet = getSheet(SHEET_SETTINGS_HISTORY);
  ensureHeaders(sheet, SETTINGS_HISTORY_COLS);
  sheet.appendRow([new Date(), key].concat(_splitSettingValue_(oldValue)));
}

// 指定キーの履歴を新しい順にlimit件返す（デフォルト20件）。復旧作業時に直接APIを叩いて確認する用途
function getSettingHistory(key, limit) {
  const sheet = getSheet(SHEET_SETTINGS_HISTORY);
  if (sheet.getLastRow() <= 1) return [];
  const data = sheet.getDataRange().getValues();
  const hdr = data[0];
  const ti = hdr.indexOf('timestamp'), ki = hdr.indexOf('key'), vi = hdr.indexOf('old_value');
  const n = Number(limit) > 0 ? Number(limit) : 20;
  return data.slice(1)
    .filter(r => String(r[ki]) === String(key))
    .map(r => ({ timestamp: _dateTimeStr(r[ti]), key: r[ki], old_value: r[vi] }))
    .reverse()
    .slice(0, n);
}

// _dateStr()は日付のみ（発注日等）向けのため、履歴ログでは何時何分の保存かも分かるよう
// 日時まで含めて文字列化する専用ヘルパー
function _dateTimeStr(v) {
  if (v instanceof Date) return Utilities.formatDate(v, _sheetTz(), 'yyyy-MM-dd HH:mm:ss');
  return v || null;
}

// ----------------------------------------------------------------
// lost_items
// ----------------------------------------------------------------

// 全店舗分の忘れ物データ(整形済み)を短時間(25秒)だけCacheServiceに保持する（2026-07-24、
// attendance/leave_requestsと同じ狙い——1店舗・1ヶ月分だけの絞り込みでも毎回シート全体を
// 読み直していたのを緩和）。書き込み側(saveLostItem/deleteLostItem/purgeOldLostItems)が
// 都度キャッシュを無効化するので、自分自身の直後の再読み込みは必ず最新の状態になる
const LOST_ITEMS_CACHE_KEY = 'lost_items_rows_v1';
function _lostItemsRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(LOST_ITEMS_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getSheet(SHEET_LOST), LOST_COLS).map(r => ({ ...r, found_date: _dateStr(r.found_date) }));
  try { cache.put(LOST_ITEMS_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateLostItemsCache_() {
  try { CacheService.getScriptCache().remove(LOST_ITEMS_CACHE_KEY); } catch (e) {}
}

// ※以前はここでpurgeOldLostItems()を毎回実行していたが、attendanceと同じ理由(全件スキャン＋
// Drive削除を読み取りのたびに行うのは無駄)で、日次バッチ(sendDailyOrderNotification内)側で
// のみ実行するよう移動した
function getLostItems(month, storeId) {
  let rows = _lostItemsRowsCached_();
  if (month)   rows = rows.filter(r => r.found_date && String(r.found_date).startsWith(month));
  if (storeId) rows = rows.filter(r => String(r.store_id) === String(storeId));
  return rows;
}

// 発見日から30日経過した忘れ物を自動削除（紐づく画像もDriveから削除）
function purgeOldLostItems() {
  const sheet = getSheet(SHEET_LOST);
  if (sheet.getLastRow() <= 1) return;
  const limitStr = Utilities.formatDate(new Date(Date.now() - 30*24*60*60*1000), _sheetTz(), 'yyyy-MM-dd');
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const dateIdx = hdrs.indexOf('found_date');
  const urlIdx  = hdrs.indexOf('image_url');
  if (dateIdx < 0) return;
  for (let i = data.length - 1; i >= 1; i--) {
    const found = _dateStr(data[i][dateIdx]);
    if (!found || found >= limitStr) continue;
    const imgUrl = urlIdx >= 0 ? data[i][urlIdx] : '';
    _trashDriveImages(imgUrl);
    sheet.deleteRow(i + 1);
  }
  _invalidateLostItemsCache_();
}

// imagesBase64: 画像0枚以上の配列（複数枚添付対応）。DriveにアップロードしたURLを
// カンマ区切りで既存のimage_url列にそのまま格納する（シート列追加のマイグレーション不要）。
function saveLostItem(item, imagesBase64, imageMime) {
  const sheet = getSheet(SHEET_LOST);
  ensureHeaders(sheet, LOST_COLS);
  let imageUrl = item.image_url || null;
  if (imagesBase64 && imagesBase64.length && IMAGE_FOLDER_ID) {
    imageUrl = imagesBase64
      .map((b64, i) => saveImageToDrive(b64, imageMime || 'image/jpeg', item.id + '_' + i))
      .join(',');
  }
  sheet.appendRow(LOST_COLS.map(c =>
    c === 'image_url' ? (imageUrl || '') : (item[c] === undefined || item[c] === null ? '' : item[c])
  ));
  _invalidateLostItemsCache_();
  return { ok: true, image_url: imageUrl };
}

// imageUrl: カンマ区切りの複数URLを想定（後方互換で単一URLでも動作）
function deleteLostItem(id, imageUrl) {
  const sheet = getSheet(SHEET_LOST);
  if (sheet.getLastRow() <= 1) return { ok: true };
  const data  = sheet.getDataRange().getValues();
  const idIdx = data[0].indexOf('id');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]) === String(id)) { sheet.deleteRow(i + 1); break; }
  }
  _invalidateLostItemsCache_();
  _trashDriveImages(imageUrl);
  return { ok: true };
}

function _trashDriveImages(imageUrlList) {
  if (!imageUrlList) return;
  String(imageUrlList).split(',').forEach(url => {
    url = url.trim();
    if (!url || !url.includes('drive.google.com')) return;
    try {
      const m = url.match(/[?&]id=([^&]+)/);
      if (m) DriveApp.getFileById(m[1]).setTrashed(true);
    } catch(e) {}
  });
}

// ----------------------------------------------------------------
// bug_reports / bug_report_comments（バグ報告・修正依頼掲示板、2026-09-15追加）
// ----------------------------------------------------------------
// パートナー/管理者/社員が投稿し、スレッド形式でコメントを積み重ねる。lost_itemsと同じ
// 「25秒キャッシュ＋書き込み側で都度invalidate」のパターンを踏襲する。

// 既にヘッダー行があるシートに新しい列を追記する(ensureHeadersはシートが完全に空の時しか
// 書かないため)。announcementsのimage_urls追加時に導入した個別関数を汎用化したもの
// (2026-09-19、bug_reportsへの画像添付追加でも同じ状況が発生したため)
function _ensureColumnExists_(sheet, colName) {
  if (sheet.getLastRow() === 0) return;
  const lastCol = sheet.getLastColumn();
  const hdrs = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  if (hdrs.indexOf(colName) < 0) sheet.getRange(1, lastCol + 1).setValue(colName);
}

// ヘッダー行の列名に合わせて1行追記する(値はobjの同名キーから、無い列は空欄)。列の並び順を
// 入れ替えても書き込みがズレないようにするため(2026-09-25、bug_reportsのno列を左端へ移した際に導入)
function _appendRowByHeaders_(sheet, obj) {
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  sheet.appendRow(hdrs.map(h => (h in obj && obj[h] != null) ? obj[h] : ''));
}

const BUGREPORT_CACHE_KEY = 'bug_reports_rows_v1';
function _bugReportsRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(BUGREPORT_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getBugReportSheetFile_(SHEET_BUGREPORT), BUGREPORT_COLS).map(r => ({
    ...r,
    created_at: _dateTimeStr(r.created_at),
    updated_at: _dateTimeStr(r.updated_at)
  }));
  try { cache.put(BUGREPORT_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateBugReportsCache_() {
  try { CacheService.getScriptCache().remove(BUGREPORT_CACHE_KEY); } catch (e) {}
}

// 一覧取得。storeId指定時はパートナー側（自店舗のみ）、省略時は管理者側（全店舗横断）。
// 新しい投稿が先頭に来るようcreated_at降順で返す
function getBugReports(storeId) {
  let rows = _bugReportsRowsCached_();
  if (storeId) rows = rows.filter(r => String(r.store_id) === String(storeId));
  return rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

// 1件のスレッド（コメント＋ステータス変更のシステム発言）を時系列順で返す
function getBugReportThread(issueId) {
  const rows = sheetRows(getBugReportSheetFile_(SHEET_BUGREPORT_COMMENTS), BUGREPORT_COMMENT_COLS)
    .map(r => ({ ...r, created_at: _dateTimeStr(r.created_at) }))
    .filter(r => String(r.issue_id) === String(issueId));
  rows.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  return rows;
}

// storeId省略可（社員投稿の「全店舗共通」等）。店舗名は_storeNames_()でサーバー側が解決するため、
// クライアントからは信頼せずstoreIdだけ受け取る。画像はlost_items/announcementsと同じ方式
// (Driveに保存しURLをカンマ区切りで1列に格納。2026-09-19追加)
function submitBugReport(storeId, kind, content, posterType, posterName, imagesBase64, imageMime, lineworksUserId) {
  if (!content) return { error: '内容を入力してください' };
  const storeName = storeId ? (_storeNames_()[storeId] || String(storeId)) : '';
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  ensureHeaders(sheet, BUGREPORT_COLS);
  _ensureColumnExists_(sheet, 'image_urls');
  _ensureColumnExists_(sheet, 'lineworks_user_id');
  _ensureColumnExists_(sheet, 'no');
  const id = Utilities.getUuid();
  const no = _nextBugReportNo_();
  const now = new Date();
  const imageUrls = (imagesBase64 || [])
    .map((b64, i) => saveImageToDrive(b64, imageMime || 'image/jpeg', id + '_' + i))
    .join(',');
  _appendRowByHeaders_(sheet, {
    no, id, store_id: storeId || '', store_name: storeName, kind: kind === 'request' ? 'request' : 'bug', content,
    poster_type: posterType || 'partner', poster_name: posterName || '', status: '未対応',
    created_at: now, updated_at: now, image_urls: imageUrls, lineworks_user_id: lineworksUserId || ''
  });
  _invalidateBugReportsCache_();
  const kindLabel = kind === 'request' ? '修正依頼' : 'バグ報告';
  const storeLabel = storeName ? '【' + storeName + '】' : '【全店舗共通/社内】';
  return {
    ok: true, id, no,
    // (No.n)を含めるのは、管理者がLINE WORKSから返信する際に「n 返信本文」の形で
    // 報告番号を指定できるようにするため(2026-09-24追加、handleLineWorksBugReportAdminReply_参照)
    _notify: { type: 'bugReportNew', message: '【新規' + kindLabel + '】(No.' + no + ')' + storeLabel + '\n' + content }
  };
}

// バグ報告の連番(No.)を発行する。idは検索・紐付け用のUUIDで人間が入力するには不向きなため、
// LINE WORKSから管理者が返信対象を指定する用に別途採番する短い整数(2026-09-24追加)。
// 行削除で欠番が出ても構わない設計(採番順が保たれ、番号が使い回されないことだけが重要)。
function _nextBugReportNo_() {
  const props = PropertiesService.getScriptProperties();
  const next = (Number(props.getProperty('BUGREPORT_NEXT_NO')) || 0) + 1;
  props.setProperty('BUGREPORT_NEXT_NO', String(next));
  return next;
}

// no(連番)からバグ報告1件を検索する(LINE WORKS管理者返信用、2026-09-24追加)
function _findBugReportByNo_(no) {
  return _findBugReport_('no', no);
}

// 指定列の値が一致するバグ報告1件を返す(2026-09-25、id検索と共通化)。見つからなければnull
function _findBugReport_(colName, value) {
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const keyIdx = hdrs.indexOf(colName);
  if (keyIdx < 0) return null;
  const col = name => hdrs.indexOf(name);
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][keyIdx]) === String(value)) {
      const r = data[i];
      return {
        id: r[col('id')], no: col('no') >= 0 ? r[col('no')] : '', content: String(r[col('content')] || ''),
        storeName: String(r[col('store_name')] || ''), posterType: r[col('poster_type')],
        lineworksUserId: col('lineworks_user_id') >= 0 ? r[col('lineworks_user_id')] : '',
      };
    }
  }
  return null;
}

// 通知文で報告を指し示す表記。「No.5「先頭40字」」の形(noが無い古い報告は本文だけ)
function _bugReportRefLabel_(report) {
  return (report.no ? 'No.' + report.no : '') + '「' + String(report.content || '').slice(0, 40) + '」';
}

// バグ報告Botの管理者のLINE WORKSユーザーID一覧(2026-09-25追加)。「管理者」タブが正で、
// 1人も登録が無い(タブ未作成を含む)場合だけ従来のLW_USER_ID_BUGREPORTを管理者として扱う。
// LINE WORKSからの着信時と通知送信時に数回読むだけなのでキャッシュはしない(タブを編集したら即反映)
function _bugReportAdminUserIds_() {
  let ids = [];
  try {
    const ss = SpreadsheetApp.openById(BUGREPORT_SHEET_ID);
    const sheet = ss.getSheetByName(SHEET_BUGREPORT_ADMINS);
    if (sheet) {
      ids = sheetRows(sheet, BUGREPORT_ADMIN_COLS)
        .map(r => String(r.lineworks_user_id || '').trim())
        .filter(Boolean);
    }
  } catch (e) {
    console.error('_bugReportAdminUserIds_ error:', e.message);
  }
  if (!ids.length) {
    const fallback = PropertiesService.getScriptProperties().getProperty('LW_USER_ID_BUGREPORT');
    if (fallback) ids = [fallback];
  }
  return ids.filter((id, i) => ids.indexOf(id) === i);
}
// 管理者判定はこの関数に集約する。将来Botをグループトークへ移す際も、判定方法の変更はここだけで済む
function _isBugReportAdmin_(userId) {
  return !!userId && _bugReportAdminUserIds_().indexOf(String(userId)) >= 0;
}

// issueに1コメント追記する（返信・スレッドのやり取り用）
// 2026-09-25: どこから返信しても同じ結果になるよう、通知もここで積むようにした。
// - 管理者/社員の返信 → 元の報告がLINE WORKS経由なら報告者本人へLINE WORKSで転送
//   (ポータル経由の報告はスレッドに記録されるだけで、ポータル側に「返信あり」が出る)
// - パートナー/LINE WORKS報告者の追記 → 管理者全員へLINE WORKSで通知
function addBugReportComment(issueId, posterType, posterName, storeId, text) {
  if (!text) return { error: 'コメントを入力してください' };
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT_COMMENTS);
  ensureHeaders(sheet, BUGREPORT_COMMENT_COLS);
  _ensureColumnExists_(sheet, 'report_no');
  const now = new Date();
  const report = _findBugReport_('id', issueId);
  _appendRowByHeaders_(sheet, {
    report_no: report ? report.no : '', id: Utilities.getUuid(), issue_id: issueId, poster_type: posterType || 'partner',
    poster_name: posterName || '', store_id: storeId || '', text, created_at: now
  });
  _touchBugReportUpdatedAt_(issueId, now);
  const result = { ok: true };
  if (!report) return result;
  if (posterType === 'admin' || posterType === 'staff') {
    if (report.posterType === 'lineworks' && report.lineworksUserId) {
      result._notify = { type: 'bugReportLineWorksAck', userId: report.lineworksUserId,
        message: 'ご報告いただいた内容(' + _bugReportRefLabel_(report) + ')に管理者から返信がありました:\n\n' + text };
    }
  } else {
    const storeLabel = report.storeName ? '【' + report.storeName + '】' : '【全店舗共通/社内】';
    result._notify = { type: 'bugReportNew',
      message: '【追記】(No.' + report.no + ')' + storeLabel + '\n' + text + '\n\n元の報告: ' + _bugReportRefLabel_(report) };
  }
  return result;
}

// 管理者がステータス(open/doing/done)を変更する。変更内容はシステム発言としてスレッドにも
// 残す（別のステータス変更ログ用シートを作らずスレッド表示だけで対応履歴を追えるようにするため）
// 2026-09-19: statusの格納値そのものを日本語ラベルに変更(旧: open/doing/done)。
// Sheets側にプルダウン(データ入力規則)を設定するため、表示ラベルと格納値を分ける方式は廃止した。
// index.html側のBUGREPORT_STATUS_STYLEも同じ3値をキーにしている。
const BUGREPORT_STATUSES = ['未対応', '対応中', '完了'];
// LINE WORKS経由(poster_type='lineworks')の報告は、ステータス変更時に本人へLINE WORKSで
// 結果を知らせる(2026-09-19追加。ポータル投稿はスレッドを開けば見えるため通知不要)
// statusAlreadyWritten: シートのプルダウンで既にstatusセルが書き換わった後に呼ぶ場合true
// (onBugReportSheetEditから。セルは書き直さず、updated_at・履歴・通知だけ行う。2026-09-25追加)
function updateBugReportStatus(issueId, newStatus, adminName, statusAlreadyWritten) {
  if (BUGREPORT_STATUSES.indexOf(newStatus) < 0) return { error: '不正なステータスです: ' + newStatus };
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const idIdx = hdrs.indexOf('id');
  const statusIdx = hdrs.indexOf('status');
  const updatedIdx = hdrs.indexOf('updated_at');
  const posterTypeIdx = hdrs.indexOf('poster_type');
  const lwUserIdx = hdrs.indexOf('lineworks_user_id');
  const contentIdx = hdrs.indexOf('content');
  const now = new Date();
  let found = false;
  const noIdx = hdrs.indexOf('no');
  let lwUserId = null, contentPreview = '', reportNo = '';
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]) === String(issueId)) {
      if (!statusAlreadyWritten) sheet.getRange(i + 1, statusIdx + 1).setValue(newStatus);
      sheet.getRange(i + 1, updatedIdx + 1).setValue(now);
      if (posterTypeIdx >= 0 && lwUserIdx >= 0 && data[i][posterTypeIdx] === 'lineworks' && data[i][lwUserIdx]) {
        lwUserId = data[i][lwUserIdx];
      }
      if (contentIdx >= 0) contentPreview = String(data[i][contentIdx] || '').slice(0, 40);
      if (noIdx >= 0) reportNo = data[i][noIdx];
      found = true;
      break;
    }
  }
  if (!found) return { error: '指定のissueが見つかりません' };
  _invalidateBugReportsCache_();
  const commentSheet = getBugReportSheetFile_(SHEET_BUGREPORT_COMMENTS);
  ensureHeaders(commentSheet, BUGREPORT_COMMENT_COLS);
  _ensureColumnExists_(commentSheet, 'report_no');
  _appendRowByHeaders_(commentSheet, {
    report_no: reportNo, id: Utilities.getUuid(), issue_id: issueId, poster_type: 'system',
    poster_name: adminName || '管理者', store_id: '', text: 'ステータスを「' + newStatus + '」に変更しました', created_at: now
  });
  const result = { ok: true, no: reportNo };
  if (lwUserId) {
    result._notify = { type: 'bugReportLineWorksAck', userId: lwUserId,
      message: 'ご報告いただいた内容(' + (reportNo ? 'No.' + reportNo : '') + '「' + contentPreview + '」)のステータスが「' + newStatus + '」になりました。' };
  }
  return result;
}

// ----------------------------------------------------------------
// バグ報告スプレッドシートの編集トリガー(2026-09-25追加)
// ----------------------------------------------------------------
// シートから直接操作しても、ポータル/LINE WORKSから操作したのと同じ履歴記録・通知が行われる
// ようにする。インストール型のonEditトリガーは「人の手による編集」でしか発火しない(スクリプトの
// setValue/appendRowでは発火しない)ため、ポータル操作やこの関数自身の書き込みで二重処理は起きない。
// - status列の変更 → updateBugReportStatus(statusAlreadyWritten=true)で履歴・通知
// - reply_input列への記入 → 管理者の返信として記録・通知し、セルを空欄に戻す
// トリガー名に_を付けないこと(末尾_の関数はトリガーのハンドラーに指定できない)
function onBugReportSheetEdit(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_BUGREPORT) return;
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const idCol = hdrs.indexOf('id') + 1;
  const statusCol = hdrs.indexOf('status') + 1;
  const replyCol = hdrs.indexOf(BUGREPORT_REPLY_INPUT_COL) + 1;
  const r0 = e.range.getRow(), c0 = e.range.getColumn();
  const nRows = e.range.getNumRows(), nCols = e.range.getNumColumns();
  const touches = col => col > 0 && col >= c0 && col < c0 + nCols;
  if (!touches(statusCol) && !touches(replyCol)) return;

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  const results = [];
  try {
    for (let row = Math.max(r0, 2); row < r0 + nRows; row++) {
      const issueId = sheet.getRange(row, idCol).getValue();
      if (!issueId) continue;
      if (touches(statusCol)) {
        const newStatus = String(sheet.getRange(row, statusCol).getValue() || '');
        // 単一セル編集ならoldValueと比べて、実際に値が変わった時だけ記録する
        const unchanged = nRows === 1 && nCols === 1 && e.oldValue === newStatus;
        if (!unchanged && BUGREPORT_STATUSES.indexOf(newStatus) >= 0) {
          results.push(updateBugReportStatus(issueId, newStatus, '管理者', true));
        }
      }
      if (touches(replyCol)) {
        const cell = sheet.getRange(row, replyCol);
        const text = String(cell.getValue() || '').trim();
        if (text) {
          const r = addBugReportComment(issueId, 'admin', '管理者', '', text);
          if (r.ok) cell.clearContent();
          results.push(r);
        }
      }
    }
  } finally {
    lock.releaseLock();
  }
  _invalidateBugReportsCache_();
  results.forEach(r => _dispatchNotifies_(r));
}

// onBugReportSheetEditをバグ報告スプレッドシートの編集トリガーとして登録する。何度実行しても
// 重複登録しない。?action=setupBugReportSheetTrigger で実行
function setupBugReportSheetTrigger() {
  const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'onBugReportSheetEdit');
  if (exists) return { ok: true, alreadyExisted: true };
  ScriptApp.newTrigger('onBugReportSheetEdit').forSpreadsheet(BUGREPORT_SHEET_ID).onEdit().create();
  return { ok: true, alreadyExisted: false };
}

function _touchBugReportUpdatedAt_(issueId, when) {
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const idIdx = hdrs.indexOf('id');
  const updatedIdx = hdrs.indexOf('updated_at');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]) === String(issueId)) {
      sheet.getRange(i + 1, updatedIdx + 1).setValue(when);
      break;
    }
  }
  _invalidateBugReportsCache_();
}

// issue本体と、紐づくコメント(スレッド)を丸ごと削除する(誤投稿・テスト投稿の削除用)。
// 添付画像がある場合はDriveからも削除する(2026-09-19、画像添付追加に合わせて対応)
function deleteBugReport(issueId) {
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  const data = sheet.getDataRange().getValues();
  const idIdx = data[0].indexOf('id');
  const imgIdx = data[0].indexOf('image_urls');
  let found = false;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]) === String(issueId)) {
      if (imgIdx >= 0) _trashDriveImages(data[i][imgIdx]);
      sheet.deleteRow(i + 1);
      found = true;
      break;
    }
  }
  if (!found) return { error: '指定のissueが見つかりません' };
  _invalidateBugReportsCache_();

  const commentSheet = getBugReportSheetFile_(SHEET_BUGREPORT_COMMENTS);
  if (commentSheet.getLastRow() > 1) {
    const cData = commentSheet.getDataRange().getValues();
    const cIssueIdx = cData[0].indexOf('issue_id');
    for (let i = cData.length - 1; i >= 1; i--) {
      if (String(cData[i][cIssueIdx]) === String(issueId)) commentSheet.deleteRow(i + 1);
    }
  }
  return { ok: true };
}

// ----------------------------------------------------------------
// announcements（業務連絡。管理者が作成・公開し、パートナー/管理者ポータルの
// ヘッダー直下ウィジェットと一覧・詳細画面に表示する。2026-09-18追加）
// ----------------------------------------------------------------
// bug_reportsと同じ「25秒キャッシュ＋書き込み側で都度invalidate」のパターンを踏襲する。

const ANNOUNCEMENT_CACHE_KEY = 'announcements_rows_v1';
function _announcementsRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(ANNOUNCEMENT_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getSheet(SHEET_ANNOUNCEMENTS), ANNOUNCEMENT_COLS).map(r => ({
    ...r,
    publish_date: _dateStr(r.publish_date),
    created_at: _dateTimeStr(r.created_at),
    updated_at: _dateTimeStr(r.updated_at)
  }));
  try { cache.put(ANNOUNCEMENT_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateAnnouncementsCache_() {
  try { CacheService.getScriptCache().remove(ANNOUNCEMENT_CACHE_KEY); } catch (e) {}
}

// storeId指定時はパートナー側:「公開」状態かつ対象範囲(全店舗、または_areaForStore_()が
// 返す自店舗のエリア)に一致するものだけを返す。省略時は管理者側:下書き含む全件を返す
function getAnnouncements(storeId) {
  let rows = _announcementsRowsCached_();
  if (storeId) {
    const area = _areaForStore_(storeId);
    rows = rows.filter(r => r.status === 'published' &&
      (!r.scope || r.scope === 'all' || String(r.scope).split(',').indexOf(area) >= 0));
  }
  return rows.sort((a, b) => String(b.publish_date || '').localeCompare(String(a.publish_date || '')));
}

// idを指定すると既存行を更新、省略すると新規作成する。scopeは配列で受け取り
// ('all'、またはAREA_STORESのキーと一致するエリア名の配列)、カンマ区切り文字列にして保存する
function saveAnnouncement(id, title, body, publishDate, scope, status, adminName) {
  if (!title) return { error: 'タイトルを入力してください' };
  const scopeStr = (!scope || scope.length === 0 || scope.indexOf('all') >= 0) ? 'all' : scope.join(',');
  const statusVal = status === 'published' ? 'published' : 'draft';
  const sheet = getSheet(SHEET_ANNOUNCEMENTS);
  ensureHeaders(sheet, ANNOUNCEMENT_COLS);
  const now = new Date();
  const pubDate = publishDate ? new Date(publishDate) : now;

  if (id) {
    const data = sheet.getDataRange().getValues();
    const hdrs = data[0].map(String);
    const idIdx = hdrs.indexOf('id');
    let found = false;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][idIdx]) === String(id)) {
        const rowNum = i + 1;
        sheet.getRange(rowNum, hdrs.indexOf('title') + 1).setValue(title);
        sheet.getRange(rowNum, hdrs.indexOf('body') + 1).setValue(body || '');
        sheet.getRange(rowNum, hdrs.indexOf('publish_date') + 1).setValue(pubDate);
        sheet.getRange(rowNum, hdrs.indexOf('scope') + 1).setValue(scopeStr);
        sheet.getRange(rowNum, hdrs.indexOf('status') + 1).setValue(statusVal);
        sheet.getRange(rowNum, hdrs.indexOf('updated_at') + 1).setValue(now);
        found = true;
        break;
      }
    }
    if (!found) return { error: '指定の業務連絡が見つかりません' };
    _invalidateAnnouncementsCache_();
    return { ok: true, id };
  }

  const newId = Utilities.getUuid();
  sheet.appendRow([newId, title, body || '', pubDate, scopeStr, statusVal, now, now]);
  _invalidateAnnouncementsCache_();
  return { ok: true, id: newId };
}

function deleteAnnouncement(id) {
  const sheet = getSheet(SHEET_ANNOUNCEMENTS);
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const idIdx = hdrs.indexOf('id');
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]) === String(id)) {
      sheet.deleteRow(i + 1);
      _invalidateAnnouncementsCache_();
      return { ok: true };
    }
  }
  return { error: '指定の業務連絡が見つかりません' };
}

// ----------------------------------------------------------------
// machine_photos（マシン庫内点検写真、毎月5/10/15/20/25/30日を目安に
// パートナーが5点セットをアップロードし、フィルター/材料/カップ切れ等を早期発見する）
// ----------------------------------------------------------------

const MACHINE_PHOTOS_CACHE_KEY = 'machine_photos_rows_v3';
function _machinePhotosRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(MACHINE_PHOTOS_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getSheet(SHEET_MACHINE_PHOTOS), MACHINE_PHOTO_COLS)
    .map(r => ({
      ...r,
      uploaded_at: _dateTimeStr(r.uploaded_at),
      photosByCategory: (() => { try { return JSON.parse(r.photos_json || '{}'); } catch (e) { return {}; } })(),
    }));
  try { cache.put(MACHINE_PHOTOS_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateMachinePhotosCache_() {
  try { CacheService.getScriptCache().remove(MACHINE_PHOTOS_CACHE_KEY); } catch (e) {}
}

// ワンショット移行用（2026-08-12）。2026-08-11に「1行=1店舗×1マシン」化した際、
// appendRowは[id,store_id,machine_index,uploaded_at,photos_json]の5値を書くようになったが、
// ヘッダー行は旧4列[id,store_id,uploaded_at,photos_json]のまま更新されておらず、
// C列以降が1列ずつズレて読めていなかった（machine_indexが常にnull、photos_jsonが
// 日時文字列を指してJSON.parse失敗→{}になる不具合）。8/11より前の旧形式行（4値のみ）は
// C列に日時が入っているので、これだけC列を空にしてD,Eへ1列右にずらし、ヘッダーを
// 正しい5列に直す。新形式行（C列が数値のmachine_index）はデータ位置はそのままでよい。
function migrateMachinePhotoColumns() {
  const sheet = getSheet(SHEET_MACHINE_PHOTOS);
  if (sheet.getLastRow() <= 1) { ensureHeaders(sheet, MACHINE_PHOTO_COLS); return { ok: true, fixedOldFormatRows: 0, totalRows: 0 }; }
  const data = sheet.getDataRange().getValues();
  let fixedCount = 0;
  const fixedRows = data.slice(1).map(row => {
    const c = row[2];
    const looksLikeDate = (c instanceof Date) || (typeof c === 'string' && /^\d{4}-\d{2}-\d{2}/.test(c));
    if (looksLikeDate) {
      fixedCount++;
      return [row[0], row[1], '', row[2], row[3]];
    }
    return [row[0], row[1], row[2], row[3], row[4] === undefined ? '' : row[4]];
  });
  sheet.getRange(1, 1, 1, MACHINE_PHOTO_COLS.length).setValues([MACHINE_PHOTO_COLS]);
  if (fixedRows.length) sheet.getRange(2, 1, fixedRows.length, 5).setValues(fixedRows);
  _invalidateMachinePhotosCache_();
  return { ok: true, fixedOldFormatRows: fixedCount, totalRows: fixedRows.length };
}

// 店舗ごとのマシン台数設定（app_settingsの'machine_photo_machine_counts'、{storeId:count}のJSON）。
// フロント側のデフォルト値(3台)と合わせておく
function _machinePhotoMachineCounts_() {
  try {
    const s = getSettings().find(x => x.key === 'machine_photo_machine_counts');
    return s ? JSON.parse(s.value || '{}') : {};
  } catch (e) { return {}; }
}
function _machinePhotoMachineCount_(storeId, counts) {
  const n = (counts || _machinePhotoMachineCounts_())[storeId];
  return (n && n >= 1) ? n : 3;
}

// マシン1台単位で1回のアップロード。imagesByCategory: { カテゴリキー: base64 }（1カテゴリ1枚）。
// 台数が違う店舗でも「入力を終えたマシンだけ」個別に送信できるようにするため、
// 以前の「1回の提出=店舗の全マシン分」という単位をやめ、1行=1店舗×1マシン×1回の点検にした
// （2026-08-11、3台無い店舗が全マシン分埋めないと送信できなかった問題への対応。
// 副次効果として1回の送信で扱う画像が最大15枚→5枚に減り、アップロード時間も短縮される）
function saveMachinePhotoSet(storeId, machineIndex, imagesByCategory, imageMime) {
  const sheet = getSheet(SHEET_MACHINE_PHOTOS);
  ensureHeaders(sheet, MACHINE_PHOTO_COLS);
  const id = Utilities.getUuid();
  const uploadedAt = Utilities.formatDate(new Date(), _sheetTz(), 'yyyy-MM-dd HH:mm:ss');
  const urlsByCategory = {};
  Object.keys(imagesByCategory || {}).forEach(catKey => {
    const b64 = imagesByCategory[catKey];
    urlsByCategory[catKey] = b64
      ? saveImageToDrive(b64, imageMime || 'image/jpeg', 'machine_' + storeId + '_' + machineIndex + '_' + id + '_' + catKey)
      : '';
  });
  sheet.appendRow([id, storeId, machineIndex, uploadedAt, JSON.stringify(urlsByCategory)]);
  _invalidateMachinePhotosCache_();
  return { ok: true, urlsByCategory, uploadedAt };
}

// 管理者一覧用：店舗×マシンごとに最新の1回分を返す（そのマシンが一度も提出されていなければ
// uploadedAt=nullの「未提出」行として返す）。台数は_machinePhotoMachineCounts_の設定に従う
function getMachinePhotoStatus() {
  const rows = _machinePhotosRowsCached_();
  const latestByStoreMachine = {};
  rows.forEach(r => {
    const key = r.store_id + '|' + r.machine_index;
    const prev = latestByStoreMachine[key];
    if (!prev || String(r.uploaded_at) > String(prev.uploaded_at)) latestByStoreMachine[key] = r;
  });
  const machineCounts = _machinePhotoMachineCounts_();
  const todayStr = Utilities.formatDate(new Date(), _sheetTz(), 'yyyy-MM-dd');
  const result = [];
  Object.keys(_storeNames_()).forEach(storeId => {
    const count = _machinePhotoMachineCount_(storeId, machineCounts);
    for (let m = 0; m < count; m++) {
      const r = latestByStoreMachine[storeId + '|' + m];
      if (!r) { result.push({ storeId, machineIndex: m, uploadedAt: null, daysSince: null, photoUrls: [] }); continue; }
      const uploadedDate = String(r.uploaded_at).slice(0, 10);
      const daysSince = Math.round((new Date(todayStr) - new Date(uploadedDate)) / (24 * 60 * 60 * 1000));
      result.push({
        storeId,
        machineIndex: m,
        uploadedAt: r.uploaded_at,
        daysSince,
        photoUrls: Object.values(r.photosByCategory || {}).filter(Boolean),
      });
    }
  });
  return result;
}

// パートナー側「前回提出日」表示用：自店舗の過去アップロード履歴（マシンごとに新しい順で使う）
function getMachinePhotoHistory(storeId) {
  return _machinePhotosRowsCached_()
    .filter(r => String(r.store_id) === String(storeId))
    .map(r => ({ id: r.id, store_id: r.store_id, machine_index: r.machine_index, uploaded_at: r.uploaded_at, photosByCategory: r.photosByCategory }))
    .sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at)));
}

// アップロードから30日経過したセットを自動削除（found_dateではなくuploaded_at基準。
// 忘れ物のpurgeOldLostItemsと同じ形だが、判定列だけ異なる）
function purgeOldMachinePhotos() {
  const sheet = getSheet(SHEET_MACHINE_PHOTOS);
  if (sheet.getLastRow() <= 1) return;
  const limitStr = Utilities.formatDate(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000), _sheetTz(), 'yyyy-MM-dd HH:mm:ss');
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const uploadedIdx = hdrs.indexOf('uploaded_at');
  const jsonIdx = hdrs.indexOf('photos_json');
  if (uploadedIdx < 0) return;
  for (let i = data.length - 1; i >= 1; i--) {
    const uploadedAt = _dateTimeStr(data[i][uploadedIdx]);
    if (!uploadedAt || uploadedAt >= limitStr) continue;
    let urls = '';
    try {
      const photosByCategory = JSON.parse((jsonIdx >= 0 ? data[i][jsonIdx] : '') || '{}');
      urls = Object.values(photosByCategory).filter(Boolean).join(',');
    } catch (e) {}
    _trashDriveImages(urls);
    sheet.deleteRow(i + 1);
  }
  _invalidateMachinePhotosCache_();
}

// 店舗ごとの提出タイミングがずれるため、店舗別の未提出督促はせず、6日おき(6/12/18/24/30日)に
// セルフカフェ社員（全国）グループへ「管理者ポータルで確認してください」と定期的に知らせるだけに留める
// （2026-08-11、ユーザー要望により店舗別・エリア別の督促ロジックから変更）
const MACHINE_PHOTO_CHANNEL_PROP_ = 'LW_CHANNEL_ID_MACHINEPHOTO'; // セルフカフェ社員（全国）グループのチャンネルID。Script Propertiesに設定すること
function _machinePhotoChannel_() {
  var props = PropertiesService.getScriptProperties();
  return props.getProperty(MACHINE_PHOTO_CHANNEL_PROP_) || props.getProperty('LW_CHANNEL_ID');
}

function sendMachinePhotoReminder() {
  if (new Date().getDate() % 6 !== 0) return; // 6,12,18,24,30日のみ送信
  sendLineWorksNotification('管理者ポータル内にてマシン点検画像を確認してください', _machinePhotoChannel_());
}

// ----------------------------------------------------------------
// checksheet_data（チェックシートの日別入力）
// ----------------------------------------------------------------

// チェックシート・アルバムタブを開くたびに（getChecksheetStockChecks経由でも二重に）
// シート全体を読み直していたため、忘れ物/勤怠と同じ25秒キャッシュを追加する
// （2026-08-12、同時アクセスが多い時の負荷軽減のため）
const CHECKSHEET_DATA_CACHE_KEY = 'checksheet_data_rows_v1';
function _checksheetDataRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(CHECKSHEET_DATA_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getSheet(SHEET_CHECKSHEET), CHECKSHEET_COLS).map(r => ({
    store_id: r.store_id,
    period_label: _monthLabelStr(r.period_label),
    data: r.data ? JSON.parse(r.data) : {},
  }));
  try { cache.put(CHECKSHEET_DATA_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateChecksheetDataCache_() {
  try { CacheService.getScriptCache().remove(CHECKSHEET_DATA_CACHE_KEY); } catch (e) {}
}
function getChecksheetData(storeId) {
  let rows = _checksheetDataRowsCached_();
  if (storeId) rows = rows.filter(r => String(r.store_id) === String(storeId));
  return rows;
}

// "2026-07"のような年月文字列を書き込むと、Sheetsが日付型セルへ自動変換し、
// 読み出し時にUTC変換で日付がずれる（_dateStrと同じ問題）。period_label用に同様の変換を行う。
function _monthLabelStr(v) {
  if (v instanceof Date) {
    return Utilities.formatDate(v, _sheetTz(), 'yyyy-MM');
  }
  return v || null;
}

// dayDataの中身が変わったかどうかを、パートナーポータルには一切表示されない予約キー
// `_enteredAt`を除いて比較する(このキー自体を比較に含めると常に「変化あり」になってしまうため)。
function _checksheetDayChanged_(oldDay, newDay) {
  const strip = d => { const c = Object.assign({}, d); delete c._enteredAt; return c; };
  return JSON.stringify(strip(oldDay || {})) !== JSON.stringify(strip(newDay || {}));
}

// 日付ごとの入力時刻(_enteredAt)をdataに埋め込みつつ、oldData(サーバー側の現在値)と
// newData(クライアントのlocalStorageから送られてきた値)を真にマージする。
// クライアントは毎回その月の全日データを丸ごと送ってくるが、それは「そのクライアントの
// localStorageが把握している範囲」でしかない——ページを開いたまま長時間放置した端末や、
// 他端末が別の日・別商品を追加した直後の端末が保存すると、newDataにはその追加分が
// 含まれておらず、古い実装(newDataをそのまま採用するだけ)だとoldDataにしかない
// 日付・商品のエントリが丸ごと消えてしまう事故があった(2026-09-06、渋谷神南のデイリー
// カウントが実際の消費量より不自然に少なく、月内に不自然に長い入力空白があったことで発覚)。
// 日付キー・商品キーの両方の階層でoldData優先のオーバーレイマージにし、
// newDataに存在するキーだけを上書きする(今回送信に無い項目は既存値を残す、
// saveInventorySnapshotのマージ方式と同じ考え方)。
function _stampChecksheetEntryTimes_(oldData, newData) {
  const oldD = oldData || {};
  const merged = Object.assign({}, oldD);
  Object.keys(newData || {}).forEach(dayKey => {
    const oldDay = oldD[dayKey];
    const newDay = newData[dayKey];
    const mergedDay = Object.assign({}, oldDay || {}, newDay || {});
    if (_checksheetDayChanged_(oldDay, newDay)) {
      mergedDay._enteredAt = new Date().toISOString();
    } else if (oldDay && oldDay._enteredAt) {
      mergedDay._enteredAt = oldDay._enteredAt;
    }
    merged[dayKey] = mergedDay;
  });
  return merged;
}

function saveChecksheetData(storeId, periodLabel, data) {
  const sheet = getSheet(SHEET_CHECKSHEET);
  ensureHeaders(sheet, CHECKSHEET_COLS);
  const now  = new Date().toISOString();
  if (sheet.getLastRow() > 1) {
    const values = sheet.getDataRange().getValues();
    const sidIdx = values[0].indexOf('store_id'), pidIdx = values[0].indexOf('period_label');
    const dataIdx = values[0].indexOf('data'), updIdx = values[0].indexOf('updated_at');
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][sidIdx]) === String(storeId) && _monthLabelStr(values[i][pidIdx]) === String(periodLabel)) {
        const oldData = values[i][dataIdx] ? JSON.parse(values[i][dataIdx]) : {};
        const merged = _stampChecksheetEntryTimes_(oldData, data || {});
        sheet.getRange(i + 1, dataIdx + 1).setValue(JSON.stringify(merged));
        sheet.getRange(i + 1, updIdx + 1).setValue(now);
        _invalidateChecksheetDataCache_();
        return { ok: true };
      }
    }
  }
  // period_labelが"YYYY-MM"のまま日付型に自動変換されないよう、書き込み前にプレーンテキスト形式へ固定する
  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, CHECKSHEET_COLS.indexOf('period_label') + 1).setNumberFormat('@');
  const merged = _stampChecksheetEntryTimes_({}, data || {});
  sheet.appendRow([storeId, periodLabel, JSON.stringify(merged), now]);
  _invalidateChecksheetDataCache_();
  return { ok: true };
}

// ----------------------------------------------------------------
// attendance（出勤打刻）
// ----------------------------------------------------------------

// 全店舗分の打刻データ(整形済み)を短時間(25秒)だけCacheServiceに保持し、1店舗だけがアクセスする
// 場合でも毎回シート全体を読み直さずに済むようにする（2026-07-24、1店舗だけの利用でも業務開始履歴の
// 表示が遅いとの指摘を受けて追加）。書き込み側(saveAttendance/purgeOldAttendance)が保存・削除の
// たびにこのキャッシュを明示的に無効化するので、自分自身の直後の再読み込みは必ず最新の状態になる。
// ※Date型のままキャッシュするとJSON化でUTC文字列に化けてしまうため、_dateTimeStrで
//   タイムゾーン変換した後の文字列としてキャッシュする（Date型を保持したままキャッシュしない）
const ATTENDANCE_CACHE_KEY = 'attendance_rows_v1';
function _attendanceRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(ATTENDANCE_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getSheet(SHEET_ATTENDANCE), ATTENDANCE_COLS)
    .map(r => Object.assign({}, r, { clocked_at: _dateTimeStr(r.clocked_at) }));
  try { cache.put(ATTENDANCE_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {} // 100KB上限超過時は諦めて次回も都度読む
  return rows;
}
function _invalidateAttendanceCache_() {
  try { CacheService.getScriptCache().remove(ATTENDANCE_CACHE_KEY); } catch (e) {}
}

// storeIdを渡すと自店舗分のみ、省略すると全店舗分を返す（パートナー/管理者で共通利用）
// ※以前はここでpurgeOldAttendance()を毎回実行していたが、全打刻を毎回スキャンする重い処理を
// パートナー/管理者が画面を開くたびの読み取りパスに乗せるのは無駄なので、日次バッチ
// （sendDailyAttendanceCheck、1日1回8:30）側でのみ実行するよう移動した
function getAttendance(storeId) {
  let rows = _attendanceRowsCached_();
  if (storeId) rows = rows.filter(r => String(r.store_id) === String(storeId));
  return rows.slice().sort((a, b) => String(b.clocked_at).localeCompare(String(a.clocked_at)));
}

// 打刻日時から3ヶ月経過した出勤履歴を自動削除（全店舗運用時のシート肥大化・一覧描画の重さ対策）
function purgeOldAttendance() {
  const sheet = getSheet(SHEET_ATTENDANCE);
  if (sheet.getLastRow() <= 1) return;
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 3);
  const limitStr = Utilities.formatDate(cutoff, _sheetTz(), 'yyyy-MM-dd HH:mm:ss');
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const dateIdx = hdrs.indexOf('clocked_at');
  if (dateIdx < 0) return;
  for (let i = data.length - 1; i >= 1; i--) {
    const clocked = _dateTimeStr(data[i][dateIdx]);
    if (!clocked || clocked >= limitStr) continue;
    sheet.deleteRow(i + 1);
  }
  _invalidateAttendanceCache_();
}

// 2点の緯度経度間の距離をメートルで返す（Haversine formula）
function _haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000, toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// 店舗の基準座標（app_settingsの'attendance_store_coords'キー、{storeId:{lat,lng}}のJSON）と
// 打刻位置の距離を計算し、ATTENDANCE_THRESHOLD_M以内かどうかを判定した上で1行追加/更新する。
// 記録は「出勤のみ・退勤なし」の1日1回想定の機能なので、同じ店舗・同じ名前で当日既に打刻済みの
// 行があれば新規追加せず上書き更新する（判定外の場所で押した後、判定内の場所で押し直した場合等に
// 対応。連打や複数端末からのほぼ同時押しで別々の行が2つできてしまう問題も、この「当日1人1行」への
// 統一で結果的に解消される——クライアント側の連打防止(doAttendanceClockInのボタン無効化)は
// あくまで補助で、こちらがデータ上の最終防御）
function saveAttendance(storeId, name, lat, lng) {
  const sheet = getSheet(SHEET_ATTENDANCE);
  ensureHeaders(sheet, ATTENDANCE_COLS);

  const coordsSetting = getSettings().find(s => s.key === 'attendance_store_coords');
  const coordsMap = coordsSetting ? JSON.parse(coordsSetting.value || '{}') : {};
  const base = coordsMap[storeId];
  let withinRange = '';
  if (base && base.lat != null && base.lng != null && lat != null && lng != null) {
    const dist = _haversineMeters(Number(lat), Number(lng), Number(base.lat), Number(base.lng));
    withinRange = dist <= ATTENDANCE_THRESHOLD_M;
  }

  const now = new Date();
  // 「同じ日に同じ人がもう一度打刻したら上書き」の"同じ日"は暦日ではなく営業日(AM4:30締め)で
  // 判定する(2026-09-11変更)。暦日のままだと、閉店直後で日付をまたいだ深夜0時台の打刻(前日の
  // 営業扱い)が、翌日の正当な打刻で上書きされて消えてしまう事故があったため
  // (大塚駅南口店で発生、経緯は該当のやり取り参照)。
  const todayBizDate = _businessDateFromDateTime_(Utilities.formatDate(now, _sheetTz(), 'yyyy-MM-dd HH:mm:ss'));
  let updatedExisting = false;
  if (sheet.getLastRow() > 1) {
    const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    const idIdx = hdrs.indexOf('id'), storeIdx = hdrs.indexOf('store_id'), nameIdx = hdrs.indexOf('name'), dateIdx = hdrs.indexOf('clocked_at');
    // 該当行の絞り込みに使う列(id/store_id/name/clocked_at)までだけを読む(2026-08-01追加)。
    // lat/lng/within_range列は判定に不要なので読まない——inventory_logと同じ理由で列を絞った
    // (出勤履歴は3ヶ月パージがあるため無限には増えないが、店舗数が増えるほど直近3ヶ月分の
    // 行数も比例して増えるため、同じ最適化を適用する)
    const narrowCols = Math.max(idIdx, storeIdx, nameIdx, dateIdx) + 1;
    const data = sheet.getRange(2, 1, sheet.getLastRow() - 1, narrowCols).getValues();
    for (let i = data.length - 1; i >= 0; i--) {
      if (String(data[i][storeIdx]) !== String(storeId)) continue;
      if ((data[i][nameIdx] || '') !== (name || '')) continue;
      const clocked = _dateTimeStr(data[i][dateIdx]);
      if (!clocked || _businessDateFromDateTime_(clocked) !== todayBizDate) continue;
      sheet.getRange(i + 2, 1, 1, ATTENDANCE_COLS.length).setValues([[data[i][idIdx], storeId, name, now, lat, lng, withinRange]]);
      updatedExisting = true;
      break;
    }
  }
  if (!updatedExisting) sheet.appendRow([Utilities.getUuid(), storeId, name, now, lat, lng, withinRange]);
  _invalidateAttendanceCache_();
  // 通知の送信はここでは行わず、_notifyに要否だけ載せてdoPostへ返す（doPostがLockService解放後に送信する。
  // 通知はシートの読み書きと競合しない独立した処理なので、他店舗の書き込みをブロックする理由が無い）
  const result = { ok: true, withinRange, updated: updatedExisting };
  if (withinRange === false) result._notify = { type: 'attendanceGpsIssue', storeId, name };
  return result;
}

// 業務開始履歴の取り消し(2026-09-05追加)。パートナーが休みの日に誤って(社員が代わりに等)
// 打刻ボタンを押してしまった場合の管理者側修正用。deleteLeaveRequestと同じパターンで
// id列だけ先に絞り込んでから該当行を削除する。打刻はもともと「出勤のみ・退勤なし」で
// 取り消し(退勤)という概念が無い機能のため、通知は送らずサイレントに削除する。
// ロックはdoPost経由(通常の書き込み系アクション)なら外側で既に取得済み、doGet経由(この関数専用の
// 一時的な管理者操作)なら呼び出し側(doGetの'deleteAttendance'分岐)で個別に取る——doPostの外側
// ロックと二重に取得すると同一実行内でのwaitLockになるため、ここ自体では取らない。
function deleteAttendance(id) {
  const sheet = getSheet(SHEET_ATTENDANCE);
  if (sheet.getLastRow() <= 1) return { ok: true };
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const idIdx = hdrs.indexOf('id');
  const idVals = sheet.getRange(2, idIdx + 1, sheet.getLastRow() - 1, 1).getValues();
  let matchRow = -1;
  for (let i = 0; i < idVals.length; i++) {
    if (String(idVals[i][0]) === String(id)) { matchRow = i + 2; break; }
  }
  if (matchRow > 0) {
    sheet.deleteRow(matchRow);
    _invalidateAttendanceCache_();
    return { ok: true, deleted: true };
  }
  return { ok: true, deleted: false };
}

// GPS要確認（基準座標から離れた場所での打刻）は翌朝のバッチを待たずその場で通知する
function notifyAttendanceGpsIssue_(storeId, name) {
  try {
    const who = name ? name + 'さん' : '担当者';
    sendLineWorksNotification('【GPS要確認】' + who + 'の業務開始打刻が、店舗から離れた場所として記録されました。（店舗ID: ' + _storeIdLabel_(storeId) + '）', _attendanceLineWorksChannel_(storeId));
  } catch(e) {
    console.error('LINE WORKS通知エラー:', e.message);
  }
}

// ----------------------------------------------------------------
// attendance_leave（休み申請）
// ----------------------------------------------------------------

// storeIdを渡すと自店舗分のみ、省略すると全店舗分を返す（パートナー/管理者で共通利用）
// getAttendanceと同じ狙い(2026-07-24)。全店舗分の休み申請(整形済み)を短時間(25秒)だけキャッシュし、
// 1店舗だけのアクセスでも毎回シート全体を読み直さずに済むようにする。書き込み側
// (saveLeaveRequest/deleteLeaveRequest)が都度キャッシュを無効化するので、自分自身の直後の
// 再読み込みは必ず最新の状態になる
const LEAVE_REQUESTS_CACHE_KEY = 'leave_requests_rows_v1';
function _leaveRequestsRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(LEAVE_REQUESTS_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getSheet(SHEET_ATTENDANCE_LEAVE), ATTENDANCE_LEAVE_COLS)
    .map(r => Object.assign({}, r, { leave_date: _dateStr(r.leave_date), submitted_at: _dateTimeStr(r.submitted_at) }));
  try { cache.put(LEAVE_REQUESTS_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateLeaveRequestsCache_() {
  try { CacheService.getScriptCache().remove(LEAVE_REQUESTS_CACHE_KEY); } catch (e) {}
}

// 休み申請の日時(leave_date)から3ヶ月経過した行を自動削除する(2026-08-01追加、purgeOldAttendanceと
// 同じパターン)。休み申請はinventory_logと違い「過去分の恒久保存が必要な記録」ではなく、出勤履歴と
// 同じ運用ログという位置付けでよいとユーザーが明言したため、無期限蓄積をやめて3ヶ月でパージする。
// 読み取りのたびではなく日次バッチ(sendDailyAttendanceCheck)側でのみ呼ぶ(attendanceと同じ理由)
function purgeOldLeaveRequests() {
  const sheet = getSheet(SHEET_ATTENDANCE_LEAVE);
  if (sheet.getLastRow() <= 1) return;
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - 3);
  const limitStr = Utilities.formatDate(cutoff, _sheetTz(), 'yyyy-MM-dd');
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const dateIdx = hdrs.indexOf('leave_date');
  if (dateIdx < 0) return;
  let deleted = false;
  for (let i = data.length - 1; i >= 1; i--) {
    const d = _dateStr(data[i][dateIdx]);
    if (!d || d >= limitStr) continue;
    sheet.deleteRow(i + 1);
    deleted = true;
  }
  if (deleted) _invalidateLeaveRequestsCache_();
}

function getLeaveRequests(storeId) {
  let rows = _leaveRequestsRowsCached_();
  if (storeId) rows = rows.filter(r => String(r.store_id) === String(storeId));
  return rows.slice().sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)));
}

// 「業務開始」タブを開いた時、getAttendance/getLeaveRequestsを別々に2往復させず1回にまとめる。
// クライアント側は既にPromise.allで並列取得していたが、Apps Script呼び出し自体の起動
// オーバーヘッドは並列化しても1回分減らせないため、getInventoryTabDataと同じ狙いで
// 往復回数を2回→1回に減らすのが目的（各データの中身・絞り込みロジックは変えていない）。
// 片方が例外を投げても他方を巻き添えにしないよう個別にtry/catchする
// ----------------------------------------------------------------
// onboarding(ガイダンスの修了記録)
// ----------------------------------------------------------------
// 同じ人が同じ章をやり直した時も行を足す(やり直しの記録も残す)。一覧側で最初の修了日を使う
function saveOnboardingProgress(name, storeId, chapter, chapterTitle, deviceId) {
  name = String(name || '').trim();
  if (!name || !chapter) return { error: 'name/chapterは必須です' };
  const sheet = getSheet(SHEET_ONBOARDING);
  ensureHeaders(sheet, ONBOARDING_COLS);
  sheet.appendRow([Utilities.getUuid(), name, storeId || '', String(chapter), chapterTitle || '', new Date(), deviceId || '']);
  return { ok: true };
}
// nameを指定するとその人の分だけ(別の端末で続きをする時に、終わった章を引き継ぐため)
function getOnboardingProgress(name) {
  const sheet = getSheet(SHEET_ONBOARDING);
  ensureHeaders(sheet, ONBOARDING_COLS);
  let rows = sheetRows(sheet, ONBOARDING_COLS).map(r => Object.assign(r, { completed_at: _dateTimeStr(r.completed_at) }));
  if (name) rows = rows.filter(r => String(r.name).trim() === String(name).trim());
  return rows;
}

function getAttendanceTabData(storeId) {
  const result = { history: [], leaveRequests: [] };
  try { result.history = getAttendance(storeId); }
  catch (e) { result.historyError = e.message; }
  try { result.leaveRequests = getLeaveRequests(storeId); }
  catch (e) { result.leaveRequestsError = e.message; }
  return result;
}

// 承認ステップなし、申請した瞬間に即時確定（2026-07-23確定仕様）。
// 申請日が「申請時点の翌日」または「申請時点の当日」の場合のみ、翌朝8:30の日次通知を待たずその場で
// LINE WORKS通知する（代打調整等の対応余地を残すため。当日分も2026-08-05よりリアルタイム通知対象に追加）。
// 翌々日以降の申請は日次まとめ通知(sendDailyAttendanceCheck)に含める。
function saveLeaveRequest(storeId, name, leaveDate) {
  const sheet = getSheet(SHEET_ATTENDANCE_LEAVE);
  ensureHeaders(sheet, ATTENDANCE_LEAVE_COLS);
  sheet.appendRow([Utilities.getUuid(), storeId, name, leaveDate, new Date()]);
  _invalidateLeaveRequestsCache_();

  // 通知の送信はここでは行わず、_notifyに要否だけ載せてdoPostへ返す（doPostがLockService解放後に送信する）
  const result = { ok: true };
  const today = Utilities.formatDate(new Date(), _sheetTz(), 'yyyy-MM-dd');
  const tomorrow = Utilities.formatDate(new Date(Date.now() + 24*60*60*1000), _sheetTz(), 'yyyy-MM-dd');
  if (leaveDate === tomorrow) result._notify = { type: 'leaveRequestTomorrow', storeId, name, leaveDate };
  else if (leaveDate === today) result._notify = { type: 'leaveRequestToday', storeId, name, leaveDate };
  return result;
}

function notifyLeaveRequestTomorrow_(storeId, name, leaveDate) {
  try {
    const who = name ? name + 'さん' : 'パートナーさん';
    const md = leaveDate.slice(5).replace('-', '/');
    sendLineWorksNotification('【休み申請】' + who + 'が明日(' + md + ')休み申請をしました。（店舗ID: ' + _storeIdLabel_(storeId) + '）\n当日の現地対応方針の確定が必要です。', _leaveLineWorksChannel_(storeId));
  } catch(e) {
    console.error('LINE WORKS通知エラー:', e.message);
  }
}

// 2026-08-05追加。当日休みは従来「グループトークに直接連絡」の運用に任せてリアルタイム通知の
// 対象外だったが、ポータル申請自体は当日分も行われる実態に合わせ、当日申請も即時通知するようにした。
function notifyLeaveRequestToday_(storeId, name, leaveDate) {
  try {
    const who = name ? name + 'さん' : 'パートナーさん';
    const md = leaveDate.slice(5).replace('-', '/');
    sendLineWorksNotification('【休み申請】' + who + 'が本日(' + md + ')休み申請をしました。（店舗ID: ' + _storeIdLabel_(storeId) + '）\n当日の現地対応方針の確定が必要です。', _leaveLineWorksChannel_(storeId));
  } catch(e) {
    console.error('LINE WORKS通知エラー:', e.message);
  }
}

// キャンセル（取り消し）。承認ステップが無いのと同様、取り消しも即時反映（確認ステップ無し）。
// 取り消し対象が「取り消し時点の翌日」の休みだった場合のみ、既に翌日分として即時通知済み
// である可能性が高いため、取り消しもLINE WORKSで即時通知する（それ以外は日次まとめ通知止まりのため不要）。
function deleteLeaveRequest(id) {
  const sheet = getSheet(SHEET_ATTENDANCE_LEAVE);
  if (sheet.getLastRow() <= 1) return { ok: true };
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const idIdx = hdrs.indexOf('id'), storeIdx = hdrs.indexOf('store_id'),
        nameIdx = hdrs.indexOf('name'), dateIdx = hdrs.indexOf('leave_date');
  const result = { ok: true };
  // id列だけを先に読んで該当行を絞り込む(2026-08-01追加)。休み申請は出勤履歴と違い
  // 定期パージが無く無期限に蓄積するシートのため、inventory_logと同じ理由で列を絞った——
  // 該当行が見つかってから、その行だけ残りの列(store_id/name/leave_date)を読む
  const idVals = sheet.getRange(2, idIdx + 1, sheet.getLastRow() - 1, 1).getValues();
  let matchRow = -1;
  for (let i = 0; i < idVals.length; i++) {
    if (String(idVals[i][0]) === String(id)) { matchRow = i + 2; break; }
  }
  if (matchRow > 0) {
    const rowVals = sheet.getRange(matchRow, 1, 1, hdrs.length).getValues()[0];
    const storeId = rowVals[storeIdx];
    const name = rowVals[nameIdx];
    const leaveDate = _dateStr(rowVals[dateIdx]);
    sheet.deleteRow(matchRow);
    _invalidateLeaveRequestsCache_();
    const tomorrow = Utilities.formatDate(new Date(Date.now() + 24*60*60*1000), _sheetTz(), 'yyyy-MM-dd');
    if (leaveDate === tomorrow) result._notify = { type: 'leaveRequestCancelled', storeId, name, leaveDate };
  }
  return result;
}

function notifyLeaveRequestCancelled_(storeId, name, leaveDate) {
  try {
    const who = name ? name + 'さん' : 'パートナーさん';
    const md = leaveDate.slice(5).replace('-', '/');
    sendLineWorksNotification('【休み申請取消】' + who + 'の明日(' + md + ')の休み申請が取り消されました。（店舗ID: ' + _storeIdLabel_(storeId) + '）', _leaveLineWorksChannel_(storeId));
  } catch(e) {
    console.error('LINE WORKS通知エラー:', e.message);
  }
}

// ----------------------------------------------------------------
// delivery_history（発注を「納品済み」にした際の履歴ログ）
// ----------------------------------------------------------------
// メインのSHEET_ID側とは別スプレッドシート（DELIVERY_HISTORY_SHEET_ID）に追記専用で記録する
// （INVENTORY_SHEET_IDへの相乗りも検討したが、棚卸機能自体がまだ未着手でこのIDが存在しない
// ため、2026-07-18時点では独立した専用スプレッドシートとする）。
// ordersのような全件削除→再送信ではなく1行追記のみのため、複数リクエストが競合しても
// 既存データを巻き添えで消すことがない。自動削除もしない（消えては困る記録のため）——
// 取得側はgetLostItemsと同じ「month指定で絞り込み」に対応しつつ、month省略時はデフォルトで
// 直近3ヶ月分のみ返す（店舗の運用年数が経つにつれ全件取得・描画が重くなるのを防ぐため。
// データ自体は消えないので、古い分を見たい時はmonthを指定して呼び出せばよい）。
function getDeliveryHistorySheet() {
  const ss = SpreadsheetApp.openById(DELIVERY_HISTORY_SHEET_ID);
  return ss.getSheetByName(SHEET_DELIVERY_HISTORY) || ss.insertSheet(SHEET_DELIVERY_HISTORY);
}

// bug_reports/bug_report_comments用。getDeliveryHistorySheetと全く同じ考え方で、メインの
// SHEET_IDとは別のBUGREPORT_SHEET_IDを開く(2026-09-19追加)
function getBugReportSheetFile_(sheetName) {
  const ss = SpreadsheetApp.openById(BUGREPORT_SHEET_ID);
  return ss.getSheetByName(sheetName) || ss.insertSheet(sheetName);
}

// タイムゾーンはSHEET_ID側と共有せず、発注履歴スプレッドシート自体のものを使う
// （_invSheetTzと同じ理由。別Driveのスプレッドシートなのでタイムゾーンが異なる可能性がある）
let _cachedDelHistTz = null;
function _delHistSheetTz() {
  if (!_cachedDelHistTz) _cachedDelHistTz = SpreadsheetApp.openById(DELIVERY_HISTORY_SHEET_ID).getSpreadsheetTimeZone();
  return _cachedDelHistTz;
}
function _delHistDateStr(v) {
  if (v instanceof Date) return Utilities.formatDate(v, _delHistSheetTz(), 'yyyy-MM-dd');
  return v || null;
}
function _delHistDateTimeStr(v) {
  if (v instanceof Date) return Utilities.formatDate(v, _delHistSheetTz(), 'yyyy-MM-dd HH:mm:ss');
  return v || null;
}

// 納品確認日（delivered_at）から30日経過した履歴を自動削除する
// （2026-07-18時点でのユーザー指示：以前のlocalStorage版purgeHistoryと同じ「1ヶ月保存→自動削除」の
// 仕様を維持する。ただし今回はGAS側の共有スプレッドシートに対して行うため、どの端末から見ても
// 同じ基準で削除・表示される）
function purgeOldDeliveryHistory() {
  const sheet = getDeliveryHistorySheet();
  if (sheet.getLastRow() <= 1) return;
  const limit = Date.now() - 30*24*60*60*1000;
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const idx = hdrs.indexOf('delivered_at');
  if (idx < 0) return;
  for (let i = data.length - 1; i >= 1; i--) {
    const v = data[i][idx];
    const t = v instanceof Date ? v.getTime() : Number(v);
    if (t && t > limit) continue;
    sheet.deleteRow(i + 1);
  }
  _invalidateDeliveryHistoryCache_();
}

// 全店舗分の納品履歴(整形済み)を短時間(25秒)だけCacheServiceに保持する（2026-07-24、
// attendance/leave_requests/lost_itemsと同じ狙い）。書き込み側
// (saveDeliveryHistory/clearDeliveryHistory/purgeOldDeliveryHistory)が都度キャッシュを
// 無効化するので、自分自身の直後の再読み込みは必ず最新の状態になる
const DELIVERY_HISTORY_CACHE_KEY = 'delivery_history_rows_v1';
function _deliveryHistoryRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(DELIVERY_HISTORY_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  const rows = sheetRows(getDeliveryHistorySheet(), DELIVERY_HISTORY_COLS).map(r => ({
    ...r,
    request_date: _delHistDateStr(r.request_date),
    order_date: _delHistDateStr(r.order_date),
    delivery_date: _delHistDateStr(r.delivery_date),
    delivered_at_str: _delHistDateTimeStr(r.delivered_at),
    delivered_at: r.delivered_at instanceof Date ? r.delivered_at.getTime() : (Number(r.delivered_at) || null),
  }));
  try { cache.put(DELIVERY_HISTORY_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
function _invalidateDeliveryHistoryCache_() {
  try { CacheService.getScriptCache().remove(DELIVERY_HISTORY_CACHE_KEY); } catch (e) {}
}

// ※以前はここでpurgeOldDeliveryHistory()を毎回実行していたが、attendance/lost_itemsと同じ理由で
// 日次バッチ(sendDailyOrderNotification内)側でのみ実行するよう移動した
function getDeliveryHistory(storeId, month) {
  let rows = _deliveryHistoryRowsCached_();
  if (storeId) rows = rows.filter(r => String(r.store_id) === String(storeId));
  if (month) rows = rows.filter(r => String(r.delivered_at_str || '').startsWith(month));
  return rows.slice().sort((a, b) => (b.delivered_at||0) - (a.delivered_at||0));
}

function saveDeliveryHistory(storeId, row) {
  const sheet = getDeliveryHistorySheet();
  ensureHeaders(sheet, DELIVERY_HISTORY_COLS);
  sheet.appendRow(DELIVERY_HISTORY_COLS.map(c => {
    if (c === 'store_id') return storeId;
    if (c === 'delivered_at') return new Date();
    const v = row ? row[c] : null;
    return (v === undefined || v === null) ? '' : v;
  }));
  _invalidateDeliveryHistoryCache_();
  return { ok: true };
}

// 全店舗一括削除（clearAllOrders）からのみ呼ばれる想定。対象店舗の行をすべて削除する
function clearDeliveryHistory(storeId) {
  const sheet = getDeliveryHistorySheet();
  if (sheet.getLastRow() <= 1) return { ok: true };
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const sidIdx = hdrs.indexOf('store_id');
  if (sidIdx < 0) return { ok: true };
  for (let i = data.length - 1; i >= 1; i--) {
    if (String(data[i][sidIdx]) === String(storeId)) sheet.deleteRow(i + 1);
  }
  _invalidateDeliveryHistoryCache_();
  return { ok: true };
}

// 修正前のperiod_label自動変換バグにより、同じ店舗×年月の行が複数重複してしまったものを
// 統合するための一度限りのメンテナンス関数。Web公開はしておらず、Apps Scriptエディタから
// 直接（関数を選んでRunボタンで）実行する想定。updated_atが最新の行だけを残し、他は削除する。
function compactChecksheetData() {
  const sheet = getSheet(SHEET_CHECKSHEET);
  if (sheet.getLastRow() <= 1) return;
  const values = sheet.getDataRange().getValues();
  const sidIdx = values[0].indexOf('store_id'), pidIdx = values[0].indexOf('period_label');
  const updIdx = values[0].indexOf('updated_at');
  const keep = {}; // key -> { rowIndex, updatedAt }
  const toDelete = [];
  for (let i = 1; i < values.length; i++) {
    const key = String(values[i][sidIdx]) + '|' + _monthLabelStr(values[i][pidIdx]);
    const raw = values[i][updIdx];
    const updatedAt = raw instanceof Date ? raw.getTime() : (Date.parse(raw) || 0);
    if (!keep[key] || updatedAt >= keep[key].updatedAt) {
      if (keep[key]) toDelete.push(keep[key].rowIndex);
      keep[key] = { rowIndex: i + 1, updatedAt };
    } else {
      toDelete.push(i + 1);
    }
  }
  toDelete.sort((a, b) => b - a).forEach(r => sheet.deleteRow(r));
  // 残った行のperiod_labelも、念のためプレーンテキストへ固定し直す
  const pidCol = pidIdx + 1;
  Object.values(keep).forEach(({ rowIndex }) => {
    const cell = sheet.getRange(rowIndex, pidCol);
    const clean = _monthLabelStr(cell.getValue());
    cell.setNumberFormat('@').setValue(clean);
  });
  Logger.log('重複削除: %s行削除、%s件のユニークな店舗×年月が残りました', toDelete.length, Object.keys(keep).length);
  _invalidateChecksheetDataCache_();
}

// ----------------------------------------------------------------
// inventory_log（棚卸完了：期首/期末/消費量/デイリーカウントの月次送信）
// ----------------------------------------------------------------
// 棚卸集計は別スプレッドシート（別Driveの場合あり）のため、SHEET_IDとは別に開く。
// あらかじめこの実行アカウントに編集権限で共有しておくこと。
// sheetId省略時は現行のINVENTORY_SHEET_ID。年またぎの旧ファイル参照(_inventorySheetIdForPeriod_
// 経由)の時だけ明示的に別のsheetIdが渡される
function getInventorySheet(sheetId) {
  const ss = SpreadsheetApp.openById(sheetId || INVENTORY_SHEET_ID);
  return ss.getSheetByName(SHEET_INVENTORY) || ss.insertSheet(SHEET_INVENTORY);
}
// タイムゾーンはSHEET_ID側と共有せず、棚卸集計スプレッドシート自体のものを使う
// （_sheetTzと同じ理由。別Driveのスプレッドシートなのでタイムゾーンが異なる可能性がある）
// sheetIdごとにキャッシュする(年またぎで旧ファイルを開く場合、現行ファイルと異なる
// タイムゾーンの可能性もゼロではないため、使い回さず個別に取得する)
let _cachedInvTz = {};
function _invSheetTz(sheetId) {
  const id = sheetId || INVENTORY_SHEET_ID;
  if (!_cachedInvTz[id]) _cachedInvTz[id] = SpreadsheetApp.openById(id).getSpreadsheetTimeZone();
  return _cachedInvTz[id];
}
// "2026-06"のような年月文字列がSheetsに日付型セルへ自動変換されるのを防ぐ
// （_monthLabelStrと同じ問題。棚卸集計側のタイムゾーンを使う点だけが異なる）
function _invMonthLabelStr(v, sheetId) {
  if (v instanceof Date) return Utilities.formatDate(v, _invSheetTz(sheetId), 'yyyy-MM');
  return v || null;
}
// periodLabel(例: "2026-01")の年が、年またぎでファイルを切り替えた過去の年に該当する場合、
// INVENTORY_SHEET_ID_ARCHIVEに登録された旧ファイルIDを返す。該当しなければ現行のINVENTORY_SHEET_ID。
// getInventoryHistory(前期間読み取り)だけでなく、buildStoreInventorySheet/buildInventoryRollup/
// buildStockCheckMonthly/buildSalesCategoryCostRatio/runMonthlyStockCheckBackstop等、
// periodLabelを扱う関数は原則これで参照先ファイルを解決する(2026-09-12、店舗タブ等の書き込み先も
// 含めて統一——年をまたいだperiodLabelを常に現行ファイルへ書くと、旧ファイル側の同じ店舗タブと
// 分裂してしまうため)。dateStr("YYYY-MM-DD")を渡しても年の取り出し(先頭4文字)は同じロジックで
// 機能するため、_steraSheetIdsForRange_等の日付ベースの解決にもそのまま流用している。
function _inventorySheetIdForPeriod_(periodLabel) {
  const year = String(periodLabel || '').slice(0, 4);
  return (year && INVENTORY_SHEET_ID_ARCHIVE[year]) || INVENTORY_SHEET_ID;
}

// [fromDateExclusive, toDateInclusive]の日付範囲("YYYY-MM-DD"文字列、どちらもnull可)が
// またぎうる年をすべて洗い出し、対応する参照先ファイルIDの配列を返す(現行ファイルは常に含む)。
// stera_daily_sales/inventory_delivery_autoのような「複数日にまたがる範囲」を読む関数群で、
// 年をまたいだ範囲(例: 12月末〜1月)を1回の呼び出しで正しく合算できるようにするための共通ヘルパー
// (2026-09-12追加)。範囲の判定を跨いで対象外の年のファイルまで含めても、各ファイル内で日付フィルタが
// 効くため実害は無い(多少余分にファイルを開くだけ)——精密な年境界の切り分けより単純さを優先した。
function _steraSheetIdsForRange_(fromDateExclusive, toDateInclusive) {
  const fromYear = fromDateExclusive ? Number(String(fromDateExclusive).slice(0, 4)) : null;
  const toYear = toDateInclusive ? Number(String(toDateInclusive).slice(0, 4)) : new Date().getFullYear();
  const ids = [INVENTORY_SHEET_ID];
  Object.keys(INVENTORY_SHEET_ID_ARCHIVE).forEach(yearStr => {
    const year = Number(yearStr);
    if (fromYear !== null && year < fromYear) return;
    if (year > toYear) return;
    ids.push(INVENTORY_SHEET_ID_ARCHIVE[yearStr]);
  });
  return ids;
}

// inventory_log全体(生の2次元配列)を短時間(25秒)だけCacheServiceに保持する
// （2026-08-01、getInventoryHistory/buildStoreInventorySheet/buildStockCheckMonthly等、
// 棚卸完了1回につき複数の関数がそれぞれ独立にinventory_log全体を読み直しており、店舗数・
// 蓄積期間が増えるほど遅くなる設計だった——ユーザーから「店舗数が増えると遅くなるなら困る」と
// 指摘を受けて追加。attendance/leave_requests/lost_itemsで既に実績のある同じキャッシュパターン
// （[[project_internal_web_system]]の2026-07-24対応）をinventory_logにも適用した）。
// ⚠️ inventory_logは出勤ログ等と違い定期パージが無く際限なく蓄積するシートのため、
// CacheServiceの1キー100KB上限を超える規模になった時点でキャッシュが効かなくなり
// 都度読み直しに自然劣化する(エラーにはならない、その場合は今まで通りの動作に戻るだけ)。
// 将来的にデータ量がその規模に達したら、店舗×期間で読む範囲を絞り込む設計(別途検討)が必要になる。
const INVENTORY_LOG_CACHE_KEY = 'inventory_log_rows_v1';
// sheetId省略時は現行ファイル(従来通りの挙動・キャッシュキーも変えない)。年またぎで旧ファイルを
// 指定された場合だけキャッシュキーをsheetIdごとに分ける(現行ファイルのキャッシュと混ざらないように)
function _inventoryLogRowsCached_(sheetId) {
  const id = sheetId || INVENTORY_SHEET_ID;
  const cache = CacheService.getScriptCache();
  const cacheKey = id === INVENTORY_SHEET_ID ? INVENTORY_LOG_CACHE_KEY : (INVENTORY_LOG_CACHE_KEY + ':' + id);
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const sheet = getInventorySheet(id);
  const data = sheet.getLastRow() > 1 ? sheet.getDataRange().getValues() : [];
  // Date型セルはJSON化でUTC文字列に化けてしまうため、キャッシュに入れる前に文字列化しておく
  // （_invMonthLabelStr等が期待する形に later 変換できるよう、素朴なISO風文字列に揃える）
  const safe = data.map(row => row.map(v =>
    v instanceof Date ? Utilities.formatDate(v, _invSheetTz(id), "yyyy-MM-dd'T'HH:mm:ss") : v
  ));
  try { cache.put(cacheKey, JSON.stringify(safe), 25); } catch (e) {} // 100KB超過時は諦めて次回も都度読む
  return safe;
}
// sheetId省略時は現行ファイルのキャッシュのみ無効化(従来通り)。年またぎで旧ファイルへ書き込んだ
// 場合はそちらのキャッシュキーを無効化する必要がある(saveInventorySnapshot参照、2026-09-12)
function _invalidateInventoryLogCache_(sheetId) {
  const id = sheetId || INVENTORY_SHEET_ID;
  const cacheKey = id === INVENTORY_SHEET_ID ? INVENTORY_LOG_CACHE_KEY : (INVENTORY_LOG_CACHE_KEY + ':' + id);
  try { CacheService.getScriptCache().remove(cacheKey); } catch (e) {}
}

// periodLabelの年が年またぎで切り替えた過去の年ならINVENTORY_SHEET_ID_ARCHIVE側の旧ファイルを、
// そうでなければ現行ファイルを自動的に読みに行く(2026-09-12追加)。呼び出し側(getInventoryTabData等)は
// prevPeriodLabelが去年のものかどうかを意識する必要はない
function getInventoryHistory(storeId, periodLabel) {
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const data = _inventoryLogRowsCached_(sheetId);
  if (data.length <= 1) return [];
  const rows = data.slice(1).map(row => {
    const obj = {};
    // ヘッダーの表示テキスト(日本語)ではなく、INVENTORY_COLSの宣言順=物理列位置として読む
    INVENTORY_COLS.forEach((c, i) => { obj[c] = i < row.length ? row[i] : null; });
    obj.period_label = _invMonthLabelStr(obj.period_label, sheetId);
    return obj;
  });
  return rows.filter(r =>
    (!storeId || String(r.store_id) === String(storeId)) &&
    (!periodLabel || r.period_label === String(periodLabel))
  );
}

// 発注タブでの発注数量の初期提案に使う(2026-08-11追加)。指定店舗について商品コードごとに
// 直近(period_labelが最も新しい)棚卸の消費量を返す。商品名ではなく商品コードをキーにするのは、
// 発注側のPRODUCTS(商品名)と棚卸側のinventory_log(商品名+商品コード)を突き合わせる際、
// 表記ゆれではなく一意な商品コードで結びつけたいというユーザー要望による。
// 消費量が空欄(未入力)や0以下の行は候補から除外する(発注数量の提案としては意味を持たないため)。
// 年またぎ対応(2026-09-12追加): getInventoryHistoryと違い、この関数は「前期間」ではなく
// 「直近に見つかった実績」を店舗単位で探すため、periodLabelの年から参照先を決める
// _inventorySheetIdForPeriod_はそのまま使えない。年が明けてからその店舗がまだ一度もその年の
// 棚卸を送信していない間は、現行ファイルにその店舗の行が1件も無い状態になり提案が空になって
// しまう——現行ファイルで1件も見つからなければ、INVENTORY_SHEET_ID_ARCHIVEのうち最も新しい年の
// 旧ファイルにフォールバックして同じロジックで探し直す(年始の発注提案が空になる問題への対応)。
function getLatestConsumptionByCode(storeId) {
  const result = _latestConsumptionByCodeFromSheet_(storeId, INVENTORY_SHEET_ID);
  if (Object.keys(result).length) return result;
  const archiveYears = Object.keys(INVENTORY_SHEET_ID_ARCHIVE).sort().reverse(); // 新しい年から順に試す
  for (let i = 0; i < archiveYears.length; i++) {
    const fallback = _latestConsumptionByCodeFromSheet_(storeId, INVENTORY_SHEET_ID_ARCHIVE[archiveYears[i]]);
    if (Object.keys(fallback).length) return fallback;
  }
  return result;
}
function _latestConsumptionByCodeFromSheet_(storeId, sheetId) {
  const data = _inventoryLogRowsCached_(sheetId);
  const result = {};
  if (data.length <= 1) return result;
  const codeIdx   = INVENTORY_COLS.indexOf('code');
  const sidIdx     = INVENTORY_COLS.indexOf('store_id');
  const periodIdx  = INVENTORY_COLS.indexOf('period_label');
  const consIdx    = INVENTORY_COLS.indexOf('consumption');
  const latestPeriodByCode = {};
  for (let i = 1; i < data.length; i++) {
    const row = data[i];
    if (String(row[sidIdx]) !== String(storeId)) continue;
    const code = row[codeIdx];
    if (!code) continue;
    const consumption = row[consIdx];
    if (consumption === '' || consumption === null || consumption === undefined) continue;
    const n = Number(consumption);
    if (!(n > 0)) continue;
    const period = _invMonthLabelStr(row[periodIdx], sheetId);
    if (!latestPeriodByCode[code] || period > latestPeriodByCode[code]) {
      latestPeriodByCode[code] = period;
      result[code] = n;
    }
  }
  return result;
}

// 同じ店舗×年月の既存行を全て削除してから送信内容を書き直す（当月分は何度でも上書き修正できる）。
// ⚠️2026-07-31、マージ方式に変更(ユーザー指摘で発覚した事故を受けての修正)：
// パートナーがPCとスマホ等、複数端末で棚卸を入力する場合(例: PCでドリンク類、スマホでお菓子類を
// それぞれ入力)、期末在庫などの入力状態はブラウザのlocalStorageに端末ごとに保持されるため、
// 片方の端末では他方の端末で入力した商品の値を知らない。そのまま従来の「全削除→丸ごと書き直し」
// をすると、後から送信した端末が「未入力(空欄)」で送ってきた商品を、既に別端末で入力・保存済み
// だった値までまとめて空欄に上書きしてしまう事故が起きていた(渋谷神南店・2026年7月で発生)。
// 対策：今回送信された値が空欄(未入力)の項目は、既存のシート上の値をそのまま残す。値が明示的に
// 入っている項目(0や実際の数値・文字列)は今回の送信内容で正しく上書きする。「rowsを空配列で送って
// 削除する」という既存の使い方([[feature_inventory_phase1]]参照)は、削除自体は送信内容に関わらず
// 常に行われる(そのままの挙動)ため影響しない。
// この店舗×期間に該当する行番号(1-based、データ行のみ)だけをまず特定する。store_id・period_labelの
// 2列だけを読んで絞り込み、該当しない大多数の行は他の列も含めて一切読まない(2026-08-01追加)。
// ユーザーから「inventory_log全体を毎回読む設計は店舗数・年数が増えると重くなるのでは」と指摘を受け、
// saveInventorySnapshot(棚卸完了ボタンが実際に待つ処理)のこの部分だけ読み込み範囲を絞った。
// ※getInventoryHistory等の参照系はCacheServiceでの25秒キャッシュ(_inventoryLogRowsCached_)で対応済み
// だが、ここは複数端末での同時送信の正しいマージに直結するため、キャッシュ(最大25秒古い可能性)は
// 使わず常に最新のシートを直接読む——正確性を優先し、代わりに読む「列数」を絞ることで高速化する。
function _matchingInventoryLogRowNumbers_(sheet, storeId, periodLabel, sheetId) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const sidCol = INVENTORY_COLS.indexOf('store_id') + 1;
  const pidCol = INVENTORY_COLS.indexOf('period_label') + 1;
  const sidVals = sheet.getRange(2, sidCol, lastRow - 1, 1).getValues();
  const pidVals = sheet.getRange(2, pidCol, lastRow - 1, 1).getValues();
  const matchRows = [];
  for (let i = 0; i < sidVals.length; i++) {
    if (String(sidVals[i][0]) === String(storeId) && _invMonthLabelStr(pidVals[i][0], sheetId) === String(periodLabel)) {
      matchRows.push(i + 2); // 1-based行番号(見出し行の分+1)
    }
  }
  return matchRows;
}

// 年またぎ対応(2026-09-12): 送信されたperiodLabelの年から書き込み先ファイルを解決する
// (_inventorySheetIdForPeriod_)。以前は常に現行INVENTORY_SHEET_IDへ書いていたため、年次切り替え
// (INVENTORY_SHEET_ID_ARCHIVEへの登録+INVENTORY_SHEET_ID差し替え)を行った直後の数日間、
// 前年最終期間(例: "2026-12"、締めが翌月5日のため1/1〜1/5にも遅れて送信されうる)の遅延送信が
// 誤って新ファイルに書き込まれ、読み取り側(_inventorySheetIdForPeriod_経由で旧ファイルを見に行く)
// と食い違って迷子になる欠陥があった。periodLabelを見て書き込み先を決めることで、切り替えの
// タイミングに関わらず常に正しいファイルへ書き込まれるようにする。
function saveInventorySnapshot(storeId, periodLabel, rows, remarks) {
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const sheet = getInventorySheet(sheetId);
  ensureHeaders(sheet, INVENTORY_HEADERS_JA);
  const now = new Date().toISOString();

  // 削除前に、この店舗×期間の既存行を商品名(product)をキーに保持しておく(マージに使う)
  const existingByProduct = {};
  const remarksIdx = INVENTORY_COLS.indexOf('remarks');
  const prodIdx = INVENTORY_COLS.indexOf('product');
  const matchRows = _matchingInventoryLogRowNumbers_(sheet, storeId, periodLabel, sheetId);
  if (matchRows.length) {
    // 該当行は同じ送信でまとめて追記された連続ブロックであることが多いため、連続区間ごとに
    // まとめて1回のgetRangeで読む(該当行がバラバラでも正しく動くが、連続していれば読み込み回数が減る)
    const runs = [];
    let runStart = matchRows[0], runPrev = matchRows[0];
    for (let i = 1; i <= matchRows.length; i++) {
      const cur = matchRows[i];
      if (cur !== runPrev + 1) {
        runs.push([runStart, runPrev]);
        runStart = cur;
      }
      runPrev = cur;
    }
    runs.forEach(([start, end]) => {
      const vals = sheet.getRange(start, 1, end - start + 1, INVENTORY_COLS.length).getValues();
      vals.forEach(v => { existingByProduct[v[prodIdx]] = v; });
    });
    // 末尾側から削除して行番号ズレを避ける(既存の削除順ルールを踏襲)
    matchRows.slice().sort((a, b) => b - a).forEach(r => sheet.deleteRow(r));
  }

  if (rows && rows.length) {
    // remarksは店舗×期間で1つだけの値(全商品行に同じ値を複製する仕様)。今回の送信が空欄なら、
    // 既存行のうちどれか1つに残っている値を引き継ぐ(remarksを消した端末の送信で他端末の備考を消さない)
    const anyExisting = Object.values(existingByProduct)[0];
    const effectiveRemarks = remarks || (anyExisting ? anyExisting[remarksIdx] : '');
    const newRows = rows.map(r => {
      const existing = existingByProduct[r.product];
      return INVENTORY_COLS.map((c, i) => {
        if (c === 'period_label') return periodLabel;
        if (c === 'store_id')     return storeId;
        if (c === 'remarks')      return effectiveRemarks;
        if (c === 'updated_at')   return now;
        if (c === 'store_type')   return _isFcStore_(storeId) ? 'FC' : '直営';
        const v = r[c];
        if (v === undefined || v === null || v === '') {
          // 今回未入力(空欄)の項目は、既存のシート上の値をそのまま残す(他端末の入力を消さない)
          return existing ? existing[i] : '';
        }
        return v;
      });
    });
    const startRow = sheet.getLastRow() + 1;
    // period_labelが"YYYY-MM"のまま日付型に自動変換されないよう、書き込み前にプレーンテキスト形式へ固定する
    sheet.getRange(startRow, INVENTORY_COLS.indexOf('period_label') + 1, newRows.length, 1).setNumberFormat('@');
    sheet.getRange(startRow, 1, newRows.length, INVENTORY_COLS.length).setValues(newRows);
    // 備考(remarks)は店舗×期間で1つの「棚卸備考」を全商品行に同じ値として複製しているだけなので、
    // 同一値が並ぶ見た目の重複感を減らすため月ブロック内で縦結合する(2026-07-28、ユーザー指摘)。
    // 結合すると先頭行以外は空になる(Sheetsの結合セル仕様)——remarksはgetInventoryHistory経由で
    // 「先月実績参考」表示にも使われているが、いずれかの商品行に値があれば拾う実装なので実害は
    // 小さいと判断した上で結合する
    if (newRows.length > 1) {
      const remarksCol = INVENTORY_COLS.indexOf('remarks') + 1;
      sheet.getRange(startRow, remarksCol, newRows.length, 1).setVerticalAlignment('middle').merge();
      // 更新日時(M列)も備考と同じ理由(見た目の重複感を減らす)で縦結合する(2026-08-11、ユーザー指摘)。
      // 全商品行に同じnowを書き込む処理自体は変えず、表示だけ月ブロック先頭行の1か所にまとめる
      const updatedAtCol = INVENTORY_COLS.indexOf('updated_at') + 1;
      sheet.getRange(startRow, updatedAtCol, newRows.length, 1).setVerticalAlignment('middle').merge();
    }
    // 渋谷神南タブへの自動反映(buildStoreInventorySheet)はここでは呼ばない——doPostは同期実行のため
    // ここで呼ぶと「棚卸完了」ボタンの応答がその処理時間分遅くなり、送信中の表示が長引く原因になった
    // (2026-07-28、ユーザー指摘で発覚)。代わりにindex.html側(_submitInventoryInner)がこの保存の
    // 成功後に別リクエストとして(結果を待たずに)呼び出す形にした
  }
  // inventory_logの内容が変わったため、getInventoryHistory/buildStoreInventorySheet等が使う
  // キャッシュを無効化する(2026-08-01追加)。これを忘れると、直後にbuildStoreInventorySheetが
  // 別リクエストとして走った際に25秒以内は古いデータのままになってしまう
  _invalidateInventoryLogCache_(sheetId);
  return { ok: true };
}

// inventory_logの既存データ(saveInventorySnapshotのL列結合対応より前に書かれた行)に遡って
// 備考(remarks)列の結合を適用するワンショット移行用。店舗ID+期間が連続する行をひとまとまりの
// ブロックとみなして結合する(inventory_logは店舗×期間ごとに連続して書き込まれる運用のため、
// 通常は連続しているはずだが、手動並び替え等で連続性が崩れている場合はブロックが分断されうる)。
// ?action=mergeInventoryLogRemarksBlocks で実行、何度でも安全に再実行可(既存の結合はunmerge
// してから組み直す)。
function mergeInventoryLogRemarksBlocks() {
  const sheet = getInventorySheet();
  if (sheet.getLastRow() <= 1) return { ok: true, merged: 0 };
  const remarksCol = INVENTORY_COLS.indexOf('remarks') + 1;
  const sidIdx = INVENTORY_COLS.indexOf('store_id'), pidIdx = INVENTORY_COLS.indexOf('period_label');
  const lastRow = sheet.getLastRow();
  const values = sheet.getRange(2, 1, lastRow - 1, INVENTORY_COLS.length).getValues();

  sheet.getRange(2, remarksCol, lastRow - 1, 1).breakApart(); // 既存の結合を一旦解除してから組み直す

  let merged = 0;
  let blockStart = 0;
  const keyOf = i => `${values[i][sidIdx]} ${_invMonthLabelStr(values[i][pidIdx])}`;
  for (let i = 1; i <= values.length; i++) {
    if (i === values.length || keyOf(i) !== keyOf(blockStart)) {
      const blockLen = i - blockStart;
      if (blockLen > 1) {
        sheet.getRange(2 + blockStart, remarksCol, blockLen, 1).setVerticalAlignment('middle').merge();
        merged++;
      }
      blockStart = i;
    }
  }
  return { ok: true, merged };
}

// ----------------------------------------------------------------
// inventory_delivery_auto（発注タブの「納品済み」から自動集計する当月納品）
// ----------------------------------------------------------------
// saveInventorySnapshotのような全件削除→再送信ではなく、追記のみのログにする。
// 複数店舗・端末から同時に「納品済み」が押されても、他の記録を消してしまう事故が起きない。
// 同じ棚卸集計スプレッドシート（INVENTORY_SHEET_ID）内に新規シートとして持つ
const SHEET_DELIVERY_AUTO  = 'inventory_delivery_auto';
const DELIVERY_AUTO_COLS   = ['period_label', 'store_id', 'product', 'qty', 'recorded_at'];

// sheetId省略時は現行ファイル。年またぎ対応(2026-09-12)でgetInventorySheetと同じパターンにする
function getDeliveryAutoSheet(sheetId) {
  const ss = SpreadsheetApp.openById(sheetId || INVENTORY_SHEET_ID);
  return ss.getSheetByName(SHEET_DELIVERY_AUTO) || ss.insertSheet(SHEET_DELIVERY_AUTO);
}

// 年またぎ対応(2026-09-12): saveInventorySnapshotと同じ理由で、periodLabelの年から書き込み先を
// 解決する。以前は常に現行ファイルへ書いていたため、年次切り替え直後に前年最終期間(締めが翌月5日の
// ため1/1〜1/5にも「納品済み」が押されうる)の記録が新ファイルに紛れ込み、読み取り側(旧ファイルを
// 見に行く)と食い違って迷子になる欠陥があった。
function recordInventoryDelivery(storeId, periodLabel, product, qty) {
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const sheet = getDeliveryAutoSheet(sheetId);
  ensureHeaders(sheet, DELIVERY_AUTO_COLS);
  const row = DELIVERY_AUTO_COLS.map(c => {
    if (c === 'period_label') return periodLabel;
    if (c === 'store_id')     return storeId;
    if (c === 'product')      return product;
    if (c === 'qty')          return qty;
    if (c === 'recorded_at')  return new Date().toISOString();
    return '';
  });
  const startRow = sheet.getLastRow() + 1;
  // period_labelが"YYYY-MM"のまま日付型に自動変換されないよう固定
  sheet.getRange(startRow, DELIVERY_AUTO_COLS.indexOf('period_label') + 1, 1, 1).setNumberFormat('@');
  sheet.getRange(startRow, 1, 1, DELIVERY_AUTO_COLS.length).setValues([row]);
  _invalidateDeliveryAutoCache_(sheetId);
  return { ok: true };
}

// 店舗×期間の当月納品（自動）を商品名ごとに合計して返す
// 棚卸表タブを開くたびにinventory_delivery_autoシート全体を読み直していたため、
// 忘れ物/勤怠と同じ25秒キャッシュを追加する（2026-08-12、同時アクセスが多い時の負荷軽減）
const DELIVERY_AUTO_CACHE_KEY = 'delivery_auto_rows_v1';
// sheetId省略時は現行ファイル(従来通りキャッシュキーも変えない)。年またぎでperiodLabelの年が
// 過去のものだった場合だけ_inventorySheetIdForPeriod_経由で旧ファイルのsheetIdが渡される
function _deliveryAutoRowsCached_(sheetId) {
  const id = sheetId || INVENTORY_SHEET_ID;
  const cache = CacheService.getScriptCache();
  const cacheKey = id === INVENTORY_SHEET_ID ? DELIVERY_AUTO_CACHE_KEY : (DELIVERY_AUTO_CACHE_KEY + ':' + id);
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const sheet = getDeliveryAutoSheet(id);
  let rows = [];
  if (sheet.getLastRow() > 1) {
    const data = sheet.getDataRange().getValues();
    const hdrs = data[0].map(String);
    const pIdx = hdrs.indexOf('period_label'), sIdx = hdrs.indexOf('store_id'),
          prIdx = hdrs.indexOf('product'), qIdx = hdrs.indexOf('qty');
    rows = data.slice(1).map(row => ({
      period_label: _invMonthLabelStr(row[pIdx], id), store_id: row[sIdx], product: row[prIdx], qty: Number(row[qIdx] || 0),
    }));
  }
  try { cache.put(cacheKey, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}
// sheetId省略時は現行ファイルのキャッシュのみ無効化。年またぎで旧ファイルへ書き込んだ場合は
// そちらのキャッシュキーを無効化する必要がある(recordInventoryDelivery参照、2026-09-12)
function _invalidateDeliveryAutoCache_(sheetId) {
  const id = sheetId || INVENTORY_SHEET_ID;
  const cacheKey = id === INVENTORY_SHEET_ID ? DELIVERY_AUTO_CACHE_KEY : (DELIVERY_AUTO_CACHE_KEY + ':' + id);
  try { CacheService.getScriptCache().remove(cacheKey); } catch (e) {}
}
// periodLabelの年から参照先ファイルを自動解決する(getInventoryHistoryと同じ_inventorySheetIdForPeriod_を再利用)
function getInventoryDeliveryAuto(storeId, periodLabel) {
  const totals = {};
  _deliveryAutoRowsCached_(_inventorySheetIdForPeriod_(periodLabel)).forEach(row => {
    if (String(row.store_id) !== String(storeId)) return;
    if (row.period_label !== String(periodLabel)) return;
    totals[row.product] = (totals[row.product] || 0) + row.qty;
  });
  return totals;
}

// ----------------------------------------------------------------
// inventory_delivery_manual（月初納品分など、アプリを通さない納品を本部が手入力）
// ----------------------------------------------------------------
// 本部が直接編集する外部スプレッドシート。読み取りのみ（appは書き込まない）。
// 商品は「商品コード」列で持つ（商品名は表記ゆれの元になるため使わない）。
// 商品コード→商品名の変換は、商品設定画面で保存されている値（app_settingsシートの
// all_productsキー、JSON文字列）を正とする。ハードコードされたPRODUCTS配列は
// クライアント側にしかないため、GAS側では必ずこちらを見る
const SHEET_DELIVERY_MANUAL = '手動納品';
const DELIVERY_MANUAL_COLS  = ['期間ラベル', '店舗ID', '商品コード', '数量'];

function getDeliveryManualSheet() {
  const ss = SpreadsheetApp.openById(MANUAL_DELIVERY_SHEET_ID);
  return ss.getSheetByName(SHEET_DELIVERY_MANUAL) || ss.insertSheet(SHEET_DELIVERY_MANUAL);
}

let _cachedManualDeliveryTz = null;
function _manualDeliverySheetTz() {
  if (!_cachedManualDeliveryTz) _cachedManualDeliveryTz = SpreadsheetApp.openById(MANUAL_DELIVERY_SHEET_ID).getSpreadsheetTimeZone();
  return _cachedManualDeliveryTz;
}
function _manualDeliveryMonthLabelStr(v) {
  if (v instanceof Date) return Utilities.formatDate(v, _manualDeliverySheetTz(), 'yyyy-MM');
  return v || null;
}

function getProductCodeMap() {
  const entry = getSettings().find(s => s.key === 'all_products');
  if (!entry || !entry.value) return {};
  let products;
  try { products = JSON.parse(entry.value); } catch (e) { return {}; }
  const map = {};
  products.forEach(p => { if (p.code) map[String(p.code)] = p.name; });
  return map;
}

// 棚卸表タブを開くたびに手動納品シート（本部が直接編集する外部スプレッドシート）
// 全体を読み直していたため、25秒キャッシュを追加する（2026-08-12、同時アクセスが多い時の
// 負荷軽減。appは書き込まない読み取り専用シートのため、無効化のトリガーは無く時間経過のみで
// 失効する——本部の編集が反映されるまで最大25秒のズレは許容）
const DELIVERY_MANUAL_CACHE_KEY = 'delivery_manual_rows_v1';
function _deliveryManualRowsCached_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(DELIVERY_MANUAL_CACHE_KEY);
  if (cached) return JSON.parse(cached);
  let rows = [];
  if (MANUAL_DELIVERY_SHEET_ID) {
    const sheet = getDeliveryManualSheet();
    if (sheet.getLastRow() > 1) {
      const data = sheet.getDataRange().getValues();
      const hdrs = data[0].map(String);
      const pIdx = hdrs.indexOf('期間ラベル'), sIdx = hdrs.indexOf('店舗ID'),
            cIdx = hdrs.indexOf('商品コード'), qIdx = hdrs.indexOf('数量');
      rows = data.slice(1).map((row, i) => ({
        sheetRow: i + 2, period_label: _manualDeliveryMonthLabelStr(row[pIdx]),
        store_id: row[sIdx], code: String(row[cIdx]), qty: Number(row[qIdx] || 0),
      }));
    }
  }
  try { cache.put(DELIVERY_MANUAL_CACHE_KEY, JSON.stringify(rows), 25); } catch (e) {}
  return rows;
}

// 店舗×期間の当月納品（手動）を商品名ごとに合計して返す。商品コードが商品設定の
// どれとも一致しない行はskippedへ積んで返す（サイレントに数量を捨てない）
function getInventoryDeliveryManual(storeId, periodLabel) {
  if (!MANUAL_DELIVERY_SHEET_ID) return { totals: {}, skipped: [] };
  const codeToName = getProductCodeMap();
  const totals = {};
  const skipped = [];
  _deliveryManualRowsCached_().forEach(row => {
    if (String(row.store_id) !== String(storeId)) return;
    if (row.period_label !== String(periodLabel)) return;
    const name = codeToName[row.code];
    if (!name) { skipped.push({ sheetRow: row.sheetRow, code: row.code, qty: row.qty }); return; }
    totals[name] = (totals[name] || 0) + row.qty;
  });
  return { totals, skipped };
}

// 棚卸表タブを開いた時に必要な4種類の読み取り（前月履歴／当月納品自動／当月納品手動／
// チェックシート）を1回のHTTPリクエストにまとめる複合エンドポイント（2026-07-15追加）。
// クライアント側の並列fetch自体は既にPromise.allで並列化済みだったため、往復回数（＝
// Apps Script呼び出しごとの起動オーバーヘッド）を4回→1回に減らすことが主目的。
// 各データの絞り込み・集計ロジック自体は既存の各関数をそのまま呼ぶだけで変えていない。
// 4つを1つのtryでまとめて呼ぶと、INVENTORY_SHEET_ID/MANUAL_DELIVERY_SHEET_ID未設定など
// どれか1つが例外を投げただけで残り3つの正常なデータまで巻き添えでエラーになってしまう
// （統合前は4本の独立したリクエストだったため、1つの失敗が他に影響しなかった）。
// それぞれ個別にtry/catchし、失敗した項目だけ空データ＋エラーメッセージを返す
function getInventoryTabData(storeId, periodLabel, prevPeriodLabel) {
  const result = { history: [], deliveryAuto: {}, deliveryManual: { totals: {}, skipped: [] }, checksheet: [] };
  try { result.history = getInventoryHistory(storeId, prevPeriodLabel); }
  catch (e) { result.historyError = e.message; }
  try { result.deliveryAuto = getInventoryDeliveryAuto(storeId, periodLabel); }
  catch (e) { result.deliveryAutoError = e.message; }
  try { result.deliveryManual = getInventoryDeliveryManual(storeId, periodLabel); }
  catch (e) { result.deliveryManualError = e.message; }
  try { result.checksheet = getChecksheetData(storeId); }
  catch (e) { result.checksheetError = e.message; }
  return result;
}

// 業務開始管理の基準座標を、店舗名/住所の文字列からGoogleマップのジオコーディングで自動取得する。
// Maps.geocode()はApps Script組み込みのMapsサービスで、別途Cloud APIの有効化やAPIキー発行は不要
// (2026-08-28追加、店舗名だけだと施設内店舗などで候補がずれることがあるため、住所寄りの文言も
// 入力できるようにクエリは自由記述にしている。座標は保存前に管理者が地図で確認する運用)
function geocodeStoreAddress(query) {
  if (!query) return { error: '店舗名または住所を入力してください' };
  try {
    const res = Maps.newGeocoder().setLanguage('ja').setRegion('jp').geocode(query);
    if (res.status !== 'OK' || !res.results || !res.results.length) {
      return { error: `座標が見つかりませんでした(${res.status})。住所をもう少し具体的にしてみてください` };
    }
    const loc = res.results[0].geometry.location;
    return { lat: loc.lat, lng: loc.lng, formattedAddress: res.results[0].formatted_address };
  } catch (e) {
    return { error: e.message };
  }
}

// label列(E列)の削除ワンショット移行。2026-07-28、product列(D列)と常に同値で重複していたため統合した。
// migrateInventoryColumns(見出しの日本語化・末尾列追加)より必ず先に実行すること——先に見出しだけ日本語化
// すると列数の食い違いで整合性が崩れる。何度実行しても5列目が既にlabel/表示名でなければ何もしない安全設計。
// ?action=removeInventoryLabelColumn で実行。
function removeInventoryLabelColumn() {
  const sheet = getInventorySheet();
  if (sheet.getLastRow() === 0) return { ok: true, removed: false, reason: 'シートが空です' };
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const labelColIdx1based = 5; // period_label,store_id,code,product,label の5列目
  const headerAtCol5 = hdrs[labelColIdx1based - 1];
  if (headerAtCol5 !== 'label' && headerAtCol5 !== '表示名') {
    return { ok: true, removed: false, reason: `5列目のヘッダーが${JSON.stringify(headerAtCol5)}でlabel列ではないため、既に削除済みか想定外の状態です` };
  }
  sheet.deleteColumn(labelColIdx1based);
  _invalidateInventoryLogCache_();
  return { ok: true, removed: true };
}

// 2026-09-07、STORE_INVENTORY_HEADERS_JAから在庫僅少列を削除したのに伴うワンショット移行用
// (removeInventoryLabelColumnと同じパターン)。全店舗タブ(_storeNames_()の全storeName)を
// 対象に、実在するシートだけP列(16列目)の見出しが実際に「在庫僅少」であることを確認してから
// deleteColumnする——物理的な列削除なので、それより右側(基準値・発注数・ステラ関連ブロック)の
// 既存データ・数式参照はSheetsが自動的に1列分ずらして追従する(過去期間分も含め安全)。
// 見出しが一致しないタブは「既に削除済み/元々この列が無い」とみなしスキップする。
function removeStoreInventoryLowStockColumn() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const lowStockColIdx1based = 16; // 在庫僅少は削除前のSTORE_INVENTORY_HEADERS_JAで16番目=P列
  const storeNames = Object.values(_storeNames_());
  const results = storeNames.map(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return { store: name, removed: false, reason: 'タブが存在しません' };
    if (sheet.getLastColumn() < lowStockColIdx1based) {
      return { store: name, removed: false, reason: `列数が${sheet.getLastColumn()}しかありません` };
    }
    const headerAtCol16 = String(sheet.getRange(1, lowStockColIdx1based).getValue());
    if (headerAtCol16 !== '在庫僅少') {
      return { store: name, removed: false, reason: `P列の見出しが${JSON.stringify(headerAtCol16)}で在庫僅少ではありません(既に削除済みの可能性)` };
    }
    sheet.deleteColumn(lowStockColIdx1based);
    return { store: name, removed: true };
  });
  return { ok: true, results };
}

// 2026-09-07、STORE_INVENTORY_HEADERS_JAの末尾にケース単価必須・ケースサイズ・保管上限の3列を
// 追加(Q列発注数の数式化)したのに伴うワンショット移行用(removeStoreInventoryLowStockColumnと
// 逆方向の同じパターン)。既存の店舗タブは元々17列(A〜Q)だったため、その直後(旧R列=18列目、
// ステラ売上ブロックの開始位置)に空列を3つinsertColumnsBeforeで挿入し、既存のステラ売上/原価率
// (S・T列だったブロック)・在庫確認状況ブロック(手入力の確認状況メモ含む)を右へ3列分ずらして
// 保持したまま、新しい列位置(buildSalesCategoryCostRatioのstartCol=STORE_INVENTORY_HEADERS_JA.length+1、
// STOCK_CHECK_START_COL共に動的計算で自動的に新位置=21列目U列以降を指すようになる)に揃える。
// 挿入前に旧R列(18列目)の見出しが実際に「ステラ売上」であることを確認してから実行し、既に
// 移行済み/想定外のタブはスキップする。
function insertReorderCaseColumnsToAllStoreSheets() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const oldSalesStartCol1based = 18; // 旧STORE_INVENTORY_HEADERS_JA(17列)の直後=R列
  const storeNames = Object.values(_storeNames_());
  const results = storeNames.map(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return { store: name, inserted: false, reason: 'タブが存在しません' };
    if (sheet.getLastColumn() < oldSalesStartCol1based) {
      return { store: name, inserted: false, reason: `列数が${sheet.getLastColumn()}しかありません` };
    }
    const headerAtOldR = String(sheet.getRange(1, oldSalesStartCol1based).getValue());
    if (headerAtOldR !== 'ステラ売上') {
      return { store: name, inserted: false, reason: `R列の見出しが${JSON.stringify(headerAtOldR)}でステラ売上ではありません(既に移行済みの可能性)` };
    }
    sheet.insertColumnsBefore(oldSalesStartCol1based, 3);
    return { store: name, inserted: true };
  });
  return { ok: true, results };
}

// INVENTORY_COLSに新規列（anomaly_note、daily_count/matchedなど）を追加した際のワンショット移行用。
// ensureHeadersは空シートにしか列を作らないため、既存の運用中「棚卸集計」シートには手動で一度叩く必要がある
// （migrateOrderColumnsと同じパターン。既存データには一切触れない、何度実行しても安全。
// INVENTORY_COLSとの差分(末尾に足りない列)を見て不足分だけ足すので、今後列を追加してもこの関数自体は
// 変更不要。列位置はINVENTORY_COLSの宣言順を正としているため、不足分は必ず末尾に追加する。
// 2026-07-28、見出しテキストを日本語(INVENTORY_HEADERS_JA)に統一する処理も兼ねる——既存の英語見出しの
// シートに対して実行すると、既存列の見出しも含めて全て日本語に上書きされる（データ行には触れない））
function migrateInventoryColumns() {
  const sheet = getInventorySheet();
  if (sheet.getLastRow() === 0) { ensureHeaders(sheet, INVENTORY_HEADERS_JA); return { ok: true, added: INVENTORY_COLS }; }
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const missing = INVENTORY_COLS.slice(hdrs.length);
  if (missing.length) {
    const missingHeadersJa = INVENTORY_HEADERS_JA.slice(hdrs.length);
    sheet.getRange(1, hdrs.length + 1, 1, missingHeadersJa.length).setValues([missingHeadersJa]);
  }
  // 既存分の見出しテキストも(英語のままなら)日本語に揃える
  sheet.getRange(1, 1, 1, hdrs.length).setValues([INVENTORY_HEADERS_JA.slice(0, hdrs.length)]);
  _invalidateInventoryLogCache_();
  return { ok: true, added: missing };
}

// 処分数量(disposed_qty)が入力されている行をスプレッドシート上で目立たせる条件付き書式を設定する。
// 範囲ベースのルールとして設定するため一度実行すればよく、以降saveInventorySnapshotが行を
// 削除・追記してもルールは自動的に効き続ける（migrateInventoryColumnsと同じ「一度だけ叩く」運用）。
// ?action=setupInventoryDisposedHighlight で実行する。migrateInventoryColumnsで
// disposed_qty列を追加済みであること（列が無ければエラーを返す）。
function setupInventoryDisposedHighlight() {
  const sheet = getInventorySheet();
  const colCount = Math.max(sheet.getLastColumn(), INVENTORY_COLS.length);
  const colIdx = INVENTORY_COLS.indexOf('disposed_qty'); // 列位置はINVENTORY_COLSの宣言順が正(見出しテキストには依存しない)
  if (colIdx < 0) return { error: 'disposed_qty列が見つかりません。先にmigrateInventoryColumnsを実行してください' };
  const colLetter = String.fromCharCode(65 + colIdx);
  const numRows = 5000; // 想定データ行数に余裕を持たせた固定値（将来これを超える見込みなら数値を増やして再実行）
  const range = sheet.getRange(2, 1, numRows, colCount);
  const formula = '=$' + colLetter + '2>0';

  // 同じ条件のルールが既にあれば入れ替え、無関係な既存ルールはそのまま残す
  const rules = sheet.getConditionalFormatRules().filter(r => {
    const c = r.getBooleanCondition();
    return !(c && c.getCriteriaType() === SpreadsheetApp.BooleanCriteria.CUSTOM_FORMULA && c.getCriteriaValues()[0] === formula);
  });
  rules.push(
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied(formula)
      .setBackground('#ffe0b2')
      .setRanges([range])
      .build()
  );
  sheet.setConditionalFormatRules(rules);
  return { ok: true, column: colLetter, rows: numRows };
}

// ----------------------------------------------------------------
// 全店舗棚卸集計（ロールアップ）2026-07-25追加。
// ユーザー要望：各パートナーが棚卸で入力したデータを集計して全店分の棚卸表にしたい
// （売上ではなく在庫管理の観点）。ロールモデルとして見せられた既存の手動集計シートは
// 店舗ごとにブロックをコピーする構成で結合セル・空行・不要な列が多く整理されていなかったため、
// 店舗を列ではなく行として並べる「縦持ち（tidy）」な表にする——Sheets標準のフィルタ/ピボットを
// 使って自由に絞り込める形にする狙い。migrateInventoryColumns等と同じ「呼ばれる度に作り直す」
// ワンショット関数（?action=buildInventoryRollup&periodLabel=2026-07で実行）。
// ----------------------------------------------------------------
const SHEET_INVENTORY_ROLLUP = '全店舗棚卸集計';
const SHEET_INVENTORY_MISSING = '棚卸未提出店舗';
// 2026-08-20、店舗×商品ごとの生データ一覧(商品の内訳は各店舗タブで見られるため)から、
// 店舗×カテゴリの原価金額サマリーに変更(ユーザー要望。このシート自体は未使用だったため
// 置き換えで問題ないと確認済み)。カテゴリはvendor(仕入先)ベースで、sales(販売品)だけは
// 「水」「アイス」(レディーボーデン各種)「お菓子」(それ以外+tokai_snack)にさらに分ける。
// other(消耗品)・vcmr4g507w(清掃用品)は原価率の話ではないため対象外。
const ROLLUP_CATEGORIES = ['アペックス', 'トーベン', 'CS3', '水', 'お菓子', 'アイス'];
const ROLLUP_METRIC_SUFFIXES = ['opening_amount', 'closing_amount', 'consumption_amount', 'cost_rate'];
const ROLLUP_METRIC_HEADERS_JA = ['期首在庫額', '期末在庫額', '消費額', '原価率'];
// 2026-08-21、ユーザー要望で東海/関西/関東のエリアごとにまとめて表示するよう変更(FC店舗は対象外に
// なったため意味が無くなったstore_type(FC/直営)列は廃止し、代わりにエリア列を持たせる)
const INVENTORY_ROLLUP_COLS = ['period_label', 'area', 'store_name', 'store_id']
  .concat(ROLLUP_CATEGORIES.flatMap(cat => ROLLUP_METRIC_SUFFIXES.map(suf => `${cat}_${suf}`)));
// シート上の見出し表示専用（英語キーのINVENTORY_ROLLUP_COLSとは順序を揃えるだけの対応関係）。
// 内部の列参照(indexOf等)は引き続き上のCOLSキーで行い、書き込み時の1行目だけこちらに差し替える
const INVENTORY_ROLLUP_HEADERS_JA = ['期間', 'エリア', '店舗名', '店舗ID']
  .concat(ROLLUP_CATEGORIES.flatMap(cat => ROLLUP_METRIC_HEADERS_JA.map(h => `${cat}${h}`)));
// _areaForStore_()の返り値をこの順で並べる。既存のAREA_STORES反復順に合わせている。
// エリア未設定の店舗(store_regions上書きもAREA_STORES登録も無い)は末尾にまとめる。
// FCは_isFcStore_()で別途対象外にしているため(下記continue参照)ここには含めない
const ROLLUP_AREA_ORDER = ['東海', '関西', '関東', '関東ニッカ', '業務委託', '(エリア未設定)'];
const INVENTORY_MISSING_HEADERS_JA = ['期間','店舗ID','店舗名'];

// 商品名からROLLUP_CATEGORIESのどれに属するか判定する。vendorはmeta(_productMeta_)経由。
// 対象外(other・vcmr4g507w等)はnullを返す。
function _rollupCategoryForProduct_(product, meta) {
  const vendor = (meta[product] && meta[product].vendor) || '';
  if (vendor === 'apex') return 'アペックス';
  if (vendor === 'toyo') return 'トーベン';
  if (vendor === 'cs3') return 'CS3';
  if (vendor === 'tokai_snack') return 'お菓子'; // 東海限定お菓子は「お菓子」に合流(ユーザー確認済み)
  if (vendor === 'sales') {
    if (product === '水') return '水';
    if (product.indexOf('アイス') >= 0) return 'アイス'; // レディーボーデン各種
    return 'お菓子';
  }
  return null; // other・vcmr4g507w(消耗品)は原価率集計の対象外
}

// 全店舗ID一覧（stores.js＋custom_stores、deleted_storesを除外）。「棚卸未提出店舗」の
// 判定に必要——inventory_logは提出があった店舗の行しか持たないため、提出そのものが
// 無い店舗を見つけるには別途「本来存在するはずの店舗一覧」が要る
function _allStoreIds_() {
  const names = _storeNames_();
  const ids = Object.keys(names);
  try {
    const raw = (getSettings().find(s => s.key === 'custom_stores') || {}).value;
    const custom = raw ? JSON.parse(raw) : {};
    Object.keys(custom).forEach(id => { if (ids.indexOf(id) < 0) ids.push(id); });
  } catch (e) { /* custom_stores未設定・パース失敗時はstores.js分のみで続行 */ }
  try {
    const raw = (getSettings().find(s => s.key === 'deleted_stores') || {}).value;
    const deleted = raw ? JSON.parse(raw) : [];
    deleted.forEach(id => { const i = ids.indexOf(id); if (i >= 0) ids.splice(i, 1); });
  } catch (e) { /* deleted_stores未設定・パース失敗時は除外なしで続行 */ }
  return ids;
}

// 商品名→{caseOnly, casePieces}のマップ。「ケース単価の物は残り1ケース以下で少ない」判定用に
// 商品設定(all_products)のcaseUnit文字列（例:"1ケース/25袋"）から個数だけを抜き出す
// （当月納品(手動)機能のcasePiecesFromUnitと同じ発想、GAS側には無かったので同等ロジックを複製）
function _productCaseInfo_() {
  const map = {};
  const entry = getSettings().find(s => s.key === 'all_products');
  if (!entry || !entry.value) return map;
  let products;
  try { products = JSON.parse(entry.value); } catch (e) { return map; }
  products.forEach(p => {
    if (!p.name) return;
    let casePieces = null;
    if (p.caseUnit) {
      const m = String(p.caseUnit).match(/\d+/);
      if (m) casePieces = Number(m[0]);
    }
    map[p.name] = { caseOnly: !!p.caseOnly, casePieces: casePieces };
  });
  return map;
}

// inventory_delivery_auto（納品済みボタン押下のたびrecordInventoryDeliveryが追記するログ）を
// 指定期間について店舗×商品で合計する。inventory_logのdelivery列は棚卸完了送信時点の
// スナップショットで古くなりうるため、ロールアップでは常にこちらの生ログから集計し直す
// （ユーザー要望：「納品済みボタン押されたら自動的にこのシート側で納品カウントもする」に対応）
function _deliveryAutoTotalsForPeriod_(periodLabel) {
  const totals = {};
  _deliveryAutoRowsCached_(_inventorySheetIdForPeriod_(periodLabel)).forEach(row => {
    if (row.period_label !== String(periodLabel)) return;
    const sid = String(row.store_id), prod = String(row.product);
    if (!totals[sid]) totals[sid] = {};
    totals[sid][prod] = (totals[sid][prod] || 0) + row.qty;
  });
  return totals;
}

// 年またぎ対応(2026-09-12): periodLabelの年から参照先ファイルを解決する(_inventorySheetIdForPeriod_)。
// 年をまたいで書き戻す先(全店舗棚卸集計タブ)も同じファイルでなければならないため、
// 下のss=SpreadsheetApp.openById(...)も同じsheetIdを使う
function buildInventoryRollup(periodLabel) {
  if (!periodLabel) return { error: 'periodLabelは必須です（例: 2026-07）' };
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const data = _inventoryLogRowsCached_(sheetId);
  const hasData = data.length > 1;
  const idx = {};
  // 列位置はヘッダーの表示テキスト(日本語)ではなく、INVENTORY_COLSの宣言順を正として読む
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });

  const storeNames = _storeNames_();
  const meta = _productMeta_();

  // 店舗ID -> カテゴリ -> {opening, closing}(円)の合計
  const totalsByStore = {};
  const submitted = {};
  if (hasData) {
    for (let i = 1; i < data.length; i++) {
      const r = data[i];
      if (_invMonthLabelStr(r[idx.period_label], sheetId) !== String(periodLabel)) continue;
      const storeId = String(r[idx.store_id]);
      submitted[storeId] = true;
      // FC店舗は全店舗棚卸集計(このシート)の対象外(ユーザー要望、2026-08-21)。
      // 「棚卸未提出店舗」判定は従来通りFCも含めるため、上のsubmittedへの記録はスキップしない
      if (_isFcStore_(storeId)) continue;
      const product = r[idx.product];
      const category = _rollupCategoryForProduct_(product, meta);
      if (!category) continue; // other・vcmr4g507w(消耗品)は対象外
      const price = Number(r[idx.price]) || 0;
      const openStock = r[idx.open_stock];
      const endStock = r[idx.end_stock];
      if (!totalsByStore[storeId]) totalsByStore[storeId] = {};
      if (!totalsByStore[storeId][category]) totalsByStore[storeId][category] = { opening: 0, closing: 0 };
      if (openStock !== '' && openStock !== null) totalsByStore[storeId][category].opening += price * Number(openStock);
      if (endStock !== '' && endStock !== null) totalsByStore[storeId][category].closing += price * Number(endStock);
    }
  }

  // 東海→関西→関東の順にまとめ、各エリアの末尾に「エリア小計」行を挟む(ユーザー要望、2026-08-21)。
  // 小計はエリア内の店舗を先に円換算で合算してから消費額・原価率を出す(店舗ごとの原価率の単純平均ではない)
  const rowsByArea = {};
  Object.keys(totalsByStore).forEach(storeId => {
    const area = _areaForStore_(storeId) || '(エリア未設定)';
    if (!rowsByArea[area]) rowsByArea[area] = [];
    rowsByArea[area].push(storeId);
  });

  const subtotalRowIdxs = []; // 書き込み後に太字にする行番号(1始まり、ヘッダー分+1込み)を集める
  const outRows = [];
  ROLLUP_AREA_ORDER.filter(area => rowsByArea[area]).forEach(area => {
    const areaTotals = {};
    rowsByArea[area].sort().forEach(storeId => {
      const row = [periodLabel, area, storeNames[storeId] || storeId, storeId];
      ROLLUP_CATEGORIES.forEach(cat => {
        const t = totalsByStore[storeId][cat];
        if (!t) { row.push('', '', '', ''); return; }
        const consumption = t.opening - t.closing;
        const costRate = t.opening > 0 ? consumption / t.opening : '';
        row.push(Math.round(t.opening), Math.round(t.closing), Math.round(consumption), costRate);
        if (!areaTotals[cat]) areaTotals[cat] = { opening: 0, closing: 0 };
        areaTotals[cat].opening += t.opening;
        areaTotals[cat].closing += t.closing;
      });
      outRows.push(row);
    });
    const subtotalRow = [periodLabel, area, area + ' 小計', ''];
    ROLLUP_CATEGORIES.forEach(cat => {
      const t = areaTotals[cat];
      if (!t) { subtotalRow.push('', '', '', ''); return; }
      const consumption = t.opening - t.closing;
      const costRate = t.opening > 0 ? consumption / t.opening : '';
      subtotalRow.push(Math.round(t.opening), Math.round(t.closing), Math.round(consumption), costRate);
    });
    outRows.push(subtotalRow);
    subtotalRowIdxs.push(outRows.length + 1); // +1: ヘッダー行の分
  });

  const ss = SpreadsheetApp.openById(sheetId);
  const sheet = ss.getSheetByName(SHEET_INVENTORY_ROLLUP) || ss.insertSheet(SHEET_INVENTORY_ROLLUP);
  sheet.clearContents();
  sheet.clearConditionalFormatRules();
  sheet.getRange(1, 1, 1, INVENTORY_ROLLUP_COLS.length).setValues([INVENTORY_ROLLUP_HEADERS_JA]);
  if (outRows.length) {
    sheet.getRange(2, 1, outRows.length, INVENTORY_ROLLUP_COLS.length).setValues(outRows);
    ROLLUP_CATEGORIES.forEach(cat => {
      ['opening_amount', 'closing_amount', 'consumption_amount'].forEach(suf => {
        const col = INVENTORY_ROLLUP_COLS.indexOf(`${cat}_${suf}`) + 1;
        sheet.getRange(2, col, outRows.length, 1).setNumberFormat(YEN_FORMAT);
      });
      const rateCol = INVENTORY_ROLLUP_COLS.indexOf(`${cat}_cost_rate`) + 1;
      sheet.getRange(2, rateCol, outRows.length, 1).setNumberFormat('0.0%');
    });
    subtotalRowIdxs.forEach(rowIdx => {
      sheet.getRange(rowIdx, 1, 1, INVENTORY_ROLLUP_COLS.length).setFontWeight('bold');
    });
  }

  const allIds = _allStoreIds_();
  const missing = allIds.filter(id => !submitted[id]);
  const missingSheet = ss.getSheetByName(SHEET_INVENTORY_MISSING) || ss.insertSheet(SHEET_INVENTORY_MISSING);
  missingSheet.clearContents();
  missingSheet.getRange(1, 1, 1, 3).setValues([INVENTORY_MISSING_HEADERS_JA]);
  if (missing.length) {
    missingSheet.getRange(2, 1, missing.length, 3).setValues(missing.map(id => [periodLabel, id, storeNames[id] || id]));
  }

  return { ok: true, rows: outRows.length, missingStores: missing.length };
}

// 店舗タブ(buildStoreInventorySheet)の期間列は表示専用のプレーンテキストとして「2026年6月」のような
// 日本語表記で持つ（日付型セルにはしない——inventory_log等で繰り返し問題になってきた自動日付変換・
// タイムゾームずれを避けるため）。"2026-06" -> "2026年6月"
function _periodLabelJa_(periodLabel) {
  const [y, m] = String(periodLabel).split('-').map(Number);
  return `${y}年${m}月`;
}

// 店舗タブ(A〜Q列)の中から、指定periodLabelのブロックが実際に占めている行範囲を探す
// (buildStoreInventorySheetの重複削除で使っているブロック検出ロジックの共通化)。
// 2026-09-13追加: buildStockCheckMonthly/buildSalesCategoryCostRatioは従来「一番上のブロックの
// 期間と一致するかどうか」しか見ておらず、対象期間が一番上でなくなった(=もっと新しい月が
// 棚卸提出された)後は、過去月を指定してもtop_block_period_mismatchで弾かれ二度と直せなかった
// (2026-09-07以降、原価率が2026年7月分で止まっていた・ユーザー指摘で発覚)。ブロックを位置でなく
// 内容(A列の期間表示)で探す方式にすることで、過去のブロックにも安全に書き込めるようにする——
// 見つからなければ何も書かない(誤った行への書き込みは従来通り起きない)。
function _findPeriodBlockRange_(sheet, periodLabel) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const colA = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  const periodLabelJa = _periodLabelJa_(periodLabel);
  const blocks = [];
  colA.forEach((row, i) => {
    const raw = row[0];
    if (raw !== '' && raw !== null) {
      const periodText = raw instanceof Date ? Utilities.formatDate(raw, _invSheetTz(), 'yyyy-MM') : String(raw);
      blocks.push({ periodText, startIdx: i, endIdx: i });
    } else if (blocks.length) {
      blocks[blocks.length - 1].endIdx = i;
    }
  });
  const found = blocks.find(b => b.periodText === periodLabelJa || b.periodText === String(periodLabel));
  if (!found) return null;
  return { startRow: found.startIdx + 2, endRow: found.endIdx + 2 };
}

// 商品名 -> {vendor, order, caseOnly, casePieces} のマップ。all_products設定(PRODUCTS配列のJSON)を
// 1回だけパースし、buildStoreInventorySheetで使う商品分類(vendor)・並び順(order)・ケース単位情報を
// まとめて引けるようにする（_productCaseInfo_と同じ発想だが、こちらはvendor/orderも持つ拡張版）
function _productMeta_() {
  const map = {};
  const entry = getSettings().find(s => s.key === 'all_products');
  if (!entry || !entry.value) return map;
  let products;
  try { products = JSON.parse(entry.value); } catch (e) { return map; }
  products.forEach((p, i) => {
    if (!p.name) return;
    let casePieces = null;
    if (p.caseUnit) {
      const m = String(p.caseUnit).match(/\d+/);
      if (m) casePieces = Number(m[0]);
    }
    // stockCapCases(2026-09-05追加): 冷凍庫等スペースの都合で保管できる上限をケース数で
    // 指定する任意項目(未設定なら上限なし)。アイスのように「売り切れたら1ケース発注」だけでは
    // 収納スペースを超えてしまう商品に、発注数の追加上限として使う([[_computeReorderQty_]]参照)。
    const stockCapCases = Number(p.stockCapCases) || null;
    map[p.name] = { vendor: p.vendor || '', order: i, caseOnly: !!p.caseOnly, casePieces: casePieces, stockCapCases: stockCapCases,
      code: p.code, price: Number(p.price) || 0 };
  });
  return map;
}

// 商品マスタ(all_products)の1商品にだけstockCapCases(保管上限、[[_computeReorderQty_]]参照)を
// ピンポイントで設定する(2026-09-05追加)。まだ専用の管理画面が無いため、商品コード指定の
// 一回限りの管理者操作として用意した(all_products全体を丸ごと書き換えるリスクを避けるため、
// 該当商品のこのフィールドだけを差分更新する)。capCasesを空文字/未指定にすると上限を解除する。
function setProductStockCap(code, capCases) {
  const entry = getSettings().find(s => s.key === 'all_products');
  if (!entry || !entry.value) return { error: 'all_products設定が見つかりません' };
  let products;
  try { products = JSON.parse(entry.value); } catch (e) { return { error: 'all_productsのJSON解析に失敗しました: ' + e.message }; }
  const idx = products.findIndex(p => String(p.code) === String(code));
  if (idx < 0) return { error: '商品コード' + code + 'が見つかりません' };
  if (capCases === '' || capCases === undefined || capCases === null) {
    delete products[idx].stockCapCases;
  } else {
    products[idx].stockCapCases = Number(capCases);
  }
  saveSetting('all_products', JSON.stringify(products));
  return { ok: true, code: String(code), name: products[idx].name, stockCapCases: products[idx].stockCapCases || null };
}

// 商品マスタ(all_products)の1商品のname(内部識別名、棚卸・チェックシート等の商品キーとして
// 使われる)だけをピンポイントで修正する(2026-09-05追加、プリングルズ「うましお」のnameが
// フレーバー抜きの「プリングルス」のままだった不備の修正用)。setProductStockCap_と同じ理由で
// all_products全体を丸ごと書き換えるのは避け、該当商品の該当フィールドだけ差分更新する。
// 注意: 過去にこの商品を旧nameで記録した棚卸データ(inventory_log)の`product`列は変更しない
// (歴史的な記録として残す)——名前を変えた後のメタ情報(ケース単価等)参照は新nameでのみ有効になる。
function renameProductName(code, newName) {
  const entry = getSettings().find(s => s.key === 'all_products');
  if (!entry || !entry.value) return { error: 'all_products設定が見つかりません' };
  let products;
  try { products = JSON.parse(entry.value); } catch (e) { return { error: 'all_productsのJSON解析に失敗しました: ' + e.message }; }
  const idx = products.findIndex(p => String(p.code) === String(code));
  if (idx < 0) return { error: '商品コード' + code + 'が見つかりません' };
  const oldName = products[idx].name;
  products[idx].name = newName;
  saveSetting('all_products', JSON.stringify(products));
  return { ok: true, code: String(code), oldName: oldName, newName: newName };
}

// renameProductNameは意図的にinventory_logの過去データへ波及させない設計(コメント参照)だが、
// その結果、旧名のまま残った過去の棚卸ログ行はステラ突合(buildStockCheckMonthly)・原価率
// (buildSalesCategoryCostRatio)の集計から漏れ続ける(2026-09-13、プリングルス「うましお」の
// 過去分原価率が合わない件で発覚)。まず影響範囲を確認するための読み取り専用の調査関数。
// 現行年のinventory_logファイル(INVENTORY_SHEET_ID)のみを見る——年またぎ後は別途確認要。
// ?action=findProductNameOccurrences&productName=プリングルス で実行。
function findProductNameOccurrences(productName) {
  if (!productName) return { error: 'productNameは必須です' };
  const data = _inventoryLogRowsCached_(INVENTORY_SHEET_ID);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const hits = {};
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (String(r[idx.product]) !== String(productName)) continue;
    const key = r[idx.store_id] + '|' + _invMonthLabelStr(r[idx.period_label], INVENTORY_SHEET_ID);
    hits[key] = (hits[key] || 0) + 1;
  }
  const matches = Object.keys(hits).map(k => {
    const [storeId, periodLabel] = k.split('|');
    return { storeId: storeId, periodLabel: periodLabel, rows: hits[k] };
  });
  return { ok: true, productName: productName, matches: matches };
}

// findProductNameOccurrencesで見つかった、旧名のまま残っているinventory_log行を現行の
// 商品名に一括修正する(2026-09-13、ユーザー指示により実施。renameProductName本来の
// 「過去ログは歴史的記録として残す」方針とは別に、今回はステラ突合・原価率の集計を
// 過去分含めて正しくするための明示的な例外対応)。商品コード(code)も一致する行だけを
// 対象にする(念のための安全確認、商品名の文字列一致だけに頼らない)。
// ?action=fixProductNameInLog&code=20&oldName=プリングルス&newName=プリングルス　うましお で実行。
function fixProductNameInLog(code, oldName, newName) {
  if (!code || !oldName || !newName) return { error: 'code・oldName・newNameは必須です' };
  const sheet = getInventorySheet(INVENTORY_SHEET_ID);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, updated: 0, touched: {} };
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const range = sheet.getRange(2, 1, lastRow - 1, INVENTORY_COLS.length);
  const values = range.getValues();
  let updated = 0;
  const touched = {};
  values.forEach(r => {
    if (String(r[idx.code]) === String(code) && String(r[idx.product]) === String(oldName)) {
      r[idx.product] = newName;
      updated++;
      const key = r[idx.store_id] + '|' + String(r[idx.period_label]);
      touched[key] = (touched[key] || 0) + 1;
    }
  });
  if (updated > 0) {
    range.setValues(values);
    _invalidateInventoryLogCache_(INVENTORY_SHEET_ID);
  }
  return { ok: true, updated: updated, touched: touched };
}

// fixProductNameInLogはinventory_log側の修正のみで、既にbuildStoreInventorySheetで生成済みの
// 店舗タブ(A〜Q列)の商品名列(C列)には反映されない——buildStockCheckMonthlyの代表商品マッチングは
// この店舗タブ側のC列を見るため、ログだけ直しても過去のブロックでは引き続きスキップされてしまう
// (2026-09-13、プリングルスの過去分修正時に発覚)。店舗タブを丸ごと再生成すると
// (buildStoreInventorySheetは常に一番上へ新規挿入する設計のため)期間の並び順が崩れてしまうので、
// 該当セルのテキストだけをピンポイントで書き換える。全期間ブロックを対象にする(商品コードも
// 一致する行のみ、念のための安全確認)。
function fixProductNameInStoreTab(storeId, code, oldName, newName) {
  if (!storeId || !code || !oldName || !newName) return { error: 'storeId・code・oldName・newNameは必須です' };
  const storeName = _storeNames_()[storeId] || storeId;
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName(storeName);
  if (!sheet) return { error: `店舗タブ「${storeName}」が見つかりません` };
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, store: storeName, updated: 0 };
  const codeCol = STORE_INVENTORY_HEADERS_JA.indexOf('商品コード') + 1;
  const nameCol = STORE_INVENTORY_HEADERS_JA.indexOf('商品名') + 1;
  const codes = sheet.getRange(2, codeCol, lastRow - 1, 1).getValues();
  const names = sheet.getRange(2, nameCol, lastRow - 1, 1).getValues();
  let updated = 0;
  for (let i = 0; i < names.length; i++) {
    if (String(codes[i][0]) === String(code) && String(names[i][0]) === String(oldName)) {
      sheet.getRange(2 + i, nameCol).setValue(newName);
      updated++;
    }
  }
  return { ok: true, store: storeName, updated: updated };
}

// 2026-07-28、デイリーカウント・差異列を追加(ユーザーが先に手動でデイリーカウント列を渋谷神南タブに
// 追加していたため、それに揃える形でコードを更新)。ヘッダー行は毎回書き直す(下記参照)ため、
// 手動で追加された列があっても次の実行でこの並び順に揃い直す
// 単価(price)は末尾に追加(2026-08-01、ユーザーから「関数が無いと計算根拠が分からない」と指摘を受け、
// 期首在庫額等をこの単価セルを参照する実際のスプレッドシート数式に変更した際に追加)。
// 新規列は必ず末尾に追加する既存ルールに従う(途中に挿入すると過去期間の既存データ行が列ズレする)。
// 2026-08-01、ユーザーがシート上で単価をD列付近へ手動移動 → 最終的に「単価はD列に固定してほしい」と
// 指示を受け、コード側の並び順もD列(4番目)に変更した。列数は変わらず16列のまま(A〜P)なので、
// この後ろに続くステラ関連ブロック(STOCK_CHECK_START_COL等)の列位置には影響しない。
// 2026-08-23、末尾に基準値・発注数の2列を追加(月初発注機能、[[reorder_targets設定]]参照)。
// 既存ルール通り新規列は必ず末尾に追加する(途中挿入すると過去期間の既存データ行が列ズレする)
// 2026-09-07、在庫僅少(low_stock)列を削除(新規店舗に不要とのユーザー判断)。この列は途中の
// 位置だったため、削除に合わせて全店舗タブの物理列P自体をdeleteColumnで削除し(既存データ・
// 数式参照はSheetsの列削除機能により自動的に追従)、後続のステラ関連ブロック(STOCK_CHECK_START_COL)
// も1列分ずらした。詳細はdeleteLowStockColumnFromAllStoreSheets参照。
// 2026-09-07、末尾にケース単価必須・ケースサイズ・保管上限(ケース数)の3列を追加。これまで
// 発注数(reorder_qty)列は_computeReorderQty_のJS計算結果を書き込むだけのプレーンな値
// (棚卸提出時点のスナップショット)で、納品数等を後から補正しても自動追従しなかった
// (ユーザー指摘: 「Q列に関数(数式)が入っていない...この問題どう解決しますか？関数で表示させてほしい」)。
// 商品マスタのケース単価情報(caseOnly/casePieces/stockCapCases)がこのシート上に列として
// 存在しなかったため数式化できていなかった——その情報をこの3列として実際に列出しすることで、
// Q列を_reorderQtyFormulaStr_(buildReorderTestPlaySheetで既に使っている数式版)による
// 実数式に変えられるようにした。既存ルール通り新規列は必ず末尾に追加する。
// 2026-09-07(同日中に再修正)、上記3列のうち「ケース単価必須」「保管上限(ケース数)」の2列を
// 廃止(ユーザー判断: 「ケース単価必須のセル不要」「保管上限のセルもいらない」)。
// ケース単価必須はケースサイズが登録されているかどうかで自動判定できる(商品マスタ側の
// caseUnitとcaseOnlyフラグが食い違う商品が実在する——例: 抹茶ラテ等14商品はケースサイズは
// 登録済みだがケース単価必須ではない——ため、単純にケースサイズの有無だけで判定する仕様に
// 変更したことで、この2つは同じ意味になった)。保管上限はシート上のセルとしては公開せず、
// _reorderQtyFormulaStr_生成時に商品マスタの値をそのままリテラルとして数式に埋め込む方式に
// 変更した(_reorderQtyFormulaCore_参照、店舗タブのセルとしては見えなくなるが計算上は従来通り
// 効いている)。ケースサイズ列は「単価の左隣に移動させてほしい」という指示により、末尾追加の
// 既存ルールを例外的に破って単価(price)の直前に配置している——このケースサイズ列は他の列と違い
// 商品マスタの固定値をそのまま表示するだけ(期間をまたいでも値が変わらない)なので、途中挿入でも
// 過去期間ブロックとの整合性は問題にならない。
const STORE_INVENTORY_COLS = ['period_label','code','product','case_pieces','price','opening_amount','closing_amount','consumption_amount','cost_rate','open_stock','end_stock','delivery','consumption','disposed_qty','daily_count','count_diff','reorder_target','reorder_qty'];
const STORE_INVENTORY_HEADERS_JA = ['期間','商品コード','商品名','ケースサイズ','単価','期首在庫額','期末在庫額','月消費額','原価率(在庫消費ベース)','期首在庫','期末在庫','当月納品','消費量','処分数量','デイリーカウント','差異(消費量-デイリーカウント)','基準値(目標在庫数)','発注数'];
// 列名→列文字(A,B,C...)の変換ヘルパー。STORE_INVENTORY_COLSの並び順を単一の情報源として、
// 数式内のセル参照(例:$P2)を組み立てる際に使う——列順を変える場合はSTORE_INVENTORY_COLSを直すだけでよい
function _storeInvColLetter_(name) {
  return String.fromCharCode(64 + STORE_INVENTORY_COLS.indexOf(name) + 1);
}

// 店舗タブの列の背景色分け(2026-09-07追加)。従来は渋谷神南だけユーザーが手作業で途中まで
// 着色していたが(「色分けは無いようにしたい、渋谷だったら金額は青、棚卸はオレンジ、
// 消費量と差異は赤。基準値オレンジ、発注数は赤い、ステラ関連は緑」とユーザーが色分けルールを
// 確定)、コード側で毎回自動的に塗り直すようにし、全店舗タブに一貫して適用されるようにした。
// 色コードは渋谷神南で既に手作業着色されていた実際のセル背景色をdebugStoreInventoryColColorsで
// 読み取って踏襲(Google Sheetsの標準パレット「淡色3」系列で統一感を持たせる)。
// 意味: 青=金額(単価・在庫額・原価率)、オレンジ=手入力される棚卸の実数(在庫数・納品・処分数量・
// デイリーカウント)、赤=計算結果(消費量・差異・発注数)、緑=ステラ関連(売上・原価率・
// 在庫確認状況ブロック、buildSalesCategoryCostRatio/buildStockCheckMonthly側で塗る)、
// グレー=基準値(2026-09-07、他の手入力実数(オレンジ)と違い設定元がapp_settingsのreorder_targets
// でありシート上は表示専用なので区別したいとユーザー指示、灰色に変更)。
const STORE_INV_COLOR_BLUE = '#cfe2f3';   // 金額
const STORE_INV_COLOR_ORANGE = '#fce5cd'; // 棚卸(手入力の実数)
const STORE_INV_COLOR_RED = '#f4cccc';    // 消費量・差異・発注数(計算結果)
const STORE_INV_COLOR_GREEN = '#d9ead3';  // ステラ関連(buildSalesCategoryCostRatio/buildStockCheckMonthly側で使用)
const STORE_INV_COLOR_GRAY = '#d9d9d9';   // 基準値(表示専用、実体はreorder_targets設定)
const STORE_INV_COL_COLORS = {
  price: STORE_INV_COLOR_BLUE,
  opening_amount: STORE_INV_COLOR_BLUE,
  closing_amount: STORE_INV_COLOR_BLUE,
  consumption_amount: STORE_INV_COLOR_BLUE,
  cost_rate: STORE_INV_COLOR_BLUE,
  open_stock: STORE_INV_COLOR_ORANGE,
  end_stock: STORE_INV_COLOR_ORANGE,
  delivery: STORE_INV_COLOR_ORANGE,
  disposed_qty: STORE_INV_COLOR_ORANGE,
  daily_count: STORE_INV_COLOR_ORANGE,
  reorder_target: STORE_INV_COLOR_GRAY,
  consumption: STORE_INV_COLOR_RED,
  count_diff: STORE_INV_COLOR_RED,
  reorder_qty: STORE_INV_COLOR_RED,
};
// STORE_INV_COL_COLORSに定義された列だけをまとめて塗る(period_label/code/product/case_pieces等、
// 定義されていない列は白のまま=手を加えない)。1回のsetBackgroundsで済むよう全列まとめて計算する。
function _applyStoreInventoryColColors_(sheet, startRow, numRows) {
  const bgRow = STORE_INVENTORY_COLS.map(c => STORE_INV_COL_COLORS[c] || '#ffffff');
  const backgrounds = [];
  for (let i = 0; i < numRows; i++) backgrounds.push(bgRow);
  sheet.getRange(startRow, 1, numRows, STORE_INVENTORY_COLS.length).setBackgrounds(backgrounds);
}

// 店舗単体の棚卸表シート（店舗の表示名タブ、例:「渋谷神南」）を1店舗分だけ生成・更新するワンショット関数。
// ?action=buildStoreInventorySheet&storeId=shibuya&periodLabel=2026-07 で実行。
// 全店舗棚卸集計(buildInventoryRollup)と違い、このシートは月をまたいで蓄積していく想定のため、
// 毎回全消しはせず「対象期間の行だけ削除してから末尾に追記」する。全店舗への展開は
// 「渋谷神南」タブでの動作確認後に別途行う（2026-07-28時点ではこの1店舗のみ対応）。
//
// 棚卸表対象外の「その他」商品名を除く全商品について、期首在庫額(今期の期首在庫×今期の単価)/
// 期末在庫額(今期の期末在庫×今期の単価)/月消費額(期首−期末)/原価率(月消費額÷期首在庫額、実質は
// 在庫消費率であって売上ベースの真の原価率ではない点に注意)の金額4列を計算する。期首在庫・期末在庫の
// いずれかが未入力(初月・記入漏れ等)の場合や期首在庫額が0の場合は該当列を空欄にする(0除算回避)。
// 2026-07-28、前期のinventory_log保存済みamountに依存する方式から変更——前期が単価0円等の不完全な
// データだと今期の期首在庫額まで計算不能になる問題があったため、この行(今期分)だけで自己完結して
// 計算する方式にした。前期と単価が変わっていた場合の historical accuracy は失うが、常に計算できる
// ことを優先する。
// 2026-07-28、対象をvendor:'other'限定から全vendorに拡大した——単価(仕入原価)×在庫数量という
// 計算自体はエリア別販売価格と無関係で、アペックス/トーヨーでも問題なく出せるとユーザー指摘で判明
// (エリア別価格が問題になるのは売上ベースの真の原価率(buildSalesCategoryCostRatio側)の話であり、
// この在庫消費率とは無関係)。
// ステラ管理外(自主管理)の商品のうち、フレーバー違いを原価率算出の単位でグループ化したい
// もの(2026-08-19追加)。STERA_SALES_MAPPINGと発想は同じ(発注時は個別コードのまま区別し、
// 原価率だけまとめる)だが、こちらはステラの実売上データが無いため、棚卸ベースの期首/期末
// 在庫額を商品名でグループ合算する。フレーバー単体だと動きが小さく原価率がブレやすい商品が
// 増えたら、ここに追記していく。
const SELF_MANAGED_COST_GROUPS = [
  { label: 'じゃがりこ各種', products: ['カルビー じゃがりこ サラダ57g', 'カルビー じゃがりこ チーズ55g', 'カルビー じゃがりこ じゃがバター55g'] },
];
function _selfManagedCostGroupMembers_(product) {
  const group = SELF_MANAGED_COST_GROUPS.find(g => g.products.includes(product));
  return group ? group.products : null;
}

// ----------------------------------------------------------------
// 月初発注(基準値ベースの発注数自動算出) 2026-08-23
// ----------------------------------------------------------------
// 設定キー'reorder_targets'(管理者ポータル「発注基準値設定」画面で編集)。
// 形式: {storeId: {商品コード: 基準値(目標在庫数)}}。店舗×商品コードの組み合わせに
// エントリが無い商品は月初発注の対象外(通常通り随時発注のみ)。
const REORDER_TARGETS_KEY = 'reorder_targets';
function _getReorderTargets_() {
  const entry = getSettings().find(s => s.key === REORDER_TARGETS_KEY);
  if (!entry || !entry.value) return {};
  try { return JSON.parse(entry.value); } catch (e) { return {}; }
}

// 発注数の計算ロジック——2026-09-07よりSheets数式(_reorderQtyFormulaCore_)のみに一本化した。
// 従来はJS版(_computeReorderQty_)とSheets数式版(_reorderQtyFormulaStr_)を並行して持ち、
// 両者を手動で同期させる方式だったが、buildStoreInventorySheetのQ列を実数式化したことで
// JS版の呼び出し元が無くなったため、ロジックの二重管理を避けるためJS版は削除した。
// ルール(いずれも_reorderQtyFormulaCore_のコメントも参照):
// 1. 基準値(目標在庫数)が設定されていればその値、無ければ消費量×1.2(安全在庫バッファ)を
//    「目標在庫数」とみなし、max(0,目標在庫数-期末在庫)を発注数の基準値とする。
// 2. ケースサイズが登録されている商品は、結果をケースサイズの倍数に丸める(四捨五入)
//    (2026-09-07、ケース単価必須という別フラグを廃止——商品マスタ上でケースサイズ(caseUnit)は
//    あるがケース単価必須(caseOnly)ではない商品が実在するため厳密には同義ではないが、
//    「ケースサイズが登録されている＝ケース単価必須という判定でよい」とユーザーが確定させた)。
// 3. ケースサイズが大きく回転が遅い商品だと、期末在庫が0(売り切れ)でも端数が0.5ケースに
//    届かず0ケースに丸められる事故があったため(2026-09-05、渋谷神南のアイスで発覚)、
//    丸め結果が0でも元の計算値が0より大きく期末在庫が実際に0なら最低1ケースにする。
// 4. 保管上限(ケース数)が設定されている商品は、期末在庫+発注数がその上限を超えないよう
//    発注ケース数をさらに抑える(冷凍庫スペース対策等、2026-09-05追加)。
// 5. ケースサイズが無い商品は、四捨五入(0.5未満切り捨て・0.5以上切り上げ)で整数にする
//    (2026-09-07確定、例: 渋谷神南の抹茶ラテ)。
//
// t/e/c/k/capは全て「式の断片(セル参照 or リテラル値 or 空文字""を表す式)」として渡す——
// 呼び出し元がセル参照(`R2`等)にするかリテラル値(商品マスタの値をそのまま埋め込む)にするかを
// 自由に選べるようにするため、列文字+行番号の組み立てはこの関数の外側で行う。
// capは値が無いことを表す際は空文字リテラル`'""'`を渡すこと(空セル参照と同じ扱いになる)。
function _reorderQtyFormulaCore_(t, e, c, k, cap) {
  const effectiveTarget = `IF(${t}<>"",${t},IF(${c}<>"",${c}*1.2,""))`;
  const base = `IF(AND(${effectiveTarget}<>"",${e}<>""),MAX(0,${effectiveTarget}-${e}),"")`;
  const roundedCases = `ROUND(${base}/${k},0)`;
  const casesAfterZeroFix = `IF(AND(${roundedCases}=0,${base}>0,${e}=0),1,${roundedCases})`;
  const maxAdditionalCases = `MAX(0,FLOOR((${cap}*${k}-${e})/${k}))`;
  const finalCases = `IF(${cap}<>"",MIN(${casesAfterZeroFix},${maxAdditionalCases}),${casesAfterZeroFix})`;
  // ケースサイズが無い商品は、本来の四捨五入(0.5未満切り捨て・0.5以上切り上げ)で整数にする
  const roundedBase = `IF(${base}<>"",ROUND(${base},0),"")`;
  return `=IFERROR(IF(AND(${k}<>"",${base}<>""),${finalCases}*${k},${roundedBase}),"")`;
}

// _reorderQtyFormulaCore_のJS版(基準値が設定済みの商品専用、processMonthlyReorderの発注書PDF用)。
// 2026-09-07に一度JS版を削除したが、発注書PDFは店舗タブの書き込みと並行して作られるためQ列の
// 計算結果を読めない。簡易計算(基準値−期末在庫のみ)のままだとケース丸め・保管上限が効かず
// 店舗タブと食い違うため(2026-09-29)、ルールを変える際は必ず_reorderQtyFormulaCore_と両方直すこと。
// 基準値・期末在庫・戻り値はすべて個数(棚卸は個数で数えて入力するため)。
function _reorderQtyPieces_(target, endStock, casePieces, capCases) {
  const base = Math.max(0, target - endStock);
  if (!casePieces) return Math.round(base);
  let cases = Math.round(base / casePieces);
  if (cases === 0 && base > 0 && endStock === 0) cases = 1;
  if (capCases) cases = Math.min(cases, Math.max(0, Math.floor((capCases * casePieces - endStock) / casePieces)));
  return cases * casePieces;
}

// _reorderQtyFormulaCore_のセル参照版(buildReorderTestPlaySheet専用)。targetCol=基準値セル列、
// endStockCol=期末在庫列、consumptionCol=消費量列、caseSizeCol=ケースサイズ列、
// capCasesCol=保管上限(ケース数、空欄なら上限なし)列。全て列文字を渡し、内部でrowと組み合わせる。
function _reorderQtyFormulaStr_(targetCol, endStockCol, consumptionCol, caseSizeCol, capCasesCol, row) {
  return _reorderQtyFormulaCore_(`${targetCol}${row}`, `${endStockCol}${row}`, `${consumptionCol}${row}`, `${caseSizeCol}${row}`, `${capCasesCol}${row}`);
}

// 年またぎ対応(2026-09-12): periodLabelの年から参照先ファイルを解決する。この店舗タブ自体も
// そのファイル側に(無ければ新規作成して)書き込む——年をまたいだ期間のブロックを現行ファイルの
// 店舗タブへ誤って書き込むと、旧ファイル側の同じ店舗タブと分裂してしまうため。
function buildStoreInventorySheet(storeId, periodLabel) {
  if (!storeId) return { error: 'storeIdは必須です' };
  if (!periodLabel) return { error: 'periodLabelは必須です（例: 2026-07）' };

  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const data = _inventoryLogRowsCached_(sheetId);
  if (data.length <= 1) return { error: '棚卸データがまだありません' };
  const idx = {};
  // 列位置はヘッダーの表示テキスト(日本語)ではなく、INVENTORY_COLSの宣言順を正として読む
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });

  const deliveryTotals = (_deliveryAutoTotalsForPeriod_(periodLabel)[storeId]) || {};
  const meta = _productMeta_();
  const reorderTargets = _getReorderTargets_()[storeId] || {};

  const curRows = {}; // product -> この期間の行
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (String(r[idx.store_id]) !== String(storeId)) continue;
    if (_invMonthLabelStr(r[idx.period_label], sheetId) === String(periodLabel)) curRows[r[idx.product]] = r;
  }

  const products = Object.keys(curRows);
  if (!products.length) return { error: `${storeId}の${periodLabel}分の棚卸データが見つかりません` };
  products.sort((a, b) => ((meta[a] && meta[a].order) || 0) - ((meta[b] && meta[b].order) || 0));

  const ss = SpreadsheetApp.openById(sheetId);
  const sheetName = _storeNames_()[storeId] || storeId;
  // 新規店舗の初回棚卸送信時、saveInventorySnapshotから並行して発火する複数のGETリクエスト
  // (buildStoreInventorySheet等)が同時にこの店舗のタブをまだ「無い」と判定し、両方が
  // insertSheetを試みて片方が「シート名は既に存在しています」で失敗する事故があった
  // (2026-08-31、巣鴨駅南口の初回送信で発生)。getSheetByNameで再確認してから使う
  // フォールバックを入れ、既存店舗と同じく後勝ちで安全に処理を継続できるようにする。
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    try {
      sheet = ss.insertSheet(sheetName);
    } catch (e) {
      sheet = ss.getSheetByName(sheetName);
      if (!sheet) throw e;
    }
  }
  // エリア別の色分け・正準な並び順(新しい店舗ほど後ろ)への反映(2026-08-01追加)。
  // このシートが今回新規作成された場合も含め、毎回のbuildStoreInventorySheet実行時に揃え直す
  _applyStoreTabOrderAndColors_(ss);
  // 見出し行は毎回書き直す(空シートの時だけでなく)。手動で列を挿入された場合等、コード側の
  // 正しい並びに毎回揃え直す狙い——データ行は期間ブロック単位でしか書き直さないため、
  // 見出しだけこの実行のたびに同期しておかないと、コードとシートの列がずれたままになる
  sheet.getRange(1, 1, 1, STORE_INVENTORY_HEADERS_JA.length).setValues([STORE_INVENTORY_HEADERS_JA]);

  // 店舗タブは月をまたいで蓄積していく想定のため、全店舗棚卸集計のような毎回全消し方式ではなく、
  // 対象期間の行(同じ期間で再実行した場合の重複)だけ削除してから最新版を末尾に追記する。
  // 期間列は同一期間ブロック内でmerge()して見た目だけ結合しているため、ブロック2行目以降は
  // 列A自体が空になる——非空行を新しいブロックの開始とみなし、続く空欄行を同じブロックとして束ねる
  const existing = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues() : [];
  const periodLabelJa = _periodLabelJa_(periodLabel);
  const blocks = []; // { periodText, startIdx, endIdx }(existing配列上の0-based index、両端含む)
  existing.forEach((row, i) => {
    const raw = row[0];
    if (raw !== '' && raw !== null) {
      // 2026-07-28にA列をプレーンテキスト("2026年6月")化する前は、"2026-06"という文字列がSheetsに
      // 日付型セルへ自動変換されてしまっていた行が残っている可能性がある(_invSheetTzと同じ問題)。
      // Date型ならyyyy-MM文字列に戻してから比較し、新旧どちらの表記のブロックも確実に一致させる
      const periodText = raw instanceof Date ? Utilities.formatDate(raw, _invSheetTz(), 'yyyy-MM') : String(raw);
      blocks.push({ periodText, startIdx: i, endIdx: i });
    } else if (blocks.length) {
      blocks[blocks.length - 1].endIdx = i;
    }
  });
  blocks
    .filter(b => b.periodText === periodLabelJa || b.periodText === String(periodLabel))
    .sort((a, b) => b.startIdx - a.startIdx) // 末尾側から消して行番号ズレを避ける
    .forEach(b => sheet.deleteRows(b.startIdx + 2, b.endIdx - b.startIdx + 1));

  // 新しい期間ほど上に来るよう、末尾追記ではなくヘッダー直下(2行目)に挿入する
  // (2026-08-18、ユーザー要望。既存ブロックはinsertRowsBeforeで自動的に下へ押し出され、
  // 各ブロックの数式は自己参照のみのためGoogle Sheetsの行挿入時のセル参照自動調整で崩れない)。
  // 期首在庫額等を実セル参照の数式にするため、書き込み先の絶対行番号を先に確定させる
  // (削除処理より後で確定させないと、数式が指す行番号が実際の書き込み位置とズレる)。
  // 2026-08-23判明・修正: ここで`outRows.length`を参照していたが、outRowsはこの後ろで
  // 定義される(const宣言のtemporal dead zone)ため、実行するたびに必ず
  // "Cannot access 'outRows' before initialization"で失敗していた(2026-08-18の本変更導入時から)。
  // outRows.length は products.length と常に同じ(1:1のmapのため)なので、既に確定している
  // products.length を使う
  sheet.insertRowsBefore(2, products.length);
  const startRow = 2;
  const colOpening = _storeInvColLetter_('opening_amount');
  const colClosing = _storeInvColLetter_('closing_amount');
  const colConsumption = _storeInvColLetter_('consumption_amount');
  const colOpenStock = _storeInvColLetter_('open_stock');
  const colEndStock = _storeInvColLetter_('end_stock');
  const colPrice = _storeInvColLetter_('price');
  // 消費量・差異も単価ブロックと同じ理由(2026-08-01)でスプレッドシート実数式にする
  // (2026-09-06、ユーザー指摘: プレーンな値のままだと納品数等を後から補正した時に
  // 追従されず、今回の渋谷神南の一件のような食い違いの温床になる。数式にしておけば
  // 参照先の値を直せば自動的に再計算される)
  const colDelivery = _storeInvColLetter_('delivery');
  const colConsumptionQty = _storeInvColLetter_('consumption');
  const colDailyCount = _storeInvColLetter_('daily_count');
  // 発注数(Q列)を実数式にするための参照列(2026-09-07追加)。基準値・期末在庫・消費量・
  // ケースサイズ(単価の左隣、D列)は実セルを参照するが、保管上限は列を持たず商品マスタの値を
  // そのままリテラルとして数式に埋め込む(下のoutRows内でcapExprとして組み立てる、
  // _reorderQtyFormulaCore_参照)
  const colReorderTarget = _storeInvColLetter_('reorder_target');
  const colCaseSize = _storeInvColLetter_('case_pieces');

  // ステラ対象外(自主管理)のフレーバー違い商品は、フレーバー単体だと動きが小さく原価率が
  // ブレやすいため、SELF_MANAGED_COST_GROUPSで定義したグループ単位の合算値を使う
  // (2026-08-19追加)。行番号はこの後のmapでの並び順(products配列の順)で確定するため、
  // 数式生成時に他フレーバーの行を参照できるよう先にproduct→rowNumの対応を作っておく。
  const rowNumByProduct = {};
  products.forEach((p, i) => { rowNumByProduct[p] = startRow + i; });

  const outRows = products.map((product, i) => {
    const r = curRows[product];
    const info = meta[product] || {};
    const endStock = r[idx.end_stock];
    const liveDelivery = deliveryTotals[product] || 0;
    const price = Number(r[idx.price]) || 0;
    const rowNum = startRow + i;

    // 期首在庫額・期末在庫額・月消費額・原価率は、単価列($P列)と期首在庫/期末在庫列を参照する
    // 実際のスプレッドシート数式として書き込む(2026-08-01、ユーザーから「関数が無いと計算根拠が
    // セルを見ても分からない」と指摘を受け、単価をこのシートにも列として出した上で数式化した)。
    // 「その他」商品は元々単価の概念が無いため、これまで通り空欄のまま(数式にしない)。
    // 期首在庫/期末在庫セル自体が空欄(初月・記入漏れ等)の場合はIF()で空文字を返し、0除算も回避する。
    let openingAmount = '', closingAmount = '', consumptionAmount = '', costRate = '';
    if (product !== 'その他') {
      const groupProducts = _selfManagedCostGroupMembers_(product);
      const groupRows = groupProducts && groupProducts
        .map(p => rowNumByProduct[p])
        .filter(rn => rn !== undefined);
      if (groupRows && groupRows.length > 1) {
        // グループ内の各行のIFERROR(単価×在庫,0)を合算する(空欄行は0扱いで合算から除外)
        openingAmount = '=' + groupRows.map(rn => `IFERROR($${colPrice}${rn}*$${colOpenStock}${rn},0)`).join('+');
        closingAmount = '=' + groupRows.map(rn => `IFERROR($${colPrice}${rn}*$${colEndStock}${rn},0)`).join('+');
        // 消費額も同じグループ合算方式(単価×消費量、下記の単独行と同じ考え方)
        consumptionAmount = '=' + groupRows.map(rn => `IFERROR($${colPrice}${rn}*$${colConsumptionQty}${rn},0)`).join('+');
      } else {
        openingAmount = `=IF($${colOpenStock}${rowNum}="","",$${colPrice}${rowNum}*$${colOpenStock}${rowNum})`;
        closingAmount = `=IF($${colEndStock}${rowNum}="","",$${colPrice}${rowNum}*$${colEndStock}${rowNum})`;
        // 2026-09-07修正: 従来「期首在庫額-期末在庫額」だったが、これだと当月納品分が
        // 差し引かれず(消費量=期首+当月納品-期末とは不整合)、納品があった商品ほど
        // 月消費額が実態と大きくズレる(納品が多いと大幅なマイナス値になる)不具合があった
        // (ユーザー指摘で発覚)。消費量(L列、当月納品を織り込み済み)×単価に統一する。
        consumptionAmount = `=IF(OR($${colOpenStock}${rowNum}="",$${colEndStock}${rowNum}=""),"",$${colPrice}${rowNum}*$${colConsumptionQty}${rowNum})`;
      }
      costRate = `=IF(OR($${colOpening}${rowNum}="",$${colOpening}${rowNum}=0),"",$${colConsumption}${rowNum}/$${colOpening}${rowNum})`;
    }

    const dailyCount = r[idx.daily_count];
    const openStock = r[idx.open_stock];
    // 消費量=期首在庫+当月納品-期末在庫。期首在庫・期末在庫のセル自体が空欄(初月・記入漏れ等)
    // の場合はIF()で空文字を返す(単価ブロックと同じ考え方)。当月納品(liveDelivery)は
    // deliveryTotals[product]||0で必ず数値になっているため空欄チェック不要。
    const consumptionFormula = `=IF(OR($${colOpenStock}${rowNum}="",$${colEndStock}${rowNum}=""),"",$${colOpenStock}${rowNum}+$${colDelivery}${rowNum}-$${colEndStock}${rowNum})`;
    // 差異=消費量(棚卸ベース)-デイリーカウント(チェックシート補充ベース)。既存の
    // 「消費量とデイリーカウントが一致しない」という参考表示(mismatch)の数式版
    const countDiffFormula = `=IF(OR($${colConsumptionQty}${rowNum}="",$${colDailyCount}${rowNum}=""),"",$${colConsumptionQty}${rowNum}-$${colDailyCount}${rowNum})`;

    const reorderTarget = reorderTargets[String(r[idx.code])];
    // 発注数(Q列)は_reorderQtyFormulaStr_/_reorderQtyFormulaCore_(buildReorderTestPlaySheetで
    // 既に使用実績あり)による実数式にする(2026-09-07、ユーザー指摘: 「Q列に関数(数式)が入っていない...
    // 関数で表示させてほしい」)。基準値(P列)・期末在庫(J列)・消費量(L列、既に数式化済み)・
    // ケースサイズ(D列)を参照する。保管上限だけは列を持たないため、商品マスタの値をそのまま
    // 数式内にリテラルとして埋め込む(未設定なら空文字リテラル'""'=上限なし)。
    const capExpr = info.stockCapCases ? String(info.stockCapCases) : '""';
    // アペックス・CS3の原料は袋・個単位で発注する(ケースに丸めない、2026-10-10 塩川さん。月初発注の発注書と同じ)。
    // ケースサイズ列を参照せず空として渡すと、_reorderQtyFormulaCore_は四捨五入の整数だけを返す。
    // 店舗ごとに「どれか1品は1ケース以上」の条件は発注書(_applyReorderRounding_)の側でだけ適用する
    const caseExpr = APEX_ORDER_VENDORS.indexOf(info.vendor || '') >= 0 ? '""' : `$${colCaseSize}${rowNum}`;
    const reorderQtyFormula = _reorderQtyFormulaCore_(`$${colReorderTarget}${rowNum}`, `$${colEndStock}${rowNum}`, `$${colConsumptionQty}${rowNum}`, caseExpr, capExpr);

    return [
      _periodLabelJa_(periodLabel), r[idx.code], product,
      info.casePieces || '',
      price,
      openingAmount, closingAmount, consumptionAmount, costRate,
      openStock, endStock, liveDelivery, consumptionFormula, r[idx.disposed_qty],
      dailyCount, countDiffFormula,
      reorderTarget !== undefined ? Number(reorderTarget) : '', reorderQtyFormula
    ];
  });

  // 日付型への自動変換を防ぐため、書き込み前に必ずプレーンテキスト形式に固定する
  sheet.getRange(startRow, 1, outRows.length, 1).setNumberFormat('@');
  sheet.getRange(startRow, 1, outRows.length, STORE_INVENTORY_COLS.length).setValues(outRows);
  // 期間列はこのブロック内で同じ値が続くため、見た目だけ縦結合する（このシートはbuildStoreInventorySheetが
  // 都度作り直すレポート専用タブであり、他の処理がここを期間列で読み返すことは無いため結合して問題ない）。
  // 結合セルは既定だと下揃えになるため、中央揃え(横・縦とも)にする
  const periodRange = sheet.getRange(startRow, 1, outRows.length, 1);
  periodRange.setHorizontalAlignment('center').setVerticalAlignment('middle');
  if (outRows.length > 1) periodRange.merge();
  const rateCol = STORE_INVENTORY_COLS.indexOf('cost_rate') + 1;
  sheet.getRange(startRow, rateCol, outRows.length, 1).setNumberFormat('0.0%');
  ['opening_amount', 'closing_amount', 'consumption_amount', 'price'].forEach(c => {
    sheet.getRange(startRow, STORE_INVENTORY_COLS.indexOf(c) + 1, outRows.length, 1).setNumberFormat(YEN_FORMAT);
  });
  // 列の背景色分け(2026-09-07追加、ユーザー確定ルール参照)。この期間ブロック分の行だけ塗る——
  // 既存の他期間ブロックは配色ルール変更前に書かれた行でも、そのブロックが次回再構築される時に
  // 揃う(過去ブロックを毎回全部塗り直すコストは避ける)
  _applyStoreInventoryColColors_(sheet, startRow, outRows.length);
  _protectStoreInventorySourceCols_(sheet);

  return { ok: true, store: sheetName, period: periodLabel, rows: outRows.length };
}

// 店舗タブのうち「元データからコピーしているだけの値の列」(2026-10-05、ユーザー指示)。
// ここを店舗タブ上で直しても、次にbuildStoreInventorySheetで作り直すと元データの値で上書きされて
// 戻ってしまうため、警告付き保護(setWarningOnly)をかけ、見出しのメモに正しい修正先を書いておく。
// 消費量・差異・発注数・金額の列は数式なので対象外(参照先を直せば自動で再計算される)。
const STORE_INV_SOURCE_COL_NOTES = {
  open_stock: '元データ: inventory_log の期首在庫。修正は inventory_log 側で行い、店舗タブを作り直してください(このタブを直接直しても作り直すと元に戻ります)。',
  end_stock: '元データ: inventory_log の期末在庫(棚卸で送られた数字)。修正は inventory_log 側で行い、店舗タブを作り直してください(このタブを直接直しても作り直すと元に戻ります)。',
  delivery: '元データ: inventory_delivery_auto(「納品済み」ボタンの記録)の合計。修正は inventory_delivery_auto に補正行を追記し、inventory_log の当月納品・消費量も直してから、店舗タブを作り直してください。',
  disposed_qty: '元データ: inventory_log の処分数量。修正は inventory_log 側で行い、店舗タブを作り直してください。',
  daily_count: '元データ: inventory_log のデイリーカウント(棚卸送信時点のチェックシート合計)。修正は inventory_log 側で行い、店舗タブを作り直してください。',
  reorder_target: '元データ: 管理者ポータルの「発注基準値設定(月初発注)」。修正はポータルで行い、店舗タブを作り直してください。',
};
const STORE_INV_PROTECTION_DESC = '自動作成の列(修正は元データで行う)';

// 毎回の再構築で呼ばれるため、同じ説明の保護を一度外してから付け直す(重複して増えないように)。
// 列全体を対象にするので、後から追加される期間ブロックの行も自動的に保護範囲に入る。
// 警告のみ(setWarningOnly)なので、本当に直す必要がある人は確認ダイアログを経て編集できる。
function _protectStoreInventorySourceCols_(sheet) {
  sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter(p => p.getDescription() === STORE_INV_PROTECTION_DESC)
    .forEach(p => p.remove());
  Object.keys(STORE_INV_SOURCE_COL_NOTES).forEach(c => {
    const col = STORE_INVENTORY_COLS.indexOf(c) + 1;
    sheet.getRange(1, col).setNote(STORE_INV_SOURCE_COL_NOTES[c]);
    sheet.getRange(1, col, sheet.getMaxRows(), 1).protect().setDescription(STORE_INV_PROTECTION_DESC).setWarningOnly(true);
  });
}

// 既存の店舗タブすべてに上記の保護を一度だけかける(2026-10-05)。以降は棚卸のたびに
// buildStoreInventorySheetが付け直すので、再実行は不要(何度実行しても安全)。
// 店舗タブの判定は「見出し行がSTORE_INVENTORY_HEADERS_JAと一致するタブ」。
// ?action=protectAllStoreInventorySheets で実行。
function protectAllStoreInventorySheets() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const protectedTabs = [];
  ss.getSheets().forEach(sheet => {
    if (sheet.getLastColumn() < STORE_INVENTORY_HEADERS_JA.length) return;
    const header = sheet.getRange(1, 1, 1, STORE_INVENTORY_HEADERS_JA.length).getValues()[0];
    if (header.join('|') !== STORE_INVENTORY_HEADERS_JA.join('|')) return;
    _protectStoreInventorySourceCols_(sheet);
    protectedTabs.push(sheet.getName());
  });
  return { ok: true, count: protectedTabs.length, sheets: protectedTabs };
}

// 発注数ロジックのテストプレイ用シート(2026-09-05追加)。本番のinventory_log・店舗タブ
// (INVENTORY_SHEET_ID)には一切書き込まず、専用の使い捨てスプレッドシートを新規作成し
// (初回実行時のみ。2回目以降はScript Propertiesに保存したIDを使い回して同じシートを更新)、
// 基準値・期末在庫・消費量・ケースサイズをセルに直接入力すると、発注数が数式でその場で
// 再計算される「本物のGoogle Sheets」を作る。ロジックは_reorderQtyFormulaCore_のSheets数式
// (buildStoreInventorySheetのQ列と共通)をそのまま使う——本番と食い違わないよう、必ずここを経由させる。
// 不要になったらこのスプレッドシートごと削除すればよく、本番データへの影響は一切無い。
// 2026-09-07、「ケース単価必須」列を廃止(ケースサイズが入っていれば自動的にケース単価必須扱いに
// なる仕様に統一——本番の店舗タブと同じ判断基準)。
function buildReorderTestPlaySheet(storeId) {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  const savedId = props.getProperty('REORDER_TEST_PLAY_SHEET_ID');
  if (savedId) {
    try { ss = SpreadsheetApp.openById(savedId); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('棚卸表テストプレイ(発注数ロジック確認用・本番データ非連動)');
    props.setProperty('REORDER_TEST_PLAY_SHEET_ID', ss.getId());
  }

  // 実際の商品マスタからケースサイズが登録されている商品を1つ拾い、サンプル行の参考値に使う
  // (実在のケースサイズで試せるように。見つからなければ24をそのまま使う)
  const meta = _productMeta_();
  const caseOnlyEntry = Object.keys(meta).find(p => meta[p].casePieces);
  const sampleCaseSize = (caseOnlyEntry && meta[caseOnlyEntry].casePieces) || 24;
  const sampleCaseName = caseOnlyEntry || '水(サンプル)';

  const sheet = ss.getSheetByName('発注数テスト') || ss.insertSheet('発注数テスト');
  sheet.clearContents();
  sheet.clearFormats();

  const note = [
    ['このシートは棚卸表の「発注数」ロジックを試すための実験用です。本番データとは無関係、いつ消しても構いません。'],
    ['A〜E列(黄色背景)の数値を書き換えると、F列の発注数が数式で自動的に再計算されます。'],
    ['【発注数の考え方】まず「目標在庫数」を決め、発注数 = max(0, 目標在庫数 − 期末在庫) とする(在庫が目標を上回っていれば発注数は0)。'],
    ['　・基準値(A列)を入力した場合 → 目標在庫数 = その基準値。'],
    ['　・基準値(A列)を空欄にした場合 → 目標在庫数 = 消費量(C列)×1.2(安全在庫分のバッファ)。'],
    ['ケースサイズ(D列)を入力すると、結果がその倍数に丸められます(0.5ケース以上は切り上げ)。空欄ならケース丸めなしの通常商品扱い(四捨五入のみ)。'],
    ['【期末在庫が0の場合の特別対応】ケース丸め対象の商品で、丸めた結果が0ケースになっても、丸める前の発注数が0より大きく、かつ期末在庫が実際に0(売り切れ)なら、最低1ケースは発注します(でないと「売り切れなのに発注数0」と表示される事故になるため)。'],
    ['保管上限(ケース数、E列)を入れると、「期末在庫+発注数」がそのケース数を超えないよう発注数が追加で抑えられます(アイスの冷凍庫スペース対策等、空欄なら上限なし)。'],
    ['']
  ];
  sheet.getRange(1, 1, note.length, 1).setValues(note);
  sheet.getRange(1, 1, note.length - 1, 1).setFontStyle('italic').setFontColor('#666666');

  const headerRow = note.length + 1;
  const headers = ['基準値(空欄=未設定)', '期末在庫', '消費量', 'ケースサイズ(空欄=ケース丸めなし)', '保管上限(ケース数、空欄=上限なし)', '発注数(自動計算)'];
  sheet.getRange(headerRow, 1, 1, headers.length).setValues([headers]);
  sheet.getRange(headerRow, 1, 1, headers.length).setFontWeight('bold').setBackground('#eeeeee');

  // サンプル行(編集して自由に試せる。何行足しても6列目の数式をコピーすれば同じ挙動になる)
  const sampleRows = [
    ['', 10, 30, sampleCaseSize, '', ''],           // 基準値なし・ケースサイズあり・上限なし → 消費30×1.2=36→ケース丸め
    [50, 20, 30, sampleCaseSize, '', ''],           // 基準値50・在庫20・ケースサイズあり → max(0,30)→ケース丸め
    ['', 0, 8, sampleCaseSize, 1, ''],               // 基準値なし・在庫0・保管上限1ケース → アイスの例(売り切れでも1ケース、上限で頭打ち)
    ['', 3, 12, '', '', ''],                         // 基準値なし・ケースサイズなし → 消費12×1.2=14.4
    [20, 5, 12, '', '', ''],                         // 基準値20・在庫5・ケースサイズなし → max(0,15)
    ['', '', '', '', '', ''],                        // 空欄行(自由入力用)
  ];
  const dataStartRow = headerRow + 1;
  sheet.getRange(dataStartRow, 1, sampleRows.length, headers.length).setValues(sampleRows);
  sheet.getRange(dataStartRow, 1, sampleRows.length, 5).setBackground('#fff9c4'); // 入力列は黄色背景

  // F列(発注数)は数式——_reorderQtyFormulaStr_(_reorderQtyFormulaCore_のセル参照版)を使う:
  //   基準値(A)があればそれを、無ければ消費量(C)×1.2を「目標在庫数」とみなし、max(0,目標-期末在庫(B))
  //   ケースサイズ(D)があれば、結果をDの倍数に丸める(ROUNDは四捨五入=0.5以上切り上げ)
  //   保管上限(E)があれば、期末在庫+発注数がその上限を超えないようケース数をさらに抑える
  for (let i = 0; i < 20; i++) {
    const row = dataStartRow + i;
    sheet.getRange(row, 6).setFormula(_reorderQtyFormulaStr_('A', 'B', 'C', 'D', 'E', row));
  }

  // 実データ参考セクション(2026-09-05追加)。storeId(カンマ区切りで複数指定可)を渡すと、
  // 各店舗ごとに直近棚卸データ(期末在庫・消費量)・実際の基準値(reorder_targets)・
  // 商品マスタ(ケース単価情報)を読み取り専用で拾い、サンプル行とは別のブロックとして
  // 店舗ごとに追加する(inventory_log等の本番シートには一切書き込まない、読むだけ)。
  // 列レイアウトは上のサンプル欄と揃えず、商品名・商品コードを先頭に足した独自レイアウトにする
  // (このブロック専用の見出しで説明)。
  const sampleAreaEnd = dataStartRow + 19; // 上のA〜E数式を敷いた最終行
  let nextRow = sampleAreaEnd + 2; // 1行空けてから次のブロックを始める
  const storeIds = String(storeId || '').split(',').map(s => s.trim()).filter(Boolean);
  if (storeIds.length) {
    const invData = _inventoryLogRowsCached_();
    const invIdx = {};
    INVENTORY_COLS.forEach((c, i) => { invIdx[c] = i; });
    const reorderTargetsAll = _getReorderTargets_();
    const storeNames = _storeNames_();

    storeIds.forEach(sid => {
      const reorderTargetsForStore = reorderTargetsAll[sid] || {};

      let latestPeriod = null;
      for (let i = 1; i < invData.length; i++) {
        const r = invData[i];
        if (String(r[invIdx.store_id]) !== String(sid)) continue;
        const p = _invMonthLabelStr(r[invIdx.period_label]);
        if (!latestPeriod || p > latestPeriod) latestPeriod = p;
      }

      const storeName = storeNames[sid] || sid;
      if (!latestPeriod) {
        sheet.getRange(nextRow, 1).setValue(`── 実データ参考: 店舗ID「${sid}」の棚卸データが見つかりませんでした ──`);
        sheet.getRange(nextRow, 1).setFontStyle('italic').setFontColor('#666666');
        nextRow += 2;
        return;
      }

      const realRows = [];
      for (let i = 1; i < invData.length; i++) {
        const r = invData[i];
        if (String(r[invIdx.store_id]) !== String(sid)) continue;
        if (_invMonthLabelStr(r[invIdx.period_label]) !== latestPeriod) continue;
        const product = r[invIdx.product];
        const code = String(r[invIdx.code]);
        const info = meta[product] || {};
        const reorderTarget = reorderTargetsForStore[code];
        realRows.push([
          product, code,
          reorderTarget !== undefined ? Number(reorderTarget) : '',
          r[invIdx.end_stock], r[invIdx.consumption],
          info.casePieces || '', info.stockCapCases || '', ''
        ]);
      }

      sheet.getRange(nextRow, 1).setValue(`── 実データ参考(店舗: ${storeName}、${latestPeriod}分の棚卸データより。読み取り専用・編集しても本番には反映されません) ──`);
      sheet.getRange(nextRow, 1).setFontStyle('italic').setFontColor('#666666');
      nextRow += 1;

      const realHeaders = ['商品名', '商品コード', '基準値(空欄=未設定)', '期末在庫', '消費量', 'ケースサイズ', '保管上限(ケース数)', '発注数(自動計算)'];
      sheet.getRange(nextRow, 1, 1, realHeaders.length).setValues([realHeaders]);
      sheet.getRange(nextRow, 1, 1, realHeaders.length).setFontWeight('bold').setBackground('#eeeeee');
      const realDataStartRow = nextRow + 1;

      if (realRows.length) {
        sheet.getRange(realDataStartRow, 1, realRows.length, realHeaders.length).setValues(realRows);
        realRows.forEach((_, i) => {
          const row = realDataStartRow + i;
          sheet.getRange(row, 8).setFormula(_reorderQtyFormulaStr_('C', 'D', 'E', 'F', 'G', row));
        });
      }
      nextRow = realDataStartRow + realRows.length + 2; // 次店舗ブロックとの間に1行空ける
    });
  }

  sheet.autoResizeColumns(1, 8);
  sheet.setColumnWidth(1, 140);
  SpreadsheetApp.flush();

  return { ok: true, url: ss.getUrl() };
}

// 棚卸表(店舗タブ)の列の意味・発注数算出ルールをまとめた説明タブ(2026-09-07追加)。
// buildStoreInventorySheet等が毎回上書きする店舗タブとは違い、このタブは「既に存在すれば
// 何もしない」設計——ユーザーが自由に書き足していく想定(今後メール作成等の発注自動化が
// 増えるとルール項目も増える見込み、とのユーザー方針)なので、コード側から上書き・消去は
// 絶対にしない。初回のみこの内容で作成する。?action=ensureReorderRulesSheet で実行。
function ensureReorderRulesSheet_() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheetName = '発注ルール';
  if (ss.getSheetByName(sheetName)) return { ok: true, created: false, reason: '既に存在します(内容は上書きしません)' };

  const sheet = ss.insertSheet(sheetName);
  const rows = [
    ['棚卸表(店舗タブ)の列の意味・発注数算出ルール'],
    ['(このタブはコードが自動更新しません。自由に書き足してください)'],
    [''],
    // 列文字は2026-10-05時点のSTORE_INVENTORY_COLS(D=ケースサイズ…Q=基準値・R=発注数、S以降がステラ関連)に合わせてある。
    // 列の並びを変えたらここも直すこと(タブ自体はコードから上書きしないので、既存タブは手で直すかrebuildReorderRulesSheetで作り直す)
    ['■ 原価率が2種類ある理由'],
    ['I列「原価率(在庫消費ベース)」: 期首在庫額・期末在庫額(棚卸データ×単価)だけから出す疑似指標。月消費額÷期首在庫額。実売上とは無関係。'],
    ['T列「原価率(ステラ実売上ベース)」: stera_daily_sales(ステラの実売上、日次自動蓄積)を使った本当の原価率。対象は「販売品類」(水・レディーボーデン等、STERA_SALES_MAPPINGで定義したグループ)のみで、他の商品は空欄。'],
    ['S列(ステラ売上)・T列は各グループの代表商品(グループ内の1商品目)の行に書き込まれます(2026-09-15〜)。複数商品を合算するグループ(レディーボーデン各種・プリングルス各種等)は代表商品以外の行では空欄のままです。'],
    [''],
    ['■ 基準値(Q列)'],
    ['「目標在庫数」を商品コードごとに個数で設定した値(ケース数ではない)。管理者ポータルの「発注基準値設定(月初発注)」画面から設定・変更します。'],
    ['Q列のセルを棚卸表シート上で直接書き換えても、次に棚卸が提出されたタイミングで元の設定値に上書きされて消えます(Q列は表示専用、実体はapp_settingsのreorder_targets)。'],
    [''],
    ['■ 発注数(R列)の計算ルール'],
    ['1. 目標在庫数を決める: 基準値(Q列)が設定されていればその値。未設定なら 消費量×1.2(安全在庫のバッファ)。'],
    ['2. 発注数 = max(0, 目標在庫数 − 期末在庫)。在庫が目標を上回っていれば発注数は0。'],
    ['3. ケースサイズ(D列)が登録されている商品は、結果をケースサイズの倍数に四捨五入(0.5ケース以上は切り上げ)。ただしアペックス・CS3の原料はケースに丸めず袋・個単位(2026-10-10〜)。'],
    ['3-2. アペックスの発注書(支店ごと1通)では、さらに店舗ごとに「どれか1品は1ケース以上」にする(足りなければコーヒー豆を1ケースに。豆が無い店はケースにいちばん近い品)。この調整はR列には出ません。トーヨーはBカートの記載単位(ケース)が最低ロット。'],
    ['4. 例外: ケース丸め対象の商品で、丸めた結果が0ケースでも、丸める前の発注数が0より大きく、かつ期末在庫が実際に0(売り切れ)なら、最低1ケースは発注する(売り切れなのに発注数0と表示される事故を防ぐため)。'],
    ['5. 保管上限(ケース数)が商品マスタに設定されている商品は、期末在庫+発注数がその上限を超えないよう発注数をさらに抑える(冷凍庫スペース対策等)。保管上限は数式内に値として埋め込まれ、シート上には列として表示されません。'],
    ['6. ケースサイズが無い商品は、四捨五入(0.5未満切り捨て・0.5以上切り上げ)で整数にする(例: 渋谷神南の抹茶ラテ)。'],
    [''],
    ['■ 注意: 基準値(Q列)は提出時点の値、発注数(R列)は数式'],
    ['基準値(Q)は棚卸提出のタイミングで設定値を書き込んだ「その時点のスナップショット値」です。設定を変えた後は、再度棚卸を提出し直すか?action=buildStoreInventorySheetを再実行すると反映されます。'],
    ['発注数(R)は数式(2026-09-07〜)なので、期末在庫(K)・消費量(M)・ケースサイズ(D)等を直すと自動で再計算されます。基準値が未設定の商品のRは消費量×1.2による参考値で、発注書PDFには載りません。'],
    [''],
    ['■ 発注メール自動作成'],
    ['アペックスの支店(reorder_branches)に入っている店舗は、棚卸が出るたびに支店ごとに1通の発注書(アペックスの発注書の写し・xlsx)とGmail下書きを作り直します(2026-10-09〜)。渋谷神南は従来どおり1店舗1通(PDF)。水・お菓子はAmazonで発注するため発注書には載りません。'],
    ['発注数はR列と同じルール(ケース丸め・売り切れ時最低1ケース・保管上限)で計算し、PDFには「○ケース（○個）」「○個」と単位を明記します(2026-09-29)。棚卸を提出し直すと同じ月の下書きを最新の内容で置き換え、先方へ送信済みの月は新しい下書きを作りません。'],
    [''],
    ['■ 今後追記予定'],
    [''],
  ];
  sheet.getRange(1, 1, rows.length, 1).setValues(rows);
  sheet.getRange(1, 1).setFontWeight('bold').setFontSize(13);
  sheet.getRange(2, 1).setFontStyle('italic').setFontColor('#666666');
  rows.forEach((r, i) => { if (String(r[0]).indexOf('■') === 0) sheet.getRange(i + 1, 1).setFontWeight('bold'); });
  sheet.setColumnWidth(1, 900);
  sheet.getRange(1, 1, rows.length, 1).setWrap(true);

  return { ok: true, created: true, url: ss.getUrl() };
}

// 「発注ルール」タブを最新の初期内容で作り直す(2026-10-05、ユーザー指示)。手で書き足された内容が
// あっても失わないよう、既存タブは消さずに「発注ルール_旧_yyyyMMdd」へ改名して残し、その後
// ensureReorderRulesSheet_で新しいタブを作る。旧タブが不要なら人が手で削除する。
// ?action=rebuildReorderRulesSheet で実行。同じ日に2回実行すると改名先が衝突するのでエラーを返す。
function rebuildReorderRulesSheet_() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName('発注ルール');
  let renamedTo = null;
  if (sheet) {
    renamedTo = '発注ルール_旧_' + Utilities.formatDate(new Date(), _invSheetTz(), 'yyyyMMdd');
    if (ss.getSheetByName(renamedTo)) return { error: renamedTo + ' が既にあります(今日は実行済みの可能性)' };
    sheet.setName(renamedTo);
  }
  const created = ensureReorderRulesSheet_();
  return Object.assign({ renamedTo }, created);
}

// 「発注ルール」タブは一度作ったらコードから絶対に上書きしないルール(ensureReorderRulesSheet_
// 参照)だが、Q列を数式化した(2026-09-07、_reorderQtyFormulaStr_をbuildStoreInventorySheetにも
// 適用)ことで、作成当初に書いた「P列・Q列は数式ではありません」という説明が事実と異なって
// しまった(Qは数式化済み、Pは引き続きプレーンな値のまま)。ユーザーの自由記述を壊さないよう
// 該当2行(旧見出し・旧説明文)だけをテキスト一致で探して差し替えるワンショット関数——見つからなければ
// (既に手動編集済み等)何もしない。?action=updateReorderRulesQFormulaNote で実行、一度実行すれば十分。
function updateReorderRulesQFormulaNote() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName('発注ルール');
  if (!sheet) return { error: '発注ルールタブが見つかりません' };
  const values = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues();
  const oldHeading = '■ 注意: P列・Q列は数式ではありません';
  const headingIdx = values.findIndex(r => r[0] === oldHeading);
  if (headingIdx < 0) return { ok: true, updated: false, reason: '該当箇所が見つかりません(既に編集済みの可能性)' };
  const newRows = [
    ['■ 注意: P列は数式ではありません(Q列は2026-09-07より数式化済み)'],
    ['基準値(P)は、管理者ポータルで設定したreorder_targetsをそのまま反映した値(数式ではない)。発注数(Q)は2026-09-07より実数式(=IFERROR(...))になり、基準値(P)・期末在庫(J)・消費量(L)・ケース単価情報(R〜T)のいずれかを後から書き換えれば自動的に再計算される。'],
  ];
  sheet.getRange(headingIdx + 1, 1, newRows.length, 1).setValues(newRows);
  return { ok: true, updated: true };
}

// 2026-09-07(同日中に再修正)、ケース単価必須・保管上限の2列を廃止しケースサイズを単価の
// 左隣へ移動したのに伴い、「発注ルール」タブ内の列アルファベット表記(H列・P列・S列等)が
// 軒並みズレて事実と異なるものになった(updateReorderRulesQFormulaNote_も含め、列文字は
// この時点まで一度も追従できていなかった)。ユーザーの自由記述を壊さないよう、
// 「■ 原価率が2種類ある理由」〜「■ 発注メール自動作成」直前までの範囲だけをテキスト一致で
// 探して丸ごと差し替えるワンショット関数(この範囲は元々コード側が書いた内容のみで、
// ユーザーの追記はここには無い前提——見つからなければ何もしない)。
// ?action=fixReorderRulesColumnLetters で実行、一度実行すれば十分。
function fixReorderRulesColumnLetters() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName('発注ルール');
  if (!sheet) return { error: '発注ルールタブが見つかりません' };
  const values = sheet.getRange(1, 1, sheet.getLastRow(), 1).getValues();
  const startIdx = values.findIndex(r => r[0] === '■ 原価率が2種類ある理由');
  const endIdx = values.findIndex(r => r[0] === '■ 発注メール自動作成(現状は一部のみ)');
  if (startIdx < 0 || endIdx < 0 || endIdx <= startIdx) {
    return { ok: true, updated: false, reason: '該当範囲が見つかりません(既に編集済みの可能性)' };
  }
  const newBlock = [
    ['■ 原価率が2種類ある理由'],
    ['I列「原価率(在庫消費ベース)」: 期首在庫額・期末在庫額(棚卸データ×単価)だけから出す疑似指標。月消費額÷期首在庫額。実売上とは無関係。'],
    ['T列「原価率(ステラ実売上ベース)」: stera_daily_sales(ステラの実売上、日次自動蓄積)を使った本当の原価率。対象は「販売品類」(水・レディーボーデン等、STERA_SALES_MAPPINGで定義した8グループ)のみで、他の商品は空欄。'],
    ['S・Tは各グループの代表商品(グループ内の1商品目)の行に書き込まれます(2026-09-15〜)。複数商品を合算するグループ(レディーボーデン各種・プリングルス各種等)は代表商品以外の行では空欄のままです。'],
    [''],
    ['■ 基準値(Q列)'],
    ['「目標在庫数」を商品コードごとに手入力した値。管理者ポータルの「発注基準値設定(月初発注)」画面から設定・変更します。'],
    ['Q列のセルを棚卸表シート上で直接書き換えても、次に棚卸が提出されたタイミングで元の設定値に上書きされて消えます(Q列は表示専用、実体はapp_settingsのreorder_targets)。'],
    [''],
    ['■ 発注数(R列)の計算ルール'],
    ['1. 目標在庫数を決める: 基準値(Q列)が設定されていればその値。未設定なら 消費量×1.2(安全在庫のバッファ)。'],
    ['2. 発注数 = max(0, 目標在庫数 − 期末在庫)。在庫が目標を上回っていれば発注数は0。'],
    ['3. ケースサイズ(D列、単価の左隣)が登録されている商品は、結果をケースサイズの倍数に四捨五入(0.5ケース以上は切り上げ)。「ケース単価必須」という別フラグは2026-09-07に廃止し、ケースサイズの有無だけで判定する方式に統一した。'],
    ['4. 例外: ケース丸め対象の商品で、丸めた結果が0ケースでも、丸める前の発注数が0より大きく、かつ期末在庫が実際に0(売り切れ)なら、最低1ケースは発注する(売り切れなのに発注数0と表示される事故を防ぐため)。'],
    ['5. 保管上限(ケース数)が商品マスタに設定されている商品は、期末在庫+発注数がその上限を超えないよう発注数をさらに抑える(冷凍庫スペース対策等)。保管上限は数式内にリテラル値として埋め込まれるため、シート上には列として表示されない。'],
    ['6. ケースサイズが無い商品は、四捨五入(0.5未満切り捨て・0.5以上切り上げ)で整数にする(2026-09-07確定、例: 渋谷神南の抹茶ラテ)。'],
    [''],
    ['■ 注意: Q列(基準値)は数式ではありません(R列(発注数)は数式です)'],
    ['基準値(Q)は、管理者ポータルで設定したreorder_targetsをそのまま反映した値(数式ではない)。発注数(R)は2026-09-07より実数式(=IFERROR(...))になり、基準値(Q)・期末在庫(K)・消費量(M)・ケースサイズ(D)のいずれかを後から書き換えれば自動的に再計算される。'],
    [''],
  ];
  sheet.deleteRows(startIdx + 1, endIdx - startIdx);
  sheet.insertRowsBefore(startIdx + 1, newBlock.length);
  sheet.getRange(startIdx + 1, 1, newBlock.length, 1).setValues(newBlock);
  sheet.getRange(startIdx + 1, 1, newBlock.length, 1).setWrap(true);
  [0, 5, 9, 17].forEach(offset => sheet.getRange(startIdx + 1 + offset, 1).setFontWeight('bold'));
  return { ok: true, updated: true };
}

// 2026-09-07(同日中に再修正)、STORE_INVENTORY_HEADERS_JAからケース単価必須・保管上限の2列を
// 廃止し、ケースサイズを単価(price)の左隣(D列)へ移動したのに伴うワンショット移行用
// (insertReorderCaseColumnsToAllStoreSheetsの逆方向+移動を1回でまとめて行う)。
// 既存の店舗タブは「ケース単価必須・ケースサイズ・保管上限(ケース数)」の3列を持つ前提
// (直前のinsertReorderCaseColumnsToAllStoreSheetsで移行済みのはず)——ケースサイズ列の中身だけ
// 退避してから3列とも削除し、単価の直前に新しい列を1つ挿入して退避した値を書き戻す。
// 見出しが見つからないタブは「既に移行済み/元々この列が無い」とみなしスキップする。
function relocateCaseSizeColumnAndDropExtraColumns() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const storeNames = Object.values(_storeNames_());
  const results = storeNames.map(name => {
    const sheet = ss.getSheetByName(name);
    if (!sheet) return { store: name, migrated: false, reason: 'タブが存在しません' };
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastCol < 20) return { store: name, migrated: false, reason: `列数が${lastCol}しかありません` };
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
    const caseOnlyIdx = headers.indexOf('ケース単価必須') + 1;
    const casePiecesIdx = headers.indexOf('ケースサイズ') + 1;
    const capIdx = headers.indexOf('保管上限(ケース数)') + 1;
    const priceIdx = headers.indexOf('単価') + 1;
    if (!caseOnlyIdx || !casePiecesIdx || !capIdx || !priceIdx) {
      return { store: name, migrated: false, reason: '想定した見出し(ケース単価必須/ケースサイズ/保管上限/単価)が見つかりません(既に移行済みの可能性)' };
    }
    const casePiecesValues = sheet.getRange(1, casePiecesIdx, lastRow, 1).getValues();
    [caseOnlyIdx, casePiecesIdx, capIdx].sort((a, b) => b - a).forEach(colIdx => sheet.deleteColumn(colIdx));
    sheet.insertColumnsBefore(priceIdx, 1);
    sheet.getRange(1, priceIdx, lastRow, 1).setValues(casePiecesValues);
    return { store: name, migrated: true };
  });
  return { ok: true, results };
}

// アペックス発注書の送付先(2026-08-23、スモールスタートとして渋谷神南のみ対応。
// 大塚駅南口はトーヨーベンディングの機械のため発注書自体を作らず、店舗タブの発注数列
// (buildStoreInventorySheetのreorder_qty)を見て人が判断する運用でよいとユーザー確認済み)。
// 対象店舗を増やす場合はここに追記する。
const APEX_REORDER_RECIPIENTS = {
  shibuya: { to: 'mb218@apex-co.co.jp', cc: 'selfcafe001@gmail.com' },
};

// ===== 月初発注（2026-10-09 支店まとめ・数量ルールを追加） =====
// 設定は app_settings に置く（公開リポジトリのため、宛先・署名・発注書のIDはコードに書かない）:
//   reorder_branches: {支店キー: {label, to, cc, sheet: アペックスの発注書(スプレッドシート)ID, stores: {店舗ID: 発注書の列名}}}
//   reorder_mail:     {subject, body, folder: 発注書の写しを置く Drive フォルダID}
//   reorder_code_map: {ポータルの商品コード: 発注書の商品コード}（違うものだけ）
// 支店に入っている店舗は、棚卸のたびに「その支店の全店舗分」を1つの発注書（アペックスの発注書の写し、xlsx添付）と
// Gmail下書き（1支店1通）に作り直す。支店に入っていない店舗は従来どおり1店舗1通（APEX_REORDER_RECIPIENTS、PDF）。
// 下書きは人が確認して送る。送信済みの月は作り直さない（二重発注防止）。
//
// 数量のルール（2026-10-09 塩川さん）:
//   ・アペックス・CS3: 袋・個単位（ケースに丸めない）。ただし店舗ごとに、どれか1品は1ケース以上にする
//     （アペックスの最低発注条件。全部の合計ではなく1品で1ケース）。満たさないときはコーヒー豆を1ケースにする（豆が無い店はケースにいちばん近い品）
//   ・トーヨー（JCC）: 従来どおりケース単位（Bカートの記載単位が最低発注ロット）
function _settingJson_(key, fallback) {
  const e = getSettings().find(s => s.key === key);
  if (!e || !e.value) return fallback;
  try { return JSON.parse(e.value); } catch (err) { return fallback; }
}

function _applyReorderRounding_(raw) {
  const all = raw.map(it => {
    const qty = it.vendor === 'toyo'
      ? _reorderQtyPieces_(it.target, it.endStock, it.casePieces, it.stockCapCases)
      : Math.max(0, Math.round(it.target - it.endStock));
    return Object.assign({}, it, { qty });
  });
  const apexAll = all.filter(it => it.vendor !== 'toyo' && it.casePieces);
  const apexOrdered = apexAll.filter(it => it.qty > 0);
  if (apexOrdered.length && !apexOrdered.some(it => it.qty >= it.casePieces)) {
    // どの品も1ケースに届かないときは、コーヒー豆を1ケースにする(2026-10-10 塩川さん: いちばん消費が早く、場所もとらないため)。
    // 豆が複数あれば、発注数が多い方(同じなら基準値が大きい方)。豆が無い店だけ、ケースにいちばん近い品を1ケースにする
    const beans = apexAll.filter(it => /ロースト|ブレンド|豆/.test(String(it.product)))
      .sort((a, b) => (b.qty - a.qty) || (b.target - a.target));
    const top = beans[0] || apexOrdered.reduce((a, b) => (b.qty / b.casePieces > a.qty / a.casePieces ? b : a));
    top.qtyBefore = top.qty;
    top.qty = Math.max(top.qty, top.casePieces);
    top.bumped = true;
  }
  return all.filter(it => it.qty > 0);
}

// ===== トーヨー（JCC）店舗の月初発注（2026-10-10） =====
// Bカート「ミル挽き珈琲CAFE」は人がカートに入れて注文するため、ここでは「何をいくつ買うか」の発注メモ（Gmail下書き）を作る。
//   ・数量 = 基準値 − 月末在庫。袋・個単位（Bカートは原料を1袋から買えるのでケースに丸めない。塩川さん 2026-10-10）
//   ・Bカートの販売単位がまとまりの商品だけ、その単位に切り上げる（商品マスタの caseUnit: ブレンドA/B=4袋=1kg、カップ・蓋=1ケース）
//   ・税抜 TOYO_FREE_SHIPPING 円以上で送料無料。満たないときは、いちばん早く切れる品（(月末在庫+発注分)÷基準値 が小さい順）を
//     1単位ずつ足して乗せる（同じ品は基準値の2倍まで）
//   ・無料メンテナンスは毎月1つ必ず入れる（自動では来ない。単品注文不可）
//   ・単価は商品マスタの price（Bカートの税抜単価、袋・本・箱・個あたり）
const TOYO_FREE_SHIPPING = 20000;

// ===== 「トーベンのカートに入れる」リンク（2026-10-16） =====
// iPhone の Safari（Userscripts）に入れた tools/selfcafe-bcart.user.js が、このリンクの #sc-cart=商品番号x数 を読み、
// ログイン中の Bカート「ミル挽き珈琲CAFE」のカートに入れる（注文の確定は人）。手順は tools/bcart-setup.html。
// 商品番号は product.php?id=（関東・東海のアカウントで同じ、2026-10-16 確認）。商品コード → 番号。
const TOYO_BCART_IDS = { '888381199': 8, '888381200': 9, '760000004': 12, '756071413': 13, '756078979': 24, '756416832': 25,
  '751157638': 26, '903000354': 61, '1071216': 53, '77777777': 29, '903000406': 56, '701741004': 15, '710000000': 20 };
// 店のアカウントのエリア（リンクに入れ、スクリプトがログイン中のアカウントと違えばログインし直しを頼む）。関西はフル委託のため無し
const TOYO_STORE_AREA = { otsuka: '関東', kamisato: '関東', chitose_karasuyama: '関東',
  fujigaoka: '東海', gifu_kitagata: '東海', cs_1791361315672: '東海' };
const TOYO_BEAN_CODES = ['888381199', '888381200'];   // 豆は 1kg＝4袋 単位

// ポータルの数（袋・本・箱、またはケース）→ Bカートの単位の数（豆 kg、カップ・蓋 ケース）。端数は切り上げ（6袋→2kg＝8袋）
function _toyoSiteQty_(meta, qty, unitMode) {
  const n = Number(qty) || 0;
  // ケースのみの品（カップなど）は、行の unit_mode がバラのままでもポータルの画面ではケースとして扱う（2026-10-16 大塚のカップ「2」＝2ケース）
  if (unitMode === 'case' || (meta && meta.caseOnly)) return n;
  const lot = meta && meta.casePieces > 1 ? meta.casePieces : 1;
  return Math.ceil(n / lot);
}
function _toyoSiteQtyText_(meta, siteQty, unit) {
  const lot = meta && meta.casePieces > 1 ? meta.casePieces : 1;
  if (TOYO_BEAN_CODES.indexOf(String(meta && meta.code)) >= 0) return siteQty + 'kg（' + siteQty * lot + '袋）';
  return lot > 1 ? siteQty + 'ケース' : siteQty + (unit || '');
}
// lines: [{code, siteQty}]。無料メンテナンス（毎月・店ごと、mx1）も入れる（Bカートの在庫で今月分が終わっていれば入らない）
function _toyoCartUrl_(storeId, lines) {
  const parts = lines.filter(l => TOYO_BCART_IDS[l.code] && l.siteQty > 0).map(l => TOYO_BCART_IDS[l.code] + 'x' + l.siteQty);
  if (!parts.length) return '';
  parts.push('mx1');
  const area = TOYO_STORE_AREA[storeId] || '';
  return 'https://mirubiki-coffee.i16.bcart.jp/list.php#sc-cart=' + parts.join(',') +
    '&store=' + encodeURIComponent(_storeNames_()[storeId] || storeId) + (area ? '&area=' + encodeURIComponent(area) : '');
}
// 発注依頼の行のうちトーヨーの品から、Bot の通知に付けるリンクと文面を作る（依頼の品だけ。無ければ null）
function _toyoCartForRows_(storeId, rows) {
  const meta = _productMeta_();
  const toyo = (rows || []).filter(r => (meta[r.product] || {}).vendor === 'toyo');
  if (!toyo.length) return null;
  const lines = toyo.map(r => {
    const m = meta[r.product] || {};
    const siteQty = _toyoSiteQty_(m, r.qty, r.unit_mode);
    return { id: String(r.id), code: String(m.code || ''), siteQty,
      text: String(r.label || r.product).replace(/^㋣/, '') + ' ×' + r.qty + (r.unit_mode === 'case' || m.caseOnly ? 'ケース' : String(r.unit || '')) +
        ' → Bカート ' + _toyoSiteQtyText_(m, siteQty, r.unit) };   // 依頼の数と、切り上げた Bカートの数の両方を出す
  });
  const url = _toyoCartUrl_(storeId, lines);
  return url ? { url, ids: lines.map(l => l.id), lines: lines.map(l => l.text), area: TOYO_STORE_AREA[storeId] || '' } : null;
}
const TOYO_MAINTENANCE_NAME = '無料メンテナンス';

function _storeIsToyo_(storeId) {
  const m = _settingJson_('store_machines', {})[storeId] || [];
  return Array.isArray(m) && m.indexOf('jcc') >= 0;
}

function _toyoReorderItems_(storeId, periodLabel) {
  const targets = _getReorderTargets_()[storeId];
  if (!targets || !Object.keys(targets).length) return { submitted: false, noTargets: true, items: [] };
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const data = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const meta = _productMeta_();
  const items = [];
  let submitted = false;
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (String(r[idx.store_id]) !== String(storeId)) continue;
    if (_invMonthLabelStr(r[idx.period_label], sheetId) !== String(periodLabel)) continue;
    submitted = true;
    const code = String(r[idx.code]);
    if (!(code in targets)) continue;
    const endStock = r[idx.end_stock];
    if (endStock === '' || endStock === null) continue;
    const info = meta[r[idx.product]] || {};
    if (info.vendor !== 'toyo') continue;
    const lot = info.casePieces || 1;
    const target = Number(targets[code]), stock = Number(endStock);
    const need = Math.max(0, target - stock);
    items.push({ code, product: r[idx.product], target, endStock: stock, lot, qty: Math.ceil(need / lot) * lot,
      unitPrice: info.price || 0, added: 0 });
  }
  return { submitted, items: _toyoTopUp_(items) };
}

function _toyoAmount_(items) { return items.reduce((s, it) => s + it.qty * it.unitPrice, 0); }

function _toyoTopUp_(items) {
  let total = _toyoAmount_(items);
  if (total === 0 || total >= TOYO_FREE_SHIPPING) return items;
  const cand = items.filter(it => it.unitPrice > 0 && it.target > 0);
  for (let guard = 0; total < TOYO_FREE_SHIPPING && guard < 200; guard++) {
    const pick = cand.filter(it => it.endStock + it.qty < it.target * 2)
      .sort((a, b) => (a.endStock + a.qty) / a.target - (b.endStock + b.qty) / b.target)[0];
    if (!pick) break;
    pick.qty += pick.lot;
    pick.added += pick.lot;
    total = _toyoAmount_(items);
  }
  return items;
}

function _toyoQtyText_(it) {
  return it.lot > 1 ? `${it.qty / it.lot}（${it.lot}個入り×${it.qty / it.lot}＝${it.qty}個）` : `${it.qty}`;
}

// トーヨー店舗の発注メモ（Gmail下書き）。dryRun=true は計算結果だけ返す
// ?action=previewToyoReorder&store=...&periodLabel=... / ?action=buildToyoReorder&store=...&periodLabel=... でも呼べる
// 宛先は reorder_mail.toyo_to（無ければ reorder_mail.cc）。人が下書きを見てBカートのカートに入れ、配送先にこの店舗を選んで注文する
function buildToyoReorder(storeId, periodLabel, dryRun) {
  const r = _toyoReorderItems_(storeId, periodLabel);
  if (r.noTargets) return { ok: true, skipped: 'no_targets_configured' };
  if (!r.submitted) return { ok: true, skipped: 'inventory_not_submitted' };
  const items = r.items.filter(it => it.qty > 0);
  const total = _toyoAmount_(items);
  const storeName = _storeNames_()[storeId] || storeId;
  const periodJa = _periodLabelJa_(periodLabel);
  const lines = items.map(it => `${String(it.product).replace(/^㋣/, '')}：${_toyoQtyText_(it)}${it.added ? `（送料無料に乗せるため+${it.added}）` : ''}　${(it.qty * it.unitPrice).toLocaleString()}円`);
  lines.push(`${TOYO_MAINTENANCE_NAME}：1回（毎月。単品注文不可）`);
  // 「トーベンのカートに入れる」リンク（2026-10-16）。qty はポータルの数（lot の倍数）なので lot で割ると Bカートの単位
  const cartUrl = _toyoCartUrl_(storeId, items.map(it => ({ code: String(it.code), siteQty: Math.round(it.qty / (it.lot || 1)) })));
  const result = { ok: true, store: storeId, periodLabel, items, total, freeShipping: total >= TOYO_FREE_SHIPPING, lines, cartUrl };
  if (dryRun) return result;
  const mail = _settingJson_('reorder_mail', {});
  const to = mail.toyo_to || mail.cc || Session.getEffectiveUser().getEmail();
  const subject = `【Bカート発注メモ】${storeName}　${periodJa}分`;
  const existing = GmailApp.getDrafts().filter(d => d.getMessage().getSubject() === subject);
  if (!items.length) {
    existing.forEach(d => d.deleteDraft());
    return Object.assign(result, { skipped: 'no_reorder_needed', draftsDeleted: existing.length });
  }
  const body = [`${storeName}の${periodJa}分棚卸に基づく、Bカート「ミル挽き珈琲CAFE」で入れる数量です。`, '']
    .concat(lines, ['', `商品総額（税抜） ${total.toLocaleString()}円 → ${total >= TOYO_FREE_SHIPPING ? '送料無料' : `送料がかかります（${TOYO_FREE_SHIPPING.toLocaleString()}円未満）`}`,
      '', '配送先はこの店舗を選び、注文確定は人が行います。']
      .concat(cartUrl ? ['', 'トーベンのカートに入れる（iPhone の Safari で開く。設定は https://selfcafe.github.io/internal-web-system/tools/bcart-setup.html ）:', cartUrl] : [])).join('\n');
  if (existing.length) {
    existing[0].update(to, subject, body);
    existing.slice(1).forEach(d => d.deleteDraft());
    return Object.assign(result, { draftUpdated: true });
  }
  GmailApp.createDraft(to, subject, body);
  return Object.assign(result, { draftCreated: true });
}

// 1店舗分の発注数。submitted=false はその月の棚卸がまだ出ていない
// アペックスへの発注書に載せる仕入先。販売品(水)・お菓子はAmazonで発注するため、基準値があっても載せない(2026-10-10)
const APEX_ORDER_VENDORS = ['apex', 'cs3'];
function _storeReorderItems_(storeId, periodLabel) {
  const targets = _getReorderTargets_()[storeId];
  if (!targets || !Object.keys(targets).length) return { submitted: false, noTargets: true, items: [] };
  // 年またぎ対応(2026-09-12): periodLabelの年からファイルを解決する
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const data = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const meta = _productMeta_();
  const raw = [];
  let submitted = false;
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (String(r[idx.store_id]) !== String(storeId)) continue;
    if (_invMonthLabelStr(r[idx.period_label], sheetId) !== String(periodLabel)) continue;
    submitted = true;
    const code = String(r[idx.code]);
    if (!(code in targets)) continue;
    const endStock = r[idx.end_stock];
    if (endStock === '' || endStock === null) continue;
    const info = meta[r[idx.product]] || {};
    if (APEX_ORDER_VENDORS.indexOf(info.vendor || '') < 0) continue;
    raw.push({ code, product: r[idx.product], target: Number(targets[code]), endStock: Number(endStock),
      vendor: info.vendor || '', casePieces: info.casePieces || null, stockCapCases: info.stockCapCases || null });
  }
  return { submitted, items: _applyReorderRounding_(raw) };
}

// 発注数は単位を必ず明記する(数字だけだとケース注文の商品で先方がケース数と読み、何十倍も
// 届く恐れがあるため。随時発注で実際に20倍依頼になった事故(2026-09-29、渋谷神南)を受けて)
function _reorderQtyText_(it) {
  return it.casePieces && it.qty % it.casePieces === 0 ? `${it.qty / it.casePieces}ケース（${it.qty}個）` : `${it.qty}個`;
}

// ===== Amazon の買い物リスト（2026-10-10） =====
// 水・お菓子（販売品・東海お菓子）は Amazon で買う。棚卸が出るたびに、基準値がある店舗の分を集めて、
// 棚卸集計スプレッドシートのタブ「Amazon発注 YYYY年M月分」を作り直す（アペックスの発注書と同じタイミング）。
// 数量は棚卸集計の発注数と同じ計算（ケース単位。Amazon の1注文＝1ケース）。商品ページは商品一覧の amazon_url。
// 「注文済み」のチェックは作り直しても残す（店舗＋商品で引き継ぐ）。?action=buildAmazonList&periodLabel=YYYY-MM でも作れる
const AMAZON_LIST_VENDORS = ['sales', 'tokai_snack'];
// ===== Amazon のリンクと発注依頼の通知（2026-10-13。別チャットの「発注アシスト」から流用） =====
// iPhone では amazon.co.jp のリンクが個人用の Amazon アプリに取られる。末尾に nodl=1 を付けると
// アプリが開かず Safari（ビジネスアカウントでログイン）で開く。共有で出る短縮URL(amzn.asia 等)は
// 本来のURLに展開してから /dp/ASIN の形にそろえる。読み取れなければ元のURLのまま
function _amazonUrl_(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  const inText = s.match(/https?:\/\/\S+/);
  if (inText) s = inText[0];
  if (/^[A-Z0-9]{10}$/.test(s)) return 'https://www.amazon.co.jp/dp/' + s + '?nodl=1';
  if (/^https?:\/\/(amzn\.asia|amzn\.to|a\.co)\//.test(s)) {
    try {
      const res = UrlFetchApp.fetch(s, { followRedirects: false, muteHttpExceptions: true });
      const h = res.getHeaders();
      const loc = h['Location'] || h['location'];
      if (loc) s = loc;
    } catch (e) { /* 展開できなければ短縮URLのまま */ }
  }
  const m = s.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/);
  if (m) return 'https://www.amazon.co.jp/dp/' + m[1] + '?nodl=1';
  return /^https?:\/\//.test(s) ? s : '';
}

// 商品一覧(all_products)の amazon_url を {商品名: URL} で返す
function _amazonUrlMap_() {
  const urls = {};
  const all = _settingJson_('all_products', []);
  (Array.isArray(all) ? all : []).forEach(p => { if (p && p.name && p.amazon_url) urls[p.name] = p.amazon_url; });
  return urls;
}

// 新しく入った発注依頼（保存で is_new が false/無し → true になった行。パートナーは下書きを保存してから
// 「依頼」で is_new を true にするので、行の追加ではなくこの変化で見る）を、すぐに塩川用Bot
// （gbp-photo-bot の Bot 13233186、表示名「セルフの亀崎」）へ1:1で送る（2026-10-14。発注依頼の通知はこれだけ。
// 毎朝の発注チャンネルへの「◯◯エリアにて発注依頼があります。」と 10/13 の Amazon 通知は、全体の会話には不要とのことでやめた）。
// Amazon で買う品（商品一覧に Amazon の URL がある品）は url 付きで送り、Bot が商品ページボタンと「発注した」ボタンを付ける。
// それ以外の品は文字だけ（ポータルで処理）。文面は Bot 側（selfcafe-automation の gas/gbp-photo-bot/Amazon.gs）。
// 「発注した」が押されると Bot がこのポータルの markAmazonOrdered を呼んで Amazon の品を発注済みにする。
// 「否認する」→理由の返信で markAmazonDenied（理由は備考に入る）。
// スクリプト プロパティ: GBP_PHOTO_BOT_URL（Bot のウェブアプリ URL）、GBP_PHOTO_BOT_API_KEY（Bot の API_KEY と同じ値）
function _withAmazonOrderNotify_(result, storeId, rows) {
  try {
    const urls = _amazonUrlMap_();
    const meta = _productMeta_();   // ケースのみの品は unit_mode がバラのままでもケース（ポータルの画面と同じ扱い）
    const items = (rows || []).filter(r => r && r.product &&
      (r.is_new === true || String(r.is_new) === 'TRUE') && !(r.denied === true || String(r.denied) === 'TRUE'))
      .map(r => ({ id: String(r.id), label: String(r.label || r.product), qty: r.qty,
        unit: r.unit_mode === 'case' || (meta[r.product] || {}).caseOnly ? 'ケース' : String(r.unit || ''), url: urls[r.product] || '',
        // 「その他」は中身が備考欄に書かれるので、通知にも備考を載せる（2026-10-17 塩川さん。例: その他 ×1（パイプユニッシュ））
        note: r.product === 'その他' ? String(r.note || '').trim() : '' }));
    // 「その他」の備考から Amazon のボタンを作る（2026-10-17）: 商品一覧の品に当たればその商品ページ、当たらなければ Amazon の検索画面
    items.forEach(it => { if (it.note && !it.url) it.url = _amazonUrlForNote_(storeId, it.note, urls); });
    // トーヨーの品は「トーベンのカートに入れる」リンクを付ける（2026-10-16。依頼の品＋無料メンテナンスだけ）
    const ids = items.map(it => it.id);
    const toyo = _toyoCartForRows_(storeId, (rows || []).filter(r => r && ids.indexOf(String(r.id)) >= 0));
    if (items.length) result._notify = { type: 'amazonOrderNew', storeId: String(storeId), items, toyo };
  } catch (e) { console.error('_withAmazonOrderNotify_ error:', e.message); }
  return result;
}

function _amazonUrlForNote_(storeId, note, urls) {
  try {
    const m = _matchProductsText_(storeId, note);
    const hit = m.items.filter(p => urls[p.name]);
    if (hit.length === 1) return urls[hit[0].name];
  } catch (e) { console.error('_amazonUrlForNote_ error:', e.message); }
  return 'https://www.amazon.co.jp/s?k=' + encodeURIComponent(String(note).replace(/\s+/g, ' ').slice(0, 60));
}

// バグ報告(新規・追記)を、発注依頼と同じ塩川用Bot(selfcafe-automation の gas/gbp-photo-bot、Bot 13233186)にも送る
// (2026-10-17、バグ報告Botの管理者が佐藤さんだけで、塩川さんが気づけなかったため)。Bot側の窓口は BugReport.gs の
// apiBugReport_(action 'bugReport')。Bot側がまだ対応していない時は受け取られないだけで、バグ報告Botへの通知は今まで通り届く
function sendBugReportToOwnerBot_(message) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('GBP_PHOTO_BOT_URL'), apiKey = props.getProperty('GBP_PHOTO_BOT_API_KEY');
  if (!url || !apiKey) { console.warn('バグ報告の塩川用Bot通知: GBP_PHOTO_BOT_URL / GBP_PHOTO_BOT_API_KEY が未設定のため送りません'); return; }
  const res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ action: 'bugReport', apiKey, text: message }) });
  let out = {};
  try { out = JSON.parse(res.getContentText()); } catch (e) {}
  if (!out.ok) console.warn('バグ報告の塩川用Bot通知が受け取られませんでした(Bot側が未対応の可能性) ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 120));
}

function sendAmazonOrderToBot_(storeId, items, toyo) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('GBP_PHOTO_BOT_URL'), apiKey = props.getProperty('GBP_PHOTO_BOT_API_KEY');
  if (!url || !apiKey) { console.warn('Amazon通知: GBP_PHOTO_BOT_URL / GBP_PHOTO_BOT_API_KEY が未設定のため送りません'); return; }
  items = items.map(it => Object.assign({}, it, { url: it.url ? _amazonUrl_(it.url) : '' }));   // 短縮URLの展開は通信があるのでロックの外で
  const res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ action: 'amazonOrder', apiKey, storeId, store: _storeNames_()[storeId] || storeId, items, toyo: toyo || null }) });
  let out = {};
  try { out = JSON.parse(res.getContentText()); } catch (e) {}
  if (!out.ok) throw new Error('Amazon通知の送信失敗 ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
}

// Bot の「発注した」ボタンから呼ばれる。ポータル管理画面の「発注済み」と同じ処理
// （発注日が空なら今日を入れ、新着を外す）。否認済み・発注済みの行はそのまま
function markAmazonOrdered(apiKey, ids) {
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  return _updateAmazonRows_(apiKey, ids, (sheet, rowNum, r, ix) => {
    if (!_dateStr(r[ix('order_date')])) sheet.getRange(rowNum, ix('order_date') + 1).setNumberFormat('@').setValue(today);
    sheet.getRange(rowNum, ix('is_new') + 1).setValue(false);
  });
}

// Bot の「否認する」→理由の返信から呼ばれる（2026-10-14）。ポータル管理画面の「否認」と同じ処理
// （denied=true・is_new=true。パートナー画面に「否認されました。備考を確認してください。」が出る）。
// 理由は備考(note)に「【否認理由】…」で足す（元の備考は残す）。reason が空なら備考は変えない。
// 管理画面と同じく、発注日が入っている行は否認しない
function markAmazonDenied(apiKey, ids, reason) {
  const add = String(reason || '').trim() ? '【否認理由】' + String(reason).trim() : '';
  return _updateAmazonRows_(apiKey, ids, (sheet, rowNum, r, ix) => {
    if (_dateStr(r[ix('order_date')])) return '（発注日が入っているため否認できません）';
    sheet.getRange(rowNum, ix('denied') + 1).setValue(true);
    sheet.getRange(rowNum, ix('is_new') + 1).setValue(true);
    if (add) {
      const note = String(r[ix('note')] || '');
      sheet.getRange(rowNum, ix('note') + 1).setValue(note ? note + '\n' + add : add);
    }
  });
}

// 新着（未対応）の行だけ apply する。apply が文字列を返したら処理せず already に理由付きで入れる
function _updateAmazonRows_(apiKey, ids, apply) {
  const key = PropertiesService.getScriptProperties().getProperty('GBP_PHOTO_BOT_API_KEY');
  if (!key || apiKey !== key) return { error: 'unauthorized' };
  const want = new Set((ids || []).map(String));
  const sheet = getSheet(SHEET_ORDERS);
  if (!want.size || sheet.getLastRow() <= 1) return { ok: true, marked: [], already: [], missing: Array.from(want) };
  const data = sheet.getDataRange().getValues();
  const h = data[0], ix = c => h.indexOf(c);
  const marked = [], already = [], found = new Set();
  for (let i = 1; i < data.length; i++) {
    const r = data[i], id = String(r[ix('id')]);
    if (!want.has(id)) continue;
    found.add(id);
    const label = String(r[ix('label')] || r[ix('product')]);
    const isNew = r[ix('is_new')] === true || String(r[ix('is_new')]) === 'TRUE';
    const denied = r[ix('denied')] === true || String(r[ix('denied')]) === 'TRUE';
    if (!isNew || denied) { already.push(label + (denied ? '（否認済み）' : '（発注済み）')); continue; }
    const skip = apply(sheet, i + 1, r, ix);
    if (skip) already.push(label + skip); else marked.push(label);
  }
  // 開いているポータルの画面に再読み込みさせる（画面の保存と同じ合図。古い「新着」のまま上書きされないように）
  if (marked.length) {
    try {
      UrlFetchApp.fetch('https://selfcafe-internal-web-system-default-rtdb.firebaseio.com/orders_updated.json', {
        method: 'put', contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify({ ts: Date.now(), by: 'gas-amazon' }) });
    } catch (e) { console.error('orders_updated の合図に失敗:', e.message); }
  }
  return { ok: true, marked, already, missing: Array.from(want).filter(id => !found.has(id)) };
}

// ===== 権限の承認のやり直し（2026-10-15） =====
// Google の承認画面は項目ごとにチェックを外せるため、Gmail だけ承認されていない状態になることがある
// （Gmail を使わない関数の実行では承認画面が出ないので気づきにくい。症状: 下書き作成で「The script does not have permission … gmail.compose」）。
// エディタでこの関数を選んで実行すると、appsscript.json の oauthScopes のうち未承認のものがあれば承認画面を出す。全部承認済みなら何も起きない
function authorizeAll() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  const drafts = GmailApp.getDrafts().length;   // Gmail が使えるかの確認（読むだけ）
  // 毎朝の権限チェック（dailyAuthCheck）のトリガーが無ければ入れる。承認が外れたら LINE WORKS（LW_CHANNEL_ID）に知らせる
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'dailyAuthCheck')) {
    ScriptApp.newTrigger('dailyAuthCheck').timeBased().everyDays(1).atHour(8).create();
    console.log('毎朝8時台の権限チェック（dailyAuthCheck）のトリガーを入れました');
  }
  console.log('すべての権限が承認されています。Gmail の下書き数: ' + drafts);
  return { ok: true, drafts };
}

// 権限の状態（読むだけ）。?action=authStatus でも返す。Web アプリは selfcafe001 として動くので、selfcafe001 の承認の状態になる
function authStatus() {
  const out = { ok: true, status: '', gmail: false };
  try {
    out.status = String(ScriptApp.getAuthorizationInfo(ScriptApp.AuthMode.FULL).getAuthorizationStatus());
  } catch (e) { out.status = 'ERROR: ' + e.message; }
  try { GmailApp.getDrafts(); out.gmail = true; } catch (e) { out.gmailError = e.message; }
  // 下書き作成に使う Gmail の高度なサービス（Gmail API）が使えるか（2026-10-15 追加。承認とは別に API の有効化が要る）
  try { Gmail.Users.getProfile('me'); out.gmailApi = true; } catch (e) { out.gmailApi = false; out.gmailApiError = e.message; }
  out.ok = out.gmail && out.gmailApi && out.status === 'NOT_REQUIRED';
  if (!out.ok) out.fix = 'selfcafe001 だけでログインした Chrome で Apps Script「社内ポータルスクリプト」のエディタを開き、関数 authorizeAll を実行して、承認画面で「すべて選択」にして許可する';
  return out;
}

// 毎朝の権限チェック（authorizeAll が入れるトリガーから）。承認が外れていたら、下書きが作れなくなる前に LINE WORKS へ知らせる
function dailyAuthCheck() {
  const st = authStatus();
  if (st.ok) return st;
  try {
    sendLineWorksNotification('【要対応】社内ポータルスクリプトの権限の承認が外れています\n' +
      '（このままだと月初発注・追加発注の Gmail 下書きが作れません）\n\n' +
      '状態: ' + st.status + (st.gmail ? '' : ' / Gmail が使えません') + '\n' +
      '直し方: ' + st.fix);
  } catch (e) { console.error('dailyAuthCheck の通知に失敗:', e.message); }
  return st;
}

// ===== LINE WORKS で届いた連絡文から発注依頼を作る（2026-10-14） =====
// 店舗グループに来た「ミネラルウォーターとココアが残り少なくなりました」のような連絡を、塩川用Botに転送すると
// Bot が previewOrderText で店舗・商品を読み取り、確認のあと createOrderRequest でパートナーの「依頼」と同じ行を作る
// （is_new=true・locked=true。作った時点で _withAmazonOrderNotify_ の通知が Bot に届く）。数は既定でケース注文のみの品は
// 1ケース、それ以外は1（単位はその品の単位）。Bot の確認画面で直せる。
// 連絡文の言い方と商品名が違うものはここに足す（キー＝ポータルの商品名）
const ORDER_TEXT_ALIASES = {
  '水': ['ミネラルウォーター', 'ウォーター', 'お水', '飲料水'],
  'トイレットペーパー': ['トイペ', 'トイレペーパー'],
  '清掃用アルコール': ['アルコール原液', 'アルコールの原液', 'アルコール詰め替え', 'スキッシュ'],   // 2026-10-15 原店の連絡
  '粘着クリーナー': ['コロコロ', '粘着テープ', 'カーペットクリーナー'],
  '抹茶ラテ': ['抹茶オレ', '抹茶オーレ'],
  // 2026-10-16 「心斎橋　Mカップ残り5本」が「カップ」と「M」に分かれて決められなかった。店ごとに扱うカップは1種類なので、大きさの言い方で決める
  '100RS用カップM（9オンス）GDRV09PO': ['Mカップ', 'カップM', 'Mサイズカップ', 'カップMサイズ', '9オンスカップ'],
  '100RS用カップL（12オンス）SV-350P': ['Lカップ', 'カップL', 'Lサイズカップ', 'カップLサイズ', '12オンスカップ'],
  '55D用カップM（ビビ＆けん）GCCVZ9P0': ['Mカップ', 'カップM', 'Mサイズカップ', 'カップMサイズ'],
  'CS3用カップL（14オンス）SVT-420-2': ['Lカップ', 'カップL', 'Lサイズカップ', 'カップLサイズ', '14オンスカップ'],
  '㋣断熱発泡カップ（9オンス）': ['Mカップ', 'カップM', 'Mサイズカップ', '9オンスカップ'],
  '㋣カップ（12オンス）': ['Lカップ', 'カップL', 'Lサイズカップ', '12オンスカップ'],
  // 2026-10-16 「岐阜北方 ブレンドA 8袋」が「ブレンド」で A・B を決められなかった
  '㋣ミル挽き珈琲　ブレンドA': ['ブレンドA', 'Aブレンド', 'A豆', '豆A'],
  '㋣ミル挽き珈琲　ブレンドB': ['ブレンドB', 'Bブレンド', 'B豆', '豆B'],
};

function _normJa_(s) { return String(s || '').normalize('NFKC').replace(/[\s　]/g, '').toLowerCase(); }

// 店が決まらないときの候補: 店名の2文字のかたまりが文に多く入っている店（2026-10-16。Bot が候補をボタンにする）
function _similarStores_(text, limit) {
  const names = _storeNames_();
  const t = _normJa_(text);
  const norm = id => _normJa_(names[id]).replace(/^セルフカフェ/, '').replace(/店$/, '');
  return Object.keys(names).map(id => {
    const n = norm(id);
    let sc = 0;
    for (let i = 0; i + 1 < n.length; i++) if (t.indexOf(n.slice(i, i + 2)) >= 0) sc++;
    if (n.length === 1 && t.indexOf(n) >= 0) sc = 1;
    return { id, sc };
  }).filter(x => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, limit || 8).map(x => names[x.id]);
}

// 店舗名の一部から店舗を探す。1店に決まれば {id, name}、決まらなければ {candidates:[name…]}
function _matchStoreText_(text) {
  const t = _normJa_(text).replace(/^セルフカフェ/, '').replace(/店$/, '');
  if (!t) return { candidates: [] };
  const names = _storeNames_();
  const ids = Object.keys(names);
  const norm = id => _normJa_(names[id]).replace(/^セルフカフェ/, '').replace(/店$/, '');
  let hit = ids.filter(id => norm(id) === t || id === t);
  if (!hit.length) hit = ids.filter(id => norm(id).includes(t) || t.includes(norm(id)));
  if (hit.length === 1) return { id: hit[0], name: names[hit[0]] };
  return { candidates: hit.length ? hit.map(id => names[id]) : _similarStores_(text) };
}

// 連絡文の本文から店舗を探す（2026-10-15。「依頼 店名」の行が無くても、本文に「野並店」「セルフカフェ新守山店」などがあれば決める）。
// 店舗名（「セルフカフェ」「店」を除いた形）が本文に含まれていれば候補。1文字の店名（栄・原）は「栄店」のように「店」付きのときだけ。
// 「栄」と「栄生」「ナディアパーク栄」のように、ほかの候補の名前に含まれる短い名前は外す。1店に決まったときだけ返す
function _findStoreInText_(body) {
  const text = _normJa_(body);
  if (!text) return { candidates: [] };
  const raw = String(body).normalize('NFKC');
  const names = _storeNames_();
  const norm = id => _normJa_(names[id]).replace(/^セルフカフェ/, '').replace(/店$/, '');
  // 1文字の店名（栄・原）は「栄店」か、前後が空白・句読点のとき（「栄 プリングルズ」。「アルコール原液」の原は読まない。2026-10-16）
  const alone = n => new RegExp('(^|[\\s、,。・:：/])' + n + '(?=[\\s、,。・:：/]|$)').test(raw);
  let hit = Object.keys(names).filter(id => {
    const n = norm(id);
    if (!n) return false;
    return n.length >= 2 ? text.indexOf(n) >= 0 : text.indexOf(n + '店') >= 0 || alone(n);
  });
  hit = hit.filter(a => !hit.some(b => b !== a && norm(b).length > norm(a).length && norm(b).indexOf(norm(a)) >= 0));
  if (hit.length === 1) return { id: hit[0], name: names[hit[0]] };
  if (hit.length) return { candidates: hit.map(id => names[id]) };
  // 店名を丸ごと書いていないとき（2026-10-16、「心斎橋」→ 心斎橋東急ビル、「梅田」→ 梅田センタービル）:
  // 本文の漢字・カタカナ・英数字のかたまり（2文字以上。末尾の「店」は除く）が店名の頭と同じ店、3文字以上なら店名に含まれる店。1店に決まったときだけ
  const runs = (String(body).normalize('NFKC').toLowerCase().match(/[ァ-ヶー]+|[一-龠々]+|[a-z0-9]+/g) || [])   // 空白でも区切る（「盛岡 水」）
    .map(r => r.replace(/店$/, '')).filter(r => r.length >= 2);
  const part = Object.keys(names).filter(id => {
    const n = norm(id);
    return n && runs.some(r => n.indexOf(r) === 0 || (r.length >= 3 && n.indexOf(r) >= 0));
  });
  if (part.length === 1) return { id: part[0], name: names[part[0]] };
  return { candidates: part.length ? part.map(id => names[id]) : _similarStores_(body) };
}

function _orderableProducts_(storeId) {
  const all = _settingJson_('all_products', []);
  const excluded = storeId ? (_settingJson_('store_product_cfg', {}) || {})[storeId] || [] : [];
  return (Array.isArray(all) ? all : []).filter(p => p && p.name && p.name !== 'その他' && excluded.indexOf(p.name) < 0);
}

// 連絡文に出てくる商品を探す。カタカナ・漢字・英数字のかたまりごとに、商品名・表示名・ORDER_TEXT_ALIASES と照合する
// （「ココア」→「プレミアムココア」のように、かたまりが商品名に含まれていれば当たり。1文字のかたまりは商品名と完全一致のみ）。
// 1つのかたまりに2品以上当たり、ぴったり一致が1つに決まらないもの（「カップ」「ココア」を両方扱う店など）は ambiguous に入れる
function _matchProductsText_(storeId, body) {
  const products = _orderableProducts_(storeId);
  const text = _normJa_(body);
  const keysOf = p => [p.name, p.label].concat(ORDER_TEXT_ALIASES[p.name] || []).map(_normJa_).filter(Boolean);
  const found = {}, ambiguous = [], used = [], ends = {};   // ends: 商品名 → 文中で一致した言葉の終わり（すぐ後ろの数を読む）
  // 1) 商品名・表示名・言い方（3文字以上）が文の中にそのまま入っていれば、それで決める（長いものから。2026-10-15）。
  //    「アルコール原液」をかたまりに分けると「アルコール」が清掃用・トイレ用の両方に当たって決められなかったため
  const whole = {};
  products.forEach(p => keysOf(p).forEach(k => { if (k.length >= 3 && text.indexOf(k) >= 0) (whole[k] = whole[k] || []).push(p); }));
  Object.keys(whole).sort((a, b) => b.length - a.length).forEach(k => {
    if (used.some(u => u !== k && u.indexOf(k) >= 0)) return;   // もっと長い一致の一部なら使わない
    let ps = whole[k];
    const names = Array.from(new Set(ps.map(p => p.name)));
    if (names.length > 1) { const ex = ps.filter(p => _normJa_(p.name) === k); if (ex.length) ps = ex; }
    if (Array.from(new Set(ps.map(p => p.name))).length === 1) { found[ps[0].name] = ps[0]; used.push(k); ends[ps[0].name] = text.indexOf(k) + k.length; }
    else ambiguous.push({ word: k, candidates: names.slice(0, 5).map(n => (products.find(p => p.name === n) || {}).label || n) });
  });
  // 2) 残りは、カタカナ・漢字・英数字のかたまりごとに照合する（1 で決めた言葉の一部は飛ばす）
  const runs = Array.from(new Set(text.match(/[ァ-ヶー]+|[一-龠々]+|[a-z0-9]+/g) || [])).filter(run => !used.some(u => u.indexOf(run) >= 0));
  runs.forEach(run => {
    const hits = products.filter(p => {
      const keys = [p.name, p.label].concat(ORDER_TEXT_ALIASES[p.name] || []).map(_normJa_).filter(Boolean);
      return keys.some(k => k === run || (run.length >= 2 && (k.includes(run) || (k.length >= 2 && run.includes(k)))));
    });
    const exact = hits.filter(p => [p.name, p.label].concat(ORDER_TEXT_ALIASES[p.name] || []).map(_normJa_).indexOf(run) >= 0);
    const pick = hits.length === 1 ? hits : exact.length === 1 ? exact : [];
    if (pick.length) {
      found[pick[0].name] = pick[0];
      if (!(pick[0].name in ends)) ends[pick[0].name] = text.indexOf(run) + run.length;
    } else if (hits.length >= 2) {
      ambiguous.push({ word: run, candidates: hits.slice(0, 5).map(p => p.label || p.name) });
    }
  });
  // 品名のすぐ後ろの数（「ブレンドA 8袋」「ココア×3」「カップM 2ケース」）。「残り5本」のように間に言葉があるものは読まない（残りの数）
  const qtys = {};
  Object.keys(ends).forEach(n => {
    const q = text.slice(ends[n]).match(/^[×x*:=＝・\-]*(\d+)(ケース|cs|kg|キロ|箱|袋|個|本|枚|ロール|パック|つ)?/i);
    if (q && Number(q[1]) > 0) qtys[n] = { n: Number(q[1]), unit: (q[2] || '').toLowerCase() };
  });
  return { items: Object.keys(found).map(n => found[n]), ambiguous, qtys };
}

// 連絡文の数を、ポータルの依頼の数と単位（バラ／ケース）にする（2026-10-16）。数が書いていなければ今までどおり 1（ケースのみの品は1ケース）
function _orderItemFromText_(p, q) {
  const cu = Number((String(p.caseUnit || '').match(/\d+/) || [0])[0]) || 0;
  if (!q) return p.caseOnly && cu ? _orderItemOut_(p, 1, 'case') : _orderItemOut_(p, 1, 'piece');
  const n = q.n, u = q.unit;
  if ((u === 'ケース' || u === 'cs') && cu) return _orderItemOut_(p, n, 'case');
  if ((u === 'kg' || u === 'キロ') && cu === 4) return p.caseOnly ? _orderItemOut_(p, n, 'case') : _orderItemOut_(p, n * 4, 'piece');   // 豆 1kg＝4袋＝1ケース
  if (p.caseOnly && cu) return _orderItemOut_(p, u ? Math.max(1, Math.ceil(n / cu)) : n, 'case');   // ケースのみ: 単位なしはケース、袋・本などはケースに切り上げ
  return _orderItemOut_(p, n, 'piece');
}

function _orderItemOut_(p, qty, unitMode) {
  return { product: p.name, label: p.label || p.name, qty: qty, unitMode: unitMode,
    unitText: unitMode === 'case' ? 'ケース' : (p.unit || ''), amazon: !!p.amazon_url };
}

// Bot から: 店舗名（空でもよい）と連絡文を読み取って、登録前の確認用に返す（書き込みはしない）
function previewOrderText(apiKey, storeText, body) {
  const key = PropertiesService.getScriptProperties().getProperty('GBP_PHOTO_BOT_API_KEY');
  if (!key || apiKey !== key) return { error: 'unauthorized' };
  const store = storeText ? _matchStoreText_(storeText) : _findStoreInText_(body);   // 店舗名の行が無ければ本文から探す
  // 店舗が決まらないときも、全商品で照合して「商品の連絡らしいか」（productCount）だけ返す（Bot が店舗を聞き返すかの判断）
  if (!store.id) {
    const m0 = _matchProductsText_(null, body);
    return { ok: true, store: null, storeCandidates: store.candidates || [], productCount: m0.items.length + m0.ambiguous.length };
  }
  const m = _matchProductsText_(store.id, body);
  return { ok: true, store: { id: store.id, name: store.name }, ambiguous: m.ambiguous,
    items: m.items.map(p => _orderItemFromText_(p, m.qtys[p.name])) };
}

// 確認用（読むだけ、2026-10-15）: Bot と同じ読み取りの結果を返す。?action=debugOrderText&storeText=&body=...
function debugOrderText(storeText, body) {
  const store = storeText ? _matchStoreText_(storeText) : _findStoreInText_(body);
  if (!store.id) return { ok: true, store: null, storeCandidates: store.candidates || [] };
  const m = _matchProductsText_(store.id, body);
  return { ok: true, store: store, items: m.items.map(p => { const o = _orderItemFromText_(p, m.qtys[p.name]); return p.name + ' ×' + o.qty + o.unitText; }),
    ambiguous: m.ambiguous, orderable: _orderableProducts_(store.id).length };
}

// ===== 品切れのときの代替品（2026-10-15） =====
// 商品一覧（all_products）の各商品に amazon_alts: [{label, url}] を持てる（1番目から順に代わりに買う）。
// Bot に「清掃用アルコールが品切れ」と送ると、この窓口で商品を読み取り、代替品の一覧を返す（Bot がボタンにして返事する）。
// Claude が Amazon のカートに入れるときも、いつもの商品が品切れならこの順に切り替える
function getProductAlternatives(apiKey, text) {
  const key = PropertiesService.getScriptProperties().getProperty('GBP_PHOTO_BOT_API_KEY');
  if (!key || apiKey !== key) return { error: 'unauthorized' };
  const clean = String(text || '').replace(/(品切れ|品切|在庫切れ|在庫なし|在庫無し|売り切れ|売切れ|欠品|入荷待ち|代替品|代わり)/g, ' ');
  const m = _matchProductsText_(null, clean);
  const items = m.items.map(p => ({
    name: p.name, label: p.label || p.name,
    url: p.amazon_url ? _amazonUrl_(p.amazon_url) : '',
    alts: (Array.isArray(p.amazon_alts) ? p.amazon_alts : []).filter(a => a && a.url).map(a => ({ label: a.label || '', url: _amazonUrl_(a.url) })),
  }));
  return { ok: true, items, ambiguous: m.ambiguous };
}

// Bot から: 確認済みの品で発注依頼を作る。items=[{product, qty, unitMode}]。同じ店で依頼中（新着）の品は作らない
function createOrderRequest(apiKey, storeId, items) {
  const key = PropertiesService.getScriptProperties().getProperty('GBP_PHOTO_BOT_API_KEY');
  if (!key || apiKey !== key) return { error: 'unauthorized' };
  storeId = _normalizeStoreId_(storeId);
  if (!_storeNames_()[storeId]) return { error: '店舗が見つかりません: ' + storeId };
  const byName = {};
  _orderableProducts_(storeId).forEach(p => { byName[p.name] = p; });
  // 同じ店で依頼中（新着・未否認）の品。二重には作らないが、Amazon の品は商品ボタン付きの通知をもう一度送る（2026-10-15、
  // 「すでに依頼中」で飛ばすと Bot に通知が来ず、商品ページを開けなかった）
  const pendingRows = getOrders().filter(r => r.store_id === storeId && r.is_new && !r.denied);
  const pending = new Set(pendingRows.map(r => r.product));
  const resend = [];
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const groupId = Utilities.getUuid();
  const rows = [], created = [], skipped = [];
  (items || []).forEach(it => {
    const p = byName[it.product];
    const qty = Number(it.qty);
    if (!p || !(qty > 0)) { skipped.push((it.product || '?') + '（この店で頼めない品か、数が不正）'); return; }
    if (pending.has(p.name)) {
      skipped.push((p.label || p.name) + '（すでに依頼中）');
      pendingRows.filter(r => r.product === p.name).forEach(r => resend.push(r));
      return;
    }
    const unitMode = it.unitMode === 'case' && p.caseUnit ? 'case' : (p.caseOnly && p.caseUnit ? 'case' : 'piece');
    rows.push({ id: Utilities.getUuid(), store_id: storeId, group_id: groupId, product: p.name, label: p.label || p.name,
      qty: qty, unit: p.unit || '', case_unit: p.caseUnit || '', unit_mode: unitMode, note: 'LINE WORKS の連絡から本部が登録',
      locked: true, is_new: true, request_date: today, created_at: new Date().toISOString(), denied: false });
    created.push((p.label || p.name) + ' ×' + qty + (unitMode === 'case' ? 'ケース' : (p.unit || '')));
  });
  // 依頼中の品の通知（もう一度）。新しく作った行の通知とまとめて1通にする
  const addResend = res => {
    if (!resend.length) return res;
    const again = _withAmazonOrderNotify_({}, storeId, resend)._notify;
    if (!again) return res;
    if (res._notify && res._notify.type === 'amazonOrderNew') {
      res._notify.items = res._notify.items.concat(again.items);
      if (!res._notify.toyo) res._notify.toyo = again.toyo;
    }
    else res._notify = again;
    created.push('依頼中の品の通知をもう一度送ります（' + again.items.map(i => i.label).join('、') + '）');
    return res;
  };
  if (!rows.length) return addResend({ ok: true, created, skipped });
  const res = upsertOrderRows(storeId, rows);   // 新着になった行として _notify（Bot への通知）が付く
  try {
    UrlFetchApp.fetch('https://selfcafe-internal-web-system-default-rtdb.firebaseio.com/orders_updated.json', {
      method: 'put', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ ts: Date.now(), by: 'gas-order-text' }) });
  } catch (e) { console.error('orders_updated の合図に失敗:', e.message); }
  // アペックス（apex・cs3）の品は、その店の支店の都度発注書と Gmail 下書きも作る（2026-10-15。それまでは登録だけで止まっていた）。
  // 結果は Bot の返事に出るよう created の最後に1行足す（Bot 側は created をそのまま並べて表示している）
  const apex = _apexDraftForOrderRows_(storeId, rows);
  if (apex) created.push(apex);
  return addResend(Object.assign(res, { created, skipped, apexDraft: apex || '' }));
}

// 依頼の行（product・qty・unit_mode）のうちアペックスの品で buildAdhocApexOrder を呼び、Bot に出す1行を返す（無ければ null）
function _apexDraftForOrderRows_(storeId, rows) {
  try {
    const meta = _productMeta_();
    const apexRows = rows.filter(r => APEX_ORDER_VENDORS.indexOf((meta[r.product] || {}).vendor || '') >= 0);
    if (!apexRows.length) return null;
    const branches = _settingJson_('reorder_branches', {});
    const bk = Object.keys(branches).find(k => branches[k].stores && Object.prototype.hasOwnProperty.call(branches[k].stores, storeId));
    if (!bk) return '【アペックス】この店は支店の発注書に登録されていないため、発注メールは作っていません';
    const spec = storeId + ':' + apexRows.map(r => (meta[r.product].code || r.product) + '=' + r.qty + (r.unit_mode === 'case' ? 'ケース' : '')).join(',');
    const out = buildAdhocApexOrder(bk, spec, false, { source: 'アペックス 追加発注（Bot）', rowsBySid: { [storeId]: apexRows } });
    if (!out || !out.ok) return '【アペックス】発注メールの下書きを作れませんでした（' + ((out && (out.error + ' ' + (out.details || []).join(' '))) || '不明') + '）。PC から作り直してください';
    return '【アペックス】' + out.branch + '支店の発注メールの下書きを作りました（' + out.lines.map(l => l.split('　').slice(1, 3).join(' ')).join('・') +
      '、税抜' + Number(out.total).toLocaleString() + '円）。Gmail の下書きを確認して送ってください' + (out.warnings.length ? '。注意: ' + out.warnings.join(' / ') : '');
  } catch (e) {
    console.error('_apexDraftForOrderRows_ error:', e.message);
    return '【アペックス】発注メールの下書きを作れませんでした（' + e.message + '）。PC から作り直してください';
  }
}

// 動作確認用（エディタから実行）: 今の新着の Amazon の依頼を、店舗ごとに Bot へ送る（塩川さんに実際に届く）
function testAmazonOrderToBot() {
  const urls = _amazonUrlMap_();
  const byStore = {};
  getOrders().forEach(r => {
    if (!r.is_new || r.denied || !urls[r.product]) return;
    (byStore[r.store_id] = byStore[r.store_id] || []).push(r);
  });
  Object.keys(byStore).forEach(sid => {
    const n = _withAmazonOrderNotify_({}, sid, byStore[sid])._notify;
    if (n) sendAmazonOrderToBot_(n.storeId, n.items);
  });
  return { ok: true, stores: Object.keys(byStore).length };
}

function buildAmazonList(periodLabel) {
  const targetsAll = _getReorderTargets_();
  const meta = _productMeta_();
  const urls = _amazonUrlMap_();
  const names = _storeNames_();
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const data = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const items = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    if (_invMonthLabelStr(r[idx.period_label], sheetId) !== String(periodLabel)) continue;
    const sid = String(r[idx.store_id]);
    const info = meta[r[idx.product]] || {};
    if (AMAZON_LIST_VENDORS.indexOf(info.vendor || '') < 0) continue;
    if (/アイス/.test(String(r[idx.product]))) continue; // アイスは今後扱わない(基準値なし)
    const targets = targetsAll[sid] || {};
    const code = String(r[idx.code]);
    if (!(code in targets)) continue;
    const endStock = r[idx.end_stock];
    if (endStock === '' || endStock === null) continue;
    const qty = _reorderQtyPieces_(Number(targets[code]), Number(endStock), info.casePieces, info.stockCapCases);
    if (qty <= 0) continue;
    items.push({ sid, store: names[sid] || sid, product: String(r[idx.product]), qty,
      packs: info.casePieces ? Math.round(qty / info.casePieces) : qty, url: urls[r[idx.product]] || '' });
  }
  items.sort((a, b) => (a.store > b.store ? 1 : a.store < b.store ? -1 : 0) || (a.product > b.product ? 1 : -1));

  const ss = SpreadsheetApp.openById(sheetId);
  const title = `Amazon発注 ${_periodLabelJa_(periodLabel)}分`;
  let sh = ss.getSheetByName(title);
  const done = {};
  if (sh && sh.getLastRow() > 2) {
    sh.getRange(3, 1, sh.getLastRow() - 2, 6).getValues().forEach(v => { if (v[5] === true) done[v[0] + '|' + v[1]] = true; });
  }
  if (!sh) sh = ss.insertSheet(title);
  sh.clear();
  sh.getRange(1, 1).setValue(`${title}（棚卸が出るたびに自動で作り直します。注文したら「注文済み」にチェック）`).setFontWeight('bold');
  const head = ['店舗', '商品', '発注数(個)', 'Amazonで注文する数', '商品ページ', '注文済み'];
  sh.getRange(2, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#d9ead3');
  if (items.length) {
    const rows = items.map(it => [it.store, it.product, it.qty, it.packs,
      it.url ? `=HYPERLINK("${_amazonUrl_(it.url)}","Amazonで開く")` : '（URL未登録）', !!done[it.store + '|' + it.product]]);
    sh.getRange(3, 1, rows.length, head.length).setValues(rows);
    sh.getRange(3, 6, rows.length, 1).insertCheckboxes();
    rows.forEach((row, k) => { if (row[5]) sh.getRange(3 + k, 6).check(); });
  } else {
    sh.getRange(3, 1).setValue('Amazonで注文する品はありません（基準値のある水・お菓子で、発注数が0より大きいものが無い）');
  }
  sh.setFrozenRows(2);
  sh.autoResizeColumns(1, head.length);
  return { ok: true, sheet: title, items: items.length, stores: Object.keys(items.reduce((m, it) => (m[it.sid] = 1, m), {})).length };
}

// 棚卸完了(index.htmlの_submitInventoryInner)からbuildStoreInventorySheetと同じタイミングで呼ばれる(2026-08-23〜)。
// 基準値(reorder_targets)が無い店舗、送付先(支店・APEX_REORDER_RECIPIENTS)が無い店舗では何もしない。
// トーヨー(JCC)の店舗は buildToyoReorder（Bカート用の発注メモ下書き、2026-10-10〜）
function processMonthlyReorder(storeId, periodLabel) {
  // 水・お菓子の Amazon の買い物リストも同じタイミングで作り直す(失敗しても発注書づくりは止めない)
  try { buildAmazonList(periodLabel); } catch (e) { console.error('buildAmazonList error:', e.message); }
  const branches = _settingJson_('reorder_branches', {});
  const branchKey = Object.keys(branches).find(k => branches[k].stores && Object.prototype.hasOwnProperty.call(branches[k].stores, storeId));
  if (branchKey) return buildBranchReorder(branchKey, periodLabel, false);
  if (_storeIsToyo_(storeId)) return buildToyoReorder(storeId, periodLabel, false);

  const r = _storeReorderItems_(storeId, periodLabel);
  if (r.noTargets) return { ok: true, skipped: 'no_targets_configured' };
  const recipient = APEX_REORDER_RECIPIENTS[storeId];
  if (!recipient) return { ok: true, skipped: 'no_recipient_configured' };
  const items = r.items;

  const storeName = _storeNames_()[storeId] || storeId;
  const periodJa = _periodLabelJa_(periodLabel);
  const fileBaseName = `${storeName}_発注書_${periodLabel}`;
  // 棚卸の再提出(訂正)のたびに下書きが増えないよう、同じ店舗×月の件名で重複を防ぐ(2026-09-29)。
  // 送信済みなら新しい下書きは作らない(二重発注防止。訂正が必要なら人が先方へ連絡する)。
  // 未送信の下書きがあれば、下で最新の内容に置き換える(訂正後の数量が反映されるように)。
  const subject = `${storeName}　${periodJa}分　発注書`;
  const existingDrafts = GmailApp.getDrafts().filter(d => d.getMessage().getSubject() === subject);
  if (!items.length) {
    // 訂正の結果発注不要になった場合、古い数量のままの下書きが残って送られないよう消しておく
    existingDrafts.forEach(d => d.deleteDraft());
    return { ok: true, skipped: 'no_reorder_needed', draftsDeleted: existingDrafts.length };
  }
  // 日本語の件名はGmail検索の分かち書きで漏れうるため、宛先で絞ってから件名を完全一致で見る
  const alreadySent = GmailApp.search(`in:sent to:${recipient.to} newer_than:180d`, 0, 100).some(thread =>
    thread.getMessages().some(msg => msg.getSubject() === subject));
  if (alreadySent) return { ok: true, items: items.length, skipped: 'already_sent' };

  const doc = DocumentApp.create(fileBaseName + '_作業用');
  const body = doc.getBody();
  body.appendParagraph(`${storeName}　発注書（${periodJa}分棚卸に基づく）`).setHeading(DocumentApp.ParagraphHeading.HEADING2);
  const tableRows = [['商品コード', '商品名', '発注数']].concat(items.map(it => [it.code, it.product, _reorderQtyText_(it)]));
  const table = body.appendTable(tableRows);
  table.getRow(0).editAsText().setBold(true);
  doc.saveAndClose();

  const docFile = DriveApp.getFileById(doc.getId());
  const pdfBlob = docFile.getAs('application/pdf').setName(fileBaseName + '.pdf');
  docFile.setTrashed(true);

  const draftBody = `いつもお世話になっております。\n${storeName}の${periodJa}分棚卸に基づく発注書を添付いたします。\nご確認のほど、よろしくお願いいたします。`;
  existingDrafts.forEach(d => d.deleteDraft());   // 作り直すときは古い下書きを消してから（差出人を selfcafe001@gmail.com にするため）
  _createApexDraft_(recipient.to, recipient.cc, subject, draftBody, [pdfBlob]);
  return { ok: true, items: items.length, draftUpdated: existingDrafts.length > 0, draftCreated: !existingDrafts.length };
}

// 支店まとめの発注書と下書きを作り直す。dryRun=true は計算結果を返すだけ(ファイル・下書きは作らない)。
// ?action=previewBranchReorder&branch=...&periodLabel=... / ?action=buildBranchReorder&branch=...&periodLabel=... でも呼べる
function buildBranchReorder(branchKey, periodLabel, dryRun) {
  const b = _settingJson_('reorder_branches', {})[branchKey];
  if (!b) return { error: 'unknown_branch: ' + branchKey };
  const mail = _settingJson_('reorder_mail', {});
  const codeMap = _settingJson_('reorder_code_map', {});
  const names = _storeNames_();
  const perStore = {};
  const missing = [];
  Object.keys(b.stores || {}).forEach(sid => {
    const r = _storeReorderItems_(sid, periodLabel);
    if (!r.submitted) { missing.push(names[sid] || sid); return; }
    if (r.items.length) perStore[sid] = r.items;
  });
  const periodJa = _periodLabelJa_(periodLabel);
  const subject = `${mail.subject || '発注依頼'}（${b.label}支店 ${periodJa}分）`;
  const summary = { branch: b.label, subject, ordered: Object.keys(perStore).map(s => names[s] || s), notSubmitted: missing };
  if (dryRun) {
    const detail = {};
    Object.keys(perStore).forEach(s => {
      detail[names[s] || s] = perStore[s].map(it => ({ code: codeMap[it.code] || it.code, product: it.product, qty: it.qty, bumped: !!it.bumped }));
    });
    return Object.assign({ ok: true, dryRun: true, detail }, summary);
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(60000); // 同じ支店の店舗が同時に棚卸を出しても、下書き・写しが重複しないように
  try {
    const existingDrafts = GmailApp.getDrafts().filter(d => d.getMessage().getSubject() === subject);
    if (!Object.keys(perStore).length) {
      existingDrafts.forEach(d => d.deleteDraft());
      return Object.assign({ ok: true, skipped: 'no_reorder_needed' }, summary);
    }
    const src = SpreadsheetApp.openById(b.sheet);
    const to = String(src.getSheets()[0].getRange('C1').getDisplayValue() || '').trim() || b.to; // 宛先は発注書の記載が正
    const alreadySent = GmailApp.search(`in:sent to:${to} newer_than:180d`, 0, 100).some(thread =>
      thread.getMessages().some(msg => msg.getSubject() === subject));
    if (alreadySent) return Object.assign({ ok: true, skipped: 'already_sent' }, summary);

    const folder = mail.folder ? DriveApp.getFolderById(mail.folder) : DriveApp.getRootFolder();
    const title = `${b.label} 注文表 ${periodJa}分（ポータル自動作成）`;
    const old = folder.getFilesByName(title);
    while (old.hasNext()) old.next().setTrashed(true); // 作り直すたびに古い写しは消す
    const copy = DriveApp.getFileById(b.sheet).makeCopy(title, folder);
    const ss = SpreadsheetApp.openById(copy.getId());
    const sh = ss.getSheets()[0];
    const values = sh.getDataRange().getDisplayValues();
    const HEADER_ROW = 5; // 発注書の見出し行（店舗名が並ぶ行）
    const header = values[HEADER_ROW - 1].map(h => String(h).replace(/\n/g, ''));
    const codeRow = {};
    for (let r = HEADER_ROW; r < values.length; r++) {
      const c = String(values[r][0]).trim();
      if (c && c !== '商品コード') codeRow[c] = r + 1;
    }
    // 元の発注書に前回分の数字が残っていることがあるので、店舗の列（合計列は式なので除く）を先に空にする
    const clear = [];
    header.forEach((h, ci) => {
      if (ci < 5 || !h || h === '合計') return;
      Object.values(codeRow).forEach(r => { if (String(values[r - 1][ci] || '').trim()) clear.push(sh.getRange(r, ci + 1).getA1Notation()); });
    });
    if (clear.length) sh.getRangeList(clear).clearContent();
    const warnings = [];
    Object.keys(perStore).forEach(sid => {
      const col = String(b.stores[sid] || '').replace(/\n/g, '');
      const ci = header.indexOf(col);
      if (ci < 0) { warnings.push(`発注書に店舗の列が無い: ${col}`); return; }
      perStore[sid].forEach(it => {
        const code = codeMap[it.code] || it.code;
        const r = codeRow[code];
        if (!r) { warnings.push(`発注書に商品が無い: ${names[sid] || sid} ${it.product}（${code}）`); return; }
        sh.getRange(r, ci + 1).setValue(it.qty);
      });
    });
    if (String(values[1][6]).trim() === '注文日') { // 注文日（G2 の右: H2=年、I2=月日）
      const now = new Date();
      sh.getRange('H2').setValue(`${now.getFullYear()}年`);
      sh.getRange('I2').setValue(`'${now.getMonth() + 1}/${now.getDate()}`);
    }
    SpreadsheetApp.flush();
    const pdf = _apexOrderPdf_(ss, sh, b.label, folder);   // PDF にして 4.塩川/アペックス発注書 に保存（2026-10-15〜）
    const draftBody = mail.body || `${b.label}支店 ご担当者様\n\n発注書を添付いたします。ご確認のほどよろしくお願いいたします。`;
    existingDrafts.forEach(d => d.deleteDraft());   // 作り直すときは古い下書きを消してから（差出人を selfcafe001@gmail.com にするため更新ではなく作り直す）
    _createApexDraft_(to, b.cc || mail.cc, subject, draftBody, [pdf.blob]);
    // 発注タブに「発注済み」（検品待ち）で入れる。棚卸のたびに作り直すので、行 id を支店×月×店×商品で固定し、
    // 今回の発注に無くなった行（まだ検品されていないもの）は消す
    const groupId = 'monthly_' + branchKey + '_' + periodLabel;
    const meta2 = _productMeta_();
    const keep = new Set();
    Object.keys(perStore).forEach(sid => {
      const items = perStore[sid].map(it => {
        const m = meta2[it.product] || {};
        const id = groupId + '_' + sid + '_' + it.code;
        keep.add(id);
        return { id, product: it.product, label: it.product, qty: it.qty, unit: (_settingJson_('all_products', []).find(p => p.name === it.product) || {}).unit || '',
          unitPrice: m.price || 0, portalCode: String(it.code), sheetCode: String(codeMap[it.code] || it.code), vendor: m.vendor || '' };
      });
      try { _registerOrderedRows_(sid, items, 'アペックス 月初発注', pdf.name, { groupId }); } catch (e) { warnings.push('発注タブへの登録に失敗: ' + (names[sid] || sid) + ' ' + e.message); }
    });
    const stale = getOrders().filter(r => r.group_id === groupId && !keep.has(r.id)).map(r => r.id);
    if (stale.length) { try { deleteOrderRows(stale); } catch (e) { warnings.push('古い行の削除に失敗: ' + e.message); } }
    return Object.assign({ ok: true, draft: existingDrafts.length ? 'updated' : 'created', to, sheetUrl: ss.getUrl(), warnings }, summary);
  } finally {
    lock.releaseLock();
  }
}

// ===== アペックス宛ての下書きは selfcafe001@gmail.com から（2026-10-15 塩川さん） =====
// selfcafe001 の Gmail は既定の差出人が selfcafe@wood-designpark.jp（送信元アドレスの設定）なので、GmailApp.createDraft だと
// そちらになる。Gmail の REST API で From を selfcafe001@gmail.com にした下書きを作る（権限は mail.google.com のまま）。
// CC が差出人と同じなら付けない
const APEX_SENDER = 'selfcafe001@gmail.com';
const APEX_SENDER_NAME = 'セルフカフェ';

function _mimeWord_(s) { return '=?UTF-8?B?' + Utilities.base64Encode(Utilities.newBlob(String(s)).getBytes()) + '?='; }
function _b64Lines_(bytes) { return Utilities.base64Encode(bytes).replace(/.{76}/g, '$&\r\n'); }

function _createApexDraft_(to, cc, subject, body, attachments) {
  const ccList = String(cc || '').split(',').map(x => x.trim()).filter(x => x && x.toLowerCase() !== APEX_SENDER);
  const boundary = 'b' + Utilities.getUuid().replace(/-/g, '');
  const head = ['From: ' + _mimeWord_(APEX_SENDER_NAME) + ' <' + APEX_SENDER + '>', 'To: ' + to]
    .concat(ccList.length ? ['Cc: ' + ccList.join(', ')] : [])
    .concat(['Subject: ' + _mimeWord_(subject), 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="' + boundary + '"', '']);
  const parts = ['--' + boundary, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    _b64Lines_(Utilities.newBlob(String(body)).getBytes())];
  (attachments || []).forEach(blob => {
    const name = blob.getName();
    parts.push('--' + boundary, 'Content-Type: ' + (blob.getContentType() || 'application/octet-stream') + '; name="' + _mimeWord_(name) + '"',
      'Content-Disposition: attachment; filename="' + _mimeWord_(name) + '"; filename*=UTF-8\'\'' + encodeURIComponent(name),
      'Content-Transfer-Encoding: base64', '', _b64Lines_(blob.getBytes()));
  });
  parts.push('--' + boundary + '--', '');
  const raw = Utilities.base64EncodeWebSafe(Utilities.newBlob(head.concat(parts).join('\r\n')).getBytes());
  // Gmail の高度なサービス（appsscript.json の enabledAdvancedServices）で作る。UrlFetch で REST を直接呼ぶと、
  // スクリプトの GCP プロジェクトで Gmail API を有効にしていないため 403 になる（2026-10-15、野並店の Bot 経由で発覚）
  const draft = Gmail.Users.Drafts.create({ message: { raw: raw } }, 'me');
  return draft.id;
}

// ===== アペックスの発注書を PDF にして保存する（2026-10-15） =====
// 塩川さんの方針: アペックスへの発注メールは PDF を添付する（スマホでメールを見て確認できるように）。送った発注書は保存しておく。
// 写しのスプレッドシートで、数量の入っていない店の列・商品の行を隠してから PDF に書き出す（値は消さない）。
// 上の見出し部分（宛先・年度・注文日）に値がある列は、店の列でも隠さない（注文日が店の列と重なっている発注書がある）。
// 保存先は reorder_mail.folder（4.塩川）の中の「アペックス発注書」フォルダ。名前は「発注日_店名_アペックス発注書（支店）.pdf」。
// PC の selfcafe-automation/scripts/order_pdf.py と同じ動き
function _apexPdfFolder_(parent) {
  const it = parent.getFoldersByName('アペックス発注書');
  return it.hasNext() ? it.next() : parent.createFolder('アペックス発注書');
}

function _apexOrderPdf_(ss, sh, label, parentFolder) {
  const HR = 5;
  const values = sh.getDataRange().getDisplayValues();
  const header = values[HR - 1].map(h => String(h).replace(/\n/g, ''));
  const storeCols = header.map((h, i) => i).filter(i => i >= 5 && header[i] && header[i] !== '合計');
  const filled = (r, i) => i < r.length && ['', '0'].indexOf(String(r[i]).trim()) < 0;
  const isSub = r => String(r[0] || '').trim() === '商品コード';
  const isItem = r => String(r[0] || '').trim() && !isSub(r);
  const body = [];
  for (let n = HR; n < values.length; n++) body.push(n);
  const usedCols = storeCols.filter(i => body.some(n => isItem(values[n]) && filled(values[n], i)));
  const show = new Set(body.filter(n => isItem(values[n]) && usedCols.some(i => filled(values[n], i))));
  const subs = body.filter(n => isSub(values[n]));
  subs.forEach((n, k) => {
    const end = k + 1 < subs.length ? subs[k + 1] : values.length;
    for (let m = n + 1; m < end; m++) if (show.has(m)) { show.add(n); break; }
  });
  const top = i => values.slice(0, HR - 1).some(r => i < r.length && String(r[i]).trim());
  body.forEach(n => { if (!show.has(n)) sh.hideRows(n + 1); });
  storeCols.forEach(i => { if (usedCols.indexOf(i) < 0 && !top(i)) sh.hideColumns(i + 1); });
  SpreadsheetApp.flush();
  const url = `https://docs.google.com/spreadsheets/d/${ss.getId()}/export?format=pdf&gid=${sh.getSheetId()}&size=A4&portrait=false` +
    '&fitw=true&gridlines=false&printtitle=false&sheetnames=false&pagenum=UNDEFINED&fzr=false';
  const blob = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }).getBlob();
  const d = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const stores = usedCols.map(i => header[i]).join('・') || label;
  const folder = _apexPdfFolder_(parentFolder);
  const base = `${d}_${stores}_アペックス発注書（${label}）`;
  let name = base + '.pdf';
  for (let k = 2; folder.getFilesByName(name).hasNext(); k++) name = `${base}(${k}).pdf`;
  blob.setName(name).setContentType('application/pdf');
  const file = folder.createFile(blob);
  return { blob: file.getBlob().setName(name), name, url: file.getUrl() };
}

// ===== 発注を発注タブ（orders）に「発注済み」で入れ、明細を order_lines に残す（2026-10-15） =====
// 塩川さんの方針: 発注の記録は現場の「検品済み」で確定させる。そのため、アペックスの発注を作ったら、その店の発注タブに
// 発注日入りの行（＝現場から見て「検品待ち」）を入れる。現場が検品済みを押すと、いつもの流れで delivery_history と
// 当月納品（自動）に入る。数量は袋・本・個（unit_mode=piece）。アペックスの発注書のケース入数で換算済みの数を入れる
// （ポータルの商品マスタのケース数は発注書と違うことがあるため、ケースのまま入れない）。
// order_lines は追記専用の明細（仕入先・単価・金額・発注書PDFの名前）。原価・発注履歴の元にする。
// 同じ行 id が複数回書かれることがある（月初の支店まとめは棚卸のたびに作り直す）ので、読むときは id ごとに最後の行を使う
const SHEET_ORDER_LINES = 'order_lines';
const ORDER_LINE_COLS = ['id', 'store_id', 'order_date', 'vendor', 'source', 'product', 'portal_code', 'sheet_code',
  'qty', 'unit', 'unit_price', 'amount', 'document', 'created_at'];

function _logOrderLines_(storeId, lines) {
  if (!lines.length) return;
  const sheet = getSheet(SHEET_ORDER_LINES);
  ensureHeaders(sheet, ORDER_LINE_COLS);
  const values = lines.map(l => ORDER_LINE_COLS.map(c => c === 'store_id' ? storeId : (l[c] === undefined || l[c] === null ? '' : l[c])));
  const start = sheet.getLastRow() + 1;
  sheet.getRange(start, ORDER_LINE_COLS.indexOf('order_date') + 1, values.length, 1).setNumberFormat('@');
  sheet.getRange(start, 1, values.length, ORDER_LINE_COLS.length).setValues(values);
}

// アペックスの発注書の商品コード → ポータルの商品（reorder_code_map の逆引き → all_products）
function _portalProductForSheetCode_(sheetCode) {
  const codeMap = _settingJson_('reorder_code_map', {});
  const portalCode = Object.keys(codeMap).find(k => String(codeMap[k]) === String(sheetCode)) || String(sheetCode);
  return (_settingJson_('all_products', []) || []).find(p => String(p.code) === portalCode) || null;
}

function _pingOrdersUpdated_(by) {
  try {
    UrlFetchApp.fetch('https://selfcafe-internal-web-system-default-rtdb.firebaseio.com/orders_updated.json', {
      method: 'put', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ ts: Date.now(), by: by }) });
  } catch (e) { console.error('orders_updated の合図に失敗:', e.message); }
}

// items: [{product, label, qty（袋・本・個）, unit, unitPrice, portalCode, sheetCode, vendor, id?}]
// opts.groupId: まとめる単位（月初の支店まとめは支店×月で固定にして、作り直しで行が増えないようにする）
// opts.rows: すでにある依頼の行（Bot から登録した行）。渡したときは新しい行を作らず、その行を発注済みにする
function _registerOrderedRows_(storeId, items, source, documentName, opts) {
  opts = opts || {};
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const groupId = opts.groupId || Utilities.getUuid();
  const tag = source + (documentName ? '（' + documentName + '）' : '');
  const now = new Date().toISOString();
  const rows = [];
  const lines = [];
  items.forEach(it => {
    if (!it.product || !(Number(it.qty) > 0)) return;
    const base = (opts.rows || []).find(r => r.product === it.product);
    const row = Object.assign({}, base || {}, {
      id: (base && base.id) || it.id || Utilities.getUuid(), store_id: storeId, group_id: (base && base.group_id) || groupId,
      product: it.product, label: it.label || it.product, qty: Number(it.qty), actual_qty: '', unit: it.unit || '',
      case_unit: '', unit_mode: 'piece', note: base && base.note ? base.note + '／' + tag : tag, locked: true, is_new: false,
      request_date: (base && base.request_date) || today, order_date: today, delivery_date: '', created_at: (base && base.created_at) || now,
      denied: false, image_url: (base && base.image_url) || '', actual_unit_mode: '' });
    rows.push(row);
    lines.push({ id: row.id, order_date: today, vendor: it.vendor || '', source: source, product: it.product, portal_code: it.portalCode || '',
      sheet_code: it.sheetCode || '', qty: Number(it.qty), unit: it.unit || '', unit_price: Number(it.unitPrice) || 0,
      amount: Math.round(Number(it.qty) * (Number(it.unitPrice) || 0)), document: documentName || '', created_at: now });
  });
  if (!rows.length) return { rows: 0 };
  upsertOrderRows(storeId, rows);   // is_new=false なので Amazon の通知は出ない
  _logOrderLines_(storeId, lines);
  _pingOrdersUpdated_('gas-apex-order');
  return { rows: rows.length, ids: rows.map(r => r.id) };
}

// 都度発注・PC から: 発注書の明細（sheetCode・qty・price）をポータルの商品にして登録する
function _registerApexSheetItems_(storeId, sheetItems, source, documentName, opts) {
  const items = [], unknown = [];
  sheetItems.forEach(x => {
    if (x.missing) return;
    const p = _portalProductForSheetCode_(x.code);
    if (!p) { unknown.push((x.name || '') + '（' + x.code + '）'); return; }
    items.push({ product: p.name, label: p.label || p.name, qty: x.qty, unit: p.unit || x.unit || '', unitPrice: x.price,
      portalCode: String(p.code), sheetCode: String(x.code), vendor: p.vendor || '' });
  });
  const res = _registerOrderedRows_(storeId, items, source, documentName, opts);
  if (unknown.length) res.unknown = unknown;
  return res;
}

// PC（selfcafe-automation の order_adhoc.py）から: {storeId, items:[{code, qty, price, name}], source, document}
function registerApexOrder(storeId, items, source, documentName) {
  storeId = _normalizeStoreId_(storeId);
  if (!_storeNames_()[storeId]) return { error: '店舗が見つかりません: ' + storeId };
  return Object.assign({ ok: true }, _registerApexSheetItems_(storeId, items || [], source || 'アペックス 追加発注（PC）', documentName || ''));
}

// ===== アペックスの都度発注（追加発注、2026-10-13） =====
// 月初以外に現場から「○○店に抹茶1ケース」と頼まれたときの発注書と Gmail 下書き。PC の selfcafe-automation/scripts/order_adhoc.py と同じ動き。
//   ?action=buildAdhocApexOrder&branch=名古屋北&items=ささしまライブ店:抹茶ラテ=18,カップ蓋=20,カップM=25;名駅西口店:抹茶ラテ=18&dryRun=1
//   branch … reorder_branches のキー（tokai_名古屋北）か label（名古屋北）
//   items  … 店舗:商品=数,商品=数;店舗:… 店舗はポータルの店舗ID か表示名（「店」の有無は問わない）、
//            商品はポータルの商品名（抹茶ラテ・カップM など）か商品コード。数量は袋・本・個
//   dryRun=1 … 計算と確認だけ（発注書も下書きも作らない）
// 発注書の写しは reorder_mail.folder に「{支店} 注文表 {年}年{月}月分（追加 M/D）」で作る（同じ日に2回目以降は (2) を付ける）。
// 宛先は発注書の C1。件名は reorder_mail.subject ＋「（支店 追加 M/D）」。送信はしない（人が下書きを確認して送る）。
// アペックスの最低条件「店舗ごとにどれか1品は1ケース以上」は満たさない店を warnings に出す（止めない）。
function _adhocResolveStore_(key, stores, names) {
  const norm = x => String(x || '').replace(/[\s　]/g, '').replace(/店$/, '');
  if (stores[key]) return key;
  const k = norm(key);
  return Object.keys(stores).find(sid => norm(names[sid]) === k || norm(sid) === k) || null;
}

// 現場向けの呼び名 → ポータルの商品名（部分一致で決まらないものだけ）
const ADHOC_PRODUCT_ALIASES = { 'ココア': 'プレミアムココア', '紅茶': '紅茶(粉末)', 'クリーム': 'クリーミー', 'ウーロン茶': '烏龍茶',
  'コーラシロップ': 'コカ・コーラ', 'ぶどうシロップ': 'まろやかブドウ', 'リンゴパウダー': 'リンゴ（粉末）', 'フィルター': 'ペーパーフィルター' };

// 商品の呼び名 → ポータルの商品コード。アペックス発注書に載る仕入先（apex → cs3 の順）だけを見る（トーヨーの同名品を拾わない）。
// 完全一致 → 別名表 → 部分一致（候補が1つに絞れたとき）
function _adhocProductCode_(name, products) {
  const norm = x => String(x || '').replace(/[\s　]/g, '');
  const want = norm(ADHOC_PRODUCT_ALIASES[norm(name)] || name);
  for (const vendor of APEX_ORDER_VENDORS) {
    const list = products.filter(p => (p.vendor || '') === vendor && p.name);
    const exact = list.find(p => norm(p.name) === want || norm(p.label) === want);
    if (exact) return String(exact.code);
    const part = list.filter(p => norm(p.name).indexOf(want) >= 0);
    if (part.length === 1) return String(part[0].code);
  }
  return null;
}

function _adhocParseItems_(spec, stores, names, products, codeMap) {
  const out = {}, errors = [];
  String(spec || '').split(';').map(x => x.trim()).filter(Boolean).forEach(part => {
    const i = part.indexOf(':');
    if (i < 0) { errors.push('店舗と商品の区切り「:」が無い: ' + part); return; }
    const sid = _adhocResolveStore_(part.slice(0, i).trim(), stores, names);
    if (!sid) { errors.push('この支店に無い店舗: ' + part.slice(0, i).trim()); return; }
    part.slice(i + 1).split(',').map(x => x.trim()).filter(Boolean).forEach(kv => {
      const j = kv.lastIndexOf('=');
      if (j < 0) { errors.push('数量が無い: ' + kv); return; }
      const name = kv.slice(0, j).trim();
      const qm = kv.slice(j + 1).normalize('NFKC').trim().match(/^(\d+(?:\.\d+)?)\s*(ケース|cs|case)?$/i);
      const qty = qm ? Number(qm[1]) : NaN;
      if (!(qty > 0)) { errors.push('数量が不正: ' + kv); return; }
      const portalCode = _adhocProductCode_(name, products) || name; // 見つからなければコードが直接書かれたものとみなす
      const code = codeMap[portalCode] || portalCode;
      out[sid] = out[sid] || [];
      out[sid].push({ name, code, qty, cases: !!qm[2] });
    });
  });
  return { items: out, errors };
}

function buildAdhocApexOrder(branchKey, spec, dryRun, opts) {
  const branches = _settingJson_('reorder_branches', {});
  const key = branches[branchKey] ? branchKey : Object.keys(branches).find(k => branches[k].label === branchKey);
  const b = branches[key];
  if (!b) return { error: 'unknown_branch: ' + branchKey, branches: Object.keys(branches) };
  const mail = _settingJson_('reorder_mail', {});
  const codeMap = _settingJson_('reorder_code_map', {});
  const names = _storeNames_();
  const products = _settingJson_('all_products', []);
  const parsed = _adhocParseItems_(spec, b.stores || {}, names, products, codeMap);
  if (parsed.errors.length) return { error: 'bad_items', details: parsed.errors, stores: Object.keys(b.stores || {}).map(s => names[s] || s) };
  if (!Object.keys(parsed.items).length) return { error: 'no_items' };

  // 発注書の行（商品コード→行、ケース入数、単価、商品名）を元の発注書から読む（写しを作る前に確認できるように）
  const src = SpreadsheetApp.openById(b.sheet).getSheets()[0];
  const values = src.getDataRange().getDisplayValues();
  const HEADER_ROW = 5;
  const header = values[HEADER_ROW - 1].map(h => String(h).replace(/\n/g, ''));
  const rowInfo = {};
  for (let r = HEADER_ROW; r < values.length; r++) {
    const c = String(values[r][0]).trim();
    if (c && c !== '商品コード') rowInfo[c] = { row: r + 1, name: String(values[r][1]).trim(), casePieces: Number(String(values[r][2]).replace(/,/g, '')) || 0, unit: String(values[r][3]).trim(), price: Number(String(values[r][4]).replace(/,/g, '')) || 0 };
  }
  const warnings = [], lines = [], detail = {}, regs = {};
  let total = 0;
  Object.keys(parsed.items).forEach(sid => {
    const col = String(b.stores[sid] || '').replace(/\n/g, '');
    const ci = header.indexOf(col);
    if (ci < 0) { warnings.push(`発注書に店舗の列が無い: ${col}`); return; }
    let hasCase = false;
    detail[names[sid] || sid] = regs[sid] = parsed.items[sid].map(it => {
      const info = rowInfo[it.code];
      if (!info) { warnings.push(`発注書に商品が無い: ${names[sid] || sid} ${it.name}（${it.code}）`); return { name: it.name, code: it.code, qty: it.qty, missing: true }; }
      if (it.cases) {   // 「1ケース」はアペックスの発注書のケース入数で換算（ポータルの商品マスタのケース数とは違うことがある）
        if (!info.casePieces) warnings.push(`${names[sid] || sid} ${info.name}: 発注書にケース入数が無いので ${it.qty} として書きます`);
        it.qty = it.qty * (info.casePieces || 1);
      }
      const amount = it.qty * info.price;
      total += amount;
      if (info.casePieces && it.qty >= info.casePieces) hasCase = true;
      lines.push(`${names[sid] || sid}　${info.name}　${it.qty}${info.unit}${info.casePieces ? `（1ケース${info.casePieces}${info.unit}）` : ''}　${amount.toLocaleString()}円`);
      return { name: info.name, code: it.code, qty: it.qty, unit: info.unit, casePieces: info.casePieces, price: info.price, amount, col: ci + 1, row: info.row };
    });
    if (!hasCase) warnings.push(`${names[sid] || sid} は1ケース以上の品が無い（アペックスの最低条件）`);
  });
  const now = new Date();
  const md = `${now.getMonth() + 1}/${now.getDate()}`;
  const subject = `${mail.subject || '発注依頼'}（${b.label}支店 追加 ${md}）`;
  const to = String(values[0][2] || '').trim() || b.to; // 宛先は発注書の記載が正
  const result = { ok: true, branch: b.label, to, subject, lines, total, warnings, detail };
  if (dryRun) return Object.assign(result, { dryRun: true });

  const folder = mail.folder ? DriveApp.getFolderById(mail.folder) : DriveApp.getRootFolder();
  let title = `${b.label} 注文表 ${now.getFullYear()}年${now.getMonth() + 1}月分（追加 ${md}）`;
  for (let n = 2; folder.getFilesByName(title).hasNext(); n++) title = `${b.label} 注文表 ${now.getFullYear()}年${now.getMonth() + 1}月分（追加 ${md}）(${n})`;
  const copy = DriveApp.getFileById(b.sheet).makeCopy(title, folder);
  const ss = SpreadsheetApp.openById(copy.getId());
  const sh = ss.getSheets()[0];
  // 元の発注書に前回分の数字が残っていることがあるので、店舗の列（合計列は式なので除く）を先に空にする
  const clear = [];
  header.forEach((h, ci) => {
    if (ci < 5 || !h || h === '合計') return;
    Object.values(rowInfo).forEach(info => { if (String(values[info.row - 1][ci] || '').trim()) clear.push(sh.getRange(info.row, ci + 1).getA1Notation()); });
  });
  if (clear.length) sh.getRangeList(clear).clearContent();
  Object.values(detail).forEach(items => items.forEach(it => { if (!it.missing) sh.getRange(it.row, it.col).setValue(it.qty); }));
  if (String(values[1][6]).trim() === '注文日') {
    sh.getRange('H2').setValue(`${now.getFullYear()}年`);
    sh.getRange('I2').setValue(`'${md}`);
  }
  SpreadsheetApp.flush();
  const pdf = _apexOrderPdf_(ss, sh, b.label, folder);   // PDF にして 4.塩川/アペックス発注書 に保存（2026-10-15〜）
  const draftBody = mail.body || `${b.label}支店 ご担当者様\n\n発注書を添付いたします。ご確認のほどよろしくお願いいたします。`;
  _createApexDraft_(to, b.cc || mail.cc, subject, draftBody, [pdf.blob]);   // 差出人は selfcafe001@gmail.com
  // 発注タブに「発注済み」（現場から見て検品待ち）で入れる。Bot からのとき（opts.rowsBySid）は依頼の行を発注済みにする
  const registered = {};
  Object.keys(regs).forEach(sid => {
    try {
      registered[names[sid] || sid] = _registerApexSheetItems_(sid, regs[sid], (opts && opts.source) || 'アペックス 追加発注', pdf.name,
        { rows: opts && opts.rowsBySid ? opts.rowsBySid[sid] : null });
    } catch (e) { registered[names[sid] || sid] = { error: e.message }; }
  });
  return Object.assign(result, { draft: 'created', sheetUrl: ss.getUrl(), title, pdf: pdf.name, pdfUrl: pdf.url, registered });
}

// ----------------------------------------------------------------
// 販売品類(vendor:'sales')の原価率(ステラスマートワン実売上ベース) 2026-07-28
// ----------------------------------------------------------------
// vendor:'other'向けの在庫消費率(期首在庫額ベースの疑似指標、buildStoreInventorySheet本体)とは
// 別物の指標——ここは実売上に対する真の原価率なので、意味を混同しないよう別ブロックとして出力する。
// ステラの商品コード(STE0xx)⇔PRODUCTS配列の名寄せ表(2026-07-28、実CSV2件・67件と3855件から確定、
// ユーザー確認済み。詳細は[[reference_stera_smart_one_api]]メモ参照)。商品コード列が空の行があるため
// 商品ID(prd_xxxxxxxx)を主キーにする。レディーボーデン各種・プリングルス各種はステラ側が味を
// 区別しないため、当方の複数商品(ourProducts)をグループとして合算比較する。
// 対象外(このマッピングに無いステラ商品コードは想定内・エラーではない): STE003ポコテインアイス
// (天満店限定、PRODUCTSに存在しない)、STE009 GABAチョコ(取り扱い終了)、tokai_snack(東海限定、
// そもそもステラ管理外)
const STERA_SALES_MAPPING = [
  { prdId: 'prd_223df30ea1f511d1df19c6c', label: '水', ourProducts: ['水'] },
  { prdId: 'prd_12fd82ee35d41bcef497baa', label: 'レディーボーデン各種', ourProducts: ['アイス　チョコ　レディーボーデン', 'アイス　バニラ　レディーボーデン', 'アイス　プレミアムミルク　レディーボーデン', 'アイス　クッキーアンドクリーム　レディーボーデン'] },
  { prdId: 'prd_535430d421048c6d58de73e', label: 'プリングルス各種', ourProducts: ['プリングルス　うましお', 'プリングルス　チーズ', 'プリングルス　サワークリーム＆オニオン'] },
  { prdId: 'prd_db5c32edaf3cba6889315ce', label: 'プチシリーズ', ourProducts: ['プチシリーズ'] },
  { prdId: 'prd_e5beda23225e76774172fe8', label: 'ソイジョイ', ourProducts: ['ソイジョイ'] },
  { prdId: 'prd_57998f0bdebf586bcd3e51c', label: '大粒ラムネ', ourProducts: ['大粒ラムネ'] },
  { prdId: 'prd_7603e1635070498fefa4a85', label: '果汁グミ', ourProducts: ['果汁グミ'] },
  { prdId: 'prd_ea6c0ebc5bf327d051ad172', label: 'クランキーアーモンドチョコレート', ourProducts: ['クランキーアーモンドチョコレートプチパック'] },
];
const SHEET_STERA_ORDERS = 'ステラ注文詳細'; // ユーザーが注文詳細CSVを手動インポートするタブ(File>インポート)
const STERA_ORDER_HEADERS = ['注文番号', '店舗名', '店舗番号', '支払金額', '返金金額', '決済方法', '端末名', 'ステータス', '作成日時', '支払日時', '最終返金日時', '商品ID', '商品コード', '商品名（日本語）', 'カテゴリ名', 'オプション', '商品価格', '原価', '商品価格(割引後)', '商品数量', '商品合計金額', '商品割引合計', 'タイプ', '発生日時'];

// 動作確認用: 手動でのFile>インポートの代わりに、注文詳細CSVのテキストをそのままPOSTして
// 「ステラ注文詳細」タブへ書き込む(将来Playwright自動化に置き換える前提の暫定手段)。
// 既存内容は毎回全消し→書き直し(このタブは生データの置き場でしかないため)。
function importSteraOrdersCsv(csvText) {
  const rows = Utilities.parseCsv(csvText);
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName(SHEET_STERA_ORDERS) || ss.insertSheet(SHEET_STERA_ORDERS);
  sheet.clearContents();
  // 日付・日時に見える列("2026-07-01 12:44:56"等)をSheetsが自動で日付型セルに変換してしまうため、
  // 書き込み前にプレーンテキスト形式へ固定する(inventory_log等で繰り返し起きてきたのと同じ問題)
  const dateLikeCols = ['作成日時', '支払日時', '最終返金日時', '発生日時'].map(h => rows[0].indexOf(h) + 1).filter(c => c > 0);
  dateLikeCols.forEach(c => sheet.getRange(1, c, rows.length, 1).setNumberFormat('@'));
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  return { ok: true, rows: rows.length - 1 };
}

// storeId+periodLabelについて、stera_daily_sales(日次自動蓄積、amount列)の実売上とinventory_logの
// 消費額(原価)を商品ID単位(グループはourProducts合算)で突き合わせ、販売品類の原価率を計算して
// storeシートに書き込む。?action=buildSalesCategoryCostRatio&storeId=shibuya&periodLabel=2026-07 で実行。
// 2026-09-07、データ元を「ステラ注文詳細」(手動CSVインポートが必要な使い捨てタブ)から
// stera_daily_sales(日次自動インポート、amount列)へ切り替えた——手動インポート運用が
// 現実的に続かず原価率が2026年7月分で止まっていた問題への対応。これによりrunMonthlyStockCheckBackstop
// (buildStockCheckMonthlyと同じ月次自動トリガー)から呼べるようになり、完全自動化した。
// 年またぎ対応(2026-09-12): periodLabelの年からファイルを解決する。getSteraDailyAmountTotal_は
// 自身で日付範囲から対象ファイルを解決する(_steraSheetIdsForRange_)ため呼び出し側の変更不要。
// ステラ取込みの停止(2026-10-12、CLAUDE.md 7.4)。stera_daily_salesは2026-10-11分までで止まっている。
// これより後の日を含む月のステラ関連列(原価率・在庫突き合わせ)は、数字の代わりに
// STERA_STOPPED_LABELを書く(不完全な売上で計算した値が、正しい数字に見えてしまうのを防ぐ)。
// 取込みを再開したら''にしてデプロイし、該当月を再実行する。
const STERA_IMPORT_STOPPED_AFTER = '2026-10-11';
const STERA_STOPPED_LABEL = 'ステラ取込み停止中';
function _steraPeriodIncomplete_(periodLabel) {
  // periodLabel+'-32'は月末より後の日付として文字列比較できる(下のfromDateExclusive等と同じ手法)
  return !!STERA_IMPORT_STOPPED_AFTER && (String(periodLabel) + '-32') > STERA_IMPORT_STOPPED_AFTER;
}

function buildSalesCategoryCostRatio(storeId, periodLabel) {
  if (!storeId) return { error: 'storeIdは必須です' };
  if (!periodLabel) return { error: 'periodLabelは必須です（例: 2026-07）' };

  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const ss = SpreadsheetApp.openById(sheetId);
  const storeName = _storeNames_()[storeId] || storeId;
  // "YYYY-MM-00"/"YYYY-MM-32"は実在しない日付だが、文字列比較上は必ずその月の1日より前/末日より後に
  // なるため、月初・月末を求めるための日付計算をせずに範囲指定できる(buildStockCheckMonthlyと同じ手法)
  const fromDateExclusive = periodLabel + '-00';
  const toDateInclusive = periodLabel + '-32';
  const revenueByPrdId = {}; // prd_id -> 商品合計金額の合計(この店舗・この期間)
  STERA_SALES_MAPPING.forEach(m => {
    revenueByPrdId[m.prdId] = getSteraDailyAmountTotal_(storeId, m.prdId, fromDateExclusive, toDateInclusive);
  });

  const invData = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const costByProduct = {}; // product名 -> price×consumption(この店舗・この期間の消費額=原価)
  invData.slice(1).forEach(r => {
    if (String(r[idx.store_id]) !== String(storeId)) return;
    if (_invMonthLabelStr(r[idx.period_label], sheetId) !== String(periodLabel)) return;
    const price = Number(r[idx.price]) || 0;
    const consumption = Number(r[idx.consumption]) || 0;
    costByProduct[r[idx.product]] = price * consumption;
  });

  const sheetName = storeName;
  // buildStoreInventorySheet/buildStockCheckMonthlyと同じ理由(新規店舗の初回実行時の競合)
  // でここも同じフォールバックを入れる(2026-08-31、他機能での実例を受けて予防的に適用)。
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    try {
      sheet = ss.insertSheet(sheetName);
    } catch (e) {
      sheet = ss.getSheetByName(sheetName);
      if (!sheet) throw e;
    }
  }
  // このperiodLabelのブロックがシート上のどこにあるか(一番上とは限らない)を、位置でなく内容
  // (A列の期間表示)で探す(2026-09-13、_findPeriodBlockRange_参照)。手動実行で「今月分を見たい」
  // つもりで最新のperiodLabelを渡したが、その店舗タブにまだ該当期間のブロックが無い(棚卸未提出等)
  // 場合や、指定した過去の期間が既に一番上ではなくなっている場合のどちらも、見つからなければ
  // 何もしない(2026-09-07、渋谷神南の9月分実行時に別期間へ誤って書き込んだ事故の教訓——旧実装は
  // 「一番上のブロックか」しか見ておらず、過去月を指定しても二度と直せなかった。2026-09-13、
  // ユーザー指摘で原価率が2026年7月分のまま止まっていたことが発覚し、この制限を解消した)。
  const block = _findPeriodBlockRange_(sheet, periodLabel);
  if (!block) {
    return { ok: true, skipped: 'period_block_not_found', store: storeName, period: periodLabel };
  }

  // 列位置は必ずSTORE_INVENTORY_HEADERS_JAの直後(間隔なし、STOCK_CHECK_START_COLとも隣接)に
  // ハードコードせず動的に決める——2026-09-07、この列を固定16(P)にしていた旧実装は、
  // 基準値・発注数列が末尾に追加された後もこの数値が更新されないままだったため、実行すると
  // それらの列(P・Q)のヘッダー・データ行を上書きして壊す不具合があった(この関数は手動実行が
  // 稀だったため実害が表面化していなかった)。今回月次自動トリガーに乗せるにあたり修正した。
  const startCol = STORE_INVENTORY_HEADERS_JA.length + 1; // 例: 基準値・発注数で17列ならR列から
  const headerRow = ['ステラ売上', '原価率(ステラ実売上ベース)'];
  sheet.getRange(1, startCol, 1, headerRow.length).setValues([headerRow]);

  // 商品名列(C列)の位置から、代表商品(m.ourProducts[0])がこのブロックのどの行にいるかを引き、
  // その行に直接書き込む(buildStockCheckMonthlyのSTOCK_CHECK_HEADERS書き込みと同じ手法へ統一、
  // 2026-09-15)。旧実装はSTERA_SALES_MAPPING順(8グループ)に上からブロック内へ詰めて書いており、
  // 隣接するA〜Q列のメイン商品一覧(全ベンダー・全商品、行数も並び順も別)とは行番号がたまたま
  // 重なっているだけで対応していなかった——U列以降(buildStockCheckMonthly)は2026-09-13に
  // 代表行揃えへ直したのに対し、この関数(S・T列)は直し漏れており、同じ行にステラ売上と無関係な
  // 商品が並んで見える不具合が残っていた(ユーザー指摘、2026-09-15)。
  const productNameCol = STORE_INVENTORY_HEADERS_JA.indexOf('商品名') + 1;
  const rowNumByProduct = {};
  const productNames = sheet.getRange(block.startRow, productNameCol, block.endRow - block.startRow + 1, 1).getValues().map(r => r[0]);
  productNames.forEach((name, i) => { if (name) rowNumByProduct[name] = block.startRow + i; });

  // 旧実装(ブロック先頭から詰め書き)の名残が残っていると、代表行以外にステラ売上の値が
  // ゴミとして残り続けるため、書き直す前にこのブロック全体をクリアする。
  const scanRowCount = block.endRow - block.startRow + 1;
  if (scanRowCount > 0) {
    sheet.getRange(block.startRow, startCol, scanRowCount, headerRow.length).clearContent();
    sheet.getRange(block.startRow, startCol, scanRowCount, headerRow.length).setBackground(null);
  }

  const skipped = [];
  let writtenCount = 0;
  const steraStopped = _steraPeriodIncomplete_(periodLabel);
  STERA_SALES_MAPPING.forEach(m => {
    const representative = m.ourProducts[0];
    const row = rowNumByProduct[representative];
    if (!row) { skipped.push(m.label); return; }
    if (steraStopped) {
      sheet.getRange(row, startCol, 1, headerRow.length).setValues([[STERA_STOPPED_LABEL, '']]);
      sheet.getRange(row, startCol, 1, headerRow.length).setBackground(STORE_INV_COLOR_GREEN);
      writtenCount++;
      return;
    }
    const revenue = revenueByPrdId[m.prdId];
    const cost = m.ourProducts.reduce((sum, name) => sum + (costByProduct[name] || 0), 0);
    const hasCost = m.ourProducts.some(name => costByProduct[name] !== undefined);
    const rate = (revenue && hasCost) ? cost / revenue : '';
    sheet.getRange(row, startCol, 1, headerRow.length).setValues([[revenue, rate]]);
    sheet.getRange(row, startCol, 1, 1).setNumberFormat(YEN_FORMAT);
    sheet.getRange(row, startCol + 1, 1, 1).setNumberFormat('0.0%');
    // ステラ関連ブロックは緑(2026-09-07、ユーザー確定の店舗タブ配色ルール。[[_applyStoreInventoryColColors_]]参照)
    sheet.getRange(row, startCol, 1, headerRow.length).setBackground(STORE_INV_COLOR_GREEN);
    writtenCount++;
  });

  return { ok: true, store: sheetName, period: periodLabel, rows: writtenCount, skipped: skipped, steraStopped: steraStopped };
}

// 上記の代表行揃え修正(2026-09-15)を、過去に既にbuildSalesCategoryCostRatioが実行済みの
// 店舗×期間へ一括反映するための使い捨てバックフィル。periodLabelsCsvは"2026-07,2026-08,2026-09"
// のようなカンマ区切り文字列(呼び出し側で対象期間を把握している前提、このリポジトリでは
// 棚卸自体が2026-07開始のためそれ以前は存在しない)。?action=backfillSalesCategoryCostRatio&
// periodLabels=2026-07,2026-08,2026-09 で実行、一度実行すれば十分(fixReorderRulesColumnLetters
// と同じ位置づけ)。
// 対象店舗は_allStoreIds_()(存在しうる店舗IDの全一覧)ではなく、inventory_logに実際に
// 提出履歴がある店舗IDだけに絞る——2026-09-15、_allStoreIds_()全件に対して実行した際、
// buildSalesCategoryCostRatio内の「シートが無ければ作る」フォールバック(新規店舗の初回送信
// 競合対策)が一度も棚卸提出の無い店舗でも発火し、空の店舗タブを大量に誤作成する事故が起きた
// (ユーザー指摘で発覚、cleanupEmptyStoreTabsで復旧)。同じ事故を再発させないための修正。
function backfillSalesCategoryCostRatio(periodLabelsCsv) {
  if (!periodLabelsCsv) return { error: 'periodLabelsは必須です（例: 2026-07,2026-08,2026-09）' };
  const periodLabels = String(periodLabelsCsv).split(',').map(s => s.trim()).filter(Boolean);
  const sheetId = _inventorySheetIdForPeriod_(Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM'));
  const invData = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const storeIdSet = new Set();
  invData.slice(1).forEach(r => { if (r[idx.store_id]) storeIdSet.add(String(r[idx.store_id])); });
  const storeIds = Array.from(storeIdSet);
  const results = [];
  storeIds.forEach(storeId => {
    periodLabels.forEach(periodLabel => {
      try {
        const r = buildSalesCategoryCostRatio(storeId, periodLabel);
        if (r && (r.rows > 0 || (r.skipped && r.skipped !== 'period_block_not_found'))) {
          results.push(Object.assign({ storeId, periodLabel }, r));
        }
      } catch (e) {
        results.push({ storeId, periodLabel, error: e.message });
      }
    });
  });
  return { ok: true, storesChecked: storeIds.length, periods: periodLabels, results: results };
}

// backfillSalesCategoryCostRatioを全店舗ID(_allStoreIds_())に対して実行した際、
// buildSalesCategoryCostRatio内の「シートが無ければinsertSheetで作る」フォールバック
// (新規店舗が棚卸を初回送信した瞬間に複数リクエストが競合するケース向けの対策として
// 元々存在するもの)が、一度も棚卸を送信したことのない店舗に対しても発火してしまい、
// 空の店舗タブを意図せず大量作成する事故が起きた(2026-09-15、ユーザーが「棚卸ボタンを
// 押したはずの無い店舗のシートがあるのは何故」と気づいて発覚)。この関数は、指定した
// 店舗タブが「完全に空(データ0行)」かつ「inventory_logにもその店舗の行が一度も存在しない
// (=本当に棚卸未送信)」の両方を満たす場合のみ削除する——どちらか一方でも成立しなければ
// 何もしない(誤削除防止、既存の正当なタブを壊さないための安全策)。
// ?action=cleanupEmptyStoreTabs&storeIds=sasashima,chikusa,...&dryRun=true でまず確認し、
// 想定通りであればdryRun=falseで実削除する(既定はdryRun=true、安全側)。
function cleanupEmptyStoreTabs(storeIdsCsv, dryRunStr) {
  if (!storeIdsCsv) return { error: 'storeIdsは必須です' };
  const dryRun = dryRunStr !== 'false';
  const storeIds = String(storeIdsCsv).split(',').map(s => s.trim()).filter(Boolean);
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const storeNames = _storeNames_();

  const sheetId = _inventorySheetIdForPeriod_(Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM'));
  const invData = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const storeIdsWithLog = new Set();
  invData.slice(1).forEach(r => { storeIdsWithLog.add(String(r[idx.store_id])); });

  const results = [];
  storeIds.forEach(storeId => {
    const storeName = storeNames[storeId] || storeId;
    const sheet = ss.getSheetByName(storeName);
    if (!sheet) { results.push({ storeId, store: storeName, action: 'not_found' }); return; }
    const lastRow = sheet.getLastRow();
    const hasLog = storeIdsWithLog.has(String(storeId));
    if (lastRow > 0) { results.push({ storeId, store: storeName, action: 'skipped_not_empty', lastRow }); return; }
    if (hasLog) { results.push({ storeId, store: storeName, action: 'skipped_has_inventory_log' }); return; }
    if (dryRun) { results.push({ storeId, store: storeName, action: 'would_delete' }); return; }
    ss.deleteSheet(sheet);
    results.push({ storeId, store: storeName, action: 'deleted' });
  });
  return { ok: true, dryRun: dryRun, results: results };
}

// ----------------------------------------------------------------
// ステラ日次売上の蓄積(盗難検知機能の基盤) 2026-07-31
// ----------------------------------------------------------------
// 「ステラ注文詳細」タブ(SHEET_STERA_ORDERS)は原価率計算のため毎回まるごと上書きする使い捨て設計
// (importSteraOrdersCsv参照)だったが、手動インポートを都度行う運用が現実的に続かない
// (2026-09-07、ユーザー指摘)ため、原価率計算もamount列を追加したこちらへ移行した
// (buildSalesCategoryCostRatio参照)。盗難検知機能ではチェックシートへの入力タイミングごとに
// 「前回入力からの累積売上」を求める必要があり、そのためには日々の売上数量を上書きせずに
// 蓄積し続けるシートが別途必要——このシートはその蓄積用。
// 2026-09-07、amount(商品合計金額)列を追加。日次自動インポート(import_stera_daily_sales.py)は
// 元々「注文詳細CSV」(商品合計金額を含む)を毎日取得済みだったが、GAS側(importSteraDailySales)が
// 数量(qty)しか集計せず金額を読み捨てていたため、原価率計算だけ手動インポートに頼る状態になっていた。
// 新規列は必ず末尾に追加する既存ルールに従う(既存行はamount列が空欄のまま、getSteraDailyAmountTotal_は
// 0として扱う——過去分の原価率は出せないが、蓄積が進むにつれ順次カバーされる)。
const SHEET_STERA_DAILY = 'stera_daily_sales';
const STERA_DAILY_COLS = ['date', 'store_id', 'prd_id', 'qty', 'amount'];

// 根本原因の修正(2026-09-07)。ensureHeaders(getSteraDailySheet_参照)は「シートが完全に空の
// 時だけ見出し行を書く」設計のため、既に運用中だったstera_daily_salesにamount列を追加した際、
// 見出し行(1行目)には反映されずE1が空のままだった——書き込み側(importSteraDailySales等)は
// STERA_DAILY_COLSの並び順で位置指定(setValues)するため気づかず正しく書けていたが、
// 読み取り側(sheetRows経由、getSteraDailyAmountTotal_等)は見出しテキストで列を探す設計のため
// 「amount」列が見つからず常にnull→0扱いになっていた(原価率(ステラ実売上ベース)が7〜9月分
// すべて空欄/0になっていた根本原因)。migrateOrderColumnsと同じパターンで、既存ヘッダーに
// 無い列だけを末尾に追記する。実際の金額データ自体はE列に既に正しく存在しているため、
// この見出し追加だけで読み取り側が即座に正しい値を読めるようになる(データの再取込みは不要)。
function migrateSteraDailySalesColumns() {
  const sheet = getSteraDailySheet_();
  if (sheet.getLastRow() === 0) { ensureHeaders(sheet, STERA_DAILY_COLS); return { ok: true, added: STERA_DAILY_COLS }; }
  // migrateOrderColumnsと違い、getLastColumn()+1(末尾に追記)ではなくSTERA_DAILY_COLS上の
  // 本来の列位置に直接書く——書き込み側(importSteraDailySales等)は既にamount列のデータを
  // STERA_DAILY_COLSの並び順(5列目=E列)へ位置指定で書き込み済みのため、getLastColumn()は
  // (見出しが無くても)データ自体の存在により既に5を返す。ここでgetLastColumn()+1に
  // 見出しを追記すると6列目(F1)に付いてしまい、実データがあるE列とズレて直らない。
  const hdrs = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  const missing = [];
  STERA_DAILY_COLS.forEach((c, i) => {
    if (hdrs.indexOf(c) < 0) {
      sheet.getRange(1, i + 1).setValue(c);
      missing.push(c);
    }
  });
  return { ok: true, added: missing };
}

// sheetId省略時は現行ファイル。年またぎ対応(2026-09-12)で他のgetXxxSheet系と同じパターンにする
function getSteraDailySheet_(sheetId) {
  const ss = SpreadsheetApp.openById(sheetId || INVENTORY_SHEET_ID);
  let sheet = ss.getSheetByName(SHEET_STERA_DAILY);
  if (!sheet) {
    try {
      sheet = ss.insertSheet(SHEET_STERA_DAILY);
    } catch (e) {
      sheet = ss.getSheetByName(SHEET_STERA_DAILY);
      if (!sheet) throw e;
    }
  }
  ensureHeaders(sheet, STERA_DAILY_COLS);
  return sheet;
}

// 「営業日」の境界(2026-09-08追加)。stera_daily_salesの`date`列は暦日ではなく、この時刻を
// 境界にした「営業日」(例: AM4:30が境界なら、当日0:00〜4:29の売上は前日の営業日扱い)。
// 全店舗で「早くて5時開店・遅くて4時閉店」という営業実態から、どの店舗でも人が少ない
// 早朝の時間帯としてAM4:30に確定(ユーザー確認済み、店舗ごとの個別設定はしない)。
// この定数を変える場合、stera_daily_sales内の既存データの`date`列の意味も変わってしまう
// (過去分は旧境界で振り分け済みのまま)ため、変更時は既存データの再集計が必要になる点に注意。
const STERA_BUSINESS_DAY_CUTOVER_HOUR = 4.5; // AM4:30
// "YYYY-MM-DD HH:MM:SS"形式の日時文字列から、上記の境界を適用した営業日("YYYY-MM-DD")を返す。
// 例: カットオフ4.5時(AM4:30)の場合、"2026-08-15 02:00:00"は前営業日"2026-08-14"、
// "2026-08-15 04:30:00"は当日"2026-08-15"の扱いになる。
function _steraBusinessDateFromDateTime_(dateTimeStr) {
  const m = String(dateTimeStr).match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  // タイムゾーン変換を避けるため、年月日時分秒の数値だけでUTC基準のDateを作り、
  // カットオフ時間ぶんだけミリ秒を引いてから年月日部分だけ取り出す(暦・タイムゾーンの
  // 換算はDateオブジェクトに任せ、文字列操作では計算しない)
  const dt = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  dt.setUTCMilliseconds(dt.getUTCMilliseconds() - STERA_BUSINESS_DAY_CUTOVER_HOUR * 3600 * 1000);
  return Utilities.formatDate(dt, 'UTC', 'yyyy-MM-dd');
}

// 業務開始(attendance)・チェックシートでも同じAM4:30営業日境界を使うための汎用エイリアス
// (2026-09-11追加、ステラ専用ではなく全店舗・全機能共通の「営業日」概念のため)。
// 計算式自体は_steraBusinessDateFromDateTime_と完全に同一。
function _businessDateFromDateTime_(dateTimeStr) {
  return _steraBusinessDateFromDateTime_(dateTimeStr);
}

// ステラCSVの「店舗名」(セルフカフェ接頭辞・店接尾辞の表記ゆれあり)→store_idの逆引き表。
// buildSalesCategoryCostRatioのnormalizeStoreLabelと同じ正規化ロジック(表記ゆれの対処自体は
// 1関数に共通化していないが、正規化のルール文字列は完全に同じものを複製している——どちらか
// を変更したら他方も変えること)
function _steraStoreNameToId_() {
  const normalize = s => String(s).replace(/^セルフカフェ/, '').replace(/店$/, '');
  const names = _storeNames_();
  const map = {};
  Object.keys(names).forEach(id => { map[normalize(names[id])] = id; });
  return map;
}

// Playwrightが取得した「注文詳細CSV」のテキストを、指定日(dateStr、"YYYY-MM-DD")分としてそのまま渡すと、
// 店舗×商品ID別の売上数量を集計してstera_daily_salesへ書き込む。CSVは全店舗分をまとめて含む前提
// (店舗名列で店舗を判定するだけなので、日付範囲は呼び出し側でその日1日分に絞ってダウンロードしてから渡すこと)。
// 同じdateStrの既存行があれば削除してから書き直す(取り直し・再送信に対応、他日の行には一切触れない)。
// ?action=importSteraDailySales(POST、{dateStr, csvText})で実行。
function importSteraDailySales(dateStr, csvText) {
  if (!dateStr) return { error: 'dateStrは必須です(例: 2026-07-30)' };
  const rows = Utilities.parseCsv(csvText);
  if (!rows.length) return { error: 'CSVが空です' };
  const hdrs = rows[0].map(String);
  const idx = {};
  STERA_ORDER_HEADERS.forEach(h => { idx[h] = hdrs.indexOf(h); });
  if (Object.values(idx).some(i => i < 0)) {
    return { error: '注文詳細CSVの列見出しが想定と異なります(そのままの見出しでインポートしてください)' };
  }
  const nameToId = _steraStoreNameToId_();
  const normalize = s => String(s).replace(/^セルフカフェ/, '').replace(/店$/, '');

  const totals = {}; // `${storeId}|${prdId}` -> qty合計
  const amountTotals = {}; // `${storeId}|${prdId}` -> 商品合計金額の合計(2026-09-07追加、原価率計算用)
  const unmatchedStores = {};
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[idx['商品ID']]) continue; // 商品コード/商品IDどちらも空の行(明細以外の空行等)は無視
    const storeNameRaw = r[idx['店舗名']];
    const storeId = nameToId[normalize(storeNameRaw)];
    if (!storeId) { unmatchedStores[storeNameRaw] = true; continue; }
    const prdId = r[idx['商品ID']];
    const qty = Number(r[idx['商品数量']] || 0);
    const amount = Number(r[idx['商品合計金額']] || 0);
    const key = storeId + '|' + prdId;
    totals[key] = (totals[key] || 0) + qty;
    amountTotals[key] = (amountTotals[key] || 0) + amount;
  }

  // 年またぎ対応(2026-09-12): dateStrの年から書き込み先ファイルを解決する(通常は現行ファイルだが、
  // 旧年の日付を後から取り直す場合等は旧ファイルへ書く)
  const sheet = getSteraDailySheet_(_inventorySheetIdForPeriod_(dateStr));
  const dIdx = STERA_DAILY_COLS.indexOf('date');
  // 同じdateStrの既存行を除いた残り行を求め、一括clear+一括書き直しで置き換える(取り直し対応、
  // 他日には一切触れない)。以前はdeleteRowを該当行数ぶん1件ずつ呼んでいたが、蓄積データが
  // 増えるとAPI呼び出し回数が数百に達し、Spreadsheetサービスのタイムアウトを起こしていた
  // (2026-09-01、月初の複数店舗同時実行で発覚)。読み取り→フィルタ→一括書き込みの3回の
  // API呼び出しだけで完結させ、削除件数に関わらず一定時間で終わるようにする。
  const lastRow = sheet.getLastRow();
  const keptRows = lastRow > 1
    ? sheet.getRange(2, 1, lastRow - 1, STERA_DAILY_COLS.length).getValues()
        .filter(row => String(row[dIdx]) !== String(dateStr))
    : [];

  const newRows = Object.keys(totals).map(key => {
    const parts = key.split('|');
    return [dateStr, parts[0], parts[1], totals[key], amountTotals[key] || 0];
  });

  if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, STERA_DAILY_COLS.length).clearContent();
  const allRows = keptRows.concat(newRows);
  if (allRows.length) {
    sheet.getRange(2, dIdx + 1, allRows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, allRows.length, STERA_DAILY_COLS.length).setValues(allRows);
  }
  return { ok: true, date: dateStr, rows: newRows.length, unmatchedStores: Object.keys(unmatchedStores) };
}

// 7月・8月分のstera_daily_sales金額(amount)バックフィル用(2026-09-07追加)。7月分はそもそも
// 日次取込みパイプライン開始前(2026-08-03稼働開始)のため1行も無く、8月〜9月頭分は取込み済み
// だがamount列を追加する前のコードで取り込まれたため常に0のままだった(発覚経緯:
// buildSalesCategoryCostRatioの原価率が8月分も9月分も常に空欄/0になっていたユーザー指摘)。
// importSteraDailySalesは「CSV全体を1日分」として扱う設計だが、バックフィルでは複数日分を
// まとめた大きな注文詳細CSV(1ヶ月分など)を一度に取り込みたいため、この関数は各行の「作成日時」
// 列(YYYY-MM-DD部分)から実際の日付を読み取り、日付ごとにグルーピングしてから一括で置き換える。
// 対象となった日付は(スプレッドシート上に既存の行があってもなくても)まとめて上書きする——
// 通常のimportSteraDailySalesと同じ「取り直し対応」の考え方を複数日分に拡張したもの。
// ?action=importSteraDailySalesBulk(POST、{csvText})で実行。
function importSteraDailySalesBulk(csvText) {
  const rows = Utilities.parseCsv(csvText);
  if (!rows.length) return { error: 'CSVが空です' };
  const hdrs = rows[0].map(String);
  const idx = {};
  STERA_ORDER_HEADERS.forEach(h => { idx[h] = hdrs.indexOf(h); });
  if (Object.values(idx).some(i => i < 0)) {
    return { error: '注文詳細CSVの列見出しが想定と異なります(そのままの見出しでインポートしてください)' };
  }
  const nameToId = _steraStoreNameToId_();
  const normalize = s => String(s).replace(/^セルフカフェ/, '').replace(/店$/, '');

  const totals = {}; // `${date}|${storeId}|${prdId}` -> qty合計
  const amountTotals = {}; // 同キー -> 商品合計金額の合計
  const unmatchedStores = {};
  let unparsedDateRows = 0;
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r[idx['商品ID']]) continue; // 商品コード/商品IDどちらも空の行(明細以外の空行等)は無視
    // 「作成日時」は"2026-08-15 12:34:56"のような形式。暦日ではなく「営業日」(AM4:30締め、
    // _steraBusinessDateFromDateTime_参照)に振り分ける(2026-09-08、深夜の売上を前日の
    // 営業日扱いにすることで、営業実態に合った日次集計にする)。想定外の形式の行はスキップして
    // カウントする(致命扱いにしない)。
    const createdAt = String(r[idx['作成日時']] || '');
    const dateStr = _steraBusinessDateFromDateTime_(createdAt);
    if (!dateStr) { unparsedDateRows++; continue; }
    const storeNameRaw = r[idx['店舗名']];
    const storeId = nameToId[normalize(storeNameRaw)];
    if (!storeId) { unmatchedStores[storeNameRaw] = true; continue; }
    const prdId = r[idx['商品ID']];
    const qty = Number(r[idx['商品数量']] || 0);
    const amount = Number(r[idx['商品合計金額']] || 0);
    const key = dateStr + '|' + storeId + '|' + prdId;
    totals[key] = (totals[key] || 0) + qty;
    amountTotals[key] = (amountTotals[key] || 0) + amount;
  }

  const newRows = Object.keys(totals).map(key => {
    const parts = key.split('|');
    return [parts[0], parts[1], parts[2], totals[key], amountTotals[key] || 0];
  });
  const coveredDates = {};
  newRows.forEach(r => { coveredDates[r[0]] = true; });

  const dIdx = STERA_DAILY_COLS.indexOf('date');
  // 年またぎ対応(2026-09-12): 1回のCSV(直近3日プリセット等)に12/31と1/1が混在する年に1回のケースに
  // 対応するため、新規行を日付の年ごとにグループ化し、各年の対象ファイルへ個別に書き込む
  // (importSteraDailySalesと同じ「取り直し対応」を、単一ファイル前提から複数ファイル対応に拡張)
  const rowsBySheetId = {};
  newRows.forEach(r => {
    const sheetId = _inventorySheetIdForPeriod_(r[dIdx]);
    (rowsBySheetId[sheetId] || (rowsBySheetId[sheetId] = [])).push(r);
  });
  Object.keys(rowsBySheetId).forEach(sheetId => {
    const sheet = getSteraDailySheet_(sheetId);
    const lastRow = sheet.getLastRow();
    // 今回のCSVでカバーされている日付の既存行だけを除外し(取り直し対応)、それ以外の日付の
    // 既存行はそのまま残す(importSteraDailySalesと同じ「他日には触れない」考え方を、単一dateStrの
    // 代わりに「このCSVに含まれる日付の集合」に拡張しただけ)
    const keptRows = lastRow > 1
      ? sheet.getRange(2, 1, lastRow - 1, STERA_DAILY_COLS.length).getValues()
          .filter(row => !coveredDates[String(row[dIdx])])
      : [];
    if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, STERA_DAILY_COLS.length).clearContent();
    const allRows = keptRows.concat(rowsBySheetId[sheetId]);
    if (allRows.length) {
      sheet.getRange(2, dIdx + 1, allRows.length, 1).setNumberFormat('@');
      sheet.getRange(2, 1, allRows.length, STERA_DAILY_COLS.length).setValues(allRows);
    }
  });
  return {
    ok: true,
    datesCovered: Object.keys(coveredDates).sort(),
    rows: newRows.length,
    unparsedDateRows,
    unmatchedStores: Object.keys(unmatchedStores)
  };
}

// storeId×prdId(単一)について、(fromDateExclusive, toDateInclusive]の範囲でstera_daily_salesの
// qtyを合計する。日付はどちらも"YYYY-MM-DD"文字列(fromDateExclusiveはnull可=下限無し)。①②共通で使う。
// グループ(STERA_SALES_MAPPINGのourProducts)単位で合算したい場合は、そのグループのprdIdでこの関数を
// 呼ぶだけでよい(1グループ=1prdIdのマッピングのため、呼び出し側でのグループ内合算は不要)
// 年またぎ対応(2026-09-12): 範囲が年をまたぐ場合、_steraSheetIdsForRange_で解決した全ファイル分を
// 合算する(呼び出し側は範囲がどの年にまたがるか意識する必要はない)
function getSteraDailyTotal_(storeId, prdId, fromDateExclusive, toDateInclusive) {
  const sheetIds = _steraSheetIdsForRange_(fromDateExclusive, toDateInclusive);
  let total = 0;
  sheetIds.forEach(sheetId => {
    sheetRows(getSteraDailySheet_(sheetId), STERA_DAILY_COLS).forEach(r => {
      if (String(r.store_id) !== String(storeId) || String(r.prd_id) !== String(prdId)) return;
      if (fromDateExclusive && String(r.date) <= fromDateExclusive) return;
      if (toDateInclusive && String(r.date) > toDateInclusive) return;
      total += Number(r.qty) || 0;
    });
  });
  return total;
}

// getSteraDailyTotal_のamount(商品合計金額)版(2026-09-07追加、buildSalesCategoryCostRatioの
// 原価率計算専用)。ロジックはqty版と完全に対称——2つに分けているのは呼び出し側(在庫差異検知は
// 数量、原価率は金額)の意図を型で分かりやすくするため。年またぎ対応も同様。
function getSteraDailyAmountTotal_(storeId, prdId, fromDateExclusive, toDateInclusive) {
  const sheetIds = _steraSheetIdsForRange_(fromDateExclusive, toDateInclusive);
  let total = 0;
  sheetIds.forEach(sheetId => {
    sheetRows(getSteraDailySheet_(sheetId), STERA_DAILY_COLS).forEach(r => {
      if (String(r.store_id) !== String(storeId) || String(r.prd_id) !== String(prdId)) return;
      if (fromDateExclusive && String(r.date) <= fromDateExclusive) return;
      if (toDateInclusive && String(r.date) > toDateInclusive) return;
      total += Number(r.amount) || 0;
    });
  });
  return total;
}

// ----------------------------------------------------------------
// ステラ当日リアルタイム売上(表示の当日ラグ解消) 2026-08-15
// ----------------------------------------------------------------
// stera_daily_salesは「前日分までしか無い」のが仕様(CSVエクスポート由来)だが、そのせいで
// チェックシートの「前回入力からの実売上」が当日分を一切拾わず、水のように当日でも普通に売れる
// 商品ですら「実売上0」と表示され続けパートナーが混乱する問題があった。ステラの公式APIには
// 商品別・店舗別の売上数量を取れるエンドポイントが無いが、管理画面(dashboard.sterasmartone.com)
// 自身が使っている内部集計API(admin-api.elepay.io、非公開・無保証のエンドポイント)を
// scripts/poll_stera_realtime_sales.pyが数分おきにポーリングし、その結果をここに書き込む。
// stera_daily_salesとは意図的に別シート・別関数にする(「前日分までは確定値」という既存の前提を
// 壊さないため、当日分は上書きされ続ける速報値として明確に分離する)。
const SHEET_STERA_REALTIME = 'stera_realtime_today';
const STERA_REALTIME_COLS = ['date', 'store_id', 'prd_id', 'qty', 'updated_at'];

function getSteraRealtimeSheet_() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName(SHEET_STERA_REALTIME) || ss.insertSheet(SHEET_STERA_REALTIME);
  ensureHeaders(sheet, STERA_REALTIME_COLS);
  return sheet;
}

// poll_stera_realtime_sales.pyから数分おきに呼ばれる想定。rowsは[{storeId, prdId, qty}, ...]で、
// 差分ではなく「その時点での本日分の累計」を毎回まるごと送る前提。このシートは常に「today」1日分
// だけを保持する(importSteraDailySalesの「同じdateStrの行だけ削除」とは意図的に条件を変えている
// ——日付が変わった直後の実行で前日分の残骸が残らないよう、dateStrに関わらず既存行は全削除する)。
// 2026-08-25: SteraRealtimeSalesPollは10分おき・24時間365日稼働(業務時間限定の条件は無し)なので、
// 削除前の既存行(=前日の最後のポーリング時点での確定寸前の合計)を捨てずにstera_daily_salesへ
// 速報値として書き込む(_seedSteraDailyFromRealtimeRollover_)。これにより「確定値(CSV取込み、
// 毎朝06:03)待ち」の空白が最大約6時間→最大10分(次のポーリングまでの間隔)に縮まる
// (_stockMismatchCarryOver_参照)。06:03の本チャンネルCSV取込みが来れば同dateの行は削除されて
// 正確な値に置き換わるので、速報値はあくまで暫定として上書きされる前提。
// ?action=updateSteraRealtimeToday(POST、{dateStr, rows})で実行。
function updateSteraRealtimeToday(dateStr, rows) {
  if (!dateStr) return { error: 'dateStrは必須です(例: 2026-08-15)' };
  if (!Array.isArray(rows)) return { error: 'rowsは配列で指定してください' };
  const sheet = getSteraRealtimeSheet_();
  if (sheet.getLastRow() > 1) {
    const existing = sheet.getRange(2, 1, sheet.getLastRow() - 1, STERA_REALTIME_COLS.length).getValues();
    const outgoingDate = existing.length ? String(existing[0][STERA_REALTIME_COLS.indexOf('date')]) : null;
    if (outgoingDate && outgoingDate !== String(dateStr)) {
      _seedSteraDailyFromRealtimeRollover_(outgoingDate, existing);
    }
    sheet.deleteRows(2, sheet.getLastRow() - 1);
  }
  if (!rows.length) return { ok: true, rows: 0 };
  const now = Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM-dd HH:mm:ss');
  const newRows = rows.map(r => [dateStr, r.storeId, r.prdId, Number(r.qty) || 0, now]);
  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, STERA_REALTIME_COLS.indexOf('date') + 1, newRows.length, 1).setNumberFormat('@');
  sheet.getRange(startRow, 1, newRows.length, STERA_REALTIME_COLS.length).setValues(newRows);
  return { ok: true, rows: newRows.length };
}

// 日付ロールオーバーで消される直前のstera_realtime_today(前日の最終ポーリング値)を、
// stera_daily_salesへ速報値として書き込む。既にその日付の確定行がある場合は何もしない
// (06:03のCSV取込みが既に走っていた場合等、確定済みデータを速報値で上書きしないための保険)。
function _seedSteraDailyFromRealtimeRollover_(dateStr, existingRealtimeRows) {
  if (_hasSteraDailyDataForDate_(dateStr)) return;
  const idx = {};
  STERA_REALTIME_COLS.forEach((c, i) => { idx[c] = i; });
  // 2026-09-09修正: STERA_DAILY_COLSに'amount'列(2026-09-07追加)が入ってから、この行だけ
  // 4列のまま更新し忘れていたため、日付が変わるたびに
  // 「データの列数が範囲の列数と一致しません(データ4列、範囲5列)」で失敗し続けていた
  // (migrateSteraDailySalesColumnsで見出しだけは直したが、この書き込み側の追随漏れ)。
  // 速報値(stera_realtime_today)にamount(商品合計金額)は無いため0で埋める——翌朝の
  // 確定CSV取込み(importSteraDailySalesBulk)で同日付が上書きされればamountも正しい値に置き換わる。
  const newRows = existingRealtimeRows
    .filter(r => (Number(r[idx.qty]) || 0) > 0)
    .map(r => [dateStr, r[idx.store_id], r[idx.prd_id], Number(r[idx.qty]) || 0, 0]);
  if (!newRows.length) return;
  // 年またぎ対応(2026-09-12): dateStr(前日)が旧年の12/31等の場合、書き込み先も旧ファイル側にする
  // (現行ファイルへ書くと、12/31分のデータだけ新ファイルに紛れ込んでしまう)
  const sheet = getSteraDailySheet_(_inventorySheetIdForPeriod_(dateStr));
  const startRow = sheet.getLastRow() + 1;
  sheet.getRange(startRow, STERA_DAILY_COLS.indexOf('date') + 1, newRows.length, 1).setNumberFormat('@');
  sheet.getRange(startRow, 1, newRows.length, STERA_DAILY_COLS.length).setValues(newRows);
}

// getSteraStockEstimate等で使う: 当該storeIdの{prd_id: qty}をまとめて返す。dateStrが今日と
// 一致しない行(ポーリングが日付跨ぎ後まだ走っていない間の残骸)は無視して古い数字を出し続けない
// ようにする。STERA_SALES_MAPPINGの商品数分(8件)呼ばれてもシートは1回しか開かない設計にする
// こと(N+1回避、theft-detection-notes.mdの既存方針と同じ——呼び出し側で1回だけ呼ぶこと)
function _getSteraRealtimeTodayMap_(storeId) {
  const today = Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM-dd');
  const rows = sheetRows(getSteraRealtimeSheet_(), STERA_REALTIME_COLS);
  const map = {};
  rows.forEach(r => {
    if (String(r.date) !== today) return;
    if (String(r.store_id) !== String(storeId)) return;
    map[r.prd_id] = (map[r.prd_id] || 0) + (Number(r.qty) || 0);
  });
  return map;
}

// ----------------------------------------------------------------
// ステラ返金の検知通知 2026-08-16
// ----------------------------------------------------------------
// 「ステラ注文詳細」タブは返金金額・最終返金日時をCSVから読んではいるが、原価率計算に使うだけで
// 返金の発生自体を検知・通知する仕組みがこれまで一切無かった(エラーにもならず誰も気づけない)。
// poll_stera_realtime_sales.pyが当日分のrefundedQuantityを送ってくるたびに、前回通知済みの
// 数量と比較し、増えていれば差分をLINE WORKSへ通知する。ステラの当日集計は累計値のため、
// 差分ではなく毎回「本日の返金個数合計」が送られてくる想定——同じ返金を10分おきに何度も
// 通知しないよう、stera_refund_notifiedシートに「その日・店舗・商品について直近何個まで
// 通知済みか」を記録し、増分がある時だけ通知する。
const SHEET_STERA_REFUND_NOTIFIED = 'stera_refund_notified';
const STERA_REFUND_NOTIFIED_COLS = ['date', 'store_id', 'prd_id', 'notified_qty'];

function getSteraRefundNotifiedSheet_() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName(SHEET_STERA_REFUND_NOTIFIED) || ss.insertSheet(SHEET_STERA_REFUND_NOTIFIED);
  ensureHeaders(sheet, STERA_REFUND_NOTIFIED_COLS);
  return sheet;
}

// ?action=checkSteraRefunds(POST、{dateStr, refunds: [{storeId, prdId, label, refundedQuantity, refundedAmount}]})
// で実行。refundsは呼び出し側(poll_stera_realtime_sales.py)がrefundedQuantity>0の行だけに
// 絞って渡す想定。このシートは「today」1日分の通知済み状態だけを保持する(呼び出しのたびに
// dateStr以外の残骸も含めて全削除→書き直し、stera_realtime_todayと同じ設計)。
function checkSteraRefunds(dateStr, refunds) {
  if (!dateStr) return { error: 'dateStrは必須です' };
  if (!Array.isArray(refunds)) return { error: 'refundsは配列で指定してください' };

  const sheet = getSteraRefundNotifiedSheet_();
  const existingRows = sheetRows(sheet, STERA_REFUND_NOTIFIED_COLS);
  const notifiedMap = {}; // `storeId|prdId` -> notified_qty(dateStrが一致する行のみ採用)
  existingRows.forEach(r => {
    if (String(r.date) !== String(dateStr)) return;
    notifiedMap[r.store_id + '|' + r.prd_id] = Number(r.notified_qty) || 0;
  });

  let notifiedCount = 0;
  refunds.forEach(r => {
    const key = r.storeId + '|' + r.prdId;
    const prevNotified = notifiedMap[key] || 0;
    const currentQty = Number(r.refundedQuantity) || 0;
    if (currentQty > prevNotified) {
      const delta = currentQty - prevNotified;
      try {
        sendStockBotNotification_(
          '【返金検知】' + _storeIdLabel_(r.storeId) + '・' + (r.label || r.prdId) +
          'で返金' + delta + '個(本日累計' + currentQty + '個' +
          (r.refundedAmount ? '、' + r.refundedAmount + '円' : '') + ')を検知しました。'
        );
        notifiedCount++;
      } catch (e) { console.error('返金通知エラー:', e.message); }
    }
    notifiedMap[key] = currentQty;
  });

  if (sheet.getLastRow() > 1) sheet.deleteRows(2, sheet.getLastRow() - 1);
  const newRows = Object.keys(notifiedMap).map(key => {
    const parts = key.split('|');
    return [dateStr, parts[0], parts[1], notifiedMap[key]];
  });
  if (newRows.length) {
    sheet.getRange(2, STERA_REFUND_NOTIFIED_COLS.indexOf('date') + 1, newRows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, newRows.length, STERA_REFUND_NOTIFIED_COLS.length).setValues(newRows);
  }
  return { ok: true, notified: notifiedCount };
}

// "YYYY-MM"の最終日を"YYYY-MM-DD"で返す(例: "2026-08" → "2026-08-31")
function _lastDayOfPeriod_(periodLabel) {
  const parts = String(periodLabel).split('-').map(Number);
  const lastDay = new Date(Date.UTC(parts[0], parts[1], 0)); // 翌月の0日目=当月末日
  return Utilities.formatDate(lastDay, 'UTC', 'yyyy-MM-dd');
}

// 2026-09-08追加。ステラ取り扱い商品の「理論在庫」をチェックシート向けに自動計算する
// (パートナー入力に一切依存しない設計。theft-detection-notes.mdの🔄再設計メモ参照)。
// 直近確定棚卸の期末在庫を起点に、その後の当月納品(inventory_delivery_auto、recorded_at基準)を足し、
// その後のステラ実売上(stera_daily_sales、営業日=AM4:30締めベース。当日分はstera_realtime_todayで補う)を
// 引く。STERA_SALES_MAPPINGのグループ単位(ourProductsが複数ある場合は合算)で1つの理論在庫を返す。
// ?action=getSteraStockEstimate&storeId=... で実行。戻り値は{商品名: 理論在庫数 または null}
// (nullは対象商品の確定棚卸データがまだ無い店舗)。デイリーカウント(手入力)は一切参照しない。
// 「理論在庫」という名称なのは、盗難で実物が減ってもこの数字自体はそれに気づけない
// 理論値でしかないため(2026-09-09、「残り在庫」から改称。関数名・戻り値の形は変更なし)。
// 指定シート1つについて、商品名ごとに直近(最新period_label)の確定棚卸行(期末在庫)を探す。
// getSteraStockEstimateから年またぎフォールバック(下記)のために切り出した(2026-09-12)。
function _latestInvEndStockByProduct_(storeId, sheetId) {
  const invData = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const latestByProduct = {}; // product -> {periodLabel, endStock}
  for (let i = 1; i < invData.length; i++) {
    const r = invData[i];
    if (String(r[idx.store_id]) !== String(storeId)) continue;
    const product = r[idx.product];
    const periodLabel = _invMonthLabelStr(r[idx.period_label], sheetId);
    const endStock = r[idx.end_stock];
    if (endStock === '' || endStock === null || endStock === undefined) continue;
    const existing = latestByProduct[product];
    if (!existing || periodLabel > existing.periodLabel) {
      latestByProduct[product] = { periodLabel, endStock: Number(endStock) };
    }
  }
  return latestByProduct;
}

function getSteraStockEstimate(storeId) {
  if (!storeId) return { error: 'storeIdは必須です' };

  // 年またぎ対応(2026-09-12): その店舗が今年まだ一度も棚卸を送信していない間は現行ファイルに
  // 行が1件も無いため、getLatestConsumptionByCodeと同じ考え方でアーカイブの新しい年から順に
  // フォールバックする(見つかった時点の年のperiodLabelをそのまま使うので、_lastDayOfPeriod_等の
  // 以降の計算は年をまたいでいることを意識しなくてよい)
  let latestByProduct = _latestInvEndStockByProduct_(storeId, INVENTORY_SHEET_ID);
  if (!Object.keys(latestByProduct).length) {
    const archiveYears = Object.keys(INVENTORY_SHEET_ID_ARCHIVE).sort().reverse();
    for (let i = 0; i < archiveYears.length && !Object.keys(latestByProduct).length; i++) {
      latestByProduct = _latestInvEndStockByProduct_(storeId, INVENTORY_SHEET_ID_ARCHIVE[archiveYears[i]]);
    }
  }
  // 新規店舗(まだ一度も棚卸を送信していない、現行ファイル・全アーカイブいずれにも行が無い)の場合、
  // 以降のSTERA_SALES_MAPPINGループはどのグループもmemberInfosが空になり必ずnullを返すだけなのに、
  // それに気づかず日次売上・納品を全アーカイブ年ぶん読みに行ってしまう無駄が起きる(2026-09-12発見、
  // [[feedback_proactive_perf_flagging]]の方針により未使用のまま処理を続けない)。ここで早期returnする。
  if (!Object.keys(latestByProduct).length) {
    const result = {};
    STERA_SALES_MAPPING.forEach(m => { m.ourProducts.forEach(name => { result[name] = null; }); });
    return result;
  }

  const todayBusinessDate = _steraBusinessDateFromDateTime_(
    Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM-dd HH:mm:ss')
  );

  // 各グループのsinceDate(直近確定期間の月末)を先に計算しておく(STERA_SALES_MAPPINGと同じ並び順の配列)。
  // 起点が店舗×グループごとに異なりうるため、日次売上・納品の一括取得(N+1回避)は全グループの
  // 最も古いsinceDateを下限にして1回で済ませる
  const groupSinceDates = STERA_SALES_MAPPING.map(m => {
    const memberInfos = m.ourProducts.map(name => latestByProduct[name]).filter(Boolean);
    if (!memberInfos.length) return null;
    // グループ内で複数の確定期間が混在する場合は、最も新しい期間を起点にする(古い期間を
    // 起点にすると、既に新しい期間の期末在庫に反映済みの納品/売上を二重に差し引く/加算する
    // ことになるため。多少の誤差はあり得るが「目安の理論在庫」として許容する)
    const latestPeriod = memberInfos.reduce((max, info) => info.periodLabel > max ? info.periodLabel : max, memberInfos[0].periodLabel);
    return _lastDayOfPeriod_(latestPeriod); // "YYYY-MM-DD"、この日の営業日終了時点が起点
  });
  const earliestSinceDate = groupSinceDates.filter(Boolean).sort()[0] || null;

  // 納品(inventory_delivery_auto)はrecorded_at(実タイムスタンプ)基準で「起点日より後」を
  // 拾う必要があるため、期間集計用のキャッシュ(_deliveryAutoRowsCached_、recorded_atを持たない)
  // ではなく生シートを直接読む。年またぎ対応: sinceDate〜今日の範囲にまたがる年のファイルを全て読む
  const rangeSheetIds = _steraSheetIdsForRange_(earliestSinceDate, todayBusinessDate);
  const deliveryRows = rangeSheetIds.reduce((rows, sid) => {
    const deliverySheet = getDeliveryAutoSheet(sid);
    const dLastRow = deliverySheet.getLastRow();
    return dLastRow > 1 ? rows.concat(deliverySheet.getRange(2, 1, dLastRow - 1, DELIVERY_AUTO_COLS.length).getValues()) : rows;
  }, []);
  const dsIdx = DELIVERY_AUTO_COLS.indexOf('store_id'), dpIdx = DELIVERY_AUTO_COLS.indexOf('product'),
        dqIdx = DELIVERY_AUTO_COLS.indexOf('qty'), drIdx = DELIVERY_AUTO_COLS.indexOf('recorded_at');

  const dailyRows = rangeSheetIds.reduce((rows, sid) => rows.concat(sheetRows(getSteraDailySheet_(sid), STERA_DAILY_COLS)), []);
  const realtimeToday = _getSteraRealtimeTodayMap_(storeId);

  const result = {};
  STERA_SALES_MAPPING.forEach((m, i) => {
    // グループ内の各商品名について、直近の確定棚卸情報を集める(1つも無ければ対象外=null)
    const memberInfos = m.ourProducts.map(name => latestByProduct[name]).filter(Boolean);
    if (!memberInfos.length) { m.ourProducts.forEach(name => { result[name] = null; }); return; }
    const endStockTotal = memberInfos.reduce((sum, info) => sum + info.endStock, 0);
    const sinceDate = groupSinceDates[i];

    let deliverySince = 0;
    deliveryRows.forEach(row => {
      if (String(row[dsIdx]) !== String(storeId)) return;
      if (m.ourProducts.indexOf(String(row[dpIdx])) < 0) return;
      const recordedAt = row[drIdx];
      const recordedDateStr = recordedAt instanceof Date
        ? Utilities.formatDate(recordedAt, _invSheetTz(), 'yyyy-MM-dd')
        : String(recordedAt).slice(0, 10);
      if (recordedDateStr > sinceDate) deliverySince += Number(row[dqIdx]) || 0;
    });

    const salesSince = dailyRows
      .filter(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(m.prdId) &&
        String(r.date) > sinceDate && String(r.date) <= todayBusinessDate)
      .reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
    // 当日分の速報(stera_realtime_today)は暦日ベースなので、営業日境界(AM4:30)をまたぐ
    // 0:00〜4:29の間だけ二重集計/未集計の誤差が生じ得るが、参考表示のため許容する
    const todaySales = (todayBusinessDate > sinceDate) ? (realtimeToday[m.prdId] || 0) : 0;

    const estimate = endStockTotal + deliverySince - salesSince - todaySales;
    m.ourProducts.forEach(name => { result[name] = estimate; });
  });
  return result;
}

// STERA側が味を区別しないグループ(ourProductsが複数)だけを、表示側(チェックシートの
// 参考在庫欄)がまとめて1行表示できるように返す(2026-09-11追加)。当方の商品同士の対応表
// STERA_SALES_MAPPING自体をフロント側に複製すると、今回のプリングルズ名寄せ漏れと同じ
// 事故が再発するため、単一の情報源(このマッピング)から都度取得させる形にする。
function getSteraProductGroups() {
  return STERA_SALES_MAPPING.filter(m => m.ourProducts.length > 1).map(m => ({ label: m.label, members: m.ourProducts }));
}

// ----------------------------------------------------------------
// 水の盗難検知(客による無断持ち去り対策) 2026-09-09
// ----------------------------------------------------------------
// 「パートナーによる盗難は、ステラ取り扱い商品カテゴリでは想定していない」という2026-09-07の
// 前提は、あくまでスタッフ(パートナー)による盗難の話であって、客による無断持ち去りは
// 別問題だったと判明(2026-09-09)。水は「ドリンク代に相当する」商品(ドリンクマシン非経由・
// 会員かどうか問わず必ずステラ決済が発生する唯一の商品)で、客がドリンクマシン感覚で
// 無断で持ち去るリスクを検知するため、実測(=現場での補充数)の日次カウントを復活させる。
// お菓子類は品目数が多く毎日の全数カウントが非現実的なため対象外のまま。
//
// 【設計方針の転換(2026-09-09)】当初、水専用の独立した保存経路(stera_water_daily_count、
// 「実測本数」入力)で組んだが、以下の理由で撤回し、2026-09-07以前に実在した旧①
// (getChecksheetStockChecks/checkChecksheetStockMismatch)の設計をベースに復活させる方式へ
// 変更した:
// 1. 水の日々の入力は「実測本数(現在庫のスナップショット)」ではなく、他のデイリーカウント対象
//    商品と全く同じ「補充数(現場で棚から出した量)」であるべき——パートナーの入力の考え方を
//    商品ごとに変えると混乱を招く。
// 2. 水を通常のqty入力に戻すと、_checksheetProductColumns経由で自動的に他商品と同じ
//    「残り在庫」(パートナー自身の補充数入力ベース)が表示されるようになり、ステラ実売上ベースの
//    「理論在庫」(盗難があるほど実物と乖離し、表示され続けると士気が下がるとの懸念)を
//    水では使わずに済む——理論在庫表示を無くしたいという要望も、これで自動的に解決する。
// 3. 旧①はチェックシートの入力そのものを比較対象にしていたため、水のqty入力さえ復活すれば
//    このロジック自体は再び正しく機能する(sinceDateが見つからなくなる問題は、あくまで
//    「水のqty入力自体が無くなった」ことが原因であって、設計そのものの欠陥ではなかった)。
// 閾値は絶対3個以上・割合30%以上(旧①は絶対2個)、かつ「2回連続」の待機は行わず1回検知で
// 即時通知に変更(ユーザー決定、2026-09-09——監視カメラ映像の保存期間(概ね7日)内に
// ステラの購入履歴と照合できるよう、速報性を優先する)。
const WATER_STOCK_MISMATCH_ABS_THRESHOLD = 3;
const WATER_STOCK_MISMATCH_PCT_THRESHOLD = 0.3;

// 2026-10-05: 盗難疑い通知をいったん停止(ユーザー指示)。判定が正しいかを現地の状況と突き合わせて
// 実証できておらず、千種で「補充24個／ステラ実売上0個」のような異常値の通知が出ていたため。
// 計算・チェックポイント更新はそのまま続け(再開時にcarryOverが途切れないように)、LINE WORKSへの
// 送信だけを止めている。trueに戻してデプロイすれば元通り通知される。
const WATER_STOCK_MISMATCH_NOTIFY_ENABLED = false;

// 水の盗難検知の対象外店舗(2026-09-11追加)。水のみ扱う店舗をステラ上では個別公開せず
// 「全店舗まとめて1店舗」として扱う運用があり、該当店舗はステラのshop状態が非公開(draft)の
// ままになるため、当ロジックの前提(「その店舗のステラ実売上」が個別に取得できる)が成立しない
// (実例: 鶴舞店=tsurumai、shp_f5798582c7e7d425309057dのstatusがdraft/activeTime nullと判明)。
// このため対象店舗では「補充はあるのにステラ実売上が常に0」という誤検知が構造的に起き続ける。
// 対象はユーザーから今後追加指示がある想定なので、配列に追加するだけで除外できるようにしておく。
// 2026-09-11追記: ユーザー指示により赤塚・常滑・布袋・新瑞橋・幸田・豊田・木曽岬を追加
// (いずれも水のみ扱う「全店舗まとめて1店舗」運用の対象店舗、鶴舞と同様の理由)。
// 2026-10-05追記: 水をステラではなく店内の自販機で販売している店舗も、ステラ実売上が構造的に0になるため
// 対象外にする(ユーザー確認: 千種・ささしまライブ・神沢に自販機あり。鶴舞は自販機ではなく上記の理由で除外済み)。
// 千種で「補充24／ステラ実売上0」の誤報が出て判明(直近90日のステラでの水の売上が0日)。
const WATER_STOCK_MISMATCH_EXCLUDED_STORES = [
  'tsurumai', 'akatsuka', 'tokoname', 'hotei', 'aratamabashi', 'toyota', 'kisomisaki',
  'chikusa', 'sasashima', 'kamisawa', // 自販機で販売(2026-10-05)
  // 2026-10-05: 幸田(kouta)は除外を解除(ユーザー確認)。直近90日でステラでの水の売上が67日あり、
  // 個別に実売上が取れているため除外する理由が無かった
];

// 盗難検知①-補助: 日またぎ取りこぼし対策のチェックポイント。従来はsinceDate(前回入力日)を
// 比較期間から除外していたため、「前回入力した"時刻"〜その日の24時」の実売上がどのチェックにも
// 一度も含まれない空白になっていた。対策: チェックのたびに「その日の実売上をどこまで数えたか
// (=stera_realtime_todayの累計値)」をチェックポイントとして記録しておき、翌日以降のチェックで
// 前回のsinceDateが確定値(stera_daily_sales、CSV取込み後)になっていたら、その日の確定合計から
// チェックポイントを差し引いた「取りこぼし分」をcarryOverとして繰り越して回収する。
// (2026-09-07に一度コード参照だけ削除されたが、シート自体は残っていたため今回復活させた)
const SHEET_STOCK_MISMATCH_CHECKPOINT = 'stock_mismatch_checkpoint';
const STOCK_MISMATCH_CHECKPOINT_COLS = ['store_id', 'prd_id', 'checkpoint_date', 'checkpoint_qty'];

// sheetId省略時は現行ファイル。年またぎ対応(2026-09-12)で他のgetXxxSheet系と同じパターンにする——
// checkWaterStockMismatchがsinceDateの年に応じて過去分の読み取りにも使う
function _getStockMismatchCheckpointSheet_(sheetId) {
  const ss = SpreadsheetApp.openById(sheetId || INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName(SHEET_STOCK_MISMATCH_CHECKPOINT) || ss.insertSheet(SHEET_STOCK_MISMATCH_CHECKPOINT);
  ensureHeaders(sheet, STOCK_MISMATCH_CHECKPOINT_COLS);
  return sheet;
}

// 通知の重複送信防止(2026-09-22追加)。チェックシートの数量入力はデバウンス(3秒)はあるものの、
// 実際にボトルを1本ずつ数えながら「＋1」を3秒より間隔を空けてタップするような入力の仕方をすると、
// 数え終わる前の途中の値(1個、2個…)の時点でそれぞれ独立してcheckWaterStockMismatchが発火し、
// 同じ根本原因(sinceDate)についてLINE WORKSへ何度も通知が飛んでしまうことが実際に起きた
// (桜山店で6回連続実行・複数回通知)。store_id×prd_idにつき「直近どのsinceDate・方向(盗難疑い/
// 売上超過)で通知済みか」を1行だけ保持し、同じsinceDate・同じ方向の間は再通知しないようにする。
// sinceDateが進む(=新しい入力があり比較期間が動く)か、方向が変わればまた通知される。
const SHEET_STOCK_MISMATCH_NOTIFIED = 'stock_mismatch_notified';
const STOCK_MISMATCH_NOTIFIED_COLS = ['store_id', 'prd_id', 'since_date', 'direction'];

function _getStockMismatchNotifiedSheet_() {
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheet = ss.getSheetByName(SHEET_STOCK_MISMATCH_NOTIFIED) || ss.insertSheet(SHEET_STOCK_MISMATCH_NOTIFIED);
  ensureHeaders(sheet, STOCK_MISMATCH_NOTIFIED_COLS);
  return sheet;
}

function _hasNotifiedStockMismatch_(rows, storeId, prdId, sinceDate, direction) {
  return rows.some(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(prdId) &&
    String(r.since_date) === sinceDate && String(r.direction) === direction);
}

// existingRowsは呼び出し側で事前に取得済みの全行(N+1回避、チェックポイントと同じパターン)。
function _recordStockMismatchNotified_(existingRows, storeId, prdId, sinceDate, direction) {
  const map = {};
  existingRows.forEach(r => { map[r.store_id + '|' + r.prd_id] = [r.store_id, r.prd_id, r.since_date, r.direction]; });
  map[storeId + '|' + prdId] = [storeId, prdId, sinceDate, direction];
  const rows = Object.values(map);
  const sheet = _getStockMismatchNotifiedSheet_();
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, STOCK_MISMATCH_NOTIFIED_COLS.length).clearContent();
  if (rows.length) {
    // since_dateも他の日付文字列列と同じくSheetsの自動日付変換を避けるためプレーンテキスト固定する
    // (checkpoint_dateで実際に起きた不具合と同型の事故を未然に防ぐ)
    sheet.getRange(2, STOCK_MISMATCH_NOTIFIED_COLS.indexOf('since_date') + 1, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, rows.length, STOCK_MISMATCH_NOTIFIED_COLS.length).setValues(rows);
  }
}

// sinceDateの「打ち切られた残り」を確定値から回収するcarryOverを計算する。dailyRows/checkpointRowsは
// 呼び出し側で事前に全件取得済みの配列を渡すこと(N+1回避)。
function _stockMismatchCarryOverFromRows_(dailyRows, checkpointRows, storeId, prdId, sinceDate) {
  const checkpoint = checkpointRows.find(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(prdId));
  if (!checkpoint) return 0;
  // 2026-09-22修正: checkpoint_dateは"yyyy-MM-dd"のプレーン文字列で書き込んでいるつもりだったが、
  // 書き込み側でsetNumberFormat('@')を掛けていなかったため、Sheetsが日付型セルへ自動変換していた
  // (CLAUDE.md記載の既知の落とし穴と同型)。読み込むとDate型で返ってくるため、
  // String(dateオブジェクト)は常に"yyyy-MM-dd"と一致せず、carryOverが常に0になっていた
  // (実際に大塚駅南口の水で確認・再現した)。Date型/文字列型どちらで来ても比較できるよう正規化する。
  const checkpointDateStr = checkpoint.checkpoint_date instanceof Date
    ? Utilities.formatDate(checkpoint.checkpoint_date, _invSheetTz(), 'yyyy-MM-dd')
    : String(checkpoint.checkpoint_date);
  if (checkpointDateStr !== sinceDate) return 0;
  const sinceDateRows = dailyRows.filter(r => String(r.date) === sinceDate);
  if (!sinceDateRows.length) return 0; // まだCSV未取込み(確定していない)。次回以降に回収する
  const fullQty = sinceDateRows
    .filter(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(prdId))
    .reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
  return Math.max(0, fullQty - Number(checkpoint.checkpoint_qty || 0));
}

// 複数商品分のチェックポイント更新をまとめて1回のシート書き込みで反映する(N+1回避)。
// existingRowsは呼び出し側で事前に取得済みのチェックポイント全行。
function _batchUpsertStockMismatchCheckpoints_(existingRows, updates) {
  const map = {};
  existingRows.forEach(r => { map[r.store_id + '|' + r.prd_id] = [r.store_id, r.prd_id, r.checkpoint_date, r.checkpoint_qty]; });
  updates.forEach(u => { map[u.storeId + '|' + u.prdId] = [u.storeId, u.prdId, u.dateStr, u.qty]; });
  const rows = Object.values(map);
  const sheet = _getStockMismatchCheckpointSheet_();
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, STOCK_MISMATCH_CHECKPOINT_COLS.length).clearContent();
  if (rows.length) {
    // checkpoint_dateが"yyyy-MM-dd"に見えるとSheetsが日付型セルへ自動変換してしまうため、
    // 他の日付文字列列と同じくプレーンテキスト固定してから書き込む(2026-09-22修正)
    sheet.getRange(2, STOCK_MISMATCH_CHECKPOINT_COLS.indexOf('checkpoint_date') + 1, rows.length, 1).setNumberFormat('@');
    sheet.getRange(2, 1, rows.length, STOCK_MISMATCH_CHECKPOINT_COLS.length).setValues(rows);
  }
}

// チェックシートで水(補充数)を入力するたびに(デバウンス経由で)呼ばれる。productがSTERA_SALES_MAPPING
// に載っていない商品なら{skipped:'not_tracked'}を返すだけで無害(水以外のデイリーカウント項目でも
// 安全に呼べる設計、旧①のcheckChecksheetStockMismatchを踏襲)。
// ?action=checkWaterStockMismatch(POST、{storeId, product})で実行。
function checkWaterStockMismatch(storeId, product) {
  if (!storeId || !product) return { error: 'storeId/productは必須です' };
  if (WATER_STOCK_MISMATCH_EXCLUDED_STORES.indexOf(storeId) >= 0) return { ok: true, skipped: 'excluded_store' };
  const group = STERA_SALES_MAPPING.find(m => m.ourProducts.indexOf(product) >= 0);
  if (!group) return { ok: true, skipped: 'not_tracked' }; // 盗難検知の対象商品ではない

  const periods = getChecksheetData(storeId);
  const allDays = {};
  periods.forEach(p => Object.keys(p.data || {}).forEach(dayKey => {
    allDays[dayKey] = Object.assign(allDays[dayKey] || {}, p.data[dayKey]);
  }));
  const today = Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM-dd');
  const yesterday = Utilities.formatDate(new Date(Date.now() - 86400000), _invSheetTz(), 'yyyy-MM-dd');
  const itemKeys = group.ourProducts.map(name => 'prod:' + name);

  const priorDays = Object.keys(allDays).filter(d => d < today).sort().reverse();
  let sinceDate = null;
  for (let i = 0; i < priorDays.length; i++) {
    const dayData = allDays[priorDays[i]];
    if (itemKeys.some(k => dayData[k] !== undefined && dayData[k] !== '' && dayData[k] !== null)) {
      sinceDate = priorDays[i];
      break;
    }
  }
  if (!sinceDate) return { ok: true, skipped: 'no_prior_entry' }; // 今回が初回入力、比較対象が無い

  // 補充量(inputQty)とステラ実売上(steraQty)を同じ「sinceDate(除く)〜当日(含む)」の期間で揃える。
  // stera_realtime_today(当日速報)を含めるので、毎日連続入力(間隔1日)でも比較期間が空にならない。
  let inputQty = 0;
  Object.keys(allDays).forEach(dayKey => {
    if (!(dayKey > sinceDate && dayKey <= today)) return;
    itemKeys.forEach(k => { inputQty += Number(allDays[dayKey][k]) || 0; });
  });

  // 年またぎ対応(2026-09-12): sinceDate〜yesterdayの範囲が年をまたぐ場合(12月末に最後の入力があり、
  // 年明けに次の入力があったケース)、stera_daily_salesは範囲内の各年のファイルを合算して読む。
  // チェックポイントは「今回の更新」は必ず現行ファイルへ書く(通常通り)が、sinceDateがちょうど
  // 旧年の日付の場合に限り、carryOver判定のためだけ旧ファイル側の既存チェックポイントも見に行く
  // (旧ファイルが「現行」だった当時に書かれたものなので、書き込み先の現行ファイルには無い)。
  const dailySheetIds = _steraSheetIdsForRange_(sinceDate, yesterday);
  const dailyRows = dailySheetIds.reduce((rows, sid) => rows.concat(sheetRows(getSteraDailySheet_(sid), STERA_DAILY_COLS)), []);
  const checkpointRowsCurrent = sheetRows(_getStockMismatchCheckpointSheet_(), STOCK_MISMATCH_CHECKPOINT_COLS);
  const sinceDateSheetId = _inventorySheetIdForPeriod_(sinceDate);
  const checkpointRowsForLookup = sinceDateSheetId === INVENTORY_SHEET_ID
    ? checkpointRowsCurrent
    : checkpointRowsCurrent.concat(sheetRows(_getStockMismatchCheckpointSheet_(sinceDateSheetId), STOCK_MISMATCH_CHECKPOINT_COLS));
  const carryOver = _stockMismatchCarryOverFromRows_(dailyRows, checkpointRowsForLookup, storeId, group.prdId, sinceDate);
  const rangeQty = dailyRows
    .filter(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(group.prdId) &&
      String(r.date) > sinceDate && String(r.date) <= yesterday)
    .reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
  const todayRealtimeQty = _getSteraRealtimeTodayMap_(storeId)[group.prdId] || 0;
  const steraQty = carryOver + rangeQty + todayRealtimeQty;
  // チェックポイントの書き込み(upsert)は常に現行ファイルのみが対象(既存分もcheckpointRowsCurrentのみ渡す)——
  // 旧ファイル側のチェックポイントは読み取り専用のまま残し、書き込みで新ファイルへ混ぜ込まない
  _batchUpsertStockMismatchCheckpoints_(checkpointRowsCurrent, [{ storeId, prdId: group.prdId, dateStr: today, qty: todayRealtimeQty }]);

  const diff = inputQty - steraQty;
  const overAbsolute = diff >= WATER_STOCK_MISMATCH_ABS_THRESHOLD;
  const overPct = inputQty > 0 ? (diff / inputQty) >= WATER_STOCK_MISMATCH_PCT_THRESHOLD : diff > 0;
  const thresholdMet = overAbsolute && overPct;
  const notifiedRows = sheetRows(_getStockMismatchNotifiedSheet_(), STOCK_MISMATCH_NOTIFIED_COLS);
  let notified = false;
  if (WATER_STOCK_MISMATCH_NOTIFY_ENABLED && thresholdMet && !_hasNotifiedStockMismatch_(notifiedRows, storeId, group.prdId, sinceDate, 'theft')) {
    try {
      sendStockBotNotification_(
        '【在庫差異検知・盗難疑い】' + _storeIdLabel_(storeId) + '・' + group.label +
        'で在庫差異(補充' + inputQty + '個／ステラ実売上' + steraQty + '個、差' + diff + '個)を検知しました。' +
        '(' + sinceDate + '〜本日分)。監視カメラ映像とステラの購入履歴を突き合わせて確認してください。'
      );
      notified = true;
      _recordStockMismatchNotified_(notifiedRows, storeId, group.prdId, sinceDate, 'theft');
    } catch (e) { console.error('水の盗難疑い通知エラー:', e.message); }
  }

  // 逆方向(ステラ実売上が補充数を上回る=売上超過)の通知は2026-09-19に追加したが、2026-10-01に廃止。
  // 入力は「補充数」だけで補充は在庫が減った時だけ行う運用のため、補充0の日に売れるだけで必ず
  // 閾値を超え(大塚駅南口: 補充0／実売上3など)、数え間違い等の本当の異常と区別できなかった。
  // 棚卸表の本格始動後に「前回在庫+補充-売上≠現在在庫」の形で取り入れ直す予定。

  return {
    ok: true, sinceDate, throughDate: today, inputQty, steraQty, diff, carryOver, thresholdMet, notified,
  };
}

// 2026-09-22追加: checkWaterStockMismatchと全く同じ計算過程を、書き込み(チェックポイント更新)も
// 通知送信も一切行わずに丸ごと可視化するための調査専用関数。実際の通知内容(steraQtyの内訳等)が
// 直感と合わないという指摘があり、原因の切り分けに内部状態(sinceDate判定・carryOver・range内訳・
// 当日速報の各値)を1回で見られる手段が無かったため追加した。GETの読み取り専用アクションなので
// 何度呼んでも本番データに影響しない。?action=_debugWaterStockMismatch&storeId=...&product=... で実行。
// 2026-10-05追加: 店舗のステラ実売上が「そもそも取り込まれているか」を調べる調査専用関数(読み取りのみ)。
// 千種で「補充24／ステラ実売上0」の通知が出た件の切り分け用。_debugWaterStockMismatch_は直近の
// 比較期間しか見ないため、長い期間の日ごとの売上・補充入力と、同じエリアの他店舗の売上日数を並べて返す。
// ?action=_debugSteraSalesHistory&storeId=...&product=水&days=60 で実行。
function _debugSteraSalesHistory_(storeId, product, days) {
  if (!storeId || !product) return { error: 'storeId/productは必須です' };
  const group = STERA_SALES_MAPPING.find(m => m.ourProducts.indexOf(product) >= 0);
  if (!group) return { ok: true, skipped: 'not_tracked' };
  const n = Math.min(Number(days) || 60, 180);
  const from = Utilities.formatDate(new Date(Date.now() - n * 86400000), _invSheetTz(), 'yyyy-MM-dd');
  const rows = sheetRows(getSteraDailySheet_(), STERA_DAILY_COLS)
    .filter(r => String(r.prd_id) === String(group.prdId) && String(r.date) >= from);
  const salesByDay = {};
  rows.filter(r => String(r.store_id) === String(storeId))
    .forEach(r => { salesByDay[r.date] = (salesByDay[r.date] || 0) + (Number(r.qty) || 0); });
  const area = Object.keys(AREA_STORES).find(a => AREA_STORES[a].indexOf(storeId) >= 0);
  const areaSaleDays = {};
  (AREA_STORES[area] || []).forEach(id => { areaSaleDays[id] = 0; });
  const seen = {};
  rows.forEach(r => {
    if (!(r.store_id in areaSaleDays)) return;
    const k = r.store_id + '|' + r.date;
    if (!seen[k]) { seen[k] = true; areaSaleDays[r.store_id]++; }
  });
  const inputByDay = {};
  getChecksheetData(storeId).forEach(p => Object.keys(p.data || {}).forEach(dayKey => {
    if (dayKey < from) return;
    group.ourProducts.forEach(name => {
      const v = p.data[dayKey]['prod:' + name];
      if (v !== undefined && v !== '' && v !== null) inputByDay[dayKey] = (inputByDay[dayKey] || 0) + (Number(v) || 0);
    });
  }));
  const latestDate = rows.reduce((m, r) => (String(r.date) > m ? String(r.date) : m), '');
  return {
    ok: true, storeId, product, prdId: group.prdId, from, latestImportedDate: latestDate,
    salesByDay, salesTotal: Object.values(salesByDay).reduce((a, b) => a + b, 0),
    inputByDay, inputTotal: Object.values(inputByDay).reduce((a, b) => a + b, 0),
    area, areaSaleDays,
    excluded: WATER_STOCK_MISMATCH_EXCLUDED_STORES.indexOf(storeId) >= 0,
  };
}

function _debugWaterStockMismatch_(storeId, product) {
  if (!storeId || !product) return { error: 'storeId/productは必須です' };
  const group = STERA_SALES_MAPPING.find(m => m.ourProducts.indexOf(product) >= 0);
  if (!group) return { ok: true, skipped: 'not_tracked' };

  const periods = getChecksheetData(storeId);
  const allDays = {};
  periods.forEach(p => Object.keys(p.data || {}).forEach(dayKey => {
    allDays[dayKey] = Object.assign(allDays[dayKey] || {}, p.data[dayKey]);
  }));
  const today = Utilities.formatDate(new Date(), _invSheetTz(), 'yyyy-MM-dd');
  const yesterday = Utilities.formatDate(new Date(Date.now() - 86400000), _invSheetTz(), 'yyyy-MM-dd');
  const itemKeys = group.ourProducts.map(name => 'prod:' + name);

  const priorDays = Object.keys(allDays).filter(d => d < today).sort().reverse();
  let sinceDate = null;
  for (let i = 0; i < priorDays.length; i++) {
    const dayData = allDays[priorDays[i]];
    if (itemKeys.some(k => dayData[k] !== undefined && dayData[k] !== '' && dayData[k] !== null)) {
      sinceDate = priorDays[i];
      break;
    }
  }
  if (!sinceDate) return { ok: true, skipped: 'no_prior_entry', allInputDays: Object.keys(allDays).sort() };

  const inputByDay = {};
  Object.keys(allDays).forEach(dayKey => {
    if (!(dayKey > sinceDate && dayKey <= today)) return;
    let qty = 0;
    itemKeys.forEach(k => { qty += Number(allDays[dayKey][k]) || 0; });
    if (qty) inputByDay[dayKey] = qty;
  });
  const inputQty = Object.values(inputByDay).reduce((a, b) => a + b, 0);

  const dailySheetIds = _steraSheetIdsForRange_(sinceDate, yesterday);
  const dailyRows = dailySheetIds.reduce((rows, sid) => rows.concat(sheetRows(getSteraDailySheet_(sid), STERA_DAILY_COLS)), []);
  const checkpointRowsCurrent = sheetRows(_getStockMismatchCheckpointSheet_(), STOCK_MISMATCH_CHECKPOINT_COLS);
  const sinceDateSheetId = _inventorySheetIdForPeriod_(sinceDate);
  const checkpointRowsForLookup = sinceDateSheetId === INVENTORY_SHEET_ID
    ? checkpointRowsCurrent
    : checkpointRowsCurrent.concat(sheetRows(_getStockMismatchCheckpointSheet_(sinceDateSheetId), STOCK_MISMATCH_CHECKPOINT_COLS));
  const checkpointRow = checkpointRowsForLookup.find(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(group.prdId));
  const sinceDateConfirmedRows = dailyRows.filter(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(group.prdId) && String(r.date) === sinceDate);
  const carryOver = _stockMismatchCarryOverFromRows_(dailyRows, checkpointRowsForLookup, storeId, group.prdId, sinceDate);
  const rangeRows = dailyRows.filter(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(group.prdId) &&
    String(r.date) > sinceDate && String(r.date) <= yesterday);
  const rangeByDay = {};
  rangeRows.forEach(r => { rangeByDay[r.date] = (rangeByDay[r.date] || 0) + (Number(r.qty) || 0); });
  const rangeQty = rangeRows.reduce((sum, r) => sum + (Number(r.qty) || 0), 0);
  const realtimeRows = sheetRows(getSteraRealtimeSheet_(), STERA_REALTIME_COLS).filter(r => String(r.store_id) === String(storeId) && String(r.prd_id) === String(group.prdId));
  const todayRealtimeQty = _getSteraRealtimeTodayMap_(storeId)[group.prdId] || 0;
  const steraQty = carryOver + rangeQty + todayRealtimeQty;

  return {
    ok: true, storeId, product, prdId: group.prdId,
    today, yesterday, sinceDate,
    inputByDay, inputQty,
    checkpointRow: checkpointRow || null,
    sinceDateConfirmedRows,
    carryOver, rangeByDay, rangeQty,
    realtimeRows, todayRealtimeQty,
    steraQty, diff: inputQty - steraQty, reverseDiff: steraQty - inputQty,
  };
}

// stera_daily_salesにdateStr当日の行が1件でもあれば、その日はCSV取込み済み(確定)とみなす
// (_seedSteraDailyFromRealtimeRollover_専用、日付ロールオーバー時に1回だけ呼ばれる低頻度パスなので
// 都度シートを読んでも問題ない)。年またぎ対応(2026-09-12): dateStrは常に「昨日」(日付ロールオーバー
// の対象日)なので、1年に1回・12/31→1/1の切り替わりでだけ旧ファイル側を見る必要がある
function _hasSteraDailyDataForDate_(dateStr) {
  return sheetRows(getSteraDailySheet_(_inventorySheetIdForPeriod_(dateStr)), STERA_DAILY_COLS).some(r => String(r.date) === dateStr);
}

// 2026-09-08、盗難検知①(チェックシート入力時の「前回入力からの実売上」表示・自動通知、
// getChecksheetStockChecks/checkChecksheetStockMismatch)は廃止した。ステラ取り扱い商品の
// デイリーカウント入力自体を廃止した(getSteraStockEstimate参照)ため、比較起点(sinceDate)を
// チェックシート入力から求める設計が成立しなくなったことに加え、パートナーによる盗難は
// このカテゴリでは想定していないと確定したため(theft-detection-notes.mdの🔄再設計メモ参照)。
// 旧実装が使っていたstock_mismatch_checkpoint/stock_mismatch_pendingの各シートは、
// 過去データの記録として残したままコード側の参照だけ削除した(シート自体は削除していない)。

// ----------------------------------------------------------------
// 盗難検知②: 月次バックストップ(消費量とステラ月間売上数量の突き合わせ) 2026-07-31
// ----------------------------------------------------------------
// パートナーがチェックシートに触れない期間があっても、棚卸完了のたびに必ず全対象商品分をカバーする
// 最後の安全網。パートナー向けindex.htmlには一切表示しない(この店舗タブはバックエンド側のみ)。
// buildSalesCategoryCostRatioと同じ店舗タブ・同じSTERA_SALES_MAPPINGを使うが、売上データの取得元が
// 違う点に注意——buildSalesCategoryCostRatioは使い捨てタブ「ステラ注文詳細」(都度まるごとインポート)
// を読むが、こちらは蓄積型のstera_daily_salesを月間分合計する(①の日次照会と同じ関数を再利用)。
// ?action=buildStockCheckMonthly&storeId=shibuya&periodLabel=2026-07 で実行。
// 2026-09-07、固定値(21)をやめ動的計算にした——buildSalesCategoryCostRatioのstartColと同じ
// 理由(基準値・発注数列の追加時にこの数値が更新されずズレて他列を壊す不具合があった)。
// 販売品類原価率ブロック(2列: ステラ売上・原価率)の直後(間隔なし)に配置する。
const STOCK_CHECK_START_COL = STORE_INVENTORY_HEADERS_JA.length + 1 + 2;
// 商品グループ名(m.label)の列を先頭に持つ(2026-09-05追加、経緯は下記参照)。
// 2026-09-13、ユーザー指摘により行の対応関係を変更: 従来はSTERA_SALES_MAPPING順(8グループ)に
// 上から詰めて書いており、隣接するA〜Q列のメイン商品一覧(全ベンダー・全商品、行数も並び順も別)
// とは行番号がたまたま重なっているだけで対応していなかった(ラベルが無いと「同じ行に写っている
// アペックスの原料の数量か？」と誤解される事故が2026-09-05に発覚し、ラベル列で応急対応していた)。
// 今回、各グループの代表商品(ourProducts[0])がメイン商品一覧のどの行にいるかを毎回引き直し、
// その行に直接書き込む方式に変更した——メイン商品一覧は月ごとにその月報告のあった商品だけを
// order順で並べ直す作りなので行番号は月によって変わるが、"同じ行=同じ商品"を保証できる。
// 複数商品を合算するグループ(レディーボーデン各種・プリングルス各種)は代表商品1つの行に揃える
// (ユーザー確定、2026-09-13)。代表商品がその月の一覧に無い(棚卸未報告等)場合は書き込み先が
// 無いためそのグループはスキップする(戻り値のskippedで確認可能)。
const STOCK_CHECK_HEADERS = ['商品(ステラ突合対象)', 'ステラ数量(月間)', '差異(消費量-処分数量-ステラ数量)', 'メモ(手入力可)'];
// 年またぎ対応(2026-09-12): periodLabelの年からファイルを解決する。getSteraDailyTotal_は
// 自身で日付範囲から対象ファイルを解決する(_steraSheetIdsForRange_)ため呼び出し側の変更不要。
function buildStockCheckMonthly(storeId, periodLabel) {
  if (!storeId) return { error: 'storeIdは必須です' };
  if (!periodLabel) return { error: 'periodLabelは必須です（例: 2026-07）' };

  const sheetId = _inventorySheetIdForPeriod_(periodLabel);
  const invData = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const consumptionByProduct = {}, disposedByProduct = {};
  invData.slice(1).forEach(r => {
    if (String(r[idx.store_id]) !== String(storeId)) return;
    if (_invMonthLabelStr(r[idx.period_label], sheetId) !== String(periodLabel)) return;
    consumptionByProduct[r[idx.product]] = Number(r[idx.consumption]) || 0;
    disposedByProduct[r[idx.product]] = Number(r[idx.disposed_qty]) || 0;
  });

  // "YYYY-MM-00"/"YYYY-MM-32"は実在しない日付だが、文字列比較上は必ずその月の1日より前/末日より後に
  // なるため、月初・月末を求めるための日付計算をせずに範囲指定できる(getSteraDailyTotal_は文字列比較のみ)
  const fromDateExclusive = periodLabel + '-00';
  const toDateInclusive = periodLabel + '-32';

  const ss = SpreadsheetApp.openById(sheetId);
  const storeName = _storeNames_()[storeId] || storeId;
  // buildStoreInventorySheetと同じ理由(新規店舗の初回送信時、saveInventorySnapshotから並行
  // 発火する複数リクエストがタブ作成で競合しうる)でここも同じフォールバックを入れる。
  let sheet = ss.getSheetByName(storeName);
  if (!sheet) {
    try {
      sheet = ss.insertSheet(storeName);
    } catch (e) {
      sheet = ss.getSheetByName(storeName);
      if (!sheet) throw e;
    }
  }
  // このperiodLabelのブロックがシート上のどこにあるか(一番上とは限らない)を、位置でなく内容
  // (A列の期間表示)で探す(2026-09-13、_findPeriodBlockRange_参照——過去月を狙って直せるように
  // 「一番上のブロックのみ」前提だった旧チェックを置き換えた)。見つからなければ何もしない。
  const block = _findPeriodBlockRange_(sheet, periodLabel);
  if (!block) {
    return { ok: true, skipped: 'period_block_not_found', store: storeName, period: periodLabel };
  }
  // 代表商品(m.ourProducts[0])→行番号、の対応表をこのブロック範囲から作る。商品名列(C列)の
  // 位置はSTORE_INVENTORY_HEADERS_JAの並びから動的に求める(列追加でズレても追従できるように)。
  const productNameCol = STORE_INVENTORY_HEADERS_JA.indexOf('商品名') + 1;
  const rowNumByProduct = {};
  const productNames = sheet.getRange(block.startRow, productNameCol, block.endRow - block.startRow + 1, 1).getValues().map(r => r[0]);
  productNames.forEach((name, i) => { if (name) rowNumByProduct[name] = block.startRow + i; });

  // 確認状況は管理者が手入力するメモなので、再実行のたびに消してしまわないよう既存値を読んでおく。
  // 行番号ではなく商品グループ名(ラベル)で引き継ぐ——行位置は今回の変更で月ごと・実行ごとに
  // 動きうるため、位置ベースだと簡単に取り違える。読んだ後、この範囲を一旦クリアしてから、
  // 新しい行位置に書き直す(そうしないと、グループの代表行が変わった場合に古い位置のラベル・
  // 数値が消えずゴミとして残る)。クリア範囲は必ずこのブロック自身(block.endRow)まで——
  // 2026-09-13、任意の(一番上とは限らない)ブロックへ書けるようにしたため、ブロックより下に
  // はみ出すと1つ過去の(隣接する)期間ブロックを壊してしまう。以前の「固定8行だった名残の
  // クリーンアップ」目的の余分な範囲は、隣ブロックを壊すリスクの方が大きいため廃止した。
  const scanRowCount = block.endRow - block.startRow + 1;
  const existingStatusByLabel = {};
  if (scanRowCount > 0) {
    sheet.getRange(block.startRow, STOCK_CHECK_START_COL, scanRowCount, STOCK_CHECK_HEADERS.length).getValues()
      .forEach(r => { if (r[0]) existingStatusByLabel[r[0]] = r[3]; });
    sheet.getRange(block.startRow, STOCK_CHECK_START_COL, scanRowCount, STOCK_CHECK_HEADERS.length).clearContent();
    sheet.getRange(block.startRow, STOCK_CHECK_START_COL, scanRowCount, STOCK_CHECK_HEADERS.length).setBackground(null);
  }

  sheet.getRange(1, STOCK_CHECK_START_COL, 1, STOCK_CHECK_HEADERS.length).setValues([STOCK_CHECK_HEADERS]);

  const skipped = [];
  let writtenCount = 0;
  const steraStopped = _steraPeriodIncomplete_(periodLabel);
  STERA_SALES_MAPPING.forEach(m => {
    const representative = m.ourProducts[0];
    const row = rowNumByProduct[representative];
    if (!row) { skipped.push(m.label); return; }
    const hasConsumption = m.ourProducts.some(name => consumptionByProduct[name] !== undefined);
    const netConsumption = m.ourProducts.reduce((sum, name) =>
      sum + (consumptionByProduct[name] || 0) - (disposedByProduct[name] || 0), 0);
    const status = existingStatusByLabel[m.label] || '';
    if (steraStopped) {
      sheet.getRange(row, STOCK_CHECK_START_COL, 1, STOCK_CHECK_HEADERS.length).setValues([[m.label, STERA_STOPPED_LABEL, '', status]]);
      sheet.getRange(row, STOCK_CHECK_START_COL, 1, STOCK_CHECK_HEADERS.length).setBackground(STORE_INV_COLOR_GREEN);
      writtenCount++;
      return;
    }
    const steraQty = getSteraDailyTotal_(storeId, m.prdId, fromDateExclusive, toDateInclusive);
    const diff = hasConsumption ? netConsumption - steraQty : '';
    sheet.getRange(row, STOCK_CHECK_START_COL, 1, STOCK_CHECK_HEADERS.length).setValues([[m.label, steraQty, diff, status]]);
    // ステラ関連ブロックは緑(2026-09-07、ユーザー確定の店舗タブ配色ルール。[[_applyStoreInventoryColColors_]]参照)
    sheet.getRange(row, STOCK_CHECK_START_COL, 1, STOCK_CHECK_HEADERS.length).setBackground(STORE_INV_COLOR_GREEN);
    writtenCount++;
  });

  return { ok: true, store: storeName, period: periodLabel, rows: writtenCount, skipped: skipped, steraStopped: steraStopped };
}

// 盗難検知②月次バックストップの「翌月1日朝」再実行(2026-09-06追加、ユーザー要望)。
// 棚卸完了時点の自動反映(buildStockCheckMonthly)は、その時点でstera_daily_salesにまだ
// 反映されていない直近日数分のステラ売上を含められず、差異が実際より大きく出ることがある。
// 日次インポート(毎朝6:03、前日=前月末日分までを確定取込み)が前月分を確実に取り込み終えた後の
// 翌月1日朝(8:00、余裕を見て6:03より後)に、前月分を対象へ棚卸提出済みの全店舗をまとめて
// 再計算することで、完全なステラ月間売上数量に基づく最終的な差異を月初に確定させる。
// 2026-09-07、原価率(buildSalesCategoryCostRatio)もこの月次トリガーに相乗りさせた——
// 手動CSVインポート運用が現実的に続かないとのユーザー指摘を受け、データ元をstera_daily_sales
// (自動蓄積)に切り替えたことで同じ仕組みに乗せられるようになったため。
// 年またぎ対応(2026-09-12): 1月1日にこのトリガーが「前月」=去年12月分を計算しようとするケースが
// 実際に発生する。periodLabelの年から参照先ファイルを解決しないと、ファイル切り替え後は現行(新年)
// ファイルの空データを見て対象店舗0件のまま何もしなくなってしまう。
function runMonthlyStockCheckBackstop() {
  const now = new Date();
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const periodLabel = Utilities.formatDate(prevMonthDate, _invSheetTz(), 'yyyy-MM');
  const sheetId = _inventorySheetIdForPeriod_(periodLabel);

  const invData = _inventoryLogRowsCached_(sheetId);
  const idx = {};
  INVENTORY_COLS.forEach((c, i) => { idx[c] = i; });
  const storeIds = new Set();
  for (let i = 1; i < invData.length; i++) {
    const r = invData[i];
    if (_invMonthLabelStr(r[idx.period_label], sheetId) === periodLabel) storeIds.add(String(r[idx.store_id]));
  }

  const results = [];
  storeIds.forEach(storeId => {
    try {
      results.push(Object.assign({ storeId }, buildStockCheckMonthly(storeId, periodLabel)));
    } catch (e) {
      results.push({ storeId, ok: false, error: e.message });
    }
    // 2026-09-07追加: 原価率(buildSalesCategoryCostRatio)も同じ月次自動トリガーに乗せる
    // (手動CSVインポート依存をやめてstera_daily_salesベースに切り替えたことで自動実行が可能になった)。
    // 失敗しても在庫差異チェック側の結果には影響させたくないため別途catchする。
    try {
      results.push(Object.assign({ storeId, block: 'costRatio' }, buildSalesCategoryCostRatio(storeId, periodLabel)));
    } catch (e) {
      results.push({ storeId, block: 'costRatio', ok: false, error: e.message });
    }
  });
  return { ok: true, period: periodLabel, stores: results.length, results };
}

function setMonthlyStockCheckBackstopTrigger() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === 'runMonthlyStockCheckBackstop') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runMonthlyStockCheckBackstop').timeBased().onMonthDay(1).atHour(8).inTimezone('Asia/Tokyo').create();
}

// 店舗タブに手作業で作った下書き行(期間・数量等が空欄のまま、商品コード/商品名だけ入っている行)を
// 削除するワンショット掃除用。当月納品(delivery)列は常に0以上の数値が入る(buildStoreInventorySheetが
// 生成した実データ行なら空欄になり得ない)ため、この列が空欄の行だけを「下書き行」とみなして削除する。
// ?action=pruneBlankStoreInventoryRows&storeId=shibuya で実行。
function pruneBlankStoreInventoryRows(storeId) {
  if (!storeId) return { error: 'storeIdは必須です' };
  const ss = SpreadsheetApp.openById(INVENTORY_SHEET_ID);
  const sheetName = _storeNames_()[storeId] || storeId;
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return { error: `${sheetName}シートが見つかりません` };
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return { ok: true, deleted: 0 };
  const deliveryCol = STORE_INVENTORY_COLS.indexOf('delivery') + 1;
  const values = sheet.getRange(2, deliveryCol, lastRow - 1, 1).getValues();
  let deleted = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    if (values[i][0] === '') { sheet.deleteRow(i + 2); deleted++; }
  }
  return { ok: true, deleted };
}

// ----------------------------------------------------------------
// 発注画像
// ----------------------------------------------------------------

function saveOrderImage(imageBase64, imageMime, filename) {
  if (!IMAGE_FOLDER_ID) return { error: 'IMAGE_FOLDER_IDが設定されていません' };
  const imageUrl = saveImageToDrive(imageBase64, imageMime || 'image/jpeg', filename || 'order_img');
  return { ok: true, image_url: imageUrl };
}

// ----------------------------------------------------------------
// 画像 (Drive)
// ----------------------------------------------------------------

function saveImageToDrive(base64, mimeType, filename) {
  const folder = DriveApp.getFolderById(IMAGE_FOLDER_ID);
  const blob   = Utilities.newBlob(Utilities.base64Decode(base64), mimeType, filename + '.jpg');
  // IMAGE_FOLDER_ID自体が「リンクを知っている全員：閲覧者」共有のため、ファイル個別のsetSharingは不要
  // （2026-08-12、Drive API呼び出しを1枚あたり2回→1回に削減。IMAGE_FOLDER_IDのコメント参照）
  const file   = folder.createFile(blob);
  return 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w800';
}

// ----------------------------------------------------------------
// LINE WORKS 通知
// ----------------------------------------------------------------

function notifyNewOrder_(storeId) {
  try {
    var area = _areaForStore_(storeId);
    var msg = area
      ? area + 'エリアにて発注依頼があります。'
      : '発注依頼があります。（店舗ID: ' + _storeIdLabel_(storeId) + '）';
    sendLineWorksNotification(msg);
  } catch(e) {
    // 通知失敗は保存結果に影響させない
    console.error('LINE WORKS通知エラー:', e.message);
  }
}

function createLineWorksJWT_() {
  var props = PropertiesService.getScriptProperties();
  var clientId = props.getProperty('LW_CLIENT_ID');
  var serviceAccount = props.getProperty('LW_SERVICE_ACCT');
  var rawKey = props.getProperty('LW_PRIVATE_KEY');
  var base64Body = rawKey.replace('-----BEGIN PRIVATE KEY-----', '').replace('-----END PRIVATE KEY-----', '').replace(/\s/g, '');
  var lines = [];
  var i = 0;
  while (i < base64Body.length) {
    lines.push(base64Body.substring(i, i + 64));
    i += 64;
  }
  var privateKey = '-----BEGIN PRIVATE KEY-----\n' + lines.join('\n') + '\n-----END PRIVATE KEY-----';
  var header = Utilities.base64EncodeWebSafe(JSON.stringify({alg:'RS256',typ:'JWT'})).replace(/=+$/, '');
  var now = Math.floor(new Date().getTime() / 1000);
  var payload = JSON.stringify({iss:clientId, sub:serviceAccount, iat:now, exp:now+3600});
  var claim = Utilities.base64EncodeWebSafe(payload).replace(/=+$/, '');
  var sigInput = header + '.' + claim;
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(sigInput, privateKey)).replace(/=+$/, '');
  return sigInput + '.' + sig;
}

// アクセストークンは短時間で失効するものではないため、CacheServiceに50分キャッシュして使い回す
// （2026-07-24、発注・出勤・休み申請など全通知でJWT署名＋認証リクエストの往復が毎回発生し
// 保存操作の応答が遅く感じられるとの指摘を受けて追加）。失効していた場合はsendLineWorksNotification
// 側で401検知時に自動で取り直すので、キャッシュが古くても実害は無い
function getLineWorksAccessToken_(forceRefresh) {
  var cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    var cached = cache.get('LW_ACCESS_TOKEN');
    if (cached) return cached;
  }
  var props = PropertiesService.getScriptProperties();
  var jwt = createLineWorksJWT_();
  var payload = 'assertion=' + encodeURIComponent(jwt)
    + '&grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')
    + '&client_id=' + encodeURIComponent(props.getProperty('LW_CLIENT_ID'))
    + '&client_secret=' + encodeURIComponent(props.getProperty('LW_CLIENT_SECRET'))
    + '&scope=bot.message';
  var res = UrlFetchApp.fetch('https://auth.worksmobile.com/oauth2/v2.0/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    payload: payload
  });
  var token = JSON.parse(res.getContentText()).access_token;
  try { cache.put('LW_ACCESS_TOKEN', token, 3000); } catch (e) {} // 50分。CacheServiceの上限21600秒以内
  return token;
}

// channelIdOverrideを渡すとそのチャンネルへ、省略時は従来通りLW_CHANNEL_ID（発注等の既定チャンネル）へ送信する
function sendLineWorksNotification(message, channelIdOverride) {
  var props = PropertiesService.getScriptProperties();
  var botId     = props.getProperty('LW_BOT_ID');
  var channelId = channelIdOverride || props.getProperty('LW_CHANNEL_ID');
  var url = 'https://www.worksapis.com/v1.0/bots/' + botId + '/channels/' + channelId + '/messages';
  var body = JSON.stringify({content: {type: 'text', text: message}});
  var token = getLineWorksAccessToken_();
  var res = UrlFetchApp.fetch(url, {
    method: 'POST',
    headers: {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
    payload: body,
    muteHttpExceptions: true
  });
  // キャッシュされたトークンが失効していた場合のみ、1回だけ新規取得して再送する
  if (res.getResponseCode() === 401) {
    token = getLineWorksAccessToken_(true);
    UrlFetchApp.fetch(url, {
      method: 'POST',
      headers: {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
      payload: body
    });
  }
}

function testLineWorksNotification() {
  sendLineWorksNotification('【テスト】LINE WORKS通知の接続テストです。');
}

// ----------------------------------------------------------------
// 在庫差異検知専用Bot（2026-08-03、既存の「社内ポータル通知」Botとは完全に独立）
// ----------------------------------------------------------------
// 既存のcreateLineWorksJWT_/getLineWorksAccessToken_/sendLineWorksNotificationと同じ仕組みだが、
// 認証情報一式(LW_CLIENT_ID_STOCK/LW_CLIENT_SECRET_STOCK/LW_SERVICE_ACCT_STOCK/
// LW_PRIVATE_KEY_STOCK/LW_BOT_ID_STOCK)を別のScript Propertiesキーで持つ専用Bot
// （名称「佐藤テスト」、[[project_stock_mismatch_notification_bot]]参照）。
// 送信先は1:1トーク(userId宛)——グループのchannelIdではない点に注意。
// ユーザーから「今後グループにも送れるようにしておいて」と要望済みのため、将来channelId宛の
// 分岐を足す場合はここに追加すること（現時点ではuserId宛のみ実装）。
function createStockBotJWT_() {
  var props = PropertiesService.getScriptProperties();
  var clientId = props.getProperty('LW_CLIENT_ID_STOCK');
  var serviceAccount = props.getProperty('LW_SERVICE_ACCT_STOCK');
  var rawKey = props.getProperty('LW_PRIVATE_KEY_STOCK');
  // Script Propertiesへの貼り付け時に改行が消えたり余分な文字が混入するケースがあるため
  // (2026-08-03に実際発生: 1行に潰れた上に末尾に余分な"--"が付着していた)、まずヘッダー/フッター文字列
  // を(前後のダッシュの数に関わらず)正規表現で除去し、そのうえでbase64として有効な文字だけを残す
  var base64Body = rawKey
    .replace(/-*BEGIN PRIVATE KEY-*/gi, '')
    .replace(/-*END PRIVATE KEY-*/gi, '')
    .replace(/[^A-Za-z0-9+/=]/g, '');
  var lines = [];
  var i = 0;
  while (i < base64Body.length) {
    lines.push(base64Body.substring(i, i + 64));
    i += 64;
  }
  var privateKey = '-----BEGIN PRIVATE KEY-----\n' + lines.join('\n') + '\n-----END PRIVATE KEY-----';
  var header = Utilities.base64EncodeWebSafe(JSON.stringify({alg:'RS256',typ:'JWT'})).replace(/=+$/, '');
  var now = Math.floor(new Date().getTime() / 1000);
  var payload = JSON.stringify({iss:clientId, sub:serviceAccount, iat:now, exp:now+3600});
  var claim = Utilities.base64EncodeWebSafe(payload).replace(/=+$/, '');
  var sigInput = header + '.' + claim;
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(sigInput, privateKey)).replace(/=+$/, '');
  return sigInput + '.' + sig;
}

function getStockBotAccessToken_(forceRefresh) {
  var cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    var cached = cache.get('LW_STOCK_ACCESS_TOKEN');
    if (cached) return cached;
  }
  var props = PropertiesService.getScriptProperties();
  var jwt = createStockBotJWT_();
  var payload = 'assertion=' + encodeURIComponent(jwt)
    + '&grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')
    + '&client_id=' + encodeURIComponent(props.getProperty('LW_CLIENT_ID_STOCK'))
    + '&client_secret=' + encodeURIComponent(props.getProperty('LW_CLIENT_SECRET_STOCK'))
    + '&scope=bot'; // このBot用Appには「bot」スコープのみ許可しているため、既存の'bot.message'とは異なる
  var res = UrlFetchApp.fetch('https://auth.worksmobile.com/oauth2/v2.0/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    payload: payload
  });
  var token = JSON.parse(res.getContentText()).access_token;
  try { cache.put('LW_STOCK_ACCESS_TOKEN', token, 3000); } catch (e) {}
  return token;
}

// userIdOverride省略時はLW_USER_ID_STOCK(既定の通知先、Bot作成者本人)宛に送る
function sendStockBotNotification_(message, userIdOverride) {
  var props = PropertiesService.getScriptProperties();
  var botId  = props.getProperty('LW_BOT_ID_STOCK');
  var userId = userIdOverride || props.getProperty('LW_USER_ID_STOCK');
  var url = 'https://www.worksapis.com/v1.0/bots/' + botId + '/users/' + userId + '/messages';
  var body = JSON.stringify({content: {type: 'text', text: message}});
  var token = getStockBotAccessToken_();
  var res = UrlFetchApp.fetch(url, {
    method: 'POST',
    headers: {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
    payload: body,
    muteHttpExceptions: true
  });
  if (res.getResponseCode() === 401) {
    token = getStockBotAccessToken_(true);
    UrlFetchApp.fetch(url, {
      method: 'POST',
      headers: {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
      payload: body
    });
  }
}

// ----------------------------------------------------------------
// バグ報告・修正依頼掲示板専用Bot（2026-09-13新規作成、2026-09-15再構築）。既存の
// 「社内ポータル通知」Bot・在庫差異検知Botとは完全に独立。認証情報一式はLW_CLIENT_ID_BUGREPORT等、
// 別のScript Propertiesキーで持つ専用Bot「バグ報告（社内ポータル）」（Bot ID 13130517）。
// 送信先は在庫差異検知Botと同じく1:1トーク(userId宛)——グループのchannelIdではない。
// ⚠️2026-09-15、このコードだけgit未コミットのままclaspで直接本番投入していたため、翌々日の
// GitHub Actions経由デプロイ(gas_backend.gsの内容でclasp push)で本番から消える事故が発生した。
// 以後、この種のBotコードは必ずここ(gas_backend.gs)にコミットしてからデプロイすること。
function createBugReportBotJWT_() {
  var props = PropertiesService.getScriptProperties();
  var clientId = props.getProperty('LW_CLIENT_ID_BUGREPORT');
  var serviceAccount = props.getProperty('LW_SERVICE_ACCT_BUGREPORT');
  var rawKey = props.getProperty('LW_PRIVATE_KEY_BUGREPORT');
  var base64Body = rawKey
    .replace(/-*BEGIN PRIVATE KEY-*/gi, '')
    .replace(/-*END PRIVATE KEY-*/gi, '')
    .replace(/[^A-Za-z0-9+/=]/g, '');
  var lines = [];
  var i = 0;
  while (i < base64Body.length) {
    lines.push(base64Body.substring(i, i + 64));
    i += 64;
  }
  var privateKey = '-----BEGIN PRIVATE KEY-----\n' + lines.join('\n') + '\n-----END PRIVATE KEY-----';
  var header = Utilities.base64EncodeWebSafe(JSON.stringify({alg:'RS256',typ:'JWT'})).replace(/=+$/, '');
  var now = Math.floor(new Date().getTime() / 1000);
  var payload = JSON.stringify({iss:clientId, sub:serviceAccount, iat:now, exp:now+3600});
  var claim = Utilities.base64EncodeWebSafe(payload).replace(/=+$/, '');
  var sigInput = header + '.' + claim;
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(sigInput, privateKey)).replace(/=+$/, '');
  return sigInput + '.' + sig;
}

function getBugReportBotAccessToken_(forceRefresh) {
  var cache = CacheService.getScriptCache();
  if (!forceRefresh) {
    var cached = cache.get('LW_BUGREPORT_ACCESS_TOKEN');
    if (cached) return cached;
  }
  var props = PropertiesService.getScriptProperties();
  var jwt = createBugReportBotJWT_();
  var payload = 'assertion=' + encodeURIComponent(jwt)
    + '&grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')
    + '&client_id=' + encodeURIComponent(props.getProperty('LW_CLIENT_ID_BUGREPORT'))
    + '&client_secret=' + encodeURIComponent(props.getProperty('LW_CLIENT_SECRET_BUGREPORT'))
    + '&scope=bot';
  var res = UrlFetchApp.fetch('https://auth.worksmobile.com/oauth2/v2.0/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    payload: payload
  });
  var token = JSON.parse(res.getContentText()).access_token;
  try { cache.put('LW_BUGREPORT_ACCESS_TOKEN', token, 3000); } catch (e) {}
  return token;
}

// userIdOverride省略時はLW_USER_ID_BUGREPORT(既定の通知先)宛に送る
function sendBugReportBotNotification_(message, userIdOverride) {
  var props = PropertiesService.getScriptProperties();
  var botId  = props.getProperty('LW_BOT_ID_BUGREPORT');
  var userId = userIdOverride || props.getProperty('LW_USER_ID_BUGREPORT');
  var url = 'https://www.worksapis.com/v1.0/bots/' + botId + '/users/' + userId + '/messages';
  var body = JSON.stringify({content: {type: 'text', text: message}});
  var token = getBugReportBotAccessToken_();
  var res = UrlFetchApp.fetch(url, {
    method: 'POST',
    headers: {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
    payload: body,
    muteHttpExceptions: true
  });
  if (res.getResponseCode() === 401) {
    token = getBugReportBotAccessToken_(true);
    UrlFetchApp.fetch(url, {
      method: 'POST',
      headers: {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'},
      payload: body
    });
  }
}

function testBugReportBotNotification() {
  sendBugReportBotNotification_('【テスト】バグ報告Botの接続テストです。');
}

// ----------------------------------------------------------------
// スクリプト(Task Scheduler経由)の失敗通知 2026-08-15
// ----------------------------------------------------------------
// poll_stera_realtime_sales.py・import_stera_daily_sales.pyはこのPC上でTask Scheduler経由で
// 無人実行されるため、失敗してもスクリプト自身がコンソールにエラーを出すだけで誰も気づけない
// (実際に当日表示が「翌日まで0」に静かに戻ってしまう問題があった)。失敗時にLINE WORKSへ
// 通知するための汎用アクション。keyごとに直近の通知時刻をScript Propertiesへ記録し、
// SCRIPT_FAILURE_NOTIFY_THROTTLE_MIN以内の再通知はスキップする(10分おきに動くポーリングが
// 壊れたままだと10分ごとに通知が来て埋もれてしまうため、スクリプトごとに最大1時間に1通に絞る)。
// ?action=reportScriptFailure(POST、{message, key})で実行。
const SCRIPT_FAILURE_NOTIFY_THROTTLE_MIN = 60;
function reportScriptFailure(message, key) {
  if (!message) return { error: 'messageは必須です' };
  const props = PropertiesService.getScriptProperties();
  const throttleKey = 'scriptFailureNotifiedAt_' + (key || 'default');
  const lastNotified = Number(props.getProperty(throttleKey) || 0);
  const now = Date.now();
  if (now - lastNotified < SCRIPT_FAILURE_NOTIFY_THROTTLE_MIN * 60 * 1000) {
    return { ok: true, skipped: 'throttled' };
  }
  try {
    sendStockBotNotification_('【スクリプト失敗】' + message);
    props.setProperty(throttleKey, String(now));
  } catch (e) {
    console.error('reportScriptFailureの通知送信エラー:', e.message);
    return { error: '通知送信自体に失敗: ' + e.message };
  }
  return { ok: true };
}

// 2026-09-10追加: 失敗通知を受けた後、次に成功した時点で「復旧した」ことも知らせてほしい
// との要望を受けて追加。scriptFailureNotifiedAt_<key>が実際にセットされている(=直前に
// 失敗通知を送っている)場合に限り復旧を通知し、通知後はこのプロパティを削除する
// (削除しないと、次に本当に新しい失敗が起きた時に古い通知時刻のままスロットリングされ、
// 最大1時間気づかれない事故になる)。まだ一度も失敗していない(プロパティ未設定)場合は
// 何もせず{skipped: 'not_previously_failed'}を返す——呼び出し側(Python)は成功するたびに
// 毎回無条件でこれを呼んでよく、実際に通知が必要かどうかの判断はこちら側で行う。
// ?action=reportScriptRecovery(POST、{message, key})で実行。
function reportScriptRecovery(message, key) {
  if (!message) return { error: 'messageは必須です' };
  const props = PropertiesService.getScriptProperties();
  const throttleKey = 'scriptFailureNotifiedAt_' + (key || 'default');
  const wasFailed = props.getProperty(throttleKey);
  if (!wasFailed) {
    return { ok: true, skipped: 'not_previously_failed' };
  }
  try {
    sendStockBotNotification_('【スクリプト復旧】' + message);
    props.deleteProperty(throttleKey);
  } catch (e) {
    console.error('reportScriptRecoveryの通知送信エラー:', e.message);
    return { error: '通知送信自体に失敗: ' + e.message };
  }
  return { ok: true };
}

function testStockBotNotification() {
  sendStockBotNotification_('【テスト】在庫差異検知Botの接続テストです。');
}

// ----------------------------------------------------------------
// 会費ペイ承認Bot・GBP投稿承認Botは2026-08-10、独立したGASプロジェクト
// kaihipay-gbp-approval-bot(scriptId: 11GALYwtFNU3lp8Gi7rAZyA6wm3L__ltS4IkBDkGMgz403H_YLFTvgb1P)
// に移設した。ここには存在しない。Callback URL・kaihipay-downloader/.envの
// KAIHIPAY_APPROVAL_WEBHOOK_URL・gbp-poster/.envのGBP_APPROVAL_WEBHOOK_URLは、
// いずれも新プロジェクトのWebアプリexec URLに更新済み。

// ----------------------------------------------------------------
// 在庫差異検知Bot: LINE WORKSからの返信を受けて任意の期間を再調査する機能（2026-08-04、シンプル版）
// ----------------------------------------------------------------
// LINE WORKS Developer ConsoleでこのBotのCallback URLをこのWebアプリのURLに設定すると、
// スタッフが在庫差異通知に対して1:1トークで返信した際、doPostへLINE WORKSからのメッセージが
// 届くようになる。シンプル版のため会話の文脈保持はせず、1メッセージに店舗名・商品名・日付範囲を
// 全て含めてもらう想定（例:「御器所 水 8/1〜8/4で調べて」）。
// 注意: Google Apps ScriptのdoPost(e)はカスタムHTTPヘッダーを取得できないため、
// LINE WORKSのX-WORKS-Signatureによる署名検証は実装できない(GASの既知の制約)。
// このアプリの他のdoPostアクションも同様に認証なしで動いており、既存のリスク水準と同等。
function isLineWorksCallback_(body) {
  return !!(body && body.source && body.content &&
    (body.content.type === 'text' || body.content.type === 'image') && !body.action);
}

function handleLineWorksStockInquiry_(body) {
  const userId = body.source && body.source.userId;
  const text = body.content && body.content.text || '';
  if (!userId || !text) return { ok: true, skipped: 'no_text_or_user' };

  const parsed = _parseStockInquiryText_(text);
  if (!parsed) {
    return { ok: true, parsed: false, _notify: { type: 'stockInquiryReply', userId,
      message: '店舗名・商品名・日付範囲が読み取れませんでした。「店舗名 商品名 M/D〜M/Dで調べて」の形式で送ってください。' } };
  }

  const { storeId, storeName, group, fromDate, toDate } = parsed;
  const periods = getChecksheetData(storeId);
  const allDays = {};
  periods.forEach(p => Object.keys(p.data || {}).forEach(dayKey => {
    allDays[dayKey] = Object.assign(allDays[dayKey] || {}, p.data[dayKey]);
  }));
  const itemKeys = group.ourProducts.map(name => 'prod:' + name);
  let inputQty = 0;
  Object.keys(allDays).forEach(dayKey => {
    if (!(dayKey > fromDate && dayKey <= toDate)) return; // fromDateは前日扱い(exclusive)、toDateはinclusive。getSteraDailyTotal_と同じ規約
    itemKeys.forEach(k => { inputQty += Number(allDays[dayKey][k]) || 0; });
  });
  const steraQty = getSteraDailyTotal_(storeId, group.prdId, fromDate, toDate);
  const diff = inputQty - steraQty;

  return {
    ok: true, storeId, group: group.label, fromDate, toDate, inputQty, steraQty, diff,
    _notify: { type: 'stockInquiryReply', userId,
      message: storeName + '・' + group.label + '(' + fromDate + '〜' + toDate + ')\n'
        + '補充: ' + inputQty + '個\nステラ実売上: ' + steraQty + '個\n差異: ' + diff + '個'
        + (STERA_IMPORT_STOPPED_AFTER && toDate > STERA_IMPORT_STOPPED_AFTER
          ? '\n※' + STERA_STOPPED_LABEL + '(' + STERA_IMPORT_STOPPED_AFTER + 'までの売上のみ)' : '') }
  };
}

// このWebアプリのURLを複数のLINE WORKS Botのcallback URLに設定した場合、届いたメッセージが
// どのBot宛かを振り分ける。2026-09-19時点ではbody.botIdで判定する設計だったが、2026-09-24の
// 実機テストで「LINE WORKSのコールバックペイロードにbotId相当のフィールドは一切含まれない」
// ことが判明した(type/source{userId,domainId}/issuedTime/contentのみ)。同じCallback URLを
// 複数Botで共有する限りペイロード側では区別不可能なため、Callback URL自体にクエリパラメータ
// (?bot=bugreport)を付けて区別する方式に変更した。バグ報告BotのCallback URL設定側で
// このパラメータを付けてもらう必要がある(付いていない=botParam未指定の場合は、既存の
// 在庫差異Bot向けCallback URL(パラメータ無し)からの着信とみなし、従来通りの動作を維持する)。
function _routeLineWorksCallback_(body, botParam) {
  try {
    const isBugBot = botParam === 'bugreport';
    if (isBugBot && body.content && body.content.type === 'image') {
      return handleLineWorksBugReportImage_(body);
    }
    if (isBugBot && body.content && body.content.type === 'text') {
      // 先頭に報告番号(No.n)が付いたメッセージは、新規報告ではなく既存報告への返信/追記として扱う
      // (2026-09-24追加)。2026-09-25変更:
      // - 「No.」を必須にした(素の数字"3 本文"も受け付けていたため、「3階のトイレが…」のような
      //   数字始まりの新規報告が返信と誤認されていた)。通知文の「(No.2)」をそのまま真似る想定で、
      //   「No.2 本文」「(No.2) 本文」、全角の「Ｎｏ．２」等も受け付ける
      // - 管理者なら返信(本文がステータス名だけならステータス変更)、管理者以外なら報告者からの追記
      const userId = body.source && body.source.userId;
      const rawText = body.content.text || '';
      // 全角→半角は1文字ずつの置換で長さが変わらないため、判定は変換後の文字列で行い、
      // 本文は元の文字列から同じ位置で切り出す(返信本文の全角文字はそのまま残す)
      const m = _toHalfWidthAlnum_(rawText).match(/^[(（]?\s*no\s*\.?\s*(\d+)\s*[)）]?[\s:：、,]*([\s\S]+)$/i);
      if (userId && m) {
        const replyText = rawText.slice(rawText.length - m[2].length).trim();
        return _isBugReportAdmin_(userId)
          ? handleLineWorksBugReportAdminReply_(userId, m[1], replyText)
          : handleLineWorksBugReportFollowUp_(userId, m[1], replyText);
      }
    }
    if (isBugBot) {
      return handleLineWorksBugReport_(body);
    }
  } catch (e) {
    console.error('_routeLineWorksCallback_ error:', e.message);
  }
  return handleLineWorksStockInquiry_(body);
}

// 管理者からバグ報告Botへの返信を、報告番号(no)で紐づけて記録・転送する(2026-09-24追加)。
// bug_report_commentsに残す(ポータルのスレッド表示にもそのまま出る)のに加え、元の報告が
// LINE WORKS経由(poster_type='lineworks')なら投稿者本人へもLINE WORKSで転送する
// 2026-09-25: 本文がステータス名(未対応/対応中/完了)だけならステータス変更として扱う。
// 報告者への転送はaddBugReportComment/updateBugReportStatus側が積む通知をそのまま使う
// (ポータル・シートから操作した場合と同じ経路にそろえるため)
function handleLineWorksBugReportAdminReply_(adminUserId, reportNo, replyText) {
  const ack = message => ({ type: 'bugReportLineWorksAck', userId: adminUserId, message });
  const report = _findBugReportByNo_(reportNo);
  if (!report) return { ok: true, _notify: ack('報告番号 No.' + reportNo + ' が見つかりませんでした。') };

  if (BUGREPORT_STATUSES.indexOf(replyText) >= 0) {
    const s = updateBugReportStatus(report.id, replyText, '管理者');
    if (s.error) return { ok: true, _notify: ack('ステータス変更に失敗しました: ' + s.error) };
    return { ok: true, _notify: [ack('No.' + reportNo + 'のステータスを「' + replyText + '」に変更しました。')].concat(s._notify || []) };
  }

  const c = addBugReportComment(report.id, 'admin', '管理者', '', replyText);
  if (c.error) return { ok: true, _notify: ack('返信の記録に失敗しました: ' + c.error) };
  const forwarded = !!c._notify;
  return { ok: true, _notify: [ack('No.' + reportNo + 'へ返信を記録しました。' +
    (forwarded ? '報告者にLINE WORKSで届けました。' : 'ポータルのスレッドに表示されます。'))].concat(c._notify || []) };
}

// 管理者以外が「No.n 本文」と送ってきた場合は、その報告への追記(補足情報)として記録する
// (2026-09-25追加)。管理者全員への通知はaddBugReportCommentが積む
function handleLineWorksBugReportFollowUp_(userId, reportNo, text) {
  const ack = message => ({ type: 'bugReportLineWorksAck', userId, message });
  const report = _findBugReportByNo_(reportNo);
  if (!report) return { ok: true, _notify: ack('報告番号 No.' + reportNo + ' が見つかりませんでした。新しい報告として送る場合は、先頭の「No.' + reportNo + '」を外して送ってください。') };
  const c = addBugReportComment(report.id, 'lineworks', '', '', text);
  if (c.error) return { ok: true, _notify: ack('追記の記録に失敗しました: ' + c.error) };
  return { ok: true, _notify: [ack('No.' + reportNo + 'に追記しました。')].concat(c._notify || []) };
}

// 全角英数字・記号(！〜～)を半角にする。LINE WORKSで「Ｎｏ．５」のように全角入力された報告番号を
// 読み取るため(2026-09-25追加)。1文字ずつの置換なので文字列長は変わらない
function _toHalfWidthAlnum_(s) {
  return String(s).replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

// LINE WORKSはテキストと画像を1メッセージにまとめて送れず、必ず別イベントとして届くため、
// 「直前にこの人がテキストで作った報告」をCacheServiceで覚えておき、続けて画像が
// 来たらそこへ追加する簡易な紐付け(2026-09-19追加、有効期限は2026-09-24に10分→3分へ短縮)。
// メッセージ文言(handleLineWorksBugReport_)もこの値を参照するので、変更する場合はここだけでよい
const LW_BUGREPORT_PENDING_PREFIX_ = 'lwbug_pending_';
const LW_BUGREPORT_PENDING_TTL_SEC_ = 180;
function _rememberPendingBugReportForUser_(userId, issueId) {
  try { CacheService.getScriptCache().put(LW_BUGREPORT_PENDING_PREFIX_ + userId, issueId, LW_BUGREPORT_PENDING_TTL_SEC_); } catch (e) {}
}
function _pendingBugReportForUser_(userId) {
  try { return CacheService.getScriptCache().get(LW_BUGREPORT_PENDING_PREFIX_ + userId); } catch (e) { return null; }
}

// バグ報告Bot(LW_BOT_ID_BUGREPORT)への1:1メッセージをそのままバグ報告として登録する
// (ポータルからの投稿と同じbug_reportsシートに集約。2026-09-19追加)。送信者がどの店舗か
// 自動判定する手段が無いため、store_idは空("全店舗共通/社内"扱い、パートナー側には表示されない)
// とし、poster_type='lineworks'で投稿経路を区別できるようにする。lineworksUserIdも保存し、
// 後でステータス変更時に本人へ結果を通知できるようにする。受付確認と管理者への新規報告
// 通知の2件をまとめて返す(doPost側で配列のnotifyに対応済み)
function handleLineWorksBugReport_(body) {
  const userId = body.source && body.source.userId;
  const text = (body.content && body.content.text) || '';
  if (!userId || !text) return { ok: true, skipped: 'no_text_or_user' };

  const r = submitBugReport('', 'bug', text, 'lineworks', '', null, null, userId);
  if (r.error) {
    return { ok: true, _notify: { type: 'bugReportLineWorksAck', userId, message: '報告の登録に失敗しました: ' + r.error } };
  }
  _rememberPendingBugReportForUser_(userId, r.id);
  const notifies = [{ type: 'bugReportLineWorksAck', userId,
    message: '報告を受け付けました(No.' + r.no + ')。画像がある場合は続けて送っていただければ、この報告に追加されます(' +
      (LW_BUGREPORT_PENDING_TTL_SEC_ / 60) + '分以内)。あとから補足する場合は「No.' + r.no + ' 補足内容」の形で送ってください。\n\n受け付けた内容:\n' + text }];
  if (r._notify) notifies.push(r._notify);
  return { ok: true, id: r.id, _notify: notifies };
}

// バグ報告Botへ画像が送られてきた場合の処理。★注意: LINE WORKSの添付ファイル取得API
// (bots/{botId}/attachments/{fileId})の実際のレスポンス形状・content内のフィールド名
// (fileId想定)はこのコードベースでは実機未検証。取得に失敗しても既存機能には影響しない
// (送信者にエラーメッセージを返すだけ)
function handleLineWorksBugReportImage_(body) {
  const userId = body.source && body.source.userId;
  const fileId = body.content && (body.content.fileId || body.content.attachmentId);
  if (!userId || !fileId) return { ok: true, skipped: 'no_file_or_user' };

  let base64;
  try {
    const botId = PropertiesService.getScriptProperties().getProperty('LW_BOT_ID_BUGREPORT');
    const token = getBugReportBotAccessToken_();
    const url = 'https://www.worksapis.com/v1.0/bots/' + botId + '/attachments/' + fileId;
    const res = UrlFetchApp.fetch(url, { headers: { 'Authorization': 'Bearer ' + token }, muteHttpExceptions: true });
    if (res.getResponseCode() >= 300) throw new Error('画像の取得に失敗しました(' + res.getResponseCode() + ')');
    base64 = Utilities.base64Encode(res.getBlob().getBytes());
  } catch (e) {
    return { ok: true, _notify: { type: 'bugReportLineWorksAck', userId, message: '画像の取得に失敗しました。もう一度お試しください。' } };
  }

  const pendingId = _pendingBugReportForUser_(userId);
  if (pendingId) {
    const r = _appendBugReportImage_(pendingId, base64);
    if (r && r.ok) {
      // 画像を追加できるたびに猶予を再スタートする(2026-09-24追加)。複数枚をゆっくり
      // 時間をかけて送る場合に、最初のテキスト時刻からの固定カウントダウンだと後の方の
      // 画像が別報告に分かれてしまう問題への対応
      _rememberPendingBugReportForUser_(userId, pendingId);
      return { ok: true, _notify: { type: 'bugReportLineWorksAck', userId,
        message: '画像を追加しました。以下の報告に含まれます:\n\n' + r.content } };
    }
  }
  // 直前(LW_BUGREPORT_PENDING_TTL_SEC_以内)のテキスト報告が見つからない場合は、画像だけの新規報告として登録する
  const r2 = submitBugReport('', 'bug', '(LINE WORKSから画像のみ送信)', 'lineworks', '', [base64], 'image/jpeg', userId);
  if (r2.error) return { ok: true, _notify: { type: 'bugReportLineWorksAck', userId, message: '画像の登録に失敗しました: ' + r2.error } };
  _rememberPendingBugReportForUser_(userId, r2.id);
  const notifies = [{ type: 'bugReportLineWorksAck', userId,
    message: '画像を受け付け、新規のバグ報告(No.' + r2.no + ')として登録しました。続けて内容の説明を「No.' + r2.no + ' 説明」の形で送っていただけると助かります。' }];
  if (r2._notify) notifies.push(r2._notify);
  return { ok: true, id: r2.id, _notify: notifies };
}

// 既存のバグ報告(issueId)に画像を1枚追加する(LINE WORKS経由の後追い画像用、2026-09-19追加)。
// 戻り値にcontentを含める(2026-09-24追加) — どのテキスト報告に画像が紐付いたか送信者に
// 分かるよう、LINE WORKSへの受付確認メッセージに元の報告内容を引用して返すため
function _appendBugReportImage_(issueId, base64) {
  const sheet = getBugReportSheetFile_(SHEET_BUGREPORT);
  const data = sheet.getDataRange().getValues();
  const hdrs = data[0].map(String);
  const idIdx = hdrs.indexOf('id');
  const imgIdx = hdrs.indexOf('image_urls');
  const contentIdx = hdrs.indexOf('content');
  if (imgIdx < 0) return { error: 'image_urls列が見つかりません' };
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][idIdx]) === String(issueId)) {
      const existing = String(data[i][imgIdx] || '').split(',').filter(Boolean);
      const newUrl = saveImageToDrive(base64, 'image/jpeg', issueId + '_' + existing.length);
      existing.push(newUrl);
      sheet.getRange(i + 1, imgIdx + 1).setValue(existing.join(','));
      _invalidateBugReportsCache_();
      return { ok: true, content: String(data[i][contentIdx] || '') };
    }
  }
  return { error: '指定のissueが見つかりません' };
}

// 「御器所 水 8/1〜8/4で調べて」のようなテキストから店舗名・商品ラベル・日付範囲を抜き出す。
// 店舗名・商品名は日付範囲より前の部分文字列から検索する(stores.js表示名・STERA_SALES_MAPPINGの
// labelそのままの表記を要求——表記ゆれの吸収はシンプル版では行わない)。
function _parseStockInquiryText_(text) {
  const dateRe = /(\d{4}[-/])?(\d{1,2})[-/](\d{1,2})\s*[〜~\-−ー]\s*(\d{4}[-/])?(\d{1,2})[-/](\d{1,2})/;
  const m = text.match(dateRe);
  if (!m) return null;
  const tz = _invSheetTz();
  const currentYear = Number(Utilities.formatDate(new Date(), tz, 'yyyy'));
  const yearFrom = m[1] ? Number(m[1].replace(/[-/]/, '')) : currentYear;
  const yearTo   = m[4] ? Number(m[4].replace(/[-/]/, '')) : currentYear;
  const pad = n => (n < 10 ? '0' + n : '' + n);
  const toDate = yearTo + '-' + pad(Number(m[5])) + '-' + pad(Number(m[6]));
  // fromDateはexclusive比較のため前日にする(getSteraDailyTotal_・checkChecksheetStockMismatchと同じ規約)
  const fromDateInclusive = new Date(yearFrom, Number(m[2]) - 1, Number(m[3]));
  fromDateInclusive.setDate(fromDateInclusive.getDate() - 1);
  const fromDate = Utilities.formatDate(fromDateInclusive, tz, 'yyyy-MM-dd');

  const beforeDate = text.slice(0, m.index);
  const names = _storeNames_();
  let storeId = null, storeName = null;
  Object.keys(names).forEach(id => {
    if (storeId) return;
    if (beforeDate.indexOf(names[id]) >= 0) { storeId = id; storeName = names[id]; }
  });
  if (!storeId) return null;

  let group = null;
  STERA_SALES_MAPPING.forEach(g => {
    if (group) return;
    if (beforeDate.indexOf(g.label) >= 0) group = g;
  });
  if (!group) return null;

  return { storeId, storeName, group, fromDate, toDate };
}

// 業務開始（未打刻/GPS要確認/休み申請）の通知は発注とは別のLINE WORKSグループへ送る。
// さらにnotifyNewOrder_/sendDailyOrderNotificationと同様、東海/関西/関東のエリアごとに
// 別グループへ振り分ける。スクリプトプロパティに各エリアのチャンネルIDを設定して使う:
//   LW_CHANNEL_ID_ATTENDANCE_TOKAI / _KANSAI / _KANTO
// エリア別が未設定の間はLW_CHANNEL_ID_ATTENDANCE（業務開始共通チャンネル）、
// それも未設定なら従来の発注用チャンネル(LW_CHANNEL_ID)にフォールバックする。
const ATTENDANCE_AREA_CHANNEL_PROP_ = { '東海': 'LW_CHANNEL_ID_ATTENDANCE_TOKAI', '関西': 'LW_CHANNEL_ID_ATTENDANCE_KANSAI', '関東': 'LW_CHANNEL_ID_ATTENDANCE_KANTO' };

// 管理者が「店舗管理」画面の「店舗のエリア変更」で行った上書き(app_settingsの'store_regions'キー、
// {storeId:'tokai'|'kansai'|'kanto'}のJSON)を1回の実行内でのみキャッシュして取得
let _cachedStoreRegionOverrides = null;
function _storeRegionOverrides_() {
  if (_cachedStoreRegionOverrides) return _cachedStoreRegionOverrides;
  try {
    const s = getSettings().find(x => x.key === 'store_regions');
    _cachedStoreRegionOverrides = s ? JSON.parse(s.value || '{}') : {};
  } catch (e) {
    _cachedStoreRegionOverrides = {};
  }
  return _cachedStoreRegionOverrides;
}
// 店舗のエリアを判定する。管理者が「店舗管理」画面でエリア変更していればその上書きを優先し、
// 無ければAREA_STORESのデフォルト割り当てにフォールバックする
function _areaForStore_(storeId) {
  const override = _storeRegionOverrides_()[String(storeId)];
  if (override && REGION_ID_LABEL_[override]) return REGION_ID_LABEL_[override];
  for (var areaName in AREA_STORES) {
    if (AREA_STORES[areaName].indexOf(String(storeId)) >= 0) return areaName;
  }
  return null;
}
function _attendanceChannelForArea_(area) {
  var props = PropertiesService.getScriptProperties();
  var propKey = area && ATTENDANCE_AREA_CHANNEL_PROP_[area];
  return (propKey && props.getProperty(propKey)) || props.getProperty('LW_CHANNEL_ID_ATTENDANCE') || props.getProperty('LW_CHANNEL_ID');
}
function _attendanceLineWorksChannel_(storeId) {
  return _attendanceChannelForArea_(_areaForStore_(storeId));
}

// 休み申請の通知だけ、未打刻/GPS要確認とは別の送り先に変更できるようにする(2026-07-24)。
// スクリプトプロパティに LW_CHANNEL_ID_LEAVE_TOKAI / _KANSAI / _KANTO を設定するとそこへ、
// エリア別が未設定ならLW_CHANNEL_ID_LEAVE（休み申請共通）、それも未設定なら従来通り
// 業務開始共通(LW_CHANNEL_ID_ATTENDANCE)→発注用(LW_CHANNEL_ID)の順にフォールバックする
// （何も新しく設定しなければ今まで通りの送り先のまま変わらない）
const LEAVE_AREA_CHANNEL_PROP_ = { '東海': 'LW_CHANNEL_ID_LEAVE_TOKAI', '関西': 'LW_CHANNEL_ID_LEAVE_KANSAI', '関東': 'LW_CHANNEL_ID_LEAVE_KANTO' };
function _leaveChannelForArea_(area) {
  var props = PropertiesService.getScriptProperties();
  var propKey = area && LEAVE_AREA_CHANNEL_PROP_[area];
  return (propKey && props.getProperty(propKey)) || props.getProperty('LW_CHANNEL_ID_LEAVE') || props.getProperty('LW_CHANNEL_ID_ATTENDANCE') || props.getProperty('LW_CHANNEL_ID');
}
function _leaveLineWorksChannel_(storeId) {
  return _leaveChannelForArea_(_areaForStore_(storeId));
}

function testAttendanceLineWorksNotification() {
  sendLineWorksNotification('【テスト】業務開始通知グループの接続テストです。', _attendanceLineWorksChannel_(null));
}

function testLeaveLineWorksNotification() {
  sendLineWorksNotification('【テスト】休み申請通知グループの接続テストです。', _leaveLineWorksChannel_(null));
}

// LW_CHANNEL_ID_LEAVE_TOKAI/_KANSAI/_KANTOをエリア別に個別テストしたい時用（2026-07-24追加）。
// 用が済んだら削除してよい
function testLeaveLineWorksNotificationTokai() {
  sendLineWorksNotification('【テスト】休み申請通知(東海)の接続テストです。', _leaveChannelForArea_('東海'));
}
function testLeaveLineWorksNotificationKansai() {
  sendLineWorksNotification('【テスト】休み申請通知(関西)の接続テストです。', _leaveChannelForArea_('関西'));
}
function testLeaveLineWorksNotificationKanto() {
  sendLineWorksNotification('【テスト】休み申請通知(関東)の接続テストです。', _leaveChannelForArea_('関東'));
}

// Botの名前変更がLINE WORKS側になかなか反映されない場合の調査用。Developer Console/管理コンソール
// での画面表示に頼らず、APIが実際に返す現在の名前(botName)をここで直接確認できる。
// これでもまだ旧名称が返る＝保存自体が反映されていない、新名称が返る＝トーク画面側の表示キャッシュの
// 問題、と切り分けられる
function getLineWorksBotInfo() {
  var props = PropertiesService.getScriptProperties();
  var botId = props.getProperty('LW_BOT_ID');
  var token = getLineWorksAccessToken_();
  var url = 'https://www.worksapis.com/v1.0/bots/' + botId;
  var res = UrlFetchApp.fetch(url, { headers: { 'Authorization': 'Bearer ' + token }, muteHttpExceptions: true });
  console.log(res.getContentText());
  return JSON.parse(res.getContentText());
}

function testNotify() {
  notifyNewOrder_('shibuya');
}

function sendDailyOrderNotification() {
  purgeOldLostItems(); // 忘れ物の30日経過削除は読み取りのたびではなく、この日次バッチでのみ行う
  // 納品履歴の30日経過削除も同様、読み取りのたびではなくここでのみ行う。DELIVERY_HISTORY_SHEET_IDが
  // 未設定のうちはSpreadsheetApp.openByIdが例外を投げるため、それで発注の日次通知自体が
  // 止まってしまわないようtry/catchで囲む
  // 納品の記録（delivery_history）は発注履歴・原価・消費量の元にするので消さない（2026-10-15 塩川さん。以前は30日で消していた）
  try { purgeOldMachinePhotos(); } catch (e) { console.error('purgeOldMachinePhotos error:', e.message); }
  try { sendMachinePhotoReminder(); } catch (e) { console.error('sendMachinePhotoReminder error:', e.message); }
  // 「◯◯エリアにて発注依頼があります。」の毎朝のチャンネル通知は 2026-10-14 にやめた（全体の会話には不要）。
  // 発注依頼は入った時点で塩川用Botへ1:1で届く（_withAmazonOrderNotify_）
}

// ----------------------------------------------------------------
// 業務開始：未打刻／休み申請の日次まとめ通知（毎朝8:30、前日分をまとめてチェック）
// ----------------------------------------------------------------

// スタッフ1名分の「今月・当日8:30時点（＝前日まで）の目標打刻日数」を算出する。
// schedule: {type:'interval', intervalDays:N} または {type:'weekday', weekdays:[0-6]}（未設定時は
// intervalDays:1＝毎日出勤扱い）。leaveDatesSet: 今月分・前日以前に絞り込み済みの休み申請日('yyyy-MM-dd')Set。
// 2026-07-23確定の計算式（[[feature_attendance_checkin]]参照、请求書機能とは独立・floor丸め採用）:
//   interval: 基準業務日数=ceil(当月日数/N) → r=基準業務日数/当月日数 → 有効経過日数=経過日数-休み申請日数 → floor(r×有効経過日数)
//   weekday: 前日までの指定曜日の日数（休み申請日を除く）をそのままカウント
// 2026-08-03: interval型はrが非整数のため日次では「休み申請1日が必ず目標を1減らす」とは
// ならず分かりにくいと判断、日次チェック(sendDailyAttendanceCheck)ではinterval型を対象外にし
// 月末一括チェック(sendMonthlyAttendanceCheck→computeAttendanceMonthEndTarget_)に統一した。
// この関数自体はweekday型の日次チェック用としてそのまま残っている（interval分岐も関数としては
// 温存、他から呼ばれる可能性を考慮し削除はしない）。
function computeAttendanceTargetDays_(schedule, now, leaveDatesSet) {
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  // 通知は当日8:30に「前日分まで」を評価するため、経過日数は前日の日付を使う（月初1日は前日が前月に
  // なるため経過日数0＝まだ何も評価しない）
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const elapsedDays = (yesterday.getMonth() === now.getMonth()) ? yesterday.getDate() : 0;
  if (elapsedDays <= 0) return 0;

  if (schedule && schedule.type === 'weekday' && Array.isArray(schedule.weekdays) && schedule.weekdays.length) {
    let count = 0;
    for (let d = 1; d <= elapsedDays; d++) {
      const dt = new Date(now.getFullYear(), now.getMonth(), d);
      const dateStr = Utilities.formatDate(dt, _sheetTz(), 'yyyy-MM-dd');
      if (schedule.weekdays.indexOf(dt.getDay()) >= 0 && !leaveDatesSet.has(dateStr)) count++;
    }
    return count;
  }

  const intervalDays = (schedule && Number(schedule.intervalDays)) || 1;
  const baseDays = Math.ceil(daysInMonth / intervalDays);
  const r = baseDays / daysInMonth;
  const effectiveElapsed = Math.max(0, elapsedDays - leaveDatesSet.size);
  return Math.floor(r * effectiveElapsed);
}

function sendDailyAttendanceCheck() {
  const settings = getSettings();
  const settingVal = key => { const s = settings.find(x => x.key === key); return s ? s.value : null; };
  const enabledStores = JSON.parse(settingVal('attendance_enabled_stores') || '[]');
  if (!enabledStores.length) return;
  const staffMap    = JSON.parse(settingVal('attendance_staff_list') || '{}');
  const scheduleMap = JSON.parse(settingVal('attendance_staff_schedule') || '{}');
  const storeDefaultScheduleMap = JSON.parse(settingVal('attendance_store_default_schedule') || '{}');

  const now = new Date();
  const monthLabel = Utilities.formatDate(now, _sheetTz(), 'yyyy-MM');
  const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const cutoffStr = (yesterdayDate.getMonth() === now.getMonth())
    ? Utilities.formatDate(yesterdayDate, _sheetTz(), 'yyyy-MM-dd') : null;
  const tomorrowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrowStr = Utilities.formatDate(tomorrowDate, _sheetTz(), 'yyyy-MM-dd');

  purgeOldAttendance(); // 3ヶ月より古い打刻の削除は読み取りのたびではなく、この日次バッチでのみ行う
  purgeOldLeaveRequests(); // 休み申請も同様に3ヶ月より古い分をここで削除する(2026-08-01追加)
  const attendanceRows = getAttendance(); // 全店舗分をまとめて1回だけ取得
  const leaveRows = getLeaveRequests();

  // notifyNewOrder_/sendDailyOrderNotificationと同様、店舗のエリア（東海/関西/関東）ごとに
  // 行を振り分け、エリア単位で別々のLINE WORKSグループへ送る（エリア不明の店舗は別枠にまとめる）
  const linesByArea = {}; // { areaKey: { underTarget: [...], newLeave: [...], tomorrowLeave: [...] } }
  const bucketFor = storeId => {
    const area = _areaForStore_(storeId) || '(エリア未設定)';
    if (!linesByArea[area]) linesByArea[area] = { underTarget: [], newLeave: [], tomorrowLeave: [] };
    return linesByArea[area];
  };

  enabledStores.forEach(storeId => {
    const names = staffMap[storeId] || [];
    const storeScheduleMap = scheduleMap[storeId] || {};
    // スタッフが1人も登録されていない店舗は、店舗単位のデフォルトスケジュール(設定されていれば)を
    // name=''の仮想スタッフとしてチェックする(2026-08-03新設)。スタッフが1人でも登録されている
    // 店舗ではこのフォールバックは一切見ない(既存の個人別スケジュールを優先、挙動は変えない)。
    // [[feature_attendance_checkin]]参照。
    const effectiveNames = names.length ? names : (storeDefaultScheduleMap[storeId] ? [''] : []);
    effectiveNames.forEach(name => {
      const schedule = names.length
        ? (storeScheduleMap[name] || { type: 'interval', intervalDays: 1 })
        : storeDefaultScheduleMap[storeId];
      // 2026-08-03: interval型は月末一括チェック(sendMonthlyAttendanceCheck)に統一したため、
      // 日次のペース確認はweekday型のみを対象にする（interval型はここでスキップ）
      if (schedule.type !== 'weekday') return;
      const leaveDatesSet = new Set(
        cutoffStr ? leaveRows
          .filter(r => String(r.store_id) === String(storeId) && (r.name || '') === name
            && String(r.leave_date).startsWith(monthLabel) && String(r.leave_date) <= cutoffStr)
          .map(r => String(r.leave_date)) : []
      );
      const target = computeAttendanceTargetDays_(schedule, now, leaveDatesSet);
      if (target <= 0) return;
      const actualDays = new Set(
        attendanceRows
          .filter(r => String(r.store_id) === String(storeId) && (r.name || '') === name
            && r.within_range === true && String(r.clocked_at).startsWith(monthLabel))
          .map(r => String(r.clocked_at).slice(0, 10))
      ).size;
      if (actualDays < target) {
        bucketFor(storeId).underTarget.push('・店舗ID:' + _storeIdLabel_(storeId) + ' ' + (name || '(未登録名)') + '（実績' + actualDays + '/目標' + target + '日）');
      }
    });
  });

  // 前日中に新規申請された休み申請一覧（休む日自体は問わず、"申請された"タイミングが前日のもの）
  leaveRows
    .filter(r => String(r.submitted_at || '').slice(0, 10) === cutoffStr)
    .forEach(r => {
      bucketFor(r.store_id).newLeave.push('・店舗ID:' + _storeIdLabel_(r.store_id) + ' ' + (r.name || '(未登録名)') + '：' + r.leave_date + 'に休み申請');
    });

  // 休む日が明日の休み申請一覧（"申請された"タイミングは問わず、休む日自体が明日のもの）。
  // 上の「前日分の新着」とは独立した別枠のリマインド — 人間が見落とすリスクを減らすため、
  // 申請時点で既に通知済みかどうかに関わらず前日朝にもう一度必ず知らせる意図的な二重通知
  // （2026-07-29ユーザー指示）。
  leaveRows
    .filter(r => String(r.leave_date) === tomorrowStr)
    .forEach(r => {
      bucketFor(r.store_id).tomorrowLeave.push('・店舗ID:' + _storeIdLabel_(r.store_id) + ' ' + (r.name || '(未登録名)') + '：明日(' + tomorrowStr.slice(5).replace('-', '/') + ')休み');
    });

  // 未打刻確認と休み申請は送り先が別々になりうる(休み申請だけLEAVE_AREA_CHANNEL_PROP_で
  // 変更可能、2026-07-24)ため、以前は1通にまとめていたメッセージをエリアごとに分けて送る
  Object.keys(linesByArea).forEach(area => {
    const b = linesByArea[area];
    const areaKey = area === '(エリア未設定)' ? null : area;
    if (b.underTarget.length) {
      const msg = '【' + area + '】\n【未打刻確認】ペースを下回っている担当者:\n' + b.underTarget.join('\n');
      sendLineWorksNotification(msg, _attendanceChannelForArea_(areaKey));
    }
    if (b.newLeave.length) {
      const msg = '【' + area + '】\n【休み申請（前日分の新着）】\n' + b.newLeave.join('\n');
      sendLineWorksNotification(msg, _leaveChannelForArea_(areaKey));
    }
    if (b.tomorrowLeave.length) {
      const msg = '【' + area + '】\n【休み申請リマインド（明日分）】\n' + b.tomorrowLeave.join('\n');
      sendLineWorksNotification(msg, _leaveChannelForArea_(areaKey));
    }
  });
}

// interval型スタッフ1名分の「月末時点の目標打刻日数」を算出する（2026-08-03新設）。
// computeAttendanceTargetDays_のinterval分岐と同じ式だが、経過日数を「当月日数」固定で評価する
// （＝月が終わった状態を想定した1回きりの判定。日次のfloor丸めのブレが気にならない代わりに
// 月末まで結果が分からない）。leaveDatesSet: 対象月全体分の休み申請日('yyyy-MM-dd')Set。
// weekday型はそもそも端数の問題が無く従来通り日次チェック(computeAttendanceTargetDays_)の
// ままなので、この関数はinterval型専用（呼び出し側でtype==='weekday'を除外する前提）。
function computeAttendanceMonthEndTarget_(schedule, year, month, leaveDatesSet) {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const intervalDays = (schedule && Number(schedule.intervalDays)) || 1;
  const baseDays = Math.ceil(daysInMonth / intervalDays);
  const r = baseDays / daysInMonth;
  const effectiveDays = Math.max(0, daysInMonth - leaveDatesSet.size);
  return Math.floor(r * effectiveDays);
}

// 毎月1日の朝、前月分のinterval型スタッフについて「基準業務日数(休み申請日を除く)」に
// 実出勤日数が届いていたかを月末時点でまとめてチェックする（2026-08-03、ユーザー指示）。
// weekday型は対象外（sendDailyAttendanceCheckの日次チェックのまま）。
function sendMonthlyAttendanceCheck() {
  const settings = getSettings();
  const settingVal = key => { const s = settings.find(x => x.key === key); return s ? s.value : null; };
  const enabledStores = JSON.parse(settingVal('attendance_enabled_stores') || '[]');
  if (!enabledStores.length) return;
  const staffMap    = JSON.parse(settingVal('attendance_staff_list') || '{}');
  const scheduleMap = JSON.parse(settingVal('attendance_staff_schedule') || '{}');
  const storeDefaultScheduleMap = JSON.parse(settingVal('attendance_store_default_schedule') || '{}');

  const now = new Date();
  // 月初1日の朝に実行される想定 → チェック対象は前月
  const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const year = prevMonthDate.getFullYear();
  const month = prevMonthDate.getMonth(); // 0-indexed
  const monthLabel = Utilities.formatDate(prevMonthDate, _sheetTz(), 'yyyy-MM');

  const attendanceRows = getAttendance();
  const leaveRows = getLeaveRequests();

  const linesByArea = {}; // { areaKey: [...] }
  const bucketFor = storeId => {
    const area = _areaForStore_(storeId) || '(エリア未設定)';
    if (!linesByArea[area]) linesByArea[area] = [];
    return linesByArea[area];
  };

  enabledStores.forEach(storeId => {
    const names = staffMap[storeId] || [];
    const storeScheduleMap = scheduleMap[storeId] || {};
    // 日次チェックと同じフォールバック(2026-08-03新設)。[[feature_attendance_checkin]]参照。
    const effectiveNames = names.length ? names : (storeDefaultScheduleMap[storeId] ? [''] : []);
    effectiveNames.forEach(name => {
      const schedule = names.length
        ? (storeScheduleMap[name] || { type: 'interval', intervalDays: 1 })
        : storeDefaultScheduleMap[storeId];
      if (schedule.type === 'weekday') return; // weekday型は日次チェックのみ対象

      const leaveDatesSet = new Set(
        leaveRows
          .filter(r => String(r.store_id) === String(storeId) && (r.name || '') === name
            && String(r.leave_date).startsWith(monthLabel))
          .map(r => String(r.leave_date))
      );
      const target = computeAttendanceMonthEndTarget_(schedule, year, month, leaveDatesSet);
      if (target <= 0) return;
      const actualDays = new Set(
        attendanceRows
          .filter(r => String(r.store_id) === String(storeId) && (r.name || '') === name
            && r.within_range === true && String(r.clocked_at).startsWith(monthLabel))
          .map(r => String(r.clocked_at).slice(0, 10))
      ).size;
      if (actualDays < target) {
        bucketFor(storeId).push('・店舗ID:' + _storeIdLabel_(storeId) + ' ' + (name || '(未登録名)') + '（' + monthLabel + '実績' + actualDays + '/目標' + target + '日）');
      }
    });
  });

  Object.keys(linesByArea).forEach(area => {
    const lines = linesByArea[area];
    if (!lines.length) return;
    const areaKey = area === '(エリア未設定)' ? null : area;
    const msg = '【' + area + '】\n【月末出勤チェック】' + monthLabel + 'の基準業務日数に届かなかった担当者:\n' + lines.join('\n');
    sendLineWorksNotification(msg, _attendanceChannelForArea_(areaKey));
  });
}

function setDailyTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'sendDailyOrderNotification') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('sendDailyOrderNotification').timeBased().atHour(8).nearMinute(30).everyDays(1).inTimezone('Asia/Tokyo').create();
}

// デプロイ後、Apps Scriptエディタ（またはclasp run）で一度だけ手動実行すること
// （コードをpush/deployしただけではトリガーは登録されない。setDailyTrigger()と同じ運用）
function setDailyAttendanceTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'sendDailyAttendanceCheck') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('sendDailyAttendanceCheck').timeBased().atHour(8).nearMinute(30).everyDays(1).inTimezone('Asia/Tokyo').create();
}

// デプロイ後、Apps Scriptエディタ（またはclasp run）で一度だけ手動実行すること
// （setDailyAttendanceTrigger等と同じ運用）。interval型スタッフの月末出勤チェック用トリガー。
function setMonthlyAttendanceTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'sendMonthlyAttendanceCheck') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('sendMonthlyAttendanceCheck').timeBased().onMonthDay(1).atHour(9).inTimezone('Asia/Tokyo').create();
}

// ----------------------------------------------------------------
// 新規店舗検知(2026-08-24追加)。店舗マスタ管理用の別スプレッドシート(gid=0、B列=店舗名、
// F列=営業状況「営業中」/「閉店」)を毎日読み、F列が「営業中」かつポータル(stores.js)に
// 未登録の店舗名をLINE WORKSへ通知する。実際の追加(stores.js編集+エリア/パスワード設定等)は
// 人が管理者ポータル「店舗管理→新規追加」画面で行う想定——エリア判定・パスワード発行など
// 人の判断が要る項目が多く全自動追加はリスクが高いため、検知・通知のみに留める(ユーザー確認済み)。
// ヘッダー行・列位置は固定の行番号/列番号で決め打ちせず、「店舗名」というセルを持つ行を
// 動的に探して求める(手動運用のシートのため行・列がズレる可能性に備える)。
// ----------------------------------------------------------------
const STORE_MASTER_SHEET_ID = '1EL61iL_TZouB1xDLlUl7e3k1FJOLxwIApvV9RYAi36Q';
function checkNewStoresFromMasterSheet() {
  const ss = SpreadsheetApp.openById(STORE_MASTER_SHEET_ID);
  const sheet = ss.getSheets()[0]; // gid=0(スプレッドシート内の最初のシート)
  const data = sheet.getDataRange().getValues();

  let headerRow = -1, nameCol = -1;
  for (let r = 0; r < Math.min(data.length, 10); r++) {
    const idx = data[r].indexOf('店舗名');
    if (idx >= 0) { headerRow = r; nameCol = idx; break; }
  }
  if (headerRow < 0) return { error: '店舗マスタシートのヘッダー行(店舗名)が見つかりません' };
  const statusCol = data[headerRow].indexOf('閉店日'); // このシートでは営業中/閉店のステータス欄として使われている

  const sheetStoreNames = [];
  for (let r = headerRow + 1; r < data.length; r++) {
    const name = String(data[r][nameCol] || '').trim();
    if (!name) continue;
    const status = statusCol >= 0 ? String(data[r][statusCol] || '').trim() : '';
    if (status === '営業中') sheetStoreNames.push(name);
  }

  // 完全一致のみで判定する(部分一致だと「天満橋北」が既存店舗「天満」に誤って
  // マッチしてしまう等、無関係な店舗名の部分文字列衝突で見逃す方が危険なため)。
  // シート側とポータル側で表記が異なることが分かっている店舗だけ、個別に別名を登録する
  const KNOWN_NAME_ALIASES = { // シート表記 -> ポータル表記
    'ドンキ栄': '栄',
    '大阪平野西': '平野西',
  };
  const portalNames = new Set(Object.values(_storeNames_()));
  const isKnown = sheetName => portalNames.has(sheetName) || portalNames.has(KNOWN_NAME_ALIASES[sheetName]);
  const missing = sheetStoreNames.filter(n => !isKnown(n));

  return { ok: true, checkedCount: sheetStoreNames.length, missing };
}

function sendNewStoreCheckNotification() {
  const channelId = PropertiesService.getScriptProperties().getProperty('LW_CHANNEL_ID_NEWSTORES');
  let result;
  try {
    result = checkNewStoresFromMasterSheet();
  } catch (e) {
    sendLineWorksNotification('【店舗マスタチェック】エラー: ' + e.message, channelId);
    return;
  }
  if (result.error) { sendLineWorksNotification('【店舗マスタチェック】エラー: ' + result.error, channelId); return; }
  if (!result.missing.length) return; // 差分なしの日は通知しない(毎日ノイズになるため)
  const msg = '【店舗マスタチェック】ポータル未登録の店舗があります(営業中のみ):\n'
    + result.missing.map(n => '・' + n).join('\n')
    + '\n\n管理者ポータルの「店舗管理→新規追加」から登録してください。';
  sendLineWorksNotification(msg, channelId);
}

// デプロイ後、Apps Scriptエディタ（またはclasp run、doGet ?action=setNewStoreCheckTrigger）で
// 一度だけ手動実行すること（setDailyTrigger等と同じ運用。push/deployだけではトリガーは登録されない）
function setNewStoreCheckTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'sendNewStoreCheckNotification') ScriptApp.deleteTrigger(triggers[i]);
  }
  ScriptApp.newTrigger('sendNewStoreCheckNotification').timeBased().atHour(9).nearMinute(0).everyDays(1).inTimezone('Asia/Tokyo').create();
}

// ================================================================
// パートナー請求書（2026-10-17〜作り直し。前の請求書機能は 2026-10-05 に削除済み、commit f2e58af）
// 設計書: selfcafe-automation リポジトリの docs/partner-invoice-design.md
//
// 請求書は「請求先」（業者コードの持ち主＝個人または会社）ごとに1枚。明細は1行1件で、行の種類は
//   monthly  … 月額の日割り（月額 ÷ 基準日数 × 出勤日数、1円未満切り上げ。出勤日数は打刻から）
//   per_visit… 回数×単価（回数の初期値は打刻の日数）
//   oneoff   … 単発の作業（リフレッシュ清掃など）
//   expense  … 経費（立替。領収書が必須）
//   discount … 値引き（マイナスの金額）
// このブロックは今のところ「下書きの計算」だけ。画面・PDF・提出は後続で足す。
//
// 口座・住所・契約の月額は invoice_payees / invoice_contracts タブに置き、getSettings では返さない
// （ポータルは誰でも呼べるWebアプリで、app_settings は全部画面に配られるため）。
// タブはメインとは別のスプレッドシート（スクリプトプロパティ INVOICE_DB_SHEET_ID）に置く（後述の窓口のブロック参照）。
// ================================================================
const SHEET_INVOICE_CONTRACTS = 'invoice_contracts';
// kind: monthly | per_visit。amount: monthly は月額、per_visit は単価（どちらも税込の円）。
// base_days_mode: schedule（打刻の予定から。既定）| calendar（月の日数）| fixed（base_days_fixed 日）
//   | week3（週3回・曜日は自由。月13回、28日の月は12回）| half（月の半分の日数。30日の月は15回、31日の月は16回）。
//   | weekday（曜日固定。base_days_fixed に「日火木」のように曜日を書く。その月のその曜日の数）。
// staff_name: 打刻の名前。その月にその店の契約が1件だけなら使わない（店の打刻を名前を問わずすべて数える）。
//   1店に契約が複数ある店（2人で曜日を分けている店など）だけ、打刻の名前で分けるために入れる。
// staff_name: 打刻で選ぶ名前。店にスタッフ名の登録が無い店は空文字（打刻も名前なしで記録される）。
// from_month / to_month: 'yyyy-MM'。to_month が空なら終わりなし。
const INVOICE_CONTRACT_COLS = ['id','payee_id','store_id','staff_name','kind','amount','base_days_mode','base_days_fixed','from_month','to_month','note'];
const INVOICE_LINE_KINDS = ['monthly', 'per_visit', 'oneoff', 'expense', 'discount'];

// 'yyyy-MM' → 年・月(0始まり)・日数。形式が違えば null
function _invoiceMonth_(period) {
  const m = String(period || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = +m[1], month0 = +m[2] - 1;
  if (month0 < 0 || month0 > 11) return null;
  return { year: year, month0: month0, label: m[1] + '-' + m[2], daysInMonth: new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate() };
}

// その月の基準日数。schedule は attendance_staff_schedule / attendance_store_default_schedule の値
// （{type:'interval', intervalDays:N} か {type:'weekday', weekdays:[0..6]}）。無ければ月の日数。
// interval は sendMonthlyAttendanceCheck と同じく ceil(月の日数 ÷ N)。
// 前の請求書機能の baseDaysMode 'halfRoundUp'（巣鴨）は intervalDays:2 と同じ。
function invoiceBaseDays_(schedule, period) {
  const mi = _invoiceMonth_(period);
  if (!mi) return 0;
  if (schedule && schedule.type === 'weekday' && Array.isArray(schedule.weekdays) && schedule.weekdays.length) {
    let n = 0;
    for (let d = 1; d <= mi.daysInMonth; d++) {
      if (schedule.weekdays.indexOf(new Date(Date.UTC(mi.year, mi.month0, d)).getUTCDay()) >= 0) n++;
    }
    return n;
  }
  const interval = (schedule && Number(schedule.intervalDays)) || 1;
  return Math.ceil(mi.daysInMonth / interval);
}

// 打刻の予定を店・名前から引く（sendMonthlyAttendanceCheck と同じ決め方）。
// 店にスタッフ名の登録があれば名前ごとの予定（無ければ毎日）、登録が無ければ店の既定の予定。どちらも無ければ null。
function invoiceScheduleFor_(storeId, staffName, staffMap, scheduleMap, storeDefaultScheduleMap) {
  const names = (staffMap || {})[storeId] || [];
  if (names.length) return ((scheduleMap || {})[storeId] || {})[staffName] || { type: 'interval', intervalDays: 1 };
  return (storeDefaultScheduleMap || {})[storeId] || null;
}

// その月の出勤日（営業日。AM4:30締め）を打刻から数える。同じ営業日に何回押しても1日。
// within_range が false の日（店から離れた場所での打刻）も数えるが outOfRange に入れて「要確認」にする
// （2026-10-17 決定）。基準座標が未設定で判定できなかった日（空）は印を付けない。
// 休み申請の日に打刻がある日も数え、onLeave に入れて「要確認」にする。
// anyName が true（その月にその店の契約が1件だけ）なら、名前を問わず店の打刻をすべて数える（2026-11-29 決定）。
// そのとき契約の名前と合わない名前の打刻があった日は otherNames（名前→日数）に入れて「要確認」にする（代わりの人が入った日など）。
function invoiceAttendanceDays_(attendanceRows, leaveRows, storeId, staffName, period, anyName) {
  const mi = _invoiceMonth_(period);
  const name = staffName || '';
  const byDay = {};
  const otherDays = {};
  (attendanceRows || []).forEach(r => {
    if (String(r.store_id) !== String(storeId)) return;
    const same = invoiceNameMatch_(name, r.name);
    if (!anyName && !same) return;
    const bizDate = _businessDateFromDateTime_(_dateTimeStr(r.clocked_at));
    if (!bizDate || !mi || bizDate.slice(0, 7) !== mi.label) return;
    const inRange = !(r.within_range === false || String(r.within_range).toLowerCase() === 'false');
    byDay[bizDate] = byDay[bizDate] || inRange; // その日に1回でも範囲内なら範囲内
    if (!same && name && r.name) { const k = String(r.name); (otherDays[k] = otherDays[k] || {})[bizDate] = true; }
  });
  const otherNames = {};
  Object.keys(otherDays).forEach(k => { otherNames[k] = Object.keys(otherDays[k]).length; });
  const leaveSet = new Set((leaveRows || [])
    .filter(r => String(r.store_id) === String(storeId) && (anyName || invoiceNameMatch_(name, r.name)))
    .map(r => String(_dateStr(r.leave_date) || '')));
  const days = Object.keys(byDay).sort();
  return {
    days: days,
    outOfRange: days.filter(d => !byDay[d]),
    onLeave: days.filter(d => leaveSet.has(d)),
    otherNames: otherNames,
  };
}

// 「日火木」のような曜日の文字 → JS の曜日の番号（日=0）の配列
function invoiceWeekdays_(text) {
  const out = [];
  String(text == null ? '' : text).split('').forEach(ch => { const i = '日月火水木金土'.indexOf(ch); if (i >= 0 && out.indexOf(i) < 0) out.push(i); });
  return out.sort();
}

// 契約の名前と打刻の名前が同じ人か。打刻の名前は自由入力（2026-10-28〜）なので、空白の有無と、名字だけ・名前だけの入力を同じ人とみる。
// 契約の名前が空なら、名前なしの打刻だけが合う。
function invoiceNameMatch_(contractName, punchName) {
  const a = String(contractName || '').replace(/[\s\u3000]+/g, ''), b = String(punchName || '').replace(/[\s\u3000]+/g, '');
  if (!a || !b) return a === b;
  return a === b || a.indexOf(b) === 0 || b.indexOf(a) === 0 || (b.length >= 2 && a.indexOf(b) >= 0) || (a.length >= 2 && b.indexOf(a) >= 0);
}

// 契約で決めた基準日数（その月に入る約束の回数）。打刻の予定から決める契約（schedule・空）は null を返す。
// week3: 曜日が決まっていない週3回の店（2026-11-29 決定。月13回、28日の月は12回で満額。29日の月は未決で、ここでは12回）
// half : 月の半分の日数（巣鴨など。月の日数 ÷ 2 を切り上げ）
function invoiceContractBaseDays_(mode, fixed, period) {
  const mi = _invoiceMonth_(period);
  if (!mi) return null;
  if (mode === 'fixed' && Number(fixed) > 0) return Math.floor(Number(fixed));
  if (mode === 'calendar') return mi.daysInMonth;
  if (mode === 'week3') return mi.daysInMonth >= 30 ? 13 : 12;
  if (mode === 'half') return Math.ceil(mi.daysInMonth / 2);
  if (mode === 'weekday') {
    const wd = invoiceWeekdays_(fixed);
    return wd.length ? invoiceBaseDays_({ type: 'weekday', weekdays: wd }, period) : null;
  }
  return null;
}

// 月額の日割り。出勤日数が基準日数を超えても月額まで（over_base の印）。
// 端数は1円未満切り上げ（業務委託契約書 2026-11-17 の決まり。前は切り捨てだった）。
function invoiceMonthlyAmount_(fullAmount, baseDays, days) {
  const full = Math.floor(Number(fullAmount) || 0);
  const base = Math.floor(Number(baseDays) || 0);
  const d = Math.max(0, Math.floor(Number(days) || 0));
  if (full <= 0 || base <= 0) return 0;
  return Math.ceil(full * Math.min(d, base) / base);
}

// 契約がその月に有効か
function _invoiceContractActive_(c, period) {
  if (c.from_month && String(c.from_month) > period) return false;
  if (c.to_month && String(c.to_month) < period) return false;
  return true;
}

// 下書きの明細を作る（シートを読まない計算だけ。テストは scripts/test_partner_invoice.js）。
// data: { contracts, attendance, leaves, staffMap, scheduleMap, storeDefaultScheduleMap, storeNames, storeCodes }
function buildInvoiceDraftLines_(payeeId, period, data) {
  if (!_invoiceMonth_(period)) throw new Error('対象月の形式が違います: ' + period);
  const lines = [];
  // その月にその店で有効な契約の数（請求先をまたいで数える）。1件だけの店は打刻を名前で分けない
  const perStore = {};
  (data.contracts || []).forEach(c => { if (_invoiceContractActive_(c, period)) perStore[String(c.store_id)] = (perStore[String(c.store_id)] || 0) + 1; });
  (data.contracts || [])
    .filter(c => String(c.payee_id) === String(payeeId) && _invoiceContractActive_(c, period))
    .forEach(c => {
      const storeId = String(c.store_id);
      const staff = c.staff_name || '';
      const att = invoiceAttendanceDays_(data.attendance, data.leaves, storeId, staff, period, perStore[storeId] === 1);
      const base = {
        contract_id: c.id, store_id: storeId,
        store_code: (data.storeCodes || {})[storeId] != null ? String(data.storeCodes[storeId]) : '',
        store_name: (data.storeNames || {})[storeId] || storeId,
        staff_name: staff, dates: att.days, out_of_range: att.outOfRange, on_leave: att.onLeave, other_names: att.otherNames,
      };
      if (c.kind === 'per_visit') {
        const unit = Math.floor(Number(c.amount) || 0);
        lines.push(Object.assign(base, { kind: 'per_visit', unit_price: unit, count: att.days.length, auto_count: att.days.length, amount: unit * att.days.length }));
        return;
      }
      let baseDays = invoiceContractBaseDays_(c.base_days_mode, c.base_days_fixed, period);
      if (baseDays == null) baseDays = invoiceBaseDays_(invoiceScheduleFor_(storeId, staff, data.staffMap, data.scheduleMap, data.storeDefaultScheduleMap), period);
      const full = Math.floor(Number(c.amount) || 0);
      lines.push(Object.assign(base, {
        kind: 'monthly', full_amount: full, base_days: baseDays,
        days: att.days.length, auto_days: att.days.length, over_base: att.days.length > baseDays,
        amount: invoiceMonthlyAmount_(full, baseDays, att.days.length),
      }));
    });
  lines.sort((a, b) => (Number(a.store_code) || 9999) - (Number(b.store_code) || 9999) || String(a.staff_name).localeCompare(String(b.staff_name)));
  return lines;
}

// 提出された明細をサーバー側で計算し直す（画面の金額は使わない）。draftLines は同じ月の下書き。
// 返り値: { lines, total, errors: [文言], flags: [本部の一覧に出す要確認の文言] }
//   monthly  … days だけ直せる（下書きと違えば reason 必須）。full_amount・base_days は下書きの値を使う
//   per_visit… count だけ直せる（打刻の日数と違えば reason 必須）。単価は下書きの値
//   oneoff / expense … amount（1円以上）と内容 note 必須。expense は receipt（領収書あり）必須
//   discount … amount はマイナス（プラスで来てもマイナスにする）、内容 note 必須
function recomputeInvoiceLines_(submitted, draftLines) {
  const errors = [], flags = [];
  const draftByContract = {};
  (draftLines || []).forEach(l => { if (l.contract_id) draftByContract[l.contract_id] = l; });
  const used = new Set();
  const out = [];
  (submitted || []).forEach((s, i) => {
    const no = (i + 1) + '行目';
    const kind = s && s.kind;
    if (INVOICE_LINE_KINDS.indexOf(kind) < 0) { errors.push(no + ': 種類が分かりません'); return; }
    if (kind === 'monthly' || kind === 'per_visit') {
      const d = draftByContract[s.contract_id];
      if (!d || d.kind !== kind) { errors.push(no + ': 契約が見つかりません'); return; }
      if (used.has(s.contract_id)) { errors.push(no + ': 同じ契約の行が2つあります'); return; }
      used.add(s.contract_id);
      const label = d.store_name + (d.staff_name ? '（' + d.staff_name + '）' : '');
      const reason = String(s.reason || '').trim();
      if (kind === 'monthly') {
        const days = Math.floor(Number(s.days));
        if (!(days >= 0) || days > 31) { errors.push(no + ': 日数が正しくありません'); return; }
        if (days !== d.auto_days && !reason) { errors.push(no + ': 打刻の日数（' + d.auto_days + '日）と違うので理由を書いてください'); return; }
        if (days !== d.auto_days) flags.push(label + ' 日数を ' + d.auto_days + '→' + days + ' に修正（理由: ' + reason + '）');
        out.push(Object.assign({}, d, { days: days, reason: reason, over_base: days > d.base_days, amount: invoiceMonthlyAmount_(d.full_amount, d.base_days, days) }));
      } else {
        const count = Math.floor(Number(s.count));
        if (!(count >= 0) || count > 100) { errors.push(no + ': 回数が正しくありません'); return; }
        if (count !== d.auto_count && !reason) { errors.push(no + ': 打刻の日数（' + d.auto_count + '回）と違うので理由を書いてください'); return; }
        if (count !== d.auto_count) flags.push(label + ' 回数を ' + d.auto_count + '→' + count + ' に修正（理由: ' + reason + '）');
        out.push(Object.assign({}, d, { count: count, reason: reason, amount: d.unit_price * count }));
      }
      if (d.out_of_range && d.out_of_range.length) flags.push(label + ' 店から離れた場所での打刻: ' + d.out_of_range.join(', '));
      if (d.on_leave && d.on_leave.length) flags.push(label + ' 休み申請の日に打刻: ' + d.on_leave.join(', '));
      if (d.other_names && Object.keys(d.other_names).length) flags.push(label + ' 契約の名前と違う名前の打刻: ' + Object.keys(d.other_names).map(k => k + ' ' + d.other_names[k] + '日').join('、'));
      return;
    }
    const note = String(s.note || '').trim();
    let amount = Math.floor(Math.abs(Number(s.amount) || 0));
    if (!note) { errors.push(no + ': 内容を書いてください'); return; }
    if (amount <= 0) { errors.push(no + ': 金額を入れてください'); return; }
    if (kind === 'expense' && !s.receipt) { errors.push(no + ': 経費は領収書の写真が必要です'); return; }
    if (kind === 'discount') amount = -amount;
    out.push({ kind: kind, store_id: s.store_id || '', store_code: s.store_code || '', store_name: s.store_name || '', staff_name: s.staff_name || '', note: note, amount: amount, receipt: !!s.receipt });
  });
  // 下書きにある契約の行が提出から抜けていたらエラー（勝手に消えないように。請求しない月は0にしてもらう）
  (draftLines || []).forEach(d => {
    if (d.contract_id && !used.has(d.contract_id)) errors.push(d.store_name + (d.staff_name ? '（' + d.staff_name + '）' : '') + ' の行がありません（請求しない月は日数・回数を0にしてください）');
  });
  const total = out.reduce((t, l) => t + l.amount, 0);
  if (total < 0) errors.push('合計がマイナスです');
  return { lines: out, total: total, errors: errors, flags: flags };
}

// シートと設定から data を組み立てて下書きを作る（画面・1日のバッチから呼ぶ想定。doGet/doPost には後続で足す）
function getInvoiceDraft_(payeeId, period) {
  const contracts = _invoiceRows_(SHEET_INVOICE_CONTRACTS, INVOICE_CONTRACT_COLS);
  const storeCfg = _settingJson_('invoice_store_cfg', {});
  const storeCodes = {};
  Object.keys(storeCfg).forEach(id => { if (storeCfg[id] && storeCfg[id].storeCode != null && storeCfg[id].storeCode !== '') storeCodes[id] = storeCfg[id].storeCode; });
  const storeNames = Object.assign({}, _storeNames_());
  const custom = _settingJson_('custom_stores', {});
  Object.keys(custom).forEach(id => { if (custom[id] && custom[id].name) storeNames[id] = custom[id].name; });
  const lines = buildInvoiceDraftLines_(payeeId, period, {
    contracts: contracts,
    attendance: getAttendance(),
    leaves: getLeaveRequests(),
    staffMap: _settingJson_('attendance_staff_list', {}),
    scheduleMap: _settingJson_('attendance_staff_schedule', {}),
    storeDefaultScheduleMap: _settingJson_('attendance_store_default_schedule', {}),
    storeNames: storeNames, storeCodes: storeCodes,
  });
  return { payee_id: payeeId, period: period, lines: lines, total: lines.reduce((t, l) => t + l.amount, 0) };
}

// ----- パートナー請求書: PDF を作って保存する（2026-10-17） -----
// 様式は今の「パートナー様請求書用紙（税込）」を Google スプレッドシートにしたもの（シート名「請求書」）。
// テンプレートと保存先の ID はリポジトリが公開なので書かず、スクリプトプロパティに置く:
//   INVOICE_TEMPLATE_ID     … テンプレートのスプレッドシート
//   INVOICE_SCAN_FOLDER_ID  … 請求書を集めている「スキャン」フォルダ
// 保存先は「スキャン › YYYY年M月利用分（M+1月支払） › パートナー（ポータル提出）」（無ければ作る）。
const INVOICE_TEMPLATE_SHEET = '請求書';
const INVOICE_SUBFOLDER_NAME = 'パートナー（ポータル提出）';
const INVOICE_ROWS_PER_PAGE = 20;   // 明細は 21〜40 行目の 20 行。超えたら 2 枚目に続ける
const INVOICE_FIRST_ITEM_ROW = 21;
const INVOICE_LAST_ROW = 41;        // 合計の行。これより下と U 列より右は消して 1 ページに収める
const INVOICE_LAST_COL = 21;        // U 列
// 請求先（個人・会社）。住所・電話はここだけに置く（getSettings では返さない）。
// pin_hash は請求書の画面を開くときの暗証番号（SHA-256）。
// 口座の列（bank_name〜account_kana）は欄だけ設けて、実際の値は登録しない（2026-10-18 ユーザー方針。ハッキング等の対策）。
// 画面からは受け付けず、保存のたびに空にする。請求書 PDF の口座欄も空になる（振込先は本部が別に管理）。
const INVOICE_BANK_COLS = ['bank_name','bank_code','branch_name','branch_code','account_type','account_no','account_kana'];
const SHEET_INVOICE_PAYEES = 'invoice_payees';
const INVOICE_PAYEE_COLS = ['id','type','biz_code','name','pin_hash','registration_no','tax_exempt','address','tel',
  'bank_name','bank_code','branch_name','branch_code','account_type','account_no','account_kana','updated_at'];

function _invoiceProp_(key) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  if (!v) throw new Error('スクリプトプロパティ ' + key + ' が設定されていません');
  return v;
}

// 'yyyy-MM' → 「2026年9月利用分（10月支払）」（事務員さんが作っている月フォルダの名前）
function invoiceMonthFolderName_(period) {
  const mi = _invoiceMonth_(period);
  if (!mi) throw new Error('対象月の形式が違います: ' + period);
  return mi.year + '年' + (mi.month0 + 1) + '月利用分（' + ((mi.month0 + 1) % 12 + 1) + '月支払）';
}

// 明細の「店舗名」欄。様式の記入見本と同じ「セルフカフェ◯◯店」
function _invoiceStoreLabel_(storeName) {
  const n = String(storeName || '');
  if (!n) return '';
  return 'セルフカフェ' + n + (/店$/.test(n) ? '' : '店');
}

// 明細の「備考」欄
function invoiceLineNote_(l) {
  if (l.kind === 'monthly') return '出勤' + l.days + '/' + l.base_days + '日';
  if (l.kind === 'per_visit') return Number(l.unit_price).toLocaleString('ja-JP') + '円×' + l.count + '回';
  return String(l.note || '');
}

// 1 ページ分のセルの値を [[A1, 値], ...] で返す（シートを触らない計算だけ。テストあり）。
// 合計は全ページの合計。2 枚以上のときは見出しに (1/2) を付け、途中のページの合計欄は小計にする。
function invoiceSheetCells_(payee, period, pageLines, pageNo, pageCount, total, storeNames) {
  const mi = _invoiceMonth_(period);
  const cells = [
    ['P3', String(payee.biz_code || '')],
    ['O5', '令和' + (mi.year - 2018)], ['R5', mi.month0 + 1], ['T5', mi.daysInMonth],   // 作成日は対象月の末日
    ['L7', String(payee.registration_no || '')],
    ['Q7', (payee.tax_exempt === true || String(payee.tax_exempt).toLowerCase() === 'true') ? '■' : '□'],
    ['L8', String(payee.name || '')],
    ['L9', String(payee.address || '')], ['L10', String(payee.tel || '')],
    ['N13', String(payee.bank_name || '')], ['L14', payee.bank_code ? '（' + payee.bank_code + '）' : ''],
    ['N15', String(payee.branch_name || '')], ['L16', payee.branch_code ? '（' + payee.branch_code + '）' : ''],
    ['L17', payee.account_no ? String(payee.account_type || '普') : ''], ['M17', String(payee.account_no || '')], ['M18', String(payee.account_kana || '')],
    ['C11', total],
  ];
  // 店舗名の欄：1 店なら「セルフカフェ◯◯店」、2 店以上なら「セルフカフェ　N店舗」
  cells.push(['B9', storeNames.length === 1 ? 'セルフカフェ　' + storeNames[0] + (/店$/.test(storeNames[0]) ? '' : '店')
                                            : storeNames.length ? 'セルフカフェ　' + storeNames.length + '店舗' : 'セルフカフェ']);
  for (let i = 0; i < INVOICE_ROWS_PER_PAGE; i++) {
    const r = INVOICE_FIRST_ITEM_ROW + i, l = pageLines[i];
    cells.push(['A' + r, l ? String(l.store_code || '') : ''], ['C' + r, l ? _invoiceStoreLabel_(l.store_name) : ''],
               ['H' + r, l ? String(l.staff_name || '') : ''], ['K' + r, l ? l.amount : ''], ['O' + r, l ? invoiceLineNote_(l) : '']);
  }
  if (pageCount > 1) {
    cells.push(['G3', '請　　求　　書（' + pageNo + '/' + pageCount + '）']);
    cells.push(['A41', pageNo === pageCount ? '合計金額' : '小計（' + pageNo + '/' + pageCount + '）']);
    if (pageNo === pageCount) cells.push(['K41', total]);
  }
  return cells;
}

// 明細を 20 行ずつのページに分ける。店舗の数は店舗IDのある行で数える（経費・値引きの行は数えない）
function invoicePages_(lines) {
  const pages = [];
  for (let i = 0; i < lines.length; i += INVOICE_ROWS_PER_PAGE) pages.push(lines.slice(i, i + INVOICE_ROWS_PER_PAGE));
  if (!pages.length) pages.push([]);
  const names = [];
  lines.forEach(l => { if (l.store_id && l.store_name && names.indexOf(l.store_name) < 0) names.push(l.store_name); });
  return { pages: pages, storeNames: names };
}

// 保存先の月フォルダ › パートナー（ポータル提出）を返す（無ければ作る）
function _invoiceSaveFolder_(period) {
  const scan = DriveApp.getFolderById(_invoiceProp_('INVOICE_SCAN_FOLDER_ID'));
  const monthName = invoiceMonthFolderName_(period);
  const it = scan.getFoldersByName(monthName);
  const month = it.hasNext() ? it.next() : scan.createFolder(monthName);
  const it2 = month.getFoldersByName(INVOICE_SUBFOLDER_NAME);
  return it2.hasNext() ? it2.next() : month.createFolder(INVOICE_SUBFOLDER_NAME);
}

// 同じ名前のファイルがあれば「【差し替え前】」を付けて残す（差し戻し後の出し直し。消さない）
function _invoiceRenameOld_(folder, name) {
  const it = folder.getFilesByName(name);
  while (it.hasNext()) { const f = it.next(); f.setName('【差し替え前】' + name); }
}

function invoiceFileBaseName_(payee, period) {
  const mi = _invoiceMonth_(period);
  return mi.year + '年' + (mi.month0 + 1) + '月利用分_パートナー_' + String(payee.name || '').replace(/[\\/:*?"<>|]/g, '') + '_' + String(payee.biz_code || '');
}

// 請求書の PDF を作って保存する。lines は recomputeInvoiceLines_ を通した明細。返り値 { fileId, url, name }
function buildInvoicePdf_(payee, period, lines) {
  const folder = _invoiceSaveFolder_(period);
  const baseName = invoiceFileBaseName_(payee, period);
  const total = lines.reduce((t, l) => t + l.amount, 0);
  const pg = invoicePages_(lines);
  const work = DriveApp.getFileById(_invoiceProp_('INVOICE_TEMPLATE_ID')).makeCopy(baseName + '_作業用', folder);
  try {
    const ss = SpreadsheetApp.openById(work.getId());
    const base = ss.getSheetByName(INVOICE_TEMPLATE_SHEET);
    if (!base) throw new Error('テンプレートに「' + INVOICE_TEMPLATE_SHEET + '」シートがありません');
    ss.getSheets().forEach(s => { if (s.getSheetId() !== base.getSheetId()) ss.deleteSheet(s); });
    if (base.getMaxRows() > INVOICE_LAST_ROW) base.deleteRows(INVOICE_LAST_ROW + 1, base.getMaxRows() - INVOICE_LAST_ROW);
    if (base.getMaxColumns() > INVOICE_LAST_COL) base.deleteColumns(INVOICE_LAST_COL + 1, base.getMaxColumns() - INVOICE_LAST_COL);
    // 備考欄（O:Q 結合）は狭いので左寄せ・小さめの字にする（「リフレッシュ清掃」が切れないように）
    base.getRange('O' + INVOICE_FIRST_ITEM_ROW + ':O' + (INVOICE_FIRST_ITEM_ROW + INVOICE_ROWS_PER_PAGE - 1)).setHorizontalAlignment('left').setFontSize(8);
    const sheets = [base];
    for (let p = 1; p < pg.pages.length; p++) {
      const s = base.copyTo(ss).setName(INVOICE_TEMPLATE_SHEET + (p + 1));
      ss.setActiveSheet(s); ss.moveActiveSheet(p + 1);
      sheets.push(s);
    }
    sheets.forEach((s, i) => {
      invoiceSheetCells_(payee, period, pg.pages[i], i + 1, pg.pages.length, total, pg.storeNames)
        .forEach(c => s.getRange(c[0]).setValue(c[1]));
    });
    SpreadsheetApp.flush();
    const url = 'https://docs.google.com/spreadsheets/d/' + work.getId() + '/export?format=pdf&size=A4&portrait=true&scale=4'
      + '&gridlines=false&printtitle=false&sheetnames=false&pagenum=UNDEFINED&fzr=false'
      + '&top_margin=0.5&bottom_margin=0.5&left_margin=0.5&right_margin=0.5&horizontal_alignment=CENTER';
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('PDF の書き出しに失敗しました（' + res.getResponseCode() + '）');
    const name = baseName + '.pdf';
    _invoiceRenameOld_(folder, name);
    const file = folder.createFile(res.getBlob().setName(name));
    return { fileId: file.getId(), url: file.getUrl(), name: name };
  } finally {
    work.setTrashed(true);
  }
}

// 領収書の写真をまとめた PDF を作って請求書の横に保存する。images: [{ base64, mime, name }]
// 1 枚 1 ページ、ページ幅に合わせて縮める。返り値 { fileId, url, name }（写真が無ければ null）
function buildInvoiceReceiptPdf_(payee, period, images) {
  if (!images || !images.length) return null;
  const folder = _invoiceSaveFolder_(period);
  const name = invoiceFileBaseName_(payee, period) + '_領収書.pdf';
  const doc = DocumentApp.create(name.replace(/\.pdf$/, '') + '_作業用');
  const docFile = DriveApp.getFileById(doc.getId());
  docFile.moveTo(folder); // マイドライブ直下に作業用が残らないように
  try {
    const body = doc.getBody();
    const maxW = body.getPageWidth() - body.getMarginLeft() - body.getMarginRight();
    const maxH = body.getPageHeight() - body.getMarginTop() - body.getMarginBottom() - 40;
    images.forEach((img, i) => {
      if (i > 0) body.appendPageBreak();
      body.appendParagraph((i + 1) + '. ' + String(img.name || '領収書'));
      const blob = Utilities.newBlob(Utilities.base64Decode(img.base64), img.mime || 'image/jpeg', img.name || ('receipt' + (i + 1)));
      const pic = body.appendImage(blob);
      const k = Math.min(1, maxW / pic.getWidth(), maxH / pic.getHeight());
      pic.setWidth(Math.floor(pic.getWidth() * k)).setHeight(Math.floor(pic.getHeight() * k));
    });
    const first = body.getChild(0);
    if (first && first.getType() === DocumentApp.ElementType.PARAGRAPH && !first.asParagraph().getText()) first.removeFromParent();
    doc.saveAndClose();
    _invoiceRenameOld_(folder, name);
    const file = folder.createFile(docFile.getAs('application/pdf').setName(name));
    return { fileId: file.getId(), url: file.getUrl(), name: name };
  } finally {
    docFile.setTrashed(true);
  }
}

// ----- パートナー請求書: 画面からの窓口（暗証番号・初回登録・下書き・提出）（2026-10-17） -----
// 請求書のデータ（invoice_payees / invoice_contracts / invoice_submissions）はメインのスプレッドシートではなく
// 別のスプレッドシート（スクリプトプロパティ INVOICE_DB_SHEET_ID）に置く。メインのほうはタブを読む窓口
// （_peekMainSheetTabByGid など）が誰でも呼べるため、口座・住所を置かない。
// 画面からは doPost の action 'invoiceLogin' / 'invoiceSaveProfile' / 'invoiceGetMonth' / 'invoiceSubmit'。
// 暗証番号（6桁、請求先ごと）はサーバーで照合し、合えば 6 時間有効の token を返す。以後は token で呼ぶ。
// PDF づくりは時間がかかるので、doPost 全体のロック（他の店の保存を待たせる）は取らずに処理する。
const SHEET_INVOICE_SUBMISSIONS = 'invoice_submissions';
// status: submitted（提出済み）| returned（差し戻し）| approved（確認済み）。請求先・月ごとに1行（出し直しは上書き）
const INVOICE_SUBMISSION_COLS = ['id','payee_id','period','status','total','lines_json','flags_json','pdf_url','receipt_pdf_url',
  'submitted_at','returned_reason','reviewed_at','reviewed_by'];
const INVOICE_ACTIONS = ['invoiceLogin', 'invoiceSaveProfile', 'invoiceGetMonth', 'invoiceSubmit'];
const INVOICE_TOKEN_SEC = 6 * 3600;
const INVOICE_PIN_FAIL_LIMIT = 10;      // 15分で10回まちがえたら、しばらく受け付けない（総当たり対策）
const INVOICE_PIN_FAIL_WINDOW_SEC = 900;

function _invoiceDb_() { return SpreadsheetApp.openById(_invoiceProp_('INVOICE_DB_SHEET_ID')); }
function _invoiceSheet_(name, cols) {
  const ss = _invoiceDb_();
  const sh = ss.getSheetByName(name) || ss.insertSheet(name);
  ensureHeaders(sh, cols);
  return sh;
}
function _invoiceRows_(name, cols) { return sheetRows(_invoiceSheet_(name, cols), cols); }

// 行を id で探して上書き、無ければ足す（請求書のタブ専用。列は cols の順に並んでいる前提）
function _invoiceUpsertRow_(name, cols, obj) {
  const sh = _invoiceSheet_(name, cols);
  const row = cols.map(c => obj[c] == null ? '' : obj[c]);
  const last = sh.getLastRow();
  if (last > 1) {
    const ids = sh.getRange(2, 1, last - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(obj.id)) { sh.getRange(i + 2, 1, 1, cols.length).setValues([row]); return; }
    }
  }
  sh.appendRow(row);
}

function _invoiceHashPin_(pin) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'selfcafe-invoice:' + String(pin), Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

// 提出できる月：前月から3か月前まで（打刻は3か月で消えるため）。now は Date
function invoiceAllowedPeriods_(now) {
  const out = [];
  for (let k = 1; k <= 3; k++) {
    const d = new Date(now.getFullYear(), now.getMonth() - k, 1);
    out.push(d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2));
  }
  return out;
}

function _invoiceTruthy_(v) { return v === true || String(v).toLowerCase() === 'true'; }

// 画面に返す請求先の情報。住所・電話は伏せる（全部は PDF を作るときにサーバーの中でだけ使う）。口座は登録しない運用なので空
function invoiceMaskPayee_(p) {
  const tail = (s, n) => { s = String(s || ''); return s ? '＊＊＊＊' + s.slice(-n) : ''; };
  const head = (s, n) => { s = String(s || ''); return s ? s.slice(0, n) + (s.length > n ? '…' : '') : ''; };
  return {
    type: p.type || '', biz_code: String(p.biz_code || ''), name: p.name || '',
    registration_no: p.registration_no || '', tax_exempt: _invoiceTruthy_(p.tax_exempt),
    address: head(p.address, 6), tel: tail(p.tel, 4),
    bank_name: p.bank_name || '', branch_name: p.branch_name || '', account_type: p.account_type || '',
    account_no: tail(p.account_no, 3), account_kana: p.account_kana || '',
    profile_complete: invoiceValidateProfile_(p).length === 0,
  };
}

// 初回登録（請求先の情報）の確認。誤りの文言を返す（空なら OK）
function invoiceValidateProfile_(p) {
  const e = [];
  const s = k => String(p[k] == null ? '' : p[k]).trim();
  if (!s('name')) e.push('社名（お名前）を入れてください');
  if (!s('address')) e.push('住所を入れてください');
  if (!/^[0-9０-９\-－ー]{10,13}$/.test(s('tel'))) e.push('電話番号を正しく入れてください');
  if (_invoiceTruthy_(p.tax_exempt)) { if (s('registration_no')) e.push('「課税事業者ではない」のときは登録番号を空にしてください'); }
  else if (!/^T\d{13}$/.test(s('registration_no'))) e.push('登録番号は T と13桁の数字で入れてください（無い場合は「課税事業者ではない」にチェック）');
  // 口座は登録しない運用（INVOICE_BANK_COLS 参照）なので確かめない
  return e;
}

function _invoicePayeeByToken_(token) {
  const id = token ? CacheService.getScriptCache().get('inv_tok_' + token) : null;
  if (!id) throw new Error('時間がたったので、もう一度暗証番号を入れてください');
  const p = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS).find(r => String(r.id) === String(id));
  if (!p) throw new Error('請求先が見つかりません。本部に連絡してください');
  return p;
}

function invoiceLogin_(pin) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('inv_pin_fail') || 0);
  if (fails >= INVOICE_PIN_FAIL_LIMIT) return { error: '暗証番号のまちがいが続いたため、15分ほどあけてからやり直してください' };
  if (!/^\d{6}$/.test(String(pin || ''))) return { error: '暗証番号は6桁の数字です' };
  const hash = _invoiceHashPin_(pin);
  const p = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS).find(r => r.pin_hash && String(r.pin_hash) === hash);
  if (!p) { cache.put('inv_pin_fail', String(fails + 1), INVOICE_PIN_FAIL_WINDOW_SEC); return { error: '暗証番号が違います' }; }
  const token = Utilities.getUuid();
  cache.put('inv_tok_' + token, String(p.id), INVOICE_TOKEN_SEC);
  return { ok: true, token: token, payee: invoiceMaskPayee_(p), periods: invoiceAllowedPeriods_(new Date()) };
}

function invoiceSaveProfile_(token, prof) {
  const p = _invoicePayeeByToken_(token);
  const keys = ['name', 'registration_no', 'tax_exempt', 'address', 'tel']; // 口座は受け付けない
  const next = Object.assign({}, p);
  keys.forEach(k => { if (prof && prof[k] != null) next[k] = typeof prof[k] === 'string' ? prof[k].trim() : prof[k]; });
  INVOICE_BANK_COLS.forEach(k => { next[k] = ''; }); // 登録されていたら消す
  next.tax_exempt = _invoiceTruthy_(next.tax_exempt);
  next.tel = String(next.tel || '').replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/[－ー]/g, '-');
  const errors = invoiceValidateProfile_(next);
  if (errors.length) return { errors: errors };
  next.updated_at = new Date();
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { _invoiceUpsertRow_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS, next); } finally { lock.releaseLock(); }
  return { ok: true, payee: invoiceMaskPayee_(next) };
}

function _invoiceSubmission_(payeeId, period) {
  return _invoiceRows_(SHEET_INVOICE_SUBMISSIONS, INVOICE_SUBMISSION_COLS)
    .find(r => String(r.payee_id) === String(payeeId) && String(r.period) === String(period)) || null;
}
function _invoiceParse_(s, fallback) { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } }

function invoiceGetMonth_(token, period) {
  const p = _invoicePayeeByToken_(token);
  if (invoiceAllowedPeriods_(new Date()).indexOf(period) < 0) return { error: 'この月の請求書は扱えません' };
  const draft = getInvoiceDraft_(p.id, period);
  const sub = _invoiceSubmission_(p.id, period);
  return {
    ok: true, period: period, draft: draft.lines,
    submission: sub ? {
      status: sub.status, total: Number(sub.total) || 0, lines: _invoiceParse_(sub.lines_json, []),
      submitted_at: _dateTimeStr(sub.submitted_at), returned_reason: sub.returned_reason || '',
    } : null,
  };
}

// receipts: [{ line_index（提出する明細の何行目か、0始まり）, base64, mime, name }]
function invoiceSubmit_(token, period, lines, receipts) {
  const p = _invoicePayeeByToken_(token);
  if (invoiceAllowedPeriods_(new Date()).indexOf(period) < 0) return { error: 'この月の請求書は扱えません' };
  if (invoiceValidateProfile_(p).length) return { error: '先に請求先の情報（住所・口座など）を登録してください' };
  const prev = _invoiceSubmission_(p.id, period);
  if (prev && prev.status === 'approved') return { error: 'この月は本部が確認済みのため、出し直せません。本部に連絡してください' };
  receipts = (receipts || []).filter(x => x && x.base64);
  const withReceipt = (lines || []).map((l, i) => Object.assign({}, l, { receipt: receipts.some(x => Number(x.line_index) === i) }));
  const draft = getInvoiceDraft_(p.id, period);
  const r = recomputeInvoiceLines_(withReceipt, draft.lines);
  if (r.errors.length) return { errors: r.errors };
  if (!r.lines.length) return { errors: ['明細がありません'] };
  const pdf = buildInvoicePdf_(p, period, r.lines);
  const receiptPdf = buildInvoiceReceiptPdf_(p, period, receipts.map(x => ({
    base64: x.base64, mime: x.mime, name: (r.lines[Number(x.line_index)] || {}).note || x.name || '領収書' })));
  const row = {
    id: prev ? prev.id : Utilities.getUuid(), payee_id: p.id, period: period, status: 'submitted', total: r.total,
    lines_json: JSON.stringify(r.lines.map(l => { const c = Object.assign({}, l); delete c.dates; return c; })),
    flags_json: JSON.stringify(r.flags), pdf_url: pdf.url, receipt_pdf_url: receiptPdf ? receiptPdf.url : '',
    submitted_at: new Date(), returned_reason: '', reviewed_at: '', reviewed_by: '',
  };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try { _invoiceUpsertRow_(SHEET_INVOICE_SUBMISSIONS, INVOICE_SUBMISSION_COLS, row); } finally { lock.releaseLock(); }
  const mi = _invoiceMonth_(period);
  const msg = '【請求書】' + p.name + '（業者コード ' + (p.biz_code || '未設定') + '）が ' + mi.year + '年' + (mi.month0 + 1) + '月分を'
    + (prev ? '出し直しました' : '提出しました') + '。合計 ' + r.total.toLocaleString('ja-JP') + '円'
    + (r.flags.length ? '\n要確認:\n・' + r.flags.join('\n・') : '');
  return { ok: true, total: r.total, flags: r.flags, resubmitted: !!prev, _notify: { type: 'invoiceSubmitted', message: msg } };
}

// doPost の入口から最初に呼ぶ。請求書の action なら処理して結果を返し、それ以外は null
function _invoiceRoutePost_(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return null; }
  if (!b || (INVOICE_ACTIONS.indexOf(b.action) < 0 && INVOICE_ADMIN_ACTIONS.indexOf(b.action) < 0)) return null;
  let result;
  try {
    if      (b.action === 'invoiceLogin')       result = invoiceLogin_(b.pin);
    else if (b.action === 'invoiceSaveProfile') result = invoiceSaveProfile_(b.token, b.profile);
    else if (b.action === 'invoiceGetMonth')    result = invoiceGetMonth_(b.token, b.period);
    else if (b.action === 'invoiceSubmit')      result = invoiceSubmit_(b.token, b.period, b.lines, b.receipts);
    else                                        result = _invoiceRouteAdmin_(b);
  } catch (err) {
    result = { error: err.message };
    if (!/暗証番号|パスワード|請求先が見つかりません/.test(err.message)) {
      try { sendStockBotNotification_('【システムエラー】doPost action=' + b.action + '\n' + err.message); } catch (e2) {}
    }
  }
  if (result && result._notify) {
    const n = result._notify; delete result._notify;
    try { if (n.type === 'invoiceSubmitted') sendLineWorksNotification(n.message); } catch (e3) { console.error('請求書の通知に失敗:', e3.message); }
  }
  return result;
}

// ----- パートナー請求書: 管理者の窓口（一覧・確認/差し戻し・請求先と契約・暗証番号）（2026-10-17） -----
// 管理者ポータルのログインは画面側の照合だけなので、請求書の管理はサーバーで別のパスワードを照合する
// （スクリプトプロパティ INVOICE_ADMIN_PASSWORD。リポジトリには書かない）。合えば 6 時間有効の管理者 token。
// 口座・住所の全部はここでも返さない（本部が見るときは請求書のスプレッドシートを直接開く）。
const INVOICE_ADMIN_ACTIONS = ['invoiceAdminLogin', 'invoiceAdminList', 'invoiceAdminReview', 'invoiceAdminSavePayee',
  'invoiceAdminIssuePin', 'invoiceAdminSaveContract', 'invoiceAdminDeleteContract'];

function _invoiceAdminCheck_(token) {
  if (!token || !CacheService.getScriptCache().get('inv_adm_' + token)) throw new Error('時間がたったので、もう一度請求書管理のパスワードを入れてください');
}

function invoiceAdminLogin_(password) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('inv_adm_fail') || 0);
  if (fails >= INVOICE_PIN_FAIL_LIMIT) return { error: 'パスワードのまちがいが続いたため、15分ほどあけてからやり直してください' };
  const expected = PropertiesService.getScriptProperties().getProperty('INVOICE_ADMIN_PASSWORD');
  if (!expected) return { error: '請求書管理のパスワードが未設定です（スクリプトプロパティ INVOICE_ADMIN_PASSWORD）' };
  if (_invoiceHashPin_(password || '') !== _invoiceHashPin_(expected)) {
    cache.put('inv_adm_fail', String(fails + 1), INVOICE_PIN_FAIL_WINDOW_SEC);
    return { error: 'パスワードが違います' };
  }
  const token = Utilities.getUuid();
  cache.put('inv_adm_' + token, '1', INVOICE_TOKEN_SEC);
  return { ok: true, token: token, periods: invoiceAllowedPeriods_(new Date()) };
}

// 月の一覧。請求先ごとに、提出の状態（未提出なら下書きの合計）・要確認・契約を返す
function invoiceAdminList_(token, period) {
  _invoiceAdminCheck_(token);
  if (!_invoiceMonth_(period)) return { error: '対象月の形式が違います' };
  const payees = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS);
  const contracts = _invoiceRows_(SHEET_INVOICE_CONTRACTS, INVOICE_CONTRACT_COLS);
  const subs = _invoiceRows_(SHEET_INVOICE_SUBMISSIONS, INVOICE_SUBMISSION_COLS).filter(s => String(s.period) === period);
  // 下書きは打刻・設定を1回だけ読んでから全請求先分を作る
  const storeCfg = _settingJson_('invoice_store_cfg', {});
  const storeCodes = {};
  Object.keys(storeCfg).forEach(id => { if (storeCfg[id] && storeCfg[id].storeCode != null && storeCfg[id].storeCode !== '') storeCodes[id] = storeCfg[id].storeCode; });
  const storeNames = Object.assign({}, _storeNames_());
  const custom = _settingJson_('custom_stores', {});
  Object.keys(custom).forEach(id => { if (custom[id] && custom[id].name) storeNames[id] = custom[id].name; });
  const data = {
    contracts: contracts, attendance: getAttendance(), leaves: getLeaveRequests(),
    staffMap: _settingJson_('attendance_staff_list', {}), scheduleMap: _settingJson_('attendance_staff_schedule', {}),
    storeDefaultScheduleMap: _settingJson_('attendance_store_default_schedule', {}), storeNames: storeNames, storeCodes: storeCodes,
  };
  const rows = payees.map(p => {
    const s = subs.find(x => String(x.payee_id) === String(p.id));
    let draftTotal = null, draftFlags = [];
    if (!s) {
      const lines = buildInvoiceDraftLines_(p.id, period, data);
      draftTotal = lines.reduce((t, l) => t + l.amount, 0);
      lines.forEach(l => {
        const label = l.store_name + (l.staff_name ? '（' + l.staff_name + '）' : '');
        if (l.out_of_range.length) draftFlags.push(label + ' 店から離れた場所での打刻: ' + l.out_of_range.join(', '));
        if (l.on_leave.length) draftFlags.push(label + ' 休み申請の日に打刻: ' + l.on_leave.join(', '));
      });
    }
    return {
      id: p.id, type: p.type || '', biz_code: String(p.biz_code || ''), name: p.name || '',
      has_pin: !!p.pin_hash, profile_complete: invoiceValidateProfile_(p).length === 0,
      contracts: contracts.filter(c => String(c.payee_id) === String(p.id)),
      submission: s ? {
        status: s.status, total: Number(s.total) || 0, flags: _invoiceParse_(s.flags_json, []), lines: _invoiceParse_(s.lines_json, []),
        pdf_url: s.pdf_url || '', receipt_pdf_url: s.receipt_pdf_url || '', submitted_at: _dateTimeStr(s.submitted_at),
        returned_reason: s.returned_reason || '', reviewed_at: _dateTimeStr(s.reviewed_at), reviewed_by: s.reviewed_by || '',
      } : null,
      draft_total: draftTotal, draft_flags: draftFlags,
    };
  });
  return { ok: true, period: period, payees: rows, storeNames: storeNames, storeCodes: storeCodes, staffMap: data.staffMap };
}

// 確認済み（approved）または差し戻し（returned、理由必須）にする
function invoiceAdminReview_(token, payeeId, period, status, reason, by) {
  _invoiceAdminCheck_(token);
  if (['approved', 'returned'].indexOf(status) < 0) return { error: '状態が違います' };
  if (status === 'returned' && !String(reason || '').trim()) return { error: '差し戻しの理由を書いてください' };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const s = _invoiceSubmission_(payeeId, period);
    if (!s) return { error: 'この月の提出がありません' };
    s.status = status; s.returned_reason = status === 'returned' ? String(reason).trim() : '';
    s.reviewed_at = new Date(); s.reviewed_by = String(by || '');
    _invoiceUpsertRow_(SHEET_INVOICE_SUBMISSIONS, INVOICE_SUBMISSION_COLS, s);
  } finally { lock.releaseLock(); }
  return { ok: true };
}

// 請求先の追加・修正（本部が決める項目だけ：種別・業者コード・名前）。口座などは本人が登録する
function invoiceAdminSavePayee_(token, payee) {
  _invoiceAdminCheck_(token);
  payee = payee || {};
  const name = String(payee.name || '').trim(), biz = String(payee.biz_code || '').trim();
  if (!name) return { error: '名前（社名）を入れてください' };
  if (!/^\d{8}$/.test(biz)) return { error: '業者コードは8桁の数字で入れてください' };
  if (['individual', 'company'].indexOf(payee.type) < 0) return { error: '種別（個人・会社）を選んでください' };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const rows = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS);
    if (rows.some(r => String(r.biz_code) === biz && String(r.id) !== String(payee.id || ''))) return { error: 'この業者コードの請求先はもうあります' };
    const cur = payee.id ? rows.find(r => String(r.id) === String(payee.id)) : null;
    if (payee.id && !cur) return { error: '請求先が見つかりません' };
    const next = Object.assign({}, cur || { id: 'p_' + Utilities.getUuid().slice(0, 8) }, { type: payee.type, biz_code: biz, name: name, updated_at: new Date() });
    _invoiceUpsertRow_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS, next);
    return { ok: true, id: next.id };
  } finally { lock.releaseLock(); }
}

// 暗証番号を新しく発行する（前の番号は使えなくなる）。番号はこのとき1回だけ返す
function invoiceAdminIssuePin_(token, payeeId) {
  _invoiceAdminCheck_(token);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const rows = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS);
    const p = rows.find(r => String(r.id) === String(payeeId));
    if (!p) return { error: '請求先が見つかりません' };
    const used = new Set(rows.map(r => String(r.pin_hash || '')));
    let pin = '', hash = '';
    for (let i = 0; i < 50; i++) {
      pin = ('00000' + Math.floor(Math.random() * 1000000)).slice(-6);
      if (/^(\d)\1{5}$/.test(pin) || pin === '123456') continue; // わかりやすすぎる番号は避ける
      hash = _invoiceHashPin_(pin);
      if (!used.has(hash)) break;
    }
    p.pin_hash = hash; p.updated_at = new Date();
    _invoiceUpsertRow_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS, p);
    return { ok: true, pin: pin };
  } finally { lock.releaseLock(); }
}

// 契約の確認（シートを触らない。テストあり）。誤りの文言を返す
function invoiceValidateContract_(c) {
  const e = [];
  if (!c.payee_id) e.push('請求先がありません');
  if (!c.store_id) e.push('店を選んでください');
  if (['monthly', 'per_visit'].indexOf(c.kind) < 0) e.push('種類（月額・回数×単価）を選んでください');
  if (!(Number(c.amount) > 0) || Math.floor(Number(c.amount)) !== Number(c.amount)) e.push(c.kind === 'per_visit' ? '単価を円で入れてください' : '月額を円で入れてください');
  if (c.kind === 'monthly') {
    if (['schedule', 'calendar', 'fixed', 'week3', 'half', 'weekday', ''].indexOf(c.base_days_mode || '') < 0) e.push('基準日数の決め方が違います');
    if (c.base_days_mode === 'fixed' && !(Number(c.base_days_fixed) >= 1 && Number(c.base_days_fixed) <= 31)) e.push('固定の基準日数は1〜31で入れてください');
    if (c.base_days_mode === 'weekday' && !invoiceWeekdays_(c.base_days_fixed).length) e.push('曜日固定は、曜日を「日火木」のように入れてください');
  }
  if (c.from_month && !_invoiceMonth_(c.from_month)) e.push('開始月の形式が違います（例: 2026-10）');
  if (c.to_month && !_invoiceMonth_(c.to_month)) e.push('終了月の形式が違います（例: 2027-03）');
  if (_invoiceMonth_(c.from_month) && _invoiceMonth_(c.to_month) && c.from_month > c.to_month) e.push('終了月が開始月より前です');
  return e;
}

function invoiceAdminSaveContract_(token, contract) {
  _invoiceAdminCheck_(token);
  const c = {};
  INVOICE_CONTRACT_COLS.forEach(k => { c[k] = contract && contract[k] != null ? (typeof contract[k] === 'string' ? contract[k].trim() : contract[k]) : ''; });
  c.amount = Number(c.amount);
  const errors = invoiceValidateContract_(c);
  if (errors.length) return { errors: errors };
  if (c.kind === 'per_visit') { c.base_days_mode = ''; c.base_days_fixed = ''; }
  if (c.base_days_mode !== 'fixed') c.base_days_fixed = '';
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (!_invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS).some(p => String(p.id) === String(c.payee_id))) return { error: '請求先が見つかりません' };
    if (!c.id) c.id = 'c_' + Utilities.getUuid().slice(0, 8);
    _invoiceUpsertRow_(SHEET_INVOICE_CONTRACTS, INVOICE_CONTRACT_COLS, c);
  } finally { lock.releaseLock(); }
  return { ok: true, id: c.id };
}

// 契約の削除。過去の月の下書きにも出なくなるので、やめた契約はふつう終了月を入れて残す（画面でもそう案内する）
function invoiceAdminDeleteContract_(token, id) {
  _invoiceAdminCheck_(token);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = _invoiceSheet_(SHEET_INVOICE_CONTRACTS, INVOICE_CONTRACT_COLS);
    const last = sh.getLastRow();
    if (last > 1) {
      const ids = sh.getRange(2, 1, last - 1, 1).getValues();
      for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) { sh.deleteRow(i + 2); return { ok: true }; }
    }
    return { error: '契約が見つかりません' };
  } finally { lock.releaseLock(); }
}

function _invoiceRouteAdmin_(b) {
  if      (b.action === 'invoiceAdminLogin')          return invoiceAdminLogin_(b.password);
  else if (b.action === 'invoiceAdminList')           return invoiceAdminList_(b.token, b.period);
  else if (b.action === 'invoiceAdminReview')         return invoiceAdminReview_(b.token, b.payeeId, b.period, b.status, b.reason, b.by);
  else if (b.action === 'invoiceAdminSavePayee')      return invoiceAdminSavePayee_(b.token, b.payee);
  else if (b.action === 'invoiceAdminIssuePin')       return invoiceAdminIssuePin_(b.token, b.payeeId);
  else if (b.action === 'invoiceAdminSaveContract')   return invoiceAdminSaveContract_(b.token, b.contract);
  else if (b.action === 'invoiceAdminDeleteContract') return invoiceAdminDeleteContract_(b.token, b.id);
  return null;
}

// ----- パートナー請求書: 毎月1日の下書きの知らせ・3日の催促（2026-10-17） -----
// 下書きは画面を開いたときに打刻から作るので、1日は「下書きができた」ことを知らせるだけ。
// 知らせ先は打刻の知らせと同じエリアごとのトーク（_attendanceChannelForArea_）。本部向けの文面にする。
// トリガーは setInvoiceMonthlyTriggers() を Apps Script のエディタで1回だけ手動実行して登録する
// （setMonthlyAttendanceTrigger と同じ運用。コードを push・デプロイしただけでは登録されない）。

// その月に有効な契約を持つ請求先ごとに、契約の店のエリアをまとめる（シートを触らない。テストあり）
// areaFn: storeId → エリア名（null はエリア未設定）
function invoicePayeeAreas_(payees, contracts, period, areaFn) {
  const out = {};
  payees.forEach(p => {
    const areas = [];
    contracts.filter(c => String(c.payee_id) === String(p.id) && _invoiceContractActive_(c, period)).forEach(c => {
      const a = areaFn(String(c.store_id)) || '(エリア未設定)';
      if (areas.indexOf(a) < 0) areas.push(a);
    });
    if (areas.length) out[p.id] = areas;
  });
  return out;
}

// 未提出（提出が無い・差し戻しのまま）の請求先。有効な契約がある請求先だけ（シートを触らない。テストあり）
function invoiceUnsubmitted_(payees, contracts, subs, period) {
  return payees.filter(p => {
    if (!contracts.some(c => String(c.payee_id) === String(p.id) && _invoiceContractActive_(c, period))) return false;
    const s = subs.find(x => String(x.payee_id) === String(p.id) && String(x.period) === period);
    return !s || s.status === 'returned';
  });
}

function _invoicePrevPeriod_(now) { return invoiceAllowedPeriods_(now)[0]; }

function _invoiceSendByArea_(byArea, header) {
  Object.keys(byArea).forEach(area => {
    const lines = byArea[area];
    if (!lines.length) return;
    try {
      sendLineWorksNotification('【' + area + '】\n' + header + '\n' + lines.join('\n'), _attendanceChannelForArea_(area === '(エリア未設定)' ? null : area));
    } catch (e) { console.error('請求書の知らせに失敗:', area, e.message); }
  });
}

// 毎月1日 9時：前月分の下書きができたことを知らせる
function sendInvoiceMonthStartNotice() {
  const period = _invoicePrevPeriod_(new Date());
  const mi = _invoiceMonth_(period);
  const payees = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS);
  const contracts = _invoiceRows_(SHEET_INVOICE_CONTRACTS, INVOICE_CONTRACT_COLS);
  const areas = invoicePayeeAreas_(payees, contracts, period, _areaForStore_);
  const byArea = {};
  payees.forEach(p => (areas[p.id] || []).forEach(a => { (byArea[a] = byArea[a] || []).push('・' + p.name + (p.pin_hash ? '' : '（暗証番号未発行）')); }));
  _invoiceSendByArea_(byArea, '【請求書】' + mi.year + '年' + (mi.month0 + 1) + '月分の下書きができました。'
    + 'パートナーは「業務管理」→「請求書を開く」で確かめて、5日までに提出します。周知をお願いします。\n対象の請求先:');
}

// 毎月3日 9時：前月分を出していない請求先を知らせる（差し戻しのままも含む）
function sendInvoiceReminder() {
  const period = _invoicePrevPeriod_(new Date());
  const mi = _invoiceMonth_(period);
  const payees = _invoiceRows_(SHEET_INVOICE_PAYEES, INVOICE_PAYEE_COLS);
  const contracts = _invoiceRows_(SHEET_INVOICE_CONTRACTS, INVOICE_CONTRACT_COLS);
  const subs = _invoiceRows_(SHEET_INVOICE_SUBMISSIONS, INVOICE_SUBMISSION_COLS);
  const late = invoiceUnsubmitted_(payees, contracts, subs, period);
  if (!late.length) return;
  const areas = invoicePayeeAreas_(late, contracts, period, _areaForStore_);
  const byArea = {};
  late.forEach(p => {
    const s = subs.find(x => String(x.payee_id) === String(p.id) && String(x.period) === period);
    (areas[p.id] || []).forEach(a => { (byArea[a] = byArea[a] || []).push('・' + p.name + (s ? '（差し戻しのまま）' : '')); });
  });
  _invoiceSendByArea_(byArea, '【請求書の催促】' + mi.year + '年' + (mi.month0 + 1) + '月分をまだ出していない請求先です。締め切りは5日です。声かけをお願いします。');
}

// Apps Script のエディタで1回だけ手動実行する（何度実行しても重複しない）
function setInvoiceMonthlyTriggers() {
  ScriptApp.getProjectTriggers().forEach(t => {
    if (['sendInvoiceMonthStartNotice', 'sendInvoiceReminder'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendInvoiceMonthStartNotice').timeBased().onMonthDay(1).atHour(9).inTimezone('Asia/Tokyo').create();
  ScriptApp.newTrigger('sendInvoiceReminder').timeBased().onMonthDay(3).atHour(9).inTimezone('Asia/Tokyo').create();
}
