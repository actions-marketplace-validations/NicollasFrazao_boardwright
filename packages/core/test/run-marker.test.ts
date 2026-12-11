import {
  describe,
  expect,
  it,
} from 'vitest';
import {
  formatMarker,
  markersOfRound,
  parseMarker,
  readMarkers,
  type RunMarker,
} from '../src/index.ts';

const marker: RunMarker = {
  stage: 'implement',
  runId: 'run-1',
  attempt: 2,
  event: 'started',
};

describe('run markers', () => {
  it('writes the version 1 format, which is a public contract', () => {
    expect(formatMarker(marker)).toBe('<!-- boardwright:run v=1 stage=implement run=run-1 attempt=2 event=started -->');
  });

  it('reads back what it writes, with text around it', () => {
    expect(parseMarker(`${formatMarker(marker)}\n**boardwright** · Started.`)).toEqual(marker);
  });

  it('ignores comments without a marker, an unknown version or an unknown event', () => {
    expect(parseMarker('Looks good to me')).toBeUndefined();
    expect(parseMarker('<!-- boardwright:run v=2 stage=implement run=r attempt=1 event=started -->')).toBeUndefined();
    expect(parseMarker('<!-- boardwright:run v=1 stage=implement run=r attempt=1 event=exploded -->')).toBeUndefined();
  });

  it('writes and reads the reset time of a paused run after the event', () => {
    const paused: RunMarker = {
      ...marker,
      event: 'paused',
      until: new Date('2026-12-05T16:20:00Z'),
    };

    expect(formatMarker(paused)).toBe('<!-- boardwright:run v=1 stage=implement run=run-1 attempt=2 event=paused until=2026-12-05T16:20:00.000Z -->');
    expect(parseMarker(formatMarker(paused))).toEqual(paused);
  });

  it('writes and reads the head of a run last, after a reset time', () => {
    const reviewed: RunMarker = {
      ...marker,
      stage: 'review',
      event: 'paused',
      until: new Date('2026-12-05T16:20:00Z'),
      head: 'abc1234',
    };

    expect(formatMarker(reviewed)).toBe('<!-- boardwright:run v=1 stage=review run=run-1 attempt=2 event=paused until=2026-12-05T16:20:00.000Z head=abc1234 -->');
    expect(parseMarker(formatMarker(reviewed))).toEqual(reviewed);
  });

  it('keeps the markers of one head, or all of them when the stage has no rounds', () => {
    const recorded = [
      'abc1234',
      undefined,
      'def5678',
    ].map((
      head,
      index,
    ) => ({
      ...marker,
      ...head === undefined ? {} : { head },
      commentId: String(index),
      recordedAt: new Date(index),
    }));

    expect(markersOfRound(
      recorded,
      'def5678',
    ).map((each) => each.commentId)).toEqual(['2']);

    expect(markersOfRound(
      recorded,
      undefined,
    )).toHaveLength(3);
  });

  it('reads a paused marker without a valid reset time as one without a time', () => {
    expect(parseMarker('<!-- boardwright:run v=1 stage=implement run=r attempt=1 event=paused -->')).toEqual({
      stage: 'implement',
      runId: 'r',
      attempt: 1,
      event: 'paused',
    });

    expect(parseMarker('<!-- boardwright:run v=1 stage=implement run=r attempt=1 event=paused until=9999-99-99T99:99:99Z -->')?.until).toBeUndefined();
  });

  it('keeps only the asked stage, oldest first, breaking ties by comment id', () => {
    const at = new Date('2026-11-24T12:00:00Z');
    const later = new Date('2026-11-24T12:05:00Z');

    const markers = readMarkers(
      [
        {
          id: 'c0003',
          body: formatMarker({
            ...marker,
            event: 'failed',
          }),
          createdAt: later,
        },
        {
          id: 'c0002',
          body: formatMarker({
            ...marker,
            runId: 'run-2',
          }),
          createdAt: at,
        },
        {
          id: 'c0001',
          body: formatMarker(marker),
          createdAt: at,
        },
        {
          id: 'c0004',
          body: formatMarker({
            ...marker,
            stage: 'review',
          }),
          createdAt: at,
        },
        {
          id: 'c0005',
          body: 'A person comments',
          createdAt: at,
        },
      ],
      'implement',
    );

    expect(markers.map((entry) => entry.commentId)).toEqual([
      'c0001',
      'c0002',
      'c0003',
    ]);
  });
});
