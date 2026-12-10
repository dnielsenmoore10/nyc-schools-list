'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import schoolsData from '@/data/schools.json';
import SchoolMap, { type HomeLocation } from '@/components/SchoolMap';
import {
  calculateMatchScore,
  estimateCommuteMinutes,
  evaluateRankedList,
  getRecommendedSchools,
  parseLotteryHex,
  percentileToMockHex,
  type ListEvaluation,
  type OddsLabel,
  type RecommendedSchool,
  type School,
  type SchoolEvaluation,
  type SizePreference,
  type StudentPreferences,
} from '@/utils/admissions';

// ---------------------------------------------------------------------------
// Constants and types
// ---------------------------------------------------------------------------

type BoroughFilter = 'All' | School['borough'];
type MethodFilter = 'All' | School['method'];
type ViewMode = 'list' | 'map';

const SCHOOLS = schoolsData as School[];
const SCHOOL_BY_ID = new Map<string, School>(SCHOOLS.map((school) => [school.id, school]));

const ALL_TAGS = [
  'STEM',
  'Arts',
  'Humanities',
  'AP / College Prep',
  'Sports & Athletics',
  'Career / CTE',
  'Project-Based',
];
const SIZE_OPTIONS: SizePreference[] = [
  'Any',
  'Small (<600)',
  'Medium (600-1500)',
  'Large (>1500)',
];
const BOROUGH_OPTIONS: BoroughFilter[] = ['All', 'Brooklyn', 'Manhattan', 'Queens'];
const METHOD_OPTIONS: MethodFilter[] = ['All', 'Screened', 'Ed Opt', 'Open'];

const MILESTONE = 6;
const DEFAULT_PERCENTILE = 50;
const DEFAULT_MAX_COMMUTE = 45;

const SAMPLE_HOME: HomeLocation = {
  label: 'Park Slope, Brooklyn, NY (approximate)',
  lat: 40.671,
  lng: -73.9778,
};

const SAMPLE = {
  hex: '3a9f-88c1-44d2-910a',
  percentile: 14.8,
  gpa: '92.5',
  tags: ['STEM', 'Project-Based'],
  size: 'Medium (600-1500)' as SizePreference,
  maxCommute: 35,
  ranked: ['nest-plus-m', 'millennium-hs', 'midwood-hs', 'james-madison-hs', 'john-dewey-hs'],
};

const ODDS_TONE: Record<OddsLabel, string> = {
  Likely: 'bg-emerald-100 text-emerald-800 ring-emerald-200',
  Target: 'bg-amber-100 text-amber-800 ring-amber-200',
  Reach: 'bg-rose-100 text-rose-800 ring-rose-200',
};
const NEUTRAL_TONE = 'bg-stone-100 text-stone-700 ring-stone-200';
const SCORE_TONE = 'bg-sky-100 text-sky-800 ring-sky-200';
const REQUIREMENT_TONE = 'bg-violet-100 text-violet-800 ring-violet-200';

