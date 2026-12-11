// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type Borough = 'Brooklyn' | 'Manhattan' | 'Queens';
export type AdmissionMethod = 'Screened' | 'Ed Opt' | 'Open';
export type ExtraRequirement = 'None' | 'Audition' | 'Essay/Interview' | 'Language';
export type SizePreference = 'Any' | 'Small (<600)' | 'Medium (600-1500)' | 'Large (>1500)';
export type OddsLabel = 'Likely' | 'Target' | 'Reach';
export type EdOptBucket = 'High' | 'Mid' | 'Low';

export interface School {
  id: string;
  name: string;
  dbn: string;
  borough: Borough;
  district: number;
  lat: number;
  lng: number;
  method: AdmissionMethod;
  extraRequirement: ExtraRequirement;
  totalSeats: number;
  applicantsPerSeat: number;
  /** Lowest lottery percentile that typically still gets a seat (1-100). */
  cutoffPercentile: number;
  enrollment: number;
  tags: string[];
  summary: string;
}

export interface StudentPreferences {
  selectedTags?: string[];
  interestLevels?: Record<string, 'none' | 'nice' | 'must'>;
  sizePref: SizePreference;
  maxCommuteMinutes: number;
  commuteMinutes?: number | null;
}

export interface MatchScore {
  score: number;
  reasons: string[];
}

export interface SchoolEvaluation {
  school: School;
  /** Lottery percentile after any grade-based adjustment (0.1 = best). */
  effectivePercentile: number;
  odds: OddsLabel;
  /** 0-100: how much to trust the odds label. */
  confidenceScore: number;
  /** True when auditions, essays, interviews or language requirements apply. */
  requiresExtraScreening: boolean;
  edOptBucket: EdOptBucket | null;
  /** True when a low GPA forces a Reach at a screened school. */
  forcedReachByGpa: boolean;
  notes: string[];
}

export interface ListEvaluation {
  evaluations: SchoolEvaluation[];
  isScreenedOnly: boolean;
  hasLikelySchool: boolean;
  advice: string;
}

