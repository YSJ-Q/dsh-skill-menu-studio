/**
 * Host half of the Skill menu bundle.
 *
 * It owns four things:
 *
 * 1. A display-state file (`<DSH home>/skill-menu-studio.json`) holding, per
 *    real skill name, `hidden`, `alias`, `description`, plus one global order.
 *    Invocation policy is NOT stored here: the skill file is its only truth.
 * 2. A loopback HTTP API on the harness web server that the browser panel reads
 *    and writes; it also merges every agent preset's skill catalog for display,
 *    because a skill can be reachable only inside one preset or one workspace.
 * 3. The display overlay itself: the `skills/list` Remote behind the composer's
 *    `/` menu is decorated with the state, and one global skill provider serves
 *    each alias so `/alias` still loads the original instructions.
 * 4. Policy editing for skills under user/project roots: it rewrites the two
 *    invocation keys of SKILL.md frontmatter atomically. Built-in and
 *    plugin-attached skills stay read-only because their files are owned by the
 *    installation or a plugin package.
 */

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
  aliasEntries,
  applyRecord,
  decorateSkills,
  emptyState,
  markHidden,
  overviewRows,
  pruneState,
  sanitizeState,
  setOrder,
  setVisibilityForAll,
  summarize,
} from './core.js'
import { classifySkill, installationRootOf } from './origin.js'
import {
  invocationFromPolicy,
  isPolicy,
  policyErrorCode,
  policyFromInvocation,
  readPolicy,
  writePolicy,
} from './policy.js'

export const name = 'dsh-skill-menu-studio'

/** The Web panel needs the harness web server; the skill services are optional. */
export const inject = ['webServer']

/** Route prefix this plugin's API claims on the harness web server. */
const API_PREFIX = '/skill-menu-studio'

/** How long a merged catalog is reused before the panel re-collects it. */
const CACHE_TTL_MS = 15000

/** Hard cap for one request body. */
const BODY_LIMIT = 256 * 1024

/** Provider name the alias skills register under. */
const ALIAS_PROVIDER = 'skill-menu-studio-aliases'

/**
 * Absolute path of the state file.
 * @returns {string} the state-file path.
 */
function stateFilePath() {
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(home, 'skill-menu-studio.json')
}

/**
 * Read the state file, recovering to an empty state on any failure.
 * @returns {{ state: object, notice: string | null }} persisted display state.
 */
function loadState() {
  let text
  try {
    text = readFileSync(stateFilePath(), 'utf8')
  } catch (error) {
    return { state: emptyState(), notice: error?.code === 'ENOENT' ? null : 'state-unreadable' }
  }
  try {
    return sanitizeState(JSON.parse(text))
  } catch {
    return { state: emptyState(), notice: 'state-reset' }
  }
}

/**
 * Write the state file through a temporary sibling so a crash cannot truncate it.
 * @param {object} state - state to store.
 */
function persistState(state) {
  const file = stateFilePath()
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(temporary, file)
}

/**
 * Report a contained failure through the harness logger when it exists.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 * @param {string} message - what failed.
 */
function warn(ctx, message) {
  try {
    ctx.logger?.warn?.(`[skill-menu-studio] ${message}`)
  } catch {
    // A context without a logger still must not fail its caller.
  }
}

/**
 * Render an arbitrary thrown value as one line.
 * @param {unknown} error - thrown value.
 * @returns {string} printable message.
 */
function messageOf(error) {
  try {
    return error instanceof Error ? error.message : String(error)
  } catch {
    return 'unknown error'
  }
}

/**
 * Merge one provider summary into the union catalog.
 * @param {Map<string, object>} merged - accumulating catalog.
 * @param {object} summary - skill summary from the registry.
 * @param {string | null} presetId - preset that reported it, or null for the host layer.
 */
