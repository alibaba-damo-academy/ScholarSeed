const path = require('node:path')

const COMMAND = 'scholarseed-cli'
const DEVELOPMENT_BIN = ['output', 'desktop-backend', 'bin']

function cliExecutablePath(bin, platform = process.platform) {
  return path.join(bin, platform === 'win32' ? `${COMMAND}.exe` : COMMAND)
}

function developmentBin(repo) {
  return path.join(repo, ...DEVELOPMENT_BIN)
}

module.exports = {cliExecutablePath, developmentBin}
