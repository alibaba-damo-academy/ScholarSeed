import zhComponents from '../../../../common/localization/locales/zh/components.json' with { type: 'json' }
import enComponents from '../../../../common/localization/locales/en/components.json' with { type: 'json' }
import assert from 'node:assert/strict'
import test from 'node:test'

import { createLocalization } from '../../../../common/localization/engine.ts'
import enAccount from '../../../../common/localization/locales/en/account.json' with { type: 'json' }
import zhAccount from '../../../../common/localization/locales/zh/account.json' with { type: 'json' }

import type {
  LatestVersionMeta,
  UpdateInstallConfirmation,
  UpdateSnapshot,
} from '../../../../common/contracts/updates'
import { updateCandidateKey } from '../../../../common/contracts/updates.ts'
import {
  formatInstallerSize,
  hasMoreReleaseNotes,
  isAnnouncementAcknowledged,
  isUpdateCompletionVisible,
  isUpdateEntryVisible,
  releaseNoteLines,
  releaseNotesOf,
  runUpdateAction,
  runLatestUpdateAction,
  UPDATE_NOTES_COLLAPSED_COUNT,
  updateActionOf,
  updateEntryBadgeOf,
  updateFailureOf,
  updateFailureText,
  updateFailureTitle,
  updatePanelStageOf,
  visibleReleaseNotes,
} from '../state.ts'

test('temporarily unavailable prepared update offers a check before restart', () => {
  const snapshot: UpdateSnapshot = {
    phase: 'failed',
    currentVersion: '0.2.0',
    candidate: CANDIDATE,
    errorOrigin: 'preparation',
    errorFallback: 'preparation_probe_unavailable',
  }
  assert.equal(updateActionOf(snapshot), 'check')
  assert.equal(updateActionOf({ ...snapshot, restartPending: true }), 'none')
  for (const errorFallback of [
    'activation_pending',
    'activation_recovery_required',
    'preparation_read_only_volume',
    'preparation_restart_required',
  ] as const)
    assert.equal(updateActionOf({ ...snapshot, errorFallback }), 'none')
})

test('a staged update waiting for the user binds preparation to the displayed digest', async () => {
  const state: UpdateSnapshot = {
    phase: 'awaiting-user',
    currentVersion: '0.2.0',
    candidate: CANDIDATE,
  }
  assert.equal(updateActionOf(state), 'prepare')
  assert.equal(updateActionOf({ ...state, candidate: undefined }), 'check')
  assert.equal(updateActionOf({ ...state, restartPending: true }), 'none')
  assert.equal(isUpdateEntryVisible(state), true)
  assert.equal(updatePanelStageOf(state), 'available')
  assert.equal(updateFailureOf(state), null)
  const original = globalThis.window
  const calls: [string, string][] = []
  Object.assign(globalThis, {
    window: {
      scholarseed: {
        startUpdate: async (id: string, sha512: string) => {
          calls.push([id, sha512])
          return { ok: false, errorFallback: 'activation_candidate_changed' }
        },
      },
    },
  })
  try {
    assert.equal(await runUpdateAction(state), 'candidate-changed')
    assert.deepEqual(calls, [[CANDIDATE.id, CANDIDATE.sha512]])
  } finally {
    Object.assign(globalThis, { window: original })
  }
})

test('release notes select English at render time and fall back to original notes without changing identity', () => {
  const bilingual = {
    ...CANDIDATE,
    release_notes: '中文说明\n第二条',
    release_notes_en: '  English notes\nSecond item  ',
  }
  const frozen = structuredClone(bilingual)
  for (const language of ['en', 'en-US', ' EN_gb ']) {
    assert.equal(releaseNotesOf(bilingual, language), 'English notes\nSecond item')
    for (const english of [undefined, '', ' \n ']) {
      assert.equal(
        releaseNotesOf({ ...bilingual, release_notes_en: english }, language),
        bilingual.release_notes
      )
    }
  }
  for (const language of ['zh', 'zh-CN', 'fr', '']) {
    assert.equal(releaseNotesOf(bilingual, language), bilingual.release_notes)
    assert.equal(releaseNotesOf({ ...bilingual, release_notes: undefined }, language), undefined)
  }
  assert.equal(releaseNotesOf(undefined, 'en'), undefined)
  assert.equal(releaseNotesOf({ ...CANDIDATE, release_notes: undefined }, 'en'), undefined)
  assert.equal(
    releaseNotesOf({ ...bilingual, release_notes: undefined }, 'en'),
    'English notes\nSecond item'
  )
  assert.deepEqual(bilingual, frozen)
  assert.equal(updateCandidateKey(bilingual), updateCandidateKey(frozen))
})

