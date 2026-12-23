function selectedOptionId(templateId, slot) {
  const key = `${templateId}:${slot.id}`;
  const chosen = selections.get(key);
  return slot.options.some((o) => o.id === chosen) ? chosen : slot.options[0]?.id;
}

/** Snapshot the currently-typed field values and chosen branch options for a template. */
function captureCurrentState(t) {
  const values = {};
  t.fields.forEach((f) => {
    values[f.id] = fieldValues.has(`${t.id}:${f.id}`) ? fieldValues.get(`${t.id}:${f.id}`) : f.default;
  });
  const branchSelections = {};
  t.slots.forEach((s) => {
    branchSelections[s.id] = selectedOptionId(t.id, s);
  });
  return { values, selections: branchSelections };
}

/** The saved input this template is currently being edited against, or null. */
function activeSavedInput(t) {
  const savedId = editingSavedInput.get(t.id);
  if (!savedId) return null;
  const snap = t.savedInputs.find((s) => s.id === savedId);
  if (!snap) {
    editingSavedInput.delete(t.id);
    return null;
  }
  return snap;
}

/** Write the card's current inputs straight into the saved input being edited (no explicit "overwrite" step). */
function persistActiveSavedInput(t) {
  const snap = activeSavedInput(t);
  if (!snap) return null;
  const { values, selections: branchSelections } = captureCurrentState(t);
  // Opening or leaving an entry is not an edit: it must not count as newer.
  if (SyncMerge.sameContent(t, snap, { values, selections: branchSelections })) return snap;
  snap.values = values;
  snap.selections = branchSelections;
  snap.savedAt = Date.now();
  saveTemplates();
  return snap;
}

/** Drop everything typed / chosen on a card, so it falls back to the template's defaults. */
function clearLiveInputs(t) {
  t.fields.forEach((f) => fieldValues.delete(`${t.id}:${f.id}`));
  t.slots.forEach((s) => selections.delete(`${t.id}:${s.id}`));
}

/** Load a saved input's values and branch choices into the card's live inputs. */
function applySavedInput(t, snap) {
  t.fields.forEach((f) => {
    const v = snap.values[f.id];
    fieldValues.set(`${t.id}:${f.id}`, v !== undefined ? v : (f.default || ""));
  });
  t.slots.forEach((s) => {
    const optId = (snap.selections || {})[s.id];
    if (optId) selections.set(`${t.id}:${s.id}`, optId);
  });
}

