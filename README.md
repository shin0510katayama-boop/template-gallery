# Template

よく使う文章(メール定型文、返信テンプレなど)を保存しておいて、ボタン一つでクリップボードにコピーできるシンプルなWebアプリです。

**公開URL:** https://template-gallery-tan.vercel.app

## 使い方

1. 右下の「＋」を押し、タイトル・カテゴリ・本文を入力して保存
2. カードの「コピー」ボタンでクリップボードにコピー
   - カードに出る本文は4行まで。「プレビュー」（または本文をタップ）で、いまの入力・選択でコピーされる全文を開ける。開いた画面からもコピーできる
3. 検索欄・カテゴリ絞り込みでテンプレートを探せる
   - テンプレート自体の削除は、誤タップ防止のためカードではなく「編集」ダイアログの左下にある
4. 【分岐】〔入力欄〕を使うカードでは、入力した内容を「＋ この内容を保存」で一時保存できる。保存した内容は各行の「コピー」でワンタップコピー、「編集」で呼び出して続きを書ける、「削除」でその1件を消せる。「選択」を押すとチェックボックスが出て、複数まとめて削除（1件だけ選べば編集・名前とグループの変更）ができる。一覧は追加した順（新しいものが下）で、編集しても並びは変わらない。保存時にグループ（例: 5講）を付けると、そのカードの一時保存がグループごとの見出しにまとまる（見出しをタップで開閉。グループを使っていないカードは今までどおりの一覧）
5. 上の「書き出し」でJSONファイルとしてバックアップ。復元・他端末への移行は、右下の「＋」を長押しして「読み込み」を選ぶ（キーボードでは「＋」にフォーカスして下矢印）

データはブラウザの localStorage に保存されます。「同期」に合言葉を入れると、このアプリの `/api/sync`（Vercelの関数＋Upstash Redis）とも同期します（開いたとき・前面に戻したとき・保存の1.5秒後）。一時保存1件ごとに突き合わせ（`sync-merge.js`）、片方に無いだけの枠は残し、削除した枠だけを記録して消します。消すのと同時に別の端末で書いた枠は、書いた文を優先して残します。合言葉に期限はありません（ver1.14.0でGitHubトークン方式から切り替え）。

「同期」の中の「鍵」で、サーバーには読めない形（暗号化）の保存に切り替えられます。切り替えの手順、鍵をなくしたとき、戻し方は [docs/encrypted-storage.md](docs/encrypted-storage.md) を参照。授業日が過ぎた枠は「過去」にまとまります。

PCのChromeに入れる拡張機能（`extension/`）で、Comiruの「本日の担当生徒一覧」から今日の枠を用意できます。入れ方と動きは [docs/comiru-extension.md](docs/comiru-extension.md) を参照。

### サーバー側の設定（Vercel）

- Storage → Upstash for Redis を作ってこのプロジェクトに接続（`KV_REST_API_URL` / `KV_REST_API_TOKEN` が入る）
- 環境変数 `SYNC_SECRET` に合言葉を入れる → 再デプロイ
- 書き込みのたびに直前の版を `template:sync:history` に30件まで残す

### PCから読み書きする（AI・定期タスク用）

```
node tools/sync-cli.mjs pull      # %USERPROFILE%\.template-sync\work\templates.json に取得
# templates.json を編集（tools/add-saved-inputs.mjs などは work フォルダで実行）
node tools/sync-cli.mjs push      # 変更に印を付け、スマホ側の変更とマージして書き込む
```

合言葉は `%USERPROFILE%\.template-sync\secret.txt`（またはTEMPLATE_SYNC_SECRET）から読む。work フォルダには一時保存（人名を含む）が入るので、gitに入れない。

バイト業務のAIエージェント向け手順は [docs/baito-agent-handoff.md](docs/baito-agent-handoff.md) を参照。

## 試験

```
npm test
```

架空のデータと手元の仮サーバーだけを使い、本番の `/api/sync` には触れません。拡張機能を本物のChromiumで通しで動かす試験は `test/browser/extension.mjs`（playwrightが別に要る。使い方はファイルの先頭）。

## ローカルで確認する場合

```
python3 -m http.server 8000
```

`http://localhost:8000` を開いてください。