test('installation requires explicit confirmation for the same ready candidate', async () => {
  const calls: string[] = []
  let current: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: CANDIDATE }
  const replacement = { ...CANDIDATE, id: 'replacement', build_number: 'next' }
  let promoteAtInstall = false
  const original = globalThis.window
  Object.assign(globalThis, {
    window: {
      scholarseed: {
        getUpdateState: async () => current,
        installUpdate: async ({ id, sha512, followNativePromotion }: UpdateInstallConfirmation) => {
          assert.equal(id, CANDIDATE.id)
          assert.equal(sha512, CANDIDATE.sha512)
          assert.equal(followNativePromotion, false)
          if (promoteAtInstall) {
            current = { ...current, candidate: replacement }
            return { ok: false }
          }
          calls.push('install')
          return { ok: true }
        },
        startUpdate: async () => {
          calls.push('download')
          return { ok: true }
        },
        checkUpdate: async () => {
          calls.push('check')
          return { ok: true }
        },
      },
    },
  })
  try {
    const key = updateCandidateKey(CANDIDATE)!
    assert.equal(await runUpdateAction(current), 'candidate-changed')
    assert.equal(await runUpdateAction(current, 'outdated-key'), 'candidate-changed')
    assert.deepEqual(calls, [])
    await runUpdateAction(current, key)
    assert.deepEqual(calls, ['install'])
    const previous = current
    promoteAtInstall = true
    assert.equal(await runUpdateAction(previous, key), 'candidate-changed')
    assert.deepEqual(calls, ['install'])
    assert.equal(await runUpdateAction(previous, key), 'candidate-changed')
    assert.deepEqual(calls, ['install'])
    current = { ...previous, phase: 'installing' }
    await runUpdateAction(previous, key)
    assert.deepEqual(calls, ['install'])
    await runUpdateAction({ ...previous, phase: 'available' })
    await runUpdateAction(null)
    assert.deepEqual(calls, ['install', 'download', 'check'])
  } finally {
    Object.assign(globalThis, { window: original })
  }
})

test('only confirmed preflight refusals are handled when an install error repeats', async () => {
  const original = globalThis.window
  let current = snapshot('ready', {
    candidate: CANDIDATE,
    errorOrigin: 'install',
  })
  let retries = 0
  Object.assign(globalThis, {
    window: {
      scholarseed: {
        getUpdateState: async () => current,
        installUpdate: async () => {
          retries++
          return { ok: false, errorFallback: current.errorFallback }
        },
      },
    },
  })
  try {
    const key = updateCandidateKey(CANDIDATE)!
    for (const errorFallback of [
      'update_storage_full',
      'update_import_store_unavailable',
    ] as const) {
      current = { ...current, errorFallback }
      assert.equal(updateActionOf(current), 'install')
      await runUpdateAction(current, key)
    }
    current = { ...current, errorFallback: 'install_failed' }
    await assert.rejects(runUpdateAction(current, key), /Update restart could not start/)
    assert.equal(retries, 3)
  } finally {
    Object.assign(globalThis, { window: original })
  }
})

test('ready retains its install action while explicit newer download binds the observed identity', async () => {
  const calls: string[] = []
  const reported: unknown[] = []
  const callbackError = new Error('Update panel action callback failed')
  const original = globalThis.window
  let current: UpdateSnapshot = {
    phase: 'ready',
    currentVersion: '0.2.0',
    candidate: CANDIDATE,
    latestCandidate: { ...CANDIDATE, id: 'newest', build_number: '202610131800' },
  }
  Object.assign(globalThis, {
    window: {
      reportError: (error: unknown) => reported.push(error),
      scholarseed: {
        getUpdateState: async () => current,
        startUpdate: async (id: string) => {
          calls.push(id)
          return { ok: true }
        },
      },
    },
  })
  try {
    assert.equal(updateActionOf(current), 'install')
    await runLatestUpdateAction(current, () => {
      throw callbackError
    })
    assert.deepEqual(reported, [callbackError])
    assert.deepEqual(calls, ['newest'])
    await runLatestUpdateAction(current)
    assert.deepEqual(calls, ['newest'])
    const previous = current
    current = { ...current, latestCandidate: { ...CANDIDATE, id: 'replacement' } }
    await runLatestUpdateAction(previous)
    assert.deepEqual(calls, ['newest'])
    current = { ...current, phase: 'installing' }
    await runLatestUpdateAction(current)
    assert.deepEqual(calls, ['newest'])
  } finally {
    Object.assign(globalThis, { window: original })
  }
})

