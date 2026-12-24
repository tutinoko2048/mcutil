# Minecraft Bedrock Development Support CLI

マイクラ統合版の開発を支援するCLIツールの仕様書

## deps

- pnpm
- https://github.com/SBoudrias/Inquirer.js
- typescript
- gunshi

## basic features

## `mcutil`

各core featureをTUIで選択して実行

## `mcutil -v` / `mcutil --version`

バージョン情報を表示

## `mcutil -h` / `mcutil --help`

ヘルプ情報を表示

## `--debug`

エラーが起きたときは `Error: <メッセージ>` の1行だけを表示し、終了コード1で終了する。`--debug` を付けると、スタックトレースと原因（cause）も表示する。どのコマンドにも付けられる

## core features

### `mcutil init` / `mcutil create [folder]`

テンプレートを展開する。種類は選択するか、`--type <bp|rp|behavior|resource>` で指定する。`behavior` は `bp`、`resource` は `rp` と同じ。

- `bp`: GitHubの `scriptapi-addon-template` の最新 `main` を `git clone --depth 1` で取得して展開する。`.git` は展開しない
- `rp`: リソースパックの `manifest.json`（`resources` モジュールのみ）だけを作成する

- `init`: 現在のフォルダへ展開
- `create`: フォルダ名またはパスを入力（引数でも指定可能）。相対パスは現在のフォルダを基準に解決し、絶対パスも使用可能。既存フォルダへも展開可能
- 同名ファイルがあれば、最初に一度「置き替え」「skip」「展開側の名前に連番を付ける」から選び、すべての衝突へ適用。`--conflict <replace|skip|rename>` で指定すると選択を省く
- `manifest.json` のheaderと各moduleのUUIDを個別に生成
- アドオン名を入力し、`manifest.json` の `header.name` に設定。初期値は展開先フォルダ名。`--name <name>` で指定すると入力を省く（空ならエラー）

### `mcutil link`

今いるフォルダをマイクラ統合版内のアドオンフォルダにリンクする (mklink /D "%TARGET_DIR%" "%CUR_DIR%")

- フォルダ名を指定(text input)
  - デフォルトは現在のparentフォルダ名
- mklink先を選択
  - release: `%APPDATA%\Minecraft Bedrock\Users\Shared\games\com.mojang\development_behavior_packs\`
  - preview: `%APPDATA%\Minecraft Bedrock Preview\Users\Shared\games\com.mojang\development_behavior_packs\`
  - custom: ユーザーが指定したパス

### `mcutil pkg`

型定義ファイルのインストール支援ツール
対象: `@minecraft/server` `@minecraft/server-ui` `@minecraft/server-net` `@minecraft/server-admin` `@minecraft/diagnostics` `@minecraft/vanilla-data` `@minecraft/server-gametest`
npm apiからバージョン一覧を取得し、release, stable-beta, preview-beta等で利用可能なバージョンを選択してインストールできるようにする
`@minecraft/vanilla-data` 以外は、stable, previewごとに全パッケージへ共通するMinecraftバージョンへ一括更新できるようにする
任意の複数パッケージ選択も可能にし、インストール済みを初期選択する。`@minecraft/vanilla-data` は個別更新のみ
`--latest <stable-beta|preview-beta>` を指定すると、インストール済みの一括更新対象パッケージのうち今がbeta系（stable-beta, preview-beta, preview-rc）のものを、そのカテゴリ（正式版/プレビュー版Minecraft向けbeta）で共通する最新のMinecraftバージョンへ対話なしで更新する（CI用）。release のものとバージョンを読み取れないものは更新せず、スキップしたことを表示する。一括更新は1回のインストールで行い、失敗時にパッケージ間でバージョンがずれないようにする
位置引数でパッケージ名か `*` を含むglobを指定すると、インストール済みのうちそれに当たるものだけを、今のカテゴリに関係なく一括更新する。どのパッケージにも当たらない指定はエラー。`--latest` があれば対話なし、なければ対話でバージョンを選ぶ
インストール成功後、manifest.jsonがあれば選択したScript APIモジュールのdependenciesを追加・更新。プレリリースは `"beta"`、安定版はsemver文字列。`@minecraft/vanilla-data` は対象外
manifest.jsonの既定の場所は今のフォルダ。`--manifest <path>` でファイルかそのフォルダを指定でき、指定した場所にない場合はインストール前にエラーにする。既定の場所に見つからなかったときは、更新しなかったことを表示する。manifest.jsonはインストール前に読み込んで検証し（コメント付きも可）、壊れていればインストールせずにエラーにする。書き換えは該当する値の置き換えと依存の追加だけにし、それ以外の書式（コメント、1行の配列、インデント、改行コード）は残す
ちゃんとソートして見やすくする
現在のバージョンもpackage.jsonから取得し、表示する
使用するパッケージマネージャーを自動検出。不明な場合は選択肢を表示
依存が `catalog:` / `catalog:<name>` の場合は、catalog の定義側のバージョンを更新し、package.json の `catalog:` は残す。pnpm は最寄りの pnpm-workspace.yaml、yarn はルートの .yarnrc.yml を、コメントやアンカーを保ったまま書き換えてから `install` を1回実行する。bun はルートの package.json の catalog を `bun add --catalog` で更新する。npm は catalog に対応していないためエラーにする。現在のバージョンには catalog の値を表示し、catalog に見つからない場合はそう表示する

## その他

- core featuresは今後追加予定
  - core featureごとに別のファイルで管理し、拡張しやすいようにする
