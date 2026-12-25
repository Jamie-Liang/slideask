/** DSH Desktop's published caption/top-chrome offset, isolated from the OS. */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const inset = require(path.join(__dirname, '..', 'src', 'desktop-inset.cjs'))

function root({ windows = true, fullscreen = false, platform = 'win32', inline = '', computed = null } = {}) {
  const attrs = new Map()
  if (windows) attrs.set('data-windows-titlebar', '')
  if (fullscreen) attrs.set('data-fullscreen', '')
  if (platform !== null) attrs.set('data-platform', platform)
  return {
    hasAttribute(name) { return attrs.has(name) },
    getAttribute(name) { return attrs.get(name) ?? null },
    style: { getPropertyValue(name) { return name === '--dsh-windows-titlebar-height' && inline !== '' ? inline : '' } },
    computed,
  }
}
function doc(element, computedValues = {}) {
  return {
    documentElement: element,
    defaultView: { getComputedStyle() { return { getPropertyValue(name) { return computedValues[name] ?? '' } } } },
  }
}

test('Desktop Windows reserves its published caption strip; maximize starts at that inset, not at the page top', () => {
  assert.equal(inset.desktopTopInset(doc(root({ inline: '40px' }))), 40)
  assert.equal(inset.WINDOWS_CAPTION_TOKEN, '--dsh-windows-titlebar-height')
  assert.equal(inset.FRAME_CLEARANCE_TOKEN, '--dsh-frame-top-clearance')
  // DSH can resolve the root token into its frame clearance. Prefer that
  // computed value so caption changes are observed without a hardcoded 40px.
  assert.equal(inset.desktopTopInset(doc(root({ inline: '42px' }), { '--dsh-frame-top-clearance': '48px' })), 48)
  assert.equal(inset.desktopTopInset(doc(root({ inline: '52px' }), { '--dsh-frame-top-clearance': '52px' })), 52)
  // If the root marks itself as a Windows Desktop and a stylesheet supplies
  // the caption variable, the root's computed value is sufficient.
  assert.equal(inset.desktopTopInset(doc(root({ inline: '58px' }))), 58)
  // Both documented variables absent despite Windows marker: use DSH's
  // caption height published by that Desktop, never top=0.
  assert.equal(inset.desktopTopInset(doc(root({ inline: '' }))), 40)
})

test('macOS Desktop uses the published frame clearance; browser-style pages reserve nothing', () => {
  assert.equal(inset.desktopTopInset(doc(root({ windows: false, platform: 'darwin', inline: '40px' }))), 48)
  assert.equal(inset.desktopTopInset(doc(root({ windows: false, platform: 'darwin' }), { '--dsh-frame-top-clearance': '48px' })), 48)
  assert.equal(inset.desktopTopInset(doc(root({ windows: false, platform: 'darwin' }), { '--dsh-frame-top-clearance': '51.5px' })), 51.5)
  assert.equal(inset.desktopTopInset(doc(root({ windows: false, platform: null }))), 0)
  assert.equal(inset.desktopTopInset(doc(root({ windows: false, platform: 'linux' }))), 0)
  assert.equal(inset.desktopTopInset({ documentElement: null }), 0, 'unmounted document')
  assert.equal(inset.desktopTopInset(null), 0)
  assert.equal(inset.desktopTopInset({}), 0)
})

test('fullscreen removes Desktop chrome, so maximize may fill the whole viewport again', () => {
  assert.equal(inset.desktopTopInset(doc(root({ inline: '40px', fullscreen: true }), { '--dsh-frame-top-clearance': '40px' })), 0)
  assert.equal(inset.desktopTopInset(doc(root({ windows: false, platform: 'darwin', fullscreen: true }), { '--dsh-frame-top-clearance': '48px' })), 0)
})