test('latest-ready consent follows only completed promotions from the confirmed release', async () => {
  const first: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: CANDIDATE }
  const key = updateCandidateKey(CANDIDATE)!
  const next = { ...CANDIDATE, id: 'promoted', build_number: '202611240900' }
  let current = { ...first, latestCandidate: next }
  const calls: string[] = []
  const original = globalThis.window
  Object.assign(globalThis, {
    window: {
      scholarseed: {
        getUpdateState: async () => current,
        installUpdate: async ({ id, sha512, followNativePromotion }: UpdateInstallConfirmation) => {
          assert.equal(sha512, CANDIDATE.sha512)
          assert.equal(followNativePromotion, true)
          calls.push(id)
          return { ok: true }
        },
      },
    },
  })
  try {
    current = { ...current, readyOrigin: { id: 'earlier', sha512: 'd'.repeat(128) } }
    await runUpdateAction(first, key, true)
    assert.deepEqual(calls, [CANDIDATE.id])
    current = {
      ...current,
      candidate: next,
      readyOrigin: { id: CANDIDATE.id, sha512: CANDIDATE.sha512 },
    }
    await runUpdateAction(first, key, true)
    assert.deepEqual(calls, [CANDIDATE.id, CANDIDATE.id])
    current = { ...current, readyOrigin: undefined }
    assert.equal(await runUpdateAction(first, key, true), 'candidate-changed')
    current = {
      ...current,
      candidate: { ...CANDIDATE, sha512: 'b'.repeat(128) },
      readyOrigin: undefined,
    }
    assert.equal(await runUpdateAction(first, key, true), 'candidate-changed')
    assert.equal(calls.length, 2)
  } finally {
    Object.assign(globalThis, { window: original })
  }
})

test('restart carries the confirmed origin across a second native promotion during IPC', async () => {
  const origin = { id: 'first', sha512: 'b'.repeat(128) }
  const requested: UpdateSnapshot = {
    phase: 'ready',
    currentVersion: '0.2.0',
    candidate: CANDIDATE,
    readyOrigin: origin,
  }
  const key = updateCandidateKey(CANDIDATE)!
  const calls: UpdateInstallConfirmation[] = []
  const original = globalThis.window
  let current = requested
  Object.assign(globalThis, {
    window: {
      scholarseed: {
        getUpdateState: async () => current,
        installUpdate: async (confirmation: UpdateInstallConfirmation) => {
          calls.push(confirmation)
          current = { ...current, candidate: { ...CANDIDATE, id: 'third' } }
          return { ok: true }
        },
      },
    },
  })
  try {
    await runUpdateAction(requested, key, true)
    assert.deepEqual(calls.pop(), { ...origin, followNativePromotion: true })
    current = requested
    await runUpdateAction(requested, key, false)
    assert.deepEqual(calls.pop(), {
      id: CANDIDATE.id,
      sha512: CANDIDATE.sha512,
      followNativePromotion: false,
    })
    current = { ...requested, readyOrigin: { ...origin, sha512: 'c'.repeat(128) } }
    await runUpdateAction(requested, key, true)
    assert.deepEqual(calls.pop(), {
      id: CANDIDATE.id,
      sha512: CANDIDATE.sha512,
      followNativePromotion: true,
    })
    current = { ...requested, candidate: { ...CANDIDATE, sha512: 'd'.repeat(128) } }
    assert.equal(await runUpdateAction(requested, key, true), 'candidate-changed')
    assert.equal(calls.length, 0)
  } finally {
    Object.assign(globalThis, { window: original })
  }
})

// 更新入口有两个表面（工作台活动栏与 0.1 侧栏底部），PRD 第 12 条要求它们是同一个
// 任务的同一个状态。动作判定与入口可见性因此必须是纯函数、只此一份 —— 这两个测试
// 钉的就是「两个表面不会各说一套」这件事。

const CANDIDATE: LatestVersionMeta = {
  id: 'package-1',
  version: '0.2.1',
  build_number: '202608271500',
  product_id: 'scholarseed',
  bundle_id: 'com.scholarseed.desktop',
  arch_type: 'darwin-arm64',
  team_id: 'A1B2C3D4E5',
  channel: 'release',
  file_size: 564_973_100,
  sha512: 'a'.repeat(128),
}

