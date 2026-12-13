import { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { colors } from '@/src/assets/styles/theme';
import AppLogoBadge from '@/src/components/common/AppLogoBadge';

export default function AdminLoginCard({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.brandRow}>
        <AppLogoBadge size={28} />
        <Text style={styles.brandText}>TOEIC Trainer</Text>
        <View style={styles.roleTag}>
          <Text style={styles.roleTagText}>Admin</Text>
        </View>
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  brandRow: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    marginBottom: 18,
  },
  brandText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  roleTag: {
    backgroundColor: '#F1F5F9',
    borderColor: '#E2E8F0',
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  roleTagText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  card: {
    backgroundColor: colors.surface,
    borderColor: '#E2E8F0',
    borderRadius: 20,
    borderWidth: 1,
    padding: 28,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.06,
    shadowRadius: 28,
    width: '100%',
  },
});
