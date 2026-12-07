import { detectImageMime, isOwnedImagePath } from './imageValidation.ts'

const USER_ID = '123e4567-e89b-12d3-a456-426614174000'

Deno.test('accepts an image path in the authenticated user folder', () => {
  if (!isOwnedImagePath(`${USER_ID}/sample.jpg`, USER_ID)) {
    throw new Error('Expected the owned image path to be accepted')
  }
})

Deno.test('rejects another user folder and path traversal', () => {
  if (isOwnedImagePath('another-user/sample.jpg', USER_ID)) {
    throw new Error('Expected a different user's path to be rejected')
  }
  if (isOwnedImagePath(`${USER_ID}/../other-user/sample.jpg`, USER_ID)) {
    throw new Error('Expected a path traversal attempt to be rejected')
  }
})

Deno.test('rejects unsupported file extensions', () => {
  if (isOwnedImagePath(`${USER_ID}/payload.svg`, USER_ID)) {
    throw new Error('Expected SVG to be rejected')
  }
})

Deno.test('detects JPEG, PNG and WebP signatures', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0x00])
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
  if (detectImageMime(jpeg) !== 'image/jpeg') throw new Error('JPEG signature was not detected')
  if (detectImageMime(png) !== 'image/png') throw new Error('PNG signature was not detected')
  if (detectImageMime(webp) !== 'image/webp') throw new Error('WebP signature was not detected')
})

Deno.test('rejects an unknown image signature', () => {
  if (detectImageMime(new Uint8Array([0x00, 0x01, 0x02])) !== null) {
    throw new Error('Expected an unknown signature to be rejected')
  }
})
