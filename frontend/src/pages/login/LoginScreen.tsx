import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import AppLogoBadge from "@/src/components/common/AppLogoBadge";
import PrimaryButton from "@/src/components/common/PrimaryButton";
import TextField, { FieldIconButton } from "@/src/components/common/TextField";
import { API_BASE_URL } from "@/src/config/env";
import { useAuth } from "@/src/hooks/use-auth";
import AuthLayout from "@/src/layouts/AuthLayout";
import { ApiError } from "@/src/services/api.client";
import {
  buildGoogleAuthorizeUrl,
  exchangeGoogleAuthCode,
  getGoogleAuthStatus,
  login,
} from "@/src/services/auth.service";
import { getUserRoadmap } from "@/src/services/user.service";
import { LiquidThemeColors, useAppTheme, useThemedStyles } from "@/src/store/theme-store";
import { LoginSuccessData } from "@/src/types/auth";
import { isNoActiveLearningPathError } from "@/src/utils/api-errors";
import { formatExpiry } from "@/src/utils/format";
import { useResponsiveLayout } from "@/src/utils/responsive";

WebBrowser.maybeCompleteAuthSession();

export default function LoginScreen() {
  const { auth, signIn } = useAuth();
  const { theme } = useAppTheme();
  const { isShort, rf } = useResponsiveLayout();
  const colors = theme.colors;
  const styles = useThemedStyles(createStyles);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") {
      return null;
    }
    const err = new URLSearchParams(window.location.search).get("googleAuthError");
    if (!err) return null;
    return err === "access_denied"
      ? "Bạn đã hủy đăng nhập Google."
      : `Đăng nhập Google thất bại (${err}).`;
  });

  const emailError =
    (submitted && email.trim().length === 0)
      ? "Vui lòng nhập email."
      : email.length > 0 && !email.includes("@")
        ? "Email không hợp lệ."
        : null;
  const passwordError =
    submitted && password.trim().length === 0
      ? "Vui lòng nhập mật khẩu."
      : password.length > 0 && password.trim().length === 0
        ? "Mật khẩu không được để trống."
        : null;

  const completeAuthSession = useCallback(
    async (data: LoginSuccessData) => {
      signIn(data);
      try {
        await getUserRoadmap(data.accessToken);
        router.replace("/user/home");
      } catch (roadmapError) {
        if (isNoActiveLearningPathError(roadmapError)) {
          router.replace("/user/onboarding");
          return;
        }
        router.replace("/user/home");
      }
    },
    [signIn],
  );

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const googleCode = params.get("googleAuthCode");
    const googleError = params.get("googleAuthError");
    if (!googleCode && !googleError) {
      return;
    }

    const cleanUrl = window.location.pathname + (window.location.hash || "");
    window.history.replaceState({}, "", cleanUrl);

    if (googleCode) {
      void (async () => {
        try {
          setGoogleLoading(true);
          setErrorMessage(null);
          const payload = await exchangeGoogleAuthCode(googleCode);
          await completeAuthSession(payload.data);
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : "Không thể hoàn tất đăng nhập Google.",
          );
        } finally {
          setGoogleLoading(false);
        }
      })();
    }
  }, [completeAuthSession]);

  const handleLogin = async () => {
    setSubmitted(true);
    if (email.trim().length === 0 || password.trim().length === 0) {
      setErrorMessage("Vui lòng nhập đầy đủ email và mật khẩu.");
      return;
    }

    if (!email.includes("@")) {
      setErrorMessage("Vui lòng kiểm tra lại thông tin đăng nhập.");
      return;
    }

    try {
      setLoading(true);
      setErrorMessage(null);
      console.log("[auth] login request", {
        email,
        url: `${API_BASE_URL}/api/auth/login`,
      });

      const payload = await login({ email: email.trim(), password });
      await completeAuthSession(payload.data);
    } catch (error) {
      if (error instanceof ApiError) {
        const raw = error.message.trim().toLowerCase();
        if (
          raw === "login failed" ||
          raw.includes("bad credentials") ||
          raw.includes("invalid")
        ) {
          setErrorMessage("Sai email hoặc mật khẩu.");
        } else {
          setErrorMessage(error.message);
        }
      } else if (error instanceof Error) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage("Không thể đăng nhập.");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    try {
      setGoogleLoading(true);
      setErrorMessage(null);

      const statusRes = await getGoogleAuthStatus();
      if (!statusRes.data?.redirectConfigured) {
        setErrorMessage(
          "Backend chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET. Hãy thêm biến môi trường rồi khởi động lại backend.",
        );
        return;
      }

      if (Platform.OS === "web" && typeof window !== "undefined") {
        const redirectUri = `${window.location.origin}${window.location.pathname}`;
        window.location.href = buildGoogleAuthorizeUrl(redirectUri);
        return;
      }

      const appRedirectUri = Linking.createURL("/");
      const authorizeUrl = buildGoogleAuthorizeUrl(appRedirectUri);
      const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, appRedirectUri);
      if (result.type !== "success" || !result.url) {
        return;
      }

      const parsed = Linking.parse(result.url);
      const errParam = parsed.queryParams?.googleAuthError;
      const codeParam = parsed.queryParams?.googleAuthCode;
      if (typeof errParam === "string" && errParam.trim().length > 0) {
        setErrorMessage(
          errParam === "access_denied"
            ? "Bạn đã hủy đăng nhập Google."
            : `Đăng nhập Google thất bại (${errParam}).`,
        );
        return;
      }
      if (typeof codeParam !== "string" || codeParam.trim().length === 0) {
        setErrorMessage("Không nhận được mã xác thực từ Google.");
        return;
      }

      const payload = await exchangeGoogleAuthCode(codeParam);
      await completeAuthSession(payload.data);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Không thể đăng nhập bằng Google.",
      );
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <AuthLayout compact={isShort} mode="login">
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <AppLogoBadge size={28} />
          <Text style={styles.brandName}>TOEIC Trainer</Text>
        </View>
        <Text style={[styles.title, { fontSize: rf(23) }]}>Đăng nhập</Text>
        <Text style={[styles.subtitle, { fontSize: rf(13.5) }]}>
          Học thông minh theo lộ trình cá nhân hóa
        </Text>
      </View>

      <View style={styles.form}>
        <TextField
          autoCapitalize="none"
          error={emailError}
          keyboardType="email-address"
          label="Email"
          leftIcon={
            <MaterialCommunityIcons
              color={colors.textMuted}
              name="email-outline"
              size={18}
            />
          }
          onChangeText={(value) => {
            setEmail(value);
            if (errorMessage) setErrorMessage(null);
          }}
          placeholder="you@example.com"
          returnKeyType="next"
          value={email}
          variant="light"
        />

        <TextField
          autoCapitalize="none"
          error={passwordError}
          label="Mật khẩu"
          leftIcon={
            <MaterialCommunityIcons
              color={colors.textMuted}
              name="lock-outline"
              size={18}
            />
          }
          onChangeText={(value) => {
            setPassword(value);
            if (errorMessage) setErrorMessage(null);
          }}
          onSubmitEditing={handleLogin}
          placeholder="Nhập mật khẩu"
          returnKeyType="done"
          rightSlot={
            <FieldIconButton onPress={() => setShowPassword((current) => !current)}>
              <Ionicons
                color={colors.textMuted}
                name={showPassword ? "eye-off-outline" : "eye-outline"}
                size={19}
              />
            </FieldIconButton>
          }
          secureTextEntry={!showPassword}
          value={password}
          variant="light"
        />

        <Pressable
          hitSlop={8}
          onPress={() => Alert.alert("Thông báo", "Chức năng đang cập nhật.")}
          style={styles.forgotWrap}
        >
          <Text style={styles.forgotText}>Quên mật khẩu?</Text>
        </Pressable>

        {errorMessage ? (
          <View style={styles.errorBox}>
            <Ionicons color={colors.danger} name="alert-circle-outline" size={16} />
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        ) : null}

        <PrimaryButton label="Đăng nhập" loading={loading} onPress={handleLogin} />

        <View style={styles.dividerRow}>
          <View style={styles.dividerLine} />
          <Text style={styles.dividerText}>hoặc</Text>
          <View style={styles.dividerLine} />
        </View>

        <Pressable
          disabled={loading || googleLoading}
          onPress={handleGoogleLogin}
          style={({ pressed }) => [
            styles.googleButton,
            (loading || googleLoading) && styles.googleButtonDisabled,
            pressed && styles.googleButtonPressed,
          ]}
        >
          {googleLoading ? (
            <ActivityIndicator color={colors.text} size="small" />
          ) : (
            <Ionicons color="#EA4335" name="logo-google" size={17} />
          )}
          <Text style={styles.googleButtonText}>
            {googleLoading ? "Đang kết nối Google..." : "Tiếp tục với Google"}
          </Text>
        </Pressable>

        <Pressable
          hitSlop={8}
          onPress={() => router.push("/register")}
          style={styles.registerWrap}
        >
          <Text style={styles.registerText}>
            Chưa có tài khoản? <Text style={styles.registerHighlight}>Đăng ký ngay</Text>
          </Text>
        </Pressable>

        {auth.user ? (
          <View style={styles.successCard}>
            <View style={styles.successHeader}>
              <Ionicons color={colors.success} name="checkmark-circle" size={17} />
              <Text style={styles.successTitle}>Đã đăng nhập: {auth.user.fullName}</Text>
            </View>
            <Text style={styles.successMeta}>
              Phiên hết hạn sau {formatExpiry(auth.expiresIn)}
            </Text>
          </View>
        ) : null}
      </View>
    </AuthLayout>
  );
}

