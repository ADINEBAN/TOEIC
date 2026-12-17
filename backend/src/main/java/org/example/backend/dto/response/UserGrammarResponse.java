package org.example.backend.dto.response;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

import java.time.LocalDateTime;
import java.util.List;

@Getter
@Setter
public class UserGrammarResponse {
    private Long id;
    private String title;
    private String category;
    private String categoryLabel;
    private String difficultyLevel;
    private Integer sortOrder;
    private String content;
    private String tips;
    private String example;
    private List<GrammarExampleItem> examples;
    private List<GrammarExerciseItem> exercises;
    private Boolean active;
    private Boolean isFavorite;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class GrammarExampleItem {
        private String en;
        private String vi;
        private String note;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    public static class GrammarExerciseItem {
        private String id;
        private String question;
        private List<String> options;
        private Integer correctIndex;
        private String explanation;
    }
}

