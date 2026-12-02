'use strict';

const DRAFT_KEY = 'tw-sandbox-draft-v1';

function readDraft(storage, mapIds) {
  try {
    const draft = JSON.parse(storage.getItem(DRAFT_KEY) || 'null');
    if (!draft || typeof draft.code !== 'string' || !mapIds.includes(draft.mapId)) return null;
    if (!Number.isFinite(draft.savedAt)) return null;
    return { code: draft.code, mapId: draft.mapId, savedAt: draft.savedAt };
  } catch {
    return null;
  }
}

function writeDraft(storage, draft, mapIds) {
  if (!draft || typeof draft.code !== 'string' || !mapIds.includes(draft.mapId)) return false;
  try {
    storage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

module.exports = { DRAFT_KEY, readDraft, writeDraft };
