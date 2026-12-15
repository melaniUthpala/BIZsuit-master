/** Staff leave requests and owner approval inbox. */
import React, { useState } from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { leaveApi, type LeaveRequest } from '@/api/access';
import { errorMessage } from '@/api/client';
import { Badge, Button, Card, Text, toast } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { useTheme } from '@/theme/ThemeProvider';
import type { StaffCtx } from './shared';

export function LeaveTab({ ctx, refreshKey }: { ctx: StaffCtx; refreshKey: number }) {
  const { colors } = useTheme();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [kind, setKind] = useState('annual');
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const q = useApi(() => leaveApi.list(), [refreshKey, reload]);
  const rows = q.data ?? [];
  const refresh = () => setReload((n) => n + 1);
  const field = { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, color: colors.text, borderRadius: 10, padding: 11, minHeight: 44 } as const;
  const submit = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) { toast.error('Enter dates in YYYY-MM-DD format'); return; }
    setBusy('create');
    try { await leaveApi.create({ start_date: start, end_date: end, leave_type: kind, reason: reason.trim() || undefined }); toast.success('Leave request submitted'); setStart(''); setEnd(''); setReason(''); refresh(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const review = async (row: LeaveRequest, status: 'approved' | 'rejected') => {
    setBusy(row.id);
    try { await leaveApi.review(row.id, status, reviewNote[row.id]); toast.success(`Leave ${status}`); refresh(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  return <View style={{ gap: 14 }}>
    <Card style={{ gap: 10 }}>
      <Text variant="bodyStrong">Request leave</Text>
      <Text variant="small" tone="muted">Enter dates in YYYY-MM-DD format. The owner reviews requests.</Text>
      <TextInput value={start} onChangeText={setStart} placeholder="Start date (YYYY-MM-DD)" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={end} onChangeText={setEnd} placeholder="End date (YYYY-MM-DD)" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={kind} onChangeText={setKind} placeholder="Leave type (annual, sick, unpaid...)" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={reason} onChangeText={setReason} placeholder="Reason (optional)" placeholderTextColor={colors.textSubtle} style={[field, { minHeight: 76 }]} multiline />
      <Button title="Submit request" onPress={() => void submit()} disabled={!!busy || !start || !end || !kind.trim()} />
    </Card>
    <Text variant="h2">{ctx.isOwner ? 'Leave requests to review' : 'My leave requests'}</Text>
    {q.loading && !rows.length ? <ActivityIndicator color={colors.primary} /> : null}
    {q.error ? <Text tone="danger">{errorMessage(q.error)}</Text> : null}
    {!q.loading && !rows.length ? <Card><Text tone="muted">No leave requests found.</Text></Card> : rows.map((r) =>
      <Card key={r.id} style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text variant="bodyStrong">{r.start_date} → {r.end_date}</Text>
          <Badge label={r.status} tone={r.status === 'approved' ? 'success' : r.status === 'rejected' ? 'danger' : 'warning'} />
        </View>
        <Text variant="small" tone="muted">{r.leave_type} · Staff {r.staff_id.slice(0, 8)}</Text>
        {r.reason ? <Text>{r.reason}</Text> : null}
        {r.review_note ? <Text variant="small" tone="muted">Review note: {r.review_note}</Text> : null}
        {ctx.isOwner && r.status === 'pending' ? <>
          <TextInput value={reviewNote[r.id] ?? ''} onChangeText={(v) => setReviewNote((old) => ({ ...old, [r.id]: v }))} placeholder="Review note (optional)" placeholderTextColor={colors.textSubtle} style={field} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Approve" onPress={() => void review(r, 'approved')} disabled={!!busy} style={{ flex: 1 }} />
            <Button title="Reject" variant="secondary" onPress={() => void review(r, 'rejected')} disabled={!!busy} style={{ flex: 1 }} />
          </View>
        </> : null}
      </Card>
    )}
  </View>;
}
