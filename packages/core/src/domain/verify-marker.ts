/** What the verify stage found when it ran the repository's command against a head commit. */
export type VerifyResult = 'passed' | 'failed';

/** What the verify stage records in the comment it posts on the pull request. */
export interface VerifyMarker {
  readonly result: VerifyResult;
  readonly headSha: string;
}

const VERIFY_MARKER_VERSION = 1;

const VERIFY_MARKER_PATTERN = /<!-- boardwright:verify v=(?<version>\d+) result=(?<result>[a-z]+) head=(?<head>[0-9a-f]{7,64}) -->/u;

/**
 * Writes the hidden marker that starts a verify comment.
 *
 * @remarks
 * A public contract like the run and review markers: the merge policy reads the result for the head
 * commit from it, and the address-feedback stage reads a failure from it.
 */
export function formatVerifyMarker(marker: VerifyMarker): string {
  return `<!-- boardwright:verify v=${VERIFY_MARKER_VERSION} result=${marker.result} head=${marker.headSha} -->`;
}

/** Reads the verify marker in a comment body; `undefined` when there is none or it is unknown. */
export function parseVerifyMarker(body: string): VerifyMarker | undefined {
  const groups = VERIFY_MARKER_PATTERN.exec(body)?.groups;
  const result = groups?.result;

  if (
    groups?.version !== String(VERIFY_MARKER_VERSION)
    || groups.head === undefined
    || (result !== 'passed'
    && result !== 'failed')
  ) {
    return undefined;
  }

  return {
    result,
    headSha: groups.head,
  };
}
