import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { agentApi } from '../server/agent-api.ts'

const initial = '{"model":"test/model","systemPrompt":"Keep {{REPO}}","skills":["../skills/test"]}\n'

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'meri-agents-'))
  const file = join(dir, 'a card.json')
  writeFileSync(file, initial)
  const server = createServer(agentApi(dir))
  t.after(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}/`
  const url = base + 'a%20card.json'
  const headers = { 'X-Meri-Code': 'webview' }
  const put = (body: string, revision: string) => fetch(url, {
    method: 'PUT', headers: { ...headers, 'If-Match': revision }, body,
  })
  return { dir, file, base, url, headers, put }
}

test('lists and serves only existing agent JSON files, including malformed cards for repair', async t => {
  const { dir, file, base, headers } = await setup(t)
  writeFileSync(join(dir, 'broken.JSON'), '{')
  writeFileSync(join(dir, 'ignore.txt'), 'private')
  symlinkSync(file, join(dir, 'link.json'))
  const list = await (await fetch(base, { headers })).json() as { files: string[] }
  assert.deepEqual(list.files, ['a card.json', 'broken.JSON'])
  const broken = await (await fetch(base + 'broken.JSON', { headers })).json() as { content: string }
  assert.equal(broken.content, '{')
  for (const path of ['ignore.txt', 'link.json', '..%2Fmodels.json', 'new.json']) {
    assert.equal((await fetch(base + path, { headers })).status, 404)
    assert.equal((await fetch(base + path, { headers, method: 'PUT', body: initial })).status, 404)
  }
})

test('rejects accesses without the webview header or from another origin', async t => {
  const { base, url, headers } = await setup(t)
  assert.equal((await fetch(base)).status, 403)
  const foreign = { ...headers, Origin: 'http://localhost:9000' }
  assert.equal((await fetch(url, { headers: foreign })).status, 403)
  assert.equal((await fetch(url, { method: 'PUT', headers: foreign, body: initial })).status, 403)
})

test('validates with CLI rules and preserves relative paths and placeholders on disk', async t => {
  const { file, url, headers, put } = await setup(t)
  const { content, revision } = await (await fetch(url, { headers })).json() as { content: string; revision: string }
  assert.equal(content, initial)
  for (const body of ['{', '{}', JSON.stringify({ ...JSON.parse(initial), builtInTools: ['invalid'] })]) {
    const response = await put(body, revision)
    assert.equal(response.status, 400)
    assert.ok((await response.json() as { error: string }).error)
    assert.equal(readFileSync(file, 'utf8'), initial)
  }
  const changed = initial.replace('test/model', 'test/new')
  const saved = await put(changed, revision)
  assert.equal(saved.status, 200)
  const next = await saved.json() as { revision: string }
  assert.notEqual(next.revision, revision)
  assert.equal(readFileSync(file, 'utf8'), changed)
  assert.equal((await put(initial, revision)).status, 409)
  assert.equal(readFileSync(file, 'utf8'), changed)
  assert.equal((await put(initial, next.revision)).status, 200)
  assert.equal(readFileSync(file, 'utf8'), initial)
})
