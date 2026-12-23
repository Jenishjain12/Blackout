import { NextResponse, type NextRequest } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { listComplianceReportViews } from '@/lib/compliance-service';
import type { ComplianceStatus } from '@/types/game';

export async function GET(req: NextRequest) {
  const auth = await verifyAdminAuth(req);
  if (!auth.ok) return auth.response;

  const statusParam = (req.nextUrl.searchParams.get('status') || 'ALL').toUpperCase();
  let statuses: ComplianceStatus[] | undefined;
  if (statusParam === 'OPEN') statuses = ['OPEN'];
  else if (statusParam === 'WARNED') statuses = ['WARNED'];
  else if (statusParam === 'RESOLVED') {
    statuses = ['RESOLVED_DISMISSED', 'RESOLVED_DQ', 'RESOLVED_FORFEIT_TAG'];
  }

  try {
    const all = await listComplianceReportViews({ includeReporter: true });
    const filtered = statuses
      ? all.filter((r) => statuses!.includes(r.status))
      : all;

    return NextResponse.json({
      ok: true,
      reports: filtered,
      counts: {
        all: all.length,
        open: all.filter((r) => r.status === 'OPEN').length,
        warned: all.filter((r) => r.status === 'WARNED').length,
        resolved: all.filter((r) => r.status.startsWith('RESOLVED_')).length,
      },
    });
  } catch (err) {
    console.error('[api/admin/compliance]', err);
    return NextResponse.json(
      { error: 'Failed to load compliance queue.' },
      { status: 500 }
    );
  }
}