function snapshot(
  phase: UpdateSnapshot['phase'],
  extra: Partial<UpdateSnapshot> = {}
): UpdateSnapshot {
  return { phase, currentVersion: '0.2.0', ...extra }
}

test('update entry distinguishes unread releases, failures and ready packages', () => {
  const available = snapshot('available', { candidate: CANDIDATE })
  assert.equal(updateEntryBadgeOf(available), 'unread')
  assert.equal(updateEntryBadgeOf(available, false), 'none')
  assert.equal(
    updateEntryBadgeOf({
      ...available,
      announcedKey: `${CANDIDATE.version}-${CANDIDATE.build_number}`,
    }),
    'none'
  )
  assert.equal(updateEntryBadgeOf({ ...available, announcedKey: 'older-build' }), 'unread')
  assert.equal(isUpdateEntryVisible(available), true)
  for (const phase of [
    'downloading',
    'verifying',
    'installing',
    'restarting',
    'manual',
    'idle',
    'up-to-date',
    'unsupported',
  ] as const) {
    assert.equal(updateEntryBadgeOf(snapshot(phase, { candidate: CANDIDATE })), 'none', phase)
  }
  assert.equal(updateEntryBadgeOf(null), 'none')
  assert.equal(updateEntryBadgeOf(snapshot('ready'), false), 'ready')
  assert.equal(updateEntryBadgeOf(snapshot('failed'), false), 'warning')
  assert.equal(updateEntryBadgeOf(snapshot('rolled-back'), false), 'warning')
  assert.equal(
    updateEntryBadgeOf(snapshot('ready', { errorFallback: 'install_failed' }), false),
    'warning'
  )
  assert.equal(updateEntryBadgeOf(snapshot('available', { error: 'download failed' })), 'warning')
})

test('the download action is offered exactly where the main process accepts it', () => {
  // 主进程只在 available / failed 且候选包仍是当前那一个时放行下载。
  assert.equal(updateActionOf(snapshot('available', { candidate: CANDIDATE })), 'download')
  assert.equal(updateActionOf(snapshot('failed', { candidate: CANDIDATE })), 'download')
  for (const errorFallback of [
    'install_signature_untrusted',
    'install_verify_unavailable',
  ] as const)
    assert.equal(
      updateActionOf(
        snapshot('failed', {
          candidate: CANDIDATE,
          errorOrigin: 'preparation',
          errorFallback,
        })
      ),
      'check'
    )
  // 检查失败时没有候选包，重试的只能是检查本身。
  assert.equal(updateActionOf(snapshot('failed')), 'check')
  assert.equal(updateActionOf(snapshot('available')), 'check')
})

test('the install action only exists once the package is staged and verified', () => {
  assert.equal(updateActionOf(snapshot('ready', { candidate: CANDIDATE })), 'install')
  // 下载完但还没校验通过时不能安装；已在下载中时也不能再发起一次下载。
  for (const phase of [
    'downloading',
    'verifying',
    'installing',
    'restarting',
    'manual',
    'checking',
    'unsupported',
  ] as const) {
    assert.equal(updateActionOf(snapshot(phase, { candidate: CANDIDATE })), 'none', phase)
  }
})

test('a quiescent phase always offers a fresh check', () => {
  assert.equal(updateActionOf(null), 'check')
  for (const phase of ['idle', 'up-to-date', 'rolled-back'] as const) {
    assert.equal(updateActionOf(snapshot(phase)), 'check', phase)
  }
})

test('the entry stays from discovery until the update is done, and never before', () => {
  // PRD 第 1/2 条：未发现新版本时不展示；发现之后到更新完成前持续保留 —— 包括失败
  // 与回滚，那两种状态恰恰是用户最需要看见的。
  assert.equal(isUpdateEntryVisible(null), false)
  for (const phase of ['idle', 'checking', 'up-to-date', 'unsupported'] as const) {
    assert.equal(isUpdateEntryVisible(snapshot(phase)), false, phase)
  }
  for (const phase of [
    'available',
    'downloading',
    'verifying',
    'ready',
    'installing',
    'restarting',
    'manual',
    'failed',
    'rolled-back',
  ] as const) {
    assert.equal(isUpdateEntryVisible(snapshot(phase, { candidate: CANDIDATE })), true, phase)
  }
})

