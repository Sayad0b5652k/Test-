import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AutoProduceStreamEvent } from '../types/studio.js';
import { consumeNdjsonChunk, flushNdjsonRemainder } from './autoProduceClient.js';

describe('autoProduceClient NDJSON parser', () => {
  it('parses split chunks cleanly across newline boundaries without dropping events', () => {
    const events: AutoProduceStreamEvent[] = [];
    const part1 = '{"type":"status","stage":"research","message":"Searching","percent":12}\n{"type":"research_comp';
    const part2 = 'lete","sources":[{"title":"ECI","source":"eci.gov.in"}],"summaryPreview":"Verified"}\n{"type":"status","stage":"done","message":"Done","percent":100}';

    let rem = consumeNdjsonChunk('', part1, (ev) => events.push(ev));
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'status');

    rem = consumeNdjsonChunk(rem, part2, (ev) => events.push(ev));
    assert.equal(events.length, 2);
    assert.equal(events[1].type, 'research_complete');

    flushNdjsonRemainder(rem, (ev) => events.push(ev));
    assert.equal(events.length, 3);
    assert.equal(events[2].type, 'status');
    assert.equal(events[2].percent, 100);
  });

  it('ignores malformed lines while still yielding valid subsequent lines', () => {
    const events: AutoProduceStreamEvent[] = [];
    const chunk =
      'not-valid-json\n{"type":"status","stage":"outline","message":"Planning","percent":25}\n';
    const rem = consumeNdjsonChunk('', chunk, (ev) => events.push(ev));
    assert.equal(rem, '');
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'status');
  });
});
