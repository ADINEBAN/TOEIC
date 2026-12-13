import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";

import AppLogoBadge from "@/src/components/common/AppLogoBadge";
import PrimaryButton from "@/src/components/common/PrimaryButton";
import TextField, { FieldIconButton } from "@/src/components/common/TextField";
import AuthLayout from "@/src/layouts/AuthLayout";
import { register } from "@/src/services/auth.service";
import { LiquidThemeColors, useAppTheme, useThemedStyles } from "@/src/store/theme-store";
import { RegisterRequest } from "@/src/types/auth";
import { useResponsiveLayout } from "@/src/utils/responsive";

const LEVEL_OPTIONS: { label: string; value: RegisterRequest["currentLevel"] }[] = [
  { label: "Cơ bản", value: "BEGINNER" },
  { label: "Trung cấp", value: "INTERMEDIATE" },
  { label: "Nâng cao", value: "ADVANCED" },
];

export default function RegisterScreen() {
  const { theme } = useAppTheme();
  const { rf } = useResponsiveLayout();
  const colors = theme.colors;
  const styles = useThemedStyles(createStyles);

  const [form, setForm] = useState<RegisterRequest>({
    avatarUrl: "",
    currentLevel: "BEGINNER",
    email: "",
    fullName: "",
    password: "",
    targetScore: 0,
  });
  const [touched, setTouched] = useState<Partial<Record<keyof RegisterRequest, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const rawValidation = useMemo(
    () => ({
      email:
        form.email.trim().length === 0
          ? "Vui lòng nhập email."
          : !form.email.includes("@")
            ? "Email không hợp lệ."
            : null,
      fullName:
        form.fullName.trim().length === 0
          ? "Vui lòng nhập họ và tên."
          : form.fullName.trim().length < 2
            ? "Họ tên quá ngắn."
            : null,
      password:
        form.password.length === 0
          ? "Vui lòng nhập mật khẩu."
          : form.password.length < 8
            ? "Mật khẩu phải có ít nhất 8 ký tự."
            : null,
      targetScore:
        Number.isNaN(form.targetScore) ||
        form.targetScore < 100 ||
        form.targetScore > 990
          ? "Điểm mục tiêu phải trong khoảng 100 - 990."
          : null,
    }),
    [form],
  );

  const visibleErrors = {
    email: submitted || (touched.email && form.email.length > 0) ? rawValidation.email : null,
    fullName:
      submitted || (touched.fullName && form.fullName.trim().length > 0)
        ? rawValidation.fullName
        : null,
    password:
      submitted || (touched.password && form.password.length > 0)
        ? rawValidation.password
        : null,
    targetScore:
      submitted || (touched.targetScore && form.targetScore > 0)
        ? rawValidation.targetScore
        : null,
  };

  const hasError = Object.values(rawValidation).some(Boolean);

  const updateField = <K extends keyof RegisterRequest>(
    key: K,
    value: RegisterRequest[K],
  ) => {
    setTouched((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
    if (errorMessage) setErrorMessage(null);
    setForm((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const handleRegister = async () => {
    setSubmitted(true);
    if (hasError) {
      setErrorMessage("Vui lòng kiểm tra lại thông tin đăng ký.");
      return;
    }

    try {
      setLoading(true);
      setErrorMessage(null);

      const response = await register({
        ...form,
        email: form.email.trim(),
        fullName: form.fullName.trim(),
      });

      Alert.alert(
        "Đăng ký thành công",
        `${response.data.fullName} đã được tạo tài khoản.`,
        [{ text: "Đăng nhập", onPress: () => router.replace("/") }],
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Không thể đăng ký.";
      setErrorMessage(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout compact mode="register" scrollable>
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <AppLogoBadge size={28} />
          <Text style={styles.brandText}>TOEIC Trainer</Text>
        </View>
        <Text style={[styles.title, { fontSize: rf(22) }]}>Tạo tài khoản</Text>
        <Text style={[styles.subtitle, { fontSize: rf(13.5) }]}>
          Thiết lập nhanh lộ trình đạt mục tiêu của bạn
        </Text>
      </View>

      <View style={styles.form}>
        <TextField
          compact
          error={visibleErrors.fullName}
          label="Họ và tên"
          leftIcon={<Ionicons color={colors.textMuted} name="person-outline" size={18} />}
          onChangeText={(value) => updateField("fullName", value)}
          placeholder="Nhập họ tên"
          returnKeyType="next"
          value={form.fullName}
          variant="light"
        />

        <TextField
          autoCapitalize="none"
          compact
          error={visibleErrors.email}
          keyboardType="email-address"
          label="Email"
          leftIcon={<MaterialCommunityIcons color={colors.textMuted} name="email-outline" size={18} />}
          onChangeText={(value) => updateField("email", value)}
          placeholder="you@example.com"
          returnKeyType="next"
          value={form.email}
          variant="light"
        />

        <TextField
          autoCapitalize="none"
          compact
          error={visibleErrors.password}
          label="Mật khẩu"
          leftIcon={<MaterialCommunityIcons color={colors.textMuted} name="lock-outline" size={18} />}
          onChangeText={(value) => updateField("password", value)}
          placeholder="Ít nhất 8 ký tự"
          returnKeyType="next"
          rightSlot={
            <FieldIconButton onPress={() => setShowPassword((current) => !current)}>
              <Ionicons
                color={colors.textMuted}
                name={showPassword ? "eye-off-outline" : "eye-outline"}
                size={18}
              />
            </FieldIconButton>
          }
          secureTextEntry={!showPassword}
          value={form.password}
          variant="light"
        />

        <View style={styles.fieldBlock}>
          <Text style={styles.fieldLabel}>Trình độ hiện tại</Text>
          <View style={styles.levelGrid}>
            {LEVEL_OPTIONS.map((option) => {
              const selected = form.currentLevel === option.value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => updateField("currentLevel", option.value)}
                  style={[
                    styles.levelChip,
                    selected ? styles.levelChipActive : null,
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.levelText,
                      selected ? styles.levelTextActive : null,
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <TextField
          compact
          error={visibleErrors.targetScore}
          keyboardType="numeric"
          label="Mục tiêu điểm TOEIC (100 - 990)"
          leftIcon={<MaterialCommunityIcons color={colors.textMuted} name="target" size={18} />}
          onChangeText={(value) =>
            updateField("targetScore", Number(value.replace(/[^0-9]/g, "")) || 0)
          }
          onSubmitEditing={handleRegister}
          placeholder="Ví dụ: 650"
          returnKeyType="done"
          value={form.targetScore ? String(form.targetScore) : ""}
          variant="light"
        />

        {errorMessage ? (
          <View style={styles.errorBox}>
            <Ionicons color={colors.danger} name="alert-circle-outline" size={16} />
            <Text style={styles.errorText}>{errorMessage}</Text>
          </View>
        ) : null}

        <PrimaryButton label="Tạo tài khoản" loading={loading} onPress={handleRegister} />

        <Pressable
          hitSlop={8}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          style={styles.footerLink}
        >
          <Text style={styles.footerText}>
            Đã có tài khoản? <Text style={styles.footerHighlight}>Đăng nhập</Text>
          </Text>
        </Pressable>
      </View>
    </AuthLayout>
  );
}

const createStyles = (colors: LiquidThemeColors) =>
  StyleSheet.create({
    header: {
      marginBottom: 18,
    },
    brandRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      marginBottom: 12,
    },
    brandText: {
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
    fieldBlock: {
      marginBottom: 12,
    },
    fieldLabel: {
      color: colors.isDark ? "#CBD5E1" : "#334155",
      fontSize: 12.5,
      fontWeight: "600",
      marginBottom: 6,
    },
    levelGrid: {
      flexDirection: "row",
      gap: 8,
    },
    levelChip: {
      alignItems: "center",
      backgroundColor: colors.isDark ? "rgba(15, 23, 42, 0.65)" : "#FFFFFF",
      borderColor: colors.isDark ? "rgba(148, 163, 184, 0.24)" : "#E2E8F0",
      borderRadius: 10,
      borderWidth: 1,
      flex: 1,
      justifyContent: "center",
      minHeight: 40,
      paddingHorizontal: 8,
    },
    levelChipActive: {
      backgroundColor: colors.isDark ? "rgba(37, 99, 235, 0.2)" : colors.primarySoft,
      borderColor: colors.primary,
    },
    levelText: {
      color: colors.textMuted,
      fontSize: 12.5,
      fontWeight: "600",
    },
    levelTextActive: {
      color: colors.primary,
      fontWeight: "700",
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
    footerLink: {
      alignItems: "center",
      marginTop: 18,
    },
    footerText: {
      color: colors.textMuted,
      fontSize: 13.5,
    },
    footerHighlight: {
      color: colors.primary,
      fontWeight: "700",
    },
  });
