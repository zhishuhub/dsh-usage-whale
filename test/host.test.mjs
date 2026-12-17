// 宿主半区接站点的端到端测试：用假的 DSH 上下文加载插件，指向一个本机假站点（node:http），
// 调插件自己的路由，看余额、用量记录、每轮花费是不是按站点账单来的。不需要装 DSH。
//
// 插件从 DSH 自带的 yaml 包解析配置。本地跑测试时用 YAML_ANCHOR 指向任意一个装了 yaml 的
// package.json（例如 YAML_ANCHOR=/path/to/project/package.json node --test test/）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

const site = {
  key: 'sk-test',
  status: 200,
  records: [
    { request_id: 'old-1', created_at: Math.floor(Date.now() / 1000) - 120, model_name: 'deepseek-v4.1-pro', prompt_tokens: 100, completion_tokens: 10, quota: 1000, display: '$0.00' },
  ],
}
let server
let origin
let home
let routes
let sessionEvent

function reply(res, data) {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ success: true, message: '', data }))
}

before(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      if (req.url === '/api/status') return reply(res, { system_name: '测试站', logo: 'https://example.com/logo.png' })
      if (!req.url.startsWith('/api/apps/connect/')) { res.writeHead(404); return res.end() }
      if (req.headers.authorization !== 'Bearer ' + site.key) { res.writeHead(401); return res.end('{}') }
      const input = body ? JSON.parse(body) : {}
      if (req.url === '/api/apps/connect/balance') return reply(res, { quota: 6170000, display: '$12.34', low: false, team_member: false })
      if (req.url === '/api/apps/connect/spend') return reply(res, { today: '$1.84', month: '$41.20' })
      if (req.url === '/api/apps/connect/usage') {
        site.lastUsageInput = input
        return reply(res, {
          range: input.range, scope: input.scope,
          total: { model_name: '', requests: 3, quota: 920000, display: '$1.84' },
          models: [
            { model_name: 'deepseek-v4.1-pro', requests: 2, quota: 710000, prompt_tokens: 900, completion_tokens: 90, display: '$1.42' },
            { model_name: 'deepseek-v4.1-flash', requests: 1, quota: 210000, prompt_tokens: 700, completion_tokens: 30, display: '$0.42' },
          ],
          days: Array.from({ length: 7 }, (_, i) => ({ date: '2026-12-' + String(11 + i), quota: i * 1000, display: '$' + (i * 0.5).toFixed(2) })),
          recent: site.records,
        })
      }
      if (req.url === '/api/apps/connect/usage/recent') {
        const records = site.records.filter((r) => r.created_at >= input.since)
        return reply(res, { quota: 0, display: '$0.00', records })
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port

  home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-usage-whale-'))
  fs.writeFileSync(path.join(home, 'cordis.patch.yml'), [
    '- id: config-editor',
    '  disabled: !!js "!ctx.get(\'profileContext\')"',
    '- insert:',
    '    - id: zhishu-provider',
    "      name: '@deepseek-ai/dsh-llm-pi-ai/provider'",
    '      config:',
    '        provider: zhishu',
    '        displayName: 智枢',
    '        api: openai-completions',
    '        baseURL: ' + origin + '/v1',
    '',
  ].join('\n'))
  process.env.DSH_HOME = home
  if (process.env.YAML_ANCHOR) process.argv[1] = process.env.YAML_ANCHOR

  routes = new Map()
  const handlers = {}
  const ctx = {
    webServer: {
      register(route) { routes.set(route.path, route); return () => routes.delete(route.path) },
      tapIndex() { return () => {} },
    },
    credentials: {
      async resolve() { return null },
      // DSH 里存的是 sk-test；站点那边换了密钥（site.key）时，这把就失效了
      async readRecord(key) { return key === 'llm-pi-ai/zhishu' ? { kind: 'api-key', key: 'sk-test' } : undefined },
    },
    connection: { requestRejection: () => null },
    get(name) { return this[name] },
    on(event, fn) { (handlers[event] = handlers[event] || []).push(fn); return () => {} },
    effect() { return () => {} },
  }
  const root = { on: () => () => {}, effect: () => {}, inject: (_services, cb) => cb(ctx) }
  const plugin = (await import('../lib/index.js')).default
  plugin.apply(root)
  sessionEvent = (session, event) => { for (const fn of handlers['session/event'] || []) fn(session, event) }
})

after(() => {
  server.close()
  fs.rmSync(home, { recursive: true, force: true })
})

