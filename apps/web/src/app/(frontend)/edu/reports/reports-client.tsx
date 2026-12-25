'use client';

import { useTranslations } from 'next-intl';
import { ReportsListScreen } from '@/components/question-reports/reports-list-screen';
import { CollectionPageHeader } from '@/components/shared/collection-page-header';
import { FirstVisitHint } from '@/components/shared/first-visit-hint';

export default function ReportsClient() {
  const t = useTranslations('QuestionReports');

  return (
    <div className="space-y-6">
      <CollectionPageHeader title={t('page_title')} />
      <FirstVisitHint id="edu_reports" />
      <ReportsListScreen basePath="/edu" />
    </div>
  );
}
