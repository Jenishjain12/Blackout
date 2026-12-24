'use client';

import { useEffect, useRef } from 'react';
import type * as LeafletNS from 'leaflet';
import {
  buildInnerWarningStripRing,
  buildOuterBufferPolygon,
} from '@/lib/geo-math';
import type { GeoPoint, GeoZoneDoc, GeoZoneType } from '@/types/game';

interface ZoneDrawMapProps {
  center: { lat: number; lng: number };
  zoom?: number;
  existingZones: GeoZoneDoc[];
  draftVertices: GeoPoint[];
  draftType: GeoZoneType;
  onAddVertex: (pt: GeoPoint) => void;
  onMoveVertex: (idx: number, pt: GeoPoint) => void;
}

/**
 * Native zero-dependency Leaflet polygon editor (no fragile `leaflet-draw` plugin!).
 * Click map to add vertices; drag numbered handles to refine shape.
 */
export function ZoneDrawMap({
  center,
  zoom = 17,
  existingZones,
  draftVertices,
  draftType,
  onAddVertex,
  onMoveVertex,
}: ZoneDrawMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletNS.Map | null>(null);
  const layerRef = useRef<LeafletNS.LayerGroup | null>(null);
  const draftLayerRef = useRef<LeafletNS.LayerGroup | null>(null);
  const leafletRef = useRef<typeof LeafletNS | null>(null);
  const onAddRef = useRef(onAddVertex);
  const onMoveRef = useRef(onMoveVertex);
  onAddRef.current = onAddVertex;
  onMoveRef.current = onMoveVertex;

  useEffect(() => {
    let cancelled = false;
    if (!containerRef.current || mapRef.current) return;

    import('leaflet').then((mod) => {
      if (cancelled || !containerRef.current) return;
      const L = (mod.default ?? mod) as typeof LeafletNS;
      leafletRef.current = L;

      const map = L.map(containerRef.current, {
        center: [center.lat, center.lng],
        zoom,
      });

      // High-res Esri satellite imagery lets admins trace exact campus buildings
      // for Safe Zones & Red Zones (zero API key, Esri order is {z}/{y}/{x}).
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
          maxNativeZoom: 18,
          maxZoom: 20,
          className: 'esri-sat-tactical',
          crossOrigin: true,
        }
      ).addTo(map);
      L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
        {
          maxNativeZoom: 16,
          maxZoom: 20,
          opacity: 0.72,
          crossOrigin: true,
        }
      ).addTo(map);

      layerRef.current = L.layerGroup().addTo(map);
      draftLayerRef.current = L.layerGroup().addTo(map);
      map.on('click', (e: LeafletNS.LeafletMouseEvent) => {
        onAddRef.current({
          lat: Math.round(e.latlng.lat * 1e6) / 1e6,
          lng: Math.round(e.latlng.lng * 1e6) / 1e6,
        });
      });

      mapRef.current = map;
      setTimeout(() => map.invalidateSize(), 150);
    });

    return () => {
      cancelled = true;
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        layerRef.current = null;
        draftLayerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    mapRef.current?.setView([center.lat, center.lng], zoom, { animate: true });
  }, [center.lat, center.lng, zoom]);

  // Draw saved zones
  useEffect(() => {
    const L = leafletRef.current;
    const g = layerRef.current;
    if (!L || !g) return;
    g.clearLayers();
    for (const z of existingZones) {
      if (!z.polygon || z.polygon.length < 3) continue;
      const color =
        z.type === 'RED_ZONE'
          ? '#EF4444'
          : z.type === 'YELLOW_ZONE'
            ? '#D97706'
            : z.type === 'SAFE_ZONE'
              ? '#10B981'
              : '#F4F4F5';
      if (z.active && z.yellowBufferEnabled !== false && (z.type === 'RED_ZONE' || z.type === 'SAFE_ZONE')) {
        const outer = buildOuterBufferPolygon(z.polygon, z.yellowBufferMeters ?? 12);
        L.polygon(
          outer.map((p) => [p.lat, p.lng]),
          { color: '#D97706', weight: 1, fillColor: '#D97706', fillOpacity: 0.11, dashArray: '4 4' }
        ).addTo(g);
      }
      const poly = L.polygon(
        z.polygon.map((p) => [p.lat, p.lng]),
        {
          color,
          weight: z.active ? 2 : 1,
          fillColor: color,
          fillOpacity: z.active ? 0.16 : 0.05,
          dashArray: z.active ? undefined : '4 4',
        }
      ).addTo(g);
      poly.bindTooltip(`${z.name} (${z.type})`);
    }
  }, [existingZones]);

  // Draw editable draft polygon + draggable vertex handles
  useEffect(() => {
    const L = leafletRef.current;
    const g = draftLayerRef.current;
    if (!L || !g) return;
    g.clearLayers();
    if (draftVertices.length === 0) return;

    const color =
      draftType === 'RED_ZONE'
        ? '#EF4444'
        : draftType === 'YELLOW_ZONE'
          ? '#D97706'
          : draftType === 'SAFE_ZONE'
            ? '#10B981'
            : '#F4F4F5';

    const latlngs: LeafletNS.LatLngExpression[] = draftVertices.map((p) => [p.lat, p.lng]);
    if (draftVertices.length >= 3) {
      // Live preview auto-generated Yellow Buffer ring while drawing!
      if (draftType === 'RED_ZONE' || draftType === 'SAFE_ZONE') {
        const previewOuter = buildOuterBufferPolygon(draftVertices, 12);
        L.polygon(
          previewOuter.map((p) => [p.lat, p.lng]),
          { color: '#D97706', weight: 1.5, fillColor: '#D97706', fillOpacity: 0.14, dashArray: '5 5' }
        ).addTo(g);
      } else if (draftType === 'PLAY_BOUNDARY') {
        const strip = buildInnerWarningStripRing(draftVertices, 10);
        L.polygon(
          [
            strip.outer.map((p): [number, number] => [p.lat, p.lng]),
            strip.inner.map((p): [number, number] => [p.lat, p.lng]),
          ],
          { color: '#D97706', weight: 1, fillColor: '#D97706', fillOpacity: 0.14, dashArray: '4 5' }
        ).addTo(g);
      }
      L.polygon(latlngs, {
        color,
        weight: 2.5,
        fillColor: color,
        fillOpacity: 0.28,
        dashArray: '6 4',
      }).addTo(g);
    } else if (draftVertices.length === 2) {
      L.polyline(latlngs, { color, weight: 2, dashArray: '4 4' }).addTo(g);
    }

    draftVertices.forEach((pt, idx) => {
      const icon = L.divIcon({
        className: '',
        html: `<div style="width:18px;height:18px;background:#09090B;border:2px solid ${color};color:#F4F4F5;font:700 9px monospace;display:flex;align-items:center;justify-content:center;">${idx + 1}</div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      });
      const mk = L.marker([pt.lat, pt.lng], { icon, draggable: true }).addTo(g);
      mk.on('dragend', () => {
        const ll = mk.getLatLng();
        onMoveRef.current(idx, {
          lat: Math.round(ll.lat * 1e6) / 1e6,
          lng: Math.round(ll.lng * 1e6) / 1e6,
        });
      });
    });
  }, [draftVertices, draftType]);

  return (
    <div
      ref={containerRef}
      className="relative z-0 h-[420px] w-full cursor-crosshair overflow-hidden border border-hairline bg-obsidian"
    />
  );
}
