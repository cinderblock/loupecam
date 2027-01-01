import type { Location, LocationStatus, StorageSettings, StorageStatus } from './types'

/** How each place to save is named in the UI. */
export const LOCATIONS: Record<Location, { choice: string; saved: string; unavailable: string; full: string }> = {
  internal: { choice: 'This device', saved: 'on this device', unavailable: 'This device has no storage', full: 'this device is full' },
  usb: { choice: 'USB stick', saved: 'to the USB stick', unavailable: 'No USB stick', full: 'the USB stick is full' },
  network: { choice: 'Network share', saved: 'to the network share', unavailable: "Can't reach the network share", full: 'the network share is full' },
  memory: { choice: 'Memory', saved: 'to memory', unavailable: "Memory isn't available", full: 'memory is full' },
}

/** Destinations that come and go, so a fallback makes sense. */
export const canDisappear = (l: Location) => l === 'usb' || l === 'network'

export function statusOf(storage: StorageStatus | null, location: Location): LocationStatus | undefined {
  return storage?.locations.find((l) => l.location === location)
}

const isReady = (storage: StorageStatus | null, location: Location) => statusOf(storage, location)?.state === 'ready'

export interface SavePlan {
  /** Where the next capture goes (null: nowhere, so capturing is blocked). */
  target: Location | null
  /** The chosen destination isn't available. */
  missing: boolean
  /** When blocked: somewhere that would work for now. */
  instead: Location | null
}

/** Where captures go now, with these settings. Mirrors `Storage::target` on the server. */
export function planSave(s: StorageSettings, storage: StorageStatus | null): SavePlan {
  const { destination, fallback } = s
  if (!storage || isReady(storage, destination)) return { target: destination, missing: false, instead: null }
  if (canDisappear(destination) && fallback && isReady(storage, fallback)) return { target: fallback, missing: true, instead: null }
  const instead = (['internal', 'memory'] as const).find((l) => l !== destination && isReady(storage, l)) ?? null
  return { target: null, missing: true, instead }
}
