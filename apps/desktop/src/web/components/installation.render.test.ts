import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

import { chromium, expect, type Page } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { renderServers } from '../../../tests/helpers/render.ts'

const servers = renderServers({ after })

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE_URL = '/components/update.render.fixture.html'
const SCREENSHOT_DIRECTORY = process.env.UPDATE_MESSAGE_SCREENSHOTS

test('the updater fixture returns a failed IPC result for stale install consent', async () => {
  await withFixture(async (page) => {
    const result = await page.evaluate(async () => {
      const { candidate } = await window.scholarseed.getUpdateState()
      return window.scholarseed.installUpdate({
        id: 'superseded-release',
        sha512: candidate!.sha512,
        followNativePromotion: true,
      })
    })
    assert.deepEqual(result, { ok: false, error: 'no staged update to install' })
    await expect(page.getByTestId('update-actions')).toHaveText('')
  })
})

test('installation moves into an independent native modal and releases it on cancellation', async () => {
  await withFixture(async (page) => {
    await page.evaluate(() => {
      const calls: string[] = []
      Reflect.set(window, 'portalCalls', calls)
      window.scholarseed.updatePortal = {
        reserve: async () => {
          calls.push('reserve')
          return { ok: true, sessionId: 'update-regression' }
        },
        paint: async () => {
          calls.push('paint')
          return { ok: true }
        },
        close: async () => {
          calls.push('close')
          return { ok: true }
        },
        subscribeRevoked: () => () => undefined,
      }
    })
    const popupReady = page.waitForEvent('popup', { timeout: 5000 })
    await page.evaluate(() => Reflect.get(window, 'updateFixture').publish({ phase: 'installing' }))
    const popup = await popupReady
    await expect(popup.getByTestId('update-overlay')).toBeVisible()
    await expect.poll(() => popup.evaluate(() => document.body.inert)).toBe(false)
    await expect(page.getByTestId('update-overlay')).toHaveCount(0)
    await page.evaluate(() => Reflect.get(window, 'updateFixture').publish({ phase: 'restarting' }))
    await expect(popup.getByTestId('update-overlay-cancel')).toHaveCount(0)
    await expect(popup.getByTestId('update-overlay')).toBeVisible()
    await page.evaluate(() => Reflect.get(window, 'updateFixture').publish({ phase: 'installing' }))
    await popup.getByTestId('update-overlay-cancel').click()
    await page.evaluate(() => Reflect.get(window, 'updateFixture').publish({ phase: 'ready' }))
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'portalCalls')))
      .toEqual(['reserve', 'paint', 'close'])
  })
})

test('a cancelled pending update reservation cannot open a late native modal', async () => {
  await withFixture(async (page) => {
    await page.evaluate(() => {
      Reflect.set(window, 'portalCalls', [])
      window.scholarseed.updatePortal = {
        reserve: () => new Promise((resolve) => Reflect.set(window, 'finishReservation', resolve)),
        paint: async () => ({ ok: true }),
        close: async (sessionId) => {
          Reflect.get(window, 'portalCalls').push(sessionId)
          return { ok: true }
        },
        subscribeRevoked: () => () => undefined,
      }
      Reflect.get(window, 'updateFixture').publish({ phase: 'downloading', restartPending: true })
    })
    await expect
      .poll(() => page.evaluate(() => typeof Reflect.get(window, 'finishReservation')))
      .toBe('function')
    await page.evaluate(() =>
      Reflect.get(window, 'updateFixture').publish({ restartPending: false })
    )
    await expect(page.getByTestId('update-overlay')).toHaveCount(0)
    await page.evaluate(() =>
      Reflect.get(window, 'finishReservation')({ ok: true, sessionId: 'stale-update' })
    )
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, 'portalCalls')))
      .toEqual(['stale-update'])
    expect(page.context().pages()).toHaveLength(1)
  })
})

test('native update presentation rejection is explicit and does not change the update state', async () => {
  await withFixture(async (page) => {
    await page.evaluate(() => {
      window.scholarseed.updatePortal = {
        reserve: async () => ({ ok: false }),
        paint: async () => ({ ok: false }),
        close: async () => ({ ok: false }),
        subscribeRevoked: () => () => undefined,
      }
      Reflect.get(window, 'updateFixture').publish({ phase: 'installing' })
    })
    await expect(page.getByRole('alert')).toContainText('更新进度可能被遮挡')
    await expect(page.getByTestId('update-overlay-cancel')).toBeEnabled()
    expect(page.context().pages()).toHaveLength(1)
  })
})

