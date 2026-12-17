import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  findSite,
  formatDisplayAmount,
  parseDisplayAmount,
  providersFromPatches,
  siteOrigin,
} from '../lib/site.mjs'

test('providers come from provider rows and the llm-pi-ai dict, later layers win', () => {
  const profileLayer = [
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: {
      zhishu: { displayName: '旧', baseURL: 'https://old.example.com/v1' },
      mine: { displayName: '自己的', baseURL: 'https://relay.example.org/v1', apiKeyEnv: 'MY_KEY' },
      broken: { baseURL: 'not a url' },
    } } },
  ]
  const homeLayer = [
    { id: 'config-editor', disabled: "!ctx.get('profileContext')" },
    { insert: [{ id: 'zhishu-provider', name: '@deepseek-ai/dsh-llm-pi-ai/provider', config: {
      provider: 'zhishu', displayName: '智枢', api: 'openai-completions', baseURL: 'https://zhishuhub.com/v1',
    } }] },
  ]
  assert.deepEqual(providersFromPatches([profileLayer, homeLayer]), [
    { route: 'zhishu', baseURL: 'https://zhishuhub.com/v1', displayName: '智枢', apiKeyEnv: '' },
    { route: 'mine', baseURL: 'https://relay.example.org/v1', displayName: '自己的', apiKeyEnv: 'MY_KEY' },
  ])
  assert.equal(siteOrigin('https://zhishuhub.com/v1'), 'https://zhishuhub.com')
  assert.equal(siteOrigin('file:///etc/passwd'), '')
})

test('site amounts round-trip in the site\'s own notation', () => {
  for (const [text, amount, symbol] of [
    ['$1,234.56', 1234.56, '$'],
    ['¥66.40', 66.4, '¥'],
    ['-$3.00', -3, '$'],
    ['12345', 12345, ''],
    ['€0.82', 0.82, '€'],
  ]) {
    assert.deepEqual(parseDisplayAmount(text), { amount, symbol }, text)
    assert.equal(formatDisplayAmount(amount, symbol), text, text)
  }
  assert.deepEqual(parseDisplayAmount('--'), { amount: null, symbol: '' })
  assert.equal(formatDisplayAmount(0.1 + 0.2, '$'), '$0.30')
})

function fakeFetch(sites) {
  const calls = []
  const impl = async (url, options = {}) => {
    const { origin, pathname } = new URL(url)
    const auth = (options.headers && options.headers.Authorization) || ''
    calls.push({ origin, pathname, auth })
    const site = sites[origin]
    if (!site || !site.paths.includes(pathname)) return new Response('not found', { status: 404 })
    if (auth !== 'Bearer ' + site.key) return new Response('{"error":{"message":"invalid token"}}', { status: 401 })
    return new Response(JSON.stringify({ success: true, data: { quota: 500000, display: '$1.00', low: false } }))
  }
  return { impl, calls }
}

test('findSite only sends each key to its own address and recognises our sites by the connect API', async () => {
  const { impl, calls } = fakeFetch({
    'https://relay.example.org': { key: 'sk-other', paths: ['/v1/chat/completions'] },
    'https://zhishuhub.com': { key: 'sk-zhishu', paths: ['/api/apps/connect/balance'] },
  })
  const keys = { mine: 'sk-other', zhishu: 'sk-zhishu', nokey: undefined }
  const providers = [
    { route: 'nokey', baseURL: 'https://somewhere.example/v1' },
    { route: 'mine', baseURL: 'https://relay.example.org/v1' },
    { route: 'zhishu', baseURL: 'https://zhishuhub.com/v1', displayName: '智枢' },
  ]
  const site = await findSite(providers, async (p) => keys[p.route], impl)
  assert.equal(site.route, 'zhishu')
  assert.equal(site.origin, 'https://zhishuhub.com')
  assert.equal(site.keyInvalid, false)
  assert.equal(site.balance.display, '$1.00')
  for (const call of calls) {
    const expected = call.origin === 'https://zhishuhub.com' ? 'Bearer sk-zhishu' : 'Bearer sk-other'
    assert.equal(call.auth, expected, '密钥只发给它自己的地址')
  }
  assert.ok(!calls.some((c) => c.origin === 'https://somewhere.example'), '没有密钥的服务商不去问')
})

test('a deleted key on our site is reported as invalid instead of "no site"', async () => {
  const { impl } = fakeFetch({ 'https://zhishuhub.com': { key: 'sk-new', paths: ['/api/apps/connect/balance'] } })
  const site = await findSite([{ route: 'zhishu', baseURL: 'https://zhishuhub.com/v1' }], async () => 'sk-deleted', impl)
  assert.equal(site.keyInvalid, true)
  assert.equal(site.origin, 'https://zhishuhub.com')
  assert.equal(await findSite([{ route: 'x', baseURL: 'https://api.deepseek.com/v1' }], async () => 'sk-x', impl), null)
})
