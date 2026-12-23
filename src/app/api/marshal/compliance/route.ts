import { NextResponse, type NextRequest } from 'next/server';
import { verifyMarshalOrAdminAuth } from '@/lib/auth';
import { listComplianceReportViews } from '@/lib/compliance-service';

/**
 * Marshal queue lists OPEN and WARNED reports with masked reporter identity.
 */
export async function GET(req: NextRequest) {
  const auth = await verifyMarshalOrAdminAuth(req);
  if (!auth.ok) return auth.response;

  try {
    const reports = await listComplianceReportViews({
      includeReporter: false,
      statuses: ['OPEN', 'WARNED'],
    });
    return NextResponse.json({
      ok: true,
      reports,
      openCount: reports.filter((r) => r.status === 'OPEN').length,
    });
  } catch (err) {
    console.error('[api/marshal/compliance]', err);
    return NextResponse.json(
      { error: 'Failed to load compliance reports.' },
      { status: 500 }
    );
  }
}
