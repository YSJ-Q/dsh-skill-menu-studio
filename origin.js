/**
 * Where one skill comes from, decided by its absolute file path (or by its
 * provider when it has no file at all):
 *
 * - `builtin`: the DSH installation (including `app.asar`) or a virtual
 *   provider shipped with the installation
 * - `plugin`: a skill file inside the profile's `node_modules`, contributed by
 *   an installed plugin package
 * - `mine`: a real file the user or the project owns, and therefore the only
 *   class whose invocation policy may be rewritten
 *
 * `mine` rows also carry a tag: `project` (under a known workspace), `user`
 * (under the DSH home) or `external` (any other writable directory such as
 * `~/.codex`, which another tool may also read).
 */

import { resolve } from 'node:path'

/**
 * Normalize a path for comparison: absolute, forward slashes, lower case.
 * @param {string} value - any path.
 * @returns {string} the normalized path.
 */
export function normalizePath(value) {
  return resolve(value).replaceAll('\\', '/').toLowerCase()
}

/**
 * Whether a path is the parent itself or lives below it.
 * @param {string} child - candidate path.
 * @param {string} parent - containing directory.
 * @returns {boolean} whether the path is inside.
 */
export function isInside(child, parent) {
  const normalizedChild = normalizePath(child)
  const normalizedParent = normalizePath(parent)
  if (normalizedChild === normalizedParent) return true
  return normalizedChild.startsWith(normalizedParent.endsWith('/') ? normalizedParent : `${normalizedParent}/`)
}

/**
 * Derive the installation root from the CLI package directory
 * (`<root>/node_modules/@deepseek-ai/dsh` → `<root>`).
 * @param {string | undefined} installDir - `DSH_INSTALL_DIR`.
 * @returns {string | undefined} the root, when the variable is present.
 */
export function installationRootOf(installDir) {
  if (typeof installDir !== 'string' || installDir.trim() === '') return undefined
  return resolve(installDir, '..', '..', '..')
}

/**
 * Classify one catalog row.
 * @param {{ path?: string | null, source?: string | null }} skill - catalog row.
 * @param {{ installRoot?: string, profileDir?: string, dshHome?: string, workspaces?: string[] }} env - path facts.
 * @returns {{ origin: 'mine' | 'plugin' | 'builtin', tag: 'user' | 'project' | 'external' | null, editable: boolean }} classification.
 */
export function classifySkill(skill, env) {
  const path = typeof skill.path === 'string' && skill.path !== '' ? skill.path : null
  if (path === null) {
    // A virtual skill has no file to edit. Installation-shipped providers mark
    // their rows `bundled`; everything else comes from an installed plugin.
    if (skill.source === 'bundled') return { origin: 'builtin', tag: null, editable: false }
    return { origin: 'plugin', tag: null, editable: false }
  }
  const normalized = normalizePath(path)
  if (normalized.includes('/app.asar/')) return { origin: 'builtin', tag: null, editable: false }
  if (env.profileDir !== undefined && isInside(normalized, env.profileDir)) {
    return { origin: 'plugin', tag: null, editable: false }
  }
  if (env.installRoot !== undefined && isInside(normalized, env.installRoot)) {
    return { origin: 'builtin', tag: null, editable: false }
  }
  // `DSH_PROFILE_DIR` is not reliably present in the Host process environment
  // (it is injected for shell tools), so a skill file inside any node_modules
  // tree that is not the installation itself is plugin-attached.
  if (normalized.includes('/node_modules/')) {
    return { origin: 'plugin', tag: null, editable: false }
  }
  if (Array.isArray(env.workspaces) && env.workspaces.some((workspace) => isInside(normalized, workspace))) {
    return { origin: 'mine', tag: 'project', editable: true }
  }
  if (env.dshHome !== undefined && isInside(normalized, env.dshHome)) {
    return { origin: 'mine', tag: 'user', editable: true }
  }
  return { origin: 'mine', tag: 'external', editable: true }
}