const createStyles = (colors: LiquidThemeColors) =>
  StyleSheet.create({
    header: {
      marginBottom: 22,
    },
    brandRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      marginBottom: 14,
    },
    brandName: {
      color: colors.text,
      fontSize: 14,
      fontWeight: "700",
    },
    title: {
      color: colors.text,
      fontWeight: "800",
      letterSpacing: -0.3,
    },
    subtitle: {
      color: colors.textMuted,
      marginTop: 4,
    },
    form: {
      gap: 0,
    },
    forgotWrap: {
      alignSelf: "flex-end",
      marginBottom: 16,
      marginTop: -4,
    },
    forgotText: {
      color: colors.primary,
      fontSize: 13,
      fontWeight: "600",
    },
    errorBox: {
      alignItems: "center",
      backgroundColor: colors.isDark ? "rgba(239, 68, 68, 0.14)" : "#FEF2F2",
      borderColor: colors.isDark ? "rgba(239, 68, 68, 0.3)" : "#FECACA",
      borderRadius: 10,
      borderWidth: 1,
      flexDirection: "row",
      gap: 8,
      marginBottom: 14,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    errorText: {
      color: colors.danger,
      flex: 1,
      fontSize: 13,
      fontWeight: "600",
    },
    dividerRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      marginVertical: 16,
    },
    dividerLine: {
      backgroundColor: colors.isDark ? "rgba(148, 163, 184, 0.2)" : "#E2E8F0",
      flex: 1,
      height: 1,
    },
    dividerText: {
      color: colors.textMuted,
      fontSize: 12,
      fontWeight: "600",
    },
    googleButton: {
      alignItems: "center",
      backgroundColor: colors.isDark ? "rgba(15, 23, 42, 0.65)" : "#FFFFFF",
      borderColor: colors.isDark ? "rgba(148, 163, 184, 0.24)" : "#E2E8F0",
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: "row",
      gap: 10,
      justifyContent: "center",
      minHeight: 46,
      paddingHorizontal: 16,
    },
    googleButtonDisabled: {
      opacity: 0.65,
    },
    googleButtonPressed: {
      opacity: 0.85,
      transform: [{ scale: 0.99 }],
    },
    googleButtonText: {
      color: colors.text,
      fontSize: 14.5,
      fontWeight: "600",
    },
    registerWrap: {
      alignItems: "center",
      marginTop: 20,
    },
    registerText: {
      color: colors.textMuted,
      fontSize: 13.5,
    },
    registerHighlight: {
      color: colors.primary,
      fontWeight: "700",
    },
    successCard: {
      backgroundColor: colors.accentSoft,
      borderColor: colors.glassBorder,
      borderRadius: 12,
      borderWidth: 1,
      marginTop: 16,
      padding: 12,
    },
    successHeader: {
      alignItems: "center",
      flexDirection: "row",
      gap: 6,
    },
    successTitle: {
      color: colors.success,
      fontSize: 13,
      fontWeight: "700",
    },
    successMeta: {
      color: colors.textMuted,
      fontSize: 12,
      marginTop: 4,
    },
  });
