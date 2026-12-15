/** Staff clock-in/out and attendance history. */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { attendanceApi, type AttendanceRecord } from '@/api/access';
import { errorMessage } from '@/api/client';
import { Badge, Button, Card, Text, toast } from '@/components/ui';
import { useApi } from '@/hooks/useApi';
import { useAuth } from '@/store/auth';
import { useTheme } from '@/theme/ThemeProvider';
import type { StaffCtx } from './shared';

function clock(value: string | null) {
  if (!value) return '—';
  const d = new Date(value.endsWith('Z') ? value : value + 'Z');
  return Number.isNaN(d.getTime()) ? value : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function day(value: string) {
  const d = new Date(value + 'T00:00:00');
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
}
export function AttendanceTab({ ctx, refreshKey }: { ctx: StaffCtx; refreshKey: number }) {
  const { colors, radius } = useTheme();
  const session = useAuth((s) => s.session);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const history = useApi(() => attendanceApi.history(), [refreshKey, reload]);
  const records = history.data ?? [];
  const active = records.find((r) => !r.clock_out);
  const run = async (action: 'in' | 'out') => {
    setBusy(true);
    try {
      if (action === 'in') await attendanceApi.punchIn();
      else await attendanceApi.punchOut();
      toast.success(action === 'in' ? 'Clocked in successfully' : 'Clocked out successfully');
      setReload((n) => n + 1);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  return (
    <View style={{ gap: 14 }}>
      <Card style={{ gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text variant="bodyStrong">My attendance</Text>
            <Text variant="small" tone="muted">{session?.email ?? 'Signed-in staff member'}</Text>
          </View>
          <Badge label={active ? 'On duty' : 'Off duty'} tone={active ? 'success' : 'neutral'} />
        </View>
        {active ? <Text variant="small" tone="muted">Started today at {clock(active.clock_in)}</Text> : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title="Clock in" onPress={() => void run('in')} disabled={busy || !!active} style={{ flex: 1 }} />
          <Button title="Clock out" onPress={() => void run('out')} disabled={busy || !active} variant="secondary" style={{ flex: 1 }} />
        </View>
        {busy ? <ActivityIndicator color={colors.primary} /> : null}
      </Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text variant="heading">Attendance history</Text>
        <Pressable onPress={refresh} accessibilityRole="button" style={{ padding: 8 }}>
          <Ionicons name="refresh" size={18} color={colors.primary} />
        </Pressable>
      </View>
      {history.loading && !records.length ? <ActivityIndicator color={colors.primary} /> : null}
      {history.error ? <Text tone="danger">{errorMessage(history.error)}</Text> : null}
      {!history.loading && !records.length ? (
        <Card><Text tone="muted">No attendance records yet. Clock in to create your first record.</Text></Card>
      ) : records.map((r) => (
        <Card key={r.id} style={{ gap: 7 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <Text variant="bodyStrong">{day(r.work_date)}</Text>
            <Badge label={r.status === 'present' ? 'Present' : r.status} tone="success" />
          </View>
          <View style={{ flexDirection: 'row', gap: 18 }}>
            <Text variant="small" tone="muted">In  <Text variant="small" tone="default">{clock(r.clock_in)}</Text></Text>
            <Text variant="small" tone="muted">Out  <Text variant="small" tone="default">{clock(r.clock_out)}</Text></Text>
          </View>
        </Card>
      ))}
    </View>
  );
}
