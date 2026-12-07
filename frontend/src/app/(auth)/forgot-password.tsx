import React, { useState } from 'react';
import { View } from 'react-native';
import { Link, router } from 'expo-router';
import { AuthLayout } from '@/components/AuthLayout';
import { Button, Input, Text } from '@/components/ui';
import { authApi } from '@/api/endpoints';
import { errorMessage } from '@/api/client';
import { useTheme } from '@/theme/ThemeProvider';

type Step = 'email' | 'code';

export default function ForgotPasswordScreen() {
  const { colors, radius } = useTheme();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [step, setStep] = useState<Step>('email');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const requestCode = async () => {
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Enter a valid account email address.');
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await authApi.requestPasswordReset(address);
      setStep('code');
      setMessage('If this email belongs to an active BIZsuit account, a 6-digit reset code has been sent. Check Inbox and Spam. The code expires in 10 minutes.');
    } catch (e) {
      setError(errorMessage(e, 'Could not send the reset code. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    const address = email.trim().toLowerCase();
    if (!/^\d{6}$/.test(code.trim())) {
      setError('Enter the 6-digit code from your email.');
      return;
    }
    if (password.length < 8) {
      setError('Your new password must contain at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await authApi.confirmPasswordReset(address, code.trim(), password);
      setMessage('Your password has been changed successfully. You can now sign in with your new password.');
      setTimeout(() => router.replace('/login'), 1200);
    } catch (e) {
      setError(errorMessage(e, 'Password reset failed. Request a new code and try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <View style={{ gap: 6 }}>
        <Text variant="h1">Forgot password?</Text>
        <Text tone="muted">
          {step === 'email'
            ? 'Enter the email address linked to your BIZsuit account. We will send you a 6-digit verification code.'
            : 'Enter the verification code from your email and choose a new password.'}
        </Text>
      </View>

      <Input
        label="Account email address"
        required
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        icon="mail-outline"
        editable={step === 'email' && !busy}
      />

      {step === 'code' ? (
        <>
          <Input
            label="6-digit verification code"
            required
            value={code}
            onChangeText={(value: string) => setCode(value.replace(/\D/g, '').slice(0, 6))}
            keyboardType="number-pad"
            maxLength={6}
            icon="key-outline"
            editable={!busy}
          />
          <Input
            label="New password"
            required
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="new-password"
            icon="lock-closed-outline"
            hint="Use at least 8 characters."
            editable={!busy}
          />
          <Input
            label="Confirm new password"
            required
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            secureTextEntry
            autoComplete="new-password"
            icon="lock-closed-outline"
            editable={!busy}
          />
        </>
      ) : null}

      {message ? (
        <View style={{ backgroundColor: colors.successSoft, padding: 12, borderRadius: radius.md }}>
          <Text variant="small" tone="success">{message}</Text>
        </View>
      ) : null}
      {error ? (
        <View accessibilityRole="alert" style={{ backgroundColor: colors.dangerSoft, padding: 12, borderRadius: radius.md }}>
          <Text variant="small" tone="danger">{error}</Text>
        </View>
      ) : null}

      <Button
        title={step === 'email' ? 'Send verification code' : 'Reset password'}
        size="lg"
        full
        loading={busy}
        onPress={step === 'email' ? requestCode : resetPassword}
      />

      {step === 'code' ? (
        <View style={{ alignItems: 'center', gap: 8 }}>
          <Button title="Send a new code" variant="ghost" disabled={busy} onPress={requestCode} />
          <Button
            title="Change email address"
            variant="ghost"
            disabled={busy}
            onPress={() => {
              setStep('email');
              setCode('');
              setPassword('');
              setConfirmPassword('');
              setMessage(null);
              setError(null);
            }}
          />
        </View>
      ) : null}

      <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 6 }}>
        <Text tone="muted">Remembered your password?</Text>
        <Link href="/login"><Text tone="primary" variant="bodyStrong">Sign in</Text></Link>
      </View>
    </AuthLayout>
  );
}
