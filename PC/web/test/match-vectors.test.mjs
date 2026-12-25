import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { strictScore, looseScore } = require('../lib/match.js')
const here = dirname(fileURLToPath(import.meta.url))
const vectors = JSON.parse(readFileSync(join(here, '../../../shared/match-vectors.json'), 'utf8'))

test('shared match vectors: strict and loose scores stay aligned', () => {
  for (const v of vectors) {
    const target = { name: v.targetName, artists: v.targetArtist, duration: v.targetDuration }
    const candidate = { name: v.candName, duration: v.candDuration }
    assert.equal(strictScore(target, candidate), v.strict, `${v.name} strict`)
    assert.equal(looseScore(target, candidate), v.loose, `${v.name} loose`)
  }
})