test('open update panel and installation overlay react to language and retain Chinese fallback and empty states', async () => {
  await withFixture(async (page) => {
    const chinese = '中文一\n中文二\n中文三\n中文四'
    const english = 'English one\nEnglish two\nEnglish three\nEnglish four'
    const publish = async (
      notes: { release_notes?: string; release_notes_en?: string },
      phase = 'available'
    ) => {
      await page.evaluate(
        ({ notes, phase }) => {
          Reflect.get(window, 'updateFixture').publish({
            phase,
            candidate: {
              id: 'bilingual',
              version: '0.3.0',
              build_number: '202611050900',
              product_id: 'scholarseed',
              bundle_id: 'com.scholarseed.desktop',
              arch_type: 'darwin-arm64',
              channel: 'release',
              file_size: 100,
              sha512: 'a'.repeat(128),
              ...notes,
            },
          })
        },
        { notes, phase }
      )
    }
    const language = async (next: 'zh' | 'en') =>
      page.evaluate(async (next) => {
        await Reflect.get(window, 'updateFixture').language(next)
      }, next)
    await publish({ release_notes: chinese, release_notes_en: english })
    await page.getByTestId('activity-update').click()
    const panel = page.getByTestId('update-panel')
    const list = panel.getByTestId('update-panel-list')
    await expect(list).toContainText('中文一')
    await language('en')
    await expect(list).toContainText('English one')
    await expect(list.locator(':scope > span')).toHaveCount(3)
    await expect(list).not.toContainText('English four')
    await panel.getByRole('button', { name: 'View more release notes', exact: true }).click()
    await expect(list).toContainText('English four')
    await language('zh')
    await expect(list).toContainText('中文四')
    await language('en')
    await publish({ release_notes: chinese, release_notes_en: ' \n ' })
    await expect(list).toContainText('中文一')
    await publish({})
    await expect(list).toHaveText('Improved user experience')
    await publish({ release_notes: chinese, release_notes_en: english }, 'installing')
    const overlay = page.getByTestId('update-overlay')
    await expect(overlay.getByTestId('update-overlay-notes')).toContainText('English four')
    await language('zh')
    await expect(overlay.getByTestId('update-overlay-notes')).toContainText('中文四')
    await language('en')
    await publish({ release_notes: chinese }, 'installing')
    await expect(overlay.getByTestId('update-overlay-notes')).toContainText('中文四')
    await publish({}, 'installing')
    await expect(overlay).toContainText('Improved user experience')
  })
})

async function withFixture(run: (page: Page) => Promise<void>, query = ''): Promise<void> {
  const server = await servers.create({
    configFile: false,
    cacheKey: 'installation',
    root: ROOT_DIR,
    plugins: [react()],
    server: { host: '127.0.0.1', port: 0 },
  })
  try {
    await server.listen()
    const url = server.resolvedUrls?.local[0]
    assert.ok(url)
    const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
    try {
      const page = await browser.newPage()
      await page.goto(new URL(`${FIXTURE_URL}${query}`, url).toString())
      await run(page)
    } finally {
      await browser.close()
    }
  } finally {
    await server.close()
  }
}

test('macOS offers Restart and update only after preparation in both update entry points', async () => {
  for (const [query, actionId, windowsZhLabel, windowsEnLabel] of [
    ['', 'update-panel-action', '重启客户端', 'Restart client'],
    ['?about', 'version-install', '重启完成更新', 'Restart to update'],
  ]) {
    await withFixture(async (page) => {
      await page.evaluate(() => {
        Reflect.set(window.scholarseed, 'platform', 'darwin')
        Reflect.get(window, 'updateFixture').publish({ phase: 'preparing' })
      })
      if (!query) await page.getByTestId('activity-update').click()
      await expect(page.getByRole('button', { name: '重启更新', exact: true })).toHaveCount(0)
      await page.evaluate(() => Reflect.get(window, 'updateFixture').publish({ phase: 'ready' }))
      const action = page.getByTestId(actionId)
      await expect(action).toHaveText('重启更新')
      await expect(action).toBeEnabled()
      await page.evaluate(() => Reflect.get(window, 'updateFixture').language('en'))
      await expect(action).toHaveText('Restart and update')
      await page.evaluate(() => {
        Reflect.set(window.scholarseed, 'platform', 'win32')
        Reflect.get(window, 'updateFixture').publish({ phase: 'ready' })
      })
      await expect(action).toHaveText(windowsEnLabel)
      await page.evaluate(() => Reflect.get(window, 'updateFixture').language('zh'))
      await expect(action).toHaveText(windowsZhLabel)
    }, query)
  }
})

