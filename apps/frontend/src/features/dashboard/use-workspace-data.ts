import { useEffect, useState } from 'react'
import type { z } from 'zod'
import { workspaceRequest } from './roles.api'

export function useWorkspaceData<T>(path: string, schema: z.ZodType<T>) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>()
  useEffect(() => {
    const controller = new AbortController()
    workspaceRequest(path, { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) setResult({ path, revision, data: schema.parse(value) })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setResult({
        path, revision, error: cause instanceof Error ? cause.message : 'The data could not be loaded.',
      })
    })
    return () => controller.abort()
  }, [path, revision, schema])
  const current = result?.path === path && result.revision === revision ? result : undefined
  return { data: current?.data, error: current?.error, reload: () => setRevision((value) => value + 1) }
}
