import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const success = { ok: true, value: { deleted: true } }

// Render the shipping slot components without a browser. Real hooks, layout and
// pointer hit testing are covered separately by tools/self-check.mjs.
function harness(ids = ['a', 'b']) {
  let entry, contribution
  const cleanup = []
  const views = new Map()
  const calls = []
  const listeners = new Set()
  const timers = new Map()
  const observable = getSnapshot => ({
    getSnapshot, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  })
  const react = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type(props)
      return { type, props, children: children.flat() }
    },
    useRef: () => ({ current: { getClientRects: () => [1], showModal() {}, querySelector() {} } }),
    useLayoutEffect: fn => fn(),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  const document = {
    documentElement: { lang: 'zh' }, createElement: () => ({ remove() {} }), head: { append() {} },
    addEventListener() {}, removeEventListener() {},
  }
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: value => { entry = value } } },
    document,
    AbortController,
    setTimeout(fn, ms) { timers.set(fn, ms); return fn },
    clearTimeout(fn) { timers.delete(fn) },
    MutationObserver: class { observe() {} disconnect() {} },
  })
  const initial = ids.map(id => ({
    id, title: '同名会话', updatedAt: 10, cwd: '/example', running: false, blank: false,
  }))
  const model = {
    list: { ids, phase: 'ready', byId: Object.fromEntries(initial.map(row => [row.id, row])) },
    host: initial.map(row => ({ ...row, sessionId: row.id })),
    statuses: new Map(),
    delete: async () => success,
    read: async () => ({ ok: true, value: { items: model.host } }),
    refreshed: 0, available: true,
    async refresh() {
      const ids = model.list.ids.filter(id => model.host.some(row => row.sessionId === id))
      model.list = { ...model.list, ids }
    },
  }
  entry.factory(name => {
    if (name === 'react') return react
    if (name === 'react-dom') return { createPortal: node => node }
    throw new Error('unexpected module ' + name)
  }).apply({
    effect(run) { cleanup.push(run()) },
    contextMenus: {
      register(provider) {
        assert.equal(provider.target, 'session')
        contribution = provider
        return () => { contribution = null }
      },
    },
    slots: {
      register({ name }, view) { views.set(name, view) },
      inject(_name, register) { register() },
    },
    sessions: { list: observable(() => model.list), async refresh() { model.refreshed++; return model.refresh() } },
    uiSession: { sessionStatus: observable(() => model.statuses) },
    remote: { session: { list: (_, signal) => model.read(signal) } },
    get(name) {
      assert.equal(name, 'remote.workspaceRegistry')
      if (model.available) return {
        async deleteSession(id) {
          calls.push(id)
          const result = await model.delete(id)
          if (result?.ok && result.value?.deleted) model.host = model.host.filter(row => row.sessionId !== id)
          return result
        },
      }
    },
  })
  const row = sessionId => views.get('sidebar.workspaces.session.row.action')({ sessionId })
  const render = () => views.get('shell.overlay')({})
  function menu(sessionId = ids[0], sidebar = true) {
    const trigger = {
      getAttribute: key => key === 'data-row-key' ? 'session:' + sessionId : null,
      closest: selector => sidebar && (selector === '[data-sidebar-scrollport]' || selector === '[data-row-key]') ? trigger : null,
    }
    document.activeElement = trigger
    return contribution?.resolve({ sessionId }) ?? []
  }
  function* walk(el) {
    if (el?.type === undefined) return
    yield el
    for (const child of el.children) yield* walk(child)
  }
  function action(title, sessionId) {
    const item = menu(sessionId).find(item => item.label === title)
    if (item) {
      assert.ok(!item.disabled, 'expected enabled menu action ' + title)
      return item.run
    }
    const button = [...walk(render())].find(el => el.type === 'button' && el.children.includes(title))
    assert.ok(button && !button.props.disabled, 'expected enabled button ' + title)
    return button.props.onClick
  }
  function start(visible = ids, sessionId = visible[0]) {
    action('批量删除', sessionId)()
    for (const id of visible) row(id)
  }
  function review(visible = ids, count = new Set(visible).size) {
    start(visible)
    action('全选已展开的会话')()
    action('删除已选会话 (' + count + ')')()
    return action('永久删除')
  }
  const text = () => [...walk(render())].flatMap(el => el.children.filter(v => typeof v === 'string')).join(' ')
  const dispose = () => cleanup.reverse().forEach(fn => fn())
  function expire(ms) {
    assert.deepEqual([...timers.values()], [ms])
    const [timer] = timers.keys()
    timer()
  }
  return { calls, model, start, review, action, row, text, dispose, listeners, views, menu, expire, timers }
}

