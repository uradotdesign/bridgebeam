import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { chromium } from 'playwright'
import { AxeBuilder } from '@axe-core/playwright'

const origin = 'https://bridgebeam.design'
const analytics = 'https://stats.ura.design/js/script.js'
const languages = ['en', 'de']
const pages = languages.flatMap(lang => ['/' + lang + '/', '/' + lang + '/imprint/'])
const errors = ['/404.html', '/en/404.html', '/de/404.html']
const file = path => 'public' + path + (path.endsWith('/') ? 'index.html' : '')
const read = path => readFileSync(file(path), 'utf8')
const locations = path => [...read(path).matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]).sort()

assert.deepEqual(readdirSync('public', { recursive: true })
  .filter(path => path.endsWith('.html')).map(path => '/' + path.replaceAll('\\', '/')).sort(),
  ['/', ...pages, ...errors].map(path => file(path).slice('public'.length)).sort())
assert.ok(read('/robots.txt').includes('Sitemap: ' + origin + '/sitemap.xml'))
assert.deepEqual(locations('/sitemap.xml'), languages.map(l => origin + '/' + l + '/sitemap.xml').sort())
for (const lang of languages) {
  const home = '/' + lang + '/'
  assert.deepEqual(locations(home + 'sitemap.xml'), [origin + home, origin + home + 'imprint/'])
}

// Serve the actual build in memory at its canonical URLs. Never visit external services.
const browser = await chromium.launch()
const failures = []
async function openPage(width, javaScriptEnabled) {
  const context = await browser.newContext({
    viewport: { width, height: 844 }, javaScriptEnabled, reducedMotion: 'reduce',
    colorScheme: width === 320 ? 'dark' : 'light', serviceWorkers: 'block'
  })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.href === analytics) return route.fulfill({ contentType: 'application/javascript', body: '' })
    if (url.href === origin + '/missing/nested/page/') {
      return route.fulfill({ status: 404, path: file('/404.html') })
    }
    if (url.origin !== origin || !existsSync(file(url.pathname))) {
      failures.push(url.href)
      return route.abort()
    }
    return route.fulfill({ path: file(url.pathname) })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror', error => failures.push(error.message))
  return page
}

async function checkMetadata(page, path) {
  const attr = (selector, key = 'content') => page.locator(selector).getAttribute(key)
  const meta = key => attr('meta[property="' + key + '"], meta[name="' + key + '"]')
  assert.equal(await attr('script[src]', 'src'), analytics)
  assert.equal(await attr('script[src]', 'data-domain'), new URL(origin).hostname)
  if (errors.includes(path)) {
    assert.equal(await meta('robots'), 'noindex')
    const home = path.startsWith('/de/') ? '/de/' : '/en/'
    assert.equal(await attr('.recovery .button', 'href'), home)
    assert.equal(await attr('.recovery a:last-child', 'href'), home + '#plans')
    return
  }
  const title = await page.title()
  const description = await meta('description')
  const lang = path.split('/')[1]
  assert.equal(await attr('html', 'lang'), lang)
  assert.equal(await meta('og:locale'), lang === 'en' ? 'en_US' : 'de_DE')
  assert.ok(title.includes('Bridgebeam') && description.length > 40)
  assert.equal(await attr('link[rel=canonical]', 'href'), origin + path)
  for (const lang of [...languages, 'x-default']) {
    const target = path.replace(/^\/(en|de)\//, '/' + (lang === 'x-default' ? 'en' : lang) + '/')
    assert.equal(await attr('link[hreflang="' + lang + '"]', 'href'), origin + target)
  }
  assert.equal(await meta('og:url'), origin + path)
  assert.equal(await meta('twitter:card'), 'summary_large_image')
  assert.equal(await meta('og:image:type'), 'image/png')
  const image = await meta('og:image')
  const dimensions = await page.evaluate(async src => {
    const img = new Image()
    img.src = src
    await img.decode()
    return [img.naturalWidth, img.naturalHeight]
  }, image)
  assert.deepEqual(dimensions, [Number(await meta('og:image:width')), Number(await meta('og:image:height'))])
  for (const prefix of ['og:', 'twitter:']) {
    assert.equal(await meta(prefix + 'title'), title)
    assert.equal(await meta(prefix + 'description'), description)
    assert.equal(await meta(prefix + 'image'), origin + '/img/default.png')
    assert.ok((await meta(prefix + 'image:alt')).includes('Bridgebeam'))
  }
  if (path === '/en/') {
    // Link preview crawlers may read the root without following its redirect.
    const root = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      return ['og:title', 'og:description', 'og:url', 'og:image', 'twitter:image'].map(key =>
        doc.querySelector('meta[property="' + key + '"], meta[name="' + key + '"]')?.content)
    }, read('/'))
    assert.deepEqual(root, [title, description, origin + path, image, image])
  }
}