test('installer sizes are reported the way Finder reports the same file', () => {
  // 十进制 MB：539 MiB 的包在访达里显示 565 MB，用 1024 进制会和用户对不上。
  assert.equal(formatInstallerSize(564_973_100), '565.0 MB')
  assert.equal(formatInstallerSize(1_500_000_000), '1.5 GB')
  assert.equal(formatInstallerSize(999_999), '999999 B')
  assert.equal(formatInstallerSize(1_000_000), '1.0 MB')
  // 取不到大小时返回空串，让界面把「· 大小」整段省掉而不是显示 NaN。
  assert.equal(formatInstallerSize(undefined), '')
  assert.equal(formatInstallerSize(0), '')
  assert.equal(formatInstallerSize(-1), '')
  assert.equal(formatInstallerSize(Number.NaN), '')
})

test('the update popup collapses every main-process phase into its three design states', () => {
  // 设计稿只画了「发现新版本 / 正在下载更新 / 新版本已就绪」三态，映射必须把校验中归
  // 下载、把安装/重启/manual 归就绪，否则弹窗会在这些相位上退回「发现新版本」重发下载。
  assert.equal(updatePanelStageOf(null), 'available')
  for (const phase of ['idle', 'checking', 'up-to-date', 'available', 'unsupported'] as const) {
    assert.equal(updatePanelStageOf(snapshot(phase, { candidate: CANDIDATE })), 'available', phase)
  }
  for (const phase of ['downloading', 'verifying'] as const) {
    assert.equal(
      updatePanelStageOf(snapshot(phase, { candidate: CANDIDATE })),
      'downloading',
      phase
    )
  }
  for (const phase of ['ready', 'installing', 'restarting', 'manual'] as const) {
    assert.equal(updatePanelStageOf(snapshot(phase, { candidate: CANDIDATE })), 'ready', phase)
  }
  for (const phase of ['failed', 'rolled-back'] as const) {
    assert.equal(updatePanelStageOf(snapshot(phase, { candidate: CANDIDATE })), 'failed', phase)
  }
})

test('release notes collapse exactly at the designed threshold', () => {
  const notes = (count: number): string[] =>
    Array.from({ length: count }, (_, index) => `说明 ${index + 1}`)

  // 不超过 3 条：全部直接显示，「查看更多更新内容」根本不出现。
  for (const count of [0, 1, UPDATE_NOTES_COLLAPSED_COUNT]) {
    const lines = notes(count)
    assert.equal(hasMoreReleaseNotes(lines), false, `count=${count}`)
    assert.deepEqual(visibleReleaseNotes(lines, false), lines, `count=${count}`)
  }

  // 超过 3 条：收起时只给前 3 条，展开后给全部（由容器滚动）。
  const many = notes(UPDATE_NOTES_COLLAPSED_COUNT + 4)
  assert.equal(hasMoreReleaseNotes(many), true)
  assert.deepEqual(visibleReleaseNotes(many, false), many.slice(0, UPDATE_NOTES_COLLAPSED_COUNT))
  assert.deepEqual(visibleReleaseNotes(many, true), many)
  // 展开与否都不许改动调用方传进来的那份要点。
  visibleReleaseNotes(many, true)
  assert.equal(many.length, UPDATE_NOTES_COLLAPSED_COUNT + 4)
})

test('release notes are split per line and blank lines are dropped', () => {
  assert.deepEqual(releaseNoteLines(undefined), [])
  assert.deepEqual(releaseNoteLines(''), [])
  assert.deepEqual(releaseNoteLines('  检索式回看\n\n  入库选分类 \n'), [
    '检索式回看',
    '入库选分类',
  ])
})

// ── 失败呈现（bug 86968393）──────────────────────────────────────────────────
// 安装失败时暂存包还在，主进程会把相位留在 `ready`。旧实现只有「版式」一维
// （updatePanelStageOf 纯按相位映射），于是 ready + error 被渲染成一切正常，用户点了
// 「重启客户端」之后既不重启也看不到任何原因。失败必须是独立的**结果**维度。

const ALL_PHASES = [
  'idle',
  'checking',
  'up-to-date',
  'available',
  'downloading',
  'verifying',
  'ready',
  'installing',
  'restarting',
  'manual',
  'failed',
  'rolled-back',
  'unsupported',
] as const

test('any phase carrying an error is presented as a failure, ready included', () => {
  for (const phase of ALL_PHASES) {
    const failure = updateFailureOf(
      snapshot(phase, { error: 'installer refused', errorOrigin: 'install' })
    )
    assert.notEqual(failure, null, phase)
    assert.equal(failure?.message, 'installer refused', phase)
  }
})

