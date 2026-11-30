/// <reference types="vite/client" />

const baseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')

export function apiFetch(path: string, options?: RequestInit): Promise<Response> {
  return fetch(`${baseUrl}/${path.replace(/^\/+/, '')}`, options)
}