test('the update panel keeps the restart action and reason after two preflight refusals', async () => {
  await withFixture(async (page) => {
    await page.evaluate(() => {
      const fixture = Reflect.get(window, 'updateFixture')
      const errorFallback = 'update_storage_full'
      Reflect.set(window.scholarseed, 'platform', 'darwin')
      fixture.publish({ phase: 'ready' })
      window.scholarseed.installUpdate = async () => {
        fixture.publish({ phase: 'ready', errorOrigin: 'install', errorFallback })
        return { ok: false, errorFallback }
      }
    })
    await page.getByTestId('activity-update').click()
    const action = page.getByTestId('update-panel-action')
    for (const _ of [1, 2]) {
      await expect(action).toHaveText('重启更新')
      await expect(action).toBeEnabled()
      await action.click()
      await page.getByTestId('update-restart-confirm').click()
      await expect(page.getByTestId('update-restart-confirmation')).toHaveCount(0)
      await expect(page.getByTestId('update-panel-error')).toContainText('磁盘空间不足')
    }
    await expect(action).toBeEnabled()
  })
})

test('candidate version includes its build stamp throughout the About update states', async () => {
  await withFixture(async (page) => {
    for (const language of ['zh', 'en']) {
      await page.evaluate(async (language) => {
        await Reflect.get(window, 'updateFixture').language(language)
      }, language)
      for (const phase of ['available', 'downloading', 'ready']) {
        await page.evaluate((phase) => {
          Reflect.get(window, 'updateFixture').publish({
            phase,
            candidate: {
              id: 'version-regression',
              version: '0.3.1',
              build_number: '202611031118',
              product_id: 'scholarseed',
              bundle_id: 'com.scholarseed.desktop',
              arch_type: 'darwin-arm64',
              channel: 'release',
              file_size: 100,
              sha512: 'a'.repeat(128),
            },
          })
        }, phase)
        const version = page.getByTestId(phase === 'available' ? 'version-chip' : 'version-status')
        await expect(version).toContainText('0.3.1-202611031118')
        await expect(page.getByText(/0\.2\.0-202610301118/)).toBeVisible()
        if (phase === 'downloading') {
          await expect(
            page.getByTestId('version-progress').locator('[aria-label]')
          ).toHaveAttribute('aria-label', /0\.3\.1-202611031118/)
        }
      }
    }
  }, '?about')
})

test('candidate version includes its build stamp in update metadata, notes and installation', async () => {
  await withFixture(async (page) => {
    await page.evaluate(() => {
      Reflect.get(window, 'updateFixture').publish({
        candidate: {
          id: 'version-regression',
          version: '0.3.1',
          build_number: '202611031118',
          product_id: 'scholarseed',
          bundle_id: 'com.scholarseed.desktop',
          arch_type: 'darwin-arm64',
          channel: 'release',
          file_size: 100,
          sha512: 'a'.repeat(128),
          version_built_at: '2026-11-03T03:18:00Z',
          release_notes: 'One\nTwo\nThree\nFour',
        },
      })
    })
    await page.getByTestId('activity-update').click()
    for (const language of ['zh', 'en']) {
      await page.evaluate(async (language) => {
        await Reflect.get(window, 'updateFixture').language(language)
      }, language)
      await expect(page.getByTestId('update-panel-version')).toContainText('0.3.1-202611031118')
      await expect(page.getByTestId('update-panel-version').locator('time')).toHaveAttribute(
        'datetime',
        '2026-11-03T03:18:00Z'
      )
    }
    await page.getByTestId('update-panel-more').click()
    await expect(page.getByTestId('update-panel-version')).toContainText('0.3.1-202611031118')
    await page.evaluate(() => Reflect.get(window, 'updateFixture').publish({ phase: 'installing' }))
    await expect(page.getByTestId('update-overlay-version')).toContainText('0.3.1-202611031118')
  })
})

