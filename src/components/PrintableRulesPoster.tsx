'use client';

import { Printer } from 'lucide-react';

const RULES = [
  {
    num: '01',
    title: 'Dual-Sided Numbered Bibs (Front & Back)',
    text: 'Fasten BOTH your FRONT and BACK matte numbered bibs (BLK-001–BLK-120) flat and unobstructed over your outermost layer or backpack using all 4 safety pins. Covering bibs, wearing masks to hide identity, or damaging bibs carries instant DQ.',
  },
  {
    num: '02',
    title: 'Free-For-All Photo-Tag (3–10m, Zero Contact)',
    text: 'Every active player can eliminate any other active player using the live in-app camera (~3–10m range). Gallery uploads are blocked. No grabbing, running in corridors, or physical contact. All captures are timestamped by the server and verified by the Review Desk.',
  },
  {
    num: '03',
    title: 'Zero Physical Contact',
    text: 'Stay stealthy and scan cleanly from behind (~0.5–1.5m). No grabbing shoulders, pulling shirts/bags, running in corridors, or bringing props/weapons.',
  },
  {
    num: '04',
    title: 'Blackout Wave Manhunt Radar',
    text: 'Between waves, target locations stay completely dark. When a Blackout Wave triggers, your location lights up live for your assigned hunter until the wave ends — then vanishes again. Move smart, use outdoor cover, and remember last seen paths.',
  },
  {
    num: '05',
    title: 'Two-Layer Zone Rule (Yellow Warning → Inner Elimination)',
    text: 'Red Zones, No-Entry Safe Zones (classrooms, labs, the Gyandan Resource Centre library, washrooms), and outside the Play Boundary cause immediate elimination. Every restricted zone is wrapped by an outer Yellow Warning Zone (~12m) — stepping in starts a 20-second exit countdown. Exit cleanly before it hits zero to survive; stay inside past zero (or cross straight into the Red/Safe core) and you are eliminated. Re-entering quickly resumes your remaining time.',
  },
  {
    num: '06',
    title: 'Zero-Tolerance Tech Rules',
    text: 'Live camera scan only (no zoomed photo-of-screen scanning, no AirTags/Bluetooth/GPS trackers, no account sharing, and no probing the web app). Violations earn instant DQ.',
  },
  {
    num: '07',
    title: 'Dead-Phone & Fair Play Rule',
    text: "Eliminations verify strictly on the hunter's phone — a target's dead battery does not block a valid back QR scan. Disputes never pause the whole game. Deliberately throwing tags to farm Top Hunter disqualifies both players.",
  },
  {
    num: '08',
    title: 'Confidential Compliance Photos',
    text: 'To verify missing or covered back QR placards, hunters or Marshals may snap a back-angle photo strictly outdoors (no faces or private rooms). Photos are visible only to Event Control during the event and deleted after Pravah 2027. Taking photos in washrooms or restricted rooms results in immediate DQ.',
  },
  {
    num: '09',
    title: 'Live Device Rule (5-Min Limit)',
    text: 'Keep your phone online, GPS enabled, and BLACKOUT open during active rounds. Turning off Location, disconnecting Internet, or closing the app starts a 5-minute recovery countdown—failing to restore connection/GPS before zero results in elimination. If your phone battery dies, visit a Marshal immediately for a phone-swap exemption.',
  },
];

export function PrintableRulesPoster() {
  return (
    <div className="flex flex-col gap-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 border border-hairline bg-graphite p-4">
        <div>
          <p className="font-mono text-xs font-semibold uppercase tracking-[0.16em] text-ink">
            A4 Rules & Anti-Cheat Poster
          </p>
          <p className="mt-1 text-xs text-muted">
            Post at the registration desk, briefing stage, and main ground hub so every participant sees the exact rules.
          </p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="touch-target inline-flex items-center gap-2 bg-ink px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-obsidian hover:bg-titanium"
        >
          <Printer className="h-4 w-4" />
          Print Rules Poster
        </button>
      </div>

      <div
        className="print-page-break print-avoid-break flex flex-col justify-between border-2 border-black bg-white p-8 text-[#09090B]"
        style={{ minHeight: '260mm' }}
      >
        <div className="border-b-2 border-black pb-4 text-center">
          <p className="font-mono text-xs font-bold uppercase tracking-[0.28em] text-black/70">
            BLACKOUT // PRAVAH 2027 • SKIT JAIPUR
          </p>
          <h2 className="mt-2 text-4xl font-bold tracking-tight text-black">
            OFFICIAL RULES & ANTI-CHEAT CHARTER
          </h2>
        </div>

        <ol className="my-6 grid grid-cols-1 gap-4">
          {RULES.map((r) => (
            <li
              key={r.num}
              className="flex items-start gap-4 border border-black/30 p-3.5"
            >
              <span className="font-mono text-lg font-bold text-[#DC2626]">
                {r.num}
              </span>
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wide text-black">
                  {r.title}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-black/80">
                  {r.text}
                </p>
              </div>
            </li>
          ))}
        </ol>

        <div className="border-t-2 border-black pt-3 text-center font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-black">
          NEED HELP? FIND ANY VOLUNTEER MARSHAL • NO RUNNING • NO PHYSICAL CONTACT
        </div>
      </div>
    </div>
  );
}
