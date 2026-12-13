import { useEffect, useState } from 'react'
import { authFetchHeaders } from '../api'

/** Cache de blob por URL — LRU com revoke (sessões longas não estouram memória). */
const AUTH_BLOB_LRU_MAX = 120
const authBlobCache = new Map<string, string>()

function authBlobSet(key: string, objectUrl: string) {
  if (authBlobCache.has(key)) {
    const old = authBlobCache.get(key)!
    if (old !== objectUrl) URL.revokeObjectURL(old)
    authBlobCache.delete(key)
  }
  authBlobCache.set(key, objectUrl)
  while (authBlobCache.size > AUTH_BLOB_LRU_MAX) {
    const oldest = authBlobCache.keys().next().value
    if (!oldest) break
    const u = authBlobCache.get(oldest)
    if (u) URL.revokeObjectURL(u)
    authBlobCache.delete(oldest)
  }
}

function isPublicStaticUrl(url: string) {
  return url.startsWith('/') && !url.startsWith('/api/')
}

export function useAuthBlobUrl(url: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(() => {
    if (!url) return null
    if (url.startsWith('data:') || /^https?:\/\//i.test(url) || isPublicStaticUrl(url)) return url
    return authBlobCache.get(url) ?? null
  })
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!url) {
      setSrc(null)
      setFailed(false)
      return
    }
    if (url.startsWith('data:') || /^https?:\/\//i.test(url) || isPublicStaticUrl(url)) {
      setSrc(url)
      setFailed(false)
      return
    }
    const cached = authBlobCache.get(url)
    if (cached) {
      // touch LRU
      authBlobCache.delete(url)
      authBlobCache.set(url, cached)
      setSrc(cached)
      setFailed(false)
      return
    }
    setFailed(false)
    let cancelled = false
    ;(async () => {
      const res = await fetch(url, { headers: authFetchHeaders(), credentials: 'include' })
      if (!res.ok || cancelled) {
        if (!cancelled && !authBlobCache.has(url)) setFailed(true)
        return
      }
      const blob = await res.blob()
      const type = (res.headers.get('content-type') || blob.type || '').split(';')[0]!.trim()
      const objectUrl = URL.createObjectURL(type ? new Blob([blob], { type }) : blob)
      authBlobSet(url, objectUrl)
      if (!cancelled) setSrc(objectUrl)
    })().catch(() => {
      if (!cancelled && !authBlobCache.has(url)) setFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [url])

  return { src, failed, setFailed }
}