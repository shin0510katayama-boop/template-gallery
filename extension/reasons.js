// 失敗の理由。Fixed sentences only, so nothing read from a page can end up in them.
const REASONS = {
  not_open: "Comiruの一覧を開けませんでした。ログインが切れていないか確かめてください",
  login: "Comiruのログインが切れています。ログインし直してください",
  no_heading: "Comiruのページに「本日の担当生徒一覧」が見つかりません",
  no_date: "一覧の日付を読めません",
  date_mismatch: "一覧の日付が今日ではありません",
  no_table: "一覧の表が見つかりません",
  unreadable_row: "読めない行があります",
  duplicate_row: "同じ生徒が同じ講に2回出ています",
  empty_unsure: "0人なのか、読み込めていないのか分かりません",
  still_changing: "一覧の表示が落ち着きませんでした",
  no_window: "Chromeの画面が開いていません",
  app_not_open: "指導報告書アプリを開けませんでした",
  app_old: "開いているアプリが古い版です。アプリを読み込み直してください",
  app_no_secret: "このChromeのアプリに合言葉が入っていません",
  app_not_encrypted: "アプリがまだ暗号化に切り替わっていないので、保存しませんでした",
  app_no_template: "アプリに「指導報告書」のひな形が見つかりません",
  app_busy: "アプリで入力中です",
  app_sync: "アプリの同期ができませんでした",
  timeout: "時間内に終わりませんでした",
  unknown: "思わぬ理由で止まりました",
};
const reasonOf = (code) => REASONS[code] || REASONS.unknown;
