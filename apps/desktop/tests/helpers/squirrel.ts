// The Windows protocol tests model only the POSIX names observed by the macOS updater.
// Directory observations still use the real test directory and its parent.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { after, mock } from 'node:test'

const PREFIX = '/scholarseed-squirrel-fixture/'
const macPath = (path: string) => PREFIX + path.replaceAll('\\', '/')
const realpathNative = fs.realpathSync.native

if (process.platform === 'win32') {
  const realpath = fs.realpathSync
  const lstat = fs.lstatSync
  const resolveFixturePath =
    (resolve: typeof realpathNative) =>
    (file: fs.PathLike, ...options: unknown[]) => {
      if (typeof file === 'string' && file.startsWith(PREFIX))
        return macPath(resolve(file.slice(PREFIX.length)))
      return Reflect.apply(resolve, fs, [file, ...options])
    }
  const realpathMock = mock.method(fs, 'realpathSync', resolveFixturePath(realpath))
  Object.assign(fs.realpathSync, { native: resolveFixturePath(realpathNative) })
  const lstatMock = mock.method(fs, 'lstatSync', (file: fs.PathLike, ...options: unknown[]) =>
    Reflect.apply(lstat, fs, [
      typeof file === 'string' && file.startsWith(PREFIX) ? file.slice(PREFIX.length) : file,
      ...options,
    ])
  )
  // Windows stat reports uid 0 and Node does not expose getuid on this host.
  const needsUid = !process.getuid
  if (needsUid) Object.defineProperty(process, 'getuid', { configurable: true, value: () => 0 })
  syncBuiltinESMExports()
  after(() => {
    realpathMock.mock.restore()
    lstatMock.mock.restore()
    if (needsUid) Reflect.deleteProperty(process, 'getuid')
    syncBuiltinESMExports()
  })
}

export function preparedFixturePath(directory: string) {
  const path = realpathNative(directory)
  return process.platform === 'win32' ? macPath(path) : path
}
