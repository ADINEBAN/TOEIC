package org.example.backend.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import okhttp3.ConnectionPool;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import org.example.backend.dto.response.DictionaryHistoryItemResponse;
import org.example.backend.dto.response.FlashcardAiSuggestResponse;
import org.example.backend.dto.response.ImageObjectRecognitionResponse;
import org.example.backend.dto.response.ImageObjectRecognitionResponse.BoundingBox;
import org.example.backend.dto.response.SemanticDictionaryResponse;
import org.example.backend.dto.response.SemanticDictionaryResponse.CollocationEntry;
import org.example.backend.dto.response.SemanticDictionaryResponse.ExampleEntry;
import org.example.backend.dto.response.SemanticDictionaryResponse.SemanticNetwork;
import org.example.backend.dto.response.SemanticDictionaryResponse.SemanticNode;
import org.example.backend.entity.DictionaryCacheEntry;
import org.example.backend.entity.User;
import org.example.backend.entity.UserDictionaryHistory;
import org.example.backend.entity.Vocabulary;
import org.example.backend.enums.ErrorCode;
import org.example.backend.exception.AppException;
import org.example.backend.repository.DictionaryCacheEntryRepository;
import org.example.backend.repository.UserDictionaryHistoryRepository;
import org.example.backend.repository.UserRepository;
import org.example.backend.repository.VocabularyRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import javax.imageio.ImageIO;
import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.LocalDateTime;
import java.util.*;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

@Service
@RequiredArgsConstructor
public class SmartDictionaryService {

    private static final Logger logger = LoggerFactory.getLogger(SmartDictionaryService.class);
    private static final okhttp3.MediaType JSON_MEDIA_TYPE =
            okhttp3.MediaType.parse("application/json; charset=utf-8");
    private static final long MAX_IMAGE_BYTES = 15L * 1024 * 1024;
    private static final int MAX_VISION_DIMENSION = 1024;
    private static final int L1_CACHE_MAX_SIZE = 500;
    private static final String SOURCE_LOCAL_INSTANT = "LOCAL_CATALOG_INSTANT";

    private final VocabularyRepository vocabularyRepository;
    private final DictionaryCacheEntryRepository dictionaryCacheEntryRepository;
    private final UserDictionaryHistoryRepository userDictionaryHistoryRepository;
    private final UserRepository userRepository;
    private final ObjectMapper objectMapper;

    @Value("${openai.api-key:}")
    private String openAiApiKey;

    @Value("${openai.model:gpt-4o-mini}")
    private String openAiModel;

    @Value("${openai.base-url:https://api.openai.com/v1/chat/completions}")
    private String openAiBaseUrl;

    @Value("${toeic.python-bin:python}")
    private String pythonBin = "python";

    @Value("${toeic.storage-dir:./data}")
    private String storageDir = "./data";

    @Value("${toeic.yolo.model-path:}")
    private String yoloModelPath = "";

    @Value("${toeic.yolo.conf-threshold:0.25}")
    private double yoloConfThreshold = 0.25;

    private final ConnectionPool sharedConnectionPool = new ConnectionPool(16, 2, TimeUnit.MINUTES);

    private final OkHttpClient visionHttpClient = new OkHttpClient.Builder()
            .connectionPool(sharedConnectionPool)
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .build();

    private final OkHttpClient openAiChatClient = visionHttpClient.newBuilder()
            .connectTimeout(3, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .writeTimeout(8, TimeUnit.SECONDS)
            .build();

    private final OkHttpClient fastPublicHttpClient = visionHttpClient.newBuilder()
            .connectTimeout(2500, TimeUnit.MILLISECONDS)
            .readTimeout(3500, TimeUnit.MILLISECONDS)
            .build();

    private final ExecutorService lookupExecutor = Executors.newFixedThreadPool(8, runnable -> {
        Thread t = new Thread(runnable, "dict-lookup-worker");
        t.setDaemon(true);
        return t;
    });

    private final ConcurrentHashMap<String, CompletableFuture<SemanticDictionaryResponse>> inFlightLookups =
            new ConcurrentHashMap<>();

    private final Map<String, SemanticDictionaryResponse> lookupCache = Collections.synchronizedMap(
            new LinkedHashMap<>(256, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, SemanticDictionaryResponse> eldest) {
                    return size() > L1_CACHE_MAX_SIZE;
                }
            }
    );

    @PreDestroy
    public void shutdownExecutor() {
        lookupExecutor.shutdownNow();
    }

    public List<SemanticNode> suggestWords(String rawQuery, Integer limit) {
        String q = rawQuery == null ? "" : rawQuery.trim();
        if (q.length() < 2) {
            return List.of();
        }
        int resolvedLimit = limit != null && limit > 0 ? Math.min(limit, 25) : 12;
        String lowerQ = q.toLowerCase(Locale.ROOT);
        String capQ = Character.toUpperCase(lowerQ.charAt(0)) + lowerQ.substring(1);

        // Fast indexed prefix scan first (uses idx_vocabularies_word)
        List<Vocabulary> matches = new ArrayList<>(
                vocabularyRepository.searchPrefixActiveVocabularies(
                        lowerQ, capQ, PageRequest.of(0, resolvedLimit * 2)
                )
        );

        // Fallback to substring / Vietnamese meaning search only when prefix hits are insufficient
        if (matches.size() < resolvedLimit) {
            Set<Long> seenIds = new HashSet<>();
            matches.forEach(v -> seenIds.add(v.getId()));
            List<Vocabulary> broader = vocabularyRepository.searchActiveVocabularies(
                    null, null, q, PageRequest.of(0, resolvedLimit * 2)
            );
            for (Vocabulary v : broader) {
                if (seenIds.add(v.getId())) {
                    matches.add(v);
                }
            }
        }

        matches.sort(Comparator
                .comparing((Vocabulary v) -> !v.getWord().equalsIgnoreCase(lowerQ))
                .thenComparing(v -> !v.getWord().toLowerCase(Locale.ROOT).startsWith(lowerQ))
                .thenComparing(Vocabulary::getId));

        Map<String, SemanticNode> dedup = new LinkedHashMap<>();
        for (Vocabulary v : matches) {
            String key = v.getWord().trim().toLowerCase(Locale.ROOT);
            if (dedup.containsKey(key)) {
                continue;
            }
            dedup.put(key, SemanticNode.builder()
                    .vocabularyId(v.getId())
                    .word(v.getWord())
                    .ipa(v.getIpa())
                    .partOfSpeech(v.getPartOfSpeech())
                    .meaningVi(v.getMeaningVi())
                    .cefrLevel(v.getDifficultyLevel())
                    .relationType("SUGGESTION")
                    .relationLabel(v.getTopic() != null ? v.getTopic().getLevel() : v.getDifficultyLevel())
                    .build());
            if (dedup.size() >= resolvedLimit) {
                break;
            }
        }
        return new ArrayList<>(dedup.values());
    }

    public SemanticDictionaryResponse lookupSemanticDictionary(String rawQuery) {
        return lookupSemanticDictionary(rawQuery, null, false, false);
    }

    public SemanticDictionaryResponse lookupSemanticDictionary(String rawQuery, String userEmail, boolean fastOnly) {
        return lookupSemanticDictionary(rawQuery, userEmail, fastOnly, false);
    }

    public SemanticDictionaryResponse lookupSemanticDictionary(String rawQuery, String userEmail, boolean fastOnly, boolean forceRefresh) {
        String cleanQuery = rawQuery == null ? "" : rawQuery.trim();
        if (cleanQuery.isEmpty() || cleanQuery.length() > 80) {
            throw new AppException(ErrorCode.INVALID_DICTIONARY_QUERY);
        }

        String rawKey = cleanQuery.toLowerCase(Locale.ROOT);
        if (forceRefresh) {
            lookupCache.remove(rawKey);
        } else {
            SemanticDictionaryResponse cached = findCachedResponse(rawKey, !fastOnly);
            if (cached != null) {
                recordUserHistorySafely(userEmail, cached);
                return cached;
            }
        }

        List<Vocabulary> dbMatches = vocabularyRepository.findByWordIgnoreCaseOrderByIdAsc(rawKey);
        Vocabulary primaryDb = dbMatches.isEmpty() ? null : dbMatches.get(0);
        String resolvedKey = rawKey;

        if (primaryDb == null && containsNonAsciiOrMultipleWords(cleanQuery)) {
            List<Vocabulary> viHits = vocabularyRepository.searchActiveVocabularies(
                    null, null, cleanQuery, PageRequest.of(0, 3)
            );
            if (!viHits.isEmpty()) {
                primaryDb = viHits.get(0);
                cleanQuery = primaryDb.getWord();
                resolvedKey = cleanQuery.trim().toLowerCase(Locale.ROOT);
                if (forceRefresh) {
                    lookupCache.remove(resolvedKey);
                } else {
                    SemanticDictionaryResponse aliasCached = findCachedResponse(resolvedKey, !fastOnly);
                    if (aliasCached != null) {
                        recordUserHistorySafely(userEmail, aliasCached);
                        return aliasCached;
                    }
                }
            }
        }

        if (!forceRefresh && fastOnly && primaryDb != null) {
            SemanticDictionaryResponse instant = buildLocalCatalogResponse(cleanQuery, primaryDb, true);
            mergeLocalSemanticNeighbors(instant, primaryDb);
            enrichNetworkNodesFromCatalog(instant);
            lookupCache.putIfAbsent(resolvedKey, instant);
            persistCacheEntrySafely(resolvedKey, instant, false);
            recordUserHistorySafely(userEmail, instant);
            return instant;
        }

        final String finalQuery = cleanQuery;
        final String finalResolvedKey = resolvedKey;
        final Vocabulary finalPrimaryDb = primaryDb;

        CompletableFuture<SemanticDictionaryResponse> existingFlight = inFlightLookups.get(finalResolvedKey);
        SemanticDictionaryResponse response;
        if (existingFlight != null) {
            response = existingFlight.join();
        } else {
            CompletableFuture<SemanticDictionaryResponse> newFlight = new CompletableFuture<>();
            CompletableFuture<SemanticDictionaryResponse> raced = inFlightLookups.putIfAbsent(finalResolvedKey, newFlight);
            if (raced != null) {
                response = raced.join();
            } else {
                try {
                    response = computeAndPersistFullLookup(rawKey, finalQuery, finalResolvedKey, finalPrimaryDb);
                    newFlight.complete(response);
                } catch (Throwable err) {
                    newFlight.completeExceptionally(err);
                    if (err instanceof RuntimeException re) throw re;
                    throw new RuntimeException(err);
                } finally {
                    inFlightLookups.remove(finalResolvedKey, newFlight);
                }
            }
        }

        recordUserHistorySafely(userEmail, response);
        return response;
    }

    public List<DictionaryHistoryItemResponse> getUserHistory(String userEmail, Integer limit) {
        if (isBlank(userEmail)) {
            return List.of();
        }
        Optional<User> userOpt = userRepository.findByEmail(userEmail.trim());
        if (userOpt.isEmpty()) {
            return List.of();
        }
        int resolvedLimit = limit != null && limit > 0 ? Math.min(limit, 60) : 30;
        List<UserDictionaryHistory> rows = userDictionaryHistoryRepository.findByUserIdOrderByLastLookedUpAtDesc(
                userOpt.get().getId(), PageRequest.of(0, resolvedLimit)
        );
        if (rows.isEmpty()) {
            return List.of();
        }

        Set<String> normalizedWords = new LinkedHashSet<>();
        for (UserDictionaryHistory row : rows) {
            if (!isBlank(row.getNormalizedWord())) {
                normalizedWords.add(row.getNormalizedWord());
            }
        }

        Map<String, SemanticDictionaryResponse> cachedByWord = new HashMap<>();
        for (DictionaryCacheEntry cacheRow : dictionaryCacheEntryRepository.findByNormalizedWordIn(normalizedWords)) {
            SemanticDictionaryResponse parsed = deserializePayload(cacheRow.getPayloadJson(), cacheRow.getEnriched());
            if (parsed != null) {
                parsed.setCached(true);
                cachedByWord.put(cacheRow.getNormalizedWord(), parsed);
            }
        }

        List<DictionaryHistoryItemResponse> result = new ArrayList<>(rows.size());
        for (UserDictionaryHistory row : rows) {
            SemanticDictionaryResponse cachedEntry = cachedByWord.get(row.getNormalizedWord());
            if (cachedEntry == null) {
                cachedEntry = lookupCache.get(row.getNormalizedWord());
            }
            result.add(DictionaryHistoryItemResponse.builder()
                    .id(row.getId())
                    .word(row.getWord())
                    .normalizedWord(row.getNormalizedWord())
                    .ipa(row.getIpa())
                    .partOfSpeech(row.getPartOfSpeech())
                    .cefrLevel(row.getCefrLevel())
                    .meaningVi(row.getMeaningVi())
                    .source(row.getSource())
                    .lookupCount(row.getLookupCount())
                    .lastLookedUpAt(row.getLastLookedUpAt())
                    .entry(cachedEntry)
                    .build());
        }
        return result;
    }

    @Transactional
    public void deleteUserHistoryWord(String userEmail, String word) {
        if (isBlank(userEmail) || isBlank(word)) {
            return;
        }
        userRepository.findByEmail(userEmail.trim()).ifPresent(user ->
                userDictionaryHistoryRepository.deleteByUserIdAndNormalizedWord(
                        user.getId(), word.trim().toLowerCase(Locale.ROOT)
                )
        );
    }

    @Transactional
    public void clearUserHistory(String userEmail) {
        if (isBlank(userEmail)) {
            return;
        }
        userRepository.findByEmail(userEmail.trim()).ifPresent(user ->
                userDictionaryHistoryRepository.deleteByUserId(user.getId())
        );
    }

    public ImageObjectRecognitionResponse recognizeObjectsFromImage(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw new AppException(ErrorCode.INVALID_FILE);
        }
        if (file.getSize() > MAX_IMAGE_BYTES) {
            throw new AppException(ErrorCode.FILE_SIZE_EXCEEDED);
        }
        String contentType = file.getContentType() == null ? "image/jpeg" : file.getContentType().toLowerCase(Locale.ROOT);
        String filename = file.getOriginalFilename() == null ? "" : file.getOriginalFilename().toLowerCase(Locale.ROOT);
        boolean looksLikeImage = contentType.startsWith("image/")
                || filename.endsWith(".jpg") || filename.endsWith(".jpeg")
                || filename.endsWith(".png") || filename.endsWith(".webp") || filename.endsWith(".gif");
        if (!looksLikeImage) {
            throw new AppException(ErrorCode.INVALID_FILE_TYPE);
        }

