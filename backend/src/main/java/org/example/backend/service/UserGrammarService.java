package org.example.backend.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.example.backend.dto.response.FavoriteGrammarTitleResponse;
import org.example.backend.dto.response.UserGrammarResponse;
import org.example.backend.entity.Grammar;
import org.example.backend.entity.User;
import org.example.backend.entity.UserFavoriteGrammar;
import org.example.backend.enums.ErrorCode;
import org.example.backend.exception.AppException;
import org.example.backend.repository.GrammarRepository;
import org.example.backend.repository.UserFavoriteGrammarRepository;
import org.example.backend.repository.UserRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class UserGrammarService {

    private static final Logger logger = LoggerFactory.getLogger(UserGrammarService.class);

    private final GrammarRepository grammarRepository;
    private final UserRepository userRepository;
    private final UserFavoriteGrammarRepository userFavoriteGrammarRepository;
    private final ObjectMapper objectMapper;

    @Transactional(readOnly = true)
    public List<UserGrammarResponse> getActiveGrammars(String email) {
        User user = findByEmail(email);
        List<Grammar> grammars = grammarRepository.findAllByOrderBySortOrderAscIdAsc();
        Set<Long> favoriteIds = userFavoriteGrammarRepository.findByUserIdOrderByCreatedAtDesc(user.getId())
                .stream()
                .map(ufg -> ufg.getGrammar().getId())
                .collect(Collectors.toSet());

        return grammars.stream()
                .filter(g -> Boolean.TRUE.equals(g.getActive()))
                .map(g -> toUserGrammarResponse(g, favoriteIds.contains(g.getId())))
                .collect(Collectors.toList());
    }

    @Transactional(readOnly = true)
    public UserGrammarResponse getGrammarById(String email, Long grammarId) {
        User user = findByEmail(email);
        Grammar grammar = findGrammar(grammarId);

        if (!Boolean.TRUE.equals(grammar.getActive())) {
            throw new AppException(ErrorCode.GRAMMAR_NOT_FOUND);
        }

        boolean isFavorite = userFavoriteGrammarRepository.existsByUserIdAndGrammarId(user.getId(), grammarId);
        return toUserGrammarResponse(grammar, isFavorite);
    }

    @Transactional
    public void addFavorite(String email, Long grammarId) {
        User user = findByEmail(email);
        Grammar grammar = findGrammar(grammarId);

        if (!Boolean.TRUE.equals(grammar.getActive())) {
            throw new AppException(ErrorCode.GRAMMAR_NOT_FOUND);
        }

        if (userFavoriteGrammarRepository.existsByUserIdAndGrammarId(user.getId(), grammarId)) {
            throw new AppException(ErrorCode.GRAMMAR_ALREADY_FAVORITED);
        }

        UserFavoriteGrammar favorite = new UserFavoriteGrammar();
        favorite.setUser(user);
        favorite.setGrammar(grammar);
        userFavoriteGrammarRepository.save(favorite);
    }

    @Transactional
    public void removeFavorite(String email, Long grammarId) {
        User user = findByEmail(email);
        findGrammar(grammarId);

        if (!userFavoriteGrammarRepository.existsByUserIdAndGrammarId(user.getId(), grammarId)) {
            throw new AppException(ErrorCode.GRAMMAR_NOT_FAVORITED);
        }

        userFavoriteGrammarRepository.deleteByUserIdAndGrammarId(user.getId(), grammarId);
    }

    @Transactional(readOnly = true)
    public List<UserGrammarResponse> getFavoriteGrammars(String email) {
        User user = findByEmail(email);
        List<UserFavoriteGrammar> favorites = userFavoriteGrammarRepository.findByUserIdOrderByCreatedAtDesc(user.getId());

        return favorites.stream()
                .map(ufg -> toUserGrammarResponse(ufg.getGrammar(), true))
                .collect(Collectors.toList());
    }

    @Transactional(readOnly = true)
    public List<FavoriteGrammarTitleResponse> getFavoriteTitles(String email) {
        User user = findByEmail(email);
        List<UserFavoriteGrammar> favorites = userFavoriteGrammarRepository.findByUserIdOrderByCreatedAtDesc(user.getId());

        return favorites.stream()
                .map(ufg -> {
                    FavoriteGrammarTitleResponse response = new FavoriteGrammarTitleResponse();
                    response.setId(ufg.getGrammar().getId());
                    response.setTitle(ufg.getGrammar().getTitle());
                    response.setSavedAt(ufg.getCreatedAt());
                    return response;
                })
                .collect(Collectors.toList());
    }

    private User findByEmail(String email) {
        return userRepository.findByEmail(email)
                .orElseThrow(() -> new AppException(ErrorCode.USER_NOT_FOUND));
    }

    private Grammar findGrammar(Long id) {
        return grammarRepository.findById(id)
                .orElseThrow(() -> new AppException(ErrorCode.GRAMMAR_NOT_FOUND));
    }

    private UserGrammarResponse toUserGrammarResponse(Grammar grammar, boolean isFavorite) {
        UserGrammarResponse response = new UserGrammarResponse();
        response.setId(grammar.getId());
        response.setTitle(grammar.getTitle());
        response.setCategory(grammar.getCategory() != null && !grammar.getCategory().isBlank() ? grammar.getCategory() : "GENERAL");
        response.setCategoryLabel(grammar.getCategoryLabel() != null && !grammar.getCategoryLabel().isBlank() ? grammar.getCategoryLabel() : "Ngữ pháp TOEIC");
        response.setDifficultyLevel(grammar.getDifficultyLevel() != null && !grammar.getDifficultyLevel().isBlank() ? grammar.getDifficultyLevel() : "B1");
        response.setSortOrder(grammar.getSortOrder() != null ? grammar.getSortOrder() : 100);
        response.setContent(grammar.getContent());
        response.setTips(grammar.getTips());
        response.setExample(grammar.getExample());
        response.setExamples(parseExamples(grammar.getExamplesJson(), grammar.getExample()));
        response.setExercises(parseExercises(grammar.getExercisesJson()));
        response.setActive(grammar.getActive());
        response.setIsFavorite(isFavorite);
        response.setCreatedAt(grammar.getCreatedAt());
        response.setUpdatedAt(grammar.getUpdatedAt());
        return response;
    }

    private List<UserGrammarResponse.GrammarExampleItem> parseExamples(String examplesJson, String fallbackExample) {
        if (examplesJson != null && !examplesJson.isBlank()) {
            try {
                List<UserGrammarResponse.GrammarExampleItem> parsed = objectMapper.readValue(
                        examplesJson,
                        new TypeReference<>() {}
                );
                if (parsed != null && !parsed.isEmpty()) {
                    return parsed;
                }
            } catch (Exception ex) {
                logger.warn("Failed to parse grammar examplesJson: {}", ex.getMessage());
            }
        }
        if (fallbackExample != null && !fallbackExample.isBlank()) {
            return List.of(new UserGrammarResponse.GrammarExampleItem(fallbackExample.trim(), null, null));
        }
        return Collections.emptyList();
    }

    private List<UserGrammarResponse.GrammarExerciseItem> parseExercises(String exercisesJson) {
        if (exercisesJson == null || exercisesJson.isBlank()) {
            return Collections.emptyList();
        }
        try {
            List<UserGrammarResponse.GrammarExerciseItem> parsed = objectMapper.readValue(
                    exercisesJson,
                    new TypeReference<>() {}
            );
            if (parsed == null) {
                return Collections.emptyList();
            }
            return parsed.stream()
                    .filter(item -> item != null
                            && item.getQuestion() != null && !item.getQuestion().isBlank()
                            && item.getOptions() != null && item.getOptions().size() >= 2
                            && item.getCorrectIndex() != null
                            && item.getCorrectIndex() >= 0
                            && item.getCorrectIndex() < item.getOptions().size())
                    .collect(Collectors.toList());
        } catch (Exception ex) {
            logger.warn("Failed to parse grammar exercisesJson: {}", ex.getMessage());
            return Collections.emptyList();
        }
    }
}