function mergeSkill(merged, summary, presetId) {
  if (typeof summary?.name !== 'string') return
  // The alias provider below feeds `skills.list` so `/alias` resolves; its
  // candidates are display duplicates of rows this panel already owns.
  if (summary.provider === ALIAS_PROVIDER || summary.source === 'display-alias') return
  const existing = merged.get(summary.name)
  if (existing === undefined) {
    merged.set(summary.name, {
      name: summary.name,
      description: typeof summary.description === 'string' ? summary.description : '',
      path: typeof summary.path === 'string' ? summary.path : null,
      source: typeof summary.source === 'string' ? summary.source : null,
      provider: typeof summary.provider === 'string' ? summary.provider : null,
      invocation: {
        modelInvocable: summary.invocation?.modelInvocable === true,
        userInvocable: summary.invocation?.userInvocable === true,
      },
      presets: presetId === null ? [] : [presetId],
    })
    return
  }
  if (existing.description === '' && typeof summary.description === 'string') existing.description = summary.description
  if (existing.path === null && typeof summary.path === 'string') existing.path = summary.path
  existing.invocation.modelInvocable ||= summary.invocation?.modelInvocable === true
  existing.invocation.userInvocable ||= summary.invocation?.userInvocable === true
  if (presetId !== null && !existing.presets.includes(presetId)) existing.presets.push(presetId)
}

/**
 * Read one non-empty environment variable.
 * @param {string} name - variable name.
 * @returns {string | undefined} its trimmed value.
 */
