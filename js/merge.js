// 여러 기기의 목록을 합치는 규칙. 어느 기기에서 계산해도 같은 결과가 나와야 한다.
//  - 같은 항목은 나중에 고친 것을 따른다
//  - 삭제는 언제나 이긴다
//  - 같은 영상을 두 기기에서 따로 넣었으면 먼저 넣은 쪽 하나만 남긴다

const tombstone = c => ({ id: c.id, fingerprint: c.fingerprint, deleted: true, purged: true, thumb: null, updatedAt: c.updatedAt });
const okDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d);

export function merge(localClips, localDays, states) {
  const clips = new Map(localClips.map(c => [c.id, c]));
  const days = new Map(localDays.map(d => [d.date, d]));
  const changed = new Set(), changedDays = new Set();
  const moves = []; // 중복을 합칠 때 영상 사본을 넘겨줄 [보낼 id, 받을 id]

  for (const state of states) {
    for (const r of state.clips ?? []) {
      if (typeof r.id !== 'string' || (!r.deleted && !okDate(r.date))) continue;
      const l = clips.get(r.id);
      if (l?.purged) continue;
      if (r.deleted) clips.set(r.id, tombstone(r));
      else if (!l) clips.set(r.id, { ...r, thumb: null });
      else if (!l.deleted && r.updatedAt > l.updatedAt) clips.set(r.id, { ...l, ...r, thumb: l.thumb });
      else continue;
      changed.add(r.id);
    }
    for (const r of state.days ?? []) {
      if (!okDate(r.date) || (days.get(r.date)?.updatedAt ?? 0) >= r.updatedAt) continue;
      days.set(r.date, { date: r.date, title: String(r.title ?? ''), updatedAt: r.updatedAt });
      changedDays.add(r.date);
    }
  }

  const keepers = new Map();
  const live = [...clips.values()].filter(c => !c.deleted)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  for (const c of live) {
    const keep = keepers.get(c.fingerprint);
    if (!keep) { keepers.set(c.fingerprint, c); continue; }
    if (!keep.thumb && c.thumb) {
      const withThumb = { ...keep, thumb: c.thumb };
      keepers.set(c.fingerprint, withThumb);
      clips.set(keep.id, withThumb);
      changed.add(keep.id);
    }
    moves.push([c.id, keep.id]);
    clips.set(c.id, tombstone(c));
    changed.add(c.id);
  }

  return {
    clips: [...changed].map(id => clips.get(id)),
    days: [...changedDays].map(d => days.get(d)),
    moves,
  };
}

// 함께 보는 곳에 올릴 목록. 되돌리기를 기다리는 삭제는 아직 알리지 않는다.
export const exportState = (clips, days) => ({
  version: 1,
  clips: clips.map(({ thumb, purged, ...c }) => purged
    ? { id: c.id, fingerprint: c.fingerprint, deleted: true, updatedAt: c.updatedAt }
    : { ...c, deleted: false }),
  days,
});
