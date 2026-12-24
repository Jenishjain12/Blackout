import { NextResponse, type NextRequest } from 'next/server';
import { verifyAdminAuth } from '@/lib/auth';
import { listComplianceReportViews } from '@/lib/compliance-service';
import { DEFAULT_COMPLIANCE_SETTINGS } from '@/lib/evidence-validator';
import { getOrInitGameState } from '@/lib/server-game';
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
    const [all, gs] = await Promise.all([
      listComplianceReportViews({ includeReporter: true }),
      getOrInitGameState(),
    ]);
    const filtered = statuses
      ? all.filter((r) => statuses!.includes(r.status))
      : all;

    const evidenceReports = all.filter((r) => Boolean(r.hasEvidencePhoto));
    const evidenceTotalBytes = evidenceReports.reduce(
      (sum, r) => sum + (r.evidenceByteSize ?? 0),
      0
    );

    return NextResponse.json({
      ok: true,
      reports: filtered,
      counts: {
        all: all.length,
        open: all.filter((r) => r.status === 'OPEN').length,
        warned: all.filter((r) => r.status === 'WARNED').length,
        resolved: all.filter((r) => r.status.startsWith('RESOLVED_')).length,
        evidencePhotos: evidenceReports.length,
        evidenceTotalBytes,
      },
      complianceSettings: {
        ...DEFAULT_COMPLIANCE_SETTINGS,
        ...(gs.complianceSettings ?? {}),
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