test('only the sidebar session menu starts selection, with no footer registration', async () => {
  const app = harness()
  assert.deepEqual([...app.views.keys()].sort(), ['shell.overlay', 'sidebar.workspaces.session.row.action'])
  assert.equal(app.menu('a', false).length, 0)
  assert.deepEqual(Array.from(app.menu(), item => item.label), ['批量删除'])
  app.start(['a', 'b'], 'b')
  assert.equal(app.row('b').children[0].props.checked, true)
  assert.equal(app.row('a').children[0].props.checked, false)
  app.action('删除已选会话 (1)', 'a')()
  assert.deepEqual(app.calls, [])
  await app.action('永久删除')()
  assert.deepEqual(app.calls, ['b'])
  app.dispose()
  assert.equal(app.menu().length, 0)
})

test('starting from a protected row does not select it and clear / exit never delete', () => {
  const app = harness()
  app.model.list.byId.a.running = true
  app.start()
  assert.equal(app.menu().find(item => item.id === 'review').disabled, true)
  app.action('全选已展开的会话')()
  assert.equal(app.row('b').children[0].props.checked, true)
  app.action('清空选择')()
  assert.equal(app.row('b').children[0].props.checked, false)
  app.action('退出多选')()
  assert.equal(app.row('b'), null)
  assert.deepEqual(app.calls, [])
})

test('missing Archive Manager gives an actionable message and makes no requests', () => {
  const app = harness()
  app.model.available = false
  app.start([])
  assert.match(app.text(), /@michengai\/dsh-archive-manager/)
  assert.deepEqual(app.calls, [])
})

test('losing Archive Manager after confirmation stops the queue and leaves the dialog usable', async () => {
  const app = harness()
  const confirm = app.review()
  Object.defineProperty(app.model, 'available', { get() { throw new Error('unloaded') } })
  await confirm()
  assert.deepEqual(app.calls, [])
  assert.match(app.text(), /未发送.*启用归档管理器/)
  assert.equal(app.timers.size, 0)
  app.action('完成')()
  assert.equal(app.text(), '')
})

test('only visible, unique, idle sessions may be selected, even if they share titles', async () => {
  const app = harness(['a', 'b', 'open', 'running', 'blank', 'pending', 'child', 'side', 'parent', 'nested', 'hidden'])
  const rows = app.model.list.byId
  rows.open.retainedBy = { mainView: 1 }
  rows.running.running = true
  rows.blank.blank = true
  rows.side.origin = 'side'
  rows.child.origin = 'subagent'
  rows.child.parentId = 'parent'
  app.model.list.projectionsBySession = { child: { values: { subagentCatalog: [{ id: 'nested' }] } } }
  app.model.statuses.set('pending', { pendingInteraction: { kind: 'question' } })
  app.model.statuses.set('nested', { running: true })
  const confirm = app.review(['b', 'b', 'open', 'running', 'blank', 'pending', 'child', 'side', 'parent', 'nested', 'unknown'], 1)
  assert.deepEqual(app.calls, [])
  await confirm()
  assert.deepEqual(app.calls, ['b'])
  assert.equal(app.model.refreshed, 1)
})

test('cancellation invalidates an old confirmation, repeated submission sends a single batch', async () => {
  const app = harness()
  const stale = app.review()
  app.action('取消')()
  app.action('删除已选会话 (2)')()
  await stale()
  assert.deepEqual(app.calls, [])
  const confirm = app.action('永久删除')
  await Promise.all([confirm(), confirm()])
  assert.deepEqual(app.calls, ['a', 'b'])
})

test('a failed or malformed host list never falls back to stale client data', async () => {
  for (const read of [async () => ({ ok: false }), async () => ({}), async () => { throw new Error('offline') }]) {
    const app = harness()
    app.model.read = read
    await app.review()()
    assert.deepEqual(app.calls, [])
    assert.match(app.text(), /刷新会话列表失败/)
  }
})

test('preflight rejects changed, newly active, removed and relocated sessions', async () => {
  const app = harness(['a', 'b', 'c', 'd', 'e', 'f', 'gone'])
  const confirm = app.review()
  const [a, b, c, d, e] = app.model.host
  a.updatedAt++
  b.running = true
  c.cwd = '/other'
  d.projections = { values: { title: '另一个标题' } }
  e.origin = 'subagent'
  app.model.host.pop()
  await confirm()
  assert.deepEqual(app.calls, ['f'])
  assert.match(app.text(), /未完成 6 个/)
})

