/**
 * Host half of SideAsk.
 *
 * DSH Workspace membership is defined by the Session's canonical working
 * directory. A directory of its own is therefore what gives SideAsk Sessions
 * a real, persistent 「摘问」 Workspace instead of the Ungrouped bucket.
 * The browser half discovers this same directory in the public Workspace list
 * and creates its Sessions with that Workspace's id.
 */
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Plugin display name. */
export const name = 'sideask'

/** The Workspace registry is required: without it no ask can be grouped safely. */
export const inject = ['workspaceRegistry']

/** Initial title of the newly registered Workspace. Kept literal in both UI languages. */
export const WORKSPACE_TITLE = '摘问'

/** Unique leaf name shared with client.js; findSideAskWorkspace checks it too. */
export const WORKSPACE_DIR_NAME = 'dsh-sideask-workspace'

/**
 * Directory owned by the SideAsk Workspace. DSH_HOME is the same user-data
 * root the Harness uses, so shared profiles see one dedicated group.
 */
export function workspaceDirectory(env = process.env, home = homedir()) {
  const configured = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  // `~` is accepted by DSH's own DSH_HOME handling, including ~\ on Windows.
  const expanded = configured === '~' ? home : configured.startsWith('~/') || configured.startsWith('~\\')
    ? join(home, configured.slice(2)) : configured || join(home, '.dsh')
  return join(resolve(expanded), WORKSPACE_DIR_NAME)
}

/**
 * Register the Workspace at activation. mkdir only touches SideAsk's own
 * directory. Registry.create reuses an existing registration (and keeps any
 * title the user has chosen for it).
 */
export async function apply(ctx) {
  const directory = workspaceDirectory()
  await mkdir(directory, { recursive: true })
  await ctx.workspaceRegistry.create(directory, WORKSPACE_TITLE)
}