test('the layout stage and the failure result are orthogonal dimensions', () => {
  // 用户现场：Windows 安装器验签失败 → 相位回落 ready + error。版式仍是「已就绪」，
  // 但结果必须是失败；两个维度都要如实，界面才不会二选一地骗人。
  const state = snapshot('ready', {
    candidate: CANDIDATE,
    percent: 100,
    error: 'Error: Windows installer signature differs from packaged product policy',
    errorOrigin: 'install',
  })
  assert.equal(updatePanelStageOf(state), 'ready')
  const failure = updateFailureOf(state)
  assert.equal(failure?.origin, 'install')
  assert.equal(failure?.fallback, undefined)
  assert.equal(failure?.rolledBack, false)
  // 重试的仍然是安装这一步，不是重新下载。
  assert.equal(updateActionOf(state), 'install')
})

test('a phase that declares failure still fails without an error message', () => {
  for (const phase of ['failed', 'rolled-back'] as const) {
    assert.notEqual(updateFailureOf(snapshot(phase)), null, phase)
  }
  // 其余相位不带 error 就是没有失败：不能把「检查中」渲染成告警。
  for (const phase of ALL_PHASES) {
    if (phase === 'failed' || phase === 'rolled-back') continue
    assert.equal(updateFailureOf(snapshot(phase)), null, phase)
  }
  assert.equal(updateFailureOf(null), null)
})

test('rollback is reported as its own outcome, not as a plain install failure', () => {
  assert.equal(
    updateFailureOf(
      snapshot('rolled-back', { rollbackVersion: '0.2.0', error: 'health confirmation timeout' })
    )?.rolledBack,
    true
  )
  assert.equal(
    updateFailureOf(
      snapshot('ready', { candidate: CANDIDATE, error: 'nope', errorOrigin: 'install' })
    )?.rolledBack,
    false
  )
})

test('the install fallback marker keeps its origin so the text is not blamed on the download', () => {
  const failure = updateFailureOf(
    snapshot('ready', {
      candidate: CANDIDATE,
      error: 'update failed',
      errorFallback: 'install_failed',
      errorOrigin: 'install',
    })
  )
  assert.equal(failure?.fallback, 'install_failed')
  assert.equal(failure?.origin, 'install')
  // 占位串不能直接给用户看。
  assert.equal(failure?.message, undefined)
})

// 文案映射：把 t 换成回显函数，钉住「哪个来源用哪句」而不是钉住具体字面。
function echo(prefix: string) {
  return ((key: string, options?: { error?: string }) =>
    options?.error ? `${prefix}:${key}:${options.error}` : `${prefix}:${key}`) as never
}

test('storage exhaustion gives actionable wording without changing the diagnostic or retry action', () => {
  const messages = [
    'Error: ENOSPC: no space left on device, write',
    'Error: archive mounted application failed: ditto: /cache/application.zip:/Contents/file: No space left on device\nditto: /cache/application.zip:/Contents/another: No space left on device',
    'No space left on device',
  ]
  for (const message of messages) {
    const state = snapshot('failed', {
      candidate: CANDIDATE,
      error: message,
      errorOrigin: 'preparation',
    })
    const failure = updateFailureOf(state)!
    assert.equal(updateFailureText(failure, echo('c'), echo('a')), 'c:update.insufficientSpace')
    assert.equal(updateFailureTitle(failure, echo('c')), 'c:update.titlePreparationFailed')
    assert.equal(updateActionOf(state), 'download')
    assert.equal(failure.message, message)
    assert.equal(state.error, message)
  }
})

test('space wording does not replace other errors or authoritative security failures', () => {
  for (const message of [
    'EACCES: permission denied',
    'request timed out',
    '/cache/ENOSPC.pdf: permission denied',
    'No space left on device.txt: permission denied',
  ]) {
    const failure = { origin: 'preparation' as const, rolledBack: false, message }
    assert.equal(
      updateFailureText(failure, echo('c'), echo('a')),
      `c:update.preparationFailedSub:${message}`
    )
  }
  const failure = updateFailureOf(
    snapshot('ready', {
      error: 'ENOSPC: no space left on device',
      errorFallback: 'install_signature_untrusted',
      errorOrigin: 'install',
    })
  )!
  assert.equal(
    updateFailureText(failure, echo('c'), echo('a')),
    'c:update.installSignatureUntrusted'
  )
})

