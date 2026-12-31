import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildLmsFileName,
  fallbackLmsName,
  sanitizeLmsTitle
} from '../src/main/lms/names.js'

test('sanitizeLmsTitle replaces unsafe runs with a single hyphen', () => {
  assert.equal(sanitizeLmsTitle('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j')
  assert.equal(sanitizeLmsTitle('  Lesson  one  '), 'Lesson  one')
  assert.equal(sanitizeLmsTitle('Course//Title::Part'), 'Course-Title-Part')
  assert.equal(sanitizeLmsTitle(null), '')
  assert.equal(sanitizeLmsTitle('   '), '')
})

test('fallbackLmsName generates a short course-prefixed identifier', () => {
  assert.match(fallbackLmsName(), /^course-[a-z0-9]{8}$/)
  assert.match(fallbackLmsName('video'), /^video-[a-z0-9]{8}$/)
})

test('buildLmsFileName joins sanitized title and quality with a controlled fallback', () => {
  assert.equal(buildLmsFileName('Lesson 1', '720'), 'Lesson 1_720')
  assert.equal(buildLmsFileName('Part/One: Intro', '360'), 'Part-One- Intro_360')
  assert.equal(buildLmsFileName('', '1080', { fallback: 'course-deadbeef' }), 'course-deadbeef_1080')
  assert.match(buildLmsFileName('', '360'), /^course-[a-z0-9]{8}_360$/)
  assert.match(buildLmsFileName('', '720', { prefix: 'custom:site-1' }), /^custom-site-1-[a-z0-9]{8}_720$/)
  assert.equal(buildLmsFileName('Title', ''), 'Title_video')
})
