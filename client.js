/** Browser module for dsh-sidebar-batch-delete. All mutation goes through Archive Manager. */
window.__ModuleLoader__.load({
  id: 'dsh-sidebar-batch-delete',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const zh = {
      start: '批量删除', select: '选择会话', all: '全选已展开的会话', clear: '清空选择', cancel: '取消',
      exit: '退出多选', hint: '右键可删除已选会话，按 Esc 退出多选',
      remove: n => `删除已选会话 (${n})`, review: n => `永久删除 ${n} 个会话？`,
      confirm: '永久删除', back: '返回选择', finish: '完成', close: '关闭',
      warning: '所列会话的日志、缓存和关联的子代理记录将被永久删除，无法撤销。',
      current: '当前打开的会话', busy: '会话或子代理正在运行或等待交互',
      unavailable: '会话不可用', changed: '会话已更新，请重新核对',
      missing: '请在插件管理中启用归档管理器 @michengai/dsh-archive-manager，再重试。',
      empty: '当前列表中没有可选的会话。请展开项目或退出搜索后重试。',
      noResponse: '未收到删除成功的确认', refresh: '刷新会话列表失败，请重新加载后检查。',
      working: '正在删除会话', stop: '停止后续删除', stopping: '正在停止…',
      stopped: '已停止', unsent: '未发送', failed: '删除失败', unknown: '结果未知',
      timedOut: '等待响应超时', invalidList: '宿主会话列表缺失或冲突，请重新加载。',
      locked: '删除请求可能仍在处理，请稍后重新加载并核对会话，勿重复删除。',
      verified: '已重新核对，列表中仍有该会话。重试前请确认删除结果。',
      refreshing: '正在核对会话列表', stopWaiting: '停止等待',
      result: (ok, failed) => failed ? `已删除 ${ok} 个，未完成 ${failed} 个` : `已删除 ${ok} 个会话`,
    }
    const en = {
      start: 'Batch delete', select: 'Select session', all: 'Select all in expanded lists', clear: 'Clear selection', cancel: 'Cancel',
      exit: 'Exit selection', hint: 'Right-click to delete selected sessions. Press Esc to exit.',
      remove: n => `Delete selected (${n})`, review: n => `Permanently delete ${n} ${n === 1 ? 'session' : 'sessions'}?`,
      confirm: 'Delete permanently', back: 'Back to selection', finish: 'Done', close: 'Close',
      warning: 'This permanently deletes the listed sessions, their logs, caches and associated subagent records. This cannot be undone.',
      current: 'Currently open', busy: 'Session or subagent running or waiting for input',
      unavailable: 'Session unavailable', changed: 'Session changed. Review it again.',
      missing: 'Enable @michengai/dsh-archive-manager in Plugins, then try again.',
      empty: 'No eligible sessions in the list. Expand a project or leave search and try again.',
      noResponse: 'Deletion was not confirmed', refresh: 'Could not refresh sessions. Reload to check the list.',
      working: 'Deleting sessions', stop: 'Stop after this session', stopping: 'Stopping…',
      stopped: 'Stopped', unsent: 'Not sent', failed: 'Deletion failed', unknown: 'Outcome unknown',
      timedOut: 'Timed out waiting for a response', invalidList: 'Missing or conflicting session data. Reload to check the list.',
      locked: 'Deletion may still be in progress. Reload later and check the session before trying again.',
      verified: 'The session is still listed after rechecking. Verify the outcome before retrying.',
      refreshing: 'Checking the session list', stopWaiting: 'Stop waiting',
      result: (ok, failed) => failed ? `Deleted ${ok} · Incomplete ${failed}` : `Deleted ${ok} ${ok === 1 ? 'session' : 'sessions'}`,
    }
    const strings = () => (document.documentElement.lang || navigator.language || 'en').toLowerCase().startsWith('zh') ? zh : en

    // Catalog ids, not DOM text or the order of rows, define the eligible sessions.
    // A parent is also protected when a nested subagent is busy or open.
    function catalog(list, statuses, locked) {
      const ids = new Set(list.ids)
      const blocked = new Map()
      const parents = new Map()
      const mark = (id, row) => {
        const status = statuses.get(id)
        if (row?.retainedBy?.mainView > 0) blocked.set(id, 'current')
        else if (row?.running || row?.pendingInteraction != null || status?.running || status?.pendingInteraction != null) blocked.set(id, 'busy')
        else if (row && typeof row.running !== 'boolean') blocked.set(id, 'unavailable')
      }
      for (const row of Object.values(list.byId)) {
        mark(row.id, row)
        if (row.origin === 'subagent' || row.origin === 'side') parents.set(row.id, row.parentId)
        const children = list.projectionsBySession?.[row.id]?.values?.subagentCatalog ?? row.projectionValues?.subagentCatalog
        for (const child of children ?? []) {
          if (child.mode === 'external') continue
          parents.set(child.id, row.id)
          mark(child.id, list.byId[child.id])
        }
      }
      // The Map iterator also visits the parents added during traversal.
      for (const [id, reason] of blocked) {
        const parent = parents.get(id)
        if (parent && !blocked.has(parent)) blocked.set(parent, reason)
      }
      return {
        reason(id) {
          const row = list.byId[id]
          if (locked?.has(id)) return 'locked'
          if (list.phase !== 'ready' || ids.size !== list.ids.length || !ids.has(id) || typeof id !== 'string' || !id.trim()
            || row?.id !== id || row.blank !== false || row.origin === 'subagent' || row.origin === 'side'
            || !Number.isSafeInteger(row.updatedAt) || row.updatedAt <= 0
            || (row.cwd !== undefined && typeof row.cwd !== 'string')
            || (row.title != null && typeof row.title !== 'string')) return 'unavailable'
          return blocked.get(id)
        },
        target(id) {
          const row = list.byId[id]
          return {
            id, title: row.title?.trim() || row.displayTitle || id, hasTitle: row.title != null,
            cwd: row.cwd, updatedAt: row.updatedAt, origin: row.origin, parentId: row.parentId,
          }
        },
      }
    }

    function apply(ctx) {
      const { sessions, slots, contextMenus } = ctx
      const status = ctx.uiSession.sessionStatus
      function registry() {
        try {
          const remote = ctx.get('remote.workspaceRegistry')
          if (typeof remote?.deleteSession === 'function') return remote
        } catch {
          // The optional Archive Manager can disappear after confirmation.
        }
      }
      const listeners = new Set()
      const inputs = new Map()
      const locked = new Set()
      let disposed = false
      let state = { stage: 'idle', selected: new Set(), t: strings() }
      let cache
      function current() {
        const list = sessions.list.getSnapshot()
        const statuses = status.getSnapshot()
        if (list !== cache?.list || statuses !== cache?.statuses) {
          cache = { list, statuses, value: catalog(list, statuses, locked) }
        }
        return cache.value
      }
      function update(changes) {
        if (disposed) return
        state = { ...state, ...changes }
        for (const listener of listeners) listener()
      }
      function subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
      function reset() {
        cache = undefined
        update({ stage: 'idle', selected: new Set(), targets: [], failures: [], notice: null })
      }
      function start(sessionId) {
        if (disposed || state.stage !== 'idle') return
        if (!registry()) {
          update({ stage: 'notice', notice: 'missing' })
          return
        }
        const selected = new Set()
        if (!current().reason(sessionId)) selected.add(sessionId)
        update({ stage: 'pick', selected })
      }
      function toggle(id) {
        if (state.stage !== 'pick' || current().reason(id)) return
        const selected = new Set(state.selected)
        if (selected.has(id)) selected.delete(id)
        else selected.add(id)
        update({ selected })
      }
      function visibleIds() {
        const eligible = new Set()
        for (const [input, id] of inputs) {
          if (input.getClientRects().length && !current().reason(id)) eligible.add(id)
        }
        return eligible
      }
      function selectAll() {
        if (state.stage !== 'pick') return
        const selected = visibleIds()
        if (selected.size) update({ selected })
        else update({ stage: 'notice', notice: 'empty' })
      }
      function review() {
        if (state.stage !== 'pick') return
        const selected = new Set([...visibleIds()].filter(id => state.selected.has(id)))
        if (!selected.size) return update({ stage: 'notice', notice: 'empty', selected })
        const targets = Array.from(selected, id => current().target(id))
        update({ stage: 'review', selected, targets })
      }
      function back() {
        const selected = new Set([...visibleIds()].filter(id => state.selected.has(id)))
        update({ stage: 'pick', selected, targets: [], failures: [], notice: null })
      }
      function onCatalogChange() {
        if (state.stage !== 'pick') return
        const selected = new Set([...state.selected].filter(id => !current().reason(id)))
        update({ selected })
      }

      const STOP = Symbol('stop')
      const TIMEOUT = Symbol('timeout')
      let interrupt
      // Only one RPC is awaited at a time. Interrupting the wait cannot undo a
      // deletion already dispatched to Archive Manager.
      async function waitFor(request, ms = 15000) {
        let timer
        const limit = new Promise((_, reject) => {
          interrupt = () => reject(STOP)
          timer = setTimeout(() => reject(TIMEOUT), ms)
        })
        try {
          return await Promise.race([request(), limit])
        } finally {
          clearTimeout(timer)
          interrupt = undefined
        }
      }
      function stop() {
        update({ stopping: true })
        interrupt?.()
      }

      // sessions.refresh() can resolve with the previous list after a failed RPC.
      // Require a positive Host response for each id, even in the same batch.
      async function readHost(t) {
        const controller = new AbortController()
        let result
        try {
          result = await waitFor(() => ctx.remote.session.list({}, controller.signal))
        } catch (error) {
          controller.abort()
          throw error
        }
        if (result?.ok !== true || !Array.isArray(result.value?.items)) throw new Error(t.refresh)
        const byId = Object.create(null)
        for (const item of result.value.items) {
          const id = item?.sessionId
          if (typeof id !== 'string' || !id.trim() || Object.hasOwn(byId, id)) throw new Error(t.invalidList)
          byId[id] = {
            id, parentId: item.parentSessionId, origin: item.origin,
            running: item.running, blank: item.blank, updatedAt: item.updatedAt, cwd: item.cwd,
            title: item.projections?.values?.title ?? item.title, projectionValues: item.projections?.values,
            retainedBy: item.retainedBy, pendingInteraction: item.pendingInteraction,
          }
        }
        return catalog({ phase: 'ready', ids: Object.keys(byId), byId }, new Map())
      }

      // Compare both snapshots to the exact selection the user reviewed. A
      // projection may omit the title. updatedAt tracks prompt activity, not a
      // transaction version, and deleteSession accepts only the id.
      function check(target, host) {
        const { id } = target
        cache = undefined
        const snapshot = current()
        const reason = host.reason(id) || snapshot.reason(id)
        if (reason) return reason
        const local = snapshot.target(id)
        const fresh = host.target(id)
        if (local.title !== target.title || (fresh.hasTitle && fresh.title !== target.title)
          || [local, fresh].some(row => row.updatedAt !== target.updatedAt || row.cwd !== target.cwd
            || row.parentId !== target.parentId || row.origin !== target.origin)) return 'changed'
      }

      async function sendDeletion(remote, id, t) {
        try {
          const result = await waitFor(() => remote.deleteSession(id), 30000)
          if (result?.ok === true && result.value?.deleted === true) return
          // The DSH gateway can represent an interrupted connection as an
          // ok:false result. It does not confirm that the operation failed.
          const gatewayError = String(result?.error?.code).startsWith('gateway/')
          const message = String(result?.error?.message || t.noResponse).slice(0, 300)
          if ((result?.ok === false && !gatewayError) || (result?.ok === true && result.value?.deleted === false)) {
            return { error: t.failed + ' · ' + message }
          }
          return { error: t.unknown + ' · ' + message, verify: true }
        } catch (error) {
          if (error !== STOP && error !== TIMEOUT) {
            return { error: t.unknown + ' · ' + String(error?.message || t.noResponse).slice(0, 300), verify: true }
          }
          // A late response can race another batch. Keep this id disabled
          // until reload, even if it is still listed now.
          locked.add(id)
          const message = error === STOP ? t.stopped : t.timedOut
          return { error: [t.unknown, message, t.locked].join(' · '), halt: true }
        }
      }

      async function remove(targets) {
        if (disposed || state.stage !== 'review' || targets !== state.targets) return
        const t = state.t
        update({ stage: 'running', progress: 0, stopping: false, refreshing: false, notice: null })
        const failures = []
        const deleted = new Set()
        const uncertain = []
        let halt
        let refreshFailed = false
        for (const target of targets) {
          if (disposed) return
          const { id } = target
          let reason = halt || (state.stopping && t.stopped)
          if (!reason) {
            try {
              const host = await readHost(t)
              if (disposed) return
              const problem = check(target, host)
              reason = state.stopping ? t.stopped : problem && t[problem]
            } catch (error) {
              if (disposed) return
              refreshFailed = error !== STOP
              reason = halt = error === STOP ? t.stopped : error === TIMEOUT ? t.timedOut
                : error?.message === t.invalidList ? t.invalidList : t.refresh
            }
          }
          const remote = !reason && registry()
          if (!reason && !remote) reason = halt = t.missing
          if (reason) {
            failures.push({ ...target, error: t.unsent + ' · ' + reason })
          } else {
            const result = await sendDeletion(remote, id, t)
            if (result) {
              const failure = { ...target, error: result.error }
              failures.push(failure)
              if (result.verify) uncertain.push(failure)
              if (result.halt) halt = t.stopped
            } else deleted.add(id)
          }
          update({ progress: state.progress + 1 })
        }
        if (disposed) return
        if (!state.stopping && !halt) {
          update({ refreshing: true })
          try {
            await waitFor(() => sessions.refresh())
            const list = sessions.list.getSnapshot()
            if (list.phase !== 'ready' || list.ids.some(id => deleted.has(id))) refreshFailed = true
          } catch {
            refreshFailed = true
          }
        } else if (deleted.size) {
          refreshFailed = true
        }

        // A rejected transport promise is not proof of a failed deletion.
        // Recheck it separately before allowing a manually confirmed retry.
        const verified = new Set()
        if (uncertain.length && !disposed && !state.stopping && !halt && !refreshFailed) {
          try {
            const host = await readHost(t)
            if (disposed) return
            for (const item of uncertain) {
              if (!check(item, host)) verified.add(item.id)
            }
          } catch {
            refreshFailed = true
          }
        }
        if (disposed) return
        for (const item of uncertain) {
          if (!refreshFailed && !state.stopping && verified.has(item.id)) {
            item.error += ' · ' + t.verified
          } else {
            locked.add(item.id)
            item.error += ' · ' + t.locked
          }
        }
        update({
          stage: 'done', failures, selected: new Set(failures.filter(item => !locked.has(item.id)).map(item => item.id)),
          notice: refreshFailed ? 'refresh' : null,
        })
      }

      function RowChoice({ sessionId, displayTitle }) {
        const t = React.useSyncExternalStore(subscribe, () => state.t)
        const value = React.useSyncExternalStore(subscribe, () => {
          if (state.stage === 'idle' || state.stage === 'notice') return null
          return current().reason(sessionId) || (state.selected.has(sessionId) ? 'checked' : 'unchecked')
        })
        const input = React.useRef(null)
        const active = value !== null
        React.useLayoutEffect(() => {
          if (!active) return
          const node = input.current
          inputs.set(node, sessionId)
          return () => {
            inputs.delete(node)
            // A reorder can remount the same row within one React commit.
            if (state.stage === 'pick' && state.selected.has(sessionId)) {
              queueMicrotask(() => {
                if (!disposed && state.stage === 'pick' && state.selected.has(sessionId) && !visibleIds().has(sessionId)) {
                  const selected = new Set(state.selected)
                  selected.delete(sessionId)
                  update({ selected })
                }
              })
            }
          }
        }, [active, sessionId])
        if (!active) return null
        const reason = value === 'checked' || value === 'unchecked' ? null : t[value]
        const name = displayTitle || sessionId
        return h('label', {
          className: 'dsbd-choice', title: (reason || name) + '\n' + t.hint, onClick: event => event.stopPropagation(),
        }, h('input', {
          ref: input, type: 'checkbox', checked: value === 'checked', disabled: Boolean(reason),
          'aria-label': (reason || t.select) + ' · ' + name,
          onChange: () => toggle(sessionId),
        }))
      }

      function button(text, action, className = '', options = {}) {
        return h('button', { type: 'button', onClick: action, className, ...options }, text)
      }
      function itemList(items) {
        return h('ul', { className: 'dsbd-list' }, items.map(item => h('li', { key: item.id },
          h('strong', { dir: 'auto' }, item.title),
          h('small', { title: item.id }, [item.cwd, item.id.slice(-10)].filter(Boolean).join(' · ')),
          item.error && h('span', { className: 'dsbd-error' }, item.error),
        )))
      }
      function Dialog({ view }) {
        const ref = React.useRef(null)
        const { stage, targets, failures, t, notice, progress, stopping } = view
        React.useLayoutEffect(() => {
          const dialog = ref.current
          dialog.showModal()
          return () => dialog.close()
        }, [])
        React.useLayoutEffect(() => {
          ref.current.querySelector('button')?.focus({ preventScroll: true })
        }, [stage])
        const dismiss = stage === 'review' ? back : reset
        let title, content, actions
        if (stage === 'review') {
          title = t.review(targets.length)
          content = h(React.Fragment, null, h('p', null, t.warning), itemList(targets))
          actions = h(React.Fragment, null, button(t.cancel, back), button(t.confirm, () => remove(targets), 'dsbd-danger'))
        } else if (stage === 'running') {
          title = view.refreshing ? t.refreshing : t.working
          content = h('div', { className: 'dsbd-progress', role: 'status' },
            h('progress', { max: targets.length, value: progress, 'aria-label': title }),
            `${progress} / ${targets.length}`,
          )
          actions = button(stopping ? t.stopping : view.refreshing ? t.stopWaiting : t.stop, stop, '', {
            disabled: stopping,
          })
        } else if (stage === 'done') {
          title = t.result(targets.length - failures.length, failures.length)
          content = failures.length > 0 && itemList(failures)
          actions = h(React.Fragment, null, view.selected.size > 0 && button(t.back, back), button(t.finish, reset))
        } else {
          title = t.start
          actions = button(t.close, reset)
        }
        return createPortal(h('dialog', {
          ref, className: 'dsbd-dialog', 'aria-label': title,
          onCancel(event) {
            event.preventDefault()
            if (stage !== 'running') dismiss()
          },
        },
        h('h2', { 'aria-live': 'polite' }, title),
        notice && h('p', { role: 'alert' }, t[notice]),
        content,
        h('div', { className: 'dsbd-actions' }, actions),
        ), document.body)
      }

      // DSH focuses the trigger before resolving a menu. Session breadcrumbs
      // share the same target kind, but only sidebar rows own a selection.
      function sessionActions({ sessionId }) {
        const row = document.activeElement?.closest('[data-row-key]')
        if (row?.getAttribute('data-row-key') !== 'session:' + sessionId || !row.closest('[data-sidebar-scrollport]')) return []
        const { stage, selected, t } = state
        const icon = { key: 'workspace.delete' }
        if (stage === 'idle') return [{
          id: 'start', label: t.start, icon, separatorBefore: true, run: () => start(sessionId),
        }]
        if (stage !== 'pick') return []
        return [
          { id: 'review', label: t.remove(selected.size), icon, separatorBefore: true,
            disabled: !selected.size, danger: true, run: review },
          { id: 'all', label: t.all, run: selectAll },
          { id: 'clear', label: t.clear, disabled: !selected.size, run: () => update({ selected: new Set() }) },
          { id: 'exit', label: t.exit, run: reset },
        ]
      }

      function onEscape(event) {
        if (state.stage !== 'pick' || event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
          event.repeat || contextMenus.active.getSnapshot() || event.target?.closest?.(
            'dialog, [role="dialog"], [role="menu"], input:not([type="checkbox"]), textarea, [contenteditable="true"]',
          )) return
        event.preventDefault()
        reset()
      }

      // A menu closes before its action runs. Keep confirmation and progress
      // in the shell overlay so they survive even when the last row is deleted.
      function Overlay() {
        const view = React.useSyncExternalStore(subscribe, () => state)
        if (view.stage === 'idle' || view.stage === 'pick') return null
        return h(Dialog, { view })
      }

      ctx.effect(() => contextMenus.register({
        id: 'sidebar-batch-delete', target: 'session', order: 420, resolve: sessionActions,
      }), 'dsh-sidebar-batch-delete: session menu')
      ctx.effect(() => {
        const style = document.createElement('style')
        style.textContent = CSS
        document.head.append(style)
        const observer = new MutationObserver(() => update({ t: strings() }))
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
        const unlist = sessions.list.subscribe(onCatalogChange)
        const unstatus = status.subscribe(onCatalogChange)
        document.addEventListener('keydown', onEscape)
        return () => {
          disposed = true
          interrupt?.()
          document.removeEventListener('keydown', onEscape)
          observer.disconnect()
          unlist()
          unstatus()
          style.remove()
          inputs.clear()
          listeners.clear()
          cache = undefined
        }
      }, 'dsh-sidebar-batch-delete: sidebar controls')

      const register = (name, component) => slots.inject(name, () => slots.register({
        name, id: 'sidebar-batch-delete', order: 300,
      }, component))
      register('shell.overlay', Overlay)
      register('sidebar.workspaces.session.row.action', RowChoice)
    }

    const CSS = `
/* The native hover strip stays open only in selection mode. Its row owns the hit area. */
[data-row-key^="session:"]:has(.dsbd-choice) { position: relative; }
[data-row-key^="session:"]:has(.dsbd-choice input:checked) {
  background-color: var(--dsw-alias-interactive-bg-hover, rgba(64,126,246,.12));
}
[data-row-key^="session:"]:has(.dsbd-choice input:focus-visible) {
  outline: 2px solid var(--dsw-alias-brand-primary, #3674d9); outline-offset: -2px;
}
[data-row-key^="session:"]:has(.dsbd-choice) [class*="_rowActions"] { display: inline-flex !important; }
[data-row-key^="session:"]:has(.dsbd-choice) [class*="_rowResting"],
[data-row-key^="session:"]:has(.dsbd-choice) [class*="_rowActions"] > :not(:has(.dsbd-choice)),
[data-slot="sidebar.workspaces.session.row.action"]:has(.dsbd-choice) > :not(.dsbd-choice):not(:has(.dsbd-choice)) {
  display: none !important;
}
.dsbd-choice {
  --workspace-touch-action-display: inline-flex;
  display: inline-flex !important; align-items: center; cursor: pointer; padding: 4px;
}
.dsbd-choice::before { content: ""; position: absolute; inset: 0; z-index: 1; }
.dsbd-choice input {
  margin: 0; width: 16px; height: 16px; cursor: inherit;
  accent-color: var(--dsw-alias-brand-primary, #3674d9);
}
.dsbd-choice:has(input:disabled) { cursor: not-allowed; opacity: .55; }
.dsbd-actions button {
  border-radius: var(--dsw-radius-md, 8px); background: transparent;
  color: inherit; font: inherit; font-size: 13px; line-height: 1.4; white-space: nowrap;
  padding: 7px 14px; cursor: pointer; min-height: 30px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.25));
}
.dsbd-actions button:enabled:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.14));
}
.dsbd-actions button:disabled { cursor: default; opacity: .45; }
.dsbd-actions .dsbd-danger { background: #c53540; color: white; }
.dsbd-actions .dsbd-danger:enabled:hover { background: #ab222f; }
.dsbd-dialog small {
  display: block; font-size: 12px; line-height: 1.5;
  color: var(--dsw-alias-label-secondary, inherit);
}
.dsbd-dialog {
  box-sizing: border-box; font: inherit;
  width: min(440px, 92vw); max-height: 86vh; padding: 22px; margin: auto;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.3)); border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2, Canvas); color: var(--dsw-alias-label-primary, CanvasText);
  box-shadow: 0 16px 52px rgba(0,0,0,.2); font-size: 14px; line-height: 1.5;
}
.dsbd-dialog::backdrop { background: var(--dsw-alias-bg-mask-1, rgba(10,16,28,.38)); }
.dsbd-dialog h2 { color: inherit; font: inherit; font-weight: 600; font-size: 18px; margin: 0; }
.dsbd-dialog p { margin: 10px 0 0; overflow-wrap: anywhere; }
.dsbd-actions { display: flex; align-items: center; flex-wrap: wrap; margin-top: 18px; justify-content: flex-end; gap: 8px; }
.dsbd-list { list-style: none; padding: 0; max-height: 42vh; margin: 14px 0 0; overflow: auto; }
.dsbd-list li { padding: 9px 0; overflow-wrap: anywhere; border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.18)); }
.dsbd-list strong { font-weight: 500; }
.dsbd-error { font-size: 13px; color: var(--dsw-alias-state-error-primary, #d34850); }
.dsbd-progress { margin-top: 14px; display: flex; align-items: center; gap: 10px; }
.dsbd-progress progress { flex: 1; min-width: 0; }
`

    return { inject: ['slots', 'contextMenus', 'sessions', 'uiSession', 'uiSession.sessionStatus', 'remote', 'remote.session'], apply }
  },
})
