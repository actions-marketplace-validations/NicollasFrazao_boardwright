/**
 * The reset time Claude Code writes in the text of a usage-limit refusal, for when the session gave none in
 * a `rate_limit_event`: "You've hit your 5-hour limit · resets 4:20am (America/Sao_Paulo)", or with a date,
 * "resets Dec 8, 8pm (America/Sao_Paulo)".
 */
const RESET_TEXT = /resets (?:(?<month>[a-z]{3}) (?<day>\d{1,2}), )?(?<hour>\d{1,2})(?::(?<minute>\d{2}))?\s?(?<meridiem>am|pm) \((?<zone>[\w+-]+(?:\/[\w+-]+)*)\)/iu;

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];

const HOURS_PER_HALF_DAY = 12;
const MS_PER_SECOND = 1000;

/** A calendar date, months counted from 0 as `Date.UTC` takes them. */
interface CalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** A wall-clock time of day. */
interface TimeOfDay {
  readonly hour: number;
  readonly minute: number;
}

/**
 * The instant the text says the limit resets: the next such wall time in its time zone after `now`. Undefined
 * when the text gives no reset time, names an unknown time zone or an unknown month.
 */
export function resetTimeIn(
  text: string,
  now: Date,
): Date | undefined {
  const groups = RESET_TEXT.exec(text)?.groups;

  if (
    groups?.hour === undefined
    || groups.meridiem === undefined
    || groups.zone === undefined
  ) {
    return undefined;
  }

  const zone = groups.zone;

  if (!isKnownZone(zone)) {
    return undefined;
  }

  const time = {
    hour: Number(groups.hour) % HOURS_PER_HALF_DAY + (groups.meridiem.toLowerCase() === 'pm' ? HOURS_PER_HALF_DAY : 0),
    minute: Number(groups.minute ?? 0),
  };

  const today = dateIn(
    zone,
    now,
  );

  if (
    groups.month === undefined
    || groups.day === undefined
  ) {
    return nextAfter(
      now,
      (shift) => instantOf(
        zone,
        {
          ...today,
          day: today.day + shift,
        },
        time,
      ),
    );
  }

  const month = MONTHS.indexOf(groups.month.toLowerCase());

  if (month === -1) {
    return undefined;
  }

  const day = Number(groups.day);

  return nextAfter(
    now,
    (shift) => instantOf(
      zone,
      {
        year: today.year + shift,
        month,
        day,
      },
      time,
    ),
  );
}

/** The candidate with no shift when it is after `now`, else the one shifted by one day or one year. */
function nextAfter(
  now: Date,
  candidate: (shift: number) => Date,
): Date {
  const first = candidate(0);

  return first.getTime() > now.getTime() ? first : candidate(1);
}

function isKnownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat(
      'en-US',
      { timeZone: zone },
    );

    return true;
  } catch {
    return false;
  }
}

/** The calendar date and time an instant shows on a clock in the zone. */
function wallClockIn(
  zone: string,
  instant: Date,
): CalendarDate & TimeOfDay & { readonly second: number } {
  const parts = new Intl.DateTimeFormat(
    'en-US',
    {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    },
  ).formatToParts(instant);

  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((each) => each.type === type)?.value);

  return {
    year: part('year'),
    month: part('month') - 1,
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second'),
  };
}

function dateIn(
  zone: string,
  instant: Date,
): CalendarDate {
  const clock = wallClockIn(
    zone,
    instant,
  );

  return {
    year: clock.year,
    month: clock.month,
    day: clock.day,
  };
}

/** How far the zone's clock is ahead of UTC at an instant. */
function offsetOf(
  zone: string,
  instantMs: number,
): number {
  const clock = wallClockIn(
    zone,
    new Date(instantMs),
  );

  const asUtc = Date.UTC(
    clock.year,
    clock.month,
    clock.day,
    clock.hour,
    clock.minute,
    clock.second,
  );

  return asUtc - Math.floor(instantMs / MS_PER_SECOND) * MS_PER_SECOND;
}

/** The instant a wall time in the zone stands for; the offset is taken twice to settle across a change of offset. */
function instantOf(
  zone: string,
  date: CalendarDate,
  time: TimeOfDay,
): Date {
  const asUtc = Date.UTC(
    date.year,
    date.month,
    date.day,
    time.hour,
    time.minute,
  );

  const firstGuess = asUtc - offsetOf(
    zone,
    asUtc,
  );

  return new Date(asUtc - offsetOf(
    zone,
    firstGuess,
  ));
}
