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
    sessions: { list: observable(() => model.list), async refresh() { model.refreshed++ } },
    uiSession: { sessionStatus: observable(() => model.statuses) },
    remote: { session: { list: () => model.read() } },
    get(name) {
      assert.equal(name, 'remote.workspaceRegistry')
      if (model.available) return { deleteSession(id) { calls.push(id); return model.delete(id) } }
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
  return { calls, model, start, review, action, row, text, dispose, listeners, views, menu }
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
