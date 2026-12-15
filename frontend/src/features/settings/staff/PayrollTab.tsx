/** Owner-managed salary statements with configurable OT, bonus and deductions. */
import React, { useState } from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { payrollApi, type PayrollEntry } from '@/api/access';
import { errorMessage } from '@/api/client';
import { Badge, Button, Card, Text, toast } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { useTheme } from '@/theme/ThemeProvider';
import type { StaffCtx } from './shared';

export function PayrollTab({ ctx, refreshKey }: { ctx: StaffCtx; refreshKey: number }) {
  const { colors } = useTheme();
  const [staffId, setStaffId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [base, setBase] = useState('');
  const [hours, setHours] = useState('0');
  const [rate, setRate] = useState('0');
  const [bonus, setBonus] = useState('0');
  const [deductions, setDeductions] = useState('0');
  const [currency, setCurrency] = useState('LKR');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const q = useApi(() => payrollApi.list(), [refreshKey, reload]);
  const rows = q.data ?? [];
  const field = { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, color: colors.text, borderRadius: 10, padding: 11, minHeight: 44 } as const;
  const create = async () => {
    if (!staffId.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || !base.trim()) { toast.error('Enter staff ID, dates (YYYY-MM-DD) and base salary'); return; }
    setBusy('create');
    try {
      await payrollApi.create({ staff_id: staffId.trim(), period_start: from, period_end: to, base_salary: base, overtime_hours: hours || '0', overtime_rate: rate || '0', bonus: bonus || '0', deductions: deductions || '0', currency, note: note || undefined });
      toast.success('Payroll statement created'); setReload(n => n + 1);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  const change = async (r: PayrollEntry, status: 'approved' | 'paid') => {
    setBusy(r.id);
    try { await payrollApi.setStatus(r.id, status); toast.success(`Payroll ${status}`); setReload(n => n + 1); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  };
  return <View style={{ gap: 14 }}>
    {ctx.isOwner ? <Card style={{ gap: 9 }}>
      <Text variant="bodyStrong">Create salary / OT statement</Text>
      <Text variant="small" tone="muted">Enter the staff profile ID from the Team list. OT rate and currency are configurable per entry.</Text>
      <TextInput value={staffId} onChangeText={setStaffId} placeholder="Staff ID" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={from} onChangeText={setFrom} placeholder="Period start (YYYY-MM-DD)" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={to} onChangeText={setTo} placeholder="Period end (YYYY-MM-DD)" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={base} onChangeText={setBase} placeholder="Base salary" placeholderTextColor={colors.textSubtle} style={field} keyboardType="decimal-pad" />
      <TextInput value={hours} onChangeText={setHours} placeholder="Overtime hours" placeholderTextColor={colors.textSubtle} style={field} keyboardType="decimal-pad" />
      <TextInput value={rate} onChangeText={setRate} placeholder="OT rate per hour" placeholderTextColor={colors.textSubtle} style={field} keyboardType="decimal-pad" />
      <TextInput value={bonus} onChangeText={setBonus} placeholder="Bonus" placeholderTextColor={colors.textSubtle} style={field} keyboardType="decimal-pad" />
      <TextInput value={deductions} onChangeText={setDeductions} placeholder="Deductions" placeholderTextColor={colors.textSubtle} style={field} keyboardType="decimal-pad" />
      <TextInput value={currency} onChangeText={setCurrency} placeholder="Currency (LKR)" placeholderTextColor={colors.textSubtle} style={field} />
      <TextInput value={note} onChangeText={setNote} placeholder="Note (optional)" placeholderTextColor={colors.textSubtle} style={field} />
      <Button title="Create statement" onPress={() => void create()} disabled={!!busy} />
    </Card> : null}
    <Text variant="h2">Salary & overtime history</Text>
    {q.loading && !rows.length ? <ActivityIndicator color={colors.primary} /> : null}
    {q.error ? <Text tone="danger">{errorMessage(q.error)}</Text> : null}
    {!q.loading && !rows.length ? <Card><Text tone="muted">No salary statements yet.</Text></Card> : rows.map(r =>
      <Card key={r.id} style={{ gap: 7 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text variant="bodyStrong">{r.period_start} – {r.period_end}</Text>
          <Badge label={r.status} tone={r.status === 'paid' ? 'success' : 'neutral'} />
        </View>
        <Text>Base: {r.currency} {r.base_salary}</Text>
        <Text>OT: {r.overtime_hours} h × {r.overtime_rate} = {r.overtime_pay}</Text>
        <Text>Bonus: {r.bonus} · Deductions: {r.deductions}</Text>
        <Text variant="bodyStrong">Net pay: {r.currency} {r.net_pay}</Text>
        {r.note ? <Text variant="small" tone="muted">{r.note}</Text> : null}
        {ctx.isOwner && r.status === 'draft' ? <Button title="Approve" onPress={() => void change(r,'approved')} disabled={!!busy} /> : null}
        {ctx.isOwner && r.status === 'approved' ? <Button title="Mark as paid" onPress={() => void change(r,'paid')} disabled={!!busy} /> : null}
      </Card>
    )}
  </View>;
}