test('storage exhaustion stays concise, localized and retryable in the update panel', async () => {
  await withFixture(async (page) => {
    await page.setViewportSize({ width: 900, height: 600 })
    await page.evaluate(() => {
      Reflect.get(window, 'updateFixture').publish({
        phase: 'failed',
        errorOrigin: 'preparation',
        error:
          'Error: archive mounted application failed: ditto: /cache/application.zip:/Contents/file: No space left on device\nditto: /cache/application.zip:/Contents/another: No space left on device',
      })
    })
    await page.getByTestId('activity-update').click()
    const panel = page.getByTestId('update-panel')
    for (const language of ['zh', 'en']) {
      await page.evaluate(async (language) => {
        await Reflect.get(window, 'updateFixture').language(language)
      }, language)
      const message =
        language === 'zh'
          ? '磁盘可用空间不足，无法继续更新。请释放空间后重试；关闭此提示可返回应用。'
          : 'There is not enough free disk space to continue the update. Free up disk space and try again. You can close this message to return to the app.'
      await expect(panel.getByText(message, { exact: true })).toBeVisible()
      await expect(panel).not.toContainText('/cache/application.zip')
      await expect(panel).not.toContainText('ditto:')
      await expect(
        panel.getByRole('button', {
          name: language === 'zh' ? '重试准备' : 'Retry preparation',
          exact: true,
        })
      ).toBeEnabled()
      await expect(panel).toBeInViewport({ ratio: 1 })
      if (SCREENSHOT_DIRECTORY) {
        await panel.screenshot({
          path: path.join(SCREENSHOT_DIRECTORY, `component-${language}.png`),
        })
      }
    }
    await panel.getByRole('button', { name: 'Retry preparation', exact: true }).click()
    await expect(page.getByTestId('update-actions')).toHaveText('download:render-update')
  })
})

test('both update entry points explain native preparation disk pressure and retry the candidate', async () => {
  for (const [query, messageId, actionId] of [
    ['', 'update-panel-error', 'update-panel-action'],
    ['?about', 'version-status', 'version-download'],
  ]) {
    await withFixture(async (page) => {
      await page.evaluate(() => {
        Reflect.set(window.scholarseed, 'platform', 'darwin')
        window.scholarseed.startUpdate = async (id) => {
          Reflect.set(window, 'retriedCandidate', id)
          return { ok: true }
        }
        Reflect.get(window, 'updateFixture').publish({
          phase: 'failed',
          errorOrigin: 'preparation',
          errorFallback: 'storage_exhausted',
        })
      })
      if (!query) await page.getByTestId('activity-update').click()
      const message = page.getByTestId(messageId)
      await expect(message).toBeVisible()
      await expect(message).toContainText('请释放空间后重试')
      await page.evaluate(() => Reflect.get(window, 'updateFixture').language('en'))
      await expect(message).toContainText('Free up disk space and try again')
      await page.getByTestId(actionId).click()
      await expect
        .poll(() => page.evaluate(() => Reflect.get(window, 'retriedCandidate')))
        .toBe('render-update')
    }, query)
  }
})

test('a conflicting Mac journal offers the official repair installer in About and the update panel', async () => {
  for (const query of ['', '?about']) {
    await withFixture(async (page) => {
      await page.evaluate(() => {
        Reflect.set(window.scholarseed, 'platform', 'darwin')
        Reflect.set(window.scholarseed, 'openExternal', (url: string) =>
          Reflect.set(window, 'repairUrl', url)
        )
        Reflect.get(window, 'updateFixture').publish({
          phase: 'failed',
          errorOrigin: 'preparation',
          errorFallback: 'preparation_repair_required',
        })
      })
      if (!query) await page.getByTestId('activity-update').click()
      const repair = page.getByTestId('update-repair-installer')
      await expect(repair).toHaveAccessibleName('获取修复安装包')
      await page.evaluate(() => Reflect.get(window, 'updateFixture').language('en'))
      await expect(repair).toHaveAccessibleName('Get the repair installer')
      await repair.click()
      assert.equal(
        await page.evaluate(() => Reflect.get(window, 'repairUrl')),
        'https://scholarseed.damo.alibaba.com'
      )
      await expect(page.getByTestId('update-recovery-feedback')).toBeVisible()
    }, query)
  }
})

test('active native installation shows a waiting status without retry or feedback on both surfaces', async () => {
  for (const query of ['', '?about']) {
    await withFixture(async (page) => {
      await page.evaluate(() =>
        Reflect.get(window, 'updateFixture').publish({
          phase: 'failed',
          errorOrigin: 'preparation',
          errorFallback: 'activation_pending',
        })
      )
      if (!query) await page.getByTestId('activity-update').click()
      const status = page.getByTestId(query ? 'version-status' : 'update-panel-hint')
      await expect(status).toContainText('正在等待上一次更新完成')
      await page.evaluate(() => Reflect.get(window, 'updateFixture').language('en'))
      await expect(status).toContainText('Waiting for the previous update to finish')
      if (!query)
        await expect(page.getByTestId('update-panel-title')).toHaveText('Installing the update')
      for (const id of [
        'update-panel-error',
        'update-panel-action',
        'update-panel-retry-hint',
        'update-recovery-feedback',
        'version-install',
        'version-download',
        'version-check',
        'update-overlay',
      ])
        await expect(page.getByTestId(id)).toHaveCount(0)
      await page.evaluate(() =>
        Reflect.get(window, 'updateFixture').publish({
          errorFallback: 'activation_recovery_required',
        })
      )
      await expect(page.getByTestId('update-recovery-feedback')).toBeVisible()
    }, query)
  }
})