        try {
            byte[] rawBytes = file.getBytes();
            JsonNode yoloPayload = detectObjectsWithYolo(rawBytes, filename);
            String detectedModelName = null;
            if (yoloPayload != null) {
                String status = yoloPayload.path("status").asText("");
                boolean modelPresent = !"MODEL_NOT_FOUND".equalsIgnoreCase(status);
                if (modelPresent) {
                    detectedModelName = firstNonBlank(textOrNull(yoloPayload, "modelName"), "yolov8n_toeic_vocab.onnx");
                }
                if ("OK".equalsIgnoreCase(status)
                        && yoloPayload.path("detections").isArray()
                        && !yoloPayload.path("detections").isEmpty()) {
                    ImageObjectRecognitionResponse yoloRes = parseYoloBridgeOutput(yoloPayload);
                    if (!isBlank(openAiApiKey)) {
                        ImageObjectRecognitionResponse hybridRes = tryRefineYoloWithOpenAiVision(
                                rawBytes, contentType, yoloRes
                        );
                        if (hybridRes != null) {
                            return hybridRes;
                        }
                    }
                    return yoloRes;
                }
                if (modelPresent && isBlank(openAiApiKey)) {
                    throw new AppException(ErrorCode.IMAGE_RECOGNITION_FAILED);
                }
            }

            if (isBlank(openAiApiKey)) {
                throw new AppException(ErrorCode.IMAGE_RECOGNITION_CONFIG_MISSING);
            }

            String dataUri = prepareVisionDataUri(rawBytes, contentType);
            String rawJson = callOpenAiVision(dataUri);
            ImageObjectRecognitionResponse visionRes = parseAndEnrichRecognitionJson(rawJson);
            if (!isBlank(detectedModelName)) {
                visionRes.setModelName(detectedModelName);
                visionRes.setSource("YOLOV8_CUSTOM_ONNX");
            }
            return visionRes;
        } catch (AppException ex) {
            throw ex;
        } catch (Exception ex) {
            logger.warn("Image object recognition failed: {}", ex.getMessage());
            throw new AppException(ErrorCode.IMAGE_RECOGNITION_FAILED);
        }
    }

    private SemanticDictionaryResponse computeAndPersistFullLookup(
            String rawKey,
            String cleanQuery,
            String resolvedKey,
            Vocabulary primaryDb
    ) {
        SemanticDictionaryResponse response = null;
        boolean enrichedByOpenAi = false;
        if (!isBlank(openAiApiKey)) {
            response = tryEnrichViaOpenAi(cleanQuery, primaryDb);
            enrichedByOpenAi = response != null;
        }

        boolean enrichedByExternal = enrichedByOpenAi;
        if (response == null) {
            response = buildFallbackSemanticResponse(cleanQuery, primaryDb);
            SemanticNetwork net = response.getSemanticNetwork();
            enrichedByExternal = net != null && (!net.getSynonyms().isEmpty()
                    || !net.getAntonyms().isEmpty()
                    || !net.getRelatedWords().isEmpty());
        }

        mergeLocalSemanticNeighbors(response, primaryDb);
        enrichNetworkNodesFromCatalog(response);
        response.setPartial(false);
        response.setCached(false);

        boolean shouldMarkEnriched = enrichedByOpenAi || enrichedByExternal || isBlank(openAiApiKey);
        lookupCache.put(rawKey, response);
        lookupCache.put(resolvedKey, response);
        if (!isBlank(response.getNormalizedWord())) {
            lookupCache.put(response.getNormalizedWord(), response);
            persistCacheEntrySafely(response.getNormalizedWord(), response, shouldMarkEnriched);
        }
        if (!resolvedKey.equals(response.getNormalizedWord())) {
            persistCacheEntrySafely(resolvedKey, response, shouldMarkEnriched);
        }
        if (!rawKey.equals(resolvedKey) && !rawKey.equals(response.getNormalizedWord())) {
            persistCacheEntrySafely(rawKey, response, shouldMarkEnriched);
        }
        return response;
    }

    private SemanticDictionaryResponse findCachedResponse(String key, boolean requireEnriched) {
        SemanticDictionaryResponse l1 = lookupCache.get(key);
        if (l1 != null && (!requireEnriched || !l1.isPartial())) {
            return copyWithCacheFlag(l1);
        }
        try {
            Optional<DictionaryCacheEntry> l2Opt = dictionaryCacheEntryRepository.findByNormalizedWord(key);
            if (l2Opt.isPresent()) {
                DictionaryCacheEntry entry = l2Opt.get();
                if (requireEnriched && !Boolean.TRUE.equals(entry.getEnriched())) {
                    return null;
                }
                SemanticDictionaryResponse parsed = deserializePayload(entry.getPayloadJson(), entry.getEnriched());
                if (parsed != null) {
                    parsed.setCached(true);
                    parsed.setPartial(!Boolean.TRUE.equals(entry.getEnriched()));
                    lookupCache.put(key, parsed);
                    return copyWithCacheFlag(parsed);
                }
            }
        } catch (Exception ex) {
            logger.debug("L2 dictionary cache read skipped for '{}': {}", key, ex.getMessage());
        }
        return null;
    }

    private SemanticDictionaryResponse copyWithCacheFlag(SemanticDictionaryResponse src) {
        return SemanticDictionaryResponse.builder()
                .vocabularyId(src.getVocabularyId())
                .word(src.getWord())
                .normalizedWord(src.getNormalizedWord())
                .ipa(src.getIpa())
                .partOfSpeech(src.getPartOfSpeech())
                .cefrLevel(src.getCefrLevel())
                .topicName(src.getTopicName())
                .meaningVi(src.getMeaningVi())
                .meaningEn(src.getMeaningEn())
                .usageNote(src.getUsageNote())
                .source(src.getSource())
                .cached(true)
                .partial(src.isPartial())
                .examples(src.getExamples() != null ? src.getExamples() : List.of())
                .semanticNetwork(src.getSemanticNetwork() != null ? src.getSemanticNetwork() : new SemanticNetwork())
                .build();
    }

    private SemanticDictionaryResponse deserializePayload(String json, Boolean enriched) {
        if (isBlank(json)) return null;
        try {
            SemanticDictionaryResponse parsed = objectMapper.readValue(json, SemanticDictionaryResponse.class);
            parsed.setPartial(!Boolean.TRUE.equals(enriched));
            return parsed;
        } catch (Exception ex) {
            return null;
        }
    }

    private void persistCacheEntrySafely(String normalizedKey, SemanticDictionaryResponse response, boolean enriched) {
        if (isBlank(normalizedKey) || response == null) return;
        String cleanKey = normalizedKey.trim().toLowerCase(Locale.ROOT);
        if (cleanKey.length() > 120) {
            cleanKey = cleanKey.substring(0, 120);
        }
        try {
            String json = objectMapper.writeValueAsString(response);
            Optional<DictionaryCacheEntry> existingOpt = dictionaryCacheEntryRepository.findByNormalizedWord(cleanKey);
            if (existingOpt.isPresent()) {
                DictionaryCacheEntry row = existingOpt.get();
                // Do not downgrade an already-enriched DB entry with a partial local preview
                if (!enriched && Boolean.TRUE.equals(row.getEnriched())) {
                    return;
                }
                updateCacheEntityFromResponse(row, response, json, enriched);
                dictionaryCacheEntryRepository.save(row);
            } else {
                DictionaryCacheEntry row = new DictionaryCacheEntry();
                row.setNormalizedWord(cleanKey);
                row.setHitCount(1);
                updateCacheEntityFromResponse(row, response, json, enriched);
                try {
                    dictionaryCacheEntryRepository.save(row);
                } catch (DataIntegrityViolationException race) {
                    dictionaryCacheEntryRepository.findByNormalizedWord(cleanKey).ifPresent(existing -> {
                        if (enriched || !Boolean.TRUE.equals(existing.getEnriched())) {
                            updateCacheEntityFromResponse(existing, response, json, enriched);
                            dictionaryCacheEntryRepository.save(existing);
                        }
                    });
                }
            }
        } catch (Exception ex) {
            logger.debug("Skipping persistent cache write for '{}': {}", cleanKey, ex.getMessage());
        }
    }

    private void updateCacheEntityFromResponse(
            DictionaryCacheEntry row,
            SemanticDictionaryResponse response,
            String json,
            boolean enriched
    ) {
        row.setWord(truncate(firstNonBlank(response.getWord(), row.getNormalizedWord()), 120));
        row.setIpa(truncate(response.getIpa(), 120));
        row.setPartOfSpeech(truncate(response.getPartOfSpeech(), 50));
        row.setCefrLevel(truncate(response.getCefrLevel(), 20));
        row.setMeaningVi(truncate(response.getMeaningVi(), 500));
        row.setSource(truncate(response.getSource(), 50));
        row.setEnriched(enriched);
        row.setPayloadJson(json);
        row.setLastAccessedAt(LocalDateTime.now());
    }

    private void recordUserHistorySafely(String userEmail, SemanticDictionaryResponse response) {
        if (isBlank(userEmail) || response == null || isBlank(response.getWord())) {
            return;
        }
        try {
            Optional<User> userOpt = userRepository.findByEmail(userEmail.trim());
            if (userOpt.isEmpty()) {
                return;
            }
            User user = userOpt.get();
            String norm = truncate(
                    firstNonBlank(response.getNormalizedWord(), response.getWord().toLowerCase(Locale.ROOT)),
                    120
            );
            LocalDateTime now = LocalDateTime.now();
            Optional<UserDictionaryHistory> existingOpt =
                    userDictionaryHistoryRepository.findByUserIdAndNormalizedWord(user.getId(), norm);

            if (existingOpt.isPresent()) {
                UserDictionaryHistory hist = existingOpt.get();
                hist.setWord(truncate(response.getWord(), 120));
                hist.setIpa(truncate(response.getIpa(), 120));
                hist.setPartOfSpeech(truncate(response.getPartOfSpeech(), 50));
                hist.setCefrLevel(truncate(response.getCefrLevel(), 20));
                hist.setMeaningVi(truncate(response.getMeaningVi(), 500));
                hist.setSource(truncate(response.getSource(), 50));
                hist.setLookupCount((hist.getLookupCount() == null ? 0 : hist.getLookupCount()) + 1);
                hist.setLastLookedUpAt(now);
                userDictionaryHistoryRepository.save(hist);
            } else {
                UserDictionaryHistory hist = new UserDictionaryHistory();
                hist.setUser(user);
                hist.setNormalizedWord(norm);
                hist.setWord(truncate(response.getWord(), 120));
                hist.setIpa(truncate(response.getIpa(), 120));
                hist.setPartOfSpeech(truncate(response.getPartOfSpeech(), 50));
                hist.setCefrLevel(truncate(response.getCefrLevel(), 20));
                hist.setMeaningVi(truncate(response.getMeaningVi(), 500));
                hist.setSource(truncate(response.getSource(), 50));
                hist.setLookupCount(1);
                hist.setLastLookedUpAt(now);
                try {
                    userDictionaryHistoryRepository.save(hist);
                } catch (DataIntegrityViolationException ignoredRace) {
                    // Safe ignore on concurrent double tap for same word
                }
            }
        } catch (Exception ex) {
            logger.debug("Skipping dictionary history update: {}", ex.getMessage());
        }
    }

    private SemanticDictionaryResponse buildLocalCatalogResponse(String query, Vocabulary primaryDb, boolean partial) {
        String headword = primaryDb != null ? primaryDb.getWord() : query;
        String lower = headword.toLowerCase(Locale.ROOT);
        List<ExampleEntry> examples = new ArrayList<>();
        if (primaryDb != null && !isBlank(primaryDb.getExampleSentence())) {
            examples.add(ExampleEntry.builder()
                    .english(primaryDb.getExampleSentence())
                    .vietnamese(primaryDb.getExampleTranslation())
                    .build());
        }
        return SemanticDictionaryResponse.builder()
                .vocabularyId(primaryDb != null ? primaryDb.getId() : null)
                .word(headword)
                .normalizedWord(lower)
                .ipa(firstNonBlank(primaryDb != null ? primaryDb.getIpa() : null, "/" + lower + "/"))
                .partOfSpeech(firstNonBlank(primaryDb != null ? primaryDb.getPartOfSpeech() : null, "noun"))
                .cefrLevel(primaryDb != null ? primaryDb.getDifficultyLevel() : null)
                .topicName(primaryDb != null && primaryDb.getTopic() != null ? primaryDb.getTopic().getName() : null)
                .meaningVi(firstNonBlank(primaryDb != null ? primaryDb.getMeaningVi() : null, headword))
                .meaningEn(primaryDb != null ? primaryDb.getMeaningEn() : null)
                .examples(examples)
                .semanticNetwork(new SemanticNetwork())
                .source(partial ? SOURCE_LOCAL_INSTANT : "LOCAL_CATALOG_SEMANTIC")
                .partial(partial)
                .cached(false)
                .build();
    }

    protected String callOpenAiChat(String systemPrompt, String userPrompt) throws Exception {
        return callOpenAiChat(systemPrompt, userPrompt, 480);
    }

    protected String callOpenAiChat(String systemPrompt, String userPrompt, int maxTokens) throws Exception {
        String endpoint = isBlank(openAiBaseUrl)
                ? "https://api.openai.com/v1/chat/completions"
                : openAiBaseUrl.trim();
        Map<String, Object> payload = Map.of(
                "model", isBlank(openAiModel) ? "gpt-4o-mini" : openAiModel.trim(),
                "temperature", 0.2,
                "max_tokens", maxTokens,
                "response_format", Map.of("type", "json_object"),
                "messages", List.of(
                        Map.of("role", "system", "content", systemPrompt),
                        Map.of("role", "user", "content", userPrompt)
                )
        );
        return executeOpenAiRequest(openAiChatClient, endpoint, payload);
    }

    protected String callOpenAiVision(String imageDataUri) throws Exception {
        String endpoint = isBlank(openAiBaseUrl)
                ? "https://api.openai.com/v1/chat/completions"
                : openAiBaseUrl.trim();

        String instruction = """
                Identify the main physical object(s) in this image for a Vietnamese English/TOEIC learner.
                Return ONLY strict JSON matching:
                {
                  "primaryObject": {
                    "word": "concise English noun in singular form",
                    "ipa": "/IPA/",
                    "partOfSpeech": "noun",
                    "cefrLevel": "A1/A2/B1/B2",
                    "meaningVi": "natural Vietnamese meaning",
                    "meaningEn": "short English definition",
                    "exampleSentence": "practical natural sentence using the word",
                    "exampleTranslation": "Vietnamese translation of the example",
                    "category": "e.g. Office / Technology / Nature / Kitchen / Everyday",
                    "confidence": 0.95,
                    "bbox": {"x1": 0.15, "y1": 0.18, "x2": 0.72, "y2": 0.82}
                  },
                  "detectedObjects": [
                    {
                      "word": "other clearly visible object (up to 4 items)",
                      "ipa": "/IPA/",
                      "partOfSpeech": "noun",
                      "cefrLevel": "A1/A2/B1",
                      "meaningVi": "Vietnamese meaning",
                      "meaningEn": "short English definition",
                      "exampleSentence": "short natural English sentence",
                      "exampleTranslation": "Vietnamese translation",
                      "confidence": 0.88,
                      "bbox": {"x1": 0.05, "y1": 0.10, "x2": 0.40, "y2": 0.65}
                    }
                  ],
                  "sceneDescriptionEn": "one short English sentence describing the scene",
                  "sceneDescriptionVi": "one natural Vietnamese sentence describing the scene",
                  "relatedWords": [
                    {"word": "related word", "meaningVi": "Vietnamese meaning", "partOfSpeech": "noun/verb/adj"}
                  ]
                }
                Normalized bbox coordinates x1,y1,x2,y2 must be in [0,1] tightly enclosing each object.
                """;

        Map<String, Object> payload = Map.of(
                "model", isBlank(openAiModel) ? "gpt-4o-mini" : openAiModel.trim(),
                "temperature", 0.15,
                "max_tokens", 900,
                "response_format", Map.of("type", "json_object"),
                "messages", List.of(Map.of(
                        "role", "user",
                        "content", List.of(
                                Map.of("type", "text", "text", instruction),
                                Map.of("type", "image_url", "image_url", Map.of("url", imageDataUri))
                        )
                ))
        );
        return executeOpenAiRequest(visionHttpClient, endpoint, payload);
    }

    protected String callOpenAiVisionRefineYoloBoxes(
            String imageDataUri,
            List<ImageObjectRecognitionResponse.DetectedObjectItem> yoloBoxes
    ) throws Exception {
        String endpoint = isBlank(openAiBaseUrl) ? "https://api.openai.com/v1/chat/completions" : openAiBaseUrl.trim();
        StringBuilder boxSpec = new StringBuilder();
        for (int i = 0; i < yoloBoxes.size(); i++) {
            var item = yoloBoxes.get(i);
            BoundingBox b = item.getBbox();
            String coords = b != null
                    ? String.format(Locale.ROOT, "[%.3f, %.3f, %.3f, %.3f]", b.getX1(), b.getY1(), b.getX2(), b.getY2())
                    : "[0, 0, 1, 1]";
            double itemConf = item.getConfidence() != null ? item.getConfidence() : 0.75;
            String labelHint = itemConf < 0.55 ? "unknown (low confidence)" : item.getWord();
            boxSpec.append(String.format(
                    Locale.ROOT,
                    "boxIndex=%d | yoloLabel=\"%s\" | conf=%.2f | bbox(x1,y1,x2,y2)=%s%n",
                    i, labelHint, itemConf, coords
            ));
        }

        double maxYoloConf = yoloBoxes.stream()
                .mapToDouble(it -> it.getConfidence() != null ? it.getConfidence() : 0.0)
                .max()
                .orElse(0.0);
        boolean lowConfidence = maxYoloConf < 0.55;
        String lowConfNote = lowConfidence
                ? "NOTE: YOLOv8n's confidence is LOW on this photo, so its text labels are likely wrong. Inspect the actual pixels inside each box and replace \"word\" with the true object.\n"
                : "";

        String instruction = """
                You are a precision English-Vietnamese TOEIC Vision Vocabulary Refiner paired with a YOLOv8n detector.
                The YOLOv8n model detected the following bounding boxes (normalized 0..1 coordinates, x1/y1=top-left, x2/y2=bottom-right):
                """ + boxSpec + lowConfNote + """
                Look carefully at the actual image and each detected box:
                1. CRITICAL — KEEP REAL OBJECT BOXES: YOLOv8n's box coordinates accurately enclose physical objects even when its label is wrong.
                   - For EVERY boxIndex (0..N-1) that surrounds a real physical object, set "keep": true and replace "word" with the exact natural English singular noun/short phrase for what is ACTUALLY inside that box (e.g. a phone stand mislabeled as "box", an earbuds case mislabeled as "smartphone", an eagle mislabeled as "flag"/"bird").
                   - Set "keep": false ONLY if the box is empty background/wall/shadow, or a duplicate overlapping box covering the exact same object as a better box.
                   - Mark exactly ONE best main subject as "isPrimary": true.
                2. If YOLO missed any obvious prominent foreground object not covered by any kept box (e.g. glasses, mouse, mug, watch, earbuds, keys, pen), include up to 4 items in "missedObjects" with a tight normalized bbox OBJECT {"x1": ..., "y1": ..., "x2": ..., "y2": ...} where 0.0 is left/top edge and 1.0 is right/bottom edge. Otherwise keep "missedObjects": [].
                3. Provide crisp, natural Vietnamese meanings, accurate IPA, CEFR level (A1-C1), and realistic contextual English + Vietnamese example sentences matching this exact photo.
                Return ONLY strict JSON (replace placeholder values with the real objects in the photo):
                {
                  "refinedBoxes": [
                    {
                      "boxIndex": 0,
                      "keep": true,
                      "isPrimary": true,
                      "word": "coffee mug",
                      "ipa": "/ˈkɒf.i mʌɡ/",
                      "partOfSpeech": "noun",
                      "cefrLevel": "A1",
                      "meaningVi": "cốc cà phê",
                      "meaningEn": "a large cup used for hot drinks",
                      "exampleSentence": "A ceramic coffee mug sits beside the laptop.",
                      "exampleTranslation": "Một chiếc cốc cà phê bằng sứ đặt cạnh máy tính xách tay.",
                      "category": "Everyday",
                      "confidence": 0.94
                    }
                  ],
                  "missedObjects": [
                    {
                      "word": "notebook",
                      "ipa": "/ˈnoʊt.bʊk/",
                      "partOfSpeech": "noun",
                      "cefrLevel": "A1",
                      "meaningVi": "quyển sổ tay",
                      "meaningEn": "a small book of paper pages for writing notes",
                      "exampleSentence": "An open notebook rests on the right side of the desk.",
                      "exampleTranslation": "Một quyển sổ tay mở đặt ở bên phải bàn làm việc.",
                      "category": "Office",
                      "confidence": 0.92,
                      "bbox": {"x1": 0.62, "y1": 0.30, "x2": 0.95, "y2": 0.85}
                    }
                  ],
                  "sceneDescriptionEn": "one vivid English sentence describing the photo",
                  "sceneDescriptionVi": "một câu tiếng Việt tự nhiên mô tả khung cảnh trong ảnh",
                  "relatedWords": [
                    {"word": "desk", "meaningVi": "bàn làm việc", "partOfSpeech": "noun"}
                  ]
                }
                """;

        Map<String, Object> payload = Map.of(
                "model", isBlank(openAiModel) ? "gpt-4o-mini" : openAiModel.trim(),
                "temperature", 0.15,
                "max_tokens", 1400,
                "response_format", Map.of("type", "json_object"),
                "messages", List.of(Map.of(
                        "role", "user",
                        "content", List.of(
                                Map.of("type", "text", "text", instruction),
                                Map.of("type", "image_url", "image_url", Map.of("url", imageDataUri))
                        )
                ))
        );
        return executeOpenAiRequest(visionHttpClient, endpoint, payload);
    }

    protected ImageObjectRecognitionResponse tryRefineYoloWithOpenAiVision(
            byte[] rawBytes,
            String contentType,
            ImageObjectRecognitionResponse yoloRes
    ) {
        try {
            List<ImageObjectRecognitionResponse.DetectedObjectItem> yoloBoxes = new ArrayList<>();
            if (yoloRes.getPrimaryObject() != null) yoloBoxes.add(yoloRes.getPrimaryObject());
            if (yoloRes.getDetectedObjects() != null) yoloBoxes.addAll(yoloRes.getDetectedObjects());
            if (yoloBoxes.isEmpty()) return null;

            String dataUri = prepareVisionDataUri(rawBytes, contentType);
            String rawJson = callOpenAiVisionRefineYoloBoxes(dataUri, yoloBoxes);
            ImageObjectRecognitionResponse merged = mergeYoloWithOpenAiRefinement(yoloRes, yoloBoxes, rawJson);
            if (merged != null) {
                return merged;
            }
            logger.warn("GPT-4o-mini hybrid refinement returned 0 usable boxes; falling back to full OpenAI Vision.");
            String fullJson = callOpenAiVision(dataUri);
            ImageObjectRecognitionResponse fullRes = parseAndEnrichRecognitionJson(fullJson);
            fullRes.setSource("YOLOV8_CUSTOM_ONNX");
            fullRes.setModelName(firstNonBlank(yoloRes.getModelName(), "yolov8n_toeic_vocab.onnx"));
            if (fullRes.getImageWidth() == null) fullRes.setImageWidth(yoloRes.getImageWidth());
            if (fullRes.getImageHeight() == null) fullRes.setImageHeight(yoloRes.getImageHeight());
            return fullRes;
        } catch (Exception ex) {
            logger.warn("GPT-4o-mini hybrid refinement failed (falling back to pure YOLOv8n): {}", ex.getMessage());
            return null;
        }
    }

    protected ImageObjectRecognitionResponse mergeYoloWithOpenAiRefinement(
            ImageObjectRecognitionResponse yoloRes,
            List<ImageObjectRecognitionResponse.DetectedObjectItem> yoloBoxes,
            String rawJson
    ) throws Exception {
        JsonNode root = objectMapper.readTree(rawJson);
        List<ImageObjectRecognitionResponse.DetectedObjectItem> merged = new ArrayList<>();
        ImageObjectRecognitionResponse.DetectedObjectItem chosenPrimary = null;

        JsonNode refinedArr = root.path("refinedBoxes");
        if (refinedArr.isArray()) {
            Set<Integer> usedIdx = new HashSet<>();
            for (JsonNode rNode : refinedArr) {
                if (!rNode.path("keep").asBoolean(true)) continue;
                int idx = rNode.path("boxIndex").asInt(-1);
                if (idx < 0 || idx >= yoloBoxes.size() || !usedIdx.add(idx)) continue;

                ImageObjectRecognitionResponse.DetectedObjectItem base = yoloBoxes.get(idx);
                String word = firstNonBlank(textOrNull(rNode, "word"), base.getWord());
                if (isBlank(word)) continue;

                double baseConf = base.getConfidence() != null ? base.getConfidence() : 0.80;
                double refinedConf = rNode.path("confidence").isNumber()
                        ? Math.max(0.55, Math.min(0.99, rNode.path("confidence").asDouble()))
                        : baseConf;

                ImageObjectRecognitionResponse.DetectedObjectItem item =
                        ImageObjectRecognitionResponse.DetectedObjectItem.builder()
                                .word(word)
                                .ipa(firstNonBlank(textOrNull(rNode, "ipa"), base.getIpa()))
                                .partOfSpeech(firstNonBlank(textOrNull(rNode, "partOfSpeech"), firstNonBlank(base.getPartOfSpeech(), "noun")))
                                .cefrLevel(firstNonBlank(textOrNull(rNode, "cefrLevel"), base.getCefrLevel()))
                                .meaningVi(firstNonBlank(textOrNull(rNode, "meaningVi"), base.getMeaningVi()))
                                .meaningEn(firstNonBlank(textOrNull(rNode, "meaningEn"), base.getMeaningEn()))
                                .exampleSentence(firstNonBlank(textOrNull(rNode, "exampleSentence"), base.getExampleSentence()))
                                .exampleTranslation(firstNonBlank(textOrNull(rNode, "exampleTranslation"), base.getExampleTranslation()))
                                .category(firstNonBlank(textOrNull(rNode, "category"), base.getCategory()))
                                .confidence(refinedConf)
                                .bbox(base.getBbox())
                                .boxColor(defaultBoxColor(merged.size()))
                                .build();

                merged.add(item);
                if (rNode.path("isPrimary").asBoolean(false) && chosenPrimary == null) {
                    chosenPrimary = item;
                }
            }
        }

        // Optional missed prominent foreground objects (max 4, non-overlapping)
        JsonNode missedArr = root.path("missedObjects");
        if (missedArr.isArray()) {
            int addedMissed = 0;
            for (JsonNode mNode : missedArr) {
                if (addedMissed >= 4 || merged.size() >= 6) break;
                String word = textOrNull(mNode, "word");
                BoundingBox bbox = parseBoundingBox(mNode.path("bbox"));
                if (isBlank(word) || bbox == null) continue;
                boolean overlapsExisting = merged.stream().anyMatch(ex -> computeIoU(ex.getBbox(), bbox) >= 0.55);
                if (overlapsExisting) continue;

                ImageObjectRecognitionResponse.DetectedObjectItem extra =
                        ImageObjectRecognitionResponse.DetectedObjectItem.builder()
                                .word(word)
                                .ipa(firstNonBlank(textOrNull(mNode, "ipa"), "/" + word.toLowerCase(Locale.ROOT) + "/"))
                                .partOfSpeech(firstNonBlank(textOrNull(mNode, "partOfSpeech"), "noun"))
                                .cefrLevel(firstNonBlank(textOrNull(mNode, "cefrLevel"), "B1"))
                                .meaningVi(firstNonBlank(textOrNull(mNode, "meaningVi"), word))
                                .meaningEn(textOrNull(mNode, "meaningEn"))
                                .exampleSentence(textOrNull(mNode, "exampleSentence"))
                                .exampleTranslation(textOrNull(mNode, "exampleTranslation"))
                                .category(firstNonBlank(textOrNull(mNode, "category"), "TOEIC & Everyday"))
                                .confidence(mNode.path("confidence").isNumber() ? mNode.path("confidence").asDouble() : 0.88)
                                .bbox(bbox)
                                .boxColor(defaultBoxColor(merged.size()))
                                .build();
                merged.add(extra);
                if (mNode.path("isPrimary").asBoolean(false) && chosenPrimary == null) {
                    chosenPrimary = extra;
                }
                addedMissed++;
            }
        }

        if (merged.isEmpty()) {
            logger.warn("GPT-4o-mini hybrid refinement produced 0 boxes (refinedBoxes={}, missedObjects={})",
                    refinedArr.isArray() ? refinedArr.size() : 0,
                    missedArr.isArray() ? missedArr.size() : 0);
            return null;
        }

        if (chosenPrimary == null) {
            chosenPrimary = merged.stream()
                    .max(Comparator.comparingDouble(it -> it.getConfidence() != null ? it.getConfidence() : 0.0))
                    .orElse(merged.get(0));
        }

        List<ImageObjectRecognitionResponse.DetectedObjectItem> ordered = new ArrayList<>();
        ordered.add(chosenPrimary);
        for (var it : merged) {
            if (it != chosenPrimary) ordered.add(it);
        }
        for (int i = 0; i < ordered.size(); i++) {
            ordered.get(i).setBoxColor(defaultBoxColor(i));
        }

        List<SemanticNode> related = new ArrayList<>();
        if (root.path("relatedWords").isArray()) {
            for (JsonNode rel : root.path("relatedWords")) {
                String w = textOrNull(rel, "word");
                if (isBlank(w)) continue;
                related.add(SemanticNode.builder()
                        .word(w)
                        .meaningVi(textOrNull(rel, "meaningVi"))
                        .partOfSpeech(textOrNull(rel, "partOfSpeech"))
                        .relationType("RELATED")
                        .relationLabel("Liên quan")
                        .build());
            }
        }
        if (related.isEmpty() && yoloRes.getRelatedWords() != null) {
            related.addAll(yoloRes.getRelatedWords());
        }

        Set<String> batchWords = new LinkedHashSet<>();
        ordered.forEach(d -> batchWords.add(d.getWord().toLowerCase(Locale.ROOT)));
        related.forEach(r -> batchWords.add(r.getWord().toLowerCase(Locale.ROOT)));
        Map<String, Vocabulary> catalogMap = loadCatalogMap(batchWords);
        ordered.forEach(d -> applyCatalogLinkPreserveRichText(d, catalogMap));
        related.forEach(r -> applyCatalogInfo(r, catalogMap));

        ImageObjectRecognitionResponse.DetectedObjectItem primary = ordered.get(0);
        List<ImageObjectRecognitionResponse.DetectedObjectItem> secondary =
                ordered.size() > 1 ? new ArrayList<>(ordered.subList(1, ordered.size())) : new ArrayList<>();

        logger.info("GPT-4o-mini hybrid refinement returned {} object(s), primary={}", ordered.size(), primary.getWord());

        return ImageObjectRecognitionResponse.builder()
                .primaryObject(primary)
                .detectedObjects(secondary)
                .relatedWords(related)
                .sceneDescriptionEn(firstNonBlank(textOrNull(root, "sceneDescriptionEn"), yoloRes.getSceneDescriptionEn()))
                .sceneDescriptionVi(firstNonBlank(textOrNull(root, "sceneDescriptionVi"), yoloRes.getSceneDescriptionVi()))
                .source("YOLOV8_CUSTOM_ONNX")
                .modelName(firstNonBlank(yoloRes.getModelName(), "yolov8n_toeic_vocab.onnx"))
                .imageWidth(yoloRes.getImageWidth())
                .imageHeight(yoloRes.getImageHeight())
                .build();
    }

    private void applyCatalogLinkPreserveRichText(
            ImageObjectRecognitionResponse.DetectedObjectItem item,
            Map<String, Vocabulary> catalogMap
    ) {
        if (item == null || isBlank(item.getWord())) return;
        Vocabulary v = catalogMap.get(item.getWord().trim().toLowerCase(Locale.ROOT));
        if (v == null) return;
        item.setVocabularyId(v.getId());
        if (isBlank(item.getIpa()) && !isBlank(v.getIpa())) item.setIpa(v.getIpa());
        if (isBlank(item.getCefrLevel()) && !isBlank(v.getDifficultyLevel())) item.setCefrLevel(v.getDifficultyLevel());
        if (isBlank(item.getMeaningVi()) && !isBlank(v.getMeaningVi())) item.setMeaningVi(v.getMeaningVi());
        if (isBlank(item.getExampleSentence()) && !isBlank(v.getExampleSentence())) {
            item.setExampleSentence(v.getExampleSentence());
            if (isBlank(item.getExampleTranslation()) && !isBlank(v.getExampleTranslation())) {
                item.setExampleTranslation(v.getExampleTranslation());
            }
        }
    }

    private BoundingBox parseBoundingBox(JsonNode bboxNode) {
        if (bboxNode == null || bboxNode.isNull()) return null;
        double rawX1;
        double rawY1;
        double rawX2;
        double rawY2;
        if (bboxNode.isObject()
                && bboxNode.has("x1") && bboxNode.has("y1")
                && bboxNode.has("x2") && bboxNode.has("y2")) {
            rawX1 = bboxNode.path("x1").asDouble(Double.NaN);
            rawY1 = bboxNode.path("y1").asDouble(Double.NaN);
            rawX2 = bboxNode.path("x2").asDouble(Double.NaN);
            rawY2 = bboxNode.path("y2").asDouble(Double.NaN);
        } else if (bboxNode.isArray() && bboxNode.size() == 4) {
            rawX1 = bboxNode.get(0).asDouble(Double.NaN);
            rawY1 = bboxNode.get(1).asDouble(Double.NaN);
            rawX2 = bboxNode.get(2).asDouble(Double.NaN);
            rawY2 = bboxNode.get(3).asDouble(Double.NaN);
        } else {
            return null;
        }
        if (Double.isNaN(rawX1) || Double.isNaN(rawY1) || Double.isNaN(rawX2) || Double.isNaN(rawY2)) {
            return null;
        }
        double maxCoord = Math.max(Math.max(Math.abs(rawX1), Math.abs(rawY1)), Math.max(Math.abs(rawX2), Math.abs(rawY2)));
        double divisor = 1.0;
        if (maxCoord > 1.5 && maxCoord <= 100.0) {
            divisor = 100.0;
        } else if (maxCoord > 100.0 && maxCoord <= 1000.0) {
            divisor = 1000.0;
        }
        double x1 = clampUnit(Math.min(rawX1, rawX2) / divisor);
        double y1 = clampUnit(Math.min(rawY1, rawY2) / divisor);
        double x2 = clampUnit(Math.max(rawX1, rawX2) / divisor);
        double y2 = clampUnit(Math.max(rawY1, rawY2) / divisor);
        if (x2 - x1 < 0.03 || y2 - y1 < 0.03) return null;
        return BoundingBox.builder().x1(x1).y1(y1).x2(x2).y2(y2).build();
    }

    private double computeIoU(BoundingBox a, BoundingBox b) {
        if (a == null || b == null) return 0.0;
        double ix1 = Math.max(a.getX1(), b.getX1());
        double iy1 = Math.max(a.getY1(), b.getY1());
        double ix2 = Math.min(a.getX2(), b.getX2());
        double iy2 = Math.min(a.getY2(), b.getY2());
        double interW = Math.max(0.0, ix2 - ix1);
        double interH = Math.max(0.0, iy2 - iy1);
        double inter = interW * interH;
        if (inter <= 0.0) return 0.0;
        double areaA = Math.max(0.0, a.getX2() - a.getX1()) * Math.max(0.0, a.getY2() - a.getY1());
        double areaB = Math.max(0.0, b.getX2() - b.getX1()) * Math.max(0.0, b.getY2() - b.getY1());
        double union = areaA + areaB - inter;
        return union > 0.0 ? inter / union : 0.0;
    }

    @SuppressWarnings("unchecked")
    private String executeOpenAiRequest(OkHttpClient client, String endpoint, Map<String, Object> payload) throws Exception {
        String bodyJson = objectMapper.writeValueAsString(payload);
        Request request = new Request.Builder()
                .url(endpoint)
                .header("Authorization", "Bearer " + openAiApiKey.trim())
                .header("Content-Type", "application/json")
                .post(RequestBody.create(bodyJson, JSON_MEDIA_TYPE))
                .build();

        try (Response response = client.newCall(request).execute()) {
            String resBody = response.body() != null ? response.body().string() : "";
            if (!response.isSuccessful()) {
                throw new IllegalStateException("OpenAI HTTP " + response.code() + ": " + resBody);
            }
            Map<String, Object> parsed = objectMapper.readValue(resBody, new TypeReference<>() {});
            if (parsed.get("choices") instanceof List<?> choices && !choices.isEmpty()) {
                Map<String, Object> first = (Map<String, Object>) choices.get(0);
                if (first.get("message") instanceof Map<?, ?> msg && msg.get("content") != null) {
                    return String.valueOf(msg.get("content")).trim();
                }
            }
            throw new IllegalStateException("Empty OpenAI choices");
        }
    }

    protected ImageObjectRecognitionResponse parseAndEnrichRecognitionJson(String rawJson) throws Exception {
        JsonNode root = objectMapper.readTree(rawJson);
        JsonNode pNode = root.path("primaryObject");
        String primaryWord = textOrNull(pNode, "word");
        if (isBlank(primaryWord)) {
            throw new AppException(ErrorCode.IMAGE_RECOGNITION_FAILED);
        }

        ImageObjectRecognitionResponse.DetectedObjectItem primary = ImageObjectRecognitionResponse.DetectedObjectItem.builder()
                .word(primaryWord)
                .ipa(textOrNull(pNode, "ipa"))
                .partOfSpeech(firstNonBlank(textOrNull(pNode, "partOfSpeech"), "noun"))
                .cefrLevel(textOrNull(pNode, "cefrLevel"))
                .meaningVi(firstNonBlank(textOrNull(pNode, "meaningVi"), primaryWord))
                .meaningEn(textOrNull(pNode, "meaningEn"))
                .exampleSentence(textOrNull(pNode, "exampleSentence"))
                .exampleTranslation(textOrNull(pNode, "exampleTranslation"))
                .category(textOrNull(pNode, "category"))
                .confidence(pNode.path("confidence").isNumber() ? pNode.path("confidence").asDouble() : 0.9)
                .bbox(parseBoundingBox(pNode.path("bbox")))
                .boxColor(defaultBoxColor(0))
                .build();

        List<ImageObjectRecognitionResponse.DetectedObjectItem> detected = new ArrayList<>();
        if (root.path("detectedObjects").isArray()) {
            for (JsonNode obj : root.path("detectedObjects")) {
                String w = textOrNull(obj, "word");
                if (isBlank(w) || w.equalsIgnoreCase(primaryWord)) continue;
                detected.add(ImageObjectRecognitionResponse.DetectedObjectItem.builder()
                        .word(w)
                        .ipa(textOrNull(obj, "ipa"))
                        .partOfSpeech(firstNonBlank(textOrNull(obj, "partOfSpeech"), "noun"))
                        .cefrLevel(textOrNull(obj, "cefrLevel"))
                        .meaningVi(firstNonBlank(textOrNull(obj, "meaningVi"), w))
                        .meaningEn(textOrNull(obj, "meaningEn"))
                        .exampleSentence(textOrNull(obj, "exampleSentence"))
                        .exampleTranslation(textOrNull(obj, "exampleTranslation"))
                        .confidence(obj.path("confidence").isNumber() ? obj.path("confidence").asDouble() : 0.82)
                        .bbox(parseBoundingBox(obj.path("bbox")))
                        .boxColor(defaultBoxColor(detected.size() + 1))
                        .build());
            }
        }

        List<SemanticNode> related = new ArrayList<>();
        if (root.path("relatedWords").isArray()) {
            for (JsonNode rel : root.path("relatedWords")) {
                String w = textOrNull(rel, "word");
                if (isBlank(w)) continue;
                related.add(SemanticNode.builder()
                        .word(w)
                        .meaningVi(textOrNull(rel, "meaningVi"))
                        .partOfSpeech(textOrNull(rel, "partOfSpeech"))
                        .relationType("RELATED")
                        .relationLabel("Liên quan")
                        .build());
            }
        }

        Set<String> batchWords = new LinkedHashSet<>();
        batchWords.add(primary.getWord().toLowerCase(Locale.ROOT));
        detected.forEach(d -> batchWords.add(d.getWord().toLowerCase(Locale.ROOT)));
        related.forEach(r -> batchWords.add(r.getWord().toLowerCase(Locale.ROOT)));

        Map<String, Vocabulary> catalogMap = loadCatalogMap(batchWords);
        applyCatalogInfo(primary, catalogMap);
        detected.forEach(d -> applyCatalogInfo(d, catalogMap));
        related.forEach(r -> applyCatalogInfo(r, catalogMap));

        return ImageObjectRecognitionResponse.builder()
                .primaryObject(primary)
                .detectedObjects(detected)
                .sceneDescriptionEn(textOrNull(root, "sceneDescriptionEn"))
                .sceneDescriptionVi(textOrNull(root, "sceneDescriptionVi"))
                .relatedWords(related)
                .source("OPENAI_VISION")
                .build();
    }

    private SemanticDictionaryResponse tryEnrichViaOpenAi(String query, Vocabulary primaryDb) {
        try {
            String systemPrompt = """
                    English-Vietnamese TOEIC/CEFR dictionary engine. Resolve Vietnamese queries to English headwords.
                    Return strict JSON:
                    {"word":"","ipa":"","partOfSpeech":"","cefrLevel":"","meaningVi":"","meaningEn":"","usageNote":"short Vietnamese TOEIC tip",
                    "examples":[{"english":"","vietnamese":""}],
                    "synonyms":[{"word":"","meaningVi":"","partOfSpeech":""}],
                    "antonyms":[{"word":"","meaningVi":"","partOfSpeech":""}],
                    "wordFamily":[{"word":"","meaningVi":"","partOfSpeech":""}],
                    "relatedWords":[{"word":"","meaningVi":"","partOfSpeech":""}],
                    "collocations":[{"phrase":"","meaningVi":""}]}
                    Max: 2 examples, 4 synonyms, 3 antonyms, 4 wordFamily, 4 relatedWords, 3 collocations. Keep concise.
                    """;
            String userPrompt = primaryDb != null
                    ? String.format("Word: \"%s\" (pos=%s, cefr=%s, meaningVi=%s)",
                    query, primaryDb.getPartOfSpeech(), primaryDb.getDifficultyLevel(), primaryDb.getMeaningVi())
                    : String.format("Query: \"%s\"", query);

            String rawJson = callOpenAiChat(systemPrompt, userPrompt);
            JsonNode root = objectMapper.readTree(rawJson);

            String headword = firstNonBlank(textOrNull(root, "word"), primaryDb != null ? primaryDb.getWord() : query);
            List<ExampleEntry> examples = new ArrayList<>();
            if (root.path("examples").isArray()) {
                for (JsonNode ex : root.path("examples")) {
                    String en = textOrNull(ex, "english");
                    String vi = textOrNull(ex, "vietnamese");
                    if (!isBlank(en)) {
                        examples.add(ExampleEntry.builder().english(en).vietnamese(vi).build());
                    }
                }
            }
            if (examples.isEmpty() && primaryDb != null && !isBlank(primaryDb.getExampleSentence())) {
                examples.add(ExampleEntry.builder()
                        .english(primaryDb.getExampleSentence())
                        .vietnamese(primaryDb.getExampleTranslation())
                        .build());
            }

            List<CollocationEntry> collocations = new ArrayList<>();
            if (root.path("collocations").isArray()) {
                for (JsonNode col : root.path("collocations")) {
                    String phrase = textOrNull(col, "phrase");
                    if (!isBlank(phrase)) {
                        collocations.add(CollocationEntry.builder()
                                .phrase(phrase)
                                .meaningVi(textOrNull(col, "meaningVi"))
                                .build());
                    }
                }
            }

            SemanticNetwork network = SemanticNetwork.builder()
                    .synonyms(parseNodeList(root.path("synonyms"), "SYNONYM", "Đồng nghĩa", headword))
                    .antonyms(parseNodeList(root.path("antonyms"), "ANTONYM", "Trái nghĩa", headword))
                    .wordFamily(parseNodeList(root.path("wordFamily"), "WORD_FAMILY", "Họ từ", headword))
                    .relatedWords(parseNodeList(root.path("relatedWords"), "RELATED", "Trường nghĩa", headword))
                    .collocations(collocations)
                    .build();

            return SemanticDictionaryResponse.builder()
                    .vocabularyId(primaryDb != null ? primaryDb.getId() : null)
                    .word(headword)
                    .normalizedWord(headword.toLowerCase(Locale.ROOT))
                    .ipa(firstNonBlank(primaryDb != null ? primaryDb.getIpa() : null, textOrNull(root, "ipa")))
                    .partOfSpeech(firstNonBlank(textOrNull(root, "partOfSpeech"), primaryDb != null ? primaryDb.getPartOfSpeech() : null))
                    .cefrLevel(firstNonBlank(primaryDb != null ? primaryDb.getDifficultyLevel() : null, textOrNull(root, "cefrLevel")))
                    .topicName(primaryDb != null && primaryDb.getTopic() != null ? primaryDb.getTopic().getName() : null)
                    .meaningVi(firstNonBlank(textOrNull(root, "meaningVi"), primaryDb != null ? primaryDb.getMeaningVi() : headword))
                    .meaningEn(firstNonBlank(primaryDb != null ? primaryDb.getMeaningEn() : null, textOrNull(root, "meaningEn")))
                    .usageNote(textOrNull(root, "usageNote"))
                    .examples(examples)
                    .semanticNetwork(network)
                    .source(primaryDb != null ? "CATALOG_OPENAI_SEMANTIC" : "OPENAI_SEMANTIC")
                    .partial(false)
                    .cached(false)
                    .build();
        } catch (Exception ex) {
            logger.debug("OpenAI semantic lookup fallback for '{}': {}", query, ex.getMessage());
            return null;
        }
    }

    private SemanticDictionaryResponse buildFallbackSemanticResponse(String query, Vocabulary primaryDb) {
        String headword = primaryDb != null ? primaryDb.getWord() : query;
        String lower = headword.toLowerCase(Locale.ROOT);
        String initialIpa = primaryDb != null ? primaryDb.getIpa() : null;
        String initialPos = primaryDb != null ? primaryDb.getPartOfSpeech() : null;
        String initialMeaningEn = primaryDb != null ? primaryDb.getMeaningEn() : null;
        String meaningVi = primaryDb != null ? primaryDb.getMeaningVi() : null;
        boolean needExample = primaryDb == null || isBlank(primaryDb.getExampleSentence());

        // Fetch public dictionary + Datamuse semantic relations in parallel with tight timeout
        CompletableFuture<DictApiPatch> dictFuture = CompletableFuture.supplyAsync(
                () -> fetchDictionaryApiEntry(lower, needExample), lookupExecutor
        ).exceptionally(ex -> DictApiPatch.EMPTY);
        CompletableFuture<List<String>> synFuture = CompletableFuture.supplyAsync(
                () -> fetchDatamuseWords("rel_syn", lower, 6), lookupExecutor
        ).exceptionally(ex -> List.of());
        CompletableFuture<List<String>> antFuture = CompletableFuture.supplyAsync(
                () -> fetchDatamuseWords("rel_ant", lower, 5), lookupExecutor
        ).exceptionally(ex -> List.of());
        CompletableFuture<List<String>> trgFuture = CompletableFuture.supplyAsync(
                () -> fetchDatamuseWords("rel_trg", lower, 6), lookupExecutor
        ).exceptionally(ex -> List.of());

        try {
            CompletableFuture.allOf(dictFuture, synFuture, antFuture, trgFuture)
                    .orTimeout(3800, TimeUnit.MILLISECONDS)
                    .join();
        } catch (Exception ignored) {
            // Partial results gathered below via getNow
        }

        DictApiPatch patch = dictFuture.getNow(DictApiPatch.EMPTY);
        List<String> dictSyns = new ArrayList<>(patch.synonyms());
        List<String> dictAnts = new ArrayList<>(patch.antonyms());
        dictSyns.addAll(synFuture.getNow(List.of()));
        dictAnts.addAll(antFuture.getNow(List.of()));
        List<String> dmRel = trgFuture.getNow(List.of());

        List<ExampleEntry> examples = new ArrayList<>();
        if (primaryDb != null && !isBlank(primaryDb.getExampleSentence())) {
            examples.add(ExampleEntry.builder()
                    .english(primaryDb.getExampleSentence())
                    .vietnamese(primaryDb.getExampleTranslation())
                    .build());
        }
        for (String extraEx : patch.examples()) {
            if (examples.size() >= 2) break;
            examples.add(ExampleEntry.builder().english(extraEx).build());
        }

        SemanticNetwork network = SemanticNetwork.builder()
                .synonyms(toSemanticNodes(dictSyns, "SYNONYM", "Đồng nghĩa", lower, 6))
                .antonyms(toSemanticNodes(dictAnts, "ANTONYM", "Trái nghĩa", lower, 5))
                .relatedWords(toSemanticNodes(dmRel, "RELATED", "Trường nghĩa", lower, 6))
                .build();

        return SemanticDictionaryResponse.builder()
                .vocabularyId(primaryDb != null ? primaryDb.getId() : null)
                .word(headword)
                .normalizedWord(lower)
                .ipa(firstNonBlank(firstNonBlank(initialIpa, patch.ipa()), "/" + lower + "/"))
                .partOfSpeech(firstNonBlank(firstNonBlank(initialPos, patch.pos()), "noun"))
                .cefrLevel(primaryDb != null ? primaryDb.getDifficultyLevel() : null)
                .topicName(primaryDb != null && primaryDb.getTopic() != null ? primaryDb.getTopic().getName() : null)
                .meaningVi(firstNonBlank(meaningVi, headword))
                .meaningEn(firstNonBlank(initialMeaningEn, patch.meaningEn()))
                .examples(examples)
                .semanticNetwork(network)
                .source(primaryDb != null ? "LOCAL_CATALOG_SEMANTIC" : "DATAMUSE_DICTIONARY")
                .partial(false)
                .cached(false)
                .build();
    }

    private record DictApiPatch(
            String ipa,
            String pos,
            String meaningEn,
            List<String> examples,
            List<String> synonyms,
            List<String> antonyms
    ) {
        static final DictApiPatch EMPTY = new DictApiPatch(null, null, null, List.of(), List.of(), List.of());
    }

    private DictApiPatch fetchDictionaryApiEntry(String lower, boolean collectExamples) {
        String ipa = null;
        String pos = null;
        String meaningEn = null;
        List<String> examples = new ArrayList<>();
        List<String> syns = new ArrayList<>();
        List<String> ants = new ArrayList<>();

        try {
            String encoded = URLEncoder.encode(lower, StandardCharsets.UTF_8);
            Request req = new Request.Builder()
                    .url("https://api.dictionaryapi.dev/api/v2/entries/en/" + encoded)
                    .header("User-Agent", "Mozilla/5.0")
                    .get()
                    .build();
            try (Response res = fastPublicHttpClient.newCall(req).execute()) {
                if (res.isSuccessful() && res.body() != null) {
                    JsonNode arr = objectMapper.readTree(res.body().string());
                    if (arr.isArray() && !arr.isEmpty()) {
                        JsonNode entry = arr.get(0);
                        ipa = textOrNull(entry, "phonetic");
                        for (JsonNode m : entry.path("meanings")) {
                            if (isBlank(pos)) pos = textOrNull(m, "partOfSpeech");
                            addStringArray(m.path("synonyms"), syns, 6);
                            addStringArray(m.path("antonyms"), ants, 5);
                            for (JsonNode d : m.path("definitions")) {
                                if (isBlank(meaningEn)) meaningEn = textOrNull(d, "definition");
                                if (collectExamples && examples.size() < 2) {
                                    String ex = textOrNull(d, "example");
                                    if (!isBlank(ex)) {
                                        examples.add(ex);
                                    }
                                }
                                addStringArray(d.path("synonyms"), syns, 6);
                                addStringArray(d.path("antonyms"), ants, 5);
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {
            return DictApiPatch.EMPTY;
        }
        return new DictApiPatch(ipa, pos, meaningEn, examples, syns, ants);
    }

    private void mergeLocalSemanticNeighbors(SemanticDictionaryResponse response, Vocabulary primaryDb) {
        if (response == null || isBlank(response.getNormalizedWord())) return;
        String exact = response.getNormalizedWord();
        SemanticNetwork net = response.getSemanticNetwork();
        if (net == null) {
            net = new SemanticNetwork();
            response.setSemanticNetwork(net);
        }

        String stem = deriveStem(exact);
        if (stem.length() >= 4) {
            List<Vocabulary> familyHits = vocabularyRepository.findWordFamilyCandidates(
                    stem, exact, PageRequest.of(0, 8)
            );
            Set<String> seen = collectWords(net.getWordFamily());
            for (Vocabulary v : familyHits) {
                String w = v.getWord().trim().toLowerCase(Locale.ROOT);
                if (seen.contains(w) || w.equals(exact)) continue;
                seen.add(w);
                net.getWordFamily().add(SemanticNode.builder()
                        .vocabularyId(v.getId())
                        .word(v.getWord())
                        .ipa(v.getIpa())
                        .partOfSpeech(v.getPartOfSpeech())
                        .meaningVi(v.getMeaningVi())
                        .cefrLevel(v.getDifficultyLevel())
                        .relationType("WORD_FAMILY")
                        .relationLabel("Họ từ")
                        .build());
                if (net.getWordFamily().size() >= 6) break;
            }
        }

        if (primaryDb != null && primaryDb.getTopic() != null && primaryDb.getTopic().getId() != null) {
            List<Vocabulary> neighbors = vocabularyRepository.findSameTopicNeighbors(
                    primaryDb.getTopic().getId(), primaryDb.getId(), PageRequest.of(0, 6)
            );
            Set<String> seenRel = collectWords(net.getRelatedWords());
            for (Vocabulary v : neighbors) {
                String w = v.getWord().trim().toLowerCase(Locale.ROOT);
                if (seenRel.contains(w) || w.equals(exact)) continue;
                seenRel.add(w);
                net.getRelatedWords().add(SemanticNode.builder()
                        .vocabularyId(v.getId())
                        .word(v.getWord())
                        .ipa(v.getIpa())
                        .partOfSpeech(v.getPartOfSpeech())
                        .meaningVi(v.getMeaningVi())
                        .cefrLevel(v.getDifficultyLevel())
                        .relationType("TOPIC_NEIGHBOR")
                        .relationLabel("Cùng chủ đề")
                        .build());
                if (net.getRelatedWords().size() >= 8) break;
            }
        }
    }

    private void enrichNetworkNodesFromCatalog(SemanticDictionaryResponse response) {
        SemanticNetwork net = response.getSemanticNetwork();
        if (net == null) return;
        Set<String> words = new LinkedHashSet<>();
        addNodeWords(net.getSynonyms(), words);
        addNodeWords(net.getAntonyms(), words);
        addNodeWords(net.getWordFamily(), words);
        addNodeWords(net.getRelatedWords(), words);
        if (words.isEmpty()) return;

        Map<String, Vocabulary> catalogMap = loadCatalogMap(words);
        net.getSynonyms().forEach(n -> applyCatalogInfo(n, catalogMap));
        net.getAntonyms().forEach(n -> applyCatalogInfo(n, catalogMap));
        net.getWordFamily().forEach(n -> applyCatalogInfo(n, catalogMap));
        net.getRelatedWords().forEach(n -> applyCatalogInfo(n, catalogMap));
    }

    private Map<String, Vocabulary> loadCatalogMap(Set<String> lowerWords) {
        if (lowerWords.isEmpty()) return Map.of();
        Map<String, Vocabulary> map = new HashMap<>();
        for (Vocabulary v : vocabularyRepository.findByWordInIgnoreCase(lowerWords)) {
            if (v.getWord() != null) {
                map.putIfAbsent(v.getWord().trim().toLowerCase(Locale.ROOT), v);
            }
        }
        return map;
    }

    private void applyCatalogInfo(SemanticNode node, Map<String, Vocabulary> catalogMap) {
        if (node == null || isBlank(node.getWord())) return;
        Vocabulary v = catalogMap.get(node.getWord().trim().toLowerCase(Locale.ROOT));
        if (v == null) return;
        node.setVocabularyId(v.getId());
        if (isBlank(node.getIpa())) node.setIpa(v.getIpa());
        if (isBlank(node.getPartOfSpeech())) node.setPartOfSpeech(v.getPartOfSpeech());
        if (isBlank(node.getMeaningVi())) node.setMeaningVi(v.getMeaningVi());
        if (isBlank(node.getCefrLevel())) node.setCefrLevel(v.getDifficultyLevel());
    }

    private void applyCatalogInfo(ImageObjectRecognitionResponse.DetectedObjectItem item, Map<String, Vocabulary> catalogMap) {
        if (item == null || isBlank(item.getWord())) return;
        Vocabulary v = catalogMap.get(item.getWord().trim().toLowerCase(Locale.ROOT));
        if (v == null) return;
        item.setVocabularyId(v.getId());
        if (isBlank(item.getIpa())) item.setIpa(v.getIpa());
        if (isBlank(item.getCefrLevel())) item.setCefrLevel(v.getDifficultyLevel());
        if (isBlank(item.getMeaningVi())) item.setMeaningVi(v.getMeaningVi());
    }

    private String prepareVisionDataUri(byte[] rawBytes, String contentType) {
        try {
            BufferedImage img = ImageIO.read(new ByteArrayInputStream(rawBytes));
            if (img != null) {
                int w = img.getWidth();
                int h = img.getHeight();
                double scale = Math.min(1.0, (double) MAX_VISION_DIMENSION / Math.max(w, h));
                int targetW = Math.max(1, (int) Math.round(w * scale));
                int targetH = Math.max(1, (int) Math.round(h * scale));

                BufferedImage rgbImg = new BufferedImage(targetW, targetH, BufferedImage.TYPE_INT_RGB);
                Graphics2D g = rgbImg.createGraphics();
                g.setColor(Color.WHITE);
                g.fillRect(0, 0, targetW, targetH);
                g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
                g.drawImage(img, 0, 0, targetW, targetH, null);
                g.dispose();

                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                ImageIO.write(rgbImg, "jpg", baos);
                String b64 = Base64.getEncoder().encodeToString(baos.toByteArray());
                return "data:image/jpeg;base64," + b64;
            }
        } catch (Exception ignored) {}

        String safeMime = contentType.startsWith("image/") ? contentType : "image/jpeg";
        return "data:" + safeMime + ";base64," + Base64.getEncoder().encodeToString(rawBytes);
    }

    private List<String> fetchDatamuseWords(String relParam, String word, int max) {
        List<String> out = new ArrayList<>();
        try {
            String url = "https://api.datamuse.com/words?" + relParam + "="
                    + URLEncoder.encode(word, StandardCharsets.UTF_8) + "&max=" + max;
            Request req = new Request.Builder().url(url).get().build();
            try (Response res = fastPublicHttpClient.newCall(req).execute()) {
                if (res.isSuccessful() && res.body() != null) {
                    JsonNode arr = objectMapper.readTree(res.body().string());
                    if (arr.isArray()) {
                        for (JsonNode n : arr) {
                            String w = textOrNull(n, "word");
                            if (!isBlank(w) && !w.equalsIgnoreCase(word)) {
                                out.add(w);
                            }
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    private List<SemanticNode> parseNodeList(JsonNode arrayNode, String relationType, String relationLabel, String headword) {
        List<SemanticNode> list = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        if (!arrayNode.isArray()) return list;
        for (JsonNode item : arrayNode) {
            String w = textOrNull(item, "word");
            if (isBlank(w)) continue;
            String low = w.toLowerCase(Locale.ROOT);
            if (low.equalsIgnoreCase(headword) || seen.contains(low)) continue;
            seen.add(low);
            list.add(SemanticNode.builder()
                    .word(w)
                    .partOfSpeech(textOrNull(item, "partOfSpeech"))
                    .meaningVi(textOrNull(item, "meaningVi"))
                    .relationType(relationType)
                    .relationLabel(relationLabel)
                    .build());
        }
        return list;
    }

    private List<SemanticNode> toSemanticNodes(List<String> words, String relType, String relLabel, String headword, int max) {
        List<SemanticNode> list = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (String w : words) {
            if (isBlank(w)) continue;
            String low = w.trim().toLowerCase(Locale.ROOT);
            if (low.equals(headword) || seen.contains(low)) continue;
            seen.add(low);
            list.add(SemanticNode.builder()
                    .word(w.trim())
                    .relationType(relType)
                    .relationLabel(relLabel)
                    .build());
            if (list.size() >= max) break;
        }
        return list;
    }

    private void addStringArray(JsonNode arr, List<String> dest, int limit) {
        if (!arr.isArray()) return;
        for (JsonNode n : arr) {
            if (dest.size() >= limit) break;
            if (n.isTextual() && !n.asText().isBlank()) {
                dest.add(n.asText().trim());
            }
        }
    }

    private Set<String> collectWords(List<SemanticNode> nodes) {
        Set<String> set = new HashSet<>();
        if (nodes == null) return set;
        for (SemanticNode n : nodes) {
            if (!isBlank(n.getWord())) set.add(n.getWord().trim().toLowerCase(Locale.ROOT));
        }
        return set;
    }

    private void addNodeWords(List<SemanticNode> nodes, Set<String> out) {
        if (nodes == null) return;
        for (SemanticNode n : nodes) {
            if (!isBlank(n.getWord())) out.add(n.getWord().trim().toLowerCase(Locale.ROOT));
        }
    }

    private String deriveStem(String lower) {
        if (lower.length() <= 4) return lower;
        for (String suffix : List.of("ations", "ation", "ments", "ment", "ness", "able", "ible", "ings", "ing", "ized", "ize", "ise", "ers", "er", "ies", "ed", "ly", "es", "s")) {
            if (lower.endsWith(suffix) && lower.length() - suffix.length() >= 4) {
                return lower.substring(0, lower.length() - suffix.length());
            }
        }
        return lower.length() >= 6 ? lower.substring(0, lower.length() - 1) : lower;
    }

    private boolean containsNonAsciiOrMultipleWords(String s) {
        if (s.contains(" ")) return true;
        for (int i = 0; i < s.length(); i++) {
            if (s.charAt(i) > 127) return true;
        }
        return false;
    }

    private String textOrNull(JsonNode node, String field) {
        JsonNode val = node.path(field);
        if (val.isMissingNode() || val.isNull()) return null;
        String s = val.asText().trim();
        return s.isEmpty() ? null : s;
    }

    private String firstNonBlank(String a, String b) {
        if (!isBlank(a)) return a.trim();
        if (!isBlank(b)) return b.trim();
        return null;
    }

    private String truncate(String s, int maxLen) {
        if (s == null) return null;
        return s.length() <= maxLen ? s : s.substring(0, maxLen);
    }

    private boolean isBlank(String s) {
        return s == null || s.trim().isEmpty();
    }

    /**
     * Generates Vietnamese meaning, IPA pronunciation, and a TOEIC-ready example sentence
     * for a single English word or short phrase using local catalog, cache, OpenAI, or dictionary fallback.
     */
    public FlashcardAiSuggestResponse suggestFlashcard(String rawWord) {
        String cleanWord = rawWord == null ? "" : rawWord.trim();
        if (cleanWord.isEmpty() || cleanWord.length() > 120) {
            throw new AppException(ErrorCode.INVALID_DICTIONARY_QUERY);
        }

        String lower = cleanWord.toLowerCase(Locale.ROOT);
        List<Vocabulary> dbMatches = vocabularyRepository.findByWordIgnoreCaseOrderByIdAsc(lower);
        Vocabulary primaryDb = dbMatches.isEmpty() ? null : dbMatches.get(0);
        if (primaryDb != null
                && !isBlank(primaryDb.getMeaningVi())
                && !isBlank(primaryDb.getIpa())
                && !isBlank(primaryDb.getExampleSentence())) {
            return FlashcardAiSuggestResponse.builder()
                    .englishWord(primaryDb.getWord())
                    .meaningVi(primaryDb.getMeaningVi().trim())
                    .pronunciation(primaryDb.getIpa().trim())
                    .exampleSentence(primaryDb.getExampleSentence().trim())
                    .source("LOCAL_CATALOG")
                    .build();
        }

        String meaningVi = primaryDb != null ? trimOrNull(primaryDb.getMeaningVi()) : null;
        String pronunciation = primaryDb != null ? trimOrNull(primaryDb.getIpa()) : null;
        String exampleSentence = primaryDb != null ? trimOrNull(primaryDb.getExampleSentence()) : null;
        String source = "LOCAL_FALLBACK";

        if (cleanWord.length() <= 80) {
            try {
                SemanticDictionaryResponse semantic = lookupSemanticDictionary(cleanWord, null, false);
                if (semantic != null) {
                    if (!isBlank(semantic.getMeaningVi()) && !semantic.getMeaningVi().trim().equalsIgnoreCase(cleanWord)) {
                        meaningVi = firstNonBlank(meaningVi, semantic.getMeaningVi());
                    }
                    pronunciation = firstNonBlank(pronunciation, semantic.getIpa());
                    if (isBlank(exampleSentence) && semantic.getExamples() != null && !semantic.getExamples().isEmpty()) {
                        exampleSentence = trimOrNull(semantic.getExamples().get(0).getEnglish());
                    }
                    source = firstNonBlank(semantic.getSource(), source);
                }
            } catch (Exception ex) {
                logger.debug("Semantic lookup fallback for flashcard '{}': {}", cleanWord, ex.getMessage());
            }
        }

        if (!isBlank(openAiApiKey) && (isBlank(meaningVi) || isBlank(pronunciation) || isBlank(exampleSentence))) {
            try {
                String systemPrompt = """
                        TOEIC English-Vietnamese flashcard assistant.
                        Return ONLY strict JSON:
                        {"meaningVi":"natural concise Vietnamese meaning","pronunciation":"/IPA/","exampleSentence":"one practical TOEIC-style English sentence using the word"}
                        """;
                String userPrompt = "English word or phrase: \"" + cleanWord + "\"";
                JsonNode root = objectMapper.readTree(callOpenAiChat(systemPrompt, userPrompt, 260));
                meaningVi = firstNonBlank(meaningVi, textOrNull(root, "meaningVi"));
                pronunciation = firstNonBlank(pronunciation, textOrNull(root, "pronunciation"));
                exampleSentence = firstNonBlank(exampleSentence, textOrNull(root, "exampleSentence"));
                source = "OPENAI_FLASHCARD";
            } catch (Exception ex) {
                logger.debug("Targeted OpenAI flashcard suggest failed for '{}': {}", cleanWord, ex.getMessage());
            }
        }

        return FlashcardAiSuggestResponse.builder()
                .englishWord(cleanWord)
                .meaningVi(firstNonBlank(meaningVi, cleanWord))
                .pronunciation(firstNonBlank(pronunciation, "/" + lower + "/"))
                .exampleSentence(exampleSentence)
                .source(source)
                .build();
    }

    /**
     * Batch-enriches missing meaningVi, pronunciation, and exampleSentence for imported flashcards.
     */
    public Map<String, FlashcardAiSuggestResponse> batchSuggestFlashcards(List<String> englishWords) {
        if (englishWords == null || englishWords.isEmpty()) {
            return Map.of();
        }

        Map<String, String> canonicalByLower = new LinkedHashMap<>();
        for (String w : englishWords) {
            if (!isBlank(w)) {
                String trimmed = w.trim();
                canonicalByLower.putIfAbsent(trimmed.toLowerCase(Locale.ROOT), trimmed);
            }
        }
        if (canonicalByLower.isEmpty()) {
            return Map.of();
        }

        Map<String, FlashcardAiSuggestResponse> resolved = new LinkedHashMap<>();
        Map<String, Vocabulary> catalogMap = loadCatalogMap(canonicalByLower.keySet());

        List<String> missingForAi = new ArrayList<>();
        for (Map.Entry<String, String> entry : canonicalByLower.entrySet()) {
            String lower = entry.getKey();
            String word = entry.getValue();
            Vocabulary v = catalogMap.get(lower);

            String meaning = v != null ? trimOrNull(v.getMeaningVi()) : null;
            String ipa = v != null ? trimOrNull(v.getIpa()) : null;
            String example = v != null ? trimOrNull(v.getExampleSentence()) : null;
            String source = v != null ? "LOCAL_CATALOG" : null;

            SemanticDictionaryResponse cached = findCachedResponse(lower, true);
            if (cached != null) {
                if (!isBlank(cached.getMeaningVi()) && !cached.getMeaningVi().trim().equalsIgnoreCase(word)) {
                    meaning = firstNonBlank(meaning, cached.getMeaningVi());
                }
                ipa = firstNonBlank(ipa, cached.getIpa());
                if (isBlank(example) && cached.getExamples() != null && !cached.getExamples().isEmpty()) {
                    example = trimOrNull(cached.getExamples().get(0).getEnglish());
                }
                source = firstNonBlank(source, cached.getSource());
            }

            if (!isBlank(meaning) && !isBlank(ipa) && !isBlank(example)) {
                resolved.put(lower, FlashcardAiSuggestResponse.builder()
                        .englishWord(word)
                        .meaningVi(meaning)
                        .pronunciation(ipa)
                        .exampleSentence(example)
                        .source(source)
                        .build());
            } else {
                if (v != null || cached != null) {
                    resolved.put(lower, FlashcardAiSuggestResponse.builder()
                            .englishWord(word)
                            .meaningVi(meaning)
                            .pronunciation(ipa)
                            .exampleSentence(example)
                            .source(firstNonBlank(source, "PARTIAL"))
                            .build());
                }
                missingForAi.add(word);
            }
        }

        if (!missingForAi.isEmpty() && !isBlank(openAiApiKey)) {
            int chunkSize = 20;
            for (int i = 0; i < missingForAi.size(); i += chunkSize) {
                List<String> chunk = missingForAi.subList(i, Math.min(i + chunkSize, missingForAi.size()));
                enrichChunkViaOpenAi(chunk, resolved);
            }
        }

        for (Map.Entry<String, String> entry : canonicalByLower.entrySet()) {
            FlashcardAiSuggestResponse item = resolved.get(entry.getKey());
            if (item == null || isBlank(item.getMeaningVi()) || isBlank(item.getExampleSentence())) {
                try {
                    FlashcardAiSuggestResponse fallback = suggestFlashcard(entry.getValue());
                    if (item == null) {
                        resolved.put(entry.getKey(), fallback);
                    } else {
                        item.setMeaningVi(firstNonBlank(item.getMeaningVi(), fallback.getMeaningVi()));
                        item.setPronunciation(firstNonBlank(item.getPronunciation(), fallback.getPronunciation()));
                        item.setExampleSentence(firstNonBlank(item.getExampleSentence(), fallback.getExampleSentence()));
                    }
                } catch (Exception ex) {
                    logger.debug("Fallback batch suggest skipped for '{}': {}", entry.getValue(), ex.getMessage());
                }
            }
        }

        return resolved;
    }

    private void enrichChunkViaOpenAi(List<String> words, Map<String, FlashcardAiSuggestResponse> resolved) {
        try {
            String systemPrompt = """
                    TOEIC English-Vietnamese vocabulary flashcard generator.
                    For every word/phrase given, return ONLY strict JSON:
                    {"items":[{"englishWord":"exact input word","meaningVi":"concise Vietnamese meaning","pronunciation":"/IPA/","exampleSentence":"short natural TOEIC example sentence"}]}
                    """;
            String userPrompt = "Generate flashcard fields for these English entries JSON array: "
                    + objectMapper.writeValueAsString(words);
            JsonNode root = objectMapper.readTree(callOpenAiChat(systemPrompt, userPrompt, 1800));
            JsonNode items = root.path("items");
            if (!items.isArray()) {
                return;
            }
            for (JsonNode node : items) {
                String rawWord = textOrNull(node, "englishWord");
                if (isBlank(rawWord)) continue;
                String lower = rawWord.toLowerCase(Locale.ROOT);
                FlashcardAiSuggestResponse existing = resolved.get(lower);
                String meaning = firstNonBlank(existing != null ? existing.getMeaningVi() : null, textOrNull(node, "meaningVi"));
                String ipa = firstNonBlank(existing != null ? existing.getPronunciation() : null, textOrNull(node, "pronunciation"));
                String example = firstNonBlank(existing != null ? existing.getExampleSentence() : null, textOrNull(node, "exampleSentence"));
                resolved.put(lower, FlashcardAiSuggestResponse.builder()
                        .englishWord(existing != null ? existing.getEnglishWord() : rawWord)
                        .meaningVi(meaning)
                        .pronunciation(ipa)
                        .exampleSentence(example)
                        .source("OPENAI_BATCH")
                        .build());
            }
        } catch (Exception ex) {
            logger.debug("Batch OpenAI flashcard enrichment failed: {}", ex.getMessage());
        }
    }

    private String trimOrNull(String s) {
        if (s == null) return null;
        String t = s.trim();
        return t.isEmpty() ? null : t;
    }

    private JsonNode detectObjectsWithYolo(byte[] rawBytes, String originalFilename) {
        String ext = ".jpg";
        String lower = originalFilename == null ? "" : originalFilename.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) ext = ".png";
        else if (lower.endsWith(".webp")) ext = ".webp";

        Path tempImage = null;
        try {
            tempImage = Files.createTempFile("toeic_yolo_", ext);
            Files.write(tempImage, rawBytes);
            return executeYoloBridge(tempImage);
        } catch (Exception ex) {
            logger.debug("YOLO bridge skipped: {}", ex.getMessage());
            return null;
        } finally {
            if (tempImage != null) {
                try {
                    Files.deleteIfExists(tempImage);
                } catch (IOException ignored) {}
            }
        }
    }

    protected JsonNode executeYoloBridge(Path imagePath) {
        Path script = resolveYoloScriptPath("yolo_vocab_bridge.py");
        if (script == null) {
            return null;
        }
        try {
            List<String> cmd = new ArrayList<>();
            cmd.add(isBlank(pythonBin) ? "python" : pythonBin.trim());
            cmd.add(script.toAbsolutePath().toString());
            cmd.add(imagePath.toAbsolutePath().toString());
            cmd.add("--conf");
            cmd.add(String.valueOf(yoloConfThreshold > 0 ? yoloConfThreshold : 0.25));
            cmd.add("--max-det");
            cmd.add("8");
            if (!isBlank(yoloModelPath)) {
                cmd.add("--model");
                cmd.add(yoloModelPath.trim());
            }

            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.redirectErrorStream(false);
            Process proc = pb.start();
            String stdout = new String(proc.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            boolean finished = proc.waitFor(30, TimeUnit.SECONDS);
            if (!finished) {
                proc.destroyForcibly();
                return null;
            }
            if (!stdout.isBlank()) {
                return objectMapper.readTree(stdout.trim());
            }
        } catch (Exception ex) {
            logger.debug("YOLOv8 ONNX execution unavailable: {}", ex.getMessage());
        }
        return null;
    }

    private Path resolveYoloScriptPath(String scriptName) {
        List<Path> candidates = List.of(
                Paths.get("scripts", scriptName),
                Paths.get("backend", "scripts", scriptName)
        );
        for (Path p : candidates) {
            if (Files.isRegularFile(p)) {
                return p;
            }
        }
        try (InputStream in = getClass().getClassLoader().getResourceAsStream("scripts/" + scriptName)) {
            if (in != null) {
                String baseDir = isBlank(storageDir) ? "./data" : storageDir.trim();
                Path dir = Paths.get(baseDir, "runtime_scripts").toAbsolutePath().normalize();
                Files.createDirectories(dir);
                Path target = dir.resolve(scriptName);
                Files.write(target, in.readAllBytes());
                return target;
            }
        } catch (IOException ignored) {}
        return null;
    }

    protected ImageObjectRecognitionResponse parseYoloBridgeOutput(JsonNode yoloPayload) {
        JsonNode dets = yoloPayload.path("detections");
        if (!dets.isArray() || dets.isEmpty()) {
            throw new AppException(ErrorCode.IMAGE_RECOGNITION_FAILED);
        }

        List<ImageObjectRecognitionResponse.DetectedObjectItem> items = new ArrayList<>();
        Set<String> batchWords = new LinkedHashSet<>();

        for (JsonNode det : dets) {
            String rawLabel = textOrNull(det, "label");
            if (isBlank(rawLabel)) continue;
            String normalizedLabel = normalizeYoloVocabWord(rawLabel);
            GlossaryEntry glossary = TOEIC_VISION_GLOSSARY.get(normalizedLabel.toLowerCase(Locale.ROOT));
            if (glossary == null) {
                glossary = TOEIC_VISION_GLOSSARY.get(rawLabel.trim().toLowerCase(Locale.ROOT));
            }

            JsonNode bboxNode = det.path("bbox");
            BoundingBox bbox = null;
            if (bboxNode.isObject() && bboxNode.has("x1") && bboxNode.has("y1")
                    && bboxNode.has("x2") && bboxNode.has("y2")) {
                bbox = BoundingBox.builder()
                        .x1(clampUnit(bboxNode.path("x1").asDouble(0.0)))
                        .y1(clampUnit(bboxNode.path("y1").asDouble(0.0)))
                        .x2(clampUnit(bboxNode.path("x2").asDouble(1.0)))
                        .y2(clampUnit(bboxNode.path("y2").asDouble(1.0)))
                        .build();
            }

            String word = glossary != null ? glossary.word() : normalizedLabel;
            ImageObjectRecognitionResponse.DetectedObjectItem item =
                    ImageObjectRecognitionResponse.DetectedObjectItem.builder()
                            .word(word)
                            .ipa(glossary != null ? glossary.ipa() : "/" + word + "/")
                            .partOfSpeech("noun")
                            .cefrLevel(glossary != null ? glossary.cefr() : "B1")
                            .meaningVi(glossary != null ? glossary.meaningVi() : word)
                            .meaningEn(glossary != null ? glossary.meaningEn() : "Physical object detected in scene: " + word)
                            .exampleSentence(glossary != null ? glossary.exampleEn() : "We can see a " + word + " in the workspace.")
                            .exampleTranslation(glossary != null ? glossary.exampleVi() : "Có thể nhìn thấy " + word + " trong khung hình.")
                            .category(glossary != null ? glossary.category() : "TOEIC Part 1 & Everyday")
                            .confidence(det.path("confidence").isNumber() ? det.path("confidence").asDouble() : 0.8)
                            .bbox(bbox)
                            .boxColor(firstNonBlank(textOrNull(det, "boxColor"), defaultBoxColor(items.size())))
                            .build();
            items.add(item);
            batchWords.add(word.toLowerCase(Locale.ROOT));
        }

        if (items.isEmpty()) {
            throw new AppException(ErrorCode.IMAGE_RECOGNITION_FAILED);
        }

        // Class-agnostic NMS deduplication (drops low-confidence cross-class ghost boxes overlapping the same object, e.g. flag 27% on bird 83%)
        items.sort(Comparator.comparingDouble(
                (ImageObjectRecognitionResponse.DetectedObjectItem it) -> it.getConfidence() != null ? it.getConfidence() : 0.0
        ).reversed());
        List<ImageObjectRecognitionResponse.DetectedObjectItem> dedupedItems = new ArrayList<>();
        for (var candidate : items) {
            boolean heavilyOverlaps = false;
            if (candidate.getBbox() != null) {
                for (var kept : dedupedItems) {
                    if (computeIoU(kept.getBbox(), candidate.getBbox()) >= 0.60) {
                        heavilyOverlaps = true;
                        break;
                    }
                }
            }
            if (!heavilyOverlaps) {
                dedupedItems.add(candidate);
            }
        }
        items = dedupedItems;
        batchWords.clear();
        for (var it : items) {
            batchWords.add(it.getWord().toLowerCase(Locale.ROOT));
        }

        Map<String, Vocabulary> catalogMap = loadCatalogMap(batchWords);
        items.forEach(item -> applyCatalogInfo(item, catalogMap));

        ImageObjectRecognitionResponse.DetectedObjectItem primary = items.get(0);
        List<ImageObjectRecognitionResponse.DetectedObjectItem> secondary =
                items.size() > 1 ? new ArrayList<>(items.subList(1, items.size())) : new ArrayList<>();

        List<SemanticNode> relatedNodes = new ArrayList<>();
        Set<String> seenRelated = new HashSet<>(batchWords);
        Vocabulary primaryCatalog = catalogMap.get(primary.getWord().toLowerCase(Locale.ROOT));
        if (primaryCatalog != null && primaryCatalog.getTopic() != null && primaryCatalog.getTopic().getId() != null) {
            for (Vocabulary neighbor : vocabularyRepository.findSameTopicNeighbors(
                    primaryCatalog.getTopic().getId(), primaryCatalog.getId(), PageRequest.of(0, 5))) {
                if (neighbor.getWord() == null) continue;
                String nw = neighbor.getWord().trim().toLowerCase(Locale.ROOT);
                if (seenRelated.add(nw)) {
                    relatedNodes.add(SemanticNode.builder()
                            .vocabularyId(neighbor.getId())
                            .word(neighbor.getWord())
                            .ipa(neighbor.getIpa())
                            .partOfSpeech(neighbor.getPartOfSpeech())
                            .meaningVi(neighbor.getMeaningVi())
                            .cefrLevel(neighbor.getDifficultyLevel())
                            .relationType("RELATED")
                            .relationLabel("Cùng chủ đề")
                            .build());
                }
            }
        }

        List<String> distinctSummaries = new ArrayList<>();
        Set<String> seenSummary = new LinkedHashSet<>();
        for (ImageObjectRecognitionResponse.DetectedObjectItem item : items) {
            if (seenSummary.add(item.getWord().toLowerCase(Locale.ROOT))) {
                distinctSummaries.add(item.getWord() + " (" + item.getMeaningVi() + ")");
            }
        }

        Integer imgW = yoloPayload.path("imageWidth").isInt() ? yoloPayload.path("imageWidth").asInt() : null;
        Integer imgH = yoloPayload.path("imageHeight").isInt() ? yoloPayload.path("imageHeight").asInt() : null;
        String modelName = firstNonBlank(textOrNull(yoloPayload, "modelName"), "YOLOv8n-TOEIC Custom (ONNX)");

        return ImageObjectRecognitionResponse.builder()
                .primaryObject(primary)
                .detectedObjects(secondary)
                .relatedWords(relatedNodes)
                .sceneDescriptionEn("Detected " + items.size() + " object(s) using " + modelName + ": "
                        + String.join(", ", seenSummary) + ".")
                .sceneDescriptionVi("YOLOv8n đã khoanh " + items.size() + " khung nhận diện: "
                        + String.join(", ", distinctSummaries) + ".")
                .source("YOLOV8_CUSTOM_ONNX")
                .modelName(modelName)
                .imageWidth(imgW)
                .imageHeight(imgH)
                .build();
    }

    private double clampUnit(double value) {
        return Math.max(0.0, Math.min(1.0, Math.round(value * 10000.0) / 10000.0));
    }

    private String defaultBoxColor(int idx) {
        String[] palette = {"#2563EB", "#10B981", "#F59E0B", "#8B5CF6", "#EC4899", "#06B6D4"};
        return palette[Math.abs(idx) % palette.length];
    }

    private String normalizeYoloVocabWord(String raw) {
        String low = raw.trim().toLowerCase(Locale.ROOT);
        if ("computer mouse".equals(low)) return "mouse";
        if ("computer keyboard".equals(low)) return "keyboard";
        if ("computer monitor".equals(low) || "tv".equals(low)) return "monitor";
        if ("mobile phone".equals(low) || "cell phone".equals(low)) return "smartphone";
        if ("couch".equals(low)) return "sofa";
        if ("footwear".equals(low)) return "shoe";
        if ("aircraft".equals(low)) return "airplane";
        if ("coffee cup".equals(low)) return "cup";
        return low;
    }

    private record GlossaryEntry(
            String word,
            String ipa,
            String cefr,
            String category,
            String meaningVi,
            String meaningEn,
            String exampleEn,
            String exampleVi
    ) {}

    private static final Map<String, GlossaryEntry> TOEIC_VISION_GLOSSARY = buildToeicVisionGlossary();

    private static Map<String, GlossaryEntry> buildToeicVisionGlossary() {
        Map<String, GlossaryEntry> map = new HashMap<>();
        try (InputStream in = SmartDictionaryService.class.getResourceAsStream("/toeic_vision_glossary.json")) {
            if (in != null) {
                ObjectMapper mapper = new ObjectMapper();
                JsonNode root = mapper.readTree(in);
                if (root != null && root.isObject()) {
                    Iterator<Map.Entry<String, JsonNode>> fields = root.fields();
                    while (fields.hasNext()) {
                        Map.Entry<String, JsonNode> entry = fields.next();
                        JsonNode n = entry.getValue();
                        String word = n.path("word").asText(entry.getKey());
                        GlossaryEntry ge = new GlossaryEntry(
                                word,
                                n.path("ipa").asText("/" + word + "/"),
                                n.path("cefr").asText("B1"),
                                n.path("category").asText("Everyday Object"),
                                n.path("meaningVi").asText(word),
                                n.path("meaningEn").asText(word),
                                n.path("exampleEn").asText("We can see a " + word + " in the photo."),
                                n.path("exampleVi").asText("Trong ảnh có thể thấy " + word + ".")
                        );
                        map.put(entry.getKey().trim().toLowerCase(Locale.ROOT), ge);
                    }
                }
            }
        } catch (Exception ex) {
            logger.warn("Failed to load /toeic_vision_glossary.json: {}", ex.getMessage());
        }
        List<GlossaryEntry> entries = List.of(
                new GlossaryEntry("person", "/ˈpɜːrsən/", "A1", "People & Workplace", "người / nhân viên", "a human individual", "A person is reviewing documents at the desk.", "Một người đang xem tài liệu tại bàn làm việc."),
                new GlossaryEntry("laptop", "/ˈlæptɒp/", "A2", "Office & Technology", "máy tính xách tay", "a portable computer", "She brought her laptop to the morning briefing.", "Cô ấy mang máy tính xách tay tới buổi họp sáng."),
                new GlossaryEntry("keyboard", "/ˈkiːbɔːrd/", "A2", "Office & Technology", "bàn phím", "a set of keys for typing on a computer", "Please clean the wireless keyboard before leaving.", "Vui lòng lau sạch bàn phím không dây trước khi về."),
                new GlossaryEntry("mouse", "/maʊs/", "A2", "Office & Technology", "chuột máy tính", "a handheld computer pointing device", "Move the cursor using the optical mouse.", "Di chuyển con trỏ bằng chuột quang."),
                new GlossaryEntry("monitor", "/ˈmɒnɪtər/", "B1", "Office & Technology", "màn hình máy tính", "a display screen connected to a computer", "The analyst uses a dual monitor setup for spreadsheets.", "Chuyên viên phân tích dùng hai màn hình để xem bảng tính."),
                new GlossaryEntry("printer", "/ˈprɪntər/", "B1", "Office & Technology", "máy in", "a machine that prints text or images onto paper", "The network printer on the second floor needs paper.", "Máy in mạng ở tầng hai đang cần thêm giấy."),
                new GlossaryEntry("desk", "/desk/", "A1", "Office Furniture", "bàn làm việc", "a table with a flat surface for office work", "Leave the signed contract on my desk.", "Hãy để bản hợp đồng đã ký trên bàn làm việc của tôi."),
                new GlossaryEntry("chair", "/tʃer/", "A1", "Office Furniture", "ghế ngồi", "a separate seat for one person", "Several chairs are arranged around the conference table.", "Nhiều chiếc ghế được xếp quanh bàn họp."),
                new GlossaryEntry("book", "/bʊk/", "A1", "Study & Documents", "quyển sách", "a bound set of printed pages", "The training handbook sits next to the reference book.", "Sổ tay đào tạo nằm cạnh quyển sách tham khảo."),
                new GlossaryEntry("notebook", "/ˈnoʊtbʊk/", "A2", "Study & Documents", "sổ tay ghi chép", "a small book of blank or ruled pages for writing notes", "He jotted down the action items in his notebook.", "Anh ấy ghi nhanh các đầu việc vào sổ tay."),
                new GlossaryEntry("pen", "/pen/", "A1", "Study & Documents", "bút mực / bút bi", "an instrument for writing with ink", "Could you lend me a pen to sign the receipt?", "Bạn cho tôi mượn cây bút để ký biên lai nhé?"),
                new GlossaryEntry("briefcase", "/ˈbriːfkeɪs/", "B1", "Office & Business", "cặp táp công sở", "a flat rectangular bag for carrying business documents", "The consultant carried a leather briefcase into the lobby.", "Chuyên gia tư vấn xách cặp da bước vào sảnh."),
                new GlossaryEntry("backpack", "/ˈbækpæk/", "A2", "Travel & Commute", "ba lô", "a bag carried on the back with shoulder straps", "Her backpack holds a charger and travel itinerary.", "Ba lô của cô ấy đựng sạc và lịch trình di chuyển."),
                new GlossaryEntry("clock", "/klɒk/", "A1", "Office & Daily Life", "đồng hồ treo tường", "a device for measuring and showing time", "The wall clock shows it is nearly noon.", "Đồng hồ treo tường chỉ sắp đến trưa."),
                new GlossaryEntry("lamp", "/læmp/", "A2", "Office Furniture", "đèn bàn / đèn chiếu sáng", "a device for giving light", "Turn on the desk lamp while reading fine print.", "Hãy bật đèn bàn khi đọc chữ nhỏ."),
                new GlossaryEntry("telephone", "/ˈtelɪfoʊn/", "A2", "Office & Technology", "điện thoại bàn", "a system or device for transmitting voice over distance", "The receptionist answered the office telephone promptly.", "Lễ tân nhấc điện thoại văn phòng ngay lập tức."),
                new GlossaryEntry("smartphone", "/ˈsmɑːrtfoʊn/", "A2", "Office & Technology", "điện thoại thông minh", "a mobile phone with computing and internet features", "Scan the QR code with your smartphone camera.", "Quét mã QR bằng camera điện thoại thông minh."),
                new GlossaryEntry("camera", "/ˈkæmərə/", "A2", "Technology & Media", "máy ảnh", "a device for recording visual images", "Inspectors carry a digital camera during site audits.", "Thanh tra viên mang theo máy ảnh số khi kiểm tra hiện trường."),
                new GlossaryEntry("headphones", "/ˈhedfoʊnz/", "B1", "Technology & Media", "tai nghe chụp tai", "a pair of earphones joined by a band over the head", "Wearing headphones helps focus during listening practice.", "Đeo tai nghe giúp tập trung khi luyện nghe."),
                new GlossaryEntry("microphone", "/ˈmaɪkrəfoʊn/", "B1", "Conference & Media", "micro / ống nói", "an instrument converting sound waves into electrical signals", "Please test the microphone before the keynote starts.", "Vui lòng thử micro trước khi bài phát biểu bắt đầu."),
                new GlossaryEntry("glasses", "/ˈɡlæsɪz/", "A2", "Personal Items", "kính đeo mắt", "frames bearing lenses worn in front of the eyes", "She adjusted her glasses before reading the report.", "Cô ấy chỉnh lại kính trước khi đọc báo cáo."),
                new GlossaryEntry("tie", "/taɪ/", "A2", "Business Attire", "cà vạt", "a strip of fabric worn around the neck under a collar", "Attendees were asked to wear a suit and tie.", "Người tham dự được yêu cầu mặc vest và thắt cà vạt."),
                new GlossaryEntry("suit", "/suːt/", "B1", "Business Attire", "bộ vest công sở", "a set of outer clothes made of the same fabric", "He wore a navy suit to the client presentation.", "Anh ấy mặc bộ vest xanh navy đến buổi thuyết trình."),
                new GlossaryEntry("hat", "/hæt/", "A1", "Apparel", "mũ / nón", "a shaped covering for the head", "Visitors wear protective headwear outdoors.", "Khách tham quan đội mũ khi đi ngoài trời."),
                new GlossaryEntry("helmet", "/ˈhelmɪt/", "B1", "Safety & Industry", "mũ bảo hộ / mũ bảo hiểm", "a hard protective head covering worn at construction sites", "Every engineer must wear a safety helmet in the plant.", "Mọi kỹ sư đều phải đội mũ bảo hộ trong nhà máy."),
                new GlossaryEntry("watch", "/wɒtʃ/", "A2", "Personal Items", "đồng hồ đeo tay", "a small timepiece worn on the wrist", "He checked his watch between interviews.", "Anh ấy xem đồng hồ đeo tay giữa các buổi phỏng vấn."),
                new GlossaryEntry("umbrella", "/ʌmˈbrelə/", "A2", "Everyday & Weather", "cây dù / ô", "a folding canopy used for protection against rain", "Passengers carried umbrellas across the plaza.", "Hành khách che ô đi qua quảng trường."),
                new GlossaryEntry("shoe", "/ʃuː/", "A1", "Apparel", "giày", "a covering for the foot", "Polished leather shoes match formal office wear.", "Giày da đánh bóng hợp với trang phục công sở."),
                new GlossaryEntry("handbag", "/ˈhændbæɡ/", "B1", "Personal Items", "túi xách tay", "a small bag used to carry personal belongings", "Please keep your handbag beside your seat.", "Vui lòng để túi xách cạnh chỗ ngồi của bạn."),
                new GlossaryEntry("suitcase", "/ˈsuːtkeɪs/", "B1", "Travel & Business", "vali du lịch / công tác", "a case with a handle for carrying clothes when traveling", "Her suitcase was tagged at the airport counter.", "Vali của cô ấy được dán thẻ ở quầy sân bay."),
                new GlossaryEntry("cup", "/kʌp/", "A1", "Breakroom & Dining", "cốc / tách", "a small open container for drinking", "Pour hot tea carefully into the ceramic cup.", "Rót trà nóng cẩn thận vào chiếc tách sứ."),
                new GlossaryEntry("coffee cup", "/ˈkɒfi kʌp/", "A2", "Breakroom & Dining", "cốc cà phê", "a cup designed for serving coffee", "A coffee cup rests beside the open agenda.", "Một cốc cà phê đặt cạnh lịch họp đang mở."),
                new GlossaryEntry("bottle", "/ˈbɒtəl/", "A1", "Breakroom & Dining", "chai nước", "a narrow-necked container for liquids", "Complimentary water bottles are provided in the seminar room.", "Nước đóng chai miễn phí được chuẩn bị sẵn trong phòng hội thảo."),
                new GlossaryEntry("bowl", "/boʊl/", "A2", "Dining", "cái tô / bát", "a round deep dish used for food", "The salad bowl is placed at the center of the table.", "Tô salad được đặt ở giữa bàn."),
                new GlossaryEntry("plate", "/pleɪt/", "A2", "Dining", "cái đĩa", "a flat dish from which food is eaten", "Waiters stacked clean plates near the buffet.", "Nhân viên phục vụ xếp đĩa sạch cạnh quầy buffet."),
                new GlossaryEntry("fork", "/fɔːrk/", "A2", "Dining", "cái nĩa", "an implement with prongs used for eating", "Place the fork to the left of the plate.", "Đặt chiếc nĩa ở bên trái cái đĩa."),
                new GlossaryEntry("knife", "/naɪf/", "A2", "Dining", "con dao", "a cutting tool with a blade fixed in a handle", "The butter knife was set next to the bread basket.", "Dao phết bơ được đặt cạnh giỏ bánh mì."),
                new GlossaryEntry("spoon", "/spuːn/", "A2", "Dining", "cái thìa / muỗng", "an oval-bowled utensil for stirring or eating soup", "Use the small spoon for stirring coffee.", "Dùng thìa nhỏ để khuấy cà phê."),
                new GlossaryEntry("dining table", "/ˈdaɪnɪŋ ˈteɪbəl/", "A2", "Furniture", "bàn ăn / bàn họp", "a table used for meals or group meetings", "Colleagues gathered around the wooden table after the workshop.", "Đồng nghiệp quây quần quanh chiếc bàn gỗ sau hội thảo."),
                new GlossaryEntry("sofa", "/ˈsoʊfə/", "A2", "Lounge & Lobby", "ghế sô-pha", "a long upholstered seat with back and arms", "Guests waited on the leather sofa in reception.", "Khách ngồi đợi trên ghế sô-pha da tại quầy lễ tân."),
                new GlossaryEntry("bed", "/bed/", "A1", "Hotel & Hospitality", "giường", "a piece of furniture for sleep or rest", "The hotel room features a king-size bed and balcony.", "Phòng khách sạn có giường cỡ lớn và ban công."),
                new GlossaryEntry("refrigerator", "/rɪˈfrɪdʒəreɪtər/", "B1", "Kitchen & Appliance", "tủ lạnh", "an appliance keeping food cold", "Store fresh dairy inside the breakroom refrigerator.", "Bảo quản sữa tươi trong tủ lạnh phòng nghỉ."),
                new GlossaryEntry("microwave", "/ˈmaɪkrəweɪv/", "B1", "Kitchen & Appliance", "lò vi sóng", "an electric oven using electromagnetic waves to heat food", "Employees heat lunch using the office microwave.", "Nhân viên hâm bữa trưa bằng lò vi sóng văn phòng."),
                new GlossaryEntry("oven", "/ˈʌvən/", "A2", "Kitchen & Appliance", "lò nướng", "an enclosed compartment for baking or roasting", "Fresh pastries came straight out of the bakery oven.", "Bánh nướng mới ra lò từ lò nướng tiệm bánh."),
                new GlossaryEntry("sink", "/sɪŋk/", "B1", "Kitchen & Facility", "bồn rửa", "a fixed basin with water supply and drain", "Please rinse mugs at the pantry sink.", "Vui lòng tráng cốc tại bồn rửa khu pantry."),
                new GlossaryEntry("potted plant", "/ˈpɒtɪd plænt/", "B1", "Office Decor", "cây cảnh trong chậu", "an indoor plant grown in a container", "Green potted plants brighten the open-plan office.", "Cây cảnh trồng chậu làm sáng không gian văn phòng mở."),
                new GlossaryEntry("vase", "/veɪs/", "B1", "Decor & Hospitality", "bình hoa", "a decorative container holding cut flowers", "A glass vase of flowers greets visitors at reception.", "Một bình hoa thủy tinh đón khách ở quầy lễ tân."),
                new GlossaryEntry("whiteboard", "/ˈwaɪtbɔːrd/", "B1", "Office & Training", "bảng trắng", "a wipeable white board used for presentations", "The project timeline was sketched on the whiteboard.", "Tiến độ dự án được phác thảo trên bảng trắng."),
                new GlossaryEntry("scissors", "/ˈsɪzərz/", "B1", "Office Supplies", "cái kéo", "a cutting instrument with two pivoted blades", "Keep the packaging scissors in the supply drawer.", "Cất kéo cắt bao bì trong ngăn tủ văn phòng phẩm."),
                new GlossaryEntry("car", "/kɑːr/", "A1", "Transport & TOEIC Part 1", "xe ô tô", "a four-wheeled motor vehicle", "Several cars are parked along the office boulevard.", "Nhiều xe ô tô đang đỗ dọc đại lộ văn phòng."),
                new GlossaryEntry("bus", "/bʌs/", "A1", "Transport & Commute", "xe buýt", "a large public road vehicle carrying passengers", "The shuttle bus departs every fifteen minutes.", "Xe buýt trung chuyển khởi hành mỗi 15 phút."),
                new GlossaryEntry("train", "/treɪn/", "A2", "Transport & Travel", "tàu hỏa / tàu điện", "a series of connected railway carriages", "Commuters boarded the express train at platform two.", "Hành khách lên chuyến tàu tốc hành tại sân ga số hai."),
                new GlossaryEntry("airplane", "/ˈerpleɪn/", "A2", "Travel & Aviation", "máy bay", "a powered flying vehicle with wings", "The airplane is taxiing toward the international terminal.", "Máy bay đang lăn bánh về phía nhà ga quốc tế."),
                new GlossaryEntry("bicycle", "/ˈbaɪsɪkəl/", "A2", "Transport & Outdoors", "xe đạp", "a two-wheeled vehicle powered by pedals", "Bikes are parked neatly near the bicycle rack.", "Xe đạp được xếp gọn gần giá để xe."),
                new GlossaryEntry("truck", "/trʌk/", "B1", "Logistics & Warehouse", "xe tải", "a large motor vehicle for transporting cargo", "Workers are unloading crates from a delivery truck.", "Công nhân đang dỡ kiện hàng từ xe tải giao hàng."),
                new GlossaryEntry("bench", "/bentʃ/", "B1", "Outdoors & Park", "ghế dài công viên", "a long seat for several people, typically made of wood or metal", "Tourists are resting on a wooden bench near the fountain.", "Du khách đang nghỉ trên ghế dài bằng gỗ gần đài phun nước.")
        );
        for (GlossaryEntry e : entries) {
            map.putIfAbsent(e.word().toLowerCase(Locale.ROOT), e);
        }
        if (map.containsKey("cup")) map.putIfAbsent("coffee cup", map.get("cup"));
        if (map.containsKey("smartphone")) {
            map.putIfAbsent("cell phone", map.get("smartphone"));
            map.putIfAbsent("mobile phone", map.get("smartphone"));
        }
        if (map.containsKey("mouse")) map.putIfAbsent("computer mouse", map.get("mouse"));
        if (map.containsKey("keyboard")) map.putIfAbsent("computer keyboard", map.get("keyboard"));
        if (map.containsKey("monitor")) {
            map.putIfAbsent("computer monitor", map.get("monitor"));
            map.putIfAbsent("tv", map.get("monitor"));
        }
        if (map.containsKey("sofa")) map.putIfAbsent("couch", map.get("sofa"));
        if (map.containsKey("shoe")) map.putIfAbsent("footwear", map.get("shoe"));
        if (map.containsKey("airplane")) map.putIfAbsent("aircraft", map.get("airplane"));
        return Collections.unmodifiableMap(map);
    }
}
