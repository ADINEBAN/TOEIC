import { ReactNode } from 'react';
import {
  Pressable,
  ReturnKeyTypeOptions,
  StyleSheet,
  Text,
  TextInput,
  View,
  ViewStyle,
} from 'react-native';

import { useAppTheme } from '@/src/store/theme-store';

type TextFieldProps = {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  secureTextEntry?: boolean;
  keyboardType?: 'default' | 'email-address' | 'numeric';
  autoCapitalize?: 'none' | 'sentences';
  leftIcon?: ReactNode;
  rightSlot?: ReactNode;
  error?: string | null;
  compact?: boolean;
  variant?: 'dark' | 'light';
  wrapperStyle?: ViewStyle;
  onSubmitEditing?: () => void;
  returnKeyType?: ReturnKeyTypeOptions;
};

export default function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  secureTextEntry = false,
  keyboardType = 'default',
  autoCapitalize = 'sentences',
  leftIcon,
  rightSlot,
  error,
  compact = false,
  variant = 'light',
  wrapperStyle,
  onSubmitEditing,
  returnKeyType,
}: TextFieldProps) {
  const { theme } = useAppTheme();
  const c = theme.colors;
  const forceDarkShell = variant === 'dark' && !c.isDark;

  const labelColor = forceDarkShell ? '#E2E8F0' : c.isDark ? '#CBD5E1' : '#334155';
  const shellBackground = forceDarkShell
    ? 'rgba(15, 23, 42, 0.9)'
    : c.isDark
      ? 'rgba(15, 23, 42, 0.65)'
      : '#FFFFFF';
  const borderColor = error
    ? c.danger
    : c.isDark || forceDarkShell
      ? 'rgba(148, 163, 184, 0.24)'
      : '#E2E8F0';
  const inputTextColor = forceDarkShell || c.isDark ? '#F8FAFC' : '#0F172A';
  const placeholderColor = forceDarkShell || c.isDark ? '#64748B' : '#94A3B8';

  return (
    <View
      style={[
        styles.wrapper,
        compact ? styles.wrapperCompact : null,
        wrapperStyle,
      ]}>
      <Text style={[styles.label, compact ? styles.labelCompact : null, { color: labelColor }]}>
        {label}
      </Text>
      <View
        style={[
          styles.inputShell,
          compact ? styles.inputShellCompact : null,
          {
            backgroundColor: shellBackground,
            borderColor,
          },
        ]}>
        {leftIcon ? <View style={styles.leftIcon}>{leftIcon}</View> : null}
        <TextInput
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          keyboardType={keyboardType}
          onChangeText={onChangeText}
          onSubmitEditing={onSubmitEditing}
          placeholder={placeholder}
          placeholderTextColor={placeholderColor}
          returnKeyType={returnKeyType}
          secureTextEntry={secureTextEntry}
          style={[
            styles.input,
            compact ? styles.inputCompact : null,
            { color: inputTextColor },
          ]}
          value={value}
        />
        {rightSlot ? <View style={styles.rightSlot}>{rightSlot}</View> : null}
      </View>
      {error ? (
        <Text style={[styles.error, compact ? styles.errorCompact : null, { color: c.danger }]}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function FieldIconButton({
  children,
  onPress,
}: {
  children: ReactNode;
  onPress: () => void;
}) {
  return (
    <Pressable hitSlop={12} onPress={onPress} style={styles.iconButton}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  error: {
    fontSize: 12.5,
    fontWeight: '500',
    marginTop: 5,
  },
  errorCompact: {
    fontSize: 12,
    marginTop: 4,
  },
  iconButton: {
    alignItems: 'center',
    height: 28,
    justifyContent: 'center',
    width: 28,
  },
  input: {
    flex: 1,
    fontSize: 14.5,
    paddingVertical: 0,
  },
  inputCompact: {
    fontSize: 14,
  },
  inputShell: {
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 13,
  },
  inputShellCompact: {
    minHeight: 44,
    paddingHorizontal: 12,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  labelCompact: {
    fontSize: 12.5,
    marginBottom: 5,
  },
  leftIcon: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 19,
  },
  rightSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  wrapper: {
    marginBottom: 14,
  },
  wrapperCompact: {
    marginBottom: 12,
  },
});