interface GeoSearchFeature {
  geometry?: { coordinates?: number[] };
  properties?: { label?: string };
}
interface GeoSearchResponse {
  features?: GeoSearchFeature[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseGpa(input: string): number | null {
  if (input.trim() === '') return null;
  const value = Number.parseFloat(input);
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return value;
}

function requirementLabel(requirement: School['extraRequirement']): string | null {
  if (requirement === 'Audition') return 'Audition';
  if (requirement === 'Essay/Interview') return 'Essay';
  if (requirement === 'Language') return 'Language';
  return null;
}

function edOptBucketLabel(gpa: number): string {
  if (gpa >= 89.24) return 'Ed Opt High';
  if (gpa >= 78.67) return 'Ed Opt Mid';
  return 'Ed Opt Low';
}

function overallConfidence(evaluation: ListEvaluation): number | null {
  if (evaluation.evaluations.length === 0) return null;
  const average =
    evaluation.evaluations.reduce((sum, item) => sum + item.confidenceScore, 0) /
    evaluation.evaluations.length;
  let score = average;
  if (evaluation.isScreenedOnly) score -= 15;
  if (!evaluation.hasLikelySchool) score -= 15;
  if (evaluation.evaluations.length < MILESTONE) score -= 10;
  return Math.round(Math.max(0, Math.min(100, score)));
}

function confidenceTone(score: number | null): string {
  if (score === null) return 'bg-stone-100 text-stone-500';
  if (score >= 70) return 'bg-emerald-100 text-emerald-800';
  if (score >= 45) return 'bg-amber-100 text-amber-800';
  return 'bg-rose-100 text-rose-800';
}

// ---------------------------------------------------------------------------
// Small presentational components
// ---------------------------------------------------------------------------

function Badge({ tone, children }: { tone: string; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${tone}`}
    >
      {children}
    </span>
  );
}

function Card({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-stone-900">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-sm text-stone-500">{subtitle}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function Home() {
  // Student profile
  const [hex, setHex] = useState('');
  const [percentile, setPercentile] = useState(DEFAULT_PERCENTILE);
  const [gpaInput, setGpaInput] = useState('');

  // Fit preferences
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [sizePref, setSizePref] = useState<SizePreference>('Any');
  const [maxCommute, setMaxCommute] = useState(DEFAULT_MAX_COMMUTE);
  const [home, setHome] = useState<HomeLocation | null>(null);
  const [addressText, setAddressText] = useState('');
  const [suggestions, setSuggestions] = useState<HomeLocation[]>([]);
  const selectedLabelRef = useRef('');

  // List and explorer
  const [rankedIds, setRankedIds] = useState<string[]>([]);
  const [boroughFilter, setBoroughFilter] = useState<BoroughFilter>('All');
  const [methodFilter, setMethodFilter] = useState<MethodFilter>('All');
  const [view, setView] = useState<ViewMode>('list');
  const [shuffleCount, setShuffleCount] = useState(0);

  const gpa = useMemo(() => parseGpa(gpaInput), [gpaInput]);
  const hexInvalid = hex.trim() !== '' && parseLotteryHex(hex) === null;
  const gpaInvalid = gpaInput.trim() !== '' && gpa === null;

  // Address autocomplete (NYC GeoSearch, keyless)
  useEffect(() => {
    const text = addressText.trim();
    if (text.length < 3 || text === selectedLabelRef.current) {
      setSuggestions([]);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `https://geosearch.planninglabs.nyc/v2/autocomplete?text=${encodeURIComponent(text)}`,
          { signal: controller.signal }
        );
        if (!response.ok) return;
        const data = (await response.json()) as GeoSearchResponse;
        const next: HomeLocation[] = [];
        (data.features ?? []).forEach((feature) => {
          const coordinates = feature.geometry?.coordinates;
          const label = feature.properties?.label;
          if (coordinates && coordinates.length >= 2 && label) {
            next.push({ label, lat: coordinates[1], lng: coordinates[0] });
          }
        });
        setSuggestions(next.slice(0, 6));
      } catch {
        // Ignore aborted or failed lookups; the address is optional.
      }
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [addressText]);

  // Derived data
  const commuteById = useMemo(() => {
    const result: Record<string, number | null> = {};
    SCHOOLS.forEach((school) => {
      result[school.id] = home
        ? estimateCommuteMinutes(home.lat, home.lng, school.lat, school.lng)
        : null;
    });
    return result;
  }, [home]);

  const prefsFor = useCallback(
    (school: School): StudentPreferences => ({
      selectedTags,
      sizePref,
      maxCommuteMinutes: maxCommute,
      commuteMinutes: commuteById[school.id],
    }),
    [selectedTags, sizePref, maxCommute, commuteById]
  );

  const matchById = useMemo(() => {
    const result: Record<string, number> = {};
    SCHOOLS.forEach((school) => {
      result[school.id] = calculateMatchScore(school, prefsFor(school)).score;
    });
    return result;
  }, [prefsFor]);

  const rankedSchools = useMemo(
    () =>
      rankedIds
        .map((id) => SCHOOL_BY_ID.get(id))
        .filter((school): school is School => school !== undefined),
    [rankedIds]
  );

