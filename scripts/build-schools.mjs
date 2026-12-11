import fs from 'node:fs/promises';
import path from 'node:path';

const ENDPOINT = 'https://data.cityofnewyork.us/resource/8b6c-7uty.json?$limit=1000';
const OUT_FILE = path.resolve('src/data/schools.json');

const BOROUGH_MAP = {
  M: 'Manhattan',
  K: 'Brooklyn',
  Q: 'Queens',
  X: 'Bronx',
  R: 'Staten Island',
};

function mapBorough(row) {
  const raw = (row.borough || '').trim();
  if (['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'].includes(raw)) {
    return raw;
  }
  const code = (row.dbn || '')[2]?.toUpperCase();
  return BOROUGH_MAP[code] || 'Brooklyn';
}

function mapMethod(row) {
  const text = `${row.method1 || ''} ${row.admissionspriority11 || ''}`.toLowerCase();
  if (text.includes('screen') || text.includes('test') || text.includes('audition')) {
    return 'Screened';
  }
  if (text.includes('ed. opt') || text.includes('educational option') || text.includes('ed opt')) {
    return 'Ed Opt';
  }
  return 'Open';
}

function mapExtraRequirement(row) {
  const text = `${row.method1 || ''} ${row.auditioninformation1 || ''} ${row.eligibility1 || ''}`.toLowerCase();
  if (text.includes('audition') || text.includes('portfolio')) return 'Audition';
  if (text.includes('essay') || text.includes('interview') || text.includes('writing sample')) return 'Essay/Interview';
  if (text.includes('language') || text.includes('bilingual') || text.includes('dual language')) return 'Language';
  return 'None';
}

function mapTags(row) {
  const blob = [
    row.interest1,
    row.interest2,
    row.program1,
    row.overview_paragraph,
    row.ap_courses,
    row.academicopportunities1,
    row.academicopportunities2,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const tags = new Set();
  if (/\b(stem|science|math|engineering|computer|tech|robotics|biomed)\b/.test(blob)) tags.add('STEM');
  if (/\b(art|music|theater|theatre|dance|film|visual|performing|design)\b/.test(blob)) tags.add('Arts');
  if (/\b(humanities|law|history|journalism|literature|writing|social justice|leadership)\b/.test(blob)) tags.add('Humanities');
  if (/\b(ap |advanced placement|college prep|honors|early college|ib )\b/.test(blob)) tags.add('AP / College Prep');
  if (row.psal_sports_boys || row.psal_sports_girls || /\b(athletic|sports|varsity)\b/.test(blob)) tags.add('Sports & Athletics');
  if (/\b(cte|career|technical|vocational|internship|hospitality|culinary|automotive|nursing)\b/.test(blob)) tags.add('Career / CTE');
  if (/\b(project-based|project based|portfolio|hands-on|experiential)\b/.test(blob)) tags.add('Project-Based');

  if (tags.size === 0) tags.add('AP / College Prep');
  return Array.from(tags).slice(0, 4);
}

function cleanSummary(text) {
  if (!text) return 'NYC Department of Education public high school program.';
  const firstSentence = text.replace(/\s+/g, ' ').trim().match(/^.*?[.!?](?:\s|$)/);
  const summary = firstSentence ? firstSentence[0].trim() : text.slice(0, 160).trim();
  return summary.length > 180 ? `${summary.slice(0, 177)}...` : summary;
}

async function run() {
  console.log('Fetching NYC Open Data High School Directory...');
  const res = await fetch(ENDPOINT);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  const rows = await res.json();

  const schools = rows
    .filter((r) => r.dbn && r.school_name && r.latitude && r.longitude)
    .map((r) => {
      const lat = Number.parseFloat(r.latitude);
      const lng = Number.parseFloat(r.longitude);
      if (Number.isNaN(lat) || Number.isNaN(lng)) return null;

      const totalSeats = Number.parseInt(r.seats101, 10) || 120;
      const rawRatio = Number.parseFloat(r.applicants1perseat1);
      const method = mapMethod(r);
      const applicantsPerSeat =
        !Number.isNaN(rawRatio) && rawRatio > 0
          ? Number(rawRatio.toFixed(1))
          : method === 'Screened'
            ? 8.5
            : method === 'Ed Opt'
              ? 4.2
              : 2.1;

      const cutoffPercentile = Math.min(
        95,
        Math.max(5, Math.round(100 / Math.max(1.05, applicantsPerSeat)))
      );

      const enrollment = Number.parseInt(r.total_students, 10) || totalSeats * 4;
      const district = Number.parseInt((r.dbn || '').slice(0, 2), 10) || 1;

      return {
        id: r.dbn.trim(),
        name: r.school_name.trim(),
        dbn: r.dbn.trim(),
        borough: mapBorough(r),
        district,
        lat,
        lng,
        method,
        extraRequirement: mapExtraRequirement(r),
        totalSeats,
        applicantsPerSeat,
        cutoffPercentile,
        enrollment,
        tags: mapTags(r),
        summary: cleanSummary(r.overview_paragraph),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));

  await fs.writeFile(OUT_FILE, JSON.stringify(schools, null, 2));
  console.log(`Saved ${schools.length} real NYC high schools to ${OUT_FILE}`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
