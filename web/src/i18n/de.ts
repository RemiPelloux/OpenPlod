import { workspace } from './de/workspace'
import { studio } from './de/studio'
import { documents } from './de/documents'
import { devices } from './de/devices'

/** German UI strings, keyed by the English source string. Each area keeps its own file. */
export const de: Record<string, string> = { ...workspace, ...studio, ...documents, ...devices }