export interface RecommendedSchool {
  school: School;
  matchScore: number;
  odds: OddsLabel;
  reason: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MIN_PERCENTILE = 0.1;
const MAX_PERCENTILE = 99.9;
const EARTH_RADIUS_MILES = 3958.8;

const SCREENED_TOP_GPA = 94.67;
const SCREENED_MIN_GPA = 88;
const SCREENED_BOOST = 18;

const ED_OPT_HIGH_GPA = 89.24;
const ED_OPT_MID_GPA = 78.67;
const ED_OPT_BOOST = 6;

const ODDS_BAND = 12;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function normalizeGpa(gpa: number | null | undefined): number | null {
  return typeof gpa === 'number' && Number.isFinite(gpa) ? gpa : null;
}

// ---------------------------------------------------------------------------
// Lottery helpers
// ---------------------------------------------------------------------------

/**
 * Reads the first 2 to 4 hex characters of a lottery string (hyphens and
 * spaces are ignored) and converts them to a percentile from 0.1 (best) to
 * 99.9 (lowest random priority). Returns null if fewer than 2 leading hex
 * characters are found.
 */
export function parseLotteryHex(input: string): number | null {
  const cleaned = input.replace(/[\s-]/g, '');
  const match = cleaned.match(/^[0-9a-fA-F]{2,4}/);
  if (!match) return null;

  const hex = match[0];
  const value = parseInt(hex, 16);
  const max = 16 ** hex.length - 1;
  const percentile = MIN_PERCENTILE + (value / max) * (MAX_PERCENTILE - MIN_PERCENTILE);
  return round1(clamp(percentile, MIN_PERCENTILE, MAX_PERCENTILE));
}

/**
 * Builds a mock UUID-style lottery string (32 hex digits grouped 8-4-4-4-12)
 * whose first four hex digits encode the target percentile, so that
 * parseLotteryHex(percentileToMockHex(p)) is within about 0.1 of p.
 * Pass a custom rng for deterministic output.
 */
export function percentileToMockHex(pct: number, rng: () => number = Math.random): string {
  const clamped = clamp(pct, MIN_PERCENTILE, MAX_PERCENTILE);
  const fraction = (clamped - MIN_PERCENTILE) / (MAX_PERCENTILE - MIN_PERCENTILE);
  const head = Math.round(fraction * 0xffff).toString(16).padStart(4, '0');

  const randomHexDigit = (): string => Math.floor(rng() * 16).toString(16);
  const tailDigits: string[] = [];
  for (let i = 0; i < 28; i += 1) {
    tailDigits.push(randomHexDigit());
  }
  // Make the tail look like a version-4 UUID (position 12 = "4", position 16 = 8, 9, a or b).
  tailDigits[8] = '4';
  tailDigits[12] = ['8', '9', 'a', 'b'][Math.floor(rng() * 4)];

  const raw = head + tailDigits.join('');
  return [
    raw.slice(0, 8),
    raw.slice(8, 12),
    raw.slice(12, 16),
    raw.slice(16, 20),
    raw.slice(20, 32),
  ].join('-');
}

// ---------------------------------------------------------------------------
// Commute
// ---------------------------------------------------------------------------

/** Straight-line (Haversine) distance converted to a rough transit estimate in minutes. */
export function estimateCommuteMinutes(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  const miles = 2 * EARTH_RADIUS_MILES * Math.asin(Math.sqrt(a));
  return Math.round(10 + miles * 4.5);
}

// ---------------------------------------------------------------------------
// Match score
// ---------------------------------------------------------------------------

function sizeCategory(enrollment: number): Exclude<SizePreference, 'Any'> {
  if (enrollment < 600) return 'Small (<600)';
  if (enrollment <= 1500) return 'Medium (600-1500)';
  return 'Large (>1500)';
}

/** Scores how well a school fits stated preferences (0-100) and explains why. */
export function calculateMatchScore(school: School, prefs: StudentPreferences): MatchScore {
  const reasons: string[] = [];

  // Interests: up to 60 points (35 if none selected).
  let tagPoints = 35;
  const activeLevels = Object.entries(prefs.interestLevels ?? {}).filter(
    ([, level]) => level === 'nice' || level === 'must'
  );
  const weightedTags =
    activeLevels.length > 0
      ? activeLevels
      : (prefs.selectedTags ?? []).map((tag) => [tag, 'nice'] as const);

  if (weightedTags.length > 0) {
    const totalWeight = weightedTags.reduce((sum, [, level]) => {
      return sum + (level === 'must' ? 2.5 : 1);
    }, 0);
    const matchedWeight = weightedTags.reduce((sum, [tag, level]) => {
      return sum + (school.tags.includes(tag) ? (level === 'must' ? 2.5 : 1) : 0);
    }, 0);
    tagPoints = 60 * (matchedWeight / totalWeight);

    const matchedNice = weightedTags
      .filter(([tag, level]) => level === 'nice' && school.tags.includes(tag))
      .map(([tag]) => tag);
    const missedNice = weightedTags
      .filter(([tag, level]) => level === 'nice' && !school.tags.includes(tag))
      .map(([tag]) => tag);
    const matchedMust = weightedTags
      .filter(([tag, level]) => level === 'must' && school.tags.includes(tag))
      .map(([tag]) => tag);
    const missedMust = weightedTags
      .filter(([tag, level]) => level === 'must' && !school.tags.includes(tag))
      .map(([tag]) => tag);

    if (matchedMust.length > 0) reasons.push(`Matches must-have interests: ${matchedMust.join(', ')}`);
    if (missedMust.length > 0) reasons.push(`Missing must-have interests: ${missedMust.join(', ')}`);
    if (matchedNice.length > 0) reasons.push(`Matches nice-to-have interests: ${matchedNice.join(', ')}`);
    if (missedNice.length > 0) reasons.push(`Missing nice-to-have interests: ${missedNice.join(', ')}`);
  }

  // Size: up to 20 points.
  const actualSize = sizeCategory(school.enrollment);
  let sizePoints = 8;
  if (prefs.sizePref === 'Any' || prefs.sizePref === actualSize) {
    sizePoints = 20;
    if (prefs.sizePref !== 'Any') {
      reasons.push(`${actualSize} school, as you prefer`);
    }
  } else {
    reasons.push(`${actualSize} school; you preferred ${prefs.sizePref}`);
  }

  // Commute: up to 20 points.
  let commutePoints = 20;
  const commute = prefs.commuteMinutes;
  if (typeof commute === 'number' && Number.isFinite(commute)) {
    if (commute <= prefs.maxCommuteMinutes) {
      reasons.push(`About ${commute} min commute, within your ${prefs.maxCommuteMinutes} min limit`);
    } else {
      commutePoints = Math.max(0, 20 - (commute - prefs.maxCommuteMinutes));
      reasons.push(
        `About ${commute} min commute, ${commute - prefs.maxCommuteMinutes} min over your limit`
      );
    }
  }

  const score = Math.round(clamp(tagPoints + sizePoints + commutePoints, 0, 100));
  return { score, reasons };
}

// ---------------------------------------------------------------------------
// List evaluation
// ---------------------------------------------------------------------------

function getEdOptBucket(gpa: number): EdOptBucket {
  if (gpa >= ED_OPT_HIGH_GPA) return 'High';
  if (gpa >= ED_OPT_MID_GPA) return 'Mid';
  return 'Low';
}

function evaluateSchool(
  school: School,
  lotteryPercentile: number,
  gpa: number | null
): SchoolEvaluation {
  const notes: string[] = [];
  let effectivePercentile = clamp(lotteryPercentile, MIN_PERCENTILE, MAX_PERCENTILE);
  let forcedReachByGpa = false;
  let edOptBucket: EdOptBucket | null = null;

  if (school.method === 'Screened' && gpa !== null) {
    if (gpa >= SCREENED_TOP_GPA) {
      effectivePercentile = Math.max(MIN_PERCENTILE, effectivePercentile - SCREENED_BOOST);
      notes.push(
        `Top-group grades (${gpa}) give a ${SCREENED_BOOST}-point boost at screened schools.`
      );
    } else if (gpa < SCREENED_MIN_GPA) {
      forcedReachByGpa = true;
      notes.push(`A grade average of ${gpa} is below the typical screened-school range.`);
    }
  } else if (school.method === 'Ed Opt' && gpa !== null) {
    edOptBucket = getEdOptBucket(gpa);
    if (edOptBucket === 'High' || edOptBucket === 'Mid') {
      effectivePercentile = Math.max(MIN_PERCENTILE, effectivePercentile - ED_OPT_BOOST);
    }
    notes.push(`You would compete in the ${edOptBucket} Ed Opt group.`);
  }

  effectivePercentile = round1(effectivePercentile);

  const gap = school.cutoffPercentile - effectivePercentile;
  let odds: OddsLabel;
  if (forcedReachByGpa) {
    odds = 'Reach';
  } else if (gap >= ODDS_BAND) {
    odds = 'Likely';
  } else if (-gap >= ODDS_BAND) {
    odds = 'Reach';
  } else {
    odds = 'Target';
  }

  const requiresExtraScreening = school.extraRequirement !== 'None';
  if (requiresExtraScreening) {
    notes.push(
      `Requires: ${school.extraRequirement}. Your lottery percentile alone cannot predict this part of admissions.`
    );
  }

  // Confidence: higher when far from the cutoff, lower when other factors matter.
  let confidence = 40 + Math.min(Math.abs(gap), 40) * 1.25;
  if (forcedReachByGpa) confidence = 80;
  if (requiresExtraScreening) confidence -= 15;
  if (school.method === 'Screened' && gpa === null) confidence -= 20;
  if (school.method === 'Ed Opt' && gpa === null) confidence -= 8;
  if (school.method === 'Open') confidence += 5;
  const confidenceScore = Math.round(clamp(confidence, 0, 100));

  return {
    school,
    effectivePercentile,
    odds,
    confidenceScore,
    requiresExtraScreening,
    edOptBucket,
    forcedReachByGpa,
    notes,
  };
}

function buildAdvice(
  evaluations: SchoolEvaluation[],
  isScreenedOnly: boolean,
  hasLikelySchool: boolean,
  hasGpa: boolean
): string {
  const waitlistNote =
    'Remember that matching works down your list in order, and you are automatically waitlisted at every school you ranked above the one that makes your offer, so rank by true preference rather than by perceived odds.';

  if (evaluations.length === 0) {
    return `Add schools to your ranked list to see how balanced it is. ${waitlistNote}`;
  }

  const count = (label: OddsLabel): number =>
    evaluations.filter((e) => e.odds === label).length;
  const likely = count('Likely');
  const target = count('Target');
  const reach = count('Reach');

  const parts: string[] = [
    `Your list has ${evaluations.length} school${evaluations.length === 1 ? '' : 's'}: ${likely} likely, ${target} target and ${reach} reach.`,
  ];

  if (isScreenedOnly) {
    parts.push(
      'Every school on your list is screened, so offers depend heavily on grades, tests or auditions rather than your lottery number. Add an Ed Opt or Open school you would be happy to attend as a safety.'
    );
  } else if (!hasLikelySchool) {
    parts.push(
      'None of your schools looks like a likely offer. Add at least one Ed Opt or Open school with a cutoff well above your lottery percentile.'
    );
  } else if (target === 0 && reach === 0) {
    parts.push(
      'Everything on your list looks likely, so consider adding a few target or reach schools you would love to attend.'
    );
  }

  const extraCount = evaluations.filter((e) => e.requiresExtraScreening).length;
  if (extraCount > 0) {
    parts.push(
      `${extraCount} school${extraCount === 1 ? '' : 's'} on your list ${extraCount === 1 ? 'has' : 'have'} an audition, essay, interview or language requirement that lottery odds cannot predict.`
    );
  }

  if (!hasGpa && evaluations.some((e) => e.school.method !== 'Open')) {
    parts.push('Enter your grade average to sharpen the screened and Ed Opt estimates.');
  }

  parts.push(waitlistNote);
  return parts.join(' ');
}

/** Estimates odds for each school in a ranked list and gives plain-English advice. */
export function evaluateRankedList(
  rankedSchools: School[],
  lotteryPercentile: number,
  gpa?: number | null
): ListEvaluation {
  const safeGpa = normalizeGpa(gpa);
  const evaluations = rankedSchools.map((school) =>
    evaluateSchool(school, lotteryPercentile, safeGpa)
  );

  const isScreenedOnly =
    rankedSchools.length > 0 && rankedSchools.every((school) => school.method === 'Screened');
  const hasLikelySchool = evaluations.some((evaluation) => evaluation.odds === 'Likely');
  const advice = buildAdvice(evaluations, isScreenedOnly, hasLikelySchool, safeGpa !== null);

  return { evaluations, isScreenedOnly, hasLikelySchool, advice };
}

// ---------------------------------------------------------------------------
// Recommendations
// ---------------------------------------------------------------------------

/** Suggests schools not yet ranked, favoring safety options when the list needs one. */
export function getRecommendedSchools(
  allSchools: School[],
  rankedSchools: School[],
  lotteryPercentile: number,
  prefs: StudentPreferences,
  gpa?: number | null,
  limit = 3
): RecommendedSchool[] {
  const safeGpa = normalizeGpa(gpa);
  const rankedIds = new Set(rankedSchools.map((school) => school.id));
  const listEvaluation = evaluateRankedList(rankedSchools, lotteryPercentile, safeGpa);
  const needsSafety = listEvaluation.isScreenedOnly || !listEvaluation.hasLikelySchool;

  const candidates = allSchools
    .filter((school) => !rankedIds.has(school.id))
    .map((school) => {
      const match = calculateMatchScore(school, prefs);
      const evaluation = evaluateSchool(school, lotteryPercentile, safeGpa);
      return { school, match, evaluation };
    });

  const byScore = (a: (typeof candidates)[number], b: (typeof candidates)[number]): number =>
    b.match.score - a.match.score || b.evaluation.confidenceScore - a.evaluation.confidenceScore;

  const isSafetyPick = (candidate: (typeof candidates)[number]): boolean =>
    candidate.school.method !== 'Screened' && candidate.evaluation.odds === 'Likely';

  const safeties = needsSafety ? candidates.filter(isSafetyPick).sort(byScore) : [];
  const others = candidates
    .filter((candidate) => !safeties.includes(candidate))
    .sort(byScore);

  return [...safeties, ...others].slice(0, limit).map((candidate) => {
    const { school, match, evaluation } = candidate;
    const topReason = match.reasons[0] ?? 'Fits your stated preferences';
    const reason = safeties.includes(candidate)
      ? `Likely ${school.method} option (typical cutoff ${school.cutoffPercentile}th percentile vs. your ${evaluation.effectivePercentile}th) that adds a safety to your list. ${topReason}.`
      : `${topReason}. Estimated odds: ${evaluation.odds}.`;

    return {
      school,
      matchScore: match.score,
      odds: evaluation.odds,
      reason,
    };
  });
}
