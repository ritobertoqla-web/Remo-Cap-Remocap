import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseContentLengthHeader,
  sanitizeDownloadFileName,
} from './fileDownload';

test('parseContentLengthHeader parses valid positive sizes and rejects invalid headers', () => {
  assert.equal(parseContentLengthHeader('3262749'), 3262749);
  assert.equal(parseContentLengthHeader('0'), 0);
  assert.equal(parseContentLengthHeader('-5'), 0);
  assert.equal(parseContentLengthHeader(null), 0);
  assert.equal(parseContentLengthHeader('abc'), 0);
});

test('sanitizeDownloadFileName strips unsafe path characters and preserves fallback', () => {
  assert.equal(
    sanitizeDownloadFileName('ai-enhanced/clip:1?.mp4'),
    'ai-enhanced_clip_1_.mp4',
  );
  assert.equal(sanitizeDownloadFileName('   ', 'fallback.mp4'), 'fallback.mp4');
});
