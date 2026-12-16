import { Ionicons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  LayoutChangeEvent,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { LiquidThemeColors, useAppTheme, useThemedStyles } from "@/src/store/theme-store";
import { VoiceRegion } from "@/src/services/tts-player";
import {
  DictionarySemanticNode,
  SemanticDictionaryData,
  VocabularyStudyItem,
  VocabularyTopicItem,
} from "@/src/types/user-api";

export type MindMapRelationKind = "root" | "synonym" | "antonym" | "word_family" | "related";
export type MindMapFilterKind = "all" | MindMapRelationKind;

type MindMapNode = {
  id: string;
  word: string;
  normalized: string;
  kind: MindMapRelationKind;
  kinds: MindMapRelationKind[];
  partOfSpeech?: string | null;
  meaningVi?: string | null;
  ipa?: string | null;
  cefrLevel?: string | null;
  relationLabel?: string | null;
  vocabularyId?: number | null;
};

type MindMapEdge = {
  id: string;
  fromId: string;
  toId: string;
  kind: Exclude<MindMapRelationKind, "root">;
  label: string;
  curveOffset: number;
};

type NodePos = { x: number; y: number };

type VocabularyMindMapProps = {
  data: SemanticDictionaryData;
  enriching?: boolean;
  regenerating?: boolean;
  topics: VocabularyTopicItem[];
  selectedTopicId: number | null;
  topicWords: VocabularyStudyItem[];
  loadingTopicWords?: boolean;
  recentWords: string[];
  savedWords: Record<string, boolean>;
  savingWord: string | null;
  onSelectTopic: (topicId: number | null) => void;
  onLookupWord: (word: string, seed?: Partial<DictionarySemanticNode>) => void;
  onRegenerate: (word: string) => void;
  onFetchNodeDetail?: (word: string) => Promise<SemanticDictionaryData | null>;
  onSpeakText: (text: string, overrides?: { region?: VoiceRegion }) => void;
  onSaveFlashcard: (item: {
    word: string;
    meaningVi?: string | null;
    ipa?: string | null;
    exampleSentence?: string | null;
  }) => void;
};

const NODE_WIDTH = 166;
const NODE_HEIGHT = 56;
const ROOT_WIDTH = 186;
const ROOT_HEIGHT = 62;
const VIRTUAL_W = 980;
const VIRTUAL_H = 600;

const KIND_PALETTE: Record<
  MindMapRelationKind,
  {
    bg: string;
    border: string;
    edge: string;
    labelColor: string;
    badgeBg: string;
    badgeText: string;
    viLabel: string;
    shortTag: string;
    dashArray?: string;
  }
> = {
  root: {
    bg: "#1E2430",
    border: "#0F172A",
    edge: "#1E2430",
    labelColor: "#1E2430",
    badgeBg: "#1E2430",
    badgeText: "#FFFFFF",
    viLabel: "Từ gốc",
    shortTag: "ROOT WORD",
  },
  synonym: {
    bg: "#5B63E8",
    border: "#4F46E5",
    edge: "#6366F1",
    labelColor: "#5B63E8",
    badgeBg: "#EEF2FF",
    badgeText: "#4338CA",
    viLabel: "Đồng nghĩa",
    shortTag: "SYNONYM",
  },
  antonym: {
    bg: "#E57335",
    border: "#D96023",
    edge: "#E57335",
    labelColor: "#D96023",
    badgeBg: "#FFF7ED",
    badgeText: "#C2410C",
    viLabel: "Trái nghĩa",
    shortTag: "ANTONYM",
    dashArray: "7 5",
  },
  word_family: {
    bg: "#279B6E",
    border: "#1E845C",
    edge: "#279B6E",
    labelColor: "#1E845C",
    badgeBg: "#ECFDF5",
    badgeText: "#047857",
    viLabel: "Họ từ",
    shortTag: "WORD FAMILY",
    dashArray: "3 5",
  },
  related: {
    bg: "#0284C7",
    border: "#0369A1",
    edge: "#38BDF8",
    labelColor: "#0284C7",
    badgeBg: "#F0F9FF",
    badgeText: "#0369A1",
    viLabel: "Liên quan",
    shortTag: "RELATED",
    dashArray: "5 4",
  },
};

function shortPos(pos?: string | null): string {
  if (!pos) return "";
  const p = pos.trim().toLowerCase();
  if (p === "noun" || p === "n" || p.startsWith("noun")) return "n";
  if (p === "verb" || p === "v" || p.startsWith("verb")) return "v";
  if (p === "adjective" || p === "adj" || p.startsWith("adj")) return "adj";
  if (p === "adverb" || p === "adv" || p.startsWith("adv")) return "adv";
  if (p === "preposition" || p === "prep") return "prep";
  if (p === "conjunction" || p === "conj") return "conj";
  if (p === "phrase" || p === "idiom") return "phr";
  return p.slice(0, 4);
}

function fullPosLabel(pos?: string | null): string {
  if (!pos) return "";
  const p = pos.trim().toLowerCase();
  if (p === "n" || p === "noun") return "noun";
  if (p === "v" || p === "verb") return "verb";
  if (p === "adj" || p === "adjective") return "adjective";
  if (p === "adv" || p === "adverb") return "adverb";
  return p;
}

function formatEdgeLabel(kind: Exclude<MindMapRelationKind, "root">, pos?: string | null, rawLabel?: string | null): string {
  if (kind === "synonym") return "synonym";
  if (kind === "antonym") return "antonym";
  if (kind === "word_family") {
    const p = fullPosLabel(pos);
    return p ? `family - ${p}` : "word family";
  }
  if (rawLabel && rawLabel.trim().length > 0 && rawLabel.trim().length <= 16) {
    return rawLabel.trim().toLowerCase();
  }
  return "related";
}

function buildGraphFromData(data: SemanticDictionaryData): {
  nodes: MindMapNode[];
  edges: MindMapEdge[];
} {
  const rootNorm = (data.normalizedWord || data.word || "").trim().toLowerCase();
  const rootId = `node:${rootNorm}`;

  const nodeMap = new Map<string, MindMapNode>();
  nodeMap.set(rootNorm, {
    id: rootId,
    word: data.word,
    normalized: rootNorm,
    kind: "root",
    kinds: ["root"],
    partOfSpeech: data.partOfSpeech,
    meaningVi: data.meaningVi,
    ipa: data.ipa,
    cefrLevel: data.cefrLevel,
    vocabularyId: data.vocabularyId,
  });

  const rawEdges: {
    toNorm: string;
    kind: Exclude<MindMapRelationKind, "root">;
    label: string;
  }[] = [];

  const registerList = (
    list: DictionarySemanticNode[] | undefined,
    kind: Exclude<MindMapRelationKind, "root">,
    maxItems: number,
  ) => {
    if (!list || list.length === 0) return;
    let added = 0;
    for (const item of list) {
      if (added >= maxItems) break;
      const w = (item.word || "").trim();
      const norm = w.toLowerCase();
      if (!norm || norm === rootNorm) continue;

      const existing = nodeMap.get(norm);
      if (!existing) {
        nodeMap.set(norm, {
          id: `node:${norm}`,
          word: w,
          normalized: norm,
          kind,
          kinds: [kind],
          partOfSpeech: item.partOfSpeech,
          meaningVi: item.meaningVi,
          ipa: item.ipa,
          cefrLevel: item.cefrLevel,
          relationLabel: item.relationLabel,
          vocabularyId: item.vocabularyId,
        });
      } else {
        if (!existing.kinds.includes(kind)) {
          existing.kinds.push(kind);
        }
        if (!existing.meaningVi && item.meaningVi) existing.meaningVi = item.meaningVi;
        if (!existing.partOfSpeech && item.partOfSpeech) existing.partOfSpeech = item.partOfSpeech;
        if (!existing.ipa && item.ipa) existing.ipa = item.ipa;
      }

      const dupEdge = rawEdges.some((e) => e.toNorm === norm && e.kind === kind);
      if (!dupEdge) {
        rawEdges.push({
          toNorm: norm,
          kind,
          label: formatEdgeLabel(kind, item.partOfSpeech || existing?.partOfSpeech, item.relationLabel),
        });
        added++;
      }
    }
  };

  // Word family first so shared words (e.g. "use" = both word_family & synonym) keep green card + dual edges
  registerList(data.semanticNetwork?.wordFamily, "word_family", 6);
  registerList(data.semanticNetwork?.synonyms, "synonym", 6);
  registerList(data.semanticNetwork?.antonyms, "antonym", 5);
  registerList(data.semanticNetwork?.relatedWords, "related", 4);

  const edgeCountByTarget = new Map<string, number>();
  for (const e of rawEdges) {
    edgeCountByTarget.set(e.toNorm, (edgeCountByTarget.get(e.toNorm) ?? 0) + 1);
  }
  const edgeIdxByTarget = new Map<string, number>();

  const edges: MindMapEdge[] = rawEdges.map((e, idx) => {
    const total = edgeCountByTarget.get(e.toNorm) ?? 1;
    const seen = edgeIdxByTarget.get(e.toNorm) ?? 0;
    edgeIdxByTarget.set(e.toNorm, seen + 1);
    const curveOffset = total === 1 ? 0 : (seen - (total - 1) / 2) * 34;
    return {
      id: `edge:${idx}:${e.kind}:${e.toNorm}`,
      fromId: rootId,
      toId: `node:${e.toNorm}`,
      kind: e.kind,
      label: e.label,
      curveOffset,
    };
  });

  return {
    nodes: Array.from(nodeMap.values()),
    edges,
  };
}

function computeInitialPositions(nodes: MindMapNode[], reserveRightSpace: boolean): Record<string, NodePos> {
  const positions: Record<string, NodePos> = {};
  const root = nodes.find((n) => n.kind === "root");
  if (!root) return positions;

  // Anchor root cleanly at lower-center (MemoWord classic silhouette)
  const rootX = reserveRightSpace ? 360 : VIRTUAL_W * 0.5;
  const rootY = 448;
  positions[root.id] = { x: rootX, y: rootY };

  const antonyms = nodes.filter((n) => n.kind === "antonym");
  const synonyms = nodes.filter((n) => n.kind === "synonym");
  const families = nodes.filter((n) => n.kind === "word_family");
  const related = nodes.filter((n) => n.kind === "related");

  const placeArc = (
    list: MindMapNode[],
    startDeg: number,
    endDeg: number,
    baseRadiusX: number,
    baseRadiusY: number,
    staggerStep = 34,
  ) => {
    const n = list.length;
    if (n === 0) return;
    list.forEach((node, i) => {
      const t = n === 1 ? 0.5 : i / (n - 1);
      const deg = startDeg + (endDeg - startDeg) * t;
      const rad = (deg * Math.PI) / 180;
      const stagger = i % 2 === 0 ? 0 : staggerStep;
      positions[node.id] = {
        x: rootX + Math.cos(rad) * (baseRadiusX + stagger * 0.6),
        y: rootY + Math.sin(rad) * (baseRadiusY + stagger),
      };
    });
  };

  // Antonyms along top center-arc (staggered like misuse & disuse)
  placeArc(antonyms, -104, -64, 240, 295, -54);

  // Synonyms split smoothly: upper-left & upper-right flanks
  const synLeft = synonyms.filter((_, idx) => idx % 2 === 0);
  const synRight = synonyms.filter((_, idx) => idx % 2 === 1);
  placeArc(synLeft, -156, -124, 280, 255, 36);
  placeArc(synRight, -46, -24, 265, 225, 32);

  // Word Family: first item on lower-left (like "use"), rest fanned along right-middle & lower-right
  if (families.length === 1) {
    placeArc(families, -10, -10, 270, 140, 0);
  } else if (families.length > 1) {
    const famLeft = [families[0]];
    const famRight = families.slice(1);
    placeArc(famLeft, 198, 198, 250, 175, 0);
    placeArc(famRight, -24, 10, 305, 210, -40);
  }

  // Related words along gentle bottom-left / bottom-right wings
  if (related.length > 0) {
    placeArc(related, 148, 32, 260, 130, 26);
  }

  // Fast 28-step AABB box-repulsion pass so NO two node cards ever overlap
  const movableIds = nodes.filter((n) => n.kind !== "root").map((n) => n.id);
  const padX = NODE_WIDTH + 22;
  const padY = NODE_HEIGHT + 22;

  for (let iter = 0; iter < 28; iter++) {
    for (let i = 0; i < movableIds.length; i++) {
      const aId = movableIds[i];
      const a = positions[aId];
      if (!a) continue;

      // Keep clear of Root box
      const dxR = a.x - rootX;
      const dyR = a.y - rootY;
      const minRx = (NODE_WIDTH + ROOT_WIDTH) * 0.5 + 24;
      const minRy = (NODE_HEIGHT + ROOT_HEIGHT) * 0.5 + 24;
      if (Math.abs(dxR) < minRx && Math.abs(dyR) < minRy) {
        const pushX = minRx - Math.abs(dxR);
        const pushY = minRy - Math.abs(dyR);
        if (pushX < pushY) a.x += (dxR >= 0 ? 1 : -1) * pushX * 0.6;
        else a.y += (dyR >= 0 ? 1 : -1) * pushY * 0.6;
      }

      // Repel against sibling nodes
      for (let j = i + 1; j < movableIds.length; j++) {
        const bId = movableIds[j];
        const b = positions[bId];
        if (!b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = padX - Math.abs(dx);
        const overlapY = padY - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          if (overlapX < overlapY) {
            const sign = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
            const shift = overlapX * 0.52;
            a.x -= sign * shift;
            b.x += sign * shift;
          } else {
            const sign = dy === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dy);
            const shift = overlapY * 0.52;
            a.y -= sign * shift;
            b.y += sign * shift;
          }
        }
      }

      // Soft bounding clamp inside virtual canvas
      const maxRight = reserveRightSpace ? VIRTUAL_W - 290 : VIRTUAL_W - 105;
      a.x = Math.max(105, Math.min(maxRight, a.x));
      a.y = Math.max(82, Math.min(VIRTUAL_H - 72, a.y));
    }
  }

  return positions;
}

