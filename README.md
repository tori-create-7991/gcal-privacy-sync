# gcal-privacy-sync

同じGoogleアカウント内の複数カレンダー（共有カレンダーなど）から予定をコピーして同期するGoogle Apps Scriptです。

タイトルや詳細を「予定あり」に匿名化してコピーできるため、Outlookなど他社カレンダーへiCal購読で連携する際の「予定ありブロック」用カレンダーを作る用途にも使えます（下記「他社カレンダー（Outlookなど）との連携」参照）。

## 機能

- **複数カレンダー対応**: 複数の共有カレンダーを一括で同期
- 予定のタイトルを「予定あり」に変換（プライバシー保護）
- カレンダーごとに異なる色・タイトルを設定可能
- 自動同期（15分/1時間ごと）
- 予定の追加・変更・削除を自動追従
- 終日イベントにも対応

## ファイル構成

```
├── src/
│   ├── Code.gs               # メイン同期
│   ├── Config.gs             # 設定
│   ├── Events.gs             # 作成・更新・説明文
│   ├── OrganizerRouting.gs   # 主催者でコピー先切替（任意）
│   ├── InviteRuleMatching.gs # ルール判定（Calendar API イベント用）
│   ├── Graph.gs              # 会社 Outlook カレンダー（Microsoft Graph）の疎通確認
│   ├── Properties.gs         # スクリプトプロパティの設定（set-props から呼ぶ）
│   ├── Utils.gs / Debug.gs / Triggers.gs
│   └── appsscript.json
├── scripts/
│   ├── inject-sync-pairs.js  # CI で SYNC_PAIRS_JSON を注入
│   ├── build-flow-package.js # Power Automate インポート用 zip を生成
│   └── set-props.js          # .env.local をスクリプトプロパティに送る
├── power-automate/
│   └── calendar-sync-flow.json # Google ⇄ Outlook 相互コピーフローの定義（任意）
├── .github/workflows/deploy.yml
├── package.json
├── LICENSE
└── README.md
```

## セットアップ

### 方法1: 手動コピー

