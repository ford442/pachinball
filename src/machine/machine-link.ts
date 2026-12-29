/**
 * How a page's URL names its machine (#658): the profile key its best score is kept under, the URL
 * that opens another machine, and what a challenge link must carry to open the same one.
 *
 * Its own small module, like `machine-backbox.ts`: the entry chunk needs it, while the loader and the
 * schema stay lazy. No DOM.
 */

import { VANILLA_MACHINE_ID } from '../profile/profile-store'

/** The machine a page without `?machine=` plays. */
export const DEFAULT_MACHINE_ID = 'classic'

type PageLocation = Pick<Location, 'pathname' | 'search' | 'hash'>

const isShareHash = (hash: string): boolean => /^#(?:.*&)?machine=/.test(hash)

/**
 * The key of the page's machine in `profile.bests`. The default machine keeps the key it always had.
 * A machine from a share link or a file can claim any id, so it gets a key of its own kind: it must
 * not overwrite the best of a shipped machine.
 */
export function machineBestKey(machine: { id: string } | null, location: Pick<PageLocation, 'search' | 'hash'>): string {
  if (!machine) return VANILLA_MACHINE_ID
  const shipped = !isShareHash(location.hash) && new URLSearchParams(location.search).get('machine') === machine.id
  return shipped ? shippedBestKey(machine.id) : `link:${machine.id}`
}

/** The `profile.bests` key of a machine in `public/machines/`. */
export function shippedBestKey(id: string): string {
  return id === DEFAULT_MACHINE_ID ? VANILLA_MACHINE_ID : id
}

/** What a link names besides the machine: a run, a seed or a table that belongs to the page being left. */
const RUN_PARAMS = ['challenge', 'map', 'seed', 'cascade', 'replay', 'live'] as const

/** The URL that opens machine `id`: this page's own (renderer, physics mode, …) without the run it was opened for. */
export function machineHref(id: string, location: PageLocation): string {
  const params = new URLSearchParams(location.search)
  for (const key of RUN_PARAMS) params.delete(key)
  if (id === DEFAULT_MACHINE_ID) params.delete('machine')
  else params.set('machine', id)
  const query = params.toString()
  return `${location.pathname}${query ? `?${query}` : ''}`
}

/** `url` opening on this page's machine: a score is only a challenge on the table it was set on. */
export function withPageMachine(url: string, location: Pick<PageLocation, 'search' | 'hash'>): string {
  const machine = new URLSearchParams(location.search).get('machine')
  const withParam = machine ? `${url}&machine=${encodeURIComponent(machine)}` : url
  return isShareHash(location.hash) ? `${withParam}${location.hash}` : withParam
}
