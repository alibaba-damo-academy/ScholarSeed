import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readRecord,
  uncertainRecordWriteCode,
  writeJson,
  writeRecord,
  type RecordWriteEvent,
} from './journal.ts'
import * as fs from 'node:fs'
import * as pathModule from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

test('record writers recognize uncertain sync and release errors while terminal errors stay local to recovery', () => {
  for (const code of ['ERR_LEASE_SYNC', 'ERR_LEASE_RELEASE', 'ERR_DOMAIN_RELEASE'])
    assert.equal(uncertainRecordWriteCode({ code }), code)
  for (const error of [{ code: 'ERR_TERMINAL_RELEASE' }, { code: 'ERR_LEASE_BUSY' }, null])
    assert.equal(uncertainRecordWriteCode(error), undefined)
})

test('qualified creation publishes exact bytes and preserves the prior record on refusal', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'qualified-record-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const target = join(root, 'credential.enc')
  const bytes = Buffer.from([0, 255, 1, 128])
  let creations = 0
  const writer = {
    create(name: string, data: Buffer) {
      assert.equal(pathModule.basename(name), name)
      assert.deepEqual(data, bytes)
      creations++
      fs.writeFileSync(join(root, name), data, { flag: 'wx', mode: 0o600 })
    },
  }
  writeRecord(target, bytes, undefined, writer)
  assert.equal(creations, 1)
  assert.deepEqual(readFileSync(target), bytes)
  const denied = Object.assign(new Error('private creation refused'), { code: 'EACCES' })
  assert.throws(
    () =>
      writeRecord(target, Buffer.from('replacement'), undefined, {
        create() {
          throw denied
        },
      }),
    (error) => error === denied
  )
  assert.deepEqual(readFileSync(target), bytes)
  assert.deepEqual(readdirSync(root), ['credential.enc'])
})

test('bounded record reads preserve bytes and reject oversized or non-file inputs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'record-reader-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'record.json')
  const bytes = Buffer.from('{"value":"中文"}\r\n')
  fs.writeFileSync(file, bytes)
  assert.deepEqual(readRecord(file, bytes.length), bytes)
  assert.throws(() => readRecord(file, bytes.length - 1), /oversized/)
  assert.throws(() => readRecord(root, 1024))
  assert.throws(() => readRecord(file, -1), RangeError)
  assert.throws(() => readRecord(file, Infinity), RangeError)
  assert.throws(() => readRecord(file, bytes.length, false, () => assert.fail()), {
    name: 'TypeError',
    message: 'Verified record stamp requires a strict read',
  })
  assert.deepEqual(readFileSync(file), bytes)
  fs.writeFileSync(file, '')
  assert.equal(readRecord(file, 0).length, 0)
})

test('a failed receipt write preserves the last complete record and removes its temporary file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'update-receipt-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'preparation.json')
  writeJson(path, { generation: 1 })
  const cyclic: Record<string, unknown> = {}
  cyclic.self = cyclic
  assert.throws(() => writeJson(path, cyclic))
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { generation: 1 })
  assert.deepEqual(readdirSync(root), ['preparation.json'])
  writeJson(path, { generation: 2 })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { generation: 2 })
})

function controlledJournal(overrides: Record<string, unknown>, platform = process.platform) {
  const exports = {} as Pick<typeof import('./journal.ts'), 'readRecord' | 'writeJson'>
  const source = readFileSync(new URL('./journal.ts', import.meta.url), 'utf8')
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      exports,
      process: { ...process, platform },
      performance,
      Buffer,
      require: (name: string) => {
        if (name === 'node:fs') return { ...fs, ...overrides }
        if (name === 'node:path') return pathModule
        if (name === 'node:crypto') return { randomUUID: () => 'controlled' }
        throw new Error(`unexpected import ${name}`)
      },
    }
  )
  return exports
}

function controlledWriter(overrides: Record<string, unknown>, platform = process.platform) {
  return controlledJournal(overrides, platform).writeJson
}