  const listEval = useMemo(
    () => evaluateRankedList(rankedSchools, percentile, gpa),
    [rankedSchools, percentile, gpa]
  );

  const evalById = useMemo(() => {
    const result: Record<string, SchoolEvaluation> = {};
    SCHOOLS.forEach((school) => {
      result[school.id] = evaluateRankedList([school], percentile, gpa).evaluations[0];
    });
    return result;
  }, [percentile, gpa]);

  const rankedOdds = useMemo(() => {
    const result: Record<string, OddsLabel> = {};
    listEval.evaluations.forEach((item) => {
      result[item.school.id] = item.odds;
    });
    return result;
  }, [listEval]);

  // Recommendations: scored per school so each one uses its own commute time.
  const recommendations = useMemo(() => {
    const needsSafety = listEval.isScreenedOnly || !listEval.hasLikelySchool;
    const rankedSet = new Set(rankedIds);
    const results = SCHOOLS.filter((school) => !rankedSet.has(school.id))
      .map(
        (school) =>
          getRecommendedSchools([school], rankedSchools, percentile, prefsFor(school), gpa, 1)[0]
      )
      .filter((item): item is RecommendedSchool => item !== undefined);

    const isSafety = (item: RecommendedSchool): boolean =>
      item.school.method !== 'Screened' && item.odds === 'Likely';

    return results.sort((a, b) => {
      if (needsSafety) {
        const difference = Number(isSafety(b)) - Number(isSafety(a));
        if (difference !== 0) return difference;
      }
      return b.matchScore - a.matchScore;
    });
  }, [listEval, rankedIds, rankedSchools, percentile, gpa, prefsFor]);

  const topThree = useMemo(() => {
    const pool = recommendations.slice(0, 9);
    if (pool.length <= 3) return pool;
    const start = (shuffleCount * 3) % pool.length;
    return [0, 1, 2].map((offset) => pool[(start + offset) % pool.length]);
  }, [recommendations, shuffleCount]);

  const bannerRecommendation = recommendations[0] ?? null;

  const filteredSchools = useMemo(
    () =>
      SCHOOLS.filter(
        (school) =>
          (boroughFilter === 'All' || school.borough === boroughFilter) &&
          (methodFilter === 'All' || school.method === methodFilter)
      ).sort((a, b) => matchById[b.id] - matchById[a.id]),
    [boroughFilter, methodFilter, matchById]
  );

  const confidence = overallConfidence(listEval);

  const warnings: string[] = [];
  if (rankedSchools.length > 0) {
    if (listEval.isScreenedOnly) {
      warnings.push(
        'NYC DOE flags Screened-only lists: every program you ranked is screened, so offers depend on grades, tests or auditions more than on your lottery number.'
      );
    }
    if (rankedSchools.length < MILESTONE) {
      warnings.push(
        `You have ranked ${rankedSchools.length} program${rankedSchools.length === 1 ? '' : 's'}. Aim for at least ${MILESTONE} to give yourself more chances at a match.`
      );
    }
    if (!listEval.hasLikelySchool) {
      warnings.push(
        'No Likely safety school is ranked. Add an Ed Opt or Open program you would be glad to attend.'
      );
    }
  }
  const hasGap = rankedSchools.length === 0 || warnings.length > 0;

  // Handlers
  const addSchool = useCallback((id: string) => {
    setRankedIds((previous) => (previous.includes(id) ? previous : [...previous, id]));
  }, []);

  const removeSchool = (id: string) => {
    setRankedIds((previous) => previous.filter((item) => item !== id));
  };

