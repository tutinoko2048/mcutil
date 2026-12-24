# mcutil

Minecraft Bedrock Edition（統合版）のアドオン開発を支援するCLIツールです。

(This is a vibe-coded project mainly for my personal use)

## 機能

### 🧱 `init` / `create`

テンプレートを展開します。種類は最初に選ぶか、`--type` で指定します（`behavior` / `resource` も可）。

- `bp`: [Script APIアドオンのテンプレート](https://github.com/tutinoko2048/scriptapi-addon-template)の最新 `main`。`git` が必要です。テンプレートの `.git` はコピーしません。
- `rp`: リソースパックの `manifest.json` だけを作成します。

どちらも `manifest.json` のヘッダーと各モジュールには別々のUUIDを生成します。

アドオン名を入力すると、`manifest.json` の `header.name` に設定します。初期値は展開先のフォルダ名です。`--name` で指定すると入力を省けます。

- `init` は現在のフォルダに展開します。
- `create` は入力した相対パスまたは絶対パスのフォルダを作成して展開します。既存のフォルダも使用できます。
- 同名ファイルがある場合は、最初に一度「置き替え」「skip」「展開側に連番を付けて保存」を選びます。`--conflict <replace|skip|rename>` で先に決めておくこともできます。
- フォルダ・`--type`・`--name` をすべて指定し、既存のフォルダに展開するときは `--conflict` も付けると、対話なしで実行できます。

### 🔗 `link`

現在のフォルダをMinecraftの開発用リソースパック/ビヘイビアパックフォルダへリンクします。
Windowsの `mklink /D` 相当の処理を行うため、即座に実機で確認できるようになります。

- **Release / Preview** 版のどちらへリンクするか選択可能
- フォルダ名の指定が可能（デフォルトは現在のフォルダ名）
- **注意**: シンボリックリンクの作成には**管理者権限**が必要です。

### 📦 `pkg`

`@minecraft/server` などの主要パッケージのバージョン管理を支援します。

- npmレジストリからバージョン一覧を取得し、`release`, `stable-beta`, `preview-beta`, `preview-rc` などのカテゴリごとに分類およびソートして表示
- `@minecraft/vanilla-data` を除く全対象パッケージを、`stable` / `preview` ごとに共通するMinecraftバージョンへ一括更新
- 任意の対象パッケージを複数選択して、共通するMinecraftバージョンへ一括更新（`@minecraft/vanilla-data` は個別更新）
- `--latest stable-beta` / `--latest preview-beta` を付けると、インストール済みのbeta系（`release` 以外）のパッケージを、正式版/プレビュー版Minecraft向けbetaのうち共通する最新バージョンへ対話なしで一括更新（CI向け）。`release` のパッケージと、バージョンを読み取れないパッケージは更新せず、その旨を表示
- パッケージ名（`@minecraft/*` のようなglobも可）を引数に並べると、インストール済みのうちそのパッケージだけを、今のバージョンに関係なく一括更新。`--latest` と組み合わせると対話なし、なしなら対話でバージョンを選択
- インストール成功後、`manifest.json` があれば選択したScript APIモジュールの依存関係も追加・更新。プレリリースは `"beta"`、安定版は `"2.9.0"` のようなバージョン文字列を設定（`@minecraft/vanilla-data` は対象外）。既定は今のフォルダの `manifest.json` で、`--manifest <path>` でファイルかそのフォルダを指定できる。見つからなかったときはその旨を表示。書き換えるのは該当する `version` の値（と追加する依存）だけで、コメントやインデント、改行コードなどの書式はそのまま残す
- 現在プロジェクトにインストールされているバージョンも表示
- プロジェクトのパッケージマネージャ（`pnpm`, `npm`, `yarn`, `bun`）を自動検出してインストール
- monorepoの catalog（`catalog:` / `catalog:<name>`）で管理しているパッケージにも対応。`package.json` の `catalog:` はそのままに、catalog の定義側のバージョンを書き換える
  - pnpm: 最寄りの `pnpm-workspace.yaml` の `catalog` / `catalogs` を書き換えて `pnpm install`（コメントやアンカーは保持）
  - yarn: ルートの `.yarnrc.yml` の `catalog` / `catalogs` を書き換えて `yarn install`
  - bun: ルートの `package.json` の `workspaces.catalog(s)`（またはトップレベルの `catalog(s)`）を `bun add --catalog` で更新
  - catalog はワークスペース全体で共有されるため、同じエントリを使う他のパッケージのバージョンも一緒に変わる。現在のバージョンは `2.13.0-beta.1.26.71-stable (catalog:mc)` のように catalog の値を表示

## 使い方

### インストール

```bash
npm install -g @tutinoko2048/mcutil
```

### 実行

```bash
# 対話モードで機能を選択
mcutil

# Link機能の直接実行（管理者権限推奨）
mcutil link

# 現在のフォルダにテンプレートを展開
mcutil init

# フォルダ名を対話入力するか、相対・絶対パスで直接指定
mcutil create
mcutil create my-addon
mcutil create C:\Projects\my-addon

# 種類を指定して展開（bp・behavior: ビヘイビアパック / rp・resource: リソースパック）
mcutil create my-addon-rp --type rp

# 対話なしで展開（CI やスクリプト向け）
mcutil create my-addon --type bp --name "My Addon"
mcutil init --type bp --name "My Addon" --conflict skip

# Pkg機能の直接実行
mcutil pkg

# インストール済みのbeta系パッケージを、正式版Minecraft向けbetaの共通する最新バージョンへ対話なしで更新
mcutil pkg --latest stable-beta

# 指定したパッケージだけを更新（release のパッケージも対象）
mcutil pkg --latest stable-beta @minecraft/server-net
mcutil pkg --latest stable-beta "@minecraft/*"

# パックのフォルダにある manifest.json も更新
mcutil pkg --latest stable-beta --manifest pack

# エラー時にスタックトレースも表示（どのコマンドにも付けられる）
mcutil pkg --debug
```

## 動作環境

- Windows (Minecraft Bedrock Edition)
- Node.js