test('strict reads distinguish initial absence from a disappearing observed leaf', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-observation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'record')
  assert.throws(() => readRecord(path, 16, true), { code: 'ENOENT' })
  for (const boundary of ['open', 'verification']) {
    fs.writeFileSync(path, 'record')
    let stats = 0
    const journal = controlledJournal({
      openSync(...args: Parameters<typeof fs.openSync>) {
        if (boundary === 'open') fs.unlinkSync(path)
        return fs.openSync(...args)
      },
      lstatSync(target: string, options: { bigint: true }) {
        if (++stats === 2 && boundary === 'verification') fs.unlinkSync(path)
        return fs.lstatSync(target, options)
      },
    })
    assert.throws(
      () => journal.readRecord(path, 16, true),
      (error: NodeJS.ErrnoException) => {
        assert.equal(error.code, 'ERR_RECORD_CHANGED')
        assert.equal((error.cause as NodeJS.ErrnoException).code, 'ENOENT')
        return true
      }
    )
  }
})

for (const platform of ['darwin', 'win32'] as const) {
  test(`write diagnostics preserve rename failure and cleanup semantics on ${platform}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'journal-diagnostics-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const filename = join(root, 'record.json')
    fs.writeFileSync(filename, 'old')
    const events: RecordWriteEvent[] = []
    const failure = Object.assign(new Error('private'), { code: 'EPERM', syscall: 'rename' })
    let renames = 0
    const write = controlledWriter(
      {
        renameSync: () => {
          renames += 1
          throw failure
        },
      },
      platform
    )
    assert.throws(
      () => write(filename, { secret: 'private' }, (event) => events.push(event)),
      (error) => error === failure
    )
    assert.equal(renames, 1)
    assert.equal(events.length, 1)
    assert.equal(events[0].operation, 'rename')
    assert.equal(events[0].result, 'failed')
    assert.equal(events[0].published, false)
    assert.equal(events[0].error, failure)
    assert.ok(events[0].elapsedMs >= 0)
    assert.equal(readFileSync(filename, 'utf8'), 'old')
    assert.deepEqual(readdirSync(root), ['record.json'])
    assert.throws(
      () =>
        write(filename, {}, () => {
          throw new Error('logger unavailable')
        }),
      (error) => error === failure
    )
    assert.equal(renames, 2)
    assert.equal(readFileSync(filename, 'utf8'), 'old')
    assert.deepEqual(readdirSync(root), ['record.json'])
  })

  test(`successful write diagnostics do not add filesystem operations on ${platform}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'journal-diagnostics-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const filename = join(root, 'record.json')
    const calls: string[] = []
    const overrides = Object.fromEntries(
      [
        'mkdirSync',
        'openSync',
        'writeFileSync',
        'fsyncSync',
        'closeSync',
        'renameSync',
        'rmSync',
      ].map((name) => [
        name,
        (...args: unknown[]) => {
          calls.push(name)
          return (fs[name as keyof typeof fs] as (...values: unknown[]) => unknown)(...args)
        },
      ])
    )
    const write = controlledWriter(overrides, platform)
    write(filename, { value: 1 })
    const originalCalls = [...calls]
    assert.deepEqual(originalCalls, [
      'mkdirSync',
      'openSync',
      'writeFileSync',
      'fsyncSync',
      'closeSync',
      'renameSync',
      ...(platform === 'win32' ? [] : ['openSync', 'fsyncSync', 'closeSync']),
    ])
    calls.length = 0
    const events: RecordWriteEvent[] = []
    write(filename, { value: 2 }, (event) => events.push(event))
    assert.deepEqual(calls, originalCalls)
    assert.equal(events.length, 1)
    assert.equal(events[0].operation, 'complete')
    assert.equal(events[0].result, 'completed')
    assert.equal(events[0].published, true)
    write(filename, { value: 3 }, () => {
      throw new Error('logger failed')
    })
    assert.equal(JSON.parse(readFileSync(filename, 'utf8')).value, 3)
  })
}

test('diagnostics retain the primary failure when cleanup masks it, without changing the thrown error', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-diagnostics-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const filename = join(root, 'record.json')
  const failure = new Error('rename')
  const cleanup = new Error('cleanup')
  const events: RecordWriteEvent[] = []
  const write = controlledWriter({
    renameSync: () => {
      throw failure
    },
    rmSync: () => {
      throw cleanup
    },
  })
  assert.throws(
    () => write(filename, {}, (event) => events.push(event)),
    (error) => error === cleanup
  )
  assert.deepEqual(
    events.map((event) => event.operation),
    ['rename', 'cleanup-remove']
  )
  assert.equal(events[0].error, failure)
  assert.equal(events[1].error, cleanup)
  assert.ok(fs.existsSync(`${filename}.controlled.tmp`))
})

