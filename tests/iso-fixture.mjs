// Tiny ISO 9660 fixture builder used by the ISO detection tests.
const SECTOR = 2048

function both16(value) {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt16LE(value, 0)
  buffer.writeUInt16BE(value, 2)
  return buffer
}

function both32(value) {
  const buffer = Buffer.alloc(8)
  buffer.writeUInt32LE(value, 0)
  buffer.writeUInt32BE(value, 4)
  return buffer
}

function dirRecord(name, extent, size, flags) {
  const ident = Buffer.isBuffer(name) ? name : Buffer.from(name, 'ascii')
  const pad = ident.length % 2 === 0 ? Buffer.from([0]) : Buffer.alloc(0)
  const recordLength = 33 + ident.length + pad.length
  const record = Buffer.alloc(recordLength)
  record[0] = recordLength
  both32(extent).copy(record, 2)
  both32(size).copy(record, 10)
  record.set([126, 1, 1, 0, 0, 0, 0], 18)
  record[25] = flags
  both16(1).copy(record, 28)
  record[32] = ident.length
  ident.copy(record, 33)
  pad.copy(record, 33 + ident.length)
  return record
}

/**
 * Build a minimal ISO 9660 image. `tree` maps file/directory names to Buffers
 * (files) or nested objects (directories). Labels starting with ELTORITO get
 * an El Torito boot record sector.
 */