async function call(pathname) {
  const route = routes.get(pathname.split('?')[0])
  assert.ok(route, '没有注册路由 ' + pathname)
  let body = ''
  const res = { statusCode: 200, writeHead() {}, setHeader() {}, end(b) { body = String(b || '') } }
  await route.handler({ method: 'GET', url: pathname, headers: { host: '127.0.0.1:3000' } }, res)
  return JSON.parse(body)
}

test('balance comes from the configured site with its own name, currency and top-up page', async () => {
  const balance = await call('/dsh-whale/balance.json')
  assert.equal(balance.ok, true, balance.error)
  assert.equal(balance.balanceSource, 'site')
  assert.equal(balance.totalBalance, 12.34)
  assert.equal(balance.currency, '$')
  assert.equal(balance.balanceText, '$12.34')
  assert.equal(balance.todayUsage, 1.84)
  assert.equal(balance.todayText, '$1.84')
  assert.deepEqual(balance.site, { name: '测试站', logo: 'https://example.com/logo.png', origin, topupUrl: origin + '/wallet' })
})

test('the usage window shows the site bill: today by model, last 7 days newest first, recent DSH records', async () => {
  const usage = await call('/dsh-whale/usage-records.json')
  assert.equal(usage.ok, true, usage.error)
  assert.equal(usage.source, 'site')
  assert.deepEqual(usage.today.models.map((m) => [m.model, m.cost, m.currency]), [['deepseek-v4.1-pro', 1.42, '$'], ['deepseek-v4.1-flash', 0.42, '$']])
  assert.equal(usage.days7.length, 7)
  assert.equal(usage.days7[0].date, '2026-12-17', '最新的一天在前，和原来的格式一致')
  assert.equal(usage.days7[0].total, 3)
  assert.equal(usage.all.events.length, 1)
})

test('the per-model block asks the site for the chosen range and scope, and falls back to today/account', async () => {
  const month = await call('/dsh-whale/site-usage.json?range=month&scope=token')
  assert.equal(month.ok, true, month.error)
  assert.deepEqual(site.lastUsageInput, { range: 'month', scope: 'token' }, '只看 DSH = 只算这把密钥')
  assert.deepEqual([month.range, month.scope], ['month', 'token'])
  assert.equal(month.total.display, '$1.84')
  assert.deepEqual(month.models.map((m) => m.model_name), ['deepseek-v4.1-pro', 'deepseek-v4.1-flash'])

  const odd = await call('/dsh-whale/site-usage.json?range=year&scope=everyone')
  assert.deepEqual(site.lastUsageInput, { range: 'today', scope: 'account' }, '认不得的选项按默认问')
  assert.deepEqual([odd.range, odd.scope], ['today', 'account'])
})

test('a finished turn shows what the site actually charged for the new requests only', async () => {
  const before = await call('/dsh-whale/last-turn.json')
  const now = Math.floor(Date.now() / 1000)
  site.records = [
    { request_id: 'turn-2', created_at: now, model_name: 'deepseek-v4.1-flash', prompt_tokens: 300, completion_tokens: 20, quota: 10000, display: '$0.02' },
    { request_id: 'turn-1', created_at: now, model_name: 'deepseek-v4.1-pro', prompt_tokens: 900, completion_tokens: 50, quota: 15000, display: '$0.03' },
    ...site.records,
  ]
  const session = { id: 's1' }
  sessionEvent(session, { type: 'assistant/message', data: { turn: 1, usage: { inputTokens: 900, outputTokens: 50 }, message: { source: { model: 'deepseek-v4.1-pro' } } } })
  sessionEvent(session, { type: 'turn/end', data: { turn: 1 } })
  const ended = await call('/dsh-whale/last-turn.json')
  assert.equal(ended.seq, before.seq + 1, '任务结束音马上响')
  assert.equal(ended.amount, null, '本机不再按价格表估金额')

  await new Promise((resolve) => setTimeout(resolve, 3200))
  const charged = await call('/dsh-whale/last-turn.json')
  assert.equal(charged.costSeq, before.costSeq + 1)
  assert.equal(charged.cost.text, '$0.05', '只算这一轮新出现的两笔，之前的那笔不算')
  assert.equal(charged.cost.requests, 2)
})

test('a deleted key is reported so the user can rerun the one-click setup', async () => {
  site.key = 'sk-rotated'
  const balance = await call('/dsh-whale/balance.json?refresh=1')
  assert.equal(balance.ok, false)
  assert.equal(balance.code, 'SITE_KEY_INVALID')
  assert.match(balance.error, /测试站|智枢/)
  assert.equal(balance.site.topupUrl, origin + '/wallet')
})
