/*
|--------------------------------------------------------------------------
| Article votes
|--------------------------------------------------------------------------
|
| Who has rated which knowledge base article, so feedback counts once per
| reader. Kept in memory, like the API rate limiter: every server process has
| its own list, and a restart forgets it.
|
*/

const REMEMBER_MS = 365 * 24 * 60 * 60 * 1000
const MAX_VOTES = 50_000

/** `article|voter` => when it is forgotten, oldest first. */
const votes = new Map<string, number>()

/** Records the vote. False when this reader already rated the article. */
export function firstVote(articleId: number | string, voter: string, now = Date.now()): boolean {
  const key = `${articleId}|${voter}`
  if ((votes.get(key) ?? 0) > now) return false

  votes.delete(key)
  if (votes.size >= MAX_VOTES) votes.delete(votes.keys().next().value!)
  votes.set(key, now + REMEMBER_MS)
  return true
}

/** Lets the reader vote again, after a vote that could not be saved. */
export function forgetVote(articleId: number | string, voter: string): void {
  votes.delete(`${articleId}|${voter}`)
}
