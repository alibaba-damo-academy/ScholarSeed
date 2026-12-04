import assert from 'node:assert/strict'
import test from 'node:test'

import { FEEDBACK_LIMITS } from '../common/contracts/feedback.ts'
import { clipboardImageFiles, feedbackImageRoom, mergeFeedbackImages, toScreenshotFile } from './attachments.ts'

function png(name: string, byte: number): File {
  return new File([new Uint8Array([byte]).buffer], name, { type: 'image/png' })
}

test('toScreenshotFile 拷贝字节并产出带时间戳的 png File', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4])
  const file = toScreenshotFile(bytes, 1_700_000_000_000)
  assert.equal(file.name, 'feedback-screenshot-1700000000000.png')
  assert.equal(file.type, 'image/png')
  assert.equal(file.size, 4)
  // 拷贝语义：构造后改源字节，不应污染已生成的 File。
  bytes[0] = 99
  assert.deepEqual(Array.from(new Uint8Array(await file.arrayBuffer())), [1, 2, 3, 4])
})

test('clipboardImageFiles 只提取剪贴板中的图片文件', () => {
  const screenshot = png('clipboard.png', 1)
  const document = new File(['text'], 'notes.txt', { type: 'text/plain' })
  const files = clipboardImageFiles([
    { kind: 'string', type: 'text/plain', getAsFile: () => null },
    { kind: 'file', type: document.type, getAsFile: () => document },
    { kind: 'file', type: screenshot.type, getAsFile: () => screenshot },
    { kind: 'file', type: 'image/png', getAsFile: () => null }
  ])

  assert.deepEqual(files, [screenshot])
  assert.deepEqual(
    clipboardImageFiles([{ kind: 'string', type: 'text/plain', getAsFile: () => null }]),
    []
  )
})

test('clipboardImageFiles preserves multiple image formats and clipboard order', () => {
  const screenshot = png('screenshot.png', 1)
  const photo = new File(['jpeg'], 'photo.jpg', { type: 'image/jpeg' })
  const webImage = new File(['webp'], 'copied.webp', { type: 'image/webp' })
  const items = {
    0: { kind: 'file', type: screenshot.type, getAsFile: () => screenshot },
    1: { kind: 'string', type: 'text/html', getAsFile: () => null },
    2: { kind: 'file', type: photo.type, getAsFile: () => photo },
    3: { kind: 'file', type: webImage.type, getAsFile: () => webImage },
    length: 4
  }
  assert.deepEqual(clipboardImageFiles(items), [screenshot, photo, webImage])
  assert.deepEqual(clipboardImageFiles({ length: 0 }), [])
})

test('feedbackImageRoom 为自动截图保留一个名额', () => {
  assert.equal(feedbackImageRoom(0, false, FEEDBACK_LIMITS.images), 10)
  assert.equal(feedbackImageRoom(0, true, FEEDBACK_LIMITS.images), 9)
  assert.equal(feedbackImageRoom(9, true, FEEDBACK_LIMITS.images), 0)
  assert.equal(feedbackImageRoom(9, false, FEEDBACK_LIMITS.images), 1)
  assert.equal(feedbackImageRoom(10, false, FEEDBACK_LIMITS.images), 0)
})

test('mergeFeedbackImages 有自动截图时排在首位', () => {
  const auto = png('auto.png', 1)
  const manual = png('manual.png', 2)
  assert.deepEqual(mergeFeedbackImages(auto, [manual]).map((f) => f.name), ['auto.png', 'manual.png'])
  assert.deepEqual(mergeFeedbackImages(null, [manual]).map((f) => f.name), ['manual.png'])
  assert.deepEqual(mergeFeedbackImages(null, []).map((f) => f.name), [])
})
