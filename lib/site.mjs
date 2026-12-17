// 接的站：用户在 DSH 里配的、跑我们这套 new-api 的站点（智枢、灵枢和以后的子站共用一套代码）。
// 插件不写死是哪个站：在 DSH 配置里找所有自定义服务商，用**各自的**密钥去问各自的地址，
// 回得上 /api/apps/connect/balance 的就是我们的站。密钥只发给它本来就属于的那个地址。

/** 服务商的 baseURL（一般以 /v1 结尾）→ 站点根地址。 */
export function siteOrigin(baseURL) {
  try {
    const url = new URL(String(baseURL))
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return url.origin
  } catch (err) {
    return ''
  }
}

/**
 * 从 DSH 的配置补丁里挑出自定义服务商：「额外服务商」那种插件行（一键配置写的），
 * 和 llm-pi-ai 自己 providers 字典里的（用户手动配的、或老版本一键配置导入的）。
 * @param patches 若干份补丁列表（YAML 解析后的数组），越靠后越优先，同名服务商后写的覆盖先写的。
 * @returns [{ route, baseURL, displayName }]，route 就是凭据记录 llm-pi-ai/<route> 里的那个名字。
 */
export function providersFromPatches(patches) {
  const byRoute = new Map()
  const take = (route, profile) => {
    if (!route || !profile || typeof profile !== 'object') return
    const origin = siteOrigin(profile.baseURL)
    if (!origin) return
    byRoute.set(String(route), {
      route: String(route),
      baseURL: String(profile.baseURL),
      displayName: typeof profile.displayName === 'string' ? profile.displayName : '',
      // 用环境变量名存密钥的服务商（apiKeyEnv），密钥从凭据服务按这个名字解析
      apiKeyEnv: typeof profile.apiKeyEnv === 'string' ? profile.apiKeyEnv : '',
    })
  }
  const visit = (row) => {
    if (!row || typeof row !== 'object') return
    if (row.name === '@deepseek-ai/dsh-llm-pi-ai/provider' && row.config) take(row.config.provider, row.config)
    if (row.id === 'llm-pi-ai' && row.config && row.config.providers && typeof row.config.providers === 'object') {
      for (const [route, profile] of Object.entries(row.config.providers)) take(route, profile)
    }
    if (Array.isArray(row.insert)) row.insert.forEach(visit)
  }
  for (const list of patches) if (Array.isArray(list)) list.forEach(visit)
  return Array.from(byRoute.values())
}

/**
 * 站点写好的金额（「$1,234.56」「¥66.40」「-$3.00」，点数方式是「12345」）→ 数字和货币符号。
 * 认不出来时 amount 为 null。
 */
export function parseDisplayAmount(text) {
  const match = /^(-?)([^\d\s.,-]*)\s*(\d[\d,]*(?:\.\d+)?)$/.exec(String(text == null ? '' : text).trim())
  if (!match) return { amount: null, symbol: '' }
  const amount = Number(match[3].replace(/,/g, '')) * (match[1] ? -1 : 1)
  return { amount: Number.isFinite(amount) ? amount : null, symbol: match[2] }
}

/** 按站点的写法把金额写回去：有货币符号写两位小数、千位加逗号；没有符号（点数）写整数、不加逗号。 */
export function formatDisplayAmount(amount, symbol) {
  const n = Number(amount)
  if (!Number.isFinite(n)) return '--'
  if (!symbol) return String(Math.round(n))
  const [whole, fraction] = Math.abs(n).toFixed(2).split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return (n < 0 ? '-' : '') + symbol + grouped + '.' + fraction
}

/** 我们的站给应用用的接口，都用 DSH 里这个服务商自己的密钥。 */
export function createSiteClient({ origin, key, fetchImpl = fetch, timeoutMs = 10000 }) {
  async function post(pathname, body) {
    const res = await fetchImpl(origin + pathname, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) {
      const error = new Error('HTTP ' + res.status)
      error.status = res.status
      throw error
    }
    const json = await res.json()
    if (!json || json.success !== true) {
      const error = new Error((json && json.message) || '站点没有返回数据')
      error.status = 200
      throw error
    }
    return json.data
  }
  return {
    origin,
    /** { quota, display, low, team_member } */
    balance: () => post('/api/apps/connect/balance'),
    /** { today, month }（已按站点的额度展示方式写好） */
    spend: () => post('/api/apps/connect/spend'),
    /** range: today | 7d | month；scope: account | token */
    usage: (range, scope) => post('/api/apps/connect/usage', { range, scope }),
    /** 这把密钥从 since（Unix 秒）起的每一笔和合计 */
    recent: (since) => post('/api/apps/connect/usage/recent', { since }),
    /** 站点名字和图标（公开接口，不带密钥） */
    async status() {
      const res = await fetchImpl(origin + '/api/status', { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const json = await res.json()
      const data = (json && json.data) || {}
      return {
        name: typeof data.system_name === 'string' && data.system_name ? data.system_name : '',
        logo: typeof data.logo === 'string' ? data.logo : '',
      }
    },
  }
}

/**
 * 在配置里的服务商中找出我们的站：有密钥、且用它自己的密钥问余额接口能拿到数的。
 * 不是我们的站（官方 DeepSeek、别家中转）会回 404 或别的结构，直接跳过。
 * @param providers providersFromPatches 的结果
 * @param readKey (provider) => Promise<string|undefined>，从 DSH 凭据里取这个服务商的密钥
 * 密钥被删或停用时，我们的站在这个接口上回 401（别家没有这个接口，回 404）：记下来，
 * 没有能用的站时把它报成「密钥失效」，界面好提示用户回网站重新一键配置。
 * @returns 第一个认出来的站：{ route, origin, displayName, key, client, balance, keyInvalid }，没找到返回 null
 */
export async function findSite(providers, readKey, fetchImpl = fetch) {
  const tried = new Set()
  let invalid = null
  for (const provider of providers) {
    const origin = siteOrigin(provider.baseURL)
    let key
    try {
      key = await readKey(provider)
    } catch (err) {
      key = undefined
    }
    if (!key || tried.has(origin + '\n' + key)) continue
    tried.add(origin + '\n' + key)
    const client = createSiteClient({ origin, key, fetchImpl })
    try {
      const balance = await client.balance()
      if (balance && typeof balance.quota === 'number') {
        return { route: provider.route, origin, displayName: provider.displayName, key, client, balance, keyInvalid: false }
      }
    } catch (err) {
      if (!invalid && (err.status === 401 || err.status === 403)) {
        invalid = { route: provider.route, origin, displayName: provider.displayName, key, client, balance: null, keyInvalid: true }
      }
      // 不是我们的站，或者这把密钥已经不能用了：看下一个
    }
  }
  return invalid
}
