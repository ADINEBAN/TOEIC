package org.example.backend.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.example.backend.dto.response.UserGrammarResponse;
import org.example.backend.entity.Grammar;
import org.example.backend.entity.User;
import org.example.backend.repository.GrammarRepository;
import org.example.backend.repository.UserFavoriteGrammarRepository;
import org.example.backend.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class UserGrammarServiceTest {

    @Mock
    private GrammarRepository grammarRepository;
    @Mock
    private UserRepository userRepository;
    @Mock
    private UserFavoriteGrammarRepository userFavoriteGrammarRepository;

    @Test
    void returnsStructuredExamplesExercisesAndFallbackCleanly() {
        User user = new User();
        user.setId(7L);
        user.setEmail("learner@toeic.test");

        Grammar rich = new Grammar();
        rich.setId(1L);
        rich.setTitle("Danh từ & Cụm danh từ");
        rich.setCategory("WORD_FORMS");
        rich.setCategoryLabel("Từ loại");
        rich.setDifficultyLevel("A2");
        rich.setSortOrder(1);
        rich.setContent("Cấu trúc danh từ...");
        rich.setTips("Mẹo nhanh...");
        rich.setExample("Fallback sentence.");
        rich.setExamplesJson("""
                [
                  {"en": "All applicants must apply online.", "vi": "Mọi ứng viên phải nộp đơn trực tuyến.", "note": "applicants = N chỉ người"}
                ]
                """);
        rich.setExercisesJson("""
                [
                  {
                    "id": "noun_1",
                    "question": "Written _______ is required.",
                    "options": ["approve", "approved", "approval", "approving"],
                    "correctIndex": 2,
                    "explanation": "Sau tính từ written cần danh từ approval."
                  }
                ]
                """);
        rich.setActive(true);

        Grammar legacy = new Grammar();
        legacy.setId(2L);
        legacy.setTitle("Legacy topic");
        legacy.setContent("Legacy body");
        legacy.setExample("Single legacy example.");
        legacy.setActive(true);

        when(userRepository.findByEmail("learner@toeic.test")).thenReturn(Optional.of(user));
        when(grammarRepository.findAllByOrderBySortOrderAscIdAsc()).thenReturn(List.of(rich, legacy));
        when(userFavoriteGrammarRepository.findByUserIdOrderByCreatedAtDesc(7L)).thenReturn(List.of());

        UserGrammarService service = new UserGrammarService(
                grammarRepository,
                userRepository,
                userFavoriteGrammarRepository,
                new ObjectMapper()
        );

        List<UserGrammarResponse> list = service.getActiveGrammars("learner@toeic.test");
        assertEquals(2, list.size());

        UserGrammarResponse first = list.get(0);
        assertEquals("WORD_FORMS", first.getCategory());
        assertEquals("Từ loại", first.getCategoryLabel());
        assertEquals("A2", first.getDifficultyLevel());
        assertEquals(1, first.getExamples().size());
        assertEquals("All applicants must apply online.", first.getExamples().get(0).getEn());
        assertEquals(1, first.getExercises().size());
        assertEquals(2, first.getExercises().get(0).getCorrectIndex());

        UserGrammarResponse second = list.get(1);
        assertEquals(1, second.getExamples().size());
        assertEquals("Single legacy example.", second.getExamples().get(0).getEn());
        assertTrue(second.getExercises().isEmpty());
    }

    @Test
    void migrationV17ContainsTwelveValidGrammarTopicsWithExamplesAndExercises() throws Exception {
        Path migration = Path.of("src/main/resources/db/migration/V17__expand_toeic_grammar_curriculum.sql");
        assertTrue(Files.exists(migration), "V17 grammar migration must exist");
        String sql = Files.readString(migration, StandardCharsets.UTF_8);

        ObjectMapper mapper = new ObjectMapper();
        Pattern insertPattern = Pattern.compile("INSERT INTO grammars ");
        Matcher insM = insertPattern.matcher(sql);
        int insertCount = 0;
        while (insM.find()) insertCount++;
        assertEquals(12, insertCount, "Should seed 12 core TOEIC grammar topics");

        // Verify every JSON array literal embedded in SELECT rows parses cleanly
        Pattern jsonArrayPattern = Pattern.compile("'(\\[\\{.*?\\}\\])'", Pattern.DOTALL);
        Matcher jm = jsonArrayPattern.matcher(sql);
        int jsonCount = 0;
        while (jm.find()) {
            String unescaped = jm.group(1)
                    .replace("''", "'")
                    .replace("\\\\", "\\");
            var node = mapper.readTree(unescaped);
            assertTrue(node.isArray() && !node.isEmpty());
            jsonCount++;
        }
        // 3 UPDATEs (2 JSON cols each = 6) + 12 INSERTs (2 JSON cols each = 24) = 30 JSON arrays
        assertEquals(30, jsonCount, "All 30 examples_json & exercises_json payloads must be valid JSON");
    }
}