test('failure wording follows the action that failed', () => {
  const t = echo('c')
  const account = echo('a')
  const cases: Array<[UpdateSnapshot, string, string]> = [
    [
      snapshot('failed', {
        candidate: CANDIDATE,
        error: 'cache write denied',
        errorOrigin: 'preparation',
      }),
      'c:update.titlePreparationFailed',
      'c:update.preparationFailedSub:cache write denied',
    ],
    [
      snapshot('ready', { error: 'E', errorOrigin: 'install' }),
      'c:update.titleInstallFailed',
      'c:update.installFailedSub:E',
    ],
    [
      snapshot('failed', { candidate: CANDIDATE, error: 'E', errorOrigin: 'download' }),
      'c:update.titleFailed',
      'c:update.failedSub:E',
    ],
    [
      snapshot('failed', { error: 'E', errorOrigin: 'check' }),
      'c:update.checkFailed',
      'c:update.checkFailedSub:E',
    ],
    [
      snapshot('ready', {
        error: 'update failed',
        errorFallback: 'install_failed',
        errorOrigin: 'install',
      }),
      'c:update.titleInstallFailed',
      'a:update.installFailed',
    ],
    // bug 87042987：结构化分类各给一句可操作的本地化说法，且即便快照里残留 error 原文也不透出（走分类文案）。
    [
      snapshot('ready', { errorFallback: 'install_verify_unavailable', errorOrigin: 'install' }),
      'c:update.titleInstallFailed',
      'c:update.installVerifyUnavailable',
    ],
    [
      snapshot('ready', {
        error: 'native verification diagnostic',
        errorFallback: 'install_verification_failed',
        errorOrigin: 'install',
      }),
      'c:update.titleInstallFailed',
      'c:update.installVerificationFailed',
    ],
    [
      snapshot('failed', {
        error: 'native download diagnostic',
        errorFallback: 'download_failed',
        errorOrigin: 'download',
      }),
      'c:update.titleFailed',
      'c:update.downloadFailed',
    ],
    [
      snapshot('ready', {
        error: 'STATUS=乱码',
        errorFallback: 'install_signature_untrusted',
        errorOrigin: 'install',
      }),
      'c:update.titleInstallFailed',
      'c:update.installSignatureUntrusted',
    ],
    [
      snapshot('ready', {
        errorFallback: 'install_notarization_indeterminate',
        errorOrigin: 'install',
      }),
      'c:update.titleInstallFailed',
      'c:update.installNotarizationIndeterminate',
    ],
    [
      snapshot('ready', {
        error: 'private diagnostic',
        errorFallback: 'install_in_use',
        errorOrigin: 'install',
      }),
      'c:update.titleInstallFailed',
      'c:update.installInUse',
    ],
    [
      snapshot('ready', {
        error: 'private diagnostic',
        errorFallback: 'install_occupancy_unknown',
        errorOrigin: 'install',
      }),
      'c:update.titleInstallFailed',
      'c:update.installOccupancyUnknown',
    ],
    [
      snapshot('rolled-back', {
        rollbackVersion: '0.2.0',
        error: 'health confirmation timeout',
        errorOrigin: 'install',
      }),
      'c:update.rolledBack',
      'c:update.installFailedSub:health confirmation timeout',
    ],
  ]
  for (const [state, title, text] of cases) {
    const failure = updateFailureOf(state)
    assert.ok(failure)
    assert.equal(updateFailureTitle(failure, t), title)
    assert.equal(updateFailureText(failure, t, account), text)
  }
})

// ── 弹窗收起确认（bug 86968393 第二条）────────────────────────────────────────
// 确认曾经写在渲染层 localStorage，而窗口 origin 含后端随机端口，localStorage 按 origin
// 分区 → 每次启动都读不回来 → 浮窗反复自动展开。现在判据只认主进程随快照下发的 announcedKey。

test('the announcement acknowledgement comes from the snapshot, not from renderer storage', () => {
  const key = `${CANDIDATE.version}-${CANDIDATE.build_number}`
  assert.equal(isAnnouncementAcknowledged(snapshot('available', { candidate: CANDIDATE })), false)
  assert.equal(
    isAnnouncementAcknowledged(snapshot('available', { candidate: CANDIDATE, announcedKey: key })),
    true
  )
  // 认过的是上一个构建：新构建要重新弹一次。
  assert.equal(
    isAnnouncementAcknowledged(
      snapshot('available', { candidate: CANDIDATE, announcedKey: '0.2.1-202608271400' })
    ),
    false
  )
})

test('without a candidate there is nothing to announce', () => {
  assert.equal(isAnnouncementAcknowledged(null), true)
  assert.equal(isAnnouncementAcknowledged(snapshot('up-to-date')), true)
  assert.equal(isAnnouncementAcknowledged(snapshot('available')), true)
})

