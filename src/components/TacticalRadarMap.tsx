'use client';

import { useEffect, useRef } from 'react';
import type * as LeafletNS from 'leaflet';
import {
  buildOuterBufferPolygon,
  buildInnerWarningStripRing,
} from '@/lib/geo-math';
import type { GeoZoneDoc, SectorDoc } from '@/types/game';

export interface RadarMarker {
  id: string;
  lat: number;
  lng: number;
  color: string;
  radius?: number;
  accuracyMeters?: number;
  fuzzRadiusMeters?: number;
  label?: string;
  pulse?: boolean;
  onClick?: () => void;
}

export interface RadarLine {
  id: string;
  from: { lat: number; lng: number };
  to: { lat: number; lng: number };
  color: string;
  dashed?: boolean;
}

interface TacticalRadarMapProps {
  center: { lat: number; lng: number };
  zoom?: number;
  zones?: GeoZoneDoc[];
  sectors?: SectorDoc[];
  markers?: RadarMarker[];
  lines?: RadarLine[];
  safeZonePolicy?: 'ELIMINATE_IMMEDIATELY' | 'LOCK_UNTIL_RELEASE' | 'NON_TAG_ONLY';
  className?: string;
  interactive?: boolean;
  fitCenterKey?: string;
}

/**
 * React-19-safe vanilla Leaflet wrapper with:
 *  - CartoDB Dark Matter primary tiles
 *  - OpenStreetMap CSS-inverted monochrome fallback on tile errors
 *  - Offline obsidian grid backdrop so polygons remain visible even with zero tile network
 */