export default function VocabularyMindMap({
  data,
  enriching = false,
  regenerating = false,
  topics,
  selectedTopicId,
  topicWords,
  loadingTopicWords = false,
  recentWords,
  savedWords,
  savingWord,
  onSelectTopic,
  onLookupWord,
  onRegenerate,
  onFetchNodeDetail,
  onSpeakText,
  onSaveFlashcard,
}: VocabularyMindMapProps) {
  const { theme } = useAppTheme();
  const colors = theme.colors;
  const styles = useThemedStyles(createStyles);

  const [canvasSize, setCanvasSize] = useState({ width: 920, height: 560 });
  const [filterKind, setFilterKind] = useState<MindMapFilterKind>("all");
  const [networkSearch, setNetworkSearch] = useState("");
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);

  const [topicPickerOpen, setTopicPickerOpen] = useState(false);
  const [wordPickerOpen, setWordPickerOpen] = useState(false);
  const [pickerFilter, setPickerFilter] = useState("");

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [nodePositions, setNodePositions] = useState<Record<string, NodePos>>({});
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);

  const [detailCache, setDetailCache] = useState<Record<string, SemanticDictionaryData>>({});
  const [loadingNodeDetail, setLoadingNodeDetail] = useState(false);

  const isWideCanvas = canvasSize.width >= 820;

  const { nodes, edges } = useMemo(() => buildGraphFromData(data), [data]);

  const rootNode = useMemo(() => nodes.find((n) => n.kind === "root") ?? nodes[0], [nodes]);

  const computeFitTransform = useCallback(
    (posMap: Record<string, NodePos>, boxW: number, boxH: number, withDrawer: boolean) => {
      const pts = Object.values(posMap);
      if (pts.length === 0 || boxW <= 0 || boxH <= 0) {
        return { scale: 1, x: 0, y: 0 };
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        minX = Math.min(minX, p.x - ROOT_WIDTH * 0.55);
        maxX = Math.max(maxX, p.x + ROOT_WIDTH * 0.55);
        minY = Math.min(minY, p.y - ROOT_HEIGHT * 0.65);
        maxY = Math.max(maxY, p.y + ROOT_HEIGHT * 0.65);
      }
      const usableW = Math.max(260, boxW - (withDrawer ? 330 : 48));
      const usableH = Math.max(240, boxH - 120);
      const graphW = Math.max(220, maxX - minX);
      const graphH = Math.max(180, maxY - minY);
      const scale = Math.max(0.62, Math.min(1.06, Math.min(usableW / graphW, usableH / graphH)));
      const centerX = (minX + maxX) * 0.5;
      const centerY = (minY + maxY) * 0.5;
      const targetCenterX = withDrawer ? (boxW - 310) * 0.5 : boxW * 0.5;
      const targetCenterY = boxH * 0.52;
      return {
        scale,
        x: targetCenterX - centerX * scale,
        y: targetCenterY - centerY * scale,
      };
    },
    [],
  );

  // Recompute layout whenever root data or network changes
  useEffect(() => {
    const reserveRight = canvasSize.width >= 820;
    const nextPositions = computeInitialPositions(nodes, reserveRight);
    setNodePositions(nextPositions);
    setFilterKind("all");
    setNetworkSearch("");
    if (rootNode) {
      setSelectedNodeId(rootNode.id);
      setDrawerOpen(true);
    }
    const fit = computeFitTransform(nextPositions, canvasSize.width, canvasSize.height, reserveRight);
    setZoom(fit.scale);
    setPan({ x: fit.x, y: fit.y });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.normalizedWord, nodes.length]);

  const handleResetLayout = useCallback(() => {
    const reserveRight = isWideCanvas && drawerOpen;
    const fresh = computeInitialPositions(nodes, reserveRight);
    setNodePositions(fresh);
    const fit = computeFitTransform(fresh, canvasSize.width, canvasSize.height, reserveRight);
    setZoom(fit.scale);
    setPan({ x: fit.x, y: fit.y });
  }, [canvasSize.height, canvasSize.width, computeFitTransform, drawerOpen, isWideCanvas, nodes]);

  const handleFitView = useCallback(() => {
    const fit = computeFitTransform(nodePositions, canvasSize.width, canvasSize.height, isWideCanvas && drawerOpen);
    setZoom(fit.scale);
    setPan({ x: fit.x, y: fit.y });
  }, [canvasSize.height, canvasSize.width, computeFitTransform, drawerOpen, isWideCanvas, nodePositions]);

  // Counts for top-right filter pills
  const counts = useMemo(() => {
    let syn = 0;
    let ant = 0;
    let fam = 0;
    let rel = 0;
    for (const n of nodes) {
      if (n.kind === "synonym") syn++;
      else if (n.kind === "antonym") ant++;
      else if (n.kind === "word_family") fam++;
      else if (n.kind === "related") rel++;
    }
    return {
      all: nodes.length,
      root: 1,
      synonym: syn,
      antonym: ant,
      word_family: fam,
      related: rel,
    };
  }, [nodes]);

  // Visibility and search highlight logic
  const searchTerm = networkSearch.trim().toLowerCase();

  const visibleNodeIds = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) {
      if (filterKind === "all" || n.kind === "root" || n.kind === filterKind || n.kinds.includes(filterKind)) {
        set.add(n.id);
      }
    }
    return set;
  }, [filterKind, nodes]);

  const visibleEdges = useMemo(() => {
    return edges.filter((e) => {
      if (!visibleNodeIds.has(e.fromId) || !visibleNodeIds.has(e.toId)) return false;
      if (filterKind !== "all" && filterKind !== "root" && e.kind !== filterKind) return false;
      return true;
    });
  }, [edges, filterKind, visibleNodeIds]);

  const nodeMatchesSearch = useCallback(
    (n: MindMapNode) => {
      if (!searchTerm) return true;
      return (
        n.word.toLowerCase().includes(searchTerm) ||
        (n.meaningVi || "").toLowerCase().includes(searchTerm) ||
        (n.partOfSpeech || "").toLowerCase().includes(searchTerm)
      );
    },
    [searchTerm],
  );

  // Selected node & detail enrichment
  const selectedNode = useMemo(() => {
    return nodes.find((n) => n.id === selectedNodeId) ?? rootNode ?? null;
  }, [nodes, rootNode, selectedNodeId]);

  const selectedDetail: SemanticDictionaryData | null = useMemo(() => {
    if (!selectedNode) return data;
    if (selectedNode.kind === "root") return data;
    return detailCache[selectedNode.normalized] ?? null;
  }, [data, detailCache, selectedNode]);

  const handleSelectNode = useCallback(
    async (node: MindMapNode) => {
      setSelectedNodeId(node.id);
      setDrawerOpen(true);
      if (node.kind === "root") return;
      if (detailCache[node.normalized] || !onFetchNodeDetail) return;
      try {
        setLoadingNodeDetail(true);
        const fetched = await onFetchNodeDetail(node.word);
        if (fetched) {
          setDetailCache((prev) => ({ ...prev, [node.normalized]: fetched }));
        }
      } catch {
        // Keep lightweight node preview
      } finally {
        setLoadingNodeDetail(false);
      }
    },
    [detailCache, onFetchNodeDetail],
  );

  // Canvas Pan state via refs for smooth 60 FPS drag on Web & Native
  const panRef = useRef(pan);
  panRef.current = pan;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const nodePositionsRef = useRef(nodePositions);
  nodePositionsRef.current = nodePositions;

  const canvasPanStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);

  const canvasPanResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4,
        onPanResponderGrant: () => {
          canvasPanStartRef.current = {
            x: 0,
            y: 0,
            panX: panRef.current.x,
            panY: panRef.current.y,
          };
        },
        onPanResponderMove: (_, gs) => {
          if (!canvasPanStartRef.current) return;
          setPan({
            x: canvasPanStartRef.current.panX + gs.dx,
            y: canvasPanStartRef.current.panY + gs.dy,
          });
        },
        onPanResponderRelease: () => {
          canvasPanStartRef.current = null;
        },
      }),
    [],
  );

  // Web pointer dragging for individual nodes (snappy & zero-drop)
  const startWebNodeDrag = useCallback(
    (node: MindMapNode, event: any) => {
      if (Platform.OS !== "web") return;
      event?.stopPropagation?.();
      const startClientX = event?.clientX ?? event?.nativeEvent?.clientX ?? 0;
      const startClientY = event?.clientY ?? event?.nativeEvent?.clientY ?? 0;
      const startPos = nodePositionsRef.current[node.id] ?? { x: 400, y: 300 };
      let moved = false;

      setDraggingNodeId(node.id);

      const handleMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startClientX;
        const dy = ev.clientY - startClientY;
        if (!moved && Math.hypot(dx, dy) > 5) {
          moved = true;
        }
        if (moved) {
          const z = zoomRef.current || 1;
          setNodePositions((prev) => ({
            ...prev,
            [node.id]: {
              x: startPos.x + dx / z,
              y: startPos.y + dy / z,
            },
          }));
        }
      };

      const handleUp = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        setDraggingNodeId(null);
        if (!moved) {
          void handleSelectNode(node);
        }
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
    },
    [handleSelectNode],
  );

  const startWebCanvasPan = useCallback((event: any) => {
    if (Platform.OS !== "web") return;
    if (event?.button !== undefined && event.button !== 0) return;
    const startClientX = event?.clientX ?? event?.nativeEvent?.clientX ?? 0;
    const startClientY = event?.clientY ?? event?.nativeEvent?.clientY ?? 0;
    const startPan = { ...panRef.current };

    const handleMove = (ev: PointerEvent) => {
      setPan({
        x: startPan.x + (ev.clientX - startClientX),
        y: startPan.y + (ev.clientY - startClientY),
      });
    };

    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
  }, []);

  const handleCanvasLayout = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    if (w > 100 && h > 100 && (Math.abs(w - canvasSize.width) > 16 || Math.abs(h - canvasSize.height) > 16)) {
      setCanvasSize({ width: w, height: h });
      const fit = computeFitTransform(nodePositionsRef.current, w, h, w >= 820 && drawerOpen);
      setZoom(fit.scale);
      setPan({ x: fit.x, y: fit.y });
    }
  };

  const selectedTopic = useMemo(
    () => topics.find((t) => t.id === selectedTopicId) ?? null,
    [selectedTopicId, topics],
  );

  const wordOptions = useMemo(() => {
    if (selectedTopicId !== null && topicWords.length > 0) {
      return topicWords.map((w) => ({
        word: w.word,
        meaningVi: w.meaningVi,
        ipa: w.ipa,
        partOfSpeech: w.partOfSpeech,
      }));
    }
    const base = [data.word, ...recentWords].filter(Boolean);
    const seen = new Set<string>();
    const out: { word: string; meaningVi?: string | null; ipa?: string | null; partOfSpeech?: string | null }[] =
      [];
    for (const w of base) {
      const k = w.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push({ word: w.trim() });
    }
    return out;
  }, [data.word, recentWords, selectedTopicId, topicWords]);

  const filteredWordOptions = useMemo(() => {
    const f = pickerFilter.trim().toLowerCase();
    if (!f) return wordOptions;
    return wordOptions.filter(
      (o) => o.word.toLowerCase().includes(f) || (o.meaningVi || "").toLowerCase().includes(f),
    );
  }, [pickerFilter, wordOptions]);

  const renderEdgesLayer = () => {
    if (Platform.OS === "web") {
      const svgChildren: React.ReactNode[] = [];
      for (const edge of visibleEdges) {
        const from = nodePositions[edge.fromId];
        const to = nodePositions[edge.toId];
        if (!from || !to) continue;

        const targetNode = nodes.find((n) => n.id === edge.toId);
        const dimmed = searchTerm.length > 0 && targetNode ? !nodeMatchesSearch(targetNode) : false;
        const isHighlighted = selectedNodeId === edge.toId || selectedNodeId === edge.fromId;
        const palette = KIND_PALETTE[edge.kind];

        const mx = (from.x + to.x) * 0.5;
        const my = (from.y + to.y) * 0.5;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.max(1, Math.hypot(dx, dy));
        const nx = -dy / len;
        const ny = dx / len;
        const cx = mx + nx * edge.curveOffset;
        const cy = my + ny * edge.curveOffset;

        // Quadratic Bezier midpoint at t = 0.52 (slightly closer to child so labels around root never crowd!)
        const t = 0.54;
        const lx = (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * cx + t * t * to.x;
        const ly = (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * cy + t * t * to.y;

        const d =
          edge.curveOffset === 0
            ? `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)}`
            : `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;

        svgChildren.push(
          React.createElement("path", {
            key: `${edge.id}:path`,
            d,
            fill: "none",
            stroke: palette.edge,
            strokeWidth: isHighlighted ? 2.4 : 1.9,
            strokeDasharray: palette.dashArray,
            strokeLinecap: "round",
            opacity: dimmed ? 0.16 : isHighlighted ? 0.92 : 0.72,
          }),
        );

        svgChildren.push(
          React.createElement(
            "text",
            {
              key: `${edge.id}:label`,
              x: lx.toFixed(1),
              y: ly.toFixed(1),
              fill: palette.labelColor,
              fontSize: "11",
              fontWeight: "600",
              textAnchor: "middle",
              dominantBaseline: "central",
              opacity: dimmed ? 0.16 : 0.92,
              style: {
                paintOrder: "stroke",
                stroke: colors.isDark ? "#0F172A" : "#FFFFFF",
                strokeWidth: "5px",
                strokeLinejoin: "round",
                userSelect: "none",
                pointerEvents: "none",
              },
            },
            edge.label,
          ),
        );
      }

      return React.createElement(
        "svg",
        {
          width: VIRTUAL_W * 2,
          height: VIRTUAL_H * 2,
          viewBox: `0 0 ${VIRTUAL_W * 2} ${VIRTUAL_H * 2}`,
          style: {
            position: "absolute",
            left: 0,
            top: 0,
            overflow: "visible",
            pointerEvents: "none",
          },
        },
        ...svgChildren,
      );
    }

    // Native iOS/Android rotated-View connector fallback (zero extra native deps)
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {visibleEdges.map((edge) => {
          const from = nodePositions[edge.fromId];
          const to = nodePositions[edge.toId];
          if (!from || !to) return null;
          const targetNode = nodes.find((n) => n.id === edge.toId);
          const dimmed = searchTerm.length > 0 && targetNode ? !nodeMatchesSearch(targetNode) : false;
          const palette = KIND_PALETTE[edge.kind];
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const length = Math.max(1, Math.hypot(dx, dy));
          const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
          const midX = (from.x + to.x) * 0.5;
          const midY = (from.y + to.y) * 0.5;
          const borderStyle =
            edge.kind === "antonym" || edge.kind === "related"
              ? "dashed"
              : edge.kind === "word_family"
                ? "dotted"
                : "solid";

          return (
            <React.Fragment key={edge.id}>
              <View
                style={{
                  position: "absolute",
                  left: midX - length * 0.5,
                  top: midY - 1,
                  width: length,
                  height: 0,
                  borderTopWidth: 2,
                  borderColor: palette.edge,
                  borderStyle,
                  opacity: dimmed ? 0.16 : 0.78,
                  transform: [{ rotate: `${angleDeg}deg` }],
                }}
              />
              <View
                style={{
                  position: "absolute",
                  left: midX - 42,
                  top: midY - 10,
                  width: 84,
                  alignItems: "center",
                  opacity: dimmed ? 0.16 : 0.95,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    fontSize: 10,
                    fontWeight: "600",
                    color: palette.labelColor,
                    backgroundColor: colors.isDark ? "rgba(15,23,42,0.9)" : "rgba(255,255,255,0.92)",
                    paddingHorizontal: 4,
                    borderRadius: 4,
                  }}
                >
                  {edge.label}
                </Text>
              </View>
            </React.Fragment>
          );
        })}
      </View>
    );
  };

  const renderDetailCard = (floating: boolean) => {
    if (!selectedNode) return null;
    const isRoot = selectedNode.kind === "root";
    const palette = KIND_PALETTE[selectedNode.kind];
    const activeDetail = selectedDetail;
    const displayIpa = activeDetail?.ipa || selectedNode.ipa || "";
    const displayPos = activeDetail?.partOfSpeech || selectedNode.partOfSpeech || "";
    const displayMeaningVi = activeDetail?.meaningVi || selectedNode.meaningVi || "Đang tải nghĩa...";
    const displayMeaningEn = activeDetail?.meaningEn || null;
    const displayExamples = activeDetail?.examples ?? (isRoot ? data.examples : []);

    // Word family & relation lists (always show root's full network when viewing root, or node's own when loaded)
    const familyList = activeDetail?.semanticNetwork?.wordFamily?.length
      ? activeDetail.semanticNetwork.wordFamily
      : isRoot
        ? data.semanticNetwork.wordFamily
        : [];
    const synList = activeDetail?.semanticNetwork?.synonyms?.length
      ? activeDetail.semanticNetwork.synonyms
      : isRoot
        ? data.semanticNetwork.synonyms
        : [];
    const antList = activeDetail?.semanticNetwork?.antonyms?.length
      ? activeDetail.semanticNetwork.antonyms
      : isRoot
        ? data.semanticNetwork.antonyms
        : [];

    const normKey = selectedNode.normalized;
    const isSaved = Boolean(savedWords[normKey]);

    const jumpOrSelect = (word: string, seed?: DictionarySemanticNode) => {
      const target = nodes.find((n) => n.normalized === word.trim().toLowerCase());
      if (target) {
        void handleSelectNode(target);
      } else {
        onLookupWord(word, seed);
      }
    };

    return (
      <View style={[styles.detailCard, floating ? styles.detailCardFloating : styles.detailCardInline]}>
        <ScrollView
          nestedScrollEnabled
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.detailScrollContent}
        >
          {/* Top Badges + Close */}
          <View style={styles.detailTopRow}>
            <View style={styles.detailBadgeGroup}>
              <View style={[styles.detailKindBadge, { backgroundColor: palette.badgeBg }]}>
                <Text style={[styles.detailKindBadgeText, { color: palette.badgeText }]}>
                  {palette.shortTag}
                </Text>
              </View>
              {displayPos ? (
                <View style={styles.detailPosBadge}>
                  <Text style={styles.detailPosBadgeText}>{displayPos.toUpperCase()}</Text>
                </View>
              ) : null}
            </View>
            {floating ? (
              <Pressable
                accessibilityLabel="Đóng bảng chi tiết"
                hitSlop={8}
                onPress={() => setDrawerOpen(false)}
                style={styles.detailCloseBtn}
              >
                <Ionicons color={colors.textMuted} name="close" size={16} />
              </Pressable>
            ) : null}
          </View>

          {/* Word Headword */}
          <Text style={styles.detailHeadword}>{selectedNode.word}</Text>

          {/* UK & US Pronunciation Buttons */}
          <View style={styles.pronRow}>
            <Pressable
              onPress={() => onSpeakText(selectedNode.word, { region: "UK" })}
              style={styles.pronBtn}
            >
              <Ionicons color={colors.textMuted} name="volume-medium-outline" size={14} />
              <Text style={styles.pronBtnText}>
                UK {displayIpa ? displayIpa : ""}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => onSpeakText(selectedNode.word, { region: "US" })}
              style={styles.pronBtn}
            >
              <Ionicons color={colors.textMuted} name="volume-medium-outline" size={14} />
              <Text style={styles.pronBtnText}>
                US {displayIpa ? displayIpa : ""}
              </Text>
            </Pressable>
          </View>

          {/* Soft Meaning Box */}
          <View style={styles.detailMeaningBox}>
            <Text style={styles.detailMeaningVi}>{displayMeaningVi}</Text>
            {displayMeaningEn ? (
              <Text style={styles.detailMeaningEn}>{displayMeaningEn}</Text>
            ) : null}
          </View>

          {/* Action buttons: Pivot to Root (for child nodes) + Save Flashcard */}
          <View style={styles.detailActionRow}>
            {!isRoot ? (
              <Pressable
                onPress={() => onLookupWord(selectedNode.word, selectedNode)}
                style={styles.pivotBtn}
              >
                <Ionicons color="#FFFFFF" name="git-network-outline" size={13} />
                <Text style={styles.pivotBtnText}>Đặt làm từ gốc</Text>
              </Pressable>
            ) : null}
            <Pressable
              disabled={savingWord === normKey || isSaved}
              onPress={() =>
                onSaveFlashcard({
                  word: selectedNode.word,
                  meaningVi: displayMeaningVi,
                  ipa: displayIpa || undefined,
                  exampleSentence: displayExamples[0]?.english,
                })
              }
              style={[styles.saveChipBtn, isSaved ? styles.saveChipBtnSaved : null]}
            >
              <Ionicons
                color={isSaved ? "#059669" : colors.textMuted}
                name={isSaved ? "checkmark-circle" : "bookmark-outline"}
                size={13}
              />
              <Text style={[styles.saveChipBtnText, isSaved ? { color: "#059669" } : null]}>
                {isSaved ? "Đã lưu" : "Lưu Flashcard"}
              </Text>
            </Pressable>
          </View>

          {loadingNodeDetail && !isRoot ? (
            <View style={styles.detailLoadingRow}>
              <ActivityIndicator color="#6366F1" size="small" />
              <Text style={styles.detailLoadingText}>Đang tải ví dụ & quan hệ từ...</Text>
            </View>
          ) : null}

          {/* Contextual Examples */}
          {displayExamples.length > 0 ? (
            <View style={styles.detailSection}>
              <Text style={styles.detailSectionHeading}>CONTEXTUAL EXAMPLES</Text>
              <View style={{ gap: 8 }}>
                {displayExamples.slice(0, 3).map((ex, i) => (
                  <Pressable
                    key={`${ex.english}-${i}`}
                    onPress={() => onSpeakText(ex.english)}
                    style={styles.detailExampleItem}
                  >
                    <Text style={styles.detailExampleEn}>“{ex.english}”</Text>
                    {ex.vietnamese ? (
                      <Text style={styles.detailExampleVi}>{ex.vietnamese}</Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* Word Family & Parts of Speech */}
          {familyList.length > 0 ? (
            <View style={styles.detailFamilyBox}>
              <View style={styles.detailSubHeaderRow}>
                <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.word_family.bg }]} />
                <Text style={styles.detailSectionHeading}>
                  WORD FAMILY & PARTS OF SPEECH (N · ADJ · V · ADV)
                </Text>
              </View>
              <View style={styles.detailChipWrap}>
                {familyList.map((f) => (
                  <Pressable
                    key={`fam-${f.word}`}
                    onPress={() => jumpOrSelect(f.word, f)}
                    style={styles.familyChip}
                  >
                    <Text style={styles.familyChipWord}>{f.word}</Text>
                    {f.partOfSpeech ? (
                      <View style={styles.familyChipPos}>
                        <Text style={styles.familyChipPosText}>{fullPosLabel(f.partOfSpeech)}</Text>
                      </View>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* Synonyms */}
          {synList.length > 0 ? (
            <View style={styles.detailSection}>
              <View style={styles.detailSubHeaderRow}>
                <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.synonym.bg }]} />
                <Text style={styles.detailSectionHeading}>SYNONYMS</Text>
              </View>
              <View style={styles.detailChipWrap}>
                {synList.map((s) => (
                  <Pressable
                    key={`syn-${s.word}`}
                    onPress={() => jumpOrSelect(s.word, s)}
                    style={styles.relChip}
                  >
                    <Text style={styles.relChipText}>{s.word}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {/* Antonyms */}
          {antList.length > 0 ? (
            <View style={styles.detailSection}>
              <View style={styles.detailSubHeaderRow}>
                <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.antonym.bg }]} />
                <Text style={styles.detailSectionHeading}>ANTONYMS</Text>
              </View>
              <View style={styles.detailChipWrap}>
                {antList.map((a) => (
                  <Pressable
                    key={`ant-${a.word}`}
                    onPress={() => jumpOrSelect(a.word, a)}
                    style={styles.relChip}
                  >
                    <Text style={styles.relChipText}>{a.word}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </ScrollView>
      </View>
    );
  };

  const renderGraphWorkspace = (inFullscreen: boolean) => {
    const webDotBg =
      Platform.OS === "web"
        ? ({
            backgroundImage: colors.isDark
              ? "radial-gradient(rgba(148,163,184,0.22) 1.15px, transparent 1.15px)"
              : "radial-gradient(#CBD5E1 1.15px, transparent 1.15px)",
            backgroundSize: "22px 22px",
            cursor: draggingNodeId ? "grabbing" : "grab",
            userSelect: "none",
          } as any)
        : null;

    const filterPills: { key: MindMapFilterKind; label: string; count: number }[] = [
      { key: "all", label: "All", count: counts.all },
      { key: "root", label: "Root words", count: counts.root },
      { key: "synonym", label: "Synonyms", count: counts.synonym },
      { key: "antonym", label: "Antonyms", count: counts.antonym },
      { key: "word_family", label: "Word family", count: counts.word_family },
    ];
    if (counts.related > 0) {
      filterPills.push({ key: "related", label: "Related", count: counts.related });
    }

    return (
      <View
        style={[
          styles.canvasCard,
          inFullscreen ? styles.canvasCardFullscreen : null,
          webDotBg,
        ]}
        onLayout={handleCanvasLayout}
        {...(Platform.OS !== "web" ? canvasPanResponder.panHandlers : {})}
        {...(Platform.OS === "web"
          ? ({
              onPointerDown: startWebCanvasPan,
              onWheel: (ev: any) => {
                if (ev?.ctrlKey || ev?.metaKey) {
                  ev.preventDefault?.();
                  const delta = ev.deltaY > 0 ? -0.09 : 0.09;
                  setZoom((z) => Math.max(0.55, Math.min(1.75, Number((z + delta).toFixed(2)))));
                }
              },
            } as any)
          : {})}
      >
        {/* Interactive Transformed Graph Layer */}
        <View
          style={[
            styles.graphStage,
            {
              transform: [
                { translateX: pan.x },
                { translateY: pan.y },
                { scale: zoom },
              ],
            },
          ]}
        >
          {renderEdgesLayer()}

          {nodes.map((node) => {
            if (!visibleNodeIds.has(node.id)) return null;
            const pos = nodePositions[node.id];
            if (!pos) return null;

            const isRoot = node.kind === "root";
            const w = isRoot ? ROOT_WIDTH : NODE_WIDTH;
            const h = isRoot ? ROOT_HEIGHT : NODE_HEIGHT;
            const palette = KIND_PALETTE[node.kind];
            const isSelected = selectedNodeId === node.id;
            const matched = nodeMatchesSearch(node);
            const posAbbr = shortPos(node.partOfSpeech);
            const subLine = [posAbbr ? `(${posAbbr})` : "", node.meaningVi || ""]
              .filter(Boolean)
              .join(" ");

            return (
              <Pressable
                key={node.id}
                onPress={Platform.OS !== "web" ? () => void handleSelectNode(node) : undefined}
                {...(Platform.OS === "web"
                  ? ({
                      onPointerDown: (ev: any) => startWebNodeDrag(node, ev),
                      onDoubleClick: (ev: any) => {
                        ev?.stopPropagation?.();
                        if (!isRoot) onLookupWord(node.word, node);
                      },
                    } as any)
                  : {})}
                style={[
                  styles.nodeCard,
                  {
                    left: pos.x - w * 0.5,
                    top: pos.y - h * 0.5,
                    width: w,
                    minHeight: h,
                    backgroundColor: palette.bg,
                    borderColor: isSelected ? "#FFFFFF" : palette.border,
                    borderWidth: isSelected ? 2.2 : 1,
                    opacity: matched ? 1 : 0.22,
                    zIndex: isRoot ? 30 : isSelected ? 25 : 10,
                  },
                  isRoot ? styles.nodeCardRootShadow : styles.nodeCardShadow,
                  isSelected && Platform.OS === "web"
                    ? ({
                        boxShadow: `0 0 0 3px ${palette.edge}55, 0 12px 24px rgba(15,23,42,0.22)`,
                      } as any)
                    : null,
                ]}
              >
                <Text numberOfLines={1} style={[styles.nodeWord, isRoot ? styles.nodeWordRoot : null]}>
                  {node.word}
                </Text>
                {subLine ? (
                  <Text numberOfLines={1} style={styles.nodeSubText}>
                    {subLine}
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {/* Top Floating Bar: Search in network + Filter Pills */}
        <View pointerEvents="box-none" style={styles.canvasTopOverlay}>
          <View
            style={styles.networkSearchPill}
            {...(Platform.OS === "web" ? ({ onPointerDown: (e: any) => e.stopPropagation() } as any) : {})}
          >
            <Ionicons color={colors.textMuted} name="search-outline" size={14} />
            <TextInput
              autoCapitalize="none"
              onChangeText={setNetworkSearch}
              placeholder="Search in network..."
              placeholderTextColor={colors.textMuted}
              style={styles.networkSearchInput}
              value={networkSearch}
            />
            {networkSearch.length > 0 ? (
              <Pressable hitSlop={6} onPress={() => setNetworkSearch("")}>
                <Ionicons color={colors.textMuted} name="close-circle" size={14} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            contentContainerStyle={styles.filterPillsRow}
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.filterPillsScroll}
            {...(Platform.OS === "web" ? ({ onPointerDown: (e: any) => e.stopPropagation() } as any) : {})}
          >
            {filterPills.map((pill) => {
              const active = filterKind === pill.key;
              return (
                <Pressable
                  key={pill.key}
                  onPress={() => setFilterKind(pill.key)}
                  style={[styles.filterPill, active ? styles.filterPillActive : null]}
                >
                  <Text style={[styles.filterPillText, active ? styles.filterPillTextActive : null]}>
                    {pill.label} ({pill.count})
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {/* Enriching indicator badge */}
        {enriching || regenerating ? (
          <View style={styles.enrichingFloatingPill}>
            <ActivityIndicator color="#7C3AED" size="small" />
            <Text style={styles.enrichingFloatingText}>
              {regenerating ? "Đang tạo lại mạng từ AI..." : "Đang mở rộng mạng từ..."}
            </Text>
          </View>
        ) : null}

        {/* Floating Right Detail Drawer (Desktop / Wide / Fullscreen) */}
        {isWideCanvas && drawerOpen ? (
          <View
            style={styles.drawerFloatingWrap}
            {...(Platform.OS === "web" ? ({ onPointerDown: (e: any) => e.stopPropagation() } as any) : {})}
          >
            {renderDetailCard(true)}
          </View>
        ) : null}

        {/* Re-open detail button when closed on wide screens */}
        {isWideCanvas && !drawerOpen && selectedNode ? (
          <Pressable
            onPress={() => setDrawerOpen(true)}
            style={styles.reopenDrawerBtn}
            {...(Platform.OS === "web" ? ({ onPointerDown: (e: any) => e.stopPropagation() } as any) : {})}
          >
            <Ionicons color={colors.text} name="information-circle-outline" size={16} />
            <Text style={styles.reopenDrawerText}>Chi tiết: {selectedNode.word}</Text>
          </Pressable>
        ) : null}

        {/* Bottom-Left Legend Pill */}
        <View
          style={styles.legendBar}
          {...(Platform.OS === "web" ? ({ onPointerDown: (e: any) => e.stopPropagation() } as any) : {})}
        >
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.root.bg }]} />
            <Text style={styles.legendText}>Root words</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.synonym.bg }]} />
            <Text style={styles.legendText}>Synonyms</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.antonym.bg }]} />
            <Text style={styles.legendText}>Antonyms</Text>
          </View>
          <View style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: KIND_PALETTE.word_family.bg }]} />
            <Text style={styles.legendText}>Word family</Text>
          </View>
          <View style={styles.legendDivider} />
          <Text style={styles.legendStatsText}>
            {visibleNodeIds.size} words · {visibleEdges.length} links
          </Text>
        </View>

        {/* Bottom-Right Vertical Zoom / Center / Reset / Fullscreen Dock */}
        <View
          style={styles.toolDock}
          {...(Platform.OS === "web" ? ({ onPointerDown: (e: any) => e.stopPropagation() } as any) : {})}
        >
          <Pressable
            accessibilityLabel="Phóng to"
            onPress={() => setZoom((z) => Math.min(1.75, Number((z + 0.14).toFixed(2))))}
            style={styles.toolDockBtn}
          >
            <Ionicons color={colors.textMuted} name="add-outline" size={18} />
          </Pressable>
          <Pressable
            accessibilityLabel="Thu nhỏ"
            onPress={() => setZoom((z) => Math.max(0.55, Number((z - 0.14).toFixed(2))))}
            style={styles.toolDockBtn}
          >
            <Ionicons color={colors.textMuted} name="remove-outline" size={18} />
          </Pressable>
          <Pressable accessibilityLabel="Căn giữa" onPress={handleFitView} style={styles.toolDockBtn}>
            <Ionicons color={colors.textMuted} name="scan-outline" size={16} />
          </Pressable>
          <Pressable accessibilityLabel="Đặt lại bố cục" onPress={handleResetLayout} style={styles.toolDockBtn}>
            <Ionicons color={colors.textMuted} name="refresh-outline" size={16} />
          </Pressable>
          <Pressable
            accessibilityLabel={inFullscreen ? "Thu nhỏ màn hình" : "Toàn màn hình"}
            onPress={() => setFullscreen((prev) => !prev)}
            style={styles.toolDockBtn}
          >
            <Ionicons
              color={colors.textMuted}
              name={inFullscreen ? "contract-outline" : "expand-outline"}
              size={16}
            />
          </Pressable>
        </View>
      </View>
    );
  };

  return (
    <View style={styles.wrapper}>
      {/* MemoWord Classic Mind Map Header Row */}
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <Text style={styles.eyebrow}>EXPLORE LANGUAGE</Text>
          <Text style={styles.title}>Vocabulary Mind Map</Text>
          <Text style={styles.quote}>
            “A different language is a different vision of life.” — Federico Fellini
          </Text>
        </View>

        <View style={styles.headerControls}>
          {/* Collections Dropdown */}
          <View style={styles.controlGroup}>
            <Text style={styles.controlLabel}>Collections</Text>
            <Pressable
              onPress={() => {
                setPickerFilter("");
                setTopicPickerOpen(true);
              }}
              style={styles.dropdownBtn}
            >
              <Text numberOfLines={1} style={styles.dropdownBtnText}>
                {selectedTopic ? selectedTopic.name : "Tất cả / Tra gần đây"}
              </Text>
              <Ionicons color={colors.textMuted} name="chevron-down" size={15} />
            </Pressable>
          </View>

          {/* Root Words Dropdown */}
          <View style={styles.controlGroup}>
            <Text style={styles.controlLabel}>Root words</Text>
            <Pressable
              onPress={() => {
                setPickerFilter("");
                setWordPickerOpen(true);
              }}
              style={[styles.dropdownBtn, styles.dropdownBtnWord]}
            >
              <Text numberOfLines={1} style={styles.dropdownBtnText}>
                {loadingTopicWords ? "Đang tải..." : data.word}
              </Text>
              <Ionicons color={colors.textMuted} name="chevron-down" size={15} />
            </Pressable>
          </View>

          {/* Regenerate Purple Gradient Button */}
          <Pressable
            disabled={regenerating}
            onPress={() => onRegenerate(data.word)}
            style={styles.regenBtnOuter}
          >
            <LinearGradient
              colors={["#8B5CF6", "#7C3AED"]}
              end={{ x: 1, y: 0.5 }}
              start={{ x: 0, y: 0.5 }}
              style={styles.regenBtnGrad}
            >
              {regenerating ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Ionicons color="#FFFFFF" name="sparkles-outline" size={15} />
              )}
              <Text style={styles.regenBtnText}>
                {regenerating ? "Đang tạo..." : "Regenerate"}
              </Text>
            </LinearGradient>
          </Pressable>
        </View>
      </View>

      {/* Main Graph Canvas */}
      {renderGraphWorkspace(false)}

      {/* Mobile / Narrow Inline Detail Card */}
      {!isWideCanvas ? renderDetailCard(false) : null}

      {/* Fullscreen Modal */}
      <Modal
        animationType="fade"
        onRequestClose={() => setFullscreen(false)}
        transparent={false}
        visible={fullscreen}
      >
        <View style={styles.fullscreenShell}>
          <View style={styles.fullscreenTopBar}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Ionicons color="#7C3AED" name="git-network-outline" size={18} />
              <Text style={styles.fullscreenTitle}>Vocabulary Mind Map — {data.word}</Text>
            </View>
            <Pressable onPress={() => setFullscreen(false)} style={styles.fullscreenCloseBtn}>
              <Ionicons color={colors.text} name="close" size={18} />
              <Text style={styles.fullscreenCloseText}>Đóng</Text>
            </Pressable>
          </View>
          <View style={{ flex: 1 }}>{renderGraphWorkspace(true)}</View>
        </View>
      </Modal>

      {/* Topic / Collection Picker Modal */}
      <Modal
        animationType="fade"
        onRequestClose={() => setTopicPickerOpen(false)}
        transparent
        visible={topicPickerOpen}
      >
        <Pressable onPress={() => setTopicPickerOpen(false)} style={styles.pickerBackdrop}>
          <Pressable onPress={(e) => e.stopPropagation()} style={styles.pickerModal}>
            <View style={styles.pickerHeader}>
              <Text style={styles.pickerTitle}>Chọn bộ từ vựng (Collections)</Text>
              <Pressable hitSlop={8} onPress={() => setTopicPickerOpen(false)}>
                <Ionicons color={colors.textMuted} name="close" size={18} />
              </Pressable>
            </View>
            <ScrollView style={{ maxHeight: 360 }}>
              <Pressable
                onPress={() => {
                  onSelectTopic(null);
                  setTopicPickerOpen(false);
                }}
                style={[
                  styles.pickerOptionRow,
                  selectedTopicId === null ? styles.pickerOptionRowActive : null,
                ]}
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.pickerOptionTitle}>Tất cả / Từ vừa tra gần đây</Text>
                  <Text style={styles.pickerOptionSub}>Tra từ tự do hoặc chọn từ lịch sử cá nhân</Text>
                </View>
                {selectedTopicId === null ? (
                  <Ionicons color="#7C3AED" name="checkmark-circle" size={18} />
                ) : null}
              </Pressable>
              {topics.map((topic) => {
                const active = selectedTopicId === topic.id;
                return (
                  <Pressable
                    key={topic.id}
                    onPress={() => {
                      onSelectTopic(topic.id);
                      setTopicPickerOpen(false);
                    }}
                    style={[styles.pickerOptionRow, active ? styles.pickerOptionRowActive : null]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={styles.pickerOptionTitle}>{topic.name}</Text>
                      <Text style={styles.pickerOptionSub}>
                        {topic.wordCount} từ {topic.level ? `· ${topic.level}` : ""}
                      </Text>
                    </View>
                    {active ? <Ionicons color="#7C3AED" name="checkmark-circle" size={18} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Root Word Picker Modal */}
      <Modal
        animationType="fade"
        onRequestClose={() => setWordPickerOpen(false)}
        transparent
        visible={wordPickerOpen}
      >
        <Pressable onPress={() => setWordPickerOpen(false)} style={styles.pickerBackdrop}>
          <Pressable onPress={(e) => e.stopPropagation()} style={styles.pickerModal}>
            <View style={styles.pickerHeader}>
              <Text style={styles.pickerTitle}>
                Chọn từ gốc {selectedTopic ? `— ${selectedTopic.name}` : ""}
              </Text>
              <Pressable hitSlop={8} onPress={() => setWordPickerOpen(false)}>
                <Ionicons color={colors.textMuted} name="close" size={18} />
              </Pressable>
            </View>
            <View style={styles.pickerSearchBox}>
              <Ionicons color={colors.textMuted} name="search-outline" size={15} />
              <TextInput
                autoCapitalize="none"
                onChangeText={setPickerFilter}
                placeholder="Lọc nhanh từ..."
                placeholderTextColor={colors.textMuted}
                style={styles.pickerSearchInput}
                value={pickerFilter}
              />
            </View>
            <ScrollView style={{ maxHeight: 340 }}>
              {filteredWordOptions.length === 0 ? (
                <Text style={styles.pickerEmpty}>Không có từ phù hợp.</Text>
              ) : (
                filteredWordOptions.map((item) => {
                  const active = item.word.toLowerCase() === data.word.toLowerCase();
                  return (
                    <Pressable
                      key={item.word}
                      onPress={() => {
                        setWordPickerOpen(false);
                        onLookupWord(item.word, {
                          word: item.word,
                          meaningVi: item.meaningVi,
                          ipa: item.ipa,
                          partOfSpeech: item.partOfSpeech,
                        });
                      }}
                      style={[styles.pickerOptionRow, active ? styles.pickerOptionRowActive : null]}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={styles.pickerOptionTitle}>
                          {item.word}{" "}
                          {item.partOfSpeech ? (
                            <Text style={styles.pickerOptionPos}>({shortPos(item.partOfSpeech)})</Text>
                          ) : null}
                        </Text>
                        {item.meaningVi ? (
                          <Text numberOfLines={1} style={styles.pickerOptionSub}>
                            {item.meaningVi}
                          </Text>
                        ) : null}
                      </View>
                      {active ? <Ionicons color="#7C3AED" name="checkmark-circle" size={18} /> : null}
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

function createStyles(colors: LiquidThemeColors) {
  const isDark = colors.isDark;
  const surfaceBg = isDark ? "#0F172A" : "#FFFFFF";
  const subtleBg = isDark ? "#1E293B" : "#F8FAFC";
  const borderCol = isDark ? "rgba(148,163,184,0.22)" : "#E2E8F0";

  return StyleSheet.create({
    wrapper: {
      gap: 14,
    },
    headerRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "space-between",
      alignItems: "flex-end",
      gap: 14,
      paddingHorizontal: 2,
    },
    headerLeft: {
      flexShrink: 1,
      minWidth: 220,
      gap: 3,
    },
    eyebrow: {
      fontSize: 10,
      fontWeight: "700",
      letterSpacing: 1.4,
      color: colors.textMuted,
    },
    title: {
      fontSize: 26,
      fontWeight: "800",
      color: colors.text,
      letterSpacing: -0.4,
    },
    quote: {
      fontSize: 12,
      fontStyle: "italic",
      color: colors.textMuted,
    },
    headerControls: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "flex-end",
      gap: 10,
    },
    controlGroup: {
      gap: 4,
    },
    controlLabel: {
      fontSize: 11,
      fontWeight: "600",
      color: colors.textMuted,
      marginLeft: 2,
    },
    dropdownBtn: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      height: 38,
      minWidth: 168,
      maxWidth: 215,
      paddingHorizontal: 12,
      borderRadius: 11,
      backgroundColor: surfaceBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    dropdownBtnWord: {
      minWidth: 132,
      maxWidth: 170,
    },
    dropdownBtnText: {
      flex: 1,
      fontSize: 13,
      fontWeight: "600",
      color: colors.text,
    },
    regenBtnOuter: {
      borderRadius: 11,
      overflow: "hidden",
      height: 38,
    },
    regenBtnGrad: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: 6,
      paddingHorizontal: 16,
      borderRadius: 11,
    },
    regenBtnText: {
      color: "#FFFFFF",
      fontSize: 13,
      fontWeight: "700",
    },

    /* Interactive Canvas */
    canvasCard: {
      position: "relative",
      width: "100%",
      height: 575,
      borderRadius: 20,
      backgroundColor: surfaceBg,
      borderWidth: 1,
      borderColor: borderCol,
      overflow: "hidden",
    },
    canvasCardFullscreen: {
      height: "100%",
      borderRadius: 0,
      borderWidth: 0,
    },
    graphStage: {
      position: "absolute",
      left: 0,
      top: 0,
      width: VIRTUAL_W * 2,
      height: VIRTUAL_H * 2,
      transformOrigin: "0 0" as any,
    },

    /* Nodes */
    nodeCard: {
      position: "absolute",
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 9,
      alignItems: "center",
      justifyContent: "center",
      gap: 2,
    },
    nodeCardShadow: {
      shadowColor: "#0F172A",
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.14,
      shadowRadius: 12,
      elevation: 4,
    },
    nodeCardRootShadow: {
      shadowColor: "#0F172A",
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 0.28,
      shadowRadius: 18,
      elevation: 8,
    },
    nodeWord: {
      color: "#FFFFFF",
      fontSize: 13.5,
      fontWeight: "700",
      textAlign: "center",
    },
    nodeWordRoot: {
      fontSize: 15,
      fontWeight: "800",
    },
    nodeSubText: {
      color: "rgba(255,255,255,0.88)",
      fontSize: 10.5,
      fontWeight: "500",
      textAlign: "center",
    },

    /* Floating Top Overlay */
    canvasTopOverlay: {
      position: "absolute",
      top: 14,
      left: 14,
      right: 14,
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      zIndex: 40,
    },
    networkSearchPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      height: 36,
      width: 210,
      paddingHorizontal: 12,
      borderRadius: 999,
      backgroundColor: isDark ? "rgba(15,23,42,0.92)" : "rgba(255,255,255,0.95)",
      borderWidth: 1,
      borderColor: borderCol,
    },
    networkSearchInput: {
      flex: 1,
      fontSize: 12.5,
      color: colors.text,
      paddingVertical: 0,
    },
    filterPillsScroll: {
      flexGrow: 0,
      maxWidth: "100%",
    },
    filterPillsRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingVertical: 2,
    },
    filterPill: {
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: isDark ? "rgba(30,41,59,0.92)" : "rgba(255,255,255,0.95)",
      borderWidth: 1,
      borderColor: borderCol,
    },
    filterPillActive: {
      backgroundColor: isDark ? "#F8FAFC" : "#111827",
      borderColor: isDark ? "#F8FAFC" : "#111827",
    },
    filterPillText: {
      fontSize: 11.5,
      fontWeight: "600",
      color: colors.textMuted,
    },
    filterPillTextActive: {
      color: isDark ? "#0F172A" : "#FFFFFF",
      fontWeight: "700",
    },

    enrichingFloatingPill: {
      position: "absolute",
      top: 58,
      left: 14,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: isDark ? "rgba(30,41,59,0.92)" : "rgba(245,243,255,0.96)",
      borderWidth: 1,
      borderColor: "rgba(124,58,237,0.30)",
      zIndex: 42,
    },
    enrichingFloatingText: {
      fontSize: 11,
      fontWeight: "600",
      color: "#7C3AED",
    },

    /* Floating Right Detail Drawer */
    drawerFloatingWrap: {
      position: "absolute",
      top: 60,
      right: 54,
      bottom: 16,
      width: 292,
      zIndex: 45,
    },
    reopenDrawerBtn: {
      position: "absolute",
      top: 62,
      right: 16,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 999,
      backgroundColor: surfaceBg,
      borderWidth: 1,
      borderColor: borderCol,
      zIndex: 45,
    },
    reopenDrawerText: {
      fontSize: 12,
      fontWeight: "700",
      color: colors.text,
    },
    detailCard: {
      backgroundColor: surfaceBg,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: borderCol,
      overflow: "hidden",
    },
    detailCardFloating: {
      flex: 1,
      shadowColor: "#0F172A",
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: 0.12,
      shadowRadius: 24,
      elevation: 8,
    },
    detailCardInline: {
      width: "100%",
    },
    detailScrollContent: {
      padding: 16,
      gap: 12,
    },
    detailTopRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    detailBadgeGroup: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      flexWrap: "wrap",
    },
    detailKindBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 6,
    },
    detailKindBadgeText: {
      fontSize: 9.5,
      fontWeight: "800",
      letterSpacing: 0.5,
    },
    detailPosBadge: {
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 6,
      backgroundColor: subtleBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    detailPosBadgeText: {
      fontSize: 9.5,
      fontWeight: "700",
      color: colors.textMuted,
    },
    detailCloseBtn: {
      width: 26,
      height: 26,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
    },
    detailHeadword: {
      fontSize: 22,
      fontWeight: "800",
      color: colors.text,
      letterSpacing: -0.3,
    },
    pronRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
    },
    pronBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: subtleBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    pronBtnText: {
      fontSize: 11,
      fontWeight: "600",
      color: colors.textMuted,
    },
    detailMeaningBox: {
      backgroundColor: subtleBg,
      borderRadius: 11,
      paddingHorizontal: 12,
      paddingVertical: 10,
      gap: 4,
    },
    detailMeaningVi: {
      fontSize: 14,
      fontWeight: "700",
      color: colors.text,
      lineHeight: 20,
    },
    detailMeaningEn: {
      fontSize: 12,
      color: colors.textMuted,
      lineHeight: 17,
    },
    detailActionRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 7,
    },
    pivotBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: "#6366F1",
    },
    pivotBtnText: {
      color: "#FFFFFF",
      fontSize: 11.5,
      fontWeight: "700",
    },
    saveChipBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: subtleBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    saveChipBtnSaved: {
      backgroundColor: isDark ? "rgba(16,185,129,0.16)" : "#ECFDF5",
      borderColor: "rgba(16,185,129,0.40)",
    },
    saveChipBtnText: {
      fontSize: 11.5,
      fontWeight: "700",
      color: colors.textMuted,
    },
    detailLoadingRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    detailLoadingText: {
      fontSize: 11.5,
      color: colors.textMuted,
    },
    detailSection: {
      gap: 7,
    },
    detailSectionHeading: {
      fontSize: 10,
      fontWeight: "800",
      letterSpacing: 0.7,
      color: colors.textMuted,
    },
    detailSubHeaderRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    detailExampleItem: {
      gap: 3,
      paddingBottom: 6,
      borderBottomWidth: 1,
      borderBottomColor: isDark ? "rgba(148,163,184,0.12)" : "#F1F5F9",
    },
    detailExampleEn: {
      fontSize: 12.5,
      fontWeight: "600",
      color: colors.text,
      lineHeight: 18,
    },
    detailExampleVi: {
      fontSize: 11.5,
      color: colors.textMuted,
      lineHeight: 16,
    },
    detailFamilyBox: {
      backgroundColor: isDark ? "rgba(16,185,129,0.10)" : "#F0FDF7",
      borderRadius: 12,
      borderWidth: 1,
      borderColor: isDark ? "rgba(52,211,153,0.28)" : "#D1FAE5",
      padding: 10,
      gap: 8,
    },
    detailChipWrap: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 6,
    },
    familyChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: surfaceBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    familyChipWord: {
      fontSize: 12,
      fontWeight: "700",
      color: colors.text,
    },
    familyChipPos: {
      paddingHorizontal: 5,
      paddingVertical: 1.5,
      borderRadius: 5,
      backgroundColor: "#279B6E",
    },
    familyChipPosText: {
      fontSize: 9.5,
      fontWeight: "700",
      color: "#FFFFFF",
    },
    relChip: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: subtleBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    relChipText: {
      fontSize: 12,
      fontWeight: "600",
      color: colors.text,
    },

    /* Bottom-Left Legend Pill */
    legendBar: {
      position: "absolute",
      left: 14,
      bottom: 14,
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 999,
      backgroundColor: isDark ? "rgba(15,23,42,0.92)" : "rgba(255,255,255,0.94)",
      borderWidth: 1,
      borderColor: borderCol,
      zIndex: 40,
      maxWidth: "74%",
    },
    legendItem: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
    },
    legendDot: {
      width: 7,
      height: 7,
      borderRadius: 999,
    },
    legendText: {
      fontSize: 11,
      fontWeight: "600",
      color: colors.textMuted,
    },
    legendDivider: {
      width: 1,
      height: 12,
      backgroundColor: borderCol,
    },
    legendStatsText: {
      fontSize: 11,
      fontWeight: "600",
      color: colors.textMuted,
    },

    /* Bottom-Right Floating Tool Dock */
    toolDock: {
      position: "absolute",
      right: 12,
      bottom: 14,
      gap: 2,
      padding: 4,
      borderRadius: 12,
      backgroundColor: isDark ? "rgba(15,23,42,0.94)" : "rgba(255,255,255,0.96)",
      borderWidth: 1,
      borderColor: borderCol,
      shadowColor: "#0F172A",
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.08,
      shadowRadius: 12,
      elevation: 4,
      zIndex: 46,
    },
    toolDockBtn: {
      width: 30,
      height: 30,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
    },

    /* Fullscreen Modal */
    fullscreenShell: {
      flex: 1,
      backgroundColor: surfaceBg,
    },
    fullscreenTopBar: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 18,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: borderCol,
    },
    fullscreenTitle: {
      fontSize: 16,
      fontWeight: "800",
      color: colors.text,
    },
    fullscreenCloseBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: subtleBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    fullscreenCloseText: {
      fontSize: 12.5,
      fontWeight: "700",
      color: colors.text,
    },

    /* Dropdown Picker Modals */
    pickerBackdrop: {
      flex: 1,
      backgroundColor: "rgba(15,23,42,0.45)",
      justifyContent: "center",
      alignItems: "center",
      padding: 18,
    },
    pickerModal: {
      width: "100%",
      maxWidth: 420,
      borderRadius: 16,
      backgroundColor: surfaceBg,
      borderWidth: 1,
      borderColor: borderCol,
      padding: 16,
      gap: 12,
    },
    pickerHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    pickerTitle: {
      fontSize: 15,
      fontWeight: "800",
      color: colors.text,
    },
    pickerSearchBox: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 11,
      height: 38,
      borderRadius: 10,
      backgroundColor: subtleBg,
      borderWidth: 1,
      borderColor: borderCol,
    },
    pickerSearchInput: {
      flex: 1,
      fontSize: 13,
      color: colors.text,
    },
    pickerOptionRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 11,
      paddingVertical: 10,
      borderRadius: 10,
      marginBottom: 4,
    },
    pickerOptionRowActive: {
      backgroundColor: isDark ? "rgba(124,58,237,0.18)" : "#F5F3FF",
    },
    pickerOptionTitle: {
      fontSize: 13.5,
      fontWeight: "700",
      color: colors.text,
    },
    pickerOptionPos: {
      fontSize: 12,
      fontWeight: "500",
      color: colors.textMuted,
    },
    pickerOptionSub: {
      fontSize: 12,
      color: colors.textMuted,
      marginTop: 2,
    },
    pickerEmpty: {
      textAlign: "center",
      paddingVertical: 20,
      fontSize: 13,
      color: colors.textMuted,
    },
  });
}
