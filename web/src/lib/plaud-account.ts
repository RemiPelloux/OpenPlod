import { invoke } from '@tauri-apps/api/core'
import { api } from '@/lib/api'
import { getRuntime } from '@/lib/runtime'

export const canSignInToPlaud = () => getRuntime().mode === 'desktop'

/** Opens Plaud's own sign-in page, or reuses the remembered sign-in in the background, and links the account. */
export async function signInToPlaud(silent: boolean) {
  let session: string
  try { session = await invoke<string>('plaud_sign_in', { silent }) }
  catch (failure) { throw new Error(typeof failure === 'string' ? failure : 'Could not open the Plaud sign-in window.') }
  return api.linkPlaudCloud(session)
}
