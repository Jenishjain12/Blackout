'use client';

import { useMemo, useState } from 'react';
import { AlertOctagon, EyeOff, UserX } from 'lucide-react';
import type { AdminLoopNode, SectorDoc } from '@/types/game';
import { cn } from '@/lib/cn';

interface LoopGraphAdminProps {
  nodes: AdminLoopNode[];
  sectors: SectorDoc[];
  onDisqualify: (playerId: string, displayName: string) => void;
}

/**
 * Secret Admin-Only Circular Directed Graph Visualizer (`A → B → C`).
 * Explicitly badged DO NOT PROJECT so coordinators never show it on the LED wall.
 */
export function LoopGraphAdmin({
  nodes,
  sectors,
  onDisqualify,
}: LoopGraphAdminProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const sectorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sectors) map.set(s.id, s.name);
    return map;
  }, [sectors]);

  // Order nodes cleanly by following targetId edges so the cycle draws as a smooth ring
  const orderedNodes = useMemo(() => {
    if (nodes.length === 0) return [];
    const byId = new Map(nodes.map((n) => [n.playerId, n]));
    const visited = new Set<string>();
    const ring: AdminLoopNode[] = [];

    for (const start of nodes) {
      if (visited.has(start.playerId)) continue;
      let cursor: AdminLoopNode | undefined = start;
      while (cursor && !visited.has(cursor.playerId)) {
        visited.add(cursor.playerId);
        ring.push(cursor);
        cursor = cursor.targetId ? byId.get(cursor.targetId) : undefined;
      }
    }
    return ring;
  }, [nodes]);

  const byId = useMemo(() => new Map(nodes.map((n) => [n.playerId, n])), [nodes]);
  const selected = selectedId ? byId.get(selectedId) ?? null : orderedNodes[0] ?? null;

  const size = 640;
  const cx = size / 2;
  const cy = size / 2;
  const radius = Math.min(230, Math.max(150, orderedNodes.length * 10));

  const positions = useMemo(() => {
    const map = new Map<string, { x: number; y: number; angle: number }>();
    const n = orderedNodes.length || 1;
    orderedNodes.forEach((node, idx) => {
      const angle = (idx / n) * Math.PI * 2 - Math.PI / 2;
      map.set(node.playerId, {
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
        angle,
      });
    });
    return map;
  }, [orderedNodes, cx, cy, radius]);

  return (
    <div className="flex flex-col gap-4">
      {/* Mandatory Anti-Leak Warning Banner */}
      <div className="flex items-center justify-between gap-3 border border-crimson/60 bg-crimson/10 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <EyeOff className="h-4 w-4 shrink-0 text-crimson-bright" />
          <span className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-crimson-bright">
            ADMIN EYES ONLY — DO NOT PROJECT OR SCREEN-SHARE
          </span>
        </div>
        <span className="tabular font-mono text-[11px] text-titanium">
          {orderedNodes.length} ACTIVE NODES
        </span>
      </div>

      {orderedNodes.length === 0 ? (
        <div className="border border-hairline bg-graphite p-10 text-center">
          <AlertOctagon className="mx-auto h-7 w-7 text-muted" />
          <p className="mt-3 font-mono text-xs uppercase tracking-wider text-titanium">
            No active target loop yet
          </p>
          <p className="mt-1 text-xs text-muted">
            Check in at least 2 players (or seed Demo Mode) and click &quot;Build Closed Loop&quot;.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          {/* Circular Directed Cycle SVG */}
          <div className="overflow-hidden border border-hairline bg-obsidian p-2">
            <svg
              viewBox={`0 0 ${size} ${size}`}
              className="mx-auto block h-auto max-h-[560px] w-full max-w-[560px]"
            >
              <defs>
                <marker
                  id="arrow-dim"
                  markerWidth="7"
                  markerHeight="7"
                  refX="6"
                  refY="3.5"
                  orient="auto"
                >
                  <polygon points="0 0, 7 3.5, 0 7" fill="#3F3F46" />
                </marker>
                <marker
                  id="arrow-crimson"
                  markerWidth="8"
                  markerHeight="8"
                  refX="6"
                  refY="4"
                  orient="auto"
                >
                  <polygon points="0 0, 8 4, 0 8" fill="#EF4444" />
                </marker>
                <marker
                  id="arrow-amber"
                  markerWidth="8"
                  markerHeight="8"
                  refX="6"
                  refY="4"
                  orient="auto"
                >
                  <polygon points="0 0, 8 4, 0 8" fill="#F59E0B" />
                </marker>
              </defs>

              <circle
                cx={cx}
                cy={cy}
                r={radius}
                fill="none"
                stroke="#18181B"
                strokeWidth="1"
                strokeDasharray="4 6"
              />

              {/* Directed Edges */}
              {orderedNodes.map((node) => {
                if (!node.targetId) return null;
                const from = positions.get(node.playerId);
                const to = positions.get(node.targetId);
                if (!from || !to) return null;

                const isOutgoing = selected?.playerId === node.playerId;
                const isIncoming = selected?.playerId === node.targetId;

                const dx = to.x - from.x;
                const dy = to.y - from.y;
                const dist = Math.hypot(dx, dy) || 1;
                const pad = 22;
                const x1 = from.x + (dx / dist) * pad;
                const y1 = from.y + (dy / dist) * pad;
                const x2 = to.x - (dx / dist) * pad;
                const y2 = to.y - (dy / dist) * pad;

                return (
                  <line
                    key={`${node.playerId}->${node.targetId}`}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={
                      isOutgoing ? '#EF4444' : isIncoming ? '#F59E0B' : '#3F3F46'
                    }
                    strokeWidth={isOutgoing || isIncoming ? 2.5 : 1.2}
                    markerEnd={
                      isOutgoing
                        ? 'url(#arrow-crimson)'
                        : isIncoming
                          ? 'url(#arrow-amber)'
                          : 'url(#arrow-dim)'
                    }
                  />
                );
              })}

              {/* Center Telemetry */}
              <text
                x={cx}
                y={cy - 8}
                textAnchor="middle"
                fill="#71717A"
                fontSize="11"
                fontFamily="var(--font-jetbrains-mono), monospace"
                letterSpacing="2"
              >
                CLOSED CYCLE
              </text>
              <text
                x={cx}
                y={cy + 20}
                textAnchor="middle"
                fill="#F4F4F5"
                fontSize="30"
                fontWeight="700"
                fontFamily="var(--font-jetbrains-mono), monospace"
              >
                {orderedNodes.length}
              </text>

              {/* Player Nodes */}
              {orderedNodes.map((node) => {
                const pos = positions.get(node.playerId);
                if (!pos) return null;
                const isSelected = selected?.playerId === node.playerId;
                const isTargetOfSelected = selected?.targetId === node.playerId;
                const isHunterOfSelected = selected?.hunterId === node.playerId;

                let stroke = '#52525B';
                let fill = '#111114';
                if (isSelected) {
                  stroke = '#F4F4F5';
                  fill = '#18181B';
                } else if (isTargetOfSelected) {
                  stroke = '#EF4444';
                } else if (isHunterOfSelected) {
                  stroke = '#F59E0B';
                } else if (node.isPingExposed) {
                  stroke = '#DC2626';
                }

                const labelOffset = 34;
                const lx = cx + Math.cos(pos.angle) * (radius + labelOffset);
                const ly = cy + Math.sin(pos.angle) * (radius + labelOffset);
                const anchor =
                  Math.cos(pos.angle) > 0.25
                    ? 'start'
                    : Math.cos(pos.angle) < -0.25
                      ? 'end'
                      : 'middle';

                return (
                  <g
                    key={node.playerId}
                    onClick={() => setSelectedId(node.playerId)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={pos.x}
                      cy={pos.y}
                      r={isSelected ? 19 : 16}
                      fill={fill}
                      stroke={stroke}
                      strokeWidth={isSelected ? 2.5 : 1.5}
                    />
                    <text
                      x={pos.x}
                      y={pos.y + 4}
                      textAnchor="middle"
                      fill="#F4F4F5"
                      fontSize="10"
                      fontWeight="600"
                      fontFamily="var(--font-jetbrains-mono), monospace"
                    >
                      {String(node.badgeNumber).padStart(2, '0')}
                    </text>
                    {orderedNodes.length <= 36 && (
                      <text
                        x={lx}
                        y={ly + 4}
                        textAnchor={anchor}
                        fill={isSelected ? '#F4F4F5' : '#A1A1AA'}
                        fontSize="10"
                        fontFamily="var(--font-space-grotesk), sans-serif"
                      >
                        {node.displayName.split(' ')[0]}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          {/* Selected Node Inspector */}
          {selected && (
            <div className="flex flex-col gap-4 border border-hairline bg-graphite p-5">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted">
                  NODE INSPECTOR • #{String(selected.badgeNumber).padStart(3, '0')}
                </p>
                <h3 className="mt-1.5 text-xl font-bold text-ink">
                  {selected.displayName}
                </h3>
                <p className="font-mono text-xs text-titanium">
                  {selected.branch} • {selected.year} YEAR
                  {selected.isDemo ? ' • DEMO' : ''}
                </p>
              </div>

              <div className="space-y-2.5 border-y border-hairline py-4 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-amber-bright">
                    HUNTER (INCOMING)
                  </span>
                  <span className="font-medium text-ink">
                    {selected.hunterId
                      ? byId.get(selected.hunterId)?.displayName || '—'
                      : 'None'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-crimson-bright">
                    TARGET (OUTGOING)
                  </span>
                  <span className="font-medium text-ink">
                    {selected.targetId
                      ? byId.get(selected.targetId)?.displayName || '—'
                      : 'None'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    TAGS SCORED
                  </span>
                  <span className="tabular font-mono font-semibold text-ink">
                    {selected.tagsCount}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    LAST SECTOR
                  </span>
                  <span className="text-titanium">
                    {selected.lastSectorId
                      ? sectorNameById.get(selected.lastSectorId) || selected.lastSectorId
                      : 'Unreported'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                    WAVE STATUS
                  </span>
                  <span
                    className={cn(
                      'font-mono text-[10px] uppercase tracking-wider',
                      selected.isPingExposed ? 'text-crimson-bright' : 'text-emerald-bright'
                    )}
                  >
                    {selected.isPingExposed ? 'EXPOSED PING' : 'CONCEALED'}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onDisqualify(selected.playerId, selected.displayName)}
                className="touch-target flex items-center justify-center gap-2 border border-crimson/60 bg-crimson/10 px-4 py-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-crimson-bright transition hover:bg-crimson hover:text-ink"
              >
                <UserX className="h-3.5 w-3.5" />
                DQ & Bridge Loop
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
