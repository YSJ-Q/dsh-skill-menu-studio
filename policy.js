/**
 * Invocation policy for a skill file: read and rewrite the two SKILL.md
 * frontmatter keys DSH uses, without disturbing anything else in the file.
 *
 * The four public policies map onto the two booleans:
 *
 * | policy | disable-model-invocation | user-invocable |
 * |---|---|---|
 * | `both` | false | true |
 * | `model` | false | false |
 * | `user` | true | true |
 * | `none` | true | false |
 *
 * Editing is line based: only the two key lines change, every other byte
 * (comments, other keys, body, line endings) is preserved verbatim.
 */

/** The four invocation policies, in menu order. */
export const POLICIES = ['both', 'model', 'user', 'none']

const MODEL_KEY = 'disable-model-invocation'
const USER_KEY = 'user-invocable'

/** A frontmatter editing failure carrying a stable code for the API. */
export class PolicyError extends Error {
  /**
   * @param {string} code - stable failure code.
   * @param {string} [detail] - optional diagnostic.
   */
  constructor(code, detail) {
    super(detail === undefined ? code : `${code}: ${detail}`)
    this.name = 'PolicyError'
    this.code = code
  }
}

/**
 * Whether a value names one of the four policies.
 * @param {unknown} value - candidate.
 * @returns {boolean} whether it is a policy id.
 */
export function isPolicy(value) {
  return typeof value === 'string' && POLICIES.includes(value)
}

/**
 * Project a resolved invocation object onto a policy id.
 * @param {{ modelInvocable?: boolean, userInvocable?: boolean }} invocation - resolved policy.
 * @returns {'both' | 'model' | 'user' | 'none'} the policy id.
 */
export function policyFromInvocation(invocation) {
  const model = invocation?.modelInvocable === true
  const user = invocation?.userInvocable === true
  if (model && user) return 'both'
  if (model) return 'model'
  if (user) return 'user'
  return 'none'
}

/**
 * Resolve the invocation booleans a policy id writes.
 * @param {string} policy - one of {@link POLICIES}.
 * @returns {{ modelInvocable: boolean, userInvocable: boolean }} the booleans.
 */
export function invocationFromPolicy(policy) {
  switch (policy) {
    case 'both': return { modelInvocable: true, userInvocable: true }
    case 'model': return { modelInvocable: true, userInvocable: false }
    case 'user': return { modelInvocable: false, userInvocable: true }
    case 'none': return { modelInvocable: false, userInvocable: false }
    default: throw new PolicyError('invalid-policy', String(policy))
  }
}

/**
 * Split text into lines that keep their own line ending.
 * @param {string} text - file text.
 * @returns {string[]} lines, each possibly ending in `\n` or `\r\n`.
 */
function splitLines(text) {
  const lines = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) !== 10) continue
    lines.push(text.slice(start, index + 1))
    start = index + 1
  }
  if (start < text.length) lines.push(text.slice(start))
  return lines
}

/**
 * Strip a trailing line ending from one line.
 * @param {string} line - one file line.
 * @returns {string} the line without its ending.
 */
function withoutEol(line) {
  return line.replace(/\r?\n$/, '')
}

/**
 * The line ending a line carries, or an empty string.
 * @param {string} line - one file line.
 * @returns {string} its ending.
 */
function eolOf(line) {
  const match = /\r?\n$/.exec(line)
  return match === null ? '' : match[0]
}

/**
 * Locate the frontmatter block of a skill file.
 * @param {string[]} lines - file lines.
 * @returns {{ close: number }} index of the closing `---` line.
 * @throws {PolicyError} when the file has no well-formed frontmatter.
 */
function findFrontmatter(lines) {
  if (lines.length === 0) throw new PolicyError('frontmatter-missing')
  if (!/^(?:\uFEFF)?---[ \t]*$/.test(withoutEol(lines[0]))) {
    throw new PolicyError('frontmatter-missing')
  }
  for (let index = 1; index < lines.length; index += 1) {
    if (/^---[ \t]*$/.test(withoutEol(lines[index]))) return { close: index }
  }
  throw new PolicyError('frontmatter-missing')
}

/**
 * Match one top-level frontmatter key line.
 * @param {string} key - canonical key name.
 * @returns {RegExp} a matcher with indent, value, and trailing-comment groups.
 */
