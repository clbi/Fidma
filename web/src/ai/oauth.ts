/** The query parameters of an OAuth authorization request. */
export interface AuthorizeParams {
  client_id: string
  redirect_uri: string
  response_type: string
  code_challenge: string
  code_challenge_method: string
  scope?: string
  state?: string
  resource?: string
}

const PARAM_KEYS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'scope', 'state', 'resource'] as const

/** Reads the authorization request from a query string. */
export function authorizeParams(search: string): AuthorizeParams {
  const q = new URLSearchParams(search)
  const out: Record<string, string> = {}
  for (const k of PARAM_KEYS) out[k] = q.get(k) ?? ''
  return out as unknown as AuthorizeParams
}