test('a directory flush failure is distinguished from a failure before publication', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-diagnostics-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const filename = join(root, 'record.json')
  const failure = new Error('flush')
  const events: RecordWriteEvent[] = []
  let flushes = 0
  const write = controlledWriter(
    {
      fsyncSync: (descriptor: number) => {
        if (++flushes === 2) throw failure
        fs.fsyncSync(descriptor)
      },
    },
    'darwin'
  )
  assert.throws(
    () => write(filename, { value: 2 }, (event) => events.push(event)),
    (error) => error === failure
  )
  assert.equal(events[0].operation, 'sync-directory')
  assert.equal(events[0].published, true)
  assert.equal(JSON.parse(readFileSync(filename, 'utf8')).value, 2)
})

test('exclusive temporary creation failure must preserve a pre-existing file', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-collision-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'storage-config.json')
  fs.writeFileSync(path, '{"schemaVersion":1,"dataHome":"/old"}')
  const temporary = `${path}.controlled.tmp`
  fs.writeFileSync(temporary, 'another writer owns this')
  assert.throws(() => controlledWriter({})(path, { dataHome: '/new' }), { code: 'EEXIST' })
  assert.equal(readFileSync(temporary, 'utf8'), 'another writer owns this')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).dataHome, '/old')
})

for (const operation of ['writeFileSync', 'fsyncSync', 'renameSync'] as const) {
  test(`failure in ${operation} preserves the previous pointer and removes only its temporary`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'journal-failure-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const path = join(root, 'storage-config.json')
    const old = '{"schemaVersion":1,"dataHome":"/old"}'
    fs.writeFileSync(path, old)
    const failure = new Error(operation)
    const write = controlledWriter({
      [operation]: () => {
        throw failure
      },
    })
    assert.throws(
      () => write(path, { schemaVersion: 1, dataHome: '/new' }),
      (error) => error === failure
    )
    assert.equal(readFileSync(path, 'utf8'), old)
    assert.deepEqual(readdirSync(root), ['storage-config.json'])
  })
}

test('readers observe the old complete pointer until the replacement is published', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-publication-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'storage-config.json')
  const old = { schemaVersion: 1, dataHome: '/old' }
  const next = { schemaVersion: 1, dataHome: '/new' }
  fs.writeFileSync(path, JSON.stringify(old))
  let observed = false
  const write = controlledWriter({
    renameSync: (source: string, destination: string) => {
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), old)
      assert.deepEqual(JSON.parse(readFileSync(source, 'utf8')), next)
      observed = true
      fs.renameSync(source, destination)
    },
  })
  write(path, next)
  assert.equal(observed, true)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), next)
  assert.deepEqual(readdirSync(root), ['storage-config.json'])
})

test('an uncertain close is not retried and the previous record remains published', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-close-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'state.json')
  fs.writeFileSync(path, '{"generation":1}')
  let closes = 0
  const failure = new Error('close receipt lost')
  const write = controlledWriter({
    closeSync: (descriptor: number) => {
      closes++
      fs.closeSync(descriptor)
      throw failure
    },
  })
  assert.throws(
    () => write(path, { generation: 2 }),
    (error) => error === failure
  )
  assert.equal(closes, 1)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { generation: 1 })
})

test('publication relinquishes ownership of the temporary name', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'journal-transfer-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'state.json')
  const write = controlledWriter({
    renameSync: (source: string, destination: string) => {
      fs.renameSync(source, destination)
      fs.writeFileSync(source, 'next owner')
    },
  })
  write(path, { generation: 2 })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { generation: 2 })
  assert.equal(readFileSync(`${path}.controlled.tmp`, 'utf8'), 'next owner')
})

if (process.platform !== 'win32') {
  test('directory flush failure reports failure after publishing a complete record', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'journal-directory-flush-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    const path = join(root, 'state.json')
    fs.writeFileSync(path, '{"generation":1}')
    const failure = new Error('directory flush failed')
    const write = controlledWriter({
      fsyncSync: (descriptor: number) => {
        if (fs.fstatSync(descriptor).isDirectory()) throw failure
        fs.fsyncSync(descriptor)
      },
    })
    assert.throws(
      () => write(path, { generation: 2 }),
      (error) => error === failure
    )
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { generation: 2 })
    assert.deepEqual(readdirSync(root), ['state.json'])
  })
}
