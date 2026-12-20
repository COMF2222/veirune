import { artist, type Track } from "./types";

export type GroupLikeSet = {
  member: { id: number; username: string };
  likes: Track[];
};

export type SharedLike = {
  track: Track;
  count: number;
  members: number[];
};

export type GroupMix = {
  shared: SharedLike[];
  suggestions: Track[];
  topGenres: string[];
  loadedMembers: number;
};

function uniqueTracks(tracks: Track[]): Track[] {
  const seen = new Set<number>();
  return tracks.filter((track) => {
    if (!track || !Number.isSafeInteger(track.id) || seen.has(track.id))
      return false;
    seen.add(track.id);
    return true;
  });
}

export function sharedLikes(
  sets: GroupLikeSet[],
  limit = 20,
): SharedLike[] {
  const byId = new Map<
    number,
    { track: Track; members: Set<number>; order: number }
  >();
  let order = 0;
  for (const set of sets) {
    for (const track of uniqueTracks(set.likes)) {
      const found = byId.get(track.id);
      if (found) found.members.add(set.member.id);
      else
        byId.set(track.id, {
          track,
          members: new Set([set.member.id]),
          order: order++,
        });
    }
  }
  const threshold = 2;
  return [...byId.values()]
    .filter((entry) => entry.members.size >= threshold)
    .sort(
      (a, b) =>
        b.members.size - a.members.size ||
        (b.track.playback_count || 0) - (a.track.playback_count || 0) ||
        a.order - b.order,
    )
    .slice(0, limit)
    .map((entry) => ({
      track: entry.track,
      count: entry.members.size,
      members: [...entry.members],
    }));
}

export function topGroupGenres(
  sets: GroupLikeSet[],
  limit = 6,
): string[] {
  const scores = new Map<string, number>();
  for (const set of sets) {
    for (const track of uniqueTracks(set.likes)) {
      const genre = (track.genre || "").trim().toLocaleLowerCase();
      if (!genre) continue;
      scores.set(genre, (scores.get(genre) || 0) + 1);
    }
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([genre]) => genre);
}

function playableCandidate(track: Track): boolean {
  if (!track || !Number.isSafeInteger(track.id)) return false;
  if (track.access === "blocked") return false;
  if (track.policy === "BLOCK" || track.policy === "SNIP") return false;
  return Boolean(track.title);
}

export function recommendGroupTracks({
  sets,
  relatedGroups,
  excludeIds,
  limit = 20,
}: {
  sets: GroupLikeSet[];
  relatedGroups: Track[][];
  excludeIds: Set<number>;
  limit?: number;
}): Track[] {
  const liked = new Set<number>();
  const genreScores = new Map<string, number>();
  for (const set of sets)
    for (const track of uniqueTracks(set.likes)) {
      liked.add(track.id);
      const genre = (track.genre || "").trim().toLocaleLowerCase();
      if (genre) genreScores.set(genre, (genreScores.get(genre) || 0) + 1);
    }
  const candidates = new Map<
    number,
    { track: Track; sources: Set<number>; order: number }
  >();
  let order = 0;
  relatedGroups.forEach((rows, source) => {
    for (const track of uniqueTracks(rows)) {
      if (
        !playableCandidate(track) ||
        liked.has(track.id) ||
        excludeIds.has(track.id)
      )
        continue;
      const found = candidates.get(track.id);
      if (found) found.sources.add(source);
      else
        candidates.set(track.id, {
          track,
          sources: new Set([source]),
          order: order++,
        });
    }
  });
  const scored = [...candidates.values()]
    .map((entry) => {
      const genre = (entry.track.genre || "").trim().toLocaleLowerCase();
      const genreScore = genre ? genreScores.get(genre) || 0 : 0;
      const popularity = Math.log10(1 + (entry.track.playback_count || 0));
      return {
        track: entry.track,
        order: entry.order,
        score: entry.sources.size * 12 + genreScore * 2 + popularity,
      };
    })
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const result: Track[] = [];
  const artistCounts = new Map<string, number>();
  for (const row of scored) {
    const name = artist(row.track).toLocaleLowerCase();
    if ((artistCounts.get(name) || 0) >= 2) continue;
    artistCounts.set(name, (artistCounts.get(name) || 0) + 1);
    result.push(row.track);
    if (result.length >= limit) break;
  }
  return result;
}

export function buildGroupMix({
  sets,
  relatedGroups,
  excludeIds,
  limit = 20,
}: {
  sets: GroupLikeSet[];
  relatedGroups: Track[][];
  excludeIds: Set<number>;
  limit?: number;
}): GroupMix {
  const shared = sharedLikes(sets, 12);
  const suggestions = recommendGroupTracks({
    sets,
    relatedGroups,
    excludeIds,
    limit,
  });
  return {
    shared,
    suggestions,
    topGenres: topGroupGenres(sets),
    loadedMembers: sets.length,
  };
}

