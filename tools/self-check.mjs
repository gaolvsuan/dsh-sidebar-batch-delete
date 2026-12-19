/**
 * Exercise the plugin with DSH's React, menu triggers, registry, popup and row CSS.
 * Only static modules are read from app.asar. The catalog and deletion RPC are fakes.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const asar = process.env.DSH_ASAR || join(process.env.LOCALAPPDATA, 'Programs/DeepSeek Harness/resources/app.asar')

function assets() {
  const fd = openSync(asar, 'r')
  try {
    function bytes(start, size) {
      const data = Buffer.alloc(size)
      assert.equal(readSync(fd, data, 0, size, start), size)
      return data
    }
    const base = 8 + bytes(4, 4).readUInt32LE()
    const tree = JSON.parse(bytes(16, bytes(12, 4).readUInt32LE()).toString('utf8'))
    function client(name) {
      const path = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-' + name
      const entry = path.split('/').reduce((dir, part) => dir.files[part], tree)
      return bytes(base + Number(entry.offset), entry.size).toString('utf8')
    }
    const workspace = client('workspace/lib/client.js')
    assert.ok(workspace.includes('sidebar.workspaces.session.row.action'))
    const primitives = client('primitives/lib/client.js')
    const css = [
      workspace.match(/"src\/client\/rows\/Rows\.module\.css":\{text:context=>`([^`]+)`/)[1],
      primitives.match(/"src\/client\/Menu\.module\.css":\{text:context=>`([^`]+)`/)[1],
    ].join('\n')
    const hash = css.match(/\.([\w-]+)_sessionRow/)[1]
    const scripts = ['rolldown-runtime', 'react', 'react-dom', 'react-dom-client', 'react-jsx-runtime']
      .map(name => client('react/lib/client.' + name + '.js'))
    scripts.push(primitives, client('context-menu/lib/client.js'))
    return { scripts, css, hash }
  } finally {
    closeSync(fd)
  }
}

const { scripts, css, hash } = assets()
const dir = mkdtempSync(join(tmpdir(), 'dsbd-check-'))
try {
  const module = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const fixture = readFileSync(new URL('./fixture.html', import.meta.url), 'utf8')
  const page = join(dir, 'index.html')
  writeFileSync(page, fixture
    .replaceAll('HOST_', hash + '_')
    .replace('/* css */', () => css)
    .replace('<!-- scripts -->', () => [...scripts, module].map((source, n) => {
      writeFileSync(join(dir, n + '.js'), source, 'utf8')
      return '<script src="' + n + '.js"></script>'
    }).join('\n')), 'utf8')
  const html = execFileSync(edge, [
    '--headless=new', '--disable-gpu', '--disable-background-networking', '--no-first-run',
    '--window-size=940,720', '--virtual-time-budget=9000', '--dump-dom',
    '--user-data-dir=' + join(dir, 'edge'), pathToFileURL(page).href,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, windowsHide: true })
  const report = /<pre id="report">([^<]+)<\/pre>/.exec(html)
  assert.ok(report, 'Edge did not complete the test')
  const result = JSON.parse(decodeURIComponent(report[1]))
  console.log(result)
  assert.equal(result.error, undefined)
  assert.equal(result.complete, true)
} finally {
  if (resolve(dir).startsWith(resolve(tmpdir(), 'dsbd-check-'))) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}