test('update preparation and activation failures use current-language resources without changing state', async () => {
  const diagnostics: string[] = []
  const localization = createLocalization(
    'zh',
    {
      zh: { account: zhAccount },
      en: { account: enAccount },
    },
    {
      report: (event) => {
        if (event.kind === 'missing' || event.kind === 'fallback') diagnostics.push(event.kind)
      },
    }
  )
  const cases = [
    ['launcher_maintenance_required', 'launcherMaintenanceRequired', 'preparation'],
    ['preparation_connection_closed', 'preparationConnectionClosed', 'preparation'],
    ['preparation_failed', 'preparationFailed', 'preparation'],
    ['preparation_restart_required', 'preparationRestartRequired', 'preparation'],
    ['preparation_probe_unavailable', 'preparationProbeUnavailable', 'preparation'],
    ['preparation_read_only_volume', 'preparationReadOnlyVolume', 'preparation'],
    ['activation_candidate_changed', 'activationCandidateChanged', 'check'],
    ['activation_unavailable', 'activationUnavailable', 'install'],
    ['preparation_repair_required', 'preparationRepairRequired', 'preparation'],
    ['activation_recovery_required', 'activationRecoveryRequired', 'install'],
    ['preparation_unverified', 'preparationUnverified', 'install'],
    ['activation_authorization_required', 'activationAuthorizationRequired', 'install'],
    ['update_storage_full', 'preflightStorageFull', 'install'],
    ['update_import_store_unavailable', 'preflightImportStoreUnavailable', 'install'],
  ] as const
  for (const [code, key, origin] of cases) {
    const state = snapshot('failed', {
      errorFallback: code,
      errorOrigin: origin,
      error: 'raw diagnostic',
    })
    const before = JSON.stringify(state)
    const failure = updateFailureOf(state)
    assert.ok(failure)
    for (const language of ['zh', 'en', 'zh'] as const) {
      await localization.changeLanguage(language)
      assert.equal(
        updateFailureText(failure, echo('unexpected'), localization.getFixedT(null, 'account')),
        (language === 'zh' ? zhAccount : enAccount).update[key]
      )
      assert.equal(failure.message, undefined)
      assert.equal(JSON.stringify(state), before)
    }
  }
  assert.deepEqual(diagnostics, [])
})

test('unknown native handoff outcome offers no repeat download or install action', () => {
  for (const phase of ['failed', 'ready', 'available'] as const) {
    for (const candidate of [CANDIDATE, undefined]) {
      const state = snapshot(phase, {
        candidate,
        errorFallback: 'activation_recovery_required',
        errorOrigin: 'install',
      })
      assert.equal(updateActionOf(state), 'none')
      assert.equal(updateFailureOf(state)?.fallback, 'activation_recovery_required')
    }
  }
  assert.equal(
    updateActionOf(
      snapshot('failed', {
        candidate: CANDIDATE,
        errorFallback: 'preparation_failed',
        errorOrigin: 'download',
      })
    ),
    'download'
  )
})

test('a pending native installation is visible without a failure, completion or retry action', () => {
  for (const candidate of [CANDIDATE, undefined]) {
    const state = snapshot('failed', {
      candidate,
      errorOrigin: 'preparation',
      errorFallback: 'activation_pending',
      startupVerification: 'verified',
    })
    assert.equal(isUpdateEntryVisible(state), true)
    assert.equal(updateEntryBadgeOf(state), 'none')
    assert.equal(updateFailureOf(state), null)
    assert.equal(updateActionOf(state), 'none')
    assert.equal(isUpdateCompletionVisible(state), false)
  }
})

test('installation occupancy reasons follow language changes and retain staged retry', async () => {
  const localization = createLocalization('zh', {
    zh: { components: zhComponents },
    en: { components: enComponents },
  })
  for (const [code, key] of [
    ['install_in_use', 'installInUse'],
    ['install_occupancy_unknown', 'installOccupancyUnknown'],
  ] as const) {
    const state = snapshot('ready', { errorFallback: code, errorOrigin: 'install' })
    const failure = updateFailureOf(state)!
    for (const language of ['zh', 'en', 'zh'] as const) {
      await localization.changeLanguage(language)
      assert.equal(
        updateFailureText(failure, localization.getFixedT(null, 'components'), echo('unused')),
        (language === 'zh' ? zhComponents : enComponents).update[key]
      )
    }
    assert.equal(state.phase, 'ready')
  }
})
