import { Ionicons } from "@expo/vector-icons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { radius } from "@/src/assets/styles/user-theme";
import { LiquidButton, LiquidIconButton, LiquidSegmentedBar } from "@/src/components/ui/LiquidGlass";
import AppHeader, { AvatarBadge } from "@/src/components/user/AppHeader";
import SurfaceCard from "@/src/components/user/SurfaceCard";
import UserScreen from "@/src/components/user/UserScreen";
import { useAuth } from "@/src/hooks/use-auth";
import {
  addUserGrammarFavorite,
  getUserFavoriteGrammars,
  getUserGrammarDetail,
  getUserGrammars,
  removeUserGrammarFavorite,
} from "@/src/services/user.service";
import { LiquidThemeColors, useAppTheme, useThemedStyles } from "@/src/store/theme-store";
import { useVoiceSettings } from "@/src/store/voice-store";
import {
  UserGrammarExampleItem,
  UserGrammarExerciseItem,
  UserGrammarListItem,
} from "@/src/types/user-api";
import { safeBack } from "@/src/utils/navigation";
import { useResponsiveLayout } from "@/src/utils/responsive";

type GrammarTab = "all" | "favorites";
type DetailTab = "theory" | "practice";

type GrammarPracticeRecord = {
  bestCorrect: number;
  total: number;
  updatedAt: number;
};

type CategoryDef = {
  key: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  tint: string;
  softBg: string;
};

const CATEGORY_DEFS: CategoryDef[] = [
  { key: "ALL", label: "Tất cả", icon: "grid-outline", tint: "#2563EB", softBg: "rgba(37,99,235,0.12)" },
  { key: "WORD_FORMS", label: "Từ loại", icon: "pricetag-outline", tint: "#2563EB", softBg: "rgba(37,99,235,0.12)" },
  { key: "TENSES_VERBS", label: "Động từ & Thì", icon: "time-outline", tint: "#0D9488", softBg: "rgba(13,148,136,0.12)" },
  { key: "CLAUSES_SENTENCES", label: "Câu & Mệnh đề", icon: "git-branch-outline", tint: "#7C3AED", softBg: "rgba(124,58,237,0.12)" },
  { key: "CONNECTORS_PREP", label: "Liên từ & Giới từ", icon: "link-outline", tint: "#D97706", softBg: "rgba(217,119,6,0.13)" },
];

const OPTION_LETTERS = ["A", "B", "C", "D"] as const;

function getCategoryMeta(category?: string | null, fallbackLabel?: string | null): CategoryDef {
  const code = (category ?? "").trim().toUpperCase();
  const found = CATEGORY_DEFS.find((c) => c.key === code);
  if (found) return found;
  return {
    key: code || "GENERAL",
    label: fallbackLabel?.trim() || "Ngữ pháp TOEIC",
    icon: "book-outline",
    tint: "#2563EB",
    softBg: "rgba(37,99,235,0.12)",
  };
}

function getLevelStyle(level?: string | null) {
  const lv = (level ?? "B1").trim().toUpperCase();
  if (lv === "A2" || lv === "A1") {
    return { label: lv, bg: "rgba(16,185,129,0.14)", color: "#059669" };
  }
  if (lv === "B2" || lv === "C1") {
    return { label: lv, bg: "rgba(124,58,237,0.14)", color: "#7C3AED" };
  }
  return { label: lv || "B1", bg: "rgba(37,99,235,0.12)", color: "#2563EB" };
}

function resolveExamples(item: UserGrammarListItem | null): UserGrammarExampleItem[] {
  if (!item) return [];
  if (item.examples && item.examples.length > 0) {
    return item.examples.filter((ex) => Boolean(ex?.en?.trim()));
  }
  if (item.example?.trim()) {
    return [{ en: item.example.trim(), vi: null, note: null }];
  }
  return [];
}

function resolveExercises(item: UserGrammarListItem | null): UserGrammarExerciseItem[] {
  if (!item?.exercises) return [];
  return item.exercises.filter(
    (q) =>
      Boolean(q?.question?.trim()) &&
      Array.isArray(q.options) &&
      q.options.length >= 2 &&
      typeof q.correctIndex === "number" &&
      q.correctIndex >= 0 &&
      q.correctIndex < q.options.length,
  );
}

function getPracticeStorageKey(email?: string | null) {
  const scope = (email ?? "guest").trim().toLowerCase();
  return `toeic_grammar_practice_v1_${scope}`;
}

async function loadPracticeProgress(email?: string | null): Promise<Record<number, GrammarPracticeRecord>> {
  const key = getPracticeStorageKey(email);
  try {
    const raw =
      Platform.OS === "web" && typeof localStorage !== "undefined"
        ? localStorage.getItem(key)
        : await AsyncStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, GrammarPracticeRecord>;
    const out: Record<number, GrammarPracticeRecord> = {};
    Object.entries(parsed).forEach(([k, v]) => {
      const id = Number(k);
      if (Number.isFinite(id) && v && typeof v.bestCorrect === "number" && typeof v.total === "number") {
        out[id] = v;
      }
    });
    return out;
  } catch {
    return {};
  }
}

async function savePracticeProgress(
  email: string | null | undefined,
  data: Record<number, GrammarPracticeRecord>,
): Promise<void> {
  const key = getPracticeStorageKey(email);
  try {
    const serialized = JSON.stringify(data);
    if (Platform.OS === "web" && typeof localStorage !== "undefined") {
      localStorage.setItem(key, serialized);
    } else {
      await AsyncStorage.setItem(key, serialized);
    }
  } catch {
    // Ignore storage write failure
  }
}

