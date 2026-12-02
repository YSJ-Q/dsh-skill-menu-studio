import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classifySkill, installationRootOf, isInside, normalizePath } from '../origin.js'

const env = {
  installRoot: 'C:\\App\\dsh',
  profileDir: 'C:\\Users\\me\\.dsh\\profiles\\desktop',
  dshHome: 'C:\\Users\\me\\.dsh',
  workspaces: ['C:\\work\\project'],
}

test('installation root is three levels above the CLI package', () => {
  assert.equal(
    normalizePath(installationRootOf('C:\\App\\dsh\\node_modules\\@deepseek-ai\\dsh')),
    normalizePath('C:\\App\\dsh'),
  )
  assert.equal(installationRootOf(''), undefined)
})

test('path containment is case-insensitive and separator-agnostic', () => {
  assert.equal(isInside('C:/app/dsh/skills/a/SKILL.md', 'C:\\App\\dsh'), true)
  assert.equal(isInside('C:\\App\\dsh-other\\SKILL.md', 'C:\\App\\dsh'), false)
})

test('installation paths and app.asar are built-in', () => {
  assert.deepEqual(classifySkill({ path: 'C:\\App\\dsh\\skills\\a\\SKILL.md' }, env), { origin: 'builtin', tag: null, editable: false })
  assert.deepEqual(
    classifySkill({ path: 'D:\\Program\\app.asar\\dsh\\skills\\a\\SKILL.md' }, { ...env, installRoot: undefined }),
    { origin: 'builtin', tag: null, editable: false },
  )
  assert.deepEqual(classifySkill({ path: null, source: 'bundled' }, env), { origin: 'builtin', tag: null, editable: false })
})

test('profile node_modules paths are plugin-attached', () => {
  assert.deepEqual(
    classifySkill({ path: 'C:\\Users\\me\\.dsh\\profiles\\desktop\\node_modules\\dsh-mcp-studio\\skills\\find\\SKILL.md' }, env),
    { origin: 'plugin', tag: null, editable: false },
  )
  // The Host process does not always carry DSH_PROFILE_DIR; the node_modules
  // segment alone must still classify the file as plugin-attached.
  assert.deepEqual(
    classifySkill(
      { path: 'C:\\Users\\me\\.dsh\\profiles\\desktop\\node_modules\\dsh-mcp-studio\\skills\\find\\SKILL.md' },
      { ...env, profileDir: undefined },
    ),
    { origin: 'plugin', tag: null, editable: false },
  )
  assert.deepEqual(classifySkill({ path: null, source: 'custom' }, env), { origin: 'plugin', tag: null, editable: false })
})

test('workspace, home, and external paths are mine with the right tag', () => {
  assert.deepEqual(
    classifySkill({ path: 'C:\\work\\project\\.dsh\\skills\\a\\SKILL.md' }, env),
    { origin: 'mine', tag: 'project', editable: true },
  )
  assert.deepEqual(
    classifySkill({ path: 'C:\\Users\\me\\.dsh\\skills\\a\\SKILL.md' }, env),
    { origin: 'mine', tag: 'user', editable: true },
  )
  assert.deepEqual(
    classifySkill({ path: 'C:\\Users\\me\\.codex\\skills\\playwright\\SKILL.md' }, env),
    { origin: 'mine', tag: 'external', editable: true },
  )
})