async function checkImprint(page) {
  const links = await page.locator('main a').evaluateAll(list => list.map(a => a.href))
  assert.deepEqual(links, ['mailto:hello@ura.design', 'https://ura.to/signal', 'mailto:billing@ura.design'])
  const text = await page.locator('main').innerText()
  const source = readFileSync('data/imprint.toml', 'utf8')
  for (const field of ['company', 'register', 'vat', 'iban', 'bic']) {
    const value = source.match(new RegExp('^' + field + ' = "(.+)"', 'm'))[1]
    assert.ok(text.includes(value), field + ' missing from imprint')
  }
}

async function checkPlans(page) {
  assert.equal(await page.locator('.card').count(), 9)
  const links = await page.locator('.card .button').evaluateAll(list => list.map(a => a.href))
  assert.equal(new Set(links).size, 9)
  assert.ok(links.every(link => link.startsWith('https://pay.ura.design/b/')))
  for (const period of ['monthly', 'sixmonths', 'annually']) {
    await page.locator('input[value="' + period + '"]').check()
    assert.equal(await page.locator('.pricing:visible').getAttribute('id'), 'plans-' + period)
    assert.equal(await page.locator('.card:visible').count(), 3)
    await checkWidth(page)
  }
  for (const summary of await page.locator('summary').all()) await summary.click()
  assert.equal(await page.locator('details[open] p:visible').count(), 5)
}

async function checkWidth(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'Horizontal overflow at ' + page.viewportSize().width + 'px on ' + page.url())
}

try {
  for (const width of [320, 390, 1440]) {
    const scripts = width !== 320
    const page = await openPage(width, scripts)
    await page.goto(origin)
    await page.waitForURL(origin + '/en/')
    for (const lang of languages) {
      const home = origin + '/' + lang + '/'
      await page.goto(home + 'imprint/')
      await page.locator('header .brand img').click()
      await page.waitForURL(home)
      assert.equal(await page.locator('.hero h1').count(), 1)
    }
    const missing = await page.goto(origin + '/missing/nested/page/')
    assert.equal(missing.status(), 404)
    await page.locator('.recovery .button').click()
    await page.waitForURL(origin + '/en/')
    for (const path of [...pages, ...errors]) {
      await page.goto(origin + path)
      console.log(width, path)
      await page.evaluate(() => document.fonts.ready)
      await checkWidth(page)
      assert.equal(await page.locator('main h1').count(), 1)
      if (width === 390) {
        await checkMetadata(page, path)
        if (path.endsWith('/imprint/')) await checkImprint(page)
        await page.evaluate(async () => {
          for (const image of document.images) image.loading = 'eager'
          await Promise.all([...document.images].map(image => image.decode()))
        })
        const urls = await page.locator('a').evaluateAll(list => list.map(a => a.href))
        for (const url of urls.map(href => new URL(href))) {
          if (url.origin !== origin) continue
          assert.ok(existsSync(file(url.pathname)), url.href)
          if (url.hash) {
            const count = await page.evaluate(([html, hash]) =>
              new DOMParser().parseFromString(html, 'text/html').querySelectorAll(hash).length,
              [read(url.pathname), url.hash])
            assert.equal(count, 1, url.href)
          }
        }
        const { violations } = await new AxeBuilder({ page }).analyze()
        assert.deepEqual(violations.map(v => [v.id, v.nodes.map(n => n.target)]), [])
      }
      if (path === '/en/' || path === '/de/') await checkPlans(page)
      await page.locator('.theme').click()
      const offsets = await page.locator('#themes input').evaluateAll(inputs => {
        const center = el => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2
        return inputs.map(input => Math.abs(center(input) - center(input.closest('label'))))
      })
      assert.equal(offsets.length, 3)
      assert.ok(offsets.every(offset => offset < 1), 'Theme options are misaligned')
      await page.locator('input[value="dark"]').check()
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#themes').isVisible(), false)
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark')
      if (scripts) {
        await page.reload()
        assert.ok(await page.locator('input[value="dark"]').isChecked())
        await page.locator('.theme').click()
        await page.locator('input[value="system"]').check()
      }
    }
    await page.context().close()
  }
  assert.deepEqual(failures, [])
} finally {
  await browser.close()
}
