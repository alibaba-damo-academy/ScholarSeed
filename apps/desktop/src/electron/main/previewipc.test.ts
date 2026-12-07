import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { PREVIEW_UPDATE_IPC, updateHandoffAction, updateHandoffBlocked } from '../../common/contracts/updates.ts'
import type {
  LatestVersionMeta,
  PreviewUpdatePolicy,
  UpdateCheckResult,
  UpdateSnapshot,
} from '../../common/contracts/updates.ts'
import type { PreviewPolicyChange } from './updater.ts'
import { previewAllows, previewScope, samePreviewArtifact } from './preview.ts'
import { UpdatePreparation } from './preparation.ts'
import { UpdateChecks } from './checks.ts'
import { decideUpdateRecovery } from './recovery.ts'

const source = ts.createSourceFile(
  'index.ts',
  readFileSync(new URL('./index.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
const names = new Set([
  'requirePreviewSender',
  'requirePreviewPolicyChange',
  'resetPreviewCandidates',
  'changePreviewPolicy',
])
const declarations: string[] = []
function visit(node: ts.Node): void {
  if (ts.isFunctionDeclaration(node) && names.has(node.name?.text || ''))
    declarations.push(node.getText(source))
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'ipcMain.handle' &&
    node.arguments[0].getText(source).startsWith('PREVIEW_UPDATE_IPC.')
  )
    declarations.push(node.getText(source))
  ts.forEachChild(node, visit)
}
visit(source)
assert.equal(declarations.length, 9)
const code = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
function candidate(version: string): LatestVersionMeta {
  return {
    id: version,
    version,
    build_number: '202610201000',
    channel: 'preview',
    product_id: 'scholarseed',
    bundle_id: 'com.scholarseed.desktop',
    arch_type: 'darwin-arm64',
    file_size: 1,
    sha512: 'a'.repeat(128),
  }
}
function harness(preview = true) {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const events: string[] = []
  const frame = {},
    sender = {}
  const target = candidate('0.3.0')
  let revision = 0
  let policy: PreviewUpdatePolicy = { scope: 'current-line' }
  let snapshot: UpdateSnapshot = { phase: 'idle', currentVersion: '0.2.0' }
  const preparation = new UpdatePreparation(async ({ candidate }) => {
    events.push(`prepare:${candidate.id}`)
    return true
  })
  const context = {
    PREVIEW_UPDATE_IPC,
    updateHandoffBlocked,
    updateHandoffAction,
    previewScope,
    samePreviewArtifact,
    updatePreparation: preparation,
    ipcMain: {
      handle: (channel: string, handler: Parameters<IpcMain['handle']>[1]) =>
        handlers.set(channel, handler),
    },
    requireDesktopWorkbench: () => {},
    isMainWindowSender: (s: unknown, f: unknown) => s === sender && f === frame,
    previewPolicyChanging: false,
    updateInstallAbort: null as AbortController | null,
    updateInstallationInProgress: false,
    updateRestartRequested: false,
    macMaintenanceUncertain: false,
    windowsPrepared: null,
    latestUpdateCandidate: null,
    lastPreparationDeferral: null,
    nextPreparationRetryAt: 0,
    updater: {
      previewUpdatesEnabled: () => preview,
      macHandoffCommitted: () => false,
      readRetainedMacPreparation: (): { meta: LatestVersionMeta } | null => null,
      updateCandidateEligible: (meta: LatestVersionMeta) =>
        previewAllows(policy, '0.2.0', '202610190900', meta),
      getPreviewUpdatePolicy: () => structuredClone(policy),
      refreshPreviewPolicyRevision: () => revision,
      writePreviewUpdatePolicy: (change: PreviewPolicyChange, _log: unknown, expected?: number) => {
        if (expected !== undefined && revision !== expected)
          throw new Error('Preview selection changed')
        if ('targetId' in change && change.targetId !== target.id) throw new Error('not listed')
        events.push('persist')
        policy = 'scope' in change ? structuredClone(change) : { scope: policy.scope }
        if ('targetId' in change) policy.target = target
        return { policy, revision: ++revision }
      },
      listPreviewUpdateLines: async () => [{ line: '0.3', latest: target }],
      validateListedCandidate: async (selected: LatestVersionMeta, origin: string) => {
        assert.equal(selected, target)
        assert.equal(origin, 'selection')
        events.push('validate')
      },
      discardPreviewPreparation: (
        _log: unknown,
        retained: LatestVersionMeta | undefined,
        expected: number
      ) => {
        if (revision !== expected) return false
        events.push(retained ? 'retain:' + retained.id : 'discard')
        return true
      },
    },
    updateChecks: {
      invalidate: () => {
        events.push('invalidate-check')
      },
    },
    currentUpdateSnapshot: () => snapshot,
    publishUpdateSnapshot: (next: UpdateSnapshot) => {
      snapshot = next
      events.push(`snapshot:${next.phase}`)
      return next
    },
    app: { getVersion: () => '0.2.0' },
    pushLog: () => {},
    redactDiagnosticError: String,
    armBackgroundUpdateCheck: () => {},
    runBackgroundUpdateCheck: () => {
      events.push('check')
    },
  }
  runInNewContext(code, context)
  const call = (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender, senderFrame: frame } as unknown as IpcMainInvokeEvent, ...args)
  return {
    context,
    handlers,
    events,
    call,
    policy: () => policy,
    snapshot: () => snapshot,
    preparation,
    target,
  }
}

function previewPoll(
  h: ReturnType<typeof harness>,
  checkForUpdate: () => Promise<UpdateCheckResult>
) {
  const registration = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => Array.from(statement.declarationList.declarations))
    .find((entry) => entry.name.getText(source) === 'updateChecks')?.initializer
  assert.ok(registration && ts.isNewExpression(registration))
  Object.assign(h.context, {
    UpdateChecks,
    MACOS_PLATFORM: 'darwin',
    WINDOWS_PLATFORM: 'win32',
    process: { platform: 'darwin' },
    completeUpdateLaunch: undefined,
    macShutdownReady: false,
  })
  Object.assign(h.context.updater, { checkForUpdate, isCurrentPreviewResult: () => true })
  const script = ts.transpileModule(registration.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
  return runInNewContext(script, h.context) as UpdateChecks
}

test('a delayed empty preview poll cannot cancel the download started after conflict recovery', async () => {
  const h = harness()
  let finishOld!: (result: UpdateCheckResult) => void
  let starts = 0
  const fresh = { has_update: true, latest: h.target, previewRevision: 0 }
  const checks = previewPoll(h, async () =>
    ++starts === 1
      ? new Promise((resolve) => {
          finishOld = resolve
        })
      : fresh
  )
  const old = checks.run()
  await Promise.resolve()
  checks.invalidate()
  assert.equal((await checks.run()).latest, h.target)
  let finishDownload!: () => void
  const worker = new UpdatePreparation(async ({ signal }) => {
    await new Promise<void>((resolve) => {
      finishDownload = resolve
      signal.addEventListener('abort', () => resolve(), { once: true })
    })
    return !signal.aborted
  })
  h.context.updatePreparation = worker
  h.context.publishUpdateSnapshot({
    phase: 'downloading',
    candidate: h.target,
    currentVersion: '0.2.0',
  })
  worker.request(h.target)
  finishOld({ has_update: false, latest: null, previewRevision: 0 })
  assert.equal(checks.isCurrent(await old), false)
  assert.equal(worker.running, true)
  assert.equal(worker.candidate, h.target)
  assert.equal(h.snapshot().phase, 'downloading')
  assert.equal(h.events.includes('discard'), false)
  finishDownload()
  await worker.settled()
})

for (const boundary of ['reset', 'close'] as const) {
  test(`invalidating a preview poll during ${boundary} preserves the replacement candidate and cache`, async () => {
    const h = harness()
    let release!: () => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const wait = () =>
      new Promise<void>((resolve) => {
        release = resolve
        entered()
      })
    if (boundary === 'reset') h.preparation.reset = wait
    else Object.assign(h.context, { windowsPrepared: { update: { close: wait } } })
    const checks = previewPoll(h, async () => ({
      has_update: false,
      latest: null,
      previewRevision: 0,
    }))
    const old = checks.run()
    await started
    checks.invalidate()
    h.context.publishUpdateSnapshot({
      phase: 'available',
      candidate: h.target,
      currentVersion: '0.2.0',
    })
    release()
    assert.equal(checks.isCurrent(await old), false)
    assert.equal(h.snapshot().candidate, h.target)
    assert.equal(h.events.includes('discard'), false)
  })
}

for (const replaced of [false, true]) {
  test(`a peer policy write during reset releases only the original Windows receipt, replaced=${replaced}`, async () => {
    const h = harness()
    const ready = { phase: 'ready' as const, currentVersion: '0.2.0', candidate: h.target }
    const original = {
      candidate: h.target,
      update: {
        close: async () => {
          h.events.push('close-original')
        },
      },
    }
    const replacement = {
      candidate: candidate('0.4.0'),
      update: { close: () => assert.fail('closed the new receipt') },
    }
    Object.assign(h.context, { windowsPrepared: original })
    h.context.publishUpdateSnapshot(ready)
    h.preparation.reset = async () => {
      h.context.updater.writePreviewUpdatePolicy({ scope: 'current-version' }, () => {})
      if (replaced) {
        Object.assign(h.context, { windowsPrepared: replacement })
        h.context.publishUpdateSnapshot({ ...ready, candidate: replacement.candidate })
      }
    }
    await runInNewContext('resetPreviewCandidates(0)', h.context)
    assert.ok(h.events.includes('close-original'))
    assert.equal(h.events.includes('discard'), false)
    assert.equal(h.context.windowsPrepared, replaced ? replacement : null)
    assert.equal(h.snapshot().phase, replaced ? 'ready' : 'idle')
    assert.equal(h.snapshot().candidate, replaced ? replacement.candidate : undefined)
  })
}

test('a preview scope change during receipt closure prevents an otherwise current poll from publishing idle', async () => {
  const h = harness()
  const snapshot = h.context.publishUpdateSnapshot({
    phase: 'available',
    candidate: h.target,
    currentVersion: '0.2.0',
  })
  let close!: () => void
  let enter!: () => void
  const closing = new Promise<void>((resolve) => {
    enter = resolve
  })
  Object.assign(h.context, {
    windowsPrepared: {
      update: {
        close: () =>
          new Promise<void>((resolve) => {
            close = resolve
            enter()
          }),
      },
    },
  })
  const checks = previewPoll(h, async () => ({
    has_update: false,
    latest: null,
    previewRevision: 0,
  }))
  const poll = checks.run()
  await closing
  h.context.updater.writePreviewUpdatePolicy({ scope: 'current-version' }, () => {})
  close()
  assert.equal(checks.isCurrent(await poll), true)
  assert.equal(h.snapshot(), snapshot)
  assert.equal(h.events.includes('discard'), false)
})

for (const boundary of ['native recovery', 'handoff observation'] as const) {
  test(`a poll invalidated during ${boundary} leaves the blocked handoff for the next check`, async () => {
    const h = harness()
    const blocked = h.context.publishUpdateSnapshot({
      phase: 'failed',
      currentVersion: '0.2.0',
      errorOrigin: 'preparation',
      errorFallback: 'activation_pending',
    })
    let resume!: () => void
    let enter!: () => void
    const started = new Promise<void>((resolve) => {
      enter = resolve
    })
    const wait = () =>
      new Promise<void>((resolve) => {
        resume = resolve
        enter()
      })
    let inspections = 0
    Object.assign(h.context, {
      decideUpdateRecovery,
    })
    Object.assign(h.context.updater, {
      macPreparationRecoveryPending: () => boundary === 'native recovery',
      recoverMacPreparation: wait,
      inspectMacPreparationHandoff: async () => {
        inspections++
        if (boundary === 'handoff observation') await wait()
        return { publish: () => assert.fail('observation committed a handoff') }
      },
    })
    const checks = previewPoll(h, async () => ({ has_update: false, latest: null }))
    const old = checks.run()
    await started
    checks.invalidate()
    resume()
    assert.equal(checks.isCurrent(await old), false)
    assert.equal(inspections, boundary === 'native recovery' ? 0 : 1)
    assert.equal(h.snapshot(), blocked)
  })
}

test('preview IPC scope change clears a higher candidate and allows lower in-line repair', async () => {
  const h = harness()
  h.preparation.request(h.target)
  await h.preparation.settled()
  const result = await h.call(PREVIEW_UPDATE_IPC.scope, 'current-version')
  assert.equal(result.scope, 'current-version')
  assert.equal(h.preparation.candidate, null)
  assert.equal(h.snapshot().candidate, undefined)
  assert.ok(h.events.indexOf('persist') < h.events.indexOf('discard'))
  assert.equal(h.preparation.request(candidate('0.2.1')), true)
  await h.preparation.settled()
})

test('select starts only the chosen target; cancel drains it and preserves scope', async () => {
  const h = harness()
  await h.call(PREVIEW_UPDATE_IPC.scope, 'current-version')
  const selected = await h.call(PREVIEW_UPDATE_IPC.select, h.target.id)
  assert.equal(selected.target.id, h.target.id)
  await h.preparation.settled()
  assert.ok(h.events.includes(`prepare:${h.target.id}`))
  const cancelled = await h.call(PREVIEW_UPDATE_IPC.cancel)
  assert.deepEqual(JSON.parse(JSON.stringify(cancelled)), { scope: 'current-version' })
  assert.equal(h.preparation.candidate, null)
})

test('unlisted IDs, release invocations, subframes and handoff reject without mutation', async () => {
  const h = harness()
  await assert.rejects(h.call(PREVIEW_UPDATE_IPC.select, 'arbitrary'), /not listed/)
  const invalid = { sender: {}, senderFrame: {} } as unknown as IpcMainInvokeEvent
  await assert.rejects(
    h.handlers.get(PREVIEW_UPDATE_IPC.scope)!(invalid, 'current-version'),
    /sender/
  )
  assert.throws(() => h.handlers.get(PREVIEW_UPDATE_IPC.get)!(invalid), /sender/)
  h.context.updateInstallAbort = new AbortController()
  await assert.rejects(h.call(PREVIEW_UPDATE_IPC.cancel), /busy/)
  assert.equal(h.events.length, 0)
  const release = harness(false)
  await assert.rejects(release.call(PREVIEW_UPDATE_IPC.scope, 'current-version'), /unavailable/)
  assert.equal(release.events.length, 0)
})

test('a withdrawn downloaded owner allows an explicit preview change and keeps its archive', async () => {
  const h = harness()
  await h.call(PREVIEW_UPDATE_IPC.select, h.target.id)
  await h.preparation.settled()
  const updater = h.context.updater
  updater.macHandoffCommitted = () => true
  await assert.rejects(h.call(PREVIEW_UPDATE_IPC.cancel), /busy/)
  updater.readRetainedMacPreparation = () => ({ meta: h.target })
  await assert.rejects(h.call(PREVIEW_UPDATE_IPC.cancel), /busy/)
  const eligible = updater.updateCandidateEligible
  updater.updateCandidateEligible = () => false
  assert.equal((await h.call(PREVIEW_UPDATE_IPC.lines)).length, 1)
  h.events.length = 0
  await h.call(PREVIEW_UPDATE_IPC.cancel)
  assert.equal(h.policy().target, undefined)
  assert.ok(h.events.includes('retain:' + h.target.id))
  assert.equal(h.events.includes('discard'), false)
  assert.equal(h.snapshot().phase, 'idle')
  // The withdrawal is lifted after cancellation. The old owner is still outside the current line.
  updater.updateCandidateEligible = eligible
  assert.equal(eligible(h.target), false)
  await h.call(PREVIEW_UPDATE_IPC.select, h.target.id)
  assert.equal(h.policy().target?.id, h.target.id)
})

test('server withdrawal after selection consumes the target and leaves no prepared permission', async () => {
  const h = harness()
  h.context.updater.validateListedCandidate = async () => {
    throw new Error('withdrawn')
  }
  await assert.rejects(h.call(PREVIEW_UPDATE_IPC.select, h.target.id), /withdrawn/)
  assert.equal(h.policy().target, undefined)
  assert.equal(h.preparation.candidate, null)
  assert.equal(h.snapshot().candidate, undefined)
  assert.equal(h.context.previewPolicyChanging, false)
})

test('a late manual-selection failure preserves the replacement policy', async () => {
  const h = harness()
  const diagnostics: string[] = []
  Object.assign(h.context, { pushLog: (line: string) => diagnostics.push(line) })
  let refuse!: (error: Error) => void
  let validating!: () => void
  const started = new Promise<void>((resolve) => {
    validating = resolve
  })
  h.context.updater.validateListedCandidate = async () => {
    validating()
    await new Promise<void>((_, reject) => {
      refuse = reject
    })
  }
  const selecting = h.call(PREVIEW_UPDATE_IPC.select, h.target.id)
  await started
  h.context.updater.writePreviewUpdatePolicy({ scope: 'current-version' }, undefined)
  const withdrawal = new Error('withdrawn')
  refuse(withdrawal)
  await assert.rejects(selecting, (error) => error === withdrawal)
  assert.deepEqual(h.policy(), { scope: 'current-version' })
  assert.equal(h.preparation.candidate, null)
  assert.match(diagnostics.join(''), /rollback failed.*selection changed/i)
})
