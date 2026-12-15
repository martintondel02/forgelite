/** Repository webhook management contracts. Secrets are never returned. */

export interface RepositoryWebhook {
  id: number
  url: string
  contentType: 'json' | 'form'
  events: string[]
  active: boolean
  /** True when a signing secret is configured; the value itself is never exposed. */
  secretSet: boolean
  lastStatus: number | null
  lastDeliveryAt: string | null
  createdAt: string
  updatedAt: string
}

export interface CreateRepositoryWebhookRequest {
  url: string
  contentType: 'json' | 'form'
  events: string[]
  active: boolean
  secret?: string
}

export interface UpdateRepositoryWebhookRequest {
  url?: string
  contentType?: 'json' | 'form'
  events?: string[]
  active?: boolean
  secret?: string
}