export function makeIso(label, tree, options = {}) {
  const boot = label.startsWith('ELTORITO')
  const pvdSec = 16
  const bootSec = boot ? 17 : null
  const termSec = boot ? 18 : 17
  const rootSec = boot ? 19 : 18

  const dirMeta = {}
  const files = []
  let nextSec = rootSec

  function assign(node, path) {
    const meta = { extent: nextSec, parent: null, children: [] }
    nextSec += 1
    dirMeta[path] = meta
    if (path !== '') meta.parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    for (const [name, content] of Object.entries(node)) {
      const childPath = path ? `${path}/${name}` : name
      if (content && typeof content === 'object' && !Buffer.isBuffer(content)) {
        assign(content, childPath)
        meta.children.push({ kind: 'dir', name: name.toUpperCase(), path: childPath, isoName: name.toUpperCase(), extent: dirMeta[childPath].extent, size: SECTOR })
      } else {
        const data = Buffer.isBuffer(content) ? content : Buffer.from(content || '')
        const fileExtent = nextSec
        const sectors = Math.max(1, Math.ceil(data.length / SECTOR))
        nextSec += sectors
        files.push({ data, extent: fileExtent })
        const dot = name.lastIndexOf('.')
        const isoName = dot >= 0
          ? `${name.slice(0, dot).toUpperCase()}.${name.slice(dot + 1).toUpperCase()};1`
          : `${name.toUpperCase()};1`
        meta.children.push({ kind: 'file', name, isoName, extent: fileExtent, size: data.length })
      }
    }
  }

  assign(tree, '')
  for (const meta of Object.values(dirMeta)) {
    let size = 34 + 34
    for (const child of meta.children) {
      const identLength = Buffer.byteLength(child.isoName, 'ascii')
      size += 33 + identLength + (identLength % 2 === 0 ? 1 : 0)
    }
    meta.size = size
  }
  for (const meta of Object.values(dirMeta)) {
    for (const child of meta.children) {
      if (child.kind === 'dir') child.size = dirMeta[child.path].size
    }
  }

  // Breadth-first directory order and ISO 9660 path tables (Windows CDFS
  // needs these to resolve nested directories on the mounted image).
  const order = []
  const queue = ['']
  while (queue.length) {
    const current = queue.shift()
    order.push(current)
    for (const child of dirMeta[current].children) {
      if (child.kind === 'dir') queue.push(child.path)
    }
  }
  const numbers = new Map(order.map((path, i) => [path, i + 1]))

  function pathTable(littleEndian) {
    const chunks = []
    for (const path of order) {
      const ident = path === ''
        ? Buffer.from([0])
        : Buffer.from(path.slice(path.lastIndexOf('/') + 1).toUpperCase(), 'ascii')
      const pad = ident.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0)
      const record = Buffer.alloc(8 + ident.length + pad.length)
      record[0] = ident.length
      record[1] = 0
      const parentNumber = path === '' ? 1 : numbers.get(dirMeta[path].parent)
      if (littleEndian) {
        record.writeUInt32LE(dirMeta[path].extent, 2)
        record.writeUInt16LE(parentNumber, 6)
      } else {
        record.writeUInt32BE(dirMeta[path].extent, 2)
        record.writeUInt16BE(parentNumber, 6)
      }
      ident.copy(record, 8)
      pad.copy(record, 8 + ident.length)
      chunks.push(record)
    }
    return Buffer.concat(chunks)
  }

  const pathTableL = pathTable(true)
  const pathTableM = pathTable(false)
  const pathTableSize = pathTableL.length
  const lExtent = nextSec
  nextSec += Math.max(1, Math.ceil(pathTableL.length / SECTOR))
  const mExtent = nextSec
  nextSec += Math.max(1, Math.ceil(pathTableM.length / SECTOR))

  const totalSectors = nextSec
  const image = Buffer.alloc(totalSectors * SECTOR)

  const pvd = Buffer.alloc(SECTOR)
  pvd[0] = 1
  pvd.write('CD001', 1, 'ascii')
  pvd[6] = 1
  pvd.write('PULSE', 8, 'ascii')
  pvd.write(label, 40, 'ascii')
  both32(totalSectors).copy(pvd, 80)
  both16(1).copy(pvd, 120)
  both16(1).copy(pvd, 124)
  both16(SECTOR).copy(pvd, 128)
  both32(pathTableSize).copy(pvd, 132)
  pvd.writeUInt32LE(lExtent, 140)
  pvd.writeUInt32LE(0, 144)
  pvd.writeUInt32BE(mExtent, 148)
  pvd.writeUInt32BE(0, 152)
  const rootRecord = dirRecord(Buffer.from([0]), dirMeta[''].extent, dirMeta[''].size, 0x02)
  rootRecord.copy(pvd, 156)
  pvd[881] = 1
  pvd.copy(image, pvdSec * SECTOR)
  pathTableL.copy(image, lExtent * SECTOR)
  pathTableM.copy(image, mExtent * SECTOR)

  if (boot) {
    const br = Buffer.alloc(SECTOR)
    br[0] = 0
    br.write('CD001', 1, 'ascii')
    br[6] = 1
    br.write('EL TORITO SPECIFICATION', 7, 'ascii')
    br.writeUInt32LE(20, 71)
    br.copy(image, bootSec * SECTOR)
  }

  const term = Buffer.alloc(SECTOR)
  term[0] = 255
  term.write('CD001', 1, 'ascii')
  term[6] = 1
  term.copy(image, termSec * SECTOR)

  for (const [path, meta] of Object.entries(dirMeta)) {
    const chunk = []
    const selfExtent = meta.extent
    const parentPath = meta.parent
    const parentExtent = parentPath === null ? selfExtent : dirMeta[parentPath].extent
    const parentSize = parentPath === null ? meta.size : dirMeta[parentPath].size
    chunk.push(dirRecord(Buffer.from([0]), selfExtent, meta.size, 0x02))
    chunk.push(dirRecord(Buffer.from([1]), parentExtent, parentSize, 0x02))
    for (const child of meta.children) {
      chunk.push(dirRecord(child.isoName, child.extent, child.size, child.kind === 'dir' ? 0x02 : 0x00))
    }
    const dirBuffer = Buffer.concat(chunk)
    dirBuffer.copy(image, meta.extent * SECTOR)
    if (dirBuffer.length > SECTOR) throw new Error('fixture directory is too large')
    void path
  }
  for (const file of files) file.data.copy(image, file.extent * SECTOR)

  if (options.hybridMbr) {
    image[510] = 0x55
    image[511] = 0xaa
    image[446 + 4] = 0x17
  }
  return image
}