function keyPattern(key) {
  return new RegExp(`^([ \\t]*)(?:"${key}"|'${key}'|${key})[ \\t]*:[ \\t]*(.*?)([ \\t]+#.*)?$`)
}

/**
 * Parse one YAML boolean value.
 * @param {string} raw - the value text without its trailing comment.
 * @returns {boolean} the boolean.
 * @throws {PolicyError} for any other value.
 */
function parseBoolean(raw) {
  const value = raw.trim().replace(/^["']|["']$/g, '').toLowerCase()
  if (value === 'true') return true
  if (value === 'false') return false
  throw new PolicyError('frontmatter-invalid', `expected true or false, got ${JSON.stringify(raw.trim())}`)
}

/**
 * Read the effective policy of a skill file.
 * @param {string} text - SKILL.md content.
 * @returns {'both' | 'model' | 'user' | 'none'} the effective policy.
 * @throws {PolicyError} when frontmatter is missing or malformed.
 */
export function readPolicy(text) {
  const lines = splitLines(text)
  const { close } = findFrontmatter(lines)
  const modelPattern = keyPattern(MODEL_KEY)
  const userPattern = keyPattern(USER_KEY)
  let disableModel
  let userInvocable
  for (let index = 1; index < close; index += 1) {
    const line = withoutEol(lines[index])
    const modelMatch = modelPattern.exec(line)
    if (modelMatch !== null) {
      if (disableModel !== undefined) throw new PolicyError('frontmatter-invalid', `duplicate ${MODEL_KEY}`)
      disableModel = parseBoolean(modelMatch[2])
    }
    const userMatch = userPattern.exec(line)
    if (userMatch !== null) {
      if (userInvocable !== undefined) throw new PolicyError('frontmatter-invalid', `duplicate ${USER_KEY}`)
      userInvocable = parseBoolean(userMatch[2])
    }
  }
  return policyFromInvocation({
    modelInvocable: disableModel !== true,
    userInvocable: userInvocable !== false,
  })
}

/**
 * Return the text with both invocation keys set to one policy.
 * @param {string} text - SKILL.md content.
 * @param {string} policy - one of {@link POLICIES}.
 * @returns {{ text: string, changed: boolean }} the edited text.
 * @throws {PolicyError} when frontmatter is missing or malformed.
 */
export function writePolicy(text, policy) {
  if (!isPolicy(policy)) throw new PolicyError('invalid-policy', String(policy))
  // Validate first: a duplicate key or a non-boolean value must be refused
  // instead of producing a file that only half parses.
  readPolicy(text)
  const invocation = invocationFromPolicy(policy)
  const desired = [
    // `disable-model-invocation` is the inverse of modelInvocable.
    { key: MODEL_KEY, value: invocation.modelInvocable ? 'false' : 'true' },
    { key: USER_KEY, value: invocation.userInvocable ? 'true' : 'false' },
  ]
  const lines = splitLines(text)
  const { close } = findFrontmatter(lines)
  const fallbackEol = eolOf(lines[0]) === '' ? '\n' : eolOf(lines[0])
  let changed = false
  let lastPolicyLine = -1
  for (const entry of desired) {
    const pattern = keyPattern(entry.key)
    for (let index = 1; index < close; index += 1) {
      const line = withoutEol(lines[index])
      const match = pattern.exec(line)
      if (match === null) continue
      const indent = match[1]
      const comment = match[3] === undefined ? '' : match[3]
      const nextLine = `${indent}${entry.key}: ${entry.value}${comment}${eolOf(lines[index]) || fallbackEol}`
      if (nextLine !== lines[index]) changed = true
      lines[index] = nextLine
      lastPolicyLine = index
      entry.found = true
      break
    }
  }
  const missing = desired.filter((entry) => entry.found !== true)
  if (missing.length > 0) {
    const insertAt = lastPolicyLine >= 0 ? lastPolicyLine + 1 : close
    const eol = lastPolicyLine >= 0 ? (eolOf(lines[lastPolicyLine]) || fallbackEol) : fallbackEol
    const inserted = missing.map((entry) => `${entry.key}: ${entry.value}${eol}`)
    lines.splice(insertAt, 0, ...inserted)
    changed = true
  }
  return { text: lines.join(''), changed }
}

/**
 * Translate one policy error into the API's stable code.
 * @param {unknown} error - thrown value.
 * @returns {string} the error code.
 */
export function policyErrorCode(error) {
  return error instanceof PolicyError ? error.code : 'policy-write-failed'
}
