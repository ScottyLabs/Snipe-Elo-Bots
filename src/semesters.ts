/**
 * Last exam day (including make-ups) of each CMU semester: S spring, M summer, F fall.
 * Copy new years from https://www.cmu.edu/hub/calendar/ when CMU publishes them.
 */
const LAST_EXAM_DAY: Record<string, string> = {
  "26M": "2026-07-31", // Not CMU's date: 26F counts snipes from August 1.
  "26F": "2026-12-14",
  "27S": "2027-05-11",
  "27M": "2027-08-06",
  "27F": "2027-12-13",
  "28S": "2028-05-09",
  "28M": "2028-08-04",
};

/** Used for semesters missing above. Approximate, but late enough to follow a typical exam week. */
const FALLBACK_LAST_DAY = [
  ["S", "05-15"],
  ["M", "08-15"],
  ["F", "12-20"],
] as const;

export type Semester = {
  label: string;
  /** Last day of the semester before this one, YYYY-MM-DD. The season starts the next day. */
  previousLastDay: string;
  lastDay: string;
};

/** The most recent semester whose last day is before `today` (YYYY-MM-DD). */
export function latestEndedSemester(today: string): Semester {
  const year = Number(today.slice(0, 4));
  const semesters = [year - 2, year - 1, year].flatMap((y) =>
    FALLBACK_LAST_DAY.map(([term, monthDay]) => {
      const label = `${String(y).slice(2)}${term}`;
      return { label, lastDay: LAST_EXAM_DAY[label] ?? `${y}-${monthDay}` };
    })
  );
  const [previous, ended] = semesters.filter((s) => s.lastDay < today).slice(-2);
  return { ...ended, previousLastDay: previous.lastDay };
}