test('each queued id is checked against the new local list and status after an await', async () => {
  const app = harness(['a', 'b', 'c', 'd'])
  app.model.delete = async () => {
    const { list } = app.model
    app.model.list = { ...list, byId: {
      ...list.byId, b: { ...list.byId.b, running: true }, c: { ...list.byId.c, title: 'Changed' },
    } }
    app.model.statuses = new Map([['d', { pendingInteraction: {} }]])
    return success
  }
  await app.review()()
  assert.deepEqual(app.calls, ['a'])
  assert.match(app.text(), /未完成 3 个/)
})

test('one failure does not halt the rest, retries require confirmation and exclude successful ids', async () => {
  const app = harness(['a', 'b', 'c', 'd'])
  app.model.delete = async id => {
    if (id === 'a') throw new Error('timeout')
    if (id === 'b') return { ok: false, error: { message: 'denied' } }
    if (id === 'c') return { ok: true, value: { deleted: false } }
    return success
  }
  await app.review()()
  assert.deepEqual(app.calls, ['a', 'b', 'c', 'd'])
  assert.match(app.text(), /已删除 1 个，未完成 3 个/)
  assert.match(app.text(), /timeout.*denied.*未收到删除成功的确认/)
  app.model.delete = async () => success
  app.action('返回选择')()
  app.action('删除已选会话 (3)')()
  await app.action('永久删除')()
  assert.deepEqual(app.calls, ['a', 'b', 'c', 'd', 'a', 'b', 'c'])
})

test('stop and plugin disposal both prevent subsequent requests', async () => {
  for (const stop of ['button', 'dispose']) {
    const app = harness()
    const sent = Promise.withResolvers()
    const reply = Promise.withResolvers()
    app.model.delete = () => { sent.resolve(); return reply.promise }
    const done = app.review()()
    await sent.promise
    if (stop === 'button') app.action('停止后续删除')()
    else app.dispose()
    reply.resolve(success)
    await done
    assert.deepEqual(app.calls, ['a'])
    if (stop === 'button') assert.match(app.text(), /已停止/)
    else assert.equal(app.listeners.size, 0)
  }
})

test('a host-only change while deleting the previous id prevents a second deletion', async () => {
  const app = harness(['a', 'b', 'c', 'd', 'e', 'f'])
  let reads = 0
  app.model.read = async () => {
    reads++
    return { ok: true, value: { items: structuredClone(app.model.host) } }
  }
  app.model.delete = async id => {
    if (id === 'a') {
      const [, b, c, d, e] = app.model.host
      b.running = true
      c.updatedAt++
      d.projections = { values: { title: 'd' } }
      e.parentSessionId = 'new-parent'
      app.model.host.push({ sessionId: 'child', origin: 'subagent', parentSessionId: 'f', running: true })
    }
    return success
  }
  await app.review()()
  assert.equal(reads, 6)
  assert.deepEqual(app.calls, ['a'])
  assert.match(app.text(), /未完成 5 个.*未发送.*会话已更新/)
  assert.equal(app.timers.size, 0)
})

test('timestamp must be a valid matching integer and local changes during the host read count', async () => {
  const app = harness(['missing', 'older', 'invalid', 'zero', 'nan', 'fraction', 'active', 'ok'])
  const [missing, older, invalid, zero, nan, fraction] = app.model.host
  delete missing.updatedAt
  older.updatedAt--
  invalid.updatedAt = '10'
  zero.updatedAt = 0
  nan.updatedAt = NaN
  fraction.updatedAt = 10.1
  app.model.read = async () => {
    app.model.list.byId.active.retainedBy = { mainView: 1 }
    return { ok: true, value: { items: app.model.host } }
  }
  await app.review()()
  assert.deepEqual(app.calls, ['ok'])
  assert.match(app.text(), /未完成 7 个/)
  const other = harness()
  delete other.model.list.byId.a.updatedAt
  await other.review(['a', 'b'], 1)()
  assert.deepEqual(other.calls, ['b'])
})

test('conflicting or missing host ids invalidate the snapshot and stop the queue', async () => {
  for (const record of [{ sessionId: 'a', running: true }, {}, { sessionId: ' ' }, null]) {
    const app = harness()
    app.model.host.unshift(record)
    await app.review()()
    assert.deepEqual(app.calls, [])
    assert.match(app.text(), /未发送.*冲突/)
    assert.equal(app.timers.size, 0)
  }
})

