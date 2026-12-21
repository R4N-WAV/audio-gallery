import { describe, expect, it } from 'vitest'
import { presign, signRequest, uriEncode } from '../../src/web/b2/sigv4.js'

// Examples from the AWS S3 SigV4 documentation (example credentials, not real).
const creds = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' }
const date = new Date('2013-05-24T00:00:00Z')

describe('SigV4', () => {
  it('matches the AWS presigned URL example', () => {
    const url = presign(creds, { host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', expires: 86400, date })
    expect(url).toContain('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
  })
  it('matches the AWS GET object (with Range) header example', () => {
    const h = signRequest(creds, { method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', date,
      headers: { range: 'bytes=0-9' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' })
    expect(h.Authorization).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
  })
  it('encodes keys like S3', () => {
    expect(uriEncode('originals/a b/Ærlig (v2).wav', true)).toBe('originals/a%20b/%C3%86rlig%20%28v2%29.wav')
  })
})