1. [Google Apps Script](https://script.google.com/) にアクセス
2. 「新しいプロジェクト」を作成
3. `src/Code.gs` と `src/Config.gs` の内容をコピー

### 方法2: clasp を使用（推奨）

#### ローカル環境でのセットアップ

```bash
# claspをインストール
npm install -g @google/clasp

# Googleアカウントでログイン
clasp login

# 新しいGASプロジェクトを作成
clasp create --title "Calendar Sync" --rootDir src

# または既存のプロジェクトに接続
# .clasp.json を作成:
# {
#   "scriptId": "YOUR_SCRIPT_ID",
#   "rootDir": "src"
# }

# コードをプッシュ
clasp push
```

#### GitHub Actions 自動デプロイの設定

1. **GASプロジェクトのスクリプトIDを取得**
   - GASエディタ → プロジェクトの設定 → スクリプトID

2. **clasp認証情報を取得**

   **通常の環境（ブラウザあり）:**
   ```bash
   clasp login
   cat ~/.clasprc.json
   ```

   **Docker/SSH等のヘッドレス環境:**
   ```bash
   # --no-localhost オプションでURLが表示される
   clasp login --no-localhost

   # 表示されたURLをブラウザがある別のPCで開く
   # Googleアカウントで認証後、表示される認証コードをコピー
   # CLIに貼り付けてEnter

   # 認証情報を確認
   cat ~/.clasprc.json
   ```

3. **GitHubリポジトリのSecretsを設定**
   - `Settings` → `Secrets and variables` → `Actions` → `New repository secret`
   - 必要なのは次の **3つだけ** です（`INVITE_ROUTING_JSON` などは不要・未使用）。
   - `SCRIPT_ID`: GASのスクリプトID
   - `CLASPRC_JSON`: `~/.clasprc.json` の内容をそのまま貼り付け
   - `SYNC_PAIRS_JSON`: 同期ペア設定のJSON（下記参照）

4. **`SYNC_PAIRS_JSON` の設定**

   カレンダーIDなどの機密情報はGitHubリポジトリに含めず、Secretsから注入します。
   以下のJSON形式で設定してください:

   ```json
   [
     {
       "name": "仕事カレンダー",
       "sourceCalendarId": "work@group.calendar.google.com",
       "eventTitle": "予定あり",
       "eventColor": 8,
       "destinations": [
         { "calendarId": "primary", "showAsBusy": true, "includeOriginalLink": false },
         { "calendarId": "shared@group.calendar.google.com", "eventTitle": "外出", "eventColor": 6, "showAsBusy": false, "includeOriginalLink": true }
       ]
     },
     {
       "name": "チームカレンダー",
       "sourceCalendarId": "team@group.calendar.google.com",
       "eventTitle": "",
       "eventColor": 7,
       "destinations": [
         { "calendarId": "primary" }
       ]
     }
   ]
   ```

   #### ソース側フィールド

   | フィールド | 必須 | 説明 |
   |-----------|------|------|
   | `name` | ○ | 識別用の名前（ログ表示用） |
   | `sourceCalendarId` | ○ | コピー元カレンダーID（メールアドレス形式） |
   | `destinations` | ○ | コピー先の配列（下記参照） |
   | `eventTitle` | | デフォルトのタイトル（空文字 `""` で元のタイトルを使用） |
   | `eventColor` | | デフォルトの色 1-11（省略でデフォルト色） |
   | `excludeTitles` | | 件名がこの配列のいずれかに完全一致する予定をコピーしない（例: `["予定あり"]`）。そのソースの全コピー先に効く |

   #### destinations 内のフィールド

   | フィールド | 必須 | 説明 |
   |-----------|------|------|
   | `calendarId` | ○ | コピー先カレンダーID（`"primary"` でメインカレンダー） |
   | `eventTitle` | | このコピー先専用のタイトル（省略でソース側のデフォルトを使用） |
   | `eventColor` | | このコピー先専用の色（省略でソース側のデフォルトを使用） |
   | `showAsBusy` | | このコピー先を「予定あり（busy）」として表示するか（省略で共通設定の `SHOW_AS_BUSY` を使用）。`true` でも `FREE_IF_LONGER_THAN_HOURS` を超える長い予定は「空き時間」になる |
   | `descriptionMode` | | コピー先の予定に表示するdescription。`'full'`(元イベントのdescriptionをそのままコピー) / `'link'`(元予定へのリンクのみ) / `'none'`(常に空文字、省略時のデフォルト) |
   | `includeOriginalLink` | | 後方互換用。`descriptionMode`未指定時のみ、`true`→`'link'`, `false`→`'none'`として扱われる |
   | `includeUnresponded` | | `true` にすると、未回答の招待もこのコピー先にコピーする（共通設定 `EXCLUDE_NOT_ATTENDING` より優先。辞退した招待はコピーしない） |
   | `organizerDestinations` | | （任意）主催者などの条件で **別カレンダーへコピー先を切り替える**ルール配列（下記） |

   > 同期の追跡情報（どのソースイベントのコピーか）はdescriptionには一切書き込まず、予定の非表示メタデータ（`CalendarEvent.setTag`）に保持する。`descriptionMode: 'full'`にしても追跡用の文字列が混ざることはない。

   > **Note**: `SYNC_PAIRS_JSON` が未設定の場合、`src/Config.gs` のデフォルト値がそのまま使われます。

5. **mainブランチにpushすると自動デプロイ**

## 主催者でコピー先を切り替える（`organizerDestinations`）

通常の同期（`syncSinglePair`）のなかで、ソースの各イベントについて **Calendar API の `Events.get`** で主催者・参加者・タイトルを取得し、**上から順に**ルールと照合します。最初にマッチしたルールの `destCalendarId` に、そのイベントのコピーを作成・更新します（`Events.move` は使いません）。

### 前提（必須）

- GAS エディタの **「サービス」→「高度な Google サービス」**で **Calendar API** を有効化
- 併せて **Google Cloud Console 側の「Google Calendar API」**も有効化

### 設定例

```json
{
  "calendarId": "default-dest@group.calendar.google.com",
  "eventTitle": "予定あり",
  "organizerDestinations": [
    {
      "destCalendarId": "external-block@group.calendar.google.com",
      "organizerEmailEndsWith": "@partner.example.com",
      "eventTitle": "予定あり"
    }
  ]
}
```

- `calendarId` は **マッチしなかったとき**の既定のコピー先です。
- ルール内の `destCalendarId` は **マッチしたとき**のコピー先です（省略時は `calendarId` と同じ扱い）。

#### ルールで使える条件

`organizerIsSelf`, `organizerEmailContains`, `organizerEmailEndsWith`, `attendeeIsSelf`, `attendeeEmailEquals`, `attendeeEmailContains`, `attendeeEmailEndsWith`, `summaryContains`, `titleContains`（いずれか1つ以上必須）

ルールごとに `eventTitle` / `eventColor` / `showAsBusy` / `includeOriginalLink` を上書きできます。

### 2. カレンダーIDの確認

カレンダーIDを確認するには:

1. [Google カレンダー](https://calendar.google.com/) を開く
2. 左サイドバーのカレンダー名にカーソルを合わせ、3点メニュー → 「設定と共有」
3. 「カレンダーの統合」セクションの「カレンダーID」をコピー

または、スクリプトで `listCalendars()` を実行すると、利用可能なカレンダー一覧が表示されます。

### 3. 設定

`src/Config.gs` の `getSyncPairsRaw()` を編集して、同期するカレンダーペアを設定:

```javascript
function getSyncPairsRaw() {
  return [
    {
      name: '仕事カレンダー',
      sourceCalendarId: 'work@group.calendar.google.com',
      eventTitle: '予定あり',    // デフォルトのタイトル
      eventColor: 8,             // デフォルトの色
      destinations: [
        { calendarId: 'primary' },
        { calendarId: 'shared@group.calendar.google.com', eventTitle: '外出', eventColor: 6 },
      ],
    },
    {
      name: 'チームカレンダー',
      sourceCalendarId: 'team@group.calendar.google.com',
      eventTitle: '',            // 空文字で元のタイトルを使用
      eventColor: 7,
      destinations: [
        { calendarId: 'primary' },
      ],
    },
  ];
}
```

### 4. 実行とテスト

1. `syncCalendars` 関数を選択して実行
2. 初回は権限の承認が必要です
3. ログで結果を確認

### 5. 自動同期の設定

定期的に自動同期するには:

- `setupTrigger()` を実行 → 15分ごとに同期
- `setupHourlyTrigger()` を実行 → 1時間ごとに同期

## 同期ペアの設定項目

| 項目 | 説明 | 例 |
|------|------|-----|
| `name` | 識別用の名前（ログ表示用） | `'仕事カレンダー'` |
| `sourceCalendarId` | コピー元カレンダーID | `'xxx@group.calendar.google.com'` |
| `destinations` | コピー先の配列（コピー先ごとに設定可能） | 下記参照 |
| `eventTitle` | デフォルトのタイトル（空文字で元タイトル） | `'予定あり'` |
| `eventColor` | デフォルトの色（1-11） | `8` |
| `excludeTitles` | この件名（完全一致）の予定はコピーしない。そのソースの全コピー先に効く | `['予定あり']` |

**destinations 内の設定項目:**

| 項目 | 説明 | 例 |
|------|------|-----|
| `calendarId` | コピー先カレンダーID | `'primary'` |
| `eventTitle` | このコピー先専用のタイトル（省略でデフォルト値） | `'外出'` |
| `eventColor` | このコピー先専用の色（省略でデフォルト値） | `6` |
| `organizerDestinations` | 主催者条件で別カレンダーへ振り分け（任意） | 上記セクション参照 |

## イベントカラー一覧

| 番号 | 色 |
|------|-----|
| 1 | ラベンダー |
| 2 | セージ |
| 3 | ブドウ |
| 4 | フラミンゴ |
| 5 | バナナ |
| 6 | ミカン |
| 7 | ピーコック |
| 8 | グラファイト |
| 9 | ブルーベリー |
| 10 | バジル |
| 11 | トマト |

## 共通設定 (getCommonConfig)

| 設定項目 | 説明 | デフォルト |
|---------|------|-----------|
| `DAYS_BEFORE` | 過去何日分を同期 | `7` |
| `DAYS_AFTER` | 未来何日分を同期 | `30` |
| `COPY_ALL_DAY_EVENTS` | 終日イベントもコピー | `false` |
| `EXCLUDE_NOT_ATTENDING` | 招待されているが「いいえ」または未回答の予定を同期対象から除外。コピー先に `includeUnresponded: true` を付けると、そのコピー先にだけ未回答の招待もコピーする（辞退した招待は除外のまま） | `true` |
| `FREE_IF_LONGER_THAN_HOURS` | この時間を超える予定は「予定あり」設定のコピー先でも「空き時間」としてコピーする（宿泊・旅行などで空き時間表示が何日も埋まるのを防ぐ）。`0` で無効 | `24` |
| `DEBUG_MODE` | デバッグログを出力 | `false` |

## 便利な関数

| 関数名 | 説明 |
|-------|------|
| `syncCalendars()` | 手動で同期を実行 |
| `listCalendars()` | 利用可能なカレンダー一覧を表示 |
| `setupTrigger()` | 15分ごとの自動同期を設定 |
| `setupHourlyTrigger()` | 1時間ごとの自動同期を設定 |
| `removeTriggers()` | 自動同期を停止 |
| `clearSyncedEvents()` | 全ペアの同期予定を削除 |
| `clearSyncedEventsForPair(index)` | 特定ペアの同期予定を削除 |

## 注意事項

- コピー元カレンダーへのアクセス権限が必要です
- Google Apps Script の実行時間制限（6分/回）があります
- 大量の予定がある場合は `DAYS_BEFORE` / `DAYS_AFTER` を小さくしてください

## 他社カレンダー（Outlookなど）との連携

このスクリプトのコピー先はGoogleカレンダー限定です。Outlookなど他社カレンダーに「予定あり」だけを見せたい場合は、次の手順で「中継カレンダー」を経由させます。

1. Googleで「予定あり」専用の新規カレンダーを作成する（例: `Busy Block`）
2. `getSyncPairsRaw()` の `destinations` にこの新規カレンダーを追加し、`eventTitle: '予定あり'`, `showAsBusy: true` を指定する

   ```javascript
   {
     name: '本業カレンダー',
     sourceCalendarId: 'work@example.com',
     destinations: [
       { calendarId: 'primary' }, // 既存の全文コピー
       { calendarId: 'busy-block@group.calendar.google.com', eventTitle: '予定あり', showAsBusy: true, descriptionMode: 'none' },
     ],
   }
   ```

3. `Busy Block` カレンダーの設定画面 → 「カレンダーの統合」→ **Secret address in iCal format** をコピーする
   （Public address は非公開のまま使えないため、必ず Secret address を使う）
4. Outlook側で「インターネットカレンダーの購読」にそのURLを貼る

これでOutlook側にはタイトル・詳細を伏せた「予定あり」だけが数十分単位のラグで反映される。双方向・即時反映が必要な場合は OneCal / Reclaim.ai 等のサードパーティ同期サービスを検討してください。

### Google と Outlook を相互に同期する（Power Automate）

Outlookで購読したカレンダーは「別の予定表」として扱われ、同僚のスケジュールアシスタント（空き時間表示）には出ません。逆に Outlook の予定表を ICS で Google に取り込むと、反映に数時間〜1日かかります。
フロー `Google Outlook Calendar Sync` を使うと、1本のフローで次の2方向を最大15分の遅れで同期できます（購読・ICS 取り込みは不要。管理者の承認・アプリ登録・Premium ライセンスも不要）。

| 向き | 読む | 書く | コピーの目印 |
|---|---|---|---|
| Google → Outlook | Google のコピー元カレンダー（`--google-source`） | Outlook の既定の予定表 | カテゴリ `GcalSync` |
| Outlook → Google | Outlook の既定の予定表 | Google の専用カレンダー（`--google-target`） | 説明欄の `[OutlookSync]` |

- 使うのは標準の Google Calendar コネクタと Office 365 Outlook コネクタです。組織のデータ損失防止（DLP）ポリシーで両者の併用が禁止されていると使えません
- 15分ごとに、今から60日先までの予定を差分同期します（件名・開始・終了などが同じものはそのまま、増えた分を作成、消えた分を削除）
- 2方向は並列に動きます。片方が失敗してももう片方は最後まで実行され、実行履歴は「失敗」になります
- フローが削除するのは、上の表の目印が付いた予定だけです。手入力の予定には触れません（自分の予定に `GcalSync` や `[OutlookSync]` を手で付けると削除対象になるので付けないでください）
- 往復のループを防ぐため、Outlook → Google は `GcalSync` の予定を、Google → Outlook は `[OutlookSync]` の予定を読み飛ばします。`--google-source` と `--google-target` に同じカレンダーを指定すると zip を作りません
- Google → Outlook
  - Google Calendar コネクタは予定あり/空きを返さないため、「24時間を超える予定は空き」と判定します（GAS の `FREE_IF_LONGER_THAN_HOURS` 既定値と同じ）
  - 件名はコピー元のものをそのまま使います。伏せたい場合は、上の「中継カレンダー」手順2で `destinations` に指定する `eventTitle` で匿名化してください
- Outlook → Google
  - 件名はそのままコピーします。空き時間（free）の予定と終日予定もコピーします
  - Outlook の本文（説明）も、Google の説明欄の `[OutlookSync]` の行の後ろにコピーします。HTML の本文は `<body>` の中身だけを使い、7000文字を超える分は切り捨てます。本文付きで作れなかった場合（長すぎるなど）は、本文なしで作ります。会社の予定の本文が Google 側に入るので、扱いに問題がないか確認してから使ってください
  - 同期は件名・開始・終了で比較するため、本文だけを変えた場合は Google 側に反映されません（件名か時間が変わると作り直され、そのときの本文が入ります）。この機能を入れる前にコピー済みの予定も、作り直されるまで本文は空のままです
  - 他の人から招待された会議も、既定の予定表に入っていればコピーします（未回答・仮承諾を含む）。辞退して予定表から消えた会議はコピーしません
  - Google Calendar コネクタは予定あり/空きを指定できないため、Google 側ではすべて「予定あり」になります。空き扱いにしたい場合は、GAS のコピー先の `showAsBusy` や `FREE_IF_LONGER_THAN_HOURS` で調整してください

#### 手順

1. Google → Outlook のコピー元にする Google カレンダーの **カレンダーID** を調べる（Googleカレンダーの設定 → 対象カレンダー →「カレンダーの統合」→「カレンダー ID」。例: `xxxx@group.calendar.google.com`）
2. Outlook → Google のコピー先にする**専用カレンダー**を Google で新規作成し（例: `Outlook Copy`）、同じようにカレンダー ID を調べる
3. インポート用の zip を生成する。`--outlook` は既定の予定表の名前（省略時は `Calendar`）。Outlook の画面が日本語で「予定表」と表示されていても、コネクタが返す名前は `Calendar` なので、通常は省略してよい

   ```bash
   npm run build:flow -- --google-source "xxxx@group.calendar.google.com" --google-target "yyyy@group.calendar.google.com" --outlook "Calendar"
   ```

   `dist/calendar-sync.zip` が出力されます（カレンダーIDはこのzipにだけ入り、リポには入りません）。
4. 以前の片方向フロー `Google to Outlook Sync` をインポート済みなら、オフにして削除する（Outlook にある `GcalSync` の予定は残してよい。新しいフローが同じものとして引き継ぎます）
5. [Power Automate](https://make.powerautomate.com) →「マイ フロー」→「インポート」→「パッケージのインポート (レガシ)」で zip をアップロードする
6. 「関連リソース」の2つの接続で「インポート時に選択」を開き、それぞれ自分の接続を選ぶ（無ければ新規作成）→「インポート」
   - Office 365 Outlook: 会社のアカウント
   - Google Calendar: 2つの Google カレンダーを持つ Google アカウント
7. フロー `Google Outlook Calendar Sync` を開き、`O2G_Create_event`（Google の「Create an event」）の件名・開始・終了・終日・説明（`[OutlookSync]` で始まり、Outlook の本文が続く）が埋まっていることを確認する。空欄やインポート時の `WorkflowOperationParametersExtraParameter` エラーが出る場合は、古いリポジトリで zip を作っています。最新にして zip を作り直してください
8. フローをオンにして「テスト」で手動実行し、Outlook の既定の予定表と Google の専用カレンダーに予定が入ることを確認する。もう一度実行して、作成・削除が両方向とも 0 件なら正常（終日予定が毎回作り直される場合は報告してください）
9. GAS の `SYNC_PAIRS_JSON` で、ICS 取り込みカレンダーをコピー元にしていたペアの `sourceCalendarId` を専用カレンダーの ID に差し替える。動作を確認したら、Google 側の ICS 取り込みカレンダーと Outlook 側の購読は削除してよい

Outlook側の予定表はIDではなく名前で実行時に探すため、インポート後にフローを編集する必要はありません。名前を変えた場合は zip を作り直して再インポートしてください。

#### 注意

- 反映の遅れは最大15分（＋GAS側の同期間隔）です
- Outlook 側は1回に最大256件（Google → Outlook の書き込み先は999件）、Google 側は一覧の1ページ目（最大250件）までしか読めません。60日分がそれを超えると取りこぼします
- 指定した名前のOutlook予定表が見つからない場合、フローは何も削除せずに失敗します（実行履歴に `Parameter 'calendarId' cannot be null or empty.` と出ます）。`--outlook` を見直して zip を作り直してください
- `--google-source` に、Outlook の予定を取り込んだカレンダー（ICS 取り込みや、それをコピー元にした中継カレンダー）を含めないでください。Outlook → Google の専用カレンダーと同じ予定が別経路で Outlook に戻り、重複します
- フローをやめるときは、フローをオフにしたあと、Outlookでカテゴリ `GcalSync` の予定を絞り込んで削除し、Google の専用カレンダーを削除してください

### 戻ってきたコピーを無視する（`excludeTitles`）

コピー先の予定を別サービスが読み、それがまたコピー元に戻ってくる構成では、同じ予定が二重に入ります。
例: 「予定あり」をOutlookの予定表へ入れ、そのOutlookの予定表をICSでGoogleに取り込み、さらにこのスクリプトのコピー元にしている場合。

コピー元ごとに `excludeTitles` を指定すると、件名が完全一致する予定をコピーしません。

```javascript
{
  name: 'Outlook',
  sourceCalendarId: 'xxxx@import.calendar.google.com',
  eventTitle: '',
  excludeTitles: ['予定あり'], // 戻ってきた「予定あり」は無視する
  destinations: [
    { calendarId: 'outlook-copy@group.calendar.google.com', descriptionMode: 'full' },
  ],
}
```

- 判定は前後の空白を除いた完全一致です（「午後予定ありのため不在」は除外されません）
- すでにコピー済みの予定は、次回の同期で自動的に削除されます
- コピー元に、同じ件名の本物の予定がある場合はそれもコピーされなくなります

### コピー元を付け替えたときの掃除（`clearOrphanedSyncedEvents`）

コピー先からコピー元を外したり、別のコピー元に付け替えたりすると、外したコピー元から作られた既存のコピーは誰にも管理されなくなり、残り続けます。
設定変更をデプロイしたあと、GASエディタで次の順に実行します。

1. `syncCalendars()` — 新しい設定でのコピーを先に作る
2. `previewOrphanedSyncedEvents()` — 削除対象をログに出すだけで、削除はしない。内容を確認する
3. `clearOrphanedSyncedEvents()` — 現在の設定に無い組み合わせのコピーだけを削除する

- 必ず新しい設定がデプロイされてから実行してください。古い設定のまま実行すると、新しく追加したコピー元のコピーが削除対象になります
- 対象は、現在の設定でコピー先になっているカレンダーの、同期期間内（`DAYS_BEFORE`〜`DAYS_AFTER`）の予定です。どのペアのコピー先でもなくなったカレンダーは走査しないので、コピー先から完全に外す場合は、外す前に `clearSyncedEventsForPair()` で消してください
- このスクリプトが作ったコピー以外（手入力の予定など）は削除しません

## 会社 Outlook カレンダー（Microsoft Graph）の疎通確認

GAS から Microsoft Graph で会社の Outlook カレンダーを読めるかを確かめます。読み取りしかしません。
秘密の値はコードにも GitHub にも置かず、スクリプトプロパティにだけ入れます。

### 1. 会社テナントでアプリを登録する（Entra ID）

1. Entra 管理センター → **App registrations** → **New registration**
   - Supported account types: **この組織ディレクトリのみ（シングルテナント）**
   - Redirect URI: **Web** / `https://script.google.com/macros/d/<SCRIPT_ID>/usercallback`
     （`<SCRIPT_ID>` は本番 GAS のスクリプト ID。`graphShowAuthUrl()` のログにも出ます）
2. **API permissions** → Microsoft Graph → 委任されたアクセス許可 → `Calendars.ReadWrite` と `offline_access`
3. **Certificates & secrets** → New client secret（最長 24 か月。期限前に作り直して入れ直す）
4. Overview の **Directory (tenant) ID** と **Application (client) ID**、作ったシークレットの **Value** を控える

### 2. スクリプトプロパティに入れる

**A. コマンドで入れる（`npm run set-props`）**

`gws` の Apps Script API（`scripts.run`）で `setScriptProperties` を呼びます。初回だけ次の準備が必要です。

1. GAS エディタ → プロジェクトの設定 → Google Cloud Platform プロジェクト → **プロジェクトを変更**で、
   `gws` の OAuth クライアントと同じ標準 GCP プロジェクトに紐付ける（そのプロジェクトで Apps Script API を有効化）
2. このリポジトリの変更が `main` にデプロイ済みであること（`executionApi` が manifest に入る）
3. GAS エディタ → デプロイ → 新しいデプロイ → 種類「API 実行可能」、アクセスできるユーザー「自分のみ」で 1 回デプロイ
   （`devMode: true` で最新のコードを実行するので、以後はデプロイし直さなくてよい）

```bash
cp .env.local.example .env.local   # 値を入れる。.env.local は git に入らない
npm run set-props -- --dry-run     # 送るキー名だけ確認
GAS_SCRIPT_ID=<SCRIPT_ID> npm run set-props
```

- 送れるのは `GRAPH_TENANT_ID` / `GRAPH_CLIENT_ID` / `GRAPH_CLIENT_SECRET` だけです。他のキーは GAS 側でも拒否します
- 値は画面に出しませんが、`gws` の引数として一瞬プロセス一覧に載ります。共有マシンでは B を使ってください

**B. 手で入れる**

GAS エディタ → プロジェクトの設定 → スクリプト プロパティに、上の 3 つを追加します。

### 3. 再承認と同意

1. この変更をデプロイすると、権限（外部への接続）が増えるため **GAS エディタで任意の関数を 1 回実行して再承認**します。
   しないと既存のトリガー（同期）が止まります。GCP プロジェクトを変えたときも同じです
2. `graphShowAuthUrl()` を実行し、ログの URL を開いて**会社アカウント**で同意する
3. `graphProbe()` を実行し、ログに「カレンダー N 件」「今後 7 日の予定 N 件」が出れば成功

- 同意画面で「管理者の承認が必要」と出た場合は、テナントがユーザー同意を許可していません。この方式は使えないので Power Automate 方式に切り替えます
- やり直すときは `graphReset()` でトークンを消します
- OAuth2 ライブラリは manifest でバージョン 43（v1.43.0）を指定しています

## ライセンス

[MIT License](LICENSE)
