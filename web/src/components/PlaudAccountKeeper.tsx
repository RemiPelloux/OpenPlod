import { useEffect } from 'react'
import { api } from '@/lib/api'
import { canSignInToPlaud, signInToPlaud } from '@/lib/plaud-account'

const CHECK_MS = 60_000
const RETRY_MS = 30 * 60_000

/** Renews a Plaud sign-in that Plaud ended, and refreshes the library after a background import. */
export function PlaudAccountKeeper() {
  useEffect(() => {
    if (!canSignInToPlaud()) return
    let stopped = false, busy = false, lastTry = 0, lastChecked: string | null = null
    const check = async () => {
      if (busy) return
      busy = true
      try {
        const status = await api.getPlaudCloudAutoImport()
        if (stopped) return
        if (status.lastAdded > 0 && status.lastChecked !== lastChecked) window.dispatchEvent(new CustomEvent('plaud:sync-complete'))
        lastChecked = status.lastChecked
        if (status.enabled && status.needsSignIn && Date.now() - lastTry > RETRY_MS) {
          lastTry = Date.now()
          await signInToPlaud(true)
        }
      } catch { /* the Plaud page shows the reason; the next check tries again */ }
      finally { busy = false }
    }
    void check()
    const timer = setInterval(() => void check(), CHECK_MS)
    return () => { stopped = true; clearInterval(timer) }
  }, [])
  return null
}
