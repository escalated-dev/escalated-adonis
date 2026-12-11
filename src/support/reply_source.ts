import { AsyncLocalStorage } from 'node:async_hooks'

/*
|--------------------------------------------------------------------------
| Reply source
|--------------------------------------------------------------------------
|
| Records where a reply or note came from (`metadata.source`) without
| changing the services that create it, after escalated-laravel's
| Support\ReplySource.
|
| withReplySource('mcp', () => service.addNote(...)) stamps the first reply
| created inside the callback before it is inserted (Reply's beforeCreate
| hook), so the reply.created / internal_note.added listeners already see
| it. Replies a listener creates in reaction (a workflow's note, say) are not
| stamped.
|
*/

const pending = new AsyncLocalStorage<{ source: string | null }>()

export function withReplySource<T>(source: string, callback: () => Promise<T>): Promise<T> {
  return pending.run({ source }, callback)
}

/** The pending source, once: the next reply created takes it. */
export function takeReplySource(): string | null {
  const store = pending.getStore()
  if (!store || store.source === null) return null
  const source = store.source
  store.source = null
  return source
}