test('malformed or unavailable computed styles fall back safely without negative/oversized top or private DOM queries', () => {
  assert.equal(inset.desktopTopInset(doc(root({ inline: '-10px' }))), 40)
  assert.equal(inset.desktopTopInset(doc(root({ inline: 'auto' }))), 40)
  assert.equal(inset.desktopTopInset(doc(root({ inline: 'NaNpx' }))), 40)
  const broken = root({ inline: '46px' })
  const page = { documentElement: broken, get defaultView() { throw new Error('denied') } }
  assert.equal(inset.desktopTopInset(page), 46)
  assert.equal(inset.desktopTopInset({ documentElement: { ...broken, hasAttribute() { throw new Error('denied') } } }), 0)
  // Only the document root's own published attributes and tokens are read.
  let touched = []
  const allowed = root({ inline: '40px' })
  const rootProxy = new Proxy(allowed, {
    get(target, prop) {
      touched.push(String(prop))
      if (prop === 'querySelector' || prop === 'closest' || prop === 'children') throw new Error('native DOM query forbidden')
      return target[prop]
    },
  })
  assert.equal(inset.desktopTopInset(doc(rootProxy, { '--dsh-frame-top-clearance': '40px' })), 40)
  assert.ok(touched.length > 0)
  assert.ok(touched.every(key => ['hasAttribute', 'getAttribute', 'style', 'getPropertyValue'].includes(key)))
})

test('live published marker and viewport changes update the inset; unsubscribe removes listeners and disconnects the root observer', () => {
  let inline = '0px'
  const attrs = new Map([['data-windows-titlebar', ''], ['data-platform', 'win32']])
  const listeners = new Map()
  const listenersOf = name => { if (!listeners.has(name)) listeners.set(name, new Set()); return listeners.get(name) }
  const root = {
    hasAttribute: name => attrs.has(name), getAttribute: name => attrs.get(name) ?? null,
    style: { getPropertyValue: name => name === inset.WINDOWS_CAPTION_TOKEN ? inline : '' },
  }
  const observers = []
  class Observer {
    constructor(callback) { this.callback = callback; this.connected = true; this.calls = []; observers.push(this) }
    observe(target, options) { this.target = target; this.options = options }
    disconnect() { this.connected = false }
    mutate() { if (this.connected) this.callback([]) }
  }
  const doc = {
    documentElement: root,
    defaultView: {
      getComputedStyle: () => ({ getPropertyValue: name => name === inset.FRAME_CLEARANCE_TOKEN ? inline : '' }),
      addEventListener(name, callback) { listenersOf(name).add(callback) },
      removeEventListener(name, callback) { listenersOf(name).delete(callback) },
      MutationObserver: Observer,
    },
    addEventListener(name, callback) { listenersOf(name).add(callback) },
    removeEventListener(name, callback) { listenersOf(name).delete(callback) },
  }
  const updates = []
  const unsubscribe = inset.followDesktopTopInset(doc, value => updates.push(value))
  assert.deepEqual(updates, [0], 'preload flushes with its initial style; the frame clearance deliberately remains zero until published')
  assert.equal(observers.length, 1)
  assert.equal(observers[0].target, root)
  assert.equal(observers[0].options.attributes, true)
  assert.deepEqual(observers[0].options.attributeFilter, ['data-platform', 'data-windows-titlebar', 'data-fullscreen', 'style'])
  assert.equal(listenersOf('resize').size, 1)
  assert.equal(listenersOf('fullscreenchange').size, 1)
  inline = '40px'
  observers[0].mutate()
  assert.deepEqual(updates, [0, 40], 'the caption bar becoming taller updates the inset without remount')
  attrs.set('data-fullscreen', '')
  for (const callback of [...listenersOf('fullscreenchange')]) callback()
  assert.deepEqual(updates, [0, 40, 0], 'fullscreen releases top space')
  attrs.delete('data-fullscreen')
  for (const callback of [...listenersOf('resize')]) callback()
  assert.deepEqual(updates, [0, 40, 0, 40], 'viewport resize rechecks the inset')
  unsubscribe()
  assert.equal(observers[0].connected, false)
  assert.equal(listenersOf('resize').size, 0)
  assert.equal(listenersOf('fullscreenchange').size, 0)
  inline = '52px'
  observers[0].mutate()
  for (const callback of [...listenersOf('resize')]) callback()
  assert.deepEqual(updates, [0, 40, 0, 40], 'no further updates after unsubscribe')
  assert.equal(inset.followDesktopTopInset(null, () => { throw new Error('must not run') })(), undefined)
})
