import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { writeBufferSafe } from './cloudRenderer';

describe('writeBufferSafe EPIPE & closed stream resilience', () => {
  it('resolves false gracefully when stream emits EPIPE instead of throwing uncaught error', async () => {
    const brokenStream = new Writable({
      write(_chunk, _enc, callback) {
        const err = new Error('write EPIPE') as NodeJS.ErrnoException;
        err.code = 'EPIPE';
        callback(err);
      },
    });

    const ok = await writeBufferSafe(brokenStream, Buffer.from([1, 2, 3, 4]), () => false);
    assert.equal(ok, false);
  });

  it('resolves false immediately when stream is already destroyed or aborted', async () => {
    const closedStream = new Writable({
      write(_chunk, _enc, callback) {
        callback();
      },
    });
    closedStream.destroy();

    const okDestroyed = await writeBufferSafe(closedStream, Buffer.from([9, 8]), () => false);
    assert.equal(okDestroyed, false);

    const openStream = new Writable({
      write(_chunk, _enc, callback) {
        callback();
      },
    });
    const okAborted = await writeBufferSafe(openStream, Buffer.from([9, 8]), () => true);
    assert.equal(okAborted, false);
  });

  it('handles backpressure drain cleanly and returns true', async () => {
    const slowStream = new Writable({
      highWaterMark: 2,
      write(_chunk, _enc, callback) {
        setTimeout(callback, 10);
      },
    });

    const ok = await writeBufferSafe(slowStream, Buffer.alloc(64, 7), () => false);
    assert.equal(ok, true);
  });
});
