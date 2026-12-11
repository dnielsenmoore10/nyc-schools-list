'use client';

import { useEffect, useRef, useState } from 'react';
import type { LayerGroup, Map as LeafletMap } from 'leaflet';
import 'leaflet/dist/leaflet.css';
import schoolsData from '@/data/schools.json';
import type { OddsLabel, School } from '@/utils/admissions';

type LeafletModule = typeof import('leaflet');

export interface HomeLocation {
  label: string;
  lat: number;
  lng: number;
}

interface SchoolMapProps {
  /** Optional subset of schools to show as markers. */
  schools?: School[];
  /** Odds for schools on the user's ranked list, keyed by school id. Unranked schools are absent. */
  rankedOdds: Record<string, OddsLabel>;
  /** Match score (0-100) for every school, keyed by school id. */
  matchScores: Record<string, number>;
  home: HomeLocation | null;
  onAdd: (schoolId: string) => void;
  className?: string;
}

const SCHOOLS = schoolsData as School[];

const TILE_URL = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

const ODDS_COLORS: Record<OddsLabel, string> = {
  Likely: '#16a34a',
  Target: '#f59e0b',
  Reach: '#e11d48',
};
const UNRANKED_COLOR = '#64748b';
const HOME_COLOR = '#2563eb';

const LEGEND: { label: string; color: string }[] = [
  { label: 'Likely', color: ODDS_COLORS.Likely },
  { label: 'Target', color: ODDS_COLORS.Target },
  { label: 'Reach', color: ODDS_COLORS.Reach },
  { label: 'Not ranked', color: UNRANKED_COLOR },
  { label: 'Home', color: HOME_COLOR },
];

export default function SchoolMap({
  schools = SCHOOLS,
  rankedOdds,
  matchScores,
  home,
  onAdd,
  className,
}: SchoolMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const layerRef = useRef<LayerGroup | null>(null);
  const leafletRef = useRef<LeafletModule | null>(null);
  const onAddRef = useRef(onAdd);
  const fitKeyRef = useRef<string>('');
  const [ready, setReady] = useState(false);

  // Always call the latest onAdd from popup buttons.
  useEffect(() => {
    onAddRef.current = onAdd;
  }, [onAdd]);

  // Create the map once. Leaflet is imported here so it never runs during SSR.
  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      const mod = await import('leaflet');
      if (cancelled || !containerRef.current || mapRef.current) return;

      const L = ((mod as unknown as { default?: LeafletModule }).default ??
        mod) as LeafletModule;
      leafletRef.current = L;

      const map = L.map(containerRef.current, { scrollWheelZoom: false }).setView(
        [40.7, -73.95],
        11
      );
      L.tileLayer(TILE_URL, {
        attribution: TILE_ATTRIBUTION,
        maxZoom: 19,
        subdomains: 'abc',
      }).addTo(map);

      layerRef.current = L.layerGroup().addTo(map);
      mapRef.current = map;
      setReady(true);
    };

    void init();

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
      layerRef.current = null;
      leafletRef.current = null;
      fitKeyRef.current = '';
      setReady(false);
    };
  }, []);

  // Redraw markers whenever the data changes.
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!ready || !L || !map || !layer) return;

    layer.clearLayers();
    const points: [number, number][] = [];

    const buildPopup = (school: School): HTMLElement => {
      const odds = rankedOdds[school.id];
      const root = document.createElement('div');
      root.style.minWidth = '190px';

      const title = document.createElement('div');
      title.style.fontWeight = '600';
      title.style.marginBottom = '4px';
      title.textContent = school.name;
      root.appendChild(title);

      const meta = document.createElement('div');
      meta.style.fontSize = '12px';
      meta.style.color = '#57534e';
      meta.textContent = `${school.method} · ${school.borough}`;
      root.appendChild(meta);

      const score = document.createElement('div');
      score.style.fontSize = '12px';
      score.style.margin = '4px 0 8px';
      score.textContent = `Match score: ${matchScores[school.id] ?? 'n/a'}`;
      root.appendChild(score);

      if (odds) {
        const status = document.createElement('div');
        status.style.fontSize = '12px';
        status.style.fontWeight = '600';
        status.style.color = ODDS_COLORS[odds];
        status.textContent = `On your list (${odds})`;
        root.appendChild(status);
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = 'Add to List';
        button.style.cssText =
          'background:#ea580c;color:#fff;border:0;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:600;cursor:pointer;';
        button.addEventListener('click', () => {
          onAddRef.current(school.id);
          map.closePopup();
        });
        root.appendChild(button);
      }

      return root;
    };

    const mapSchools = new Map<string, School>();
    schools.forEach((school) => mapSchools.set(school.id, school));
    Object.keys(rankedOdds).forEach((schoolId) => {
      if (!mapSchools.has(schoolId)) {
        const rankedSchool = SCHOOLS.find((school) => school.id === schoolId);
        if (rankedSchool) mapSchools.set(schoolId, rankedSchool);
      }
    });

    mapSchools.forEach((school) => {
      const odds = rankedOdds[school.id];
      const color = odds ? ODDS_COLORS[odds] : UNRANKED_COLOR;
      const marker = L.circleMarker([school.lat, school.lng], {
        radius: odds ? 11 : 8,
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.9,
      });
      marker.bindPopup(buildPopup(school));
      marker.addTo(layer);
      points.push([school.lat, school.lng]);
    });

    if (home) {
      const icon = L.divIcon({
        className: '',
        html: `<div style="width:18px;height:18px;border-radius:9999px;background:${HOME_COLOR};border:3px solid #fff;box-shadow:0 0 0 2px ${HOME_COLOR};"></div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });
      const homeMarker = L.marker([home.lat, home.lng], { icon });
      const popupRoot = document.createElement('div');
      popupRoot.style.fontSize = '13px';
      popupRoot.textContent = `Home: ${home.label}`;
      homeMarker.bindPopup(popupRoot);
      homeMarker.addTo(layer);
      points.push([home.lat, home.lng]);
    }

    // Re-fit the view only on first draw or when the home location changes.
    const fitKey = home ? `${home.lat},${home.lng}` : 'none';
    if (fitKeyRef.current !== fitKey && points.length > 0) {
      fitKeyRef.current = fitKey;
      map.fitBounds(L.latLngBounds(points), { padding: [30, 30] });
    }
  }, [ready, rankedOdds, matchScores, home, schools]);

  return (
    <div className={className}>
      <div
        ref={containerRef}
        className="relative isolate z-0 h-[420px] w-full overflow-hidden rounded-xl border border-stone-200 bg-stone-100"
        role="region"
        aria-label="Map of NYC high schools"
      />
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-stone-600">
        {LEGEND.map((item) => (
          <li key={item.label} className="flex items-center gap-1.5">
            <span
              className="inline-block h-3 w-3 rounded-full"
              style={{ backgroundColor: item.color }}
            />
            {item.label}
          </li>
        ))}
      </ul>
    </div>
  );
}