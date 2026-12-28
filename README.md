# 指導報告書（Template）

担当生徒ごとに書き込むと、指導報告書の文になるWebアプリです。書いた文はコピーしてComiruに貼ります。

**公開URL:** https://template-gallery-tan.vercel.app

## 使い方

1. **一覧**：今日の授業が時間割の表で並び、今の講に黄色の印が付く。行を押すと記入に進む。枠は拡張機能が用意するか、「枠を足す」で手で足す
2. **記入**：1ページの中で全部書ける。質問・印象・授業のポイントは「なし・可・なし」から始まり、欄が全部埋まると「記入済み」。書いた内容は自動で保存される。「授業のポイント」は「あり」のときだけ「ポイントの内容」の欄が出る
3. **完成文**：「完成文を見る」の先で字数と文を確かめる。まだの欄があれば名前が出る。「全文をコピー」。Comiruに写したら「転記済みにする」
4. **過去の分**：授業日が過ぎた枠が入る。転記済みの枠も、その日のうちは一覧に残る。暗号化した保存場所に切り替えた後は、転記済みの枠と空の枠が30日で消える（切り替える前は自動では消えない）。書いてあって転記していない枠は消えない。転記済みの枠を書き直すと、印が外れる
5. **設定**：同期（合言葉）、鍵と控え、名簿の取り込みの結果、ひな形の文面、ファイルへの書き出しと読み込み（読み込みは、この端末にない枠だけを足す）

データはブラウザの localStorage に保存されます。「設定」で合言葉を入れると、このアプリの `/api/sync`（Vercelの関数＋Upstash Redis）とも同期します（開いたとき・前面に戻したとき・保存の1.5秒後。打っている間は待ち、アプリを裏に回すときは打ちかけでも送る）。失敗したときは30秒ごとに自動で再試行し、「今すぐ再試行」も出ます（合言葉や鍵の間違いは、直すまで再試行しません）。一時保存（枠）1件ごとに突き合わせ（`sync-merge.js`）、片方に無いだけの枠は残し、削除した枠だけを記録して消します。消すのと同時に別の端末で書いた枠は、書いた文を優先して残します。2台で同じ欄を書いたときは、後に保存した文をその枠に、もう片方を「名前（別の端末の文）」という枠に残します。確かめて、要らなければその枠を消します。

「設定」の「鍵」で、サーバーには読めない形（暗号化）の保存に切り替えられます。切り替えの手順、鍵をなくしたとき、戻し方は [docs/encrypted-storage.md](docs/encrypted-storage.md) を参照。

PCのChromeに入れる拡張機能（`extension/`）で、Comiruの「本日の担当生徒一覧」から今日の枠を用意できます。入れ方と動きは [docs/comiru-extension.md](docs/comiru-extension.md) を参照。

自分のPCとつないだ端末では、「今後の課題」の右に「候補」が出ます。押すと教材と単元だけがPCのGemini（Antigravity）に渡り、文が3つ返ります。つながらないときも、記入・保存・同期はそのまま使えます。始め方・守り・やめ方は [docs/next-focus-suggestions.md](docs/next-focus-suggestions.md) を参照。

### 直すときの場所

- 使い勝手の決めごと（選択の初期値、転記済みの枠をその日の一覧に残すか）は `report.js` の `RULES`
- 記入欄の見た目（空・入力中・記入済み）は `field.css` だけで決まる。それ以外の見た目は `style.css`
- 文の作り方と「記入済み」の決まりは `report.js`。PCの `tools/render-saved-inputs.mjs` も同じものを使う
- 「今後の課題」の候補は `suggest.js`（送る内容と名前の判定）と `tools/suggest-server.mjs`（PCの受付）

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

架空のデータと手元の仮サーバーだけを使い、本番の `/api/sync` には触れません。拡張機能を本物のChromiumで通しで動かす試験は `test/browser/extension.mjs`、画面をiPhoneの幅のWebKitで確かめて画像を残す試験は `test/browser/screens.mjs`、候補の画面は `test/browser/suggest.mjs`（どれもplaywrightが別に要る。使い方はファイルの先頭）。

## ローカルで確認する場合

```
python3 -m http.server 8000
```

`http://localhost:8000` を開いてください。
