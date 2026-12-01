'use strict';

const { mergeOutcome } = require('../lib/outcome');
const { RESULT } = require('../../merge/lib/merge');

describe('mergeOutcome — what safe-merge does with the merge step', () => {
  it('records only a merge this run made', () => {
    expect(mergeOutcome({ result: RESULT.MERGED, mergedHere: true })).toBe(
      'record'
    );
  });

  it('a PR someone else merged meanwhile gets no ledger row', () => {
    expect(mergeOutcome({ result: RESULT.MERGED, mergedHere: false })).toBe(
      'refused'
    );
  });

  it('an unreadable outcome is unknown, not a refusal: the PR may have merged', () => {
    expect(mergeOutcome({ result: RESULT.UNKNOWN })).toBe('unknown');
  });

  it.each([RESULT.REFUSED, RESULT.CLOSED])('%s is refused', result => {
    expect(mergeOutcome({ result })).toBe('refused');
  });
});
