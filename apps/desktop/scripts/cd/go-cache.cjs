const path = require('node:path')
const cache = require('./cache.cjs')
const state = require('../shared/build-state.cjs')

const MODULE_CACHE_ENV = 'GOMODCACHE'
const MODULE_CACHE_KIND = 'go-modules'

function goObjects(environment, archiveSha256) {
  return state.ensurePrivateDirectory(path.join(cache.root(environment), 'go', archiveSha256))
}

function goModules(environment, inputs) {
  const configured = environment[MODULE_CACHE_ENV]
  if (configured && !path.isAbsolute(configured)) throw new Error('GOMODCACHE must be an absolute path')
  return state.ensurePrivateDirectory(configured || path.join(cache.root(environment), MODULE_CACHE_KIND, cache.key(inputs)))
}

module.exports = { goObjects, goModules }