test('a failed second host read prevents every remaining request', async () => {
  const app = harness(['a', 'b', 'c'])
  let reads = 0
  app.model.read = async () => ++reads === 1 ? { ok: true, value: { items: app.model.host } } : { ok: false }
  await app.review()()
  assert.equal(reads, 2)
  assert.deepEqual(app.calls, ['a'])
  assert.match(app.text(), /已删除 1 个，未完成 2 个.*未发送.*未发送/)
})

test('timeout, stop and disposal all release a pending preflight, even if the RPC ignores its signal', async () => {
  for (const action of ['timeout', 'stop', 'dispose']) {
    const app = harness()
    let signal
    const pending = Promise.withResolvers()
    app.model.read = abort => { signal = abort; return pending.promise }
    const done = app.review()()
    if (action === 'timeout') app.expire(15000)
    else if (action === 'stop') app.action('停止后续删除')()
    else app.dispose()
    await done
    assert.equal(signal.aborted, true)
    assert.equal(app.timers.size, 0)
    if (action !== 'dispose') assert.match(app.text(), /未发送.*(超时|已停止)/)
    pending.resolve({ ok: true, value: { items: app.model.host } })
    await Promise.resolve()
    assert.deepEqual(app.calls, [])
  }
})

test('a pending mutation is never retried after timeout or stop, even after a late response', async () => {
  for (const action of ['timeout', 'stop']) {
    const app = harness()
    const sent = Promise.withResolvers()
    const pending = Promise.withResolvers()
    app.model.delete = () => { sent.resolve(); return pending.promise }
    const done = app.review()()
    await sent.promise
    if (action === 'timeout') app.expire(30000)
    else app.action('停止后续删除')()
    await done
    assert.match(app.text(), /结果未知.*(超时|已停止).*勿重复删除.*未发送/)
    assert.deepEqual(app.calls, ['a'])
    assert.equal(app.timers.size, 0)
    app.action('返回选择')()
    assert.equal(app.row('a').children[0].props.disabled, true)
    assert.equal(app.row('b').children[0].props.checked, true)
    pending.resolve(success)
    await Promise.resolve()
    app.action('退出多选')()
    app.start()
    app.action('全选已展开的会话')()
    assert.equal(app.row('a').children[0].props.disabled, true)
    assert.equal(app.row('b').children[0].props.checked, true)
    assert.deepEqual(app.calls, ['a'])
  }
})

test('a stale or unresponsive refresh warns without resending confirmed deletes', async () => {
  for (const action of ['timeout', 'stop', 'stale']) {
    const app = harness(['a'])
    const refreshing = Promise.withResolvers()
    app.model.refresh = async () => {
      refreshing.resolve()
      if (action !== 'stale') return new Promise(() => {})
      return app.model.list
    }
    const done = app.review()()
    await refreshing.promise
    if (action === 'timeout') app.expire(15000)
    if (action === 'stop') app.action('停止等待')()
    await done
    assert.match(app.text(), /已删除 1 个会话.*刷新会话列表失败/)
    assert.deepEqual(app.calls, ['a'])
    assert.equal(app.timers.size, 0)
  }
})

test('unknown outcome requires a fresh matching host record before manual retry', async () => {
  for (const action of ['changed', 'gone', 'timeout', 'unchanged']) {
    const app = harness(['a', 'b'])
    const verifying = Promise.withResolvers()
    let reads = 0
    app.model.read = async () => {
      if (++reads === 3) {
        if (action === 'changed') app.model.host[0].updatedAt++
        if (action === 'gone') app.model.host.shift()
        if (action === 'timeout') { verifying.resolve(); return new Promise(() => {}) }
      }
      return { ok: true, value: { items: app.model.host } }
    }
    app.model.delete = async id => id === 'a'
      ? { ok: false, error: { code: 'gateway/internal', message: 'disconnected' } }
      : { ok: false, error: { message: 'denied' } }
    const done = app.review()()
    if (action === 'timeout') { await verifying.promise; app.expire(15000) }
    await done
    assert.equal(reads, 3)
    assert.match(app.text(), /结果未知.*disconnected.*删除失败.*denied/)
    assert.match(app.text(), action === 'unchanged' ? /已重新核对/ : /勿重复删除/)
    app.action('返回选择')()
    assert.equal(app.row('a').children[0].props.disabled, action !== 'unchanged')
    assert.equal(app.row('b').children[0].props.checked, true)
    assert.deepEqual(app.calls, ['a', 'b'])
    assert.equal(app.timers.size, 0)
  }
})
