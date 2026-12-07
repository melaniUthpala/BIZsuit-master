import React, { useState } from 'react';
import { Image, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Button, Card, Text, toast } from '@/components/ui';
import { useAuth } from '@/store/auth';
import { errorMessage } from '@/api/client';
import { useTheme } from '@/theme/ThemeProvider';
import { SettingsFrame } from './SettingsFrame';

export default function ProfilePhotoScreen() {
  const { colors } = useTheme();
  const session = useAuth((s) => s.session);
  const setProfilePhoto = useAuth((s) => s.setProfilePhoto);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(session?.profilePhoto ?? null);

  const choose = async (source: 'gallery' | 'camera') => {
    setBusy(true);
    try {
      let asset: ImagePicker.ImagePickerAsset | undefined;
      if (source === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) { toast.error('Camera permission is required. You can choose a photo from your gallery.'); return; }
        const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1 });
        if (!result.canceled) asset = result.assets[0];
      } else {
        const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
        if (!result.canceled) asset = result.assets[0];
      }
      if (!asset) return;
      const image = await ImageManipulator.manipulate(asset.uri)
        .resize(asset.width >= asset.height ? { width: 512 } : { height: 512 }).renderAsync();
      const saved = await image.saveAsync({ compress: 0.72, format: SaveFormat.JPEG, base64: true });
      if (!saved.base64) throw new Error('Could not prepare this photo. Please choose another image.');
      const dataUrl = `data:image/jpeg;base64,${saved.base64}`;
      if (dataUrl.length > 700_000) throw new Error('Please choose a smaller photo.');
      await setProfilePhoto(dataUrl);
      setPreview(dataUrl);
      toast.success('Profile photo updated.');
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await setProfilePhoto(null);
      setPreview(null);
      toast.success('Profile photo removed.');
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const initials = (session?.fullName || session?.email || 'U').split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((x) => x[0]?.toUpperCase()).join('') || 'U';

  return (
    <SettingsFrame active="account" title="Owner Profile" subtitle="Your personal photo is shared across businesses linked to this login.">
      <Card style={{ alignItems: 'center', gap: 14, paddingVertical: 24 }}>
        {preview ? <Image source={{ uri: preview }} style={{ width: 116, height: 116, borderRadius: 58, backgroundColor: colors.surfaceSunken }} /> : (
          <View style={{ width: 116, height: 116, borderRadius: 58, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' }}>
            <Text variant="h1" color={colors.primarySoftText}>{initials}</Text>
          </View>
        )}
        <View style={{ alignItems: 'center', gap: 4 }}>
          <Text variant="h3">{session?.fullName || 'Business owner'}</Text>
          <Text tone="muted">{session?.email || ''}</Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
          <Button title="Choose photo" icon="image-outline" variant="secondary" onPress={() => void choose('gallery')} loading={busy} />
          <Button title="Take photo" icon="camera-outline" variant="secondary" onPress={() => void choose('camera')} disabled={busy} />
        </View>
        {preview ? <Button title="Remove photo" icon="trash-outline" variant="dangerOutline" onPress={remove} loading={busy} /> : null}
        <Text variant="caption" tone="subtle" align="center">Use a clear square photo. You can change or remove it at any time.</Text>
      </Card>
    </SettingsFrame>
  );
}
