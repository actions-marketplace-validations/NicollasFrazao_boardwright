import {
  describe,
  expect,
  it,
} from 'vitest';
import { resetTimeIn } from '../src/usage-limit-reset.ts';

const NOW = new Date('2026-12-06T04:05:47Z');

describe('resetTimeIn', () => {
  it('reads a wall time in the zone as the next such instant after now', () => {
    expect(resetTimeIn(
      'You\'ve hit your 5-hour limit · resets 4:20am (America/Sao_Paulo)',
      NOW,
    )).toEqual(new Date('2026-12-06T07:20:00Z'));
  });

  it('takes the next day when the time is already past today in the zone', () => {
    expect(resetTimeIn(
      'resets 12am (America/Sao_Paulo)',
      NOW,
    )).toEqual(new Date('2026-12-07T03:00:00Z'));
  });

  it('reads a dated reset, in the next year when the date is past', () => {
    expect(resetTimeIn(
      'You\'ve hit your weekly limit · resets Dec 8, 8pm (America/Sao_Paulo)',
      NOW,
    )).toEqual(new Date('2026-12-08T23:00:00Z'));

    expect(resetTimeIn(
      'resets Jan 2, 9:30AM (UTC)',
      NOW,
    )).toEqual(new Date('2027-01-02T09:30:00Z'));

    expect(resetTimeIn(
      'resets Dec 1, 9am (UTC)',
      NOW,
    )).toEqual(new Date('2027-12-01T09:00:00Z'));
  });

  it('follows the offset of the zone on the day, across a change to summer time', () => {
    expect(resetTimeIn(
      'resets Mar 15, 3:30am (America/New_York)',
      new Date('2027-03-01T00:00:00Z'),
    )).toEqual(new Date('2027-03-15T07:30:00Z'));
  });

  it('gives nothing for text without a reset time, an unknown zone or an unknown month', () => {
    expect(resetTimeIn(
      'You\'ve hit your 5-hour limit',
      NOW,
    )).toBeUndefined();

    expect(resetTimeIn(
      'resets 4:20am (Mars/Olympus_Mons)',
      NOW,
    )).toBeUndefined();

    expect(resetTimeIn(
      'resets Foo 8, 8pm (UTC)',
      NOW,
    )).toBeUndefined();
  });
});
