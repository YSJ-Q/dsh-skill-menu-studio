import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  PolicyError,
  invocationFromPolicy,
  policyFromInvocation,
  readPolicy,
  writePolicy,
} from '../policy.js'

const base = [
  '---',
  'name: demo',
  'description: A demo skill',
  '# keep this comment',
  'metadata:',
  '  nested: true',
  '---',
  '',
  'Body stays exactly as it is.',
  '',
].join('\n')

test('policy and invocation projections cover all four combinations', () => {
  assert.equal(policyFromInvocation({ modelInvocable: true, userInvocable: true }), 'both')
  assert.equal(policyFromInvocation({ modelInvocable: true, userInvocable: false }), 'model')
  assert.equal(policyFromInvocation({ modelInvocable: false, userInvocable: true }), 'user')
  assert.equal(policyFromInvocation({ modelInvocable: false, userInvocable: false }), 'none')
  assert.deepEqual(invocationFromPolicy('both'), { modelInvocable: true, userInvocable: true })
  assert.deepEqual(invocationFromPolicy('model'), { modelInvocable: true, userInvocable: false })
  assert.deepEqual(invocationFromPolicy('user'), { modelInvocable: false, userInvocable: true })
  assert.deepEqual(invocationFromPolicy('none'), { modelInvocable: false, userInvocable: false })
})

test('missing keys mean both surfaces are available', () => {
  assert.equal(readPolicy(base), 'both')
  assert.equal(readPolicy(base.replace('description: A demo skill', 'description: A demo skill\ndisable-model-invocation: true')), 'user')
  assert.equal(readPolicy(base.replace('description: A demo skill', 'description: A demo skill\nuser-invocable: false')), 'model')
  assert.equal(
    readPolicy(base.replace('description: A demo skill', 'description: A demo skill\ndisable-model-invocation: true\nuser-invocable: false')),
    'none',
  )
})

test('writing a policy inserts both keys explicitly and preserves everything else', () => {
  const first = writePolicy(base, 'both')
  assert.equal(first.changed, true)
  assert.match(first.text, /^disable-model-invocation: false$/m)
  assert.match(first.text, /^user-invocable: true$/m)
  assert.equal(readPolicy(first.text), 'both')
  const lines = first.text.split('\n')
  const expected = [
    '---',
    'name: demo',
    'description: A demo skill',
    '# keep this comment',
    'metadata:',
    '  nested: true',
    'disable-model-invocation: false',
    'user-invocable: true',
    '---',
    '',
    'Body stays exactly as it is.',
    '',
  ]
  assert.deepEqual(lines, expected)
})

test('existing values change in place and keep their trailing comment', () => {
  const source = base.replace(
    '# keep this comment',
    'disable-model-invocation: true # was model-disabled\nuser-invocable: true',
  )
  const edited = writePolicy(source, 'model')
  assert.match(edited.text, /^disable-model-invocation: false # was model-disabled$/m)
  assert.match(edited.text, /^user-invocable: false$/m)
  assert.equal(readPolicy(edited.text), 'model')
})

test('a policy that is already correct reports no change', () => {
  const written = writePolicy(base, 'both')
  const again = writePolicy(written.text, 'both')
  assert.equal(again.changed, false)
  assert.equal(again.text, written.text)
})

test('CRLF files keep CRLF and insert CRLF lines', () => {
  const crlf = base.replaceAll('\n', '\r\n')
  const edited = writePolicy(crlf, 'none')
  assert.equal(edited.text.includes('\r\n'), true)
  assert.equal(edited.text.includes('\n\n'), false)
  assert.match(edited.text, /disable-model-invocation: true\r\nuser-invocable: false\r\n---/)
  assert.equal(readPolicy(edited.text), 'none')
})

test('missing frontmatter, duplicates, and bad booleans are refused', () => {
  assert.throws(() => readPolicy('no frontmatter here'), (error) => error instanceof PolicyError && error.code === 'frontmatter-missing')
  assert.throws(() => writePolicy('# Title\n\nbody', 'both'), (error) => error instanceof PolicyError && error.code === 'frontmatter-missing')
  const duplicate = base.replace('description: A demo skill', 'description: A demo skill\ndisable-model-invocation: true\ndisable-model-invocation: false')
  assert.throws(() => readPolicy(duplicate), (error) => error instanceof PolicyError && error.code === 'frontmatter-invalid')
  const invalid = base.replace('description: A demo skill', 'description: A demo skill\nuser-invocable: sometimes')
  assert.throws(() => readPolicy(invalid), (error) => error instanceof PolicyError && error.code === 'frontmatter-invalid')
  assert.throws(() => writePolicy(base, 'nope'), (error) => error instanceof PolicyError && error.code === 'invalid-policy')
})

test('only the two policy lines differ between input and output', () => {
  const edited = writePolicy(base, 'none')
  const strip = (text) => text.split('\n').filter((line) => !/^(disable-model-invocation|user-invocable):/.test(line))
  assert.deepEqual(strip(edited.text), strip(base))
  assert.deepEqual(readPolicy(edited.text), 'none')
})