export function TacticalRadarMap({
  center,
  zoom = 17,
  zones = [],
  sectors = [],
  markers = [],
  lines = [],
  safeZonePolicy = 'ELIMINATE_IMMEDIATELY',
  className = 'h-[360px] w-full',
  interactive = true,
  fitCenterKey,
}: TacticalRadarMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletNS.Map | null>(null);
  const layerGroupRef = useRef<LeafletNS.LayerGroup | null>(null);
  const leafletRef = useRef<typeof LeafletNS | null>(null);

  useEffect(() => {
    let cancelled = false;
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    import('leaflet').then((mod) => {
      if (cancelled || !containerRef.current) return;
      const L = (mod.default ?? mod) as typeof LeafletNS;
      leafletRef.current = L;

      const map = L.map(containerRef.current, {
        center: [center.lat, center.lng],
        zoom,
        zoomControl: interactive,
        dragging: interactive,
        scrollWheelZoom: interactive,
        doubleClickZoom: interactive,
        touchZoom: interactive,
        attributionControl: true,
      });

      // Verified free Esri ArcGIS Online tiles (zero API key, CORS *, no watermark).
      // Primary: dark-graded World Imagery for razor-sharp campus building detail at z17-18.
      // Fallback: World Dark Gray Base (maxNativeZoom 16). Note Esri URL order is {z}/{y}/{x}.
      const sat = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
          maxNativeZoom: 18,
          maxZoom: 20,
          className: 'esri-sat-tactical',
          crossOrigin: true,
        }
      );
      let fallbackAdded = false;
      sat.on('tileerror', () => {
        if (fallbackAdded || !mapRef.current) return;
        fallbackAdded = true;
        L.tileLayer(
          'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
          {
            attribution: 'Tiles &copy; Esri',
            maxNativeZoom: 16,
            maxZoom: 20,
            crossOrigin: true,
          }
        ).addTo(mapRef.current);
      });
      sat.addTo(map);
      // Subtle dark reference labels over satellite imagery
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 16,
          maxZoom: 20,
          opacity: 0.72,
          crossOrigin: true,
        }
      ).addTo(map);

      const group = L.layerGroup().addTo(map);
      mapRef.current = map;
      layerGroupRef.current = group;

      // Ensure crisp sizing after drawer/tab transitions
      setTimeout(() => map.invalidateSize(), 120);
    });

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        layerGroupRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-center only when explicitly signaled (or campus center changes significantly)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setView([center.lat, center.lng], zoom, { animate: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitCenterKey, center.lat, center.lng, zoom]);

  // Redraw zones, hunt lines, and markers cleanly
  useEffect(() => {
    const L = leafletRef.current;
    const group = layerGroupRef.current;
    if (!L || !group) return;

    group.clearLayers();
    const sectorStatusById = new Map(sectors.map((s) => [s.id, s.status]));

    // 1. Zones (PLAY_BOUNDARY -> SAFE_ZONE -> RED_ZONE)
    for (const z of zones) {
      if (!z.polygon || z.polygon.length < 3) continue;
      const linkedStatus = z.linkedSectorId ? sectorStatusById.get(z.linkedSectorId) : null;
      const isEffectivelyRed =
        (z.active && z.type === 'RED_ZONE') || linkedStatus === 'LOCKED';
      const isClosingSoon = linkedStatus === 'CLOSING_SOON' && !isEffectivelyRed;

      if (!z.active && !isEffectivelyRed && !isClosingSoon) continue;

      const latlngs: LeafletNS.LatLngExpression[] = z.polygon.map((p) => [p.lat, p.lng]);
      let style: LeafletNS.PolylineOptions;

      if (z.type === 'YELLOW_ZONE') {
        style = {
          color: '#D97706',
          weight: 2,
          fillColor: '#D97706',
          fillOpacity: 0.2,
          dashArray: '5 4',
        };
      } else if (isEffectivelyRed) {
        if (z.yellowBufferEnabled !== false) {
          const bufM = z.yellowBufferMeters ?? 12;
          if (bufM > 0) {
            const outerPts = buildOuterBufferPolygon(z.polygon, bufM);
            L.polygon(
              outerPts.map((p) => [p.lat, p.lng]),
              {
                color: '#D97706',
                weight: 1.5,
                fillColor: '#D97706',
                fillOpacity: 0.14,
                dashArray: '5 5',
              }
            ).addTo(group);
          }
        }
        style = {
          color: '#EF4444',
          weight: 2,
          fillColor: '#DC2626',
          fillOpacity: 0.24,
          dashArray: '6 4',
        };
      } else if (isClosingSoon) {
        style = {
          color: '#D97706',
          weight: 2,
          fillColor: '#D97706',
          fillOpacity: 0.14,
          dashArray: '6 4',
        };
      } else if (z.type === 'SAFE_ZONE') {
        const effective =
          z.enforcementOverride === 'NON_TAG_ONLY'
            ? 'NON_TAG_ONLY'
            : z.enforcementOverride === 'LOCK_UNTIL_RELEASE'
              ? 'LOCK_UNTIL_RELEASE'
              : z.enforcementOverride === 'ELIMINATE_IMMEDIATELY' ||
                  z.enforcementOverride === 'ELIMINATE_AND_BRIDGE'
                ? 'ELIMINATE_IMMEDIATELY'
                : safeZonePolicy;
        if (effective === 'ELIMINATE_IMMEDIATELY') {
          if (z.yellowBufferEnabled !== false) {
            const bufM = z.yellowBufferMeters ?? 12;
            if (bufM > 0) {
              const outerPts = buildOuterBufferPolygon(z.polygon, bufM);
              L.polygon(
                outerPts.map((p) => [p.lat, p.lng]),
                {
                  color: '#D97706',
                  weight: 1.5,
                  fillColor: '#D97706',
                  fillOpacity: 0.14,
                  dashArray: '5 5',
                }
              ).addTo(group);
            }
          }
          style = {
            color: '#F59E0B',
            weight: 2,
            fillColor: '#DC2626',
            fillOpacity: 0.22,
            dashArray: '5 4',
          };
        } else if (effective === 'LOCK_UNTIL_RELEASE') {
          style = {
            color: '#D97706',
            weight: 2,
            fillColor: '#D97706',
            fillOpacity: 0.14,
            dashArray: '6 4',
          };
        } else {
          style = {
            color: '#10B981',
            weight: 1.5,
            fillColor: '#10B981',
            fillOpacity: 0.1,
            dashArray: '4 4',
          };
        }
      } else {
        if (z.yellowBufferEnabled !== false) {
          const insetM = z.yellowBufferMeters ?? 10;
          if (insetM > 0) {
            const strip = buildInnerWarningStripRing(z.polygon, insetM);
            L.polygon(
              [
                strip.outer.map((p): [number, number] => [p.lat, p.lng]),
                strip.inner.map((p): [number, number] => [p.lat, p.lng]),
              ],
              {
                color: '#D97706',
                weight: 1,
                fillColor: '#D97706',
                fillOpacity: 0.14,
                dashArray: '4 5',
              }
            ).addTo(group);
          }
        }
        style = {
          color: '#F4F4F5',
          weight: 1.5,
          fillOpacity: 0.03,
          dashArray: '8 6',
        };
      }

      const safeLabel =
        z.type === 'SAFE_ZONE'
          ? z.enforcementOverride === 'NON_TAG_ONLY' ||
            (z.enforcementOverride === 'DEFAULT' && safeZonePolicy === 'NON_TAG_ONLY')
            ? ' • NO-TAG ZONE'
            : ' • NO-ENTRY (OUT)'
          : isEffectivelyRed
            ? ' (RESTRICTED)'
            : isClosingSoon
              ? ' (CLOSING)'
              : '';

      const poly = L.polygon(latlngs, style).addTo(group);
      poly.bindTooltip(`${z.name}${safeLabel}`, {
        sticky: true,
        direction: 'center',
      });
    }

    // 2. Lines (e.g., ADMIN EYES ONLY hunt arrows)
    for (const ln of lines) {
      L.polyline(
        [
          [ln.from.lat, ln.from.lng],
          [ln.to.lat, ln.to.lng],
        ],
        {
          color: ln.color,
          weight: 1.5,
          opacity: 0.7,
          dashArray: ln.dashed ? '5 5' : undefined,
        }
      ).addTo(group);
    }

    // 3. Markers + accuracy/fuzz circles
    for (const m of markers) {
      if (m.accuracyMeters && m.accuracyMeters > 0) {
        L.circle([m.lat, m.lng], {
          radius: Math.min(m.accuracyMeters, 150),
          color: m.color,
          weight: 1,
          opacity: 0.35,
          fillColor: m.color,
          fillOpacity: 0.08,
        }).addTo(group);
      }

      if (m.fuzzRadiusMeters && m.fuzzRadiusMeters > 0) {
        L.circle([m.lat, m.lng], {
          radius: m.fuzzRadiusMeters,
          color: m.color,
          weight: 1.5,
          opacity: 0.65,
          dashArray: '4 4',
          fillColor: m.color,
          fillOpacity: 0.12,
        }).addTo(group);
      }

      const dot = L.circleMarker([m.lat, m.lng], {
        radius: m.radius ?? 7,
        color: '#09090B',
        weight: 2,
        fillColor: m.color,
        fillOpacity: 0.96,
      }).addTo(group);

      if (m.label) {
        dot.bindTooltip(m.label, {
          direction: 'top',
          offset: [0, -8],
          permanent: Boolean(m.pulse),
        });
      }
      if (m.onClick) {
        dot.on('click', m.onClick);
      }
    }
  }, [zones, sectors, markers, lines, safeZonePolicy]);

  return (
    <div
      ref={containerRef}
      className={`relative z-0 overflow-hidden border border-hairline bg-obsidian ${className}`}
    />
  );
}