  const moveSchool = (index: number, direction: -1 | 1) => {
    setRankedIds((previous) => {
      const target = index + direction;
      if (target < 0 || target >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleHexChange = (value: string) => {
    setHex(value);
    const parsed = parseLotteryHex(value);
    if (parsed !== null) setPercentile(parsed);
  };

  const handleSliderChange = (value: number) => {
    const rounded = Math.round(value * 10) / 10;
    setPercentile(rounded);
    setHex(percentileToMockHex(rounded));
  };

  const toggleTag = (tag: string) => {
    setSelectedTags((previous) =>
      previous.includes(tag) ? previous.filter((item) => item !== tag) : [...previous, tag]
    );
  };

  const pickSuggestion = (suggestion: HomeLocation) => {
    selectedLabelRef.current = suggestion.label;
    setHome(suggestion);
    setAddressText(suggestion.label);
    setSuggestions([]);
  };

  const clearHome = () => {
    selectedLabelRef.current = '';
    setHome(null);
    setAddressText('');
    setSuggestions([]);
  };

  const loadSample = () => {
    selectedLabelRef.current = SAMPLE_HOME.label;
    setHex(SAMPLE.hex);
    setPercentile(SAMPLE.percentile);
    setGpaInput(SAMPLE.gpa);
    setSelectedTags(SAMPLE.tags);
    setSizePref(SAMPLE.size);
    setMaxCommute(SAMPLE.maxCommute);
    setHome(SAMPLE_HOME);
    setAddressText(SAMPLE_HOME.label);
    setSuggestions([]);
    setRankedIds(SAMPLE.ranked);
    setShuffleCount(0);
  };

  const resetAll = () => {
    selectedLabelRef.current = '';
    setHex('');
    setPercentile(DEFAULT_PERCENTILE);
    setGpaInput('');
    setSelectedTags([]);
    setSizePref('Any');
    setMaxCommute(DEFAULT_MAX_COMMUTE);
    setHome(null);
    setAddressText('');
    setSuggestions([]);
    setRankedIds([]);
    setBoroughFilter('All');
    setMethodFilter('All');
    setView('list');
    setShuffleCount(0);
  };

  const inputClass =
    'w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-200';
  const primaryButton =
    'rounded-lg bg-orange-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-orange-700 focus:outline-none focus:ring-2 focus:ring-orange-300';
  const secondaryButton =
    'rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-700 hover:bg-stone-50 focus:outline-none focus:ring-2 focus:ring-orange-200';

  const renderRecommendation = (item: RecommendedSchool) => (
    <li
      key={item.school.id}
      className="flex flex-col justify-between gap-2 rounded-xl border border-orange-200 bg-white p-3"
    >
      <div>
        <p className="text-sm font-semibold text-stone-900">{item.school.name}</p>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          <Badge tone={NEUTRAL_TONE}>{item.school.method}</Badge>
          <Badge tone={SCORE_TONE}>Match {item.matchScore}</Badge>
          <Badge tone={ODDS_TONE[item.odds]}>{item.odds}</Badge>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-stone-600">{item.reason}</p>
      </div>
      <button type="button" className={primaryButton} onClick={() => addSchool(item.school.id)}>
        + Add
      </button>
    </li>
  );

  return (
    <main className="min-h-screen bg-[#fbf8f3] text-stone-800">
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-stone-900 sm:text-3xl">
              NYC School List
            </h1>
            <p className="mt-1 text-sm text-stone-600">
              Rank high school programs in true preference order and see how balanced your list is.
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" className={primaryButton} onClick={loadSample}>
              Load Sample Family
            </button>
            <button type="button" className={secondaryButton} onClick={resetAll}>
              Reset
            </button>
          </div>
        </header>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
          {/* LEFT COLUMN */}
          <div className="space-y-6">
            <Card
              title="Student Profile and Lottery"
              subtitle="Paste a lottery code or use the slider. The two stay in sync. Lower percentile means better odds."
            >
              <div className="space-y-4">
                <div>
                  <label htmlFor="lottery-hex" className="mb-1 block text-sm font-medium">
                    Lottery code (hex)
                  </label>
                  <input
                    id="lottery-hex"
                    type="text"
                    value={hex}
                    onChange={(event) => handleHexChange(event.target.value)}
                    placeholder="e.g. 3a9f-88c1-44d2-910a"
                    className={inputClass}
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <p className={`mt-1 text-xs ${hexInvalid ? 'text-rose-600' : 'text-stone-500'}`}>
                    {hexInvalid
                      ? 'Enter at least 2 hex characters (0-9, a-f).'
                      : 'The first 4 hex characters set your percentile.'}
                  </p>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label htmlFor="percentile" className="text-sm font-medium">
                      Lottery percentile
                    </label>
                    <span className="text-sm font-semibold text-orange-700">
                      {percentile.toFixed(1)}
                    </span>
                  </div>
                  <input
                    id="percentile"
                    type="range"
                    min={1}
                    max={100}
                    step={0.1}
                    value={Math.min(100, Math.max(1, percentile))}
                    onChange={(event) => handleSliderChange(Number(event.target.value))}
                    className="w-full accent-orange-600"
                  />
                  <div className="flex justify-between text-xs text-stone-500">
                    <span>1 (best odds)</span>
                    <span>100</span>
                  </div>
                </div>

                <div>
                  <label htmlFor="gpa" className="mb-1 block text-sm font-medium">
                    7th grade core GPA (optional)
                  </label>
                  <input
                    id="gpa"
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    step={0.01}
                    value={gpaInput}
                    onChange={(event) => setGpaInput(event.target.value)}
                    placeholder="e.g. 94.7"
                    className={inputClass}
                  />
                  {gpaInvalid ? (
                    <p className="mt-1 text-xs text-rose-600">Enter a number from 0 to 100.</p>
                  ) : null}
                  {gpa !== null ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {gpa >= 94.67 ? (
                        <Badge tone={ODDS_TONE.Likely}>Group 1 Screened (94.67 and up)</Badge>
                      ) : gpa < 88 ? (
                        <Badge tone={ODDS_TONE.Reach}>Below typical screened range</Badge>
                      ) : (
                        <Badge tone={NEUTRAL_TONE}>Screened: no grade boost</Badge>
                      )}
                      <Badge tone={SCORE_TONE}>{edOptBucketLabel(gpa)}</Badge>
                    </div>
                  ) : null}
                </div>
              </div>
            </Card>

            <Card
              title="Student Fit and Criteria"
              subtitle="Tell us what matters. These choices drive each Match Score."
            >
              <div className="space-y-4">
                <div>
                  <p className="mb-2 text-sm font-medium">Interests</p>
                  <div className="flex flex-wrap gap-2">
                    {ALL_TAGS.map((tag) => {
                      const active = selectedTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleTag(tag)}
                          className={`rounded-full border px-3 py-1 text-sm transition ${
                            active
                              ? 'border-orange-600 bg-orange-600 text-white'
                              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
                          }`}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="size-pref" className="mb-1 block text-sm font-medium">
                      School size
                    </label>
                    <select
                      id="size-pref"
                      value={sizePref}
                      onChange={(event) => setSizePref(event.target.value as SizePreference)}
                      className={inputClass}
                    >
                      {SIZE_OPTIONS.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <label htmlFor="max-commute" className="text-sm font-medium">
                        Max commute
                      </label>
                      <span className="text-sm font-semibold text-orange-700">
                        {maxCommute} min
                      </span>
                    </div>
                    <input
                      id="max-commute"
                      type="range"
                      min={10}
                      max={90}
                      step={5}
                      value={maxCommute}
                      onChange={(event) => setMaxCommute(Number(event.target.value))}
                      className="mt-2 w-full accent-orange-600"
                    />
                  </div>
                </div>

                <div className="relative">
                  <label htmlFor="home-address" className="mb-1 block text-sm font-medium">
                    Home address (optional)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="home-address"
                      type="text"
                      value={addressText}
                      onChange={(event) => setAddressText(event.target.value)}
                      placeholder="Start typing a NYC address"
                      className={inputClass}
                      autoComplete="off"
                    />
                    {home ? (
                      <button type="button" className={secondaryButton} onClick={clearHome}>
                        Clear
                      </button>
                    ) : null}
                  </div>
                  {suggestions.length > 0 ? (
                    <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-stone-200 bg-white shadow-lg">
                      {suggestions.map((suggestion, index) => (
                        <li key={`${suggestion.label}-${index}`}>
                          <button
                            type="button"
                            onClick={() => pickSuggestion(suggestion)}
                            className="block w-full px-3 py-2 text-left text-sm text-stone-800 hover:bg-orange-50"
                          >
                            {suggestion.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <p className="mt-1 text-xs text-stone-500">
                    {home
                      ? 'Commute times are straight-line estimates from this address.'
                      : 'Add an address to see commute estimates. Autocomplete uses NYC GeoSearch.'}
                  </p>
                </div>
              </div>
            </Card>

            {/* Top 3 matches */}
            <section className="rounded-2xl border border-orange-200 bg-orange-50 p-5">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-semibold text-stone-900">Top 3 Matches for You</h2>
                {recommendations.length > 3 ? (
                  <button
                    type="button"
                    onClick={() => setShuffleCount((count) => count + 1)}
                    className="text-sm font-medium text-orange-700 underline-offset-2 hover:underline"
                  >
                    Shuffle
                  </button>
                ) : null}
              </div>
              {topThree.length > 0 ? (
                <ul className="grid gap-3 sm:grid-cols-3">{topThree.map(renderRecommendation)}</ul>
              ) : (
                <p className="text-sm text-stone-600">Every program is already on your list.</p>
              )}
            </section>

            {/* School explorer */}
            <Card
              title="School Explorer"
              subtitle={`${filteredSchools.length} program${filteredSchools.length === 1 ? '' : 's'} shown, best match first.`}
              action={
                <div
                  className="inline-flex overflow-hidden rounded-lg border border-stone-300"
                  role="group"
                  aria-label="Choose list or map view"
                >
                  {(['list', 'map'] as ViewMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={view === mode}
                      onClick={() => setView(mode)}
                      className={`px-3 py-1.5 text-sm font-medium capitalize ${
                        view === mode
                          ? 'bg-orange-600 text-white'
                          : 'bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              }
            >
              <div className="mb-4 grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="borough-filter" className="mb-1 block text-xs font-medium">
                    Borough
                  </label>
                  <select
                    id="borough-filter"
                    value={boroughFilter}
                    onChange={(event) => setBoroughFilter(event.target.value as BoroughFilter)}
                    className={inputClass}
                  >
                    {BOROUGH_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="method-filter" className="mb-1 block text-xs font-medium">
                    Admissions method
                  </label>
                  <select
                    id="method-filter"
                    value={methodFilter}
                    onChange={(event) => setMethodFilter(event.target.value as MethodFilter)}
                    className={inputClass}
                  >
                    {METHOD_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {view === 'map' ? (
                <SchoolMap
                  rankedOdds={rankedOdds}
                  matchScores={matchById}
                  home={home}
                  onAdd={addSchool}
                />
              ) : filteredSchools.length === 0 ? (
                <p className="text-sm text-stone-600">No programs match these filters.</p>
              ) : (
                <ul className="divide-y divide-stone-100">
                  {filteredSchools.map((school) => {
                    const evaluation = evalById[school.id];
                    const requirement = requirementLabel(school.extraRequirement);
                    const isRanked = rankedIds.includes(school.id);
                    const commute = commuteById[school.id];
                    return (
                      <li
                        key={school.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-stone-900">{school.name}</p>
                          <p className="text-xs text-stone-500">
                            {school.borough} · District {school.district}
                            {commute !== null ? ` · about ${commute} min commute` : ''}
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            <Badge tone={NEUTRAL_TONE}>{school.method}</Badge>
                            <Badge tone={SCORE_TONE}>Match {matchById[school.id]}</Badge>
                            <Badge tone={ODDS_TONE[evaluation.odds]}>{evaluation.odds}</Badge>
                            {requirement ? (
                              <Badge tone={REQUIREMENT_TONE}>{requirement}</Badge>
                            ) : null}
                          </div>
                        </div>
                        {isRanked ? (
                          <button
                            type="button"
                            className={secondaryButton}
                            onClick={() => removeSchool(school.id)}
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={primaryButton}
                            onClick={() => addSchool(school.id)}
                          >
                            + Add
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </Card>
          </div>

          {/* RIGHT COLUMN */}
          <div className="space-y-6 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
            {/* Confidence banner */}
            <section className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
              <div className="flex items-start gap-4">
                <div
                  className={`flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-2xl ${confidenceTone(confidence)}`}
                >
                  <span className="text-2xl font-bold leading-none">
                    {confidence === null ? '-' : confidence}
                  </span>
                  <span className="mt-1 text-[10px] font-medium uppercase tracking-wide">
                    Score
                  </span>
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-stone-900">List confidence</h2>
                  <p className="mt-1 text-sm leading-relaxed text-stone-600">{listEval.advice}</p>
                </div>
              </div>

              {warnings.length > 0 ? (
                <ul className="mt-4 space-y-2">
                  {warnings.map((warning) => (
                    <li
                      key={warning}
                      className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
                    >
                      {warning}
                    </li>
                  ))}
                </ul>
              ) : null}

              {hasGap && bannerRecommendation ? (
                <div className="mt-4">
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-orange-700">
                    Quick fix for this gap
                  </p>
                  <ul>{renderRecommendation(bannerRecommendation)}</ul>
                </div>
              ) : null}
            </section>

            {/* Ranked list */}
            <Card
              title="My Ranked List"
              subtitle="Unlimited programs. Rank in true preference order."
              action={
                rankedSchools.length >= MILESTONE ? (
                  <Badge tone={ODDS_TONE.Likely}>Milestone: {MILESTONE}+ programs</Badge>
                ) : null
              }
            >
              {rankedSchools.length === 0 ? (
                <p className="text-sm text-stone-600">
                  Nothing ranked yet. Add programs from the explorer or the top matches.
                </p>
              ) : (
                <ol className="space-y-3">
                  {listEval.evaluations.map((item, index) => {
                    const school = item.school;
                    const commute = commuteById[school.id];
                    const requirement = requirementLabel(school.extraRequirement);
                    const overLimit = commute !== null && commute > maxCommute;
                    return (
                      <li
                        key={school.id}
                        className="rounded-xl border border-stone-200 bg-stone-50 p-3"
                      >
                        <div className="flex items-start gap-3">
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-orange-600 text-sm font-bold text-white">
                            {index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-semibold text-stone-900">{school.name}</p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              <Badge tone={ODDS_TONE[item.odds]}>{item.odds}</Badge>
                              <Badge tone={SCORE_TONE}>Match {matchById[school.id]}</Badge>
                              <Badge tone={NEUTRAL_TONE}>{school.method}</Badge>
                              {requirement ? (
                                <Badge tone={REQUIREMENT_TONE}>{requirement}</Badge>
                              ) : null}
                            </div>
                            <p
                              className={`mt-1.5 text-xs ${overLimit ? 'font-medium text-rose-700' : 'text-stone-500'}`}
                            >
                              {commute !== null
                                ? `About ${commute} min commute${overLimit ? ` (over your ${maxCommute} min limit)` : ''}`
                                : 'Add a home address to see commute time'}
                            </p>
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              aria-label={`Move ${school.name} up`}
                              disabled={index === 0}
                              onClick={() => moveSchool(index, -1)}
                              className="rounded-md border border-stone-300 bg-white px-2 py-1 text-sm text-stone-700 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              aria-label={`Move ${school.name} down`}
                              disabled={index === listEval.evaluations.length - 1}
                              onClick={() => moveSchool(index, 1)}
                              className="rounded-md border border-stone-300 bg-white px-2 py-1 text-sm text-stone-700 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${school.name}`}
                              onClick={() => removeSchool(school.id)}
                              className="rounded-md border border-rose-200 bg-white px-2 py-1 text-sm text-rose-700 hover:bg-rose-50"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                        {item.notes.length > 0 ? (
                          <ul className="mt-2 space-y-0.5 pl-10 text-xs text-stone-500">
                            {item.notes.map((note) => (
                              <li key={note}>{note}</li>
                            ))}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ol>
              )}

              <p className="mt-4 border-t border-stone-100 pt-3 text-xs leading-relaxed text-stone-500">
                Applicants are automatically waitlisted at every program ranked above the one that
                makes their offer, so rank by true preference, not by perceived odds.
              </p>
            </Card>
          </div>
        </div>
      </div>
    </main>
  );
}