// The ひな形 as it is in use (wording only), with short made-up ids.
export const SHELL = {
  id: "report", title: "指導報告書", category: "",
  body: "◇疑問解決・予習・復習・問題演習\n\n教材「〔教材〕」\n単元「〔単元〕」\n\n・授業内容、様子\n〔教材〕を使用して、〔単元〕の〔内容〕を行いました。【質問】。集中して取り組むことができていました。 \n\n・今後の課題\n〔今後の課題〕引き続き頑張【印象】ましょう。\n\n【授業のポイント】\n〔授業のポイント〕",
  slots: [
    { id: "q", label: "質問", options: [
      { id: "q1", label: "なし", text: "自分で考えて学習することができていました" },
      { id: "q2", label: "あり", text: "疑問点に関しては質問対応を行いました" },
      { id: "q3", label: "＊予習＊", text: "各単元の解説を行い、都度問題を解いてもらいました" }] },
    { id: "mood", label: "印象", options: [{ id: "m1", label: "可", text: "り" }, { id: "m2", label: "秀", text: "っていき" }] },
    { id: "point", label: "授業のポイント", options: [{ id: "p1", label: "なし", text: "" }, { id: "p2", label: "あり", text: "授業のポイント" }] },
  ],
  fields: ["教材", "単元", "内容", "今後の課題", "授業のポイント"].map((label, i) => ({ id: ["book", "unit", "work", "next", "tip"][i], label, default: "" })),
  savedInputs: [], createdAt: 1, updatedAt: 1,
};
