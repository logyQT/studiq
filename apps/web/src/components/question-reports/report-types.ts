export interface ReportCore {
  id: string;
  reported_by: string;
  teacher_id: string;
  status: 'open' | 'resolved';
  question: { id: string; content: string; bank_id?: string | null } | null;
  group: { id: string; name: string } | null;
  reporter: { id: string; full_name: string | null; email: string } | null;
  teacher: { id: string; full_name: string | null; email: string } | null;
}

export interface ReportRow extends ReportCore {
  updated_at: string;
  isUnread: boolean;
}
