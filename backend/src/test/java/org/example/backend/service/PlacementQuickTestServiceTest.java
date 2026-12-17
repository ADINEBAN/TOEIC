package org.example.backend.service;

import org.example.backend.dto.response.PlacementQuickTestResponse;
import org.example.backend.entity.Question;
import org.example.backend.entity.QuestionOption;
import org.example.backend.repository.QuestionRepository;
import org.example.backend.repository.UserRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class PlacementQuickTestServiceTest {

    @Mock
    private QuestionRepository questionRepository;
    @Mock
    private UserRepository userRepository;
    @Mock
    private PlacementOnboardingService placementOnboardingService;

    @Test
    void excludesCorruptedDuplicateAndUnverifiedQuestions() {
        Question dupD = makeQuestion(312L, 5, "They hurt ______ in the game.", null,
                new String[]{"A", "itself", "false"},
                new String[]{"C", "Exercise 2. Xác định lỗi sai", "false"},
                new String[]{"D", "themselves", "false"},
                new String[]{"D", "Câu 11. Jane has already eaten", "true"});

        Question vnLeak = makeQuestion(112L, 5,
                "Câu 15. My brother (A) likes to practice (B) his English by talking to (C) himselves.", null,
                new String[]{"A", "likes B. his C. himselves", "true"},
                new String[]{"B", "Exercise 3. Điền một đại từ thích hợp", "false"},
                new String[]{"C", "(***Lưu ý: Mỗi chỗ trống chỉ điền MỘT từ.)", "false"},
                new String[]{"D", "tính từ sở hữu", "false"});

        Question warning = makeQuestion(313L, 5, "Employees must submit forms ______ Friday.", "WARNING",
                new String[]{"A", "by", "true"},
                new String[]{"B", "at", "false"},
                new String[]{"C", "in", "false"},
                new String[]{"D", "on", "false"});

        Question noCorrect = makeQuestion(315L, 5, "The director will ______ the proposal tomorrow.", null,
                new String[]{"A", "review", "false"},
                new String[]{"B", "reviewed", "false"},
                new String[]{"C", "reviewing", "false"},
                new String[]{"D", "reviewer", "false"});

        Question clean1 = makeQuestion(242L, 5,
                "Employees wishing to enroll should register _______ the HR portal.", null,
                new String[]{"D", "unlike", "false"},
                new String[]{"A", "through", "true"},
                new String[]{"C", "beside", "false"},
                new String[]{"B", "between", "false"});

        Question cleanDupText = makeQuestion(299L, 5,
                "Employees wishing to enroll should register _______ the HR portal.", null,
                new String[]{"A", "through", "true"},
                new String[]{"B", "between", "false"},
                new String[]{"C", "beside", "false"},
                new String[]{"D", "unlike", "false"});

        Question part2WithPlaceholderD = makeQuestion(119L, 2,
                "[Test 1 - Q7] When will the seminar begin?", null,
                new String[]{"A", "At nine o'clock.", "true"},
                new String[]{"B", "In the main hall.", "false"},
                new String[]{"C", "Yes, I registered.", "false"},
                new String[]{"D", "", "false"});

        when(questionRepository.findAllByOrderByCreatedAtDesc())
                .thenReturn(List.of(dupD, vnLeak, warning, noCorrect, clean1, cleanDupText, part2WithPlaceholderD));

        PlacementQuickTestService svc = new PlacementQuickTestService(
                questionRepository, userRepository, placementOnboardingService);

        PlacementQuickTestResponse res = svc.buildQuickTest();
        assertEquals(10, res.getQuestions().size());

        List<String> keys = res.getQuestions().stream()
                .map(PlacementQuickTestResponse.QuickTestQuestion::getQuestionKey)
                .toList();
        assertFalse(keys.contains("DB:312"));
        assertFalse(keys.contains("DB:112"));
        assertFalse(keys.contains("DB:313"));
        assertFalse(keys.contains("DB:315"));
        assertFalse(keys.contains("DB:299"));
        assertTrue(keys.contains("DB:242"));
        assertTrue(keys.contains("DB:119"));

        PlacementQuickTestResponse.QuickTestQuestion q242 = res.getQuestions().stream()
                .filter(q -> "DB:242".equals(q.getQuestionKey()))
                .findFirst()
                .orElseThrow();
        assertEquals(List.of("A", "B", "C", "D"),
                q242.getOptions().stream().map(PlacementQuickTestResponse.QuickOption::getLabel).toList());

        PlacementQuickTestResponse.QuickTestQuestion q119 = res.getQuestions().stream()
                .filter(q -> "DB:119".equals(q.getQuestionKey()))
                .findFirst()
                .orElseThrow();
        assertEquals(List.of("A", "B", "C"),
                q119.getOptions().stream().map(PlacementQuickTestResponse.QuickOption::getLabel).toList());
        assertEquals("When will the seminar begin?", q119.getQuestionText());
    }

    private Question makeQuestion(Long id, int partNo, String text, String status, String[]... opts) {
        Question q = new Question();
        q.setId(id);
        q.setPartNo(partNo);
        q.setQuestionText(text);
        q.setValidationStatus(status);
        List<QuestionOption> list = new ArrayList<>();
        for (String[] o : opts) {
            QuestionOption qo = new QuestionOption();
            qo.setQuestion(q);
            qo.setOptionLabel(o[0]);
            qo.setOptionText(o[1]);
            qo.setCorrect(Boolean.parseBoolean(o[2]));
            list.add(qo);
        }
        q.setOptions(list);
        return q;
    }
}
