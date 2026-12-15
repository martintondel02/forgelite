/** Cross-surface command-palette search contracts. */

export type SearchResultKind = 'repository' | 'pull' | 'issue' | 'user' | 'file'

export interface SearchResult {
  id: string
  kind: SearchResultKind
  title: string
  subtitle?: string
  href: string
  meta?: string
  /** Optional avatar URL for people/repositories. */
  avatarUrl?: string
}

export interface SearchResponse {
  query: string
  items: SearchResult[]
  truncated: boolean
  generatedAt: string
}