test('update installation shows source and staged steps, elapsed time, cancellation and restart in both languages', async () => {
  await withFixture(async (page) => {
    const now = new Date('2026-09-28T03:56:20Z')
    await page.clock.install({ time: now })
    await page.clock.pauseAt(now)
    const publish = async (next: Record<string, unknown>) =>
      page.evaluate((value) => {
        ;(
          window as unknown as {
            updateFixture: { publish: (next: Record<string, unknown>) => void }
          }
        ).updateFixture.publish(value)
      }, next)
    const installation = {
      step: 'gatekeeper',
      startedAt: now.getTime() - 120_000,
      stepStartedAt: now.getTime() - 60_000,
      timeoutMs: 180_000,
      application: 'source',
      cancelling: false,
    }
    await publish({ phase: 'installing', installStage: 'preparing', installation })
    await expect(page.getByTestId('update-overlay-description')).toContainText('应用尚未退出')
    await expect(page.getByTestId('update-overlay-step')).toContainText('macOS 安全检查')
    await page.clock.runFor(1_000)
    await expect(page.getByTestId('update-overlay-elapsed')).toHaveText(
      '本步骤已用 1:01 · 总计已用 2:01'
    )
    await expect(page.getByTestId('update-overlay-limit')).toContainText('3:00')
    await expect(
      page.getByTestId('update-overlay-progress').getByRole('progressbar')
    ).not.toHaveAttribute('aria-valuenow')
    await publish({
      installation: {
        ...installation,
        step: 'signature',
        application: 'staged',
        stepStartedAt: now.getTime() + 1_000,
      },
    })
    await page.clock.runFor(1_000)
    await expect(page.getByTestId('update-overlay-step')).toHaveText(
      '复验已复制的应用：正在校验应用签名…'
    )
    await expect(page.getByTestId('update-overlay-elapsed')).toHaveText(
      '本步骤已用 0:01 · 总计已用 2:02'
    )
    await page.getByTestId('update-overlay-cancel').click()
    await expect(page.getByTestId('update-overlay-cancel')).toBeDisabled()
    await expect(page.getByTestId('update-overlay-description')).toContainText('当前应用不会退出')
    await publish({
      installation: { ...installation, step: 'cleanup', cancelling: true, application: undefined },
    })
    await expect(page.getByTestId('update-overlay-step')).toHaveText('正在卸载安装镜像…')
    await expect(page.getByTestId('update-overlay-cancel')).toHaveCount(0)
    await publish({ phase: 'ready', installation: undefined })
    await expect(page.getByTestId('update-overlay')).toHaveCount(0)
    await publish({ phase: 'downloading', restartPending: true, installStage: undefined })
    await expect(page.getByTestId('update-overlay-description')).toContainText('正在准备最新版本')
    await expect(page.getByTestId('update-overlay-cancel')).toBeEnabled()
    await publish({ restartPending: false })
    await expect(page.getByTestId('update-overlay')).toHaveCount(0)
    await page.evaluate(() =>
      (
        window as unknown as { updateFixture: { language: (language: string) => Promise<unknown> } }
      ).updateFixture.language('en')
    )
    await publish({ phase: 'installing', installation })
    await expect(page.getByTestId('update-overlay-description')).toContainText(
      'The app is still open'
    )
    await expect(page.getByTestId('update-overlay-step')).toContainText('macOS security assessment')
    await expect(page.getByTestId('update-overlay-limit')).toContainText('not the time remaining')
    await page.setViewportSize({ width: 480, height: 600 })
    await expect(page.getByTestId('update-overlay-cancel')).toBeInViewport({ ratio: 1 })
    await publish({
      phase: 'restarting',
      installStage: 'restarting',
      installation: { ...installation, step: 'restarting' },
    })
    await expect(page.getByTestId('update-overlay-description')).toContainText(
      'finish updating in the background'
    )
    await expect(page.getByTestId('update-overlay-cancel')).toHaveCount(0)
  })
})
