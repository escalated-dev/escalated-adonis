import McpTool, { type Arguments, type ToolContext } from '../mcp_tool.js'
import { plainText } from '../ticket_presenter.js'
import { likePattern } from '../../models/article.js'

export const LIMIT = 50

/** The canned responses the agent may use: shared ones and their own. */
export default class ListCannedResponses extends McpTool {
  name() {
    return 'list_canned_responses'
  }

  title() {
    return 'List canned responses'
  }

  description() {
    return `List the saved replies (canned responses) you can use, optionally matching a search term in the title or text. At most ${LIMIT} are returned.`
  }

  protected properties() {
    return {
      search: { type: 'string', description: 'Words to match in the title or text.' },
    }
  }

  rules() {
    return { search: { type: 'string', max: 200 } } as const
  }

  async handle(args: Arguments, { user }: ToolContext) {
    const { default: CannedResponse } = await import('../../models/canned_response.js')
    const search = typeof args.search === 'string' ? args.search.trim() : ''

    const query = CannedResponse.query().withScopes((scopes) => scopes.forAgent(user.id))
    if (search !== '') {
      const like = likePattern(search)
      query.where((sub) => {
        sub
          .whereRaw("LOWER(title) LIKE ? ESCAPE '!'", [like])
          .orWhereRaw("LOWER(body) LIKE ? ESCAPE '!'", [like])
      })
    }
    const responses = await query.orderBy('title', 'asc').orderBy('id', 'asc').limit(LIMIT)

    const results = responses.map((response) => ({
      id: response.id,
      title: response.title,
      body: plainText(String(response.body ?? '')),
    }))

    return { canned_responses: results, count: results.length }
  }
}
