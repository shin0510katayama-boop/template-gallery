// いつ読むか。Times are Japan time, whatever the PC is set to.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Schedule = factory();
})(globalThis, () => {
  const MIN = 60e3;
  const HOUR = 60 * MIN;
  const today = (now) => new Date(now + 9 * HOUR).toISOString().slice(0, 10);
  const at = (day, hhmm) => Date.parse(`${day}T${hhmm}:00+09:00`);

  /** Today's reading times: noon, and 30 minutes before the first lesson. While today's list
   * has not been read, the first lesson is unknown, so the earliest one there is (13:15). */
  function slots(now, ok) {
    const day = today(now);
    const read = ok && ok.date === day ? ok : null;
    const first = read ? read.first : "13:15";
    return [at(day, "12:00"), ...(first ? [at(day, first) - 30 * MIN] : [])].sort((a, b) => a - b);
  }
  /** `ok`: the last success, { date, at, first: "HH:MM" | null }. */
  function due(now, ok) {
    if (!ok || ok.date !== today(now)) return true;
    return slots(now, ok).some((s) => s <= now && ok.at < s);
  }
  function next(now, ok) {
    return slots(now, ok).find((s) => s > now) || at(today(now + 24 * HOUR), "12:00");
  }
  return { today, due, next };
});