export default function GrammarScreen() {
  const { auth, isHydrated } = useAuth();
  const { theme } = useAppTheme();
  const { height, insets, isDesktopWeb, isTablet, rf } = useResponsiveLayout();
  const { isSpeaking, speakText, stopSpeaking } = useVoiceSettings();
  const colors = theme.colors;
  const styles = useThemedStyles(createStyles);

  const [activeTab, setActiveTab] = useState<GrammarTab>("all");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [favoriteLoadingId, setFavoriteLoadingId] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [allGrammars, setAllGrammars] = useState<UserGrammarListItem[]>([]);
  const [favoriteGrammars, setFavoriteGrammars] = useState<UserGrammarListItem[]>([]);
  const [selectedGrammar, setSelectedGrammar] = useState<UserGrammarListItem | null>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailTab, setDetailTab] = useState<DetailTab>("theory");
  const [speakingExampleIdx, setSpeakingExampleIdx] = useState<number | null>(null);

  // Interactive practice state inside the currently opened grammar lesson
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});
  const [practiceHistory, setPracticeHistory] = useState<Record<number, GrammarPracticeRecord>>({});

  useEffect(() => {
    if (!isHydrated) return;
    let active = true;
    void loadPracticeProgress(auth.user?.email).then((records) => {
      if (active) setPracticeHistory(records);
    });
    return () => {
      active = false;
    };
  }, [auth.user?.email, isHydrated]);

  const loadAllSources = useCallback(async () => {
    if (!auth.accessToken) return;
    try {
      setLoading(true);
      setErrorMessage(null);
      const [allResponse, favoriteResponse] = await Promise.all([
        getUserGrammars(auth.accessToken),
        getUserFavoriteGrammars(auth.accessToken),
      ]);
      setAllGrammars(allResponse.data ?? []);
      setFavoriteGrammars(favoriteResponse.data ?? []);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Không thể tải danh sách ngữ pháp.",
      );
    } finally {
      setLoading(false);
    }
  }, [auth.accessToken]);

  useEffect(() => {
    if (!isHydrated || !auth.accessToken) return;
    const timer = setTimeout(() => {
      void loadAllSources();
    }, 0);
    return () => clearTimeout(timer);
  }, [auth.accessToken, isHydrated, loadAllSources]);

  const favoriteIds = useMemo(
    () => new Set(favoriteGrammars.map((item) => item.id)),
    [favoriteGrammars],
  );

  const baseGrammars = useMemo(
    () => (activeTab === "all" ? allGrammars : favoriteGrammars),
    [activeTab, allGrammars, favoriteGrammars],
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { ALL: baseGrammars.length };
    baseGrammars.forEach((item) => {
      const code = (item.category ?? "GENERAL").toUpperCase();
      counts[code] = (counts[code] ?? 0) + 1;
    });
    return counts;
  }, [baseGrammars]);

  const visibleGrammars = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return baseGrammars.filter((item) => {
      const code = (item.category ?? "GENERAL").toUpperCase();
      if (selectedCategory !== "ALL" && code !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      const haystack = [
        item.title,
        item.categoryLabel ?? "",
        item.tips ?? "",
        item.content ?? "",
        item.example ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [baseGrammars, searchQuery, selectedCategory]);

  const totalExercisesCount = useMemo(
    () => allGrammars.reduce((acc, g) => acc + resolveExercises(g).length, 0),
    [allGrammars],
  );

  const completedTopicsCount = useMemo(
    () =>
      allGrammars.filter((g) => {
        const rec = practiceHistory[g.id];
        return Boolean(rec && rec.total > 0 && rec.bestCorrect > 0);
      }).length,
    [allGrammars, practiceHistory],
  );

  const modalScrollRef = useRef<ComponentRef<typeof ScrollView> | null>(null);

  const openGrammarDetail = useCallback(
    async (item: UserGrammarListItem, initialTab: DetailTab = "theory") => {
      if (!auth.accessToken) return;
      stopSpeaking();
      setSpeakingExampleIdx(null);
      setSelectedAnswers({});
      setDetailTab(initialTab);
      setSelectedGrammar(item);
      setDetailVisible(true);
      requestAnimationFrame(() => {
        modalScrollRef.current?.scrollTo({ y: 0, animated: false });
      });

      // Already have rich content & exercises from list payload; still refresh quietly if missing
      const hasRichPayload = resolveExamples(item).length > 0 && Boolean(item.content?.trim());
      if (hasRichPayload) {
        setDetailLoading(false);
        return;
      }

      try {
        setDetailLoading(true);
        setErrorMessage(null);
        const response = await getUserGrammarDetail(auth.accessToken, item.id);
        if (response.data) {
          setSelectedGrammar(response.data);
        }
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : "Không thể tải chi tiết ngữ pháp.",
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [auth.accessToken, stopSpeaking],
  );

  const syncFavoriteState = useCallback(
    (grammarId: number, nextFavorite: boolean) => {
      setAllGrammars((current) =>
        current.map((item) =>
          item.id === grammarId ? { ...item, isFavorite: nextFavorite } : item,
        ),
      );
      setFavoriteGrammars((current) => {
        if (nextFavorite) {
          const existing = current.find((item) => item.id === grammarId);
          if (existing) {
            return current.map((item) =>
              item.id === grammarId ? { ...item, isFavorite: true } : item,
            );
          }
          const sourceItem = allGrammars.find((item) => item.id === grammarId);
          return sourceItem ? [{ ...sourceItem, isFavorite: true }, ...current] : current;
        }
        return current.filter((item) => item.id !== grammarId);
      });
      setSelectedGrammar((current) =>
        current && current.id === grammarId ? { ...current, isFavorite: nextFavorite } : current,
      );
    },
    [allGrammars],
  );

  const toggleFavorite = useCallback(
    async (grammarId: number, isFavorite: boolean) => {
      if (!auth.accessToken || favoriteLoadingId === grammarId) return;
      try {
        setFavoriteLoadingId(grammarId);
        setErrorMessage(null);
        if (isFavorite) {
          await removeUserGrammarFavorite(auth.accessToken, grammarId);
        } else {
          await addUserGrammarFavorite(auth.accessToken, grammarId);
        }
        syncFavoriteState(grammarId, !isFavorite);
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : "Không thể cập nhật trạng thái yêu thích.",
        );
      } finally {
        setFavoriteLoadingId(null);
      }
    },
    [auth.accessToken, favoriteLoadingId, syncFavoriteState],
  );

  const detailExamples = useMemo(() => resolveExamples(selectedGrammar), [selectedGrammar]);
  const detailExercises = useMemo(() => resolveExercises(selectedGrammar), [selectedGrammar]);

  const practiceStats = useMemo(() => {
    let answered = 0;
    let correct = 0;
    detailExercises.forEach((q) => {
      const picked = selectedAnswers[q.id];
      if (typeof picked === "number") {
        answered += 1;
        if (picked === q.correctIndex) correct += 1;
      }
    });
    return { answered, correct, total: detailExercises.length };
  }, [detailExercises, selectedAnswers]);

  const handleSelectOption = useCallback(
    (question: UserGrammarExerciseItem, optIdx: number) => {
      if (!selectedGrammar) return;
      if (typeof selectedAnswers[question.id] === "number") return;

      const nextAnswers = { ...selectedAnswers, [question.id]: optIdx };
      setSelectedAnswers(nextAnswers);

      // Persist score once every exercise in this topic has been answered
      let answeredCount = 0;
      let correctCount = 0;
      detailExercises.forEach((q) => {
        const p = nextAnswers[q.id];
        if (typeof p === "number") {
          answeredCount += 1;
          if (p === q.correctIndex) correctCount += 1;
        }
      });

      if (detailExercises.length > 0 && answeredCount === detailExercises.length) {
        setPracticeHistory((prev) => {
          const old = prev[selectedGrammar.id];
          const updated: Record<number, GrammarPracticeRecord> = {
            ...prev,
            [selectedGrammar.id]: {
              bestCorrect: Math.max(old?.bestCorrect ?? 0, correctCount),
              total: detailExercises.length,
              updatedAt: Date.now(),
            },
          };
          void savePracticeProgress(auth.user?.email, updated);
          return updated;
        });
      }
    },
    [auth.user?.email, detailExercises, selectedAnswers, selectedGrammar],
  );

  const handleSpeakExample = useCallback(
    (idx: number, text: string) => {
      if (isSpeaking && speakingExampleIdx === idx) {
        stopSpeaking();
        setSpeakingExampleIdx(null);
        return;
      }
      stopSpeaking();
      setSpeakingExampleIdx(idx);
      void speakText(text).finally(() => {
        setSpeakingExampleIdx((cur) => (cur === idx ? null : cur));
      });
    },
    [isSpeaking, speakText, speakingExampleIdx, stopSpeaking],
  );

  const nextGrammarInList = useMemo(() => {
    if (!selectedGrammar || visibleGrammars.length < 2) return null;
    const idx = visibleGrammars.findIndex((g) => g.id === selectedGrammar.id);
    if (idx < 0 || idx + 1 >= visibleGrammars.length) return null;
    return visibleGrammars[idx + 1];
  }, [selectedGrammar, visibleGrammars]);

  const detailIsFavorite = selectedGrammar
    ? selectedGrammar.isFavorite || favoriteIds.has(selectedGrammar.id)
    : false;

  const useTwoColGrid = isDesktopWeb || isTablet;

  const renderContentLines = (content: string) => {
    const lines = content.split(/\r?\n/);
    return (
      <View style={styles.theoryBlock}>
        {lines.map((rawLine, idx) => {
          const line = rawLine.trim();
          if (!line) {
            return <View key={`sp-${idx}`} style={{ height: 6 }} />;
          }
          const isSectionHead = /^\d+\.\s+/.test(line);
          const isSubBullet = line.startsWith("•") || line.startsWith("- ");
          if (isSectionHead) {
            return (
              <Text key={`hd-${idx}`} style={[styles.theoryHeading, { fontSize: rf(15) }]}>
                {line}
              </Text>
            );
          }
          if (isSubBullet) {
            const cleanText = line.replace(/^[•-]\s*/, "");
            const colonPos = cleanText.indexOf(":");
            const hasLead = colonPos > 0 && colonPos <= 48;
            return (
              <View key={`bl-${idx}`} style={styles.bulletRow}>
                <View style={styles.bulletDot} />
                <Text style={styles.theoryText}>
                  {hasLead ? (
                    <>
                      <Text style={styles.theoryBold}>{cleanText.slice(0, colonPos + 1)}</Text>
                      {cleanText.slice(colonPos + 1)}
                    </>
                  ) : (
                    cleanText
                  )}
                </Text>
              </View>
            );
          }
          return (
            <Text key={`ln-${idx}`} style={styles.theoryText}>
              {line}
            </Text>
          );
        })}
      </View>
    );
  };

  const renderGrammarCard = (item: UserGrammarListItem) => {
    const isFavorite = item.isFavorite || favoriteIds.has(item.id);
    const cat = getCategoryMeta(item.category, item.categoryLabel);
    const lv = getLevelStyle(item.difficultyLevel);
    const exList = resolveExamples(item);
    const qList = resolveExercises(item);
    const rec = practiceHistory[item.id];
    const previewText = item.tips?.trim() || item.content?.trim() || "Chạm để xem lý thuyết và bài tập.";

    return (
      <View key={item.id} style={useTwoColGrid ? styles.gridItemHalf : styles.gridItemFull}>
        <Pressable
          onPress={() => void openGrammarDetail(item, "theory")}
          style={({ pressed }) => [styles.cardPressWrap, pressed ? { opacity: 0.92 } : null]}
        >
          <SurfaceCard padding="sm" style={styles.grammarCard}>
            <View style={styles.cardTopRow}>
              <View style={styles.cardBadgeGroup}>
                <View style={[styles.categoryBadge, { backgroundColor: cat.softBg }]}>
                  <Ionicons color={cat.tint} name={cat.icon} size={12} />
                  <Text numberOfLines={1} style={[styles.categoryBadgeText, { color: cat.tint }]}>
                    {cat.label}
                  </Text>
                </View>
                <View style={[styles.levelBadge, { backgroundColor: lv.bg }]}>
                  <Text style={[styles.levelBadgeText, { color: lv.color }]}>{lv.label}</Text>
                </View>
                {rec ? (
                  <View style={styles.doneBadge}>
                    <Ionicons color="#059669" name="checkmark-circle" size={12} />
                    <Text style={styles.doneBadgeText}>
                      {rec.bestCorrect}/{rec.total}
                    </Text>
                  </View>
                ) : null}
              </View>

              <Pressable
                hitSlop={10}
                onPress={(e) => {
                  e.stopPropagation?.();
                  void toggleFavorite(item.id, isFavorite);
                }}
                style={styles.favoriteButton}
              >
                {favoriteLoadingId === item.id ? (
                  <ActivityIndicator color={colors.accent} size="small" />
                ) : (
                  <Ionicons
                    color={isFavorite ? "#F5A623" : colors.textMuted}
                    name={isFavorite ? "star" : "star-outline"}
                    size={19}
                  />
                )}
              </Pressable>
            </View>

            <Text numberOfLines={2} style={[styles.grammarTitle, { fontSize: rf(15.5) }]}>
              {item.title}
            </Text>

            <Text numberOfLines={2} style={styles.grammarSubtitle}>
              {previewText}
            </Text>

            {exList[0]?.en ? (
              <View style={styles.cardExampleStrip}>
                <Text numberOfLines={2} style={styles.grammarMeta}>
                  VD: {exList[0].en}
                </Text>
              </View>
            ) : null}

            <View style={styles.cardFooterRow}>
              <Text style={styles.cardFooterMeta}>
                {exList.length} ví dụ · {qList.length} câu thực hành
              </Text>
              {qList.length > 0 ? (
                <Pressable
                  hitSlop={6}
                  onPress={(e) => {
                    e.stopPropagation?.();
                    void openGrammarDetail(item, "practice");
                  }}
                  style={({ pressed }) => [
                    styles.cardPracticePill,
                    pressed ? { opacity: 0.8 } : null,
                  ]}
                >
                  <Ionicons color={colors.primaryDark} name="flash-outline" size={12} />
                  <Text style={styles.cardPracticePillText}>Luyện ngay</Text>
                </Pressable>
              ) : null}
            </View>
          </SurfaceCard>
        </Pressable>
      </View>
    );
  };

  return (
    <>
      <UserScreen hasTabDock={false}>
        <AppHeader
          leftIcon="chevron-back-outline"
          onLeftPress={() => safeBack("/user/home")}
          rightSlot={<AvatarBadge label={auth.user?.fullName?.[0]?.toUpperCase() || "A"} />}
          subtitle="Lý thuyết trọng tâm · Ví dụ song ngữ · Thực hành Part 5"
          title="Ngữ pháp TOEIC"
        />

        {/* Overview & Progress Strip */}
        {allGrammars.length > 0 ? (
          <SurfaceCard padding="sm" style={styles.overviewBanner}>
            <View style={styles.overviewStatsRow}>
              <View style={styles.overviewStatBox}>
                <Text style={styles.overviewStatVal}>{allGrammars.length}</Text>
                <Text style={styles.overviewStatLabel}>Chuyên đề</Text>
              </View>
              <View style={styles.overviewDivider} />
              <View style={styles.overviewStatBox}>
                <Text style={styles.overviewStatVal}>{totalExercisesCount}</Text>
                <Text style={styles.overviewStatLabel}>Câu thực hành</Text>
              </View>
              <View style={styles.overviewDivider} />
              <View style={styles.overviewStatBox}>
                <Text style={[styles.overviewStatVal, { color: "#059669" }]}>
                  {completedTopicsCount}/{allGrammars.length}
                </Text>
                <Text style={styles.overviewStatLabel}>Đã luyện</Text>
              </View>
            </View>
          </SurfaceCard>
        ) : null}

        {/* Search + Tabs + Refresh */}
        <View style={styles.searchRow}>
          <View style={styles.searchBox}>
            <Ionicons color={colors.textMuted} name="search-outline" size={17} />
            <TextInput
              onChangeText={setSearchQuery}
              placeholder="Tìm chuyên đề: danh từ, bị động, mệnh đề, giới từ..."
              placeholderTextColor={colors.textMuted}
              style={styles.searchInput}
              value={searchQuery}
            />
            {searchQuery.length > 0 ? (
              <Pressable hitSlop={8} onPress={() => setSearchQuery("")}>
                <Ionicons color={colors.textMuted} name="close-circle" size={17} />
              </Pressable>
            ) : null}
          </View>
        </View>

        <View style={styles.filterToolbar}>
          <LiquidSegmentedBar
            onChange={setActiveTab}
            options={[
              { value: "all", label: "Tất cả", badge: allGrammars.length },
              { value: "favorites", label: "Yêu thích", badge: favoriteGrammars.length },
            ]}
            style={{ flex: 1 }}
            value={activeTab}
          />
          <LiquidIconButton accessibilityLabel="Tải lại" onPress={() => void loadAllSources()}>
            <Ionicons color={colors.primaryDark} name="refresh" size={17} />
          </LiquidIconButton>
        </View>

        {/* Category filter chips */}
        <ScrollView
          contentContainerStyle={styles.categoryScrollContent}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.categoryScroll}
        >
          {CATEGORY_DEFS.map((cat) => {
            const active = selectedCategory === cat.key;
            const count = categoryCounts[cat.key] ?? 0;
            return (
              <Pressable
                key={cat.key}
                onPress={() => setSelectedCategory(cat.key)}
                style={[
                  styles.categoryChip,
                  active
                    ? { backgroundColor: colors.primary, borderColor: colors.primary }
                    : null,
                ]}
              >
                <Ionicons
                  color={active ? "#FFFFFF" : cat.tint}
                  name={cat.icon}
                  size={14}
                />
                <Text
                  style={[
                    styles.categoryChipText,
                    active ? { color: "#FFFFFF" } : null,
                  ]}
                >
                  {cat.label} ({count})
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {loading ? (
          <View style={styles.feedbackRow}>
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.feedbackText}>Đang tải chuyên đề ngữ pháp...</Text>
          </View>
        ) : null}

        {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}

        {!loading && visibleGrammars.length === 0 ? (
          <SurfaceCard>
            <Text style={styles.emptyText}>
              {searchQuery.trim()
                ? "Không tìm thấy chuyên đề ngữ pháp khớp từ khóa."
                : activeTab === "all"
                  ? "Chưa có điểm ngữ pháp nào trong nhóm này."
                  : "Bạn chưa lưu điểm ngữ pháp yêu thích nào."}
            </Text>
          </SurfaceCard>
        ) : (
          <View style={useTwoColGrid ? styles.gridContainer : styles.listColumn}>
            {visibleGrammars.map(renderGrammarCard)}
          </View>
        )}
      </UserScreen>

      {/* Detailed Reader + Interactive Practice Modal */}
      <Modal
        animationType={isDesktopWeb ? "fade" : "slide"}
        onRequestClose={() => {
          stopSpeaking();
          setDetailVisible(false);
        }}
        transparent
        visible={detailVisible}
      >
        <View style={[styles.sheetBackdrop, isDesktopWeb ? styles.sheetBackdropDesktop : null]}>
          <Pressable
            onPress={() => {
              stopSpeaking();
              setDetailVisible(false);
            }}
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              styles.sheetCard,
              isDesktopWeb ? styles.sheetCardDesktop : null,
              {
                maxHeight: Math.round(height * (isDesktopWeb ? 0.88 : 0.9)),
                paddingBottom: Math.max(insets.bottom, 16) + 12,
              },
            ]}
          >
            {!isDesktopWeb ? <View style={styles.sheetHandle} /> : null}

            {detailLoading ? (
              <View style={styles.sheetLoading}>
                <ActivityIndicator color={colors.primary} />
                <Text style={styles.feedbackText}>Đang tải chi tiết...</Text>
              </View>
            ) : selectedGrammar ? (
              <>
                {/* Sticky Header inside Modal */}
                <View style={styles.sheetHeader}>
                  <View style={styles.sheetHeaderCopy}>
                    <View style={styles.sheetMetaRow}>
                      {(() => {
                        const cat = getCategoryMeta(
                          selectedGrammar.category,
                          selectedGrammar.categoryLabel,
                        );
                        const lv = getLevelStyle(selectedGrammar.difficultyLevel);
                        return (
                          <>
                            <View style={[styles.categoryBadge, { backgroundColor: cat.softBg }]}>
                              <Ionicons color={cat.tint} name={cat.icon} size={12} />
                              <Text style={[styles.categoryBadgeText, { color: cat.tint }]}>
                                {cat.label}
                              </Text>
                            </View>
                            <View style={[styles.levelBadge, { backgroundColor: lv.bg }]}>
                              <Text style={[styles.levelBadgeText, { color: lv.color }]}>
                                {lv.label}
                              </Text>
                            </View>
                          </>
                        );
                      })()}
                    </View>
                    <Text style={[styles.sheetTitle, { fontSize: rf(18.5) }]}>
                      {selectedGrammar.title}
                    </Text>
                  </View>

                  <View style={styles.sheetHeaderActions}>
                    <Pressable
                      hitSlop={8}
                      onPress={() => void toggleFavorite(selectedGrammar.id, detailIsFavorite)}
                      style={styles.sheetIconButton}
                    >
                      <Ionicons
                        color={detailIsFavorite ? "#F5A623" : colors.textMuted}
                        name={detailIsFavorite ? "star" : "star-outline"}
                        size={20}
                      />
                    </Pressable>
                    <Pressable
                      hitSlop={8}
                      onPress={() => {
                        stopSpeaking();
                        setDetailVisible(false);
                      }}
                      style={styles.sheetIconButton}
                    >
                      <Ionicons color={colors.textMuted} name="close" size={20} />
                    </Pressable>
                  </View>
                </View>

                {/* Theory vs. Practice Switcher */}
                <View style={styles.modalTabBar}>
                  <LiquidSegmentedBar
                    onChange={(val) => {
                      stopSpeaking();
                      setSpeakingExampleIdx(null);
                      setDetailTab(val);
                      modalScrollRef.current?.scrollTo({ y: 0, animated: false });
                    }}
                    options={[
                      { value: "theory", label: "Lý thuyết & Ví dụ", badge: detailExamples.length },
                      { value: "practice", label: "Thực hành Part 5", badge: detailExercises.length },
                    ]}
                    value={detailTab}
                  />
                </View>

                <ScrollView
                  ref={modalScrollRef}
                  contentContainerStyle={styles.modalScrollContent}
                  showsVerticalScrollIndicator={false}
                  style={styles.modalScroll}
                >
                  {detailTab === "theory" ? (
                    <>
                      {/* Tips Callout First for Quick Review */}
                      {selectedGrammar.tips?.trim() ? (
                        <View style={styles.tipCallout}>
                          <View style={styles.tipCalloutHead}>
                            <Ionicons color="#D97706" name="bulb" size={16} />
                            <Text style={styles.tipCalloutTitle}>Mẹo ăn điểm nhanh TOEIC Part 5</Text>
                          </View>
                          <Text style={styles.tipCalloutBody}>{selectedGrammar.tips.trim()}</Text>
                        </View>
                      ) : null}

                      {/* Detailed Theory Content */}
                      <View style={styles.sheetSection}>
                        <Text style={styles.sheetSectionLabel}>Cấu trúc & Kiến thức trọng tâm</Text>
                        {renderContentLines(selectedGrammar.content)}
                      </View>

                      {/* Multiple Bilingual TOEIC Examples */}
                      <View style={styles.sheetSection}>
                        <Text style={styles.sheetSectionLabel}>
                          Ví dụ thực tế trong đề TOEIC ({detailExamples.length})
                        </Text>
                        {detailExamples.length === 0 ? (
                          <Text style={styles.feedbackText}>Chưa có ví dụ minh họa.</Text>
                        ) : (
                          <View style={styles.examplesList}>
                            {detailExamples.map((ex, idx) => {
                              const activeAudio = isSpeaking && speakingExampleIdx === idx;
                              return (
                                <View key={`ex-${idx}`} style={styles.exampleCard}>
                                  <View style={styles.exampleCardHead}>
                                    <View style={styles.exampleNumBadge}>
                                      <Text style={styles.exampleNumText}>VD {idx + 1}</Text>
                                    </View>
                                    <Pressable
                                      hitSlop={8}
                                      onPress={() => handleSpeakExample(idx, ex.en)}
                                      style={styles.exampleAudioPill}
                                    >
                                      <Ionicons
                                        color={colors.primary}
                                        name={activeAudio ? "stop-circle-outline" : "volume-high-outline"}
                                        size={14}
                                      />
                                      <Text style={styles.exampleAudioText}>
                                        {activeAudio ? "Dừng" : "Nghe"}
                                      </Text>
                                    </Pressable>
                                  </View>
                                  <Text style={[styles.exampleEnText, { fontSize: rf(15) }]}>
                                    {ex.en}
                                  </Text>
                                  {ex.vi ? <Text style={styles.exampleViText}>{ex.vi}</Text> : null}
                                  {ex.note ? (
                                    <View style={styles.exampleNoteBox}>
                                      <Ionicons color={colors.accent} name="sparkles-outline" size={13} />
                                      <Text style={styles.exampleNoteText}>{ex.note}</Text>
                                    </View>
                                  ) : null}
                                </View>
                              );
                            })}
                          </View>
                        )}
                      </View>

                      {detailExercises.length > 0 ? (
                        <View style={styles.ctaFooter}>
                          <LiquidButton
                            label={`Làm ngay ${detailExercises.length} câu thực hành Part 5 →`}
                            onPress={() => setDetailTab("practice")}
                            variant="primary"
                          />
                        </View>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {detailExercises.length === 0 ? (
                        <SurfaceCard>
                          <Text style={styles.emptyText}>
                            Chuyên đề này chưa có bài thực hành đính kèm.
                          </Text>
                        </SurfaceCard>
                      ) : (
                        <>
                          {/* Practice Progress Bar */}
                          <View style={styles.practiceHeaderCard}>
                            <View style={styles.practiceHeaderTop}>
                              <Text style={styles.practiceProgressTitle}>
                                Tiến độ: {practiceStats.answered}/{practiceStats.total} câu · Đúng{" "}
                                {practiceStats.correct}
                              </Text>
                              {practiceStats.answered > 0 ? (
                                <Pressable
                                  hitSlop={8}
                                  onPress={() => setSelectedAnswers({})}
                                  style={styles.resetQuizBtn}
                                >
                                  <Ionicons color={colors.primaryDark} name="refresh" size={13} />
                                  <Text style={styles.resetQuizText}>Làm lại</Text>
                                </Pressable>
                              ) : null}
                            </View>
                            <View style={styles.progressTrack}>
                              <View
                                style={[
                                  styles.progressFill,
                                  {
                                    width: `${Math.round(
                                      (practiceStats.answered / Math.max(1, practiceStats.total)) * 100,
                                    )}%`,
                                  },
                                ]}
                              />
                            </View>
                          </View>

                          {/* Questions List */}
                          <View style={styles.exercisesList}>
                            {detailExercises.map((q, qIdx) => {
                              const picked = selectedAnswers[q.id];
                              const hasAnswered = typeof picked === "number";
                              const isCorrect = hasAnswered && picked === q.correctIndex;

                              return (
                                <View key={q.id || `q-${qIdx}`} style={styles.exerciseCard}>
                                  <View style={styles.exerciseCardTop}>
                                    <View style={styles.exerciseNumPill}>
                                      <Text style={styles.exerciseNumText}>Câu {qIdx + 1}</Text>
                                    </View>
                                    {hasAnswered ? (
                                      <View
                                        style={[
                                          styles.resultTag,
                                          isCorrect ? styles.resultTagCorrect : styles.resultTagWrong,
                                        ]}
                                      >
                                        <Ionicons
                                          color={isCorrect ? "#059669" : "#DC2626"}
                                          name={isCorrect ? "checkmark-circle" : "close-circle"}
                                          size={13}
                                        />
                                        <Text
                                          style={[
                                            styles.resultTagText,
                                            { color: isCorrect ? "#059669" : "#DC2626" },
                                          ]}
                                        >
                                          {isCorrect ? "Chính xác" : "Chưa đúng"}
                                        </Text>
                                      </View>
                                    ) : null}
                                  </View>

                                  <Text style={[styles.exerciseStem, { fontSize: rf(15) }]}>
                                    {q.question}
                                  </Text>

                                  <View style={styles.optionsGrid}>
                                    {q.options.map((optText, optIdx) => {
                                      const letter = OPTION_LETTERS[optIdx] ?? String(optIdx + 1);
                                      const chosen = picked === optIdx;
                                      const showRight = hasAnswered && optIdx === q.correctIndex;
                                      const showWrong = hasAnswered && chosen && optIdx !== q.correctIndex;
                                      return (
                                        <Pressable
                                          key={`${q.id}-${optIdx}`}
                                          disabled={hasAnswered}
                                          onPress={() => handleSelectOption(q, optIdx)}
                                          style={[
                                            styles.optionBtn,
                                            showRight ? styles.optionBtnCorrect : null,
                                            showWrong ? styles.optionBtnWrong : null,
                                          ]}
                                        >
                                          <View
                                            style={[
                                              styles.optionLetterCircle,
                                              showRight ? styles.optionCircleCorrect : null,
                                              showWrong ? styles.optionCircleWrong : null,
                                            ]}
                                          >
                                            <Text
                                              style={[
                                                styles.optionLetterText,
                                                showRight || showWrong ? { color: "#FFFFFF" } : null,
                                              ]}
                                            >
                                              {letter}
                                            </Text>
                                          </View>
                                          <Text
                                            style={[
                                              styles.optionBodyText,
                                              showRight ? { color: "#065F46", fontWeight: "800" } : null,
                                              showWrong ? { color: "#991B1B", fontWeight: "700" } : null,
                                            ]}
                                          >
                                            {optText}
                                          </Text>
                                        </Pressable>
                                      );
                                    })}
                                  </View>

                                  {hasAnswered && q.explanation ? (
                                    <View style={styles.explanationBox}>
                                      <View style={styles.explanationHead}>
                                        <Ionicons color={colors.primary} name="information-circle" size={15} />
                                        <Text style={styles.explanationTitle}>
                                          Giải thích (Đáp án {OPTION_LETTERS[q.correctIndex] ?? ""})
                                        </Text>
                                      </View>
                                      <Text style={styles.explanationText}>{q.explanation}</Text>
                                    </View>
                                  ) : null}
                                </View>
                              );
                            })}
                          </View>

                          {/* Completion Summary */}
                          {practiceStats.answered === practiceStats.total ? (
                            <View style={styles.summaryCard}>
                              <Text style={styles.summaryTitle}>
                                {practiceStats.correct === practiceStats.total
                                  ? "Xuất sắc! Bạn đã nắm chắc chuyên đề này"
                                  : `Hoàn thành: ${practiceStats.correct}/${practiceStats.total} câu đúng (${Math.round(
                                      (practiceStats.correct / Math.max(1, practiceStats.total)) * 100,
                                    )}%)`}
                              </Text>
                              <Text style={styles.summarySub}>
                                {practiceStats.correct === practiceStats.total
                                  ? `Đạt trọn ${practiceStats.correct}/${practiceStats.total} câu đúng. Sẵn sàng chuyển sang chuyên đề kế tiếp!`
                                  : "Xem lại phần giải thích phía trên hoặc bấm Làm lại để củng cố kiến thức."}
                              </Text>
                              <View style={styles.summaryBtnRow}>
                                <LiquidButton
                                  compact
                                  label="Làm lại"
                                  onPress={() => setSelectedAnswers({})}
                                  variant="glass"
                                />
                                {nextGrammarInList ? (
                                  <LiquidButton
                                    compact
                                    label="Chuyên đề tiếp →"
                                    onPress={() => void openGrammarDetail(nextGrammarInList, "theory")}
                                    style={{ flex: 1 }}
                                    variant="primary"
                                  />
                                ) : null}
                              </View>
                            </View>
                          ) : null}
                        </>
                      )}
                    </>
                  )}
                </ScrollView>
              </>
            ) : (
              <Text style={styles.emptyText}>Không tìm thấy nội dung chi tiết.</Text>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
}

const createStyles = (colors: LiquidThemeColors) =>
  StyleSheet.create({
    overviewBanner: {
      marginBottom: 12,
    },
    overviewStatsRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-around",
      paddingVertical: 2,
    },
    overviewStatBox: {
      alignItems: "center",
      flex: 1,
    },
    overviewStatVal: {
      color: colors.primaryDark,
      fontSize: 18,
      fontWeight: "900",
    },
    overviewStatLabel: {
      color: colors.textMuted,
      fontSize: 11.5,
      fontWeight: "700",
      marginTop: 2,
    },
    overviewDivider: {
      backgroundColor: colors.border,
      height: 26,
      width: 1,
    },
    searchRow: {
      marginBottom: 10,
    },
    searchBox: {
      alignItems: "center",
      backgroundColor: colors.glassFillStrong,
      borderColor: colors.glassBorder,
      borderRadius: 14,
      borderWidth: 1,
      flexDirection: "row",
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: Platform.OS === "web" ? 9 : 6,
    },
    searchInput: {
      color: colors.text,
      flex: 1,
      fontSize: 13.5,
      minWidth: 0,
    },
    filterToolbar: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      marginBottom: 10,
    },
    categoryScroll: {
      marginBottom: 14,
    },
    categoryScrollContent: {
      gap: 8,
      paddingRight: 8,
    },
    categoryChip: {
      alignItems: "center",
      backgroundColor: colors.glassFillStrong,
      borderColor: colors.glassBorder,
      borderRadius: radius.pill,
      borderWidth: 1,
      flexDirection: "row",
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 7,
    },
    categoryChipText: {
      color: colors.text,
      fontSize: 12.5,
      fontWeight: "700",
    },
    feedbackRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      marginBottom: 12,
    },
    feedbackText: {
      color: colors.textMuted,
      fontSize: 13.5,
    },
    errorText: {
      backgroundColor: colors.isDark ? "rgba(239,68,68,0.16)" : "rgba(217,91,91,0.12)",
      borderColor: colors.isDark ? "rgba(248,113,113,0.34)" : "rgba(217,91,91,0.22)",
      borderRadius: 14,
      borderWidth: 1,
      color: colors.danger,
      marginBottom: 12,
      padding: 12,
    },
    emptyText: {
      color: colors.textMuted,
      fontSize: 14,
      textAlign: "center",
    },
    listColumn: {
      gap: 12,
    },
    gridContainer: {
      flexDirection: "row",
      flexWrap: "wrap",
      marginHorizontal: -6,
    },
    gridItemHalf: {
      paddingHorizontal: 6,
      paddingBottom: 12,
      width: "50%",
    },
    gridItemFull: {
      width: "100%",
    },
    cardPressWrap: {
      flex: 1,
    },
    grammarCard: {
      flex: 1,
      gap: 8,
      justifyContent: "space-between",
    },
    cardTopRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
      gap: 8,
    },
    cardBadgeGroup: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
    },
    categoryBadge: {
      alignItems: "center",
      borderRadius: radius.pill,
      flexDirection: "row",
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 3,
    },
    categoryBadgeText: {
      fontSize: 11,
      fontWeight: "800",
    },
    levelBadge: {
      borderRadius: radius.pill,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    levelBadgeText: {
      fontSize: 10.5,
      fontWeight: "900",
    },
    doneBadge: {
      alignItems: "center",
      backgroundColor: "rgba(16,185,129,0.14)",
      borderRadius: radius.pill,
      flexDirection: "row",
      gap: 3,
      paddingHorizontal: 7,
      paddingVertical: 3,
    },
    doneBadgeText: {
      color: "#059669",
      fontSize: 10.5,
      fontWeight: "800",
    },
    favoriteButton: {
      alignItems: "center",
      height: 30,
      justifyContent: "center",
      width: 30,
    },
    grammarTitle: {
      color: colors.text,
      fontWeight: "900",
      lineHeight: 22,
    },
    grammarSubtitle: {
      color: colors.textMuted,
      fontSize: 12.5,
      lineHeight: 18.5,
    },
    cardExampleStrip: {
      backgroundColor: colors.isDark ? "rgba(59,130,246,0.1)" : "rgba(37,99,235,0.06)",
      borderLeftColor: colors.primary,
      borderLeftWidth: 3,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    grammarMeta: {
      color: colors.primaryDark,
      fontSize: 12,
      fontWeight: "700",
      lineHeight: 17,
    },
    cardFooterRow: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      marginTop: 2,
      paddingTop: 8,
    },
    cardFooterMeta: {
      color: colors.textMuted,
      fontSize: 11.5,
      fontWeight: "700",
    },
    cardPracticePill: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radius.pill,
      flexDirection: "row",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    cardPracticePillText: {
      color: colors.primaryDark,
      fontSize: 11.5,
      fontWeight: "800",
    },
    sheetBackdrop: {
      backgroundColor: "rgba(9,16,32,0.52)",
      flex: 1,
      justifyContent: "flex-end",
    },
    sheetBackdropDesktop: {
      alignItems: "center",
      justifyContent: "center",
      padding: 24,
    },
    sheetCard: {
      alignSelf: "center",
      backgroundColor: colors.backgroundStrong,
      borderColor: colors.glassBorder,
      borderTopLeftRadius: 26,
      borderTopRightRadius: 26,
      borderWidth: 1,
      maxWidth: 780,
      overflow: "hidden",
      paddingHorizontal: 20,
      paddingTop: 12,
      width: "100%",
    },
    sheetCardDesktop: {
      borderRadius: 24,
      paddingHorizontal: 24,
      paddingTop: 18,
    },
    sheetHandle: {
      alignSelf: "center",
      backgroundColor: colors.glassBorder,
      borderRadius: radius.pill,
      height: 5,
      marginBottom: 12,
      width: 56,
    },
    sheetLoading: {
      alignItems: "center",
      gap: 8,
      paddingVertical: 36,
    },
    sheetHeader: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 10,
      justifyContent: "space-between",
      marginBottom: 10,
    },
    sheetHeaderCopy: {
      flex: 1,
      gap: 6,
      minWidth: 0,
    },
    sheetMetaRow: {
      alignItems: "center",
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
    },
    sheetHeaderActions: {
      flexDirection: "row",
      gap: 8,
    },
    sheetIconButton: {
      alignItems: "center",
      backgroundColor: colors.glassFillStrong,
      borderColor: colors.glassBorder,
      borderRadius: radius.pill,
      borderWidth: 1,
      height: 36,
      justifyContent: "center",
      width: 36,
    },
    sheetTitle: {
      color: colors.text,
      fontWeight: "900",
      lineHeight: 25,
    },
    modalTabBar: {
      marginBottom: 12,
    },
    modalScroll: {
      flexShrink: 1,
      minHeight: 0,
    },
    modalScrollContent: {
      gap: 14,
      paddingBottom: 16,
    },
    tipCallout: {
      backgroundColor: colors.isDark ? "rgba(245,158,11,0.14)" : "rgba(254,243,199,0.75)",
      borderColor: colors.isDark ? "rgba(245,158,11,0.34)" : "rgba(245,158,11,0.35)",
      borderRadius: 16,
      borderWidth: 1,
      gap: 6,
      padding: 13,
    },
    tipCalloutHead: {
      alignItems: "center",
      flexDirection: "row",
      gap: 6,
    },
    tipCalloutTitle: {
      color: colors.isDark ? "#FBBF24" : "#B45309",
      fontSize: 12.5,
      fontWeight: "900",
      textTransform: "uppercase",
    },
    tipCalloutBody: {
      color: colors.text,
      fontSize: 13.5,
      fontWeight: "600",
      lineHeight: 20,
    },
    sheetSection: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      paddingTop: 12,
    },
    sheetSectionLabel: {
      color: colors.primary,
      fontSize: 12.5,
      fontWeight: "900",
      marginBottom: 8,
      textTransform: "uppercase",
    },
    theoryBlock: {
      gap: 5,
    },
    theoryHeading: {
      color: colors.text,
      fontWeight: "900",
      lineHeight: 22,
      marginTop: 4,
    },
    bulletRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 8,
      paddingLeft: 4,
    },
    bulletDot: {
      backgroundColor: colors.primary,
      borderRadius: 99,
      height: 6,
      marginTop: 8,
      width: 6,
    },
    theoryText: {
      color: colors.text,
      flex: 1,
      fontSize: 14,
      lineHeight: 22,
    },
    theoryBold: {
      color: colors.text,
      fontWeight: "800",
    },
    examplesList: {
      gap: 10,
    },
    exampleCard: {
      backgroundColor: colors.glassFillStrong,
      borderColor: colors.glassBorder,
      borderRadius: 15,
      borderWidth: 1,
      gap: 6,
      padding: 13,
    },
    exampleCardHead: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    exampleNumBadge: {
      backgroundColor: colors.primarySoft,
      borderRadius: radius.pill,
      paddingHorizontal: 9,
      paddingVertical: 2,
    },
    exampleNumText: {
      color: colors.primaryDark,
      fontSize: 11,
      fontWeight: "900",
    },
    exampleAudioPill: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radius.pill,
      flexDirection: "row",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    exampleAudioText: {
      color: colors.primary,
      fontSize: 11.5,
      fontWeight: "800",
    },
    exampleEnText: {
      color: colors.text,
      fontWeight: "800",
      lineHeight: 22,
    },
    exampleViText: {
      color: colors.textMuted,
      fontSize: 13.5,
      lineHeight: 19,
    },
    exampleNoteBox: {
      alignItems: "flex-start",
      backgroundColor: colors.isDark ? "rgba(59,130,246,0.1)" : "rgba(37,99,235,0.06)",
      borderRadius: 10,
      flexDirection: "row",
      gap: 6,
      marginTop: 2,
      paddingHorizontal: 9,
      paddingVertical: 6,
    },
    exampleNoteText: {
      color: colors.primaryDark,
      flex: 1,
      fontSize: 12.5,
      fontWeight: "600",
      lineHeight: 18,
    },
    ctaFooter: {
      marginTop: 4,
    },
    practiceHeaderCard: {
      backgroundColor: colors.glassFillStrong,
      borderColor: colors.glassBorder,
      borderRadius: 15,
      borderWidth: 1,
      gap: 8,
      padding: 13,
    },
    practiceHeaderTop: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    practiceProgressTitle: {
      color: colors.text,
      fontSize: 13.5,
      fontWeight: "800",
    },
    resetQuizBtn: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radius.pill,
      flexDirection: "row",
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    resetQuizText: {
      color: colors.primaryDark,
      fontSize: 12,
      fontWeight: "800",
    },
    progressTrack: {
      backgroundColor: colors.surfaceMuted,
      borderRadius: 99,
      height: 7,
      overflow: "hidden",
    },
    progressFill: {
      backgroundColor: colors.primary,
      borderRadius: 99,
      height: "100%",
    },
    exercisesList: {
      gap: 12,
    },
    exerciseCard: {
      backgroundColor: colors.glassFillStrong,
      borderColor: colors.glassBorder,
      borderRadius: 16,
      borderWidth: 1,
      gap: 10,
      padding: 14,
    },
    exerciseCardTop: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    exerciseNumPill: {
      backgroundColor: colors.primarySoft,
      borderRadius: radius.pill,
      paddingHorizontal: 10,
      paddingVertical: 3,
    },
    exerciseNumText: {
      color: colors.primaryDark,
      fontSize: 11.5,
      fontWeight: "900",
    },
    resultTag: {
      alignItems: "center",
      borderRadius: radius.pill,
      flexDirection: "row",
      gap: 4,
      paddingHorizontal: 9,
      paddingVertical: 3,
    },
    resultTagCorrect: {
      backgroundColor: "rgba(16,185,129,0.14)",
    },
    resultTagWrong: {
      backgroundColor: "rgba(239,68,68,0.14)",
    },
    resultTagText: {
      fontSize: 11.5,
      fontWeight: "800",
    },
    exerciseStem: {
      color: colors.text,
      fontWeight: "700",
      lineHeight: 22.5,
    },
    optionsGrid: {
      gap: 8,
    },
    optionBtn: {
      alignItems: "center",
      backgroundColor: colors.surfaceMuted,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: "row",
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    optionBtnCorrect: {
      backgroundColor: colors.isDark ? "rgba(16,185,129,0.22)" : "rgba(16,185,129,0.13)",
      borderColor: "#10B981",
    },
    optionBtnWrong: {
      backgroundColor: colors.isDark ? "rgba(239,68,68,0.22)" : "rgba(239,68,68,0.12)",
      borderColor: "#EF4444",
    },
    optionLetterCircle: {
      alignItems: "center",
      backgroundColor: colors.backgroundStrong,
      borderColor: colors.border,
      borderRadius: 99,
      borderWidth: 1,
      height: 26,
      justifyContent: "center",
      width: 26,
    },
    optionCircleCorrect: {
      backgroundColor: "#10B981",
      borderColor: "#10B981",
    },
    optionCircleWrong: {
      backgroundColor: "#EF4444",
      borderColor: "#EF4444",
    },
    optionLetterText: {
      color: colors.text,
      fontSize: 12,
      fontWeight: "900",
    },
    optionBodyText: {
      color: colors.text,
      flex: 1,
      fontSize: 14,
      fontWeight: "600",
    },
    explanationBox: {
      backgroundColor: colors.isDark ? "rgba(59,130,246,0.12)" : "rgba(37,99,235,0.07)",
      borderColor: colors.isDark ? "rgba(59,130,246,0.3)" : "rgba(37,99,235,0.18)",
      borderRadius: 12,
      borderWidth: 1,
      gap: 4,
      padding: 11,
    },
    explanationHead: {
      alignItems: "center",
      flexDirection: "row",
      gap: 5,
    },
    explanationTitle: {
      color: colors.primaryDark,
      fontSize: 12,
      fontWeight: "900",
    },
    explanationText: {
      color: colors.text,
      fontSize: 13,
      lineHeight: 19,
    },
    summaryCard: {
      backgroundColor: colors.isDark ? "rgba(16,185,129,0.14)" : "rgba(236,253,245,0.92)",
      borderColor: "rgba(16,185,129,0.35)",
      borderRadius: 16,
      borderWidth: 1,
      gap: 8,
      padding: 15,
    },
    summaryTitle: {
      color: colors.isDark ? "#34D399" : "#065F46",
      fontSize: 15,
      fontWeight: "900",
    },
    summarySub: {
      color: colors.textMuted,
      fontSize: 13,
      lineHeight: 19,
    },
    summaryBtnRow: {
      flexDirection: "row",
      gap: 10,
      marginTop: 4,
    },
  });
