import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { verifyAdminAuth } from '@/lib/auth';
import { csvEscape } from '@/lib/cn';
import type { AuditLogDoc } from '@/types/game';

export async function GET(req: Request) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const snap = await getAdminDb()
    .collection('audit_log')
    .orderBy('timestampMs', 'desc')
    .limit(2000)
    .get();

  const header = [
    'timestamp_iso',
    'log_id',
    'action',
    'actor_role',
    'actor_label',
    'subject_player_id',
    'target_player_id',
    'public_event_id',
    'metadata_json',
  ].join(',');

  const lines = snap.docs.map((d) => {
    const log = d.data() as AuditLogDoc;
    return [
      csvEscape(new Date(log.timestampMs).toISOString()),
      csvEscape(log.logId),
      csvEscape(log.action),
      csvEscape(log.actorRole),
      csvEscape(log.actorLabel),
      csvEscape(log.subjectPlayerId ?? ''),
      csvEscape(log.targetPlayerId ?? ''),
      csvEscape(log.publicEventId ?? ''),
      csvEscape(JSON.stringify(log.metadata ?? {})),
    ].join(',');
  });

  const csv = [header, ...lines].join('\n');
  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="blackout-audit-pravah2027-${Date.now()}.csv"`,
    },
  });
}
