const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')

const distRoot = process.env.TEST_DIST_ROOT
  ? path.resolve(process.env.TEST_DIST_ROOT)
  : path.resolve(__dirname, '..', '.test-dist')
const origResolve = Module._resolveFilename
const origLoad = Module._load

const mockElectron = {
  app: {
    getPath: () => os.tmpdir()
  }
}

Module._load = function (request, parent, isMain) {
  if (request === 'electron') return mockElectron
  return origLoad.call(this, request, parent, isMain)
}

Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@shared/')) {
    const mapped = path.join(distRoot, 'src', 'shared', request.slice('@shared/'.length))
    return origResolve.call(this, mapped, parent, isMain, options)
  }
  if (request.startsWith('@/')) {
    const mapped = path.join(distRoot, 'src', 'renderer', 'src', request.slice(2))
    return origResolve.call(this, mapped, parent, isMain, options)
  }
  return origResolve.call(this, request, parent, isMain, options)
}
