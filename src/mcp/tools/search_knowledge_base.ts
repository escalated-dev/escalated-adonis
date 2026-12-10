import McpTool, { type Arguments, type ToolContext } from '../mcp_tool.js'
import { ToolError } from '../errors.js'
import { plainText } from '../ticket_presenter.js'
import { uiUrl } from '../../support/mcp_settings.js'
import { isUiEnabled } from '../../rendering/renderer.js'

export const DEFAULT_LIMIT = 5
export const MAX_LIMIT = 10

function limit(text: string, characters: number): string {
  const chars = [...text]
  return chars.length > characters ? `${chars.slice(0, characters).join('')}...` : text
}

/** Published articles, found the way the agent panel's knowledge search finds them. */
export default class SearchKnowledgeBase extends McpTool {
  name() {
    return 'search_knowledge_base'
  }

  title() {
    return 'Search the knowledge base'
  }

  description() {
    return "Search published knowledge base articles. Returns each match's title, public URL (when the help center is public) and a short excerpt."
  }

  protected properties() {
    return {
      query: { type: 'string', minLength: 2, description: 'Words to search for.' },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        description: `How many articles to return (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}).`,
      },
    }
  }

  protected required() {
    return ['query']
  }

  rules() {
    return {
      query: { type: 'string', required: true, min: 2, max: 200 },
      limit: { type: 'integer', min: 1, max: MAX_LIMIT },
    } as const
  }

  permissionsFor() {
    return ['kb.view']
  }

  async handle(args: Arguments, { origin }: ToolContext) {
    const { default: EscalatedSetting } = await import('../../models/escalated_setting.js')
    if (!(await EscalatedSetting.getBool('knowledge_base_enabled', false))) {
      throw new ToolError('The knowledge base is turned off on this help desk.')
    }

    const { default: Article } = await import('../../models/article.js')
    const query = args.query as string
    const articles = await Article.query()
      .withScopes((scopes) => {
        scopes.published()
        scopes.search(query)
        scopes.titleMatchFirst(query)
      })
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .limit((args.limit as number | undefined) ?? DEFAULT_LIMIT)

    const linkable = isUiEnabled()
    const results = articles.map((article) => ({
      id: article.id,
      title: article.title,
      url: linkable ? uiUrl(origin, `kb/${encodeURIComponent(article.slug)}`) : null,
      excerpt: limit(plainText(String(article.body ?? '')).replace(/\s+/gu, ' '), 300),
    }))

    return { articles: results, count: results.length }
  }
}
