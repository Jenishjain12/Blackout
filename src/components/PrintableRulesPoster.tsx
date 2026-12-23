'use client';

import { Printer } from 'lucide-react';

const RULES = [
  {
    num: '01',
    title: 'Wristband & Foldable Flap',
    text: 'Wear your wristband snugly on your wrist at all times. Keep the QR/backup code tucked behind the foldable flap until cleanly approached outside a Safe Zone. Removing, covering, or damaging it triggers strikes and disqualification.',
  },
  {
    num: '02',
    title: 'No Props, Contact, or Running',
    text: 'Walk at normal pace only. Zero grabbing, tackling, cornering, blocking doorways, or toy weapons/markers.',
  },
  {
    num: '03',
    title: 'No Human Shields or Non-Player Spies',
    text: 'Friends cannot lock arms or block your badge. Unregistered students may not scout, text locations, or interfere.',
  },
  {
    num: '04',
    title: 'Zero-Tolerance Trackers',
    text: 'AirTags, Bluetooth/GPS trackers, or snooping in personal bags earn instant disqualification.',
  },
  {
    num: '05',
    title: 'Permanent Safe Zones & 5m Buffer',
    text: 'Classrooms, labs, Gyandan Resource Centre (library), washrooms, medical room, and restricted admin blocks are permanently safe. BOTH FEET INSIDE counts as safe; doorways/stairwells carry a 5m no-ambush buffer.',
  },
  {
    num: '06',
    title: 'Camping & Blackout Wave Check-Ins',
    text: 'Every Blackout Wave requires an outdoor checkpoint scan (+ live rotating PIN if stationed). Missing 1 wave exposes your broad sector; missing 2 consecutive waves risks disqualification.',
  },
  {
    num: '07',
    title: 'Dead-Phone Rule',
    text: "Eliminations verify strictly on the hunter's phone — a target's dead battery or Airplane Mode does NOT block a valid physical scan or backup code entry.",
  },
  {
    num: '08',
    title: 'Disputes, Kill-Farming & Fair Play',
    text: 'Disputes never pause the entire game. Deliberately throwing tags to farm Top Hunter disqualifies both players from awards. Probing, scripting, or attacking the web app earns instant DQ.',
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
