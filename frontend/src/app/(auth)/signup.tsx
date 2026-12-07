import React, { useState } from 'react';
import { Image, Platform, Pressable, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Ionicons } from '@expo/vector-icons';
import { Link, router } from 'expo-router';
import { AuthLayout } from '@/components/AuthLayout';
import { ServerField } from '@/components/ServerField';
import { Button, Input, Text } from '@/components/ui';
import { useAuth } from '@/store/auth';
import { errorMessage } from '@/api/client';
import { useTheme } from '@/theme/ThemeProvider';
import type { BusinessType } from '@/api/types';

const TYPES: { value: BusinessType; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { value: 'restaurant', label: 'Restaurant', icon: 'restaurant-outline' },
  { value: 'cafe', label: 'Café / QSR', icon: 'cafe-outline' },
  { value: 'cloud_kitchen', label: 'Cloud kitchen', icon: 'bicycle-outline' },
  { value: 'retail', label: 'Retail store', icon: 'storefront-outline' },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function SignupScreen() {
  const { colors, radius } = useTheme();
  const register = useAuth((s) => s.register);
  const [form, setForm] = useState({ vendor_name: '', owner_name: '', email: '', phone: '', password: '' });
  const [type, setType] = useState<BusinessType>('restaurant');
  const [agreed, setAgreed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [profilePhoto, setProfilePhoto] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const set = (key: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [key]: v }));

  const chooseProfilePhoto = async (source: 'camera' | 'gallery') => {
    try {
      setPhotoBusy(true);
      let asset: ImagePicker.ImagePickerAsset | undefined;
      if (source === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) { setServerError('Camera permission is needed. You can choose a photo from your gallery instead.'); return; }
        const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 });
        if (!result.canceled) asset = result.assets[0];
      } else {
        const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
        if (!result.canceled) asset = result.assets[0];
      }
      if (!asset) return;
      const rendered = await ImageManipulator.manipulate(asset.uri).resize(asset.width >= asset.height ? { width: 512 } : { height: 512 }).renderAsync();
      const saved = await rendered.saveAsync({ compress: 0.72, format: SaveFormat.JPEG, base64: true });
      if (!saved.base64) throw new Error('Could not prepare this photo. Please choose another image.');
      const dataUrl = `data:image/jpeg;base64,${saved.base64}`;
      if (dataUrl.length > 700_000) throw new Error('Please choose a smaller photo.');
      setProfilePhoto(dataUrl);
      setServerError(null);
    } catch (e) { setServerError(errorMessage(e)); }
    finally { setPhotoBusy(false); }
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (form.vendor_name.trim().length < 2) e.vendor_name = 'Enter your business name';
    if (!EMAIL_RE.test(form.email.trim())) e.email = 'Enter a valid email address';
    const digits = form.phone.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 10) e.phone = 'Enter a valid Sri Lankan mobile number';
    if (form.password.length < 8) e.password = 'Use at least 8 characters';
    if (!agreed) e.agreed = 'Please accept the privacy policy to continue';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = async () => {
    if (!validate()) return;
    setBusy(true);
    setServerError(null);
    try {
      await register({
        vendor_name: form.vendor_name.trim(), owner_name: form.owner_name.trim() || undefined, email: form.email.trim().toLowerCase(),
        phone: `+94${form.phone.replace(/\D/g, '').replace(/^0/, '')}`, password: form.password, business_type: type, profile_photo: profilePhoto,
      });
      router.replace('/');
    } catch (e) {
      setServerError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <View style={{ gap: 6 }}>
        <Text variant="h1">Create your business</Text>
        <Text tone="muted">Free to start. Set up your menu in minutes.</Text>
      </View>

      <View style={{ gap: 8 }}>
        <Text variant="smallStrong" tone="muted">What do you run?</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {TYPES.map((t) => {
            const active = t.value === type;
            return (
              <Pressable key={t.value} onPress={() => setType(t.value)} accessibilityRole="radio" accessibilityState={{ checked: active }}
                style={[{ flexBasis: '47%', flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderWidth: 1.5, borderRadius: radius.md,
                  borderColor: active ? colors.primary : colors.border, backgroundColor: active ? colors.primarySoft : colors.surface },
                  Platform.OS === 'web' && ({ cursor: 'pointer' } as any)]}>
                <Ionicons name={t.icon} size={18} color={active ? colors.primary : colors.textMuted} />
                <Text variant="smallStrong" color={active ? colors.primarySoftText : colors.text}>{t.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <Input label="Business name" required value={form.vendor_name} onChangeText={set('vendor_name')} error={errors.vendor_name} placeholder="e.g. Green Leaf Cafe" icon="business-outline" />
      <Input label="Your name" value={form.owner_name} onChangeText={set('owner_name')} placeholder="Owner name" icon="person-outline" autoComplete="name" />

      <View style={{ gap: 10 }}>
        <Text variant="smallStrong" tone="muted">Profile photo (optional)</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          {profilePhoto ? (
            <Image source={{ uri: profilePhoto }} style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: colors.surfaceSunken }} />
          ) : (
            <View style={{ width: 68, height: 68, borderRadius: 34, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
              <Ionicons name="person-outline" size={28} color={colors.primarySoftText} />
            </View>
          )}
          <View style={{ flex: 1, gap: 6 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button title="Choose photo" size="sm" variant="secondary" icon="image-outline" onPress={() => chooseProfilePhoto('gallery')} loading={photoBusy} />
              <Button title="Take photo" size="sm" variant="secondary" icon="camera-outline" onPress={() => chooseProfilePhoto('camera')} disabled={photoBusy} />
            </View>
            {profilePhoto ? <Pressable onPress={() => setProfilePhoto(null)}><Text variant="caption" tone="danger">Remove photo</Text></Pressable> : null}
            <Text variant="caption" tone="subtle">You can skip this and add a photo later.</Text>
          </View>
        </View>
      </View>
      <Input label="Email" required value={form.email} onChangeText={set('email')} error={errors.email} keyboardType="email-address" autoCapitalize="none" autoComplete="email" icon="mail-outline" />
      <Input label="Mobile number" required value={form.phone} onChangeText={(v) => set('phone')(v.replace(/[^0-9]/g, '').slice(0, 10))} error={errors.phone} keyboardType="phone-pad" autoComplete="tel-national" prefix="🇱🇰 +94" placeholder="0787777777" hint="Enter your number only; +94 is added automatically." />
      <Input label="Password" required value={form.password} onChangeText={set('password')} error={errors.password} secureTextEntry autoComplete="new-password" hint="At least 8 characters" icon="lock-closed-outline" />

      <Pressable onPress={() => setAgreed((a) => !a)} accessibilityRole="checkbox" accessibilityState={{ checked: agreed }} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
        <Ionicons name={agreed ? 'checkbox' : 'square-outline'} size={22} color={agreed ? colors.primary : colors.textSubtle} />
        <Text variant="small" tone="muted" style={{ flex: 1 }}>
          I agree to the <Link href="/privacy"><Text variant="small" tone="primary">privacy policy</Text></Link> and confirm I'm allowed to store my customers' contact details for billing and loyalty.
        </Text>
      </Pressable>
      {errors.agreed ? <Text variant="small" tone="danger">{errors.agreed}</Text> : null}
      {serverError ? (
        <View style={{ backgroundColor: colors.dangerSoft, padding: 12, borderRadius: 10 }}>
          <Text variant="small" tone="danger">{serverError}</Text>
        </View>
      ) : null}

      <Button title="Create account" size="lg" onPress={submit} loading={busy} full />
      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
        <Text tone="muted">Already have an account?</Text>
        <Link href="/login"><Text tone="primary" variant="bodyStrong">Sign in</Text></Link>
      </View>
      <ServerField />
    </AuthLayout>
  );
}
