import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { router } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';

import { colors } from '@/src/assets/styles/theme';
import AdminLoginCard from '@/src/components/admin/AdminLoginCard';
import AdminShell from '@/src/components/admin/AdminShell';
import { useAuth } from '@/src/hooks/use-auth';
import { ApiError } from '@/src/services/api.client';
import { loginAdmin } from '@/src/services/admin-auth.service';

export default function AdminLoginScreen() {
  const { signIn } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [enterAnim] = useState(() => new Animated.Value(0));

  useEffect(() => {
    Animated.timing(enterAnim, {
      toValue: 1,
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [enterAnim]);

  const cardTranslateY = enterAnim.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });

  const emailError =
    submitted && email.trim().length === 0
      ? 'Vui lòng nhập email.'
      : email.length > 0 && !email.includes('@')
        ? 'Email không hợp lệ.'
        : null;
  const passwordError =
    submitted && password.trim().length === 0
      ? 'Vui lòng nhập mật khẩu.'
      : password.length > 0 && password.trim().length === 0
        ? 'Mật khẩu không được để trống.'
        : null;

  const handleLogin = async () => {
    setSubmitted(true);
    if (email.trim().length === 0 || password.trim().length === 0) {
      setErrorMessage('Vui lòng nhập đầy đủ email và mật khẩu.');
      return;
    }

    if (!email.includes('@')) {
      setErrorMessage('Vui lòng kiểm tra lại thông tin đăng nhập.');
      return;
    }

    try {
      setLoading(true);
      setErrorMessage(null);

      const payload = await loginAdmin({ email: email.trim(), password });
      signIn(payload.data);
      router.replace('/admin/dashboard');
    } catch (error) {
      if (error instanceof ApiError) {
        const raw = error.message.trim().toLowerCase();
        if (
          raw === 'login failed' ||
          raw.includes('bad credentials') ||
          raw.includes('invalid')
        ) {
          setErrorMessage('Sai email hoặc mật khẩu.');
        } else {
          setErrorMessage(error.message);
        }
      } else if (error instanceof Error) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage('Không thể đăng nhập admin.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AdminShell>
      <ScrollView
        contentContainerStyle={styles.scrollCenter}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Animated.View
          style={[
            styles.cardWrap,
            {
              opacity: enterAnim,
              transform: [{ translateY: cardTranslateY }],
            },
          ]}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.widthFull}
          >
            <AdminLoginCard>
              <View style={styles.headerBlock}>
                <Text style={styles.title}>Đăng nhập quản trị</Text>
                <Text style={styles.subtitle}>
                  Sử dụng tài khoản quyền ADMIN để truy cập bảng điều khiển.
                </Text>
              </View>

              <View style={styles.form}>
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Email</Text>
                  <View style={[styles.inputBox, emailError ? styles.inputBoxError : null]}>
                    <MaterialCommunityIcons
                      color={colors.textMuted}
                      name="email-outline"
                      size={18}
                    />
                    <TextInput
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="email-address"
                      onChangeText={(value) => {
                        setEmail(value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      onSubmitEditing={handleLogin}
                      placeholder="admin@toeic.local"
                      placeholderTextColor="#94A3B8"
                      returnKeyType="next"
                      style={styles.textInput}
                      value={email}
                    />
                  </View>
                  {emailError ? <Text style={styles.fieldError}>{emailError}</Text> : null}
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Mật khẩu</Text>
                  <View style={[styles.inputBox, passwordError ? styles.inputBoxError : null]}>
                    <MaterialCommunityIcons
                      color={colors.textMuted}
                      name="lock-outline"
                      size={18}
                    />
                    <TextInput
                      autoCapitalize="none"
                      autoCorrect={false}
                      onChangeText={(value) => {
                        setPassword(value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      onSubmitEditing={handleLogin}
                      placeholder="Nhập mật khẩu quản trị"
                      placeholderTextColor="#94A3B8"
                      returnKeyType="done"
                      secureTextEntry={!showPassword}
                      style={styles.textInput}
                      value={password}
                    />
                    <Pressable
                      hitSlop={8}
                      onPress={() => setShowPassword((current) => !current)}
                      style={styles.eyeButton}
                    >
                      <Ionicons
                        color={colors.textMuted}
                        name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                        size={19}
                      />
                    </Pressable>
                  </View>
                  {passwordError ? <Text style={styles.fieldError}>{passwordError}</Text> : null}
                </View>

                {errorMessage ? (
                  <View style={styles.errorBanner}>
                    <Ionicons color={colors.danger} name="alert-circle-outline" size={16} />
                    <Text style={styles.errorText}>{errorMessage}</Text>
                  </View>
                ) : null}

                <Pressable
                  disabled={loading}
                  onPress={handleLogin}
                  style={({ pressed }) => [
                    styles.submitButton,
                    pressed ? styles.submitButtonPressed : null,
                    loading ? styles.submitButtonDisabled : null,
                  ]}
                >
                  {loading ? (
                    <ActivityIndicator color={colors.onPrimary} size="small" />
                  ) : (
                    <Text style={styles.submitButtonText}>Đăng nhập</Text>
                  )}
                </Pressable>

                <Pressable
                  onPress={() => router.replace('/')}
                  style={({ pressed }) => [styles.backToUserBtn, pressed ? { opacity: 0.7 } : null]}
                >
                  <Ionicons color={colors.textMuted} name="arrow-back" size={14} />
                  <Text style={styles.backToUserText}>Quay lại trang học viên</Text>
                </Pressable>
              </View>
            </AdminLoginCard>
          </KeyboardAvoidingView>
        </Animated.View>
      </ScrollView>
    </AdminShell>
  );
}

const styles = StyleSheet.create({
  scrollCenter: {
    alignItems: 'center',
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: 20,
  },
  cardWrap: {
    maxWidth: 416,
    width: '100%',
  },
  widthFull: {
    width: '100%',
  },
  headerBlock: {
    marginBottom: 20,
  },
  title: {
    color: colors.text,
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 13.5,
    lineHeight: 19,
    marginTop: 4,
  },
  form: {
    gap: 0,
  },
  fieldGroup: {
    marginBottom: 14,
  },
  fieldLabel: {
    color: '#334155',
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  inputBox: {
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderColor: '#E2E8F0',
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 13,
  },
  inputBoxError: {
    borderColor: colors.danger,
  },
  textInput: {
    color: colors.text,
    flex: 1,
    fontSize: 14.5,
    paddingVertical: 0,
  },
  eyeButton: {
    alignItems: 'center',
    height: 28,
    justifyContent: 'center',
    width: 28,
  },
  fieldError: {
    color: colors.danger,
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 5,
  },
  errorBanner: {
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 8,
    marginBottom: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorText: {
    color: colors.danger,
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  submitButton: {
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: 12,
    justifyContent: 'center',
    marginTop: 4,
    minHeight: 46,
    paddingHorizontal: 16,
  },
  submitButtonDisabled: {
    opacity: 0.65,
  },
  submitButtonPressed: {
    opacity: 0.9,
    transform: [{ scale: 0.99 }],
  },
  submitButtonText: {
    color: colors.onPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  backToUserBtn: {
    alignItems: 'center',
    alignSelf: 'center',
    flexDirection: 'row',
    gap: 6,
    marginTop: 18,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  backToUserText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
});
