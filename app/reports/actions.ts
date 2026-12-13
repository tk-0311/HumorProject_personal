'use server';

import { cookies } from 'next/headers';
import { createClient } from '@/utils/supabase/server';
import { measurePersonalAction } from '@/lib/telemetry';
import { contentReportError, parseContentReportInput, parseContentReportReceipt, type ContentReportResult } from '@/lib/content-reports';

export async function submitContentReport(value: unknown): Promise<ContentReportResult> {
  return measurePersonalAction('reports.create', async () => {
    const input = parseContentReportInput(value);
    if (!input) return { error: 'Choose a report reason and keep additional details under 1000 characters.' };

    const supabase = createClient(await cookies());
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return { error: 'Please log in to report content.' };

    const { data, error } = await supabase.rpc('submit_content_report', {
      p_target_type: input.targetType,
      p_target_id: input.targetId,
      p_reason: input.reason,
      p_details: input.details,
    });
    if (error) return { error: contentReportError(error.code) };
    const report = parseContentReportReceipt(data);
    if (!report) return { error: 'Your report could not be confirmed. Please try again.' };
    return { error: '', report };
  });
}
