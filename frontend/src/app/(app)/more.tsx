import React, { useState } from 'react';
import { Image, View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Card, ListRow, Screen, StatusPill, Text, toast } from '@/components/ui';
import { initials, useNavBadges, useNavItems } from '@/components/nav/AppNav';
import { splitBottomBar } from '@/components/nav/navItems';
import { useAccessLine } from '@/components/nav/shellStatus';
import { ROLE_LABEL } from '@/features/settings/sections';
import { useAuth } from '@/store/auth';
import { useData } from '@/store/data';
import { useNet } from '@/lib/sync';
import { useOutbox } from '@/store/outbox';
import { signOut } from '@/lib/signOut';
import { useTheme } from '@/theme/ThemeProvider';
import { authApi } from '@/api/endpoints';
import { errorMessage } from '@/api/client';
import { promptTop, TopDialogHost } from '@/features/catalog/dialogs';

/** Phone-only overflow page: the sections that don't fit in the bottom bar, who is signed in and the quiet subscription status. */
export default function MoreScreen() {
  const { colors } = useTheme();
  const switchBusiness = useAuth((s) => s.switchBusiness);
  const createBusiness = useAuth((s) => s.createBusiness);
  const [businessChoices, setBusinessChoices] = useState<{ tenant_id: string; business_name: string; role: string; active: boolean }[] | null>(null);
  const [pendingBusinessName, setPendingBusinessName] = useState<string | null>(null);

  const chooseBusiness = async () => {
    try {
      const businesses = (await authApi.businesses()).filter((b) => b.active);
      if (!businesses.length) return toast.info('No active businesses are linked to this account yet.');
      setBusinessChoices(businesses);
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const addBusiness = async () => {
    const name = await promptTop({ title: 'Add new business', label: 'Business name', placeholder: 'Enter business name', confirmLabel: 'Create business', maxLength: 100 });
    if (!name) return;
    setPendingBusinessName(name);
  };
  const session = useAuth((s) => s.session);
  const businessName = useData((s) => s.settings?.business_name) ?? session?.businessName ?? 'Your business';
  const items = useNavItems();
  const badges = useNavBadges();
  const accessLine = useAccessLine();
  const online = useNet((s) => s.online && s.serverReachable);
  const pending = useOutbox((s) => s.queue.length);
  const { more } = splitBottomBar(items);
  const who = session?.fullName ?? session?.email ?? 'Signed in';

  return (
    <Screen title="More">
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {session?.profilePhoto ? (
          <Image source={{ uri: session.profilePhoto }} style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: colors.surfaceSunken }} />
        ) : (
          <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
            <Text variant="bodyStrong" color={colors.primarySoftText}>{initials(who)}</Text>
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text variant="bodyStrong" numberOfLines={1}>{who}</Text>
          <Text variant="small" tone="muted" numberOfLines={1}>{businessName}{session?.role ? ` · ${ROLE_LABEL[session.role]}` : ''}</Text>
          <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
            <Badge label={`${online ? 'Online' : 'Offline'}${pending ? ` · ${pending} to sync` : ''}`} tone={online ? 'success' : 'warning'}
              icon={online ? 'cloud-done-outline' : 'cloud-offline-outline'} />
            {accessLine ? <StatusPill status={accessLine.status} label={accessLine.label} /> : null}
          </View>
        </View>
      </Card>
      {more.length ? (
        <Card padded={false} style={{ padding: 6 }}>
          {more.map((item) => {
            const count = badges[item.route] ?? 0;
            return (
              <ListRow key={item.route} title={item.label} icon={item.icon} onPress={() => router.navigate(item.href as never)}
                subtitle={count ? (item.route === 'watch' ? `${count} new answer${count === 1 ? '' : 's'} from BIZsuit` : `${count} new`) : undefined}
                right={count ? <Badge label={String(count)} tone="danger" /> : undefined} />
            );
          })}
        </Card>
      ) : null}
      <Card padded={false} style={{ padding: 6 }}>
        <ListRow title="Owner Profile" subtitle="Add or change your profile photo" icon="person-circle-outline" onPress={() => router.push('/settings/profile' as never)} />
        <ListRow title="Switch Business" subtitle="Open another business linked to this account" icon="swap-horizontal-outline" onPress={() => void chooseBusiness()} />
        {session?.role === 'owner' ? <ListRow title="Add New Business" subtitle="Create a separate business under this account" icon="add-circle-outline" onPress={() => void addBusiness()} /> : null}
      </Card>
      {pendingBusinessName ? (
        <Card padded={false} style={{ padding: 6 }}>
          <ListRow title={`Choose type for ${pendingBusinessName}`} subtitle="The new business will have its own separate data" icon="business-outline" />
          {([['restaurant', 'Restaurant'], ['retail', 'Retail shop'], ['cafe', 'Cafe'], ['cloud_kitchen', 'Cloud kitchen']] as const).map(([type, label]) => (
            <ListRow key={type} title={label} icon="storefront-outline" onPress={() => {
              const name = pendingBusinessName;
              setPendingBusinessName(null);
              void createBusiness(name, type).then(() => toast.success('New business created')).catch((e) => toast.error(errorMessage(e)));
            }} />
          ))}
          <ListRow title="Cancel" icon="close-outline" onPress={() => setPendingBusinessName(null)} />
        </Card>
      ) : null}
      {businessChoices ? (
        <Card padded={false} style={{ padding: 6 }}>
          <ListRow title="Choose a business" subtitle="Your businesses keep separate data" icon="business-outline" />
          {businessChoices.map((b) => (
            <ListRow key={b.tenant_id} title={b.business_name} subtitle={b.role}
              right={b.tenant_id === session?.tenantId ? <Badge label="Current" tone="success" /> : undefined}
              onPress={() => { if (b.tenant_id === session?.tenantId) { setBusinessChoices(null); return; } void switchBusiness(b.tenant_id).then(() => setBusinessChoices(null)).catch((e) => toast.error(errorMessage(e))); }} />
          ))}
          <ListRow title="Close" icon="close-outline" onPress={() => setBusinessChoices(null)} />
        </Card>
      ) : null}
      <Card padded={false} style={{ padding: 6 }}>
        <ListRow title="Sign out" subtitle={session?.email ?? undefined} icon="log-out-outline" danger onPress={() => void signOut()} />
      </Card>
      <TopDialogHost />
    </Screen>
  );
}