function environmentValue(name) {
  const value = process.env[name]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/**
 * Directories of every known workspace, for project-skill classification.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 * @param {string[]} [warnings] - collector diagnostics.
 * @returns {string[]} absolute directories, deduplicated.
 */
function workspacePaths(ctx, warnings) {
  const paths = []
  try {
    const workspaces = ctx.get('workspaces') ?? ctx.get('workspaceRegistry')
    const list = typeof workspaces?.list === 'function' ? workspaces.list() : []
    for (const workspace of list) {
      const path = workspace?.path ?? workspace?.directory ?? workspace?.root
      if (typeof path === 'string' && path !== '' && !paths.includes(path)) paths.push(path)
    }
  } catch (error) {
    warnings?.push(`workspaces: ${messageOf(error)}`)
  }
  return paths
}

/**
 * The path facts origin classification needs.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 * @returns {{ installRoot?: string, profileDir?: string, dshHome: string, workspaces: string[] }} the facts.
 */
function pathEnvironment(ctx) {
  const home = environmentValue('DSH_HOME') ?? join(homedir(), '.dsh')
  return {
    installRoot: installationRootOf(environmentValue('DSH_INSTALL_DIR')),
    profileDir: environmentValue('DSH_PROFILE_DIR'),
    dshHome: home,
    workspaces: workspacePaths(ctx),
  }
}

/**
 * Candidate working directories whose project skill roots should be visible.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 * @param {string[]} warnings - collector diagnostics.
 * @returns {string[]} absolute directories, deduplicated.
 */
function libraryCwds(ctx, warnings) {
  const cwds = []
  try {
    const directory = ctx.get('workingDirectory')?.defaultDirectory
    if (typeof directory === 'string' && directory !== '') cwds.push(directory)
  } catch (error) {
    warnings.push(`default directory: ${messageOf(error)}`)
  }
  for (const path of workspacePaths(ctx, warnings)) {
    if (!cwds.includes(path)) cwds.push(path)
  }
  if (cwds.length === 0) cwds.push(process.cwd())
  return cwds
}

/**
 * Collect every skill reachable by any agent preset in any known workspace.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 * @param {object} state - current display state, for the alias fallback rows.
 * @returns {Promise<{ catalog: object[], presets: object[], warnings: string[], complete: boolean }>} merged catalog.
 */
async function collectCatalog(ctx, state) {
  const warnings = []
  const presets = []
  const registry = ctx.get('skills')
  if (registry === undefined) {
    return { catalog: [], presets, warnings: ['the skill registry is not mounted'], complete: false }
  }
  const cwds = libraryCwds(ctx, warnings)
  const targets = [{ id: null, name: null }]
  let registryPresets
  try {
    registryPresets = ctx.get('agentPresets')
  } catch {
    registryPresets = undefined
  }
  if (registryPresets !== undefined && typeof registryPresets.list === 'function') {
    try {
      for (const preset of await registryPresets.list()) {
        presets.push({ id: preset.id, name: preset.name ?? preset.id, broken: typeof preset.broken === 'string' })
        if (typeof preset.broken === 'string') {
          warnings.push(`preset ${preset.id}: ${preset.broken}`)
          continue
        }
        targets.push({ id: preset.id, name: preset.name ?? preset.id })
      }
    } catch (error) {
      warnings.push(`presets: ${messageOf(error)}`)
    }
  }

  const merged = new Map()
  let complete = true
  for (const target of targets) {
    let lease
    if (target.id !== null) {
      try {
        lease = await registryPresets.acquireScope(target.id)
      } catch (error) {
        complete = false
        warnings.push(`preset ${target.id}: ${messageOf(error)}`)
        continue
      }
    }
    try {
      for (const cwd of cwds) {
        try {
          const list = await registry.list({
            cwd,
            ...(lease === undefined ? {} : { scope: lease.key }),
          })
          for (const summary of list) mergeSkill(merged, summary, target.id)
        } catch (error) {
          complete = false
          warnings.push(`${target.name ?? 'host'} @ ${cwd}: ${messageOf(error)}`)
        }
      }
    } finally {
      if (lease !== undefined) {
        try {
          await lease[Symbol.asyncDispose]()
        } catch (error) {
          warnings.push(`preset ${target.id}: ${messageOf(error)}`)
        }
      }
    }
  }
  // Only real skills are listed: an alias is an attribute of its row, not a
  // second row, and a stale alias (its skill gone from an incomplete catalog)
  // simply stays invisible until a complete collection prunes it.
  return { catalog: [...merged.values()], presets, warnings, complete }
}

/**
 * Read a bounded JSON request body.
 * @param {import('node:http').IncomingMessage} request - HTTP request.
 * @returns {Promise<object>} parsed JSON body.
 */
async function readJsonBody(request) {
  const chunks = []
  let total = 0
  for await (const chunk of request) {
    total += chunk.length
    if (total > BODY_LIMIT) throw new Error('request body is too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

/**
 * Write one JSON response.
 * @param {import('node:http').ServerResponse} response - HTTP response.
 * @param {number} status - HTTP status.
 * @param {unknown} payload - JSON-serializable body.
 */
function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

/**
 * Whether a request reached this machine over its loopback interface.
 * @param {import('node:http').IncomingMessage} request - HTTP request.
 * @returns {boolean} whether the peer is loopback.
 */
function isLoopback(request) {
  const address = request.socket?.remoteAddress ?? ''
  return address === '127.0.0.1'
    || address === '::1'
    || address === '::ffff:127.0.0.1'
    || address.startsWith('127.')
}

/**
 * Mount the display overlay, the alias provider, and the panel API.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host context.
 */
export function apply(ctx) {
  const loaded = loadState()
  let state = loaded.state
  let notice = loaded.notice
  let cache = null
  let pending = null
  let invalidateAliases = () => {}
  let catalogPatched = false
  /** Last observed invocation per real skill name, used to gate aliases. */
  const policyByName = new Map()

  /**
   * Replace the live state, persist it, and refresh every display consumer.
   * @param {object} next - next state.
   * @param {string | null} nextNotice - notice to surface, if any.
   */
  const commit = (next, nextNotice = null) => {
    state = next
    notice = nextNotice
    cache = null
    persistState(state)
    invalidateAliases()
    // The `/` source caches its catalog per Session and clears on this forwarded
    // manager invalidation; the display changed, so every open composer re-reads.
    try {
      ctx.emit('plugin-manager/changed', { reason: 'plugin' })
    } catch {
      // A host without the forwarded-event plumbing still keeps the saved state.
    }
  }

  /**
   * Build the panel's overview from a fresh collection.
   * @returns {Promise<object>} overview payload.
   */
  const buildOverview = async () => {
    const collected = await collectCatalog(ctx, state)
    if (collected.complete) {
      const pruned = pruneState(state, collected.catalog)
      if (pruned.changed) {
        state = pruned.state
        try {
          persistState(state)
        } catch (error) {
          warn(ctx, `state prune failed: ${messageOf(error)}`)
          notice = 'state-unwritable'
        }
        invalidateAliases()
      }
    }
    const env = pathEnvironment(ctx)
    policyByName.clear()
    for (const skill of collected.catalog) {
      policyByName.set(skill.name, {
        modelInvocable: skill.invocation?.modelInvocable === true,
        userInvocable: skill.invocation?.userInvocable === true,
      })
    }
    const counters = summarize(state)
    const origins = { mine: 0, plugin: 0, builtin: 0 }
    const rows = overviewRows(collected.catalog, state).map((row) => {
      const info = classifySkill({ path: row.path, source: row.source }, env)
      origins[info.origin] += 1
      return {
        ...row,
        origin: info.origin,
        originTag: info.tag,
        policyEditable: info.editable,
        policy: policyFromInvocation(row),
      }
    })
    return {
      ok: true,
      generatedAt: new Date().toISOString(),
      patched: catalogPatched,
      statePath: stateFilePath(),
      notice,
      presets: collected.presets,
      warnings: collected.warnings,
      complete: collected.complete,
      orderCustomized: state.order.length > 0,
      origins,
      counts: {
        total: rows.length,
        hidden: counters.hidden,
        renamed: counters.renamed,
        overrides: counters.overrides,
        disabled: rows.filter((row) => row.policy === 'none').length,
      },
      skills: rows,
    }
  }

  /**
   * Read the (cached) overview.
   * @param {boolean} force - bypass the cache.
   * @returns {Promise<object>} overview payload.
   */
  const getOverview = async (force) => {
    if (!force && cache !== null && Date.now() - cache.at < CACHE_TTL_MS) return cache.value
    if (pending !== null) return pending
    pending = buildOverview()
      .then((value) => {
        cache = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        pending = null
      })
    return pending
  }

  // ── the display overlay on the `/` skill catalog ──────────────────────────

  /**
   * Wrap the session skill catalog once `sessionSkillCatalog` is available.
   * Activation order is not guaranteed: the session controller may mount after
   * this plugin, so the overlay waits for the service instead of sampling it at
   * apply time.
   * @param {import('@deepseek-ai/cordis').Context} target - child context owning the service.
   */
  const installCatalogOverlay = (target) => {
    const service = target.get('sessionSkillCatalog')
    if (service === undefined || typeof service.list !== 'function') return
    let prototype
    try {
      prototype = Object.getPrototypeOf(service)
    } catch {
      prototype = undefined
    }
    const original = prototype?.list
    if (typeof original !== 'function') return
    const patched = async function patchedSkillList(request, signal) {
      const value = await original.call(this, request, signal)
      try {
        if (value === null || typeof value !== 'object' || !Array.isArray(value.skills)) return value
        return { ...value, skills: decorateSkills(value.skills, state) }
      } catch (error) {
        warn(ctx, `catalog decoration failed: ${messageOf(error)}`)
        return value
      }
    }
    try {
      Object.defineProperty(prototype, 'list', {
        value: patched,
        writable: true,
        enumerable: false,
        configurable: true,
      })
      catalogPatched = true
      target.effect(() => () => {
        catalogPatched = false
        try {
          if (prototype.list === patched) {
            Object.defineProperty(prototype, 'list', {
              value: original,
              writable: true,
              enumerable: false,
              configurable: true,
            })
          }
        } catch (error) {
          warn(ctx, `catalog overlay restore failed: ${messageOf(error)}`)
        }
      }, 'skill-menu-studio: slash catalog overlay')
    } catch (error) {
      warn(ctx, `slash catalog is not patchable: ${messageOf(error)}`)
    }
  }

  ctx.inject(['sessionSkillCatalog'], (target) => {
    installCatalogOverlay(target)
  })

  // ── alias skills: `/alias` loads the original instructions ────────────────

  /**
   * Register the alias provider once `skills` is available.
   * @param {import('@deepseek-ai/cordis').Context} target - child context owning the registry.
   */
  const installAliasProvider = (target) => {
    const registry = target.get('skills')
    if (registry === undefined || typeof registry.registerProvider !== 'function') return
    const provider = {
      name: ALIAS_PROVIDER,
      list() {
        return Promise.resolve(aliasEntries(state)
          // An alias is a user-invocable route to its real skill: once the real
          // skill is no longer user-invocable, the alias must disappear too.
          .filter((entry) => policyByName.get(entry.real)?.userInvocable !== false)
          .map((entry) => ({
            name: entry.name,
            description: entry.description,
            invocation: { modelInvocable: false, userInvocable: true },
            source: 'display-alias',
            provider: ALIAS_PROVIDER,
            rank: 900,
            locator: { real: entry.real },
          })))
      },
      async get(candidate, options) {
        const real = candidate?.locator?.real
        if (typeof real !== 'string') return undefined
        if (policyByName.get(real)?.userInvocable === false) return undefined
        const definition = await registry.get(real, options)
        if (definition === undefined) return undefined
        if (definition.invocation?.userInvocable === false) return undefined
        const record = state.skills[real]
        return {
          ...definition,
          name: candidate.name,
          description: record?.description ?? definition.description,
        }
      },
    }
    target.effect(() => {
      const dispose = registry.registerProvider((control) => {
        invalidateAliases = () => {
          try {
            control.invalidate()
          } catch (error) {
            warn(ctx, `alias invalidation failed: ${messageOf(error)}`)
          }
        }
        return provider
      })
      return () => {
        invalidateAliases = () => {}
        dispose()
      }
    }, 'skill-menu-studio: alias provider')
  }

  ctx.inject(['skills'], (target) => {
    installAliasProvider(target)
  })

  // ── policy editing for user/project skill files ───────────────────────────

  /**
   * Rewrite the two invocation keys of one skill file atomically.
   *
   * The file is read, edited in memory, written through a temporary sibling and
   * renamed over the original, then parsed again. A failure leaves the original
   * file untouched and returns a stable error code.
   * @param {object} row - overview row.
   * @param {string} policy - one of {@link POLICIES}.
   * @returns {{ ok: true } | { ok: false, error: string, message?: string }} the outcome.
   */
  const writePolicyFile = (row, policy) => {
    if (row === undefined || row.policyEditable !== true || typeof row.path !== 'string' || row.path === '') {
      return { ok: false, error: 'policy-readonly' }
    }
    let text
    try {
      text = readFileSync(row.path, 'utf8')
    } catch (error) {
      return { ok: false, error: 'skill-file-unreadable', message: messageOf(error) }
    }
    let edited
    try {
      edited = writePolicy(text, policy)
    } catch (error) {
      return { ok: false, error: policyErrorCode(error), message: messageOf(error) }
    }
    if (edited.changed) {
      const temporary = join(dirname(row.path), `.${basename(row.path)}.skill-menu-studio-${process.pid}.tmp`)
      try {
        writeFileSync(temporary, edited.text, 'utf8')
        try {
          renameSync(temporary, row.path)
        } catch (error) {
          try {
            unlinkSync(temporary)
          } catch {
            // The rename failed; a leftover temp file is harmless.
          }
          throw error
        }
        if (readPolicy(readFileSync(row.path, 'utf8')) !== policy) {
          return { ok: false, error: 'policy-write-unverified' }
        }
      } catch (error) {
        return { ok: false, error: 'policy-write-failed', message: messageOf(error) }
      }
    }
    policyByName.set(row.name, invocationFromPolicy(policy))
    invalidateAliases()
    return { ok: true }
  }

  /**
   * Change one editable skill's invocation policy without touching display
   * fields. A policy that removes user invocation also hides the row, because
   * it can no longer appear in the slash menu.
   * @param {string} name - real skill name.
   * @param {string} policy - one of {@link POLICIES}.
   * @returns {Promise<object>} overview response, or a failure object.
   */
  const applyPolicy = async (name, policy) => {
    if (!isPolicy(policy)) return { ok: false, error: 'invalid-policy' }
    const overview = await getOverview(true)
    const row = overview.skills.find((candidate) => candidate.name === name)
    if (row === undefined) return { ok: false, error: 'unknown-skill' }
    if (row.policy === policy) return overview
    if (row.policyEditable !== true) return { ok: false, error: 'policy-readonly' }
    const written = writePolicyFile(row, policy)
    if (written.ok !== true) return written
    const next = invocationFromPolicy(policy).userInvocable ? state : markHidden(state, name)
    try {
      commit(next)
    } catch (error) {
      return { ok: false, error: 'write-failed', message: messageOf(error) }
    }
    return getOverview(true)
  }

  /**
   * Save one skill's display record, applying an optional policy change first.
   *
   * Coupling rules: a policy without user invocation forces `hidden`; turning a
   * skill's display on makes it user-invocable again while preserving its model
   * flag; renaming needs an active user route, so a new alias is refused when
   * the skill is not user-invocable.
   * @param {object} input - requested record with optional `policy`.
   * @returns {Promise<object>} overview response.
   */
  const saveRecord = async (input) => {
    const name = input?.name
    const overview = await getOverview(true)
    const row = overview.skills.find((candidate) => candidate.name === name)
    if (row === undefined) return { ok: false, error: 'unknown-skill' }
    let policy = row.policy
    const requested = input.policy
    if (requested !== undefined && requested !== null) {
      if (!isPolicy(requested)) return { ok: false, error: 'invalid-policy' }
      if (requested !== policy) {
        if (row.policyEditable !== true) return { ok: false, error: 'policy-readonly' }
        const written = writePolicyFile(row, requested)
        if (written.ok !== true) return written
        policy = requested
      }
    }
    // Turning display on makes the skill user-invocable again, keeping the
    // model flag as it is: model-only becomes both, disabled becomes user-only.
    if (input.show === true && !invocationFromPolicy(policy).userInvocable && row.policyEditable === true) {
      const target = invocationFromPolicy(policy).modelInvocable ? 'both' : 'user'
      const written = writePolicyFile(row, target)
      if (written.ok !== true) return written
      policy = target
    }
    const alias = typeof input.alias === 'string' ? input.alias.trim() : ''
    if (alias !== '' && alias !== (row.alias ?? '') && !invocationFromPolicy(policy).userInvocable) {
      return { ok: false, error: 'rename-unavailable' }
    }
    const hidden = input.hidden === true || !invocationFromPolicy(policy).userInvocable
    const names = new Set(overview.skills.map((candidate) => candidate.name))
    const applied = applyRecord(state, { name, hidden, alias, description: input.description }, names)
    if (applied.error !== undefined) return { ok: false, error: applied.error }
    try {
      commit(applied.state)
    } catch (error) {
      return { ok: false, error: 'write-failed', message: messageOf(error) }
    }
    return getOverview(true)
  }

  const handler = async (request, response) => {
    if (!isLoopback(request)) {
      sendJson(response, 403, { ok: false, error: 'loopback-only' })
      return
    }
    if (request.method === 'POST') {
      // A JSON content type forces a CORS preflight for any page that is not
      // this origin, and a presented Origin must still match the Host it
      // reached. Together they keep a stray local page from writing settings.
      const contentType = request.headers['content-type'] ?? ''
      if (!contentType.toLowerCase().startsWith('application/json')) {
        sendJson(response, 415, { ok: false, error: 'json-required' })
        return
      }
      const origin = request.headers.origin
      if (typeof origin === 'string' && origin !== '') {
        let originHost
        try {
          originHost = new URL(origin).host
        } catch {
          originHost = undefined
        }
        if (originHost === undefined || originHost !== request.headers.host) {
          sendJson(response, 403, { ok: false, error: 'cross-origin' })
          return
        }
      }
    }
    let url
    try {
      url = new URL(request.url ?? '/', 'http://127.0.0.1')
    } catch {
      sendJson(response, 400, { ok: false, error: 'bad-request' })
      return
    }
    const route = url.pathname.slice(API_PREFIX.length) || '/'
    try {
      if (route === '/skills' && (request.method === 'GET' || request.method === 'POST')) {
        sendJson(response, 200, await getOverview(url.searchParams.get('refresh') === '1'))
        return
      }
      if (request.method !== 'POST') {
        sendJson(response, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      if (route === '/save') {
        const result = await saveRecord(await readJsonBody(request))
        sendJson(response, result.ok === true ? 200 : 400, result)
        return
      }
      if (route === '/policy') {
        const body = await readJsonBody(request)
        const result = await applyPolicy(body.name, body.policy)
        sendJson(response, result.ok === true ? 200 : 400, result)
        return
      }
      if (route === '/order') {
        const body = await readJsonBody(request)
        if (!Array.isArray(body.order)) {
          sendJson(response, 400, { ok: false, error: 'invalid-order' })
          return
        }
        try {
          commit(setOrder(state, body.order))
        } catch (error) {
          sendJson(response, 500, { ok: false, error: 'write-failed', message: messageOf(error) })
          return
        }
        sendJson(response, 200, await getOverview(true))
        return
      }
      if (route === '/visibility') {
        const body = await readJsonBody(request)
        if (typeof body.hidden !== 'boolean') {
          sendJson(response, 400, { ok: false, error: 'invalid-visibility' })
          return
        }
        let overview
        try {
          overview = await getOverview(true)
        } catch (error) {
          sendJson(response, 500, { ok: false, error: 'catalog-unavailable', message: messageOf(error) })
          return
        }
        const menuRows = overview.skills.filter((row) => row.userInvocable)
        const affected = body.hidden
          ? menuRows.filter((row) => !row.hidden).length
          : menuRows.filter((row) => row.hidden).length
        const menuNames = menuRows.map((row) => row.name)
        try {
          commit(setVisibilityForAll(state, menuNames, body.hidden))
        } catch (error) {
          sendJson(response, 500, { ok: false, error: 'write-failed', message: messageOf(error) })
          return
        }
        sendJson(response, 200, { ...(await getOverview(true)), affected })
        return
      }
      if (route === '/reset') {
        try {
          commit(emptyState(), null)
        } catch (error) {
          sendJson(response, 500, { ok: false, error: 'write-failed', message: messageOf(error) })
          return
        }
        sendJson(response, 200, await getOverview(true))
        return
      }
      if (route === '/refresh') {
        sendJson(response, 200, await getOverview(true))
        return
      }
      sendJson(response, 404, { ok: false, error: 'unknown-route' })
    } catch (error) {
      sendJson(response, 400, { ok: false, error: 'bad-json', message: messageOf(error) })
    }
  }

  // Fill the alias/display gate before the first menu request without blocking
  // activation. The timer is unref'd so it cannot keep a short-lived process
  // (or a test runner) alive.
  const warmUp = setTimeout(() => {
    void getOverview(false).catch((error) => warn(ctx, `warm-up failed: ${messageOf(error)}`))
  }, 1500)
  warmUp.unref?.()
  ctx.effect(() => () => clearTimeout(warmUp), 'skill-menu-studio: warm-up')

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler }),
    'skill-menu-studio: panel API',
  )
}

export default { name, inject, apply }
