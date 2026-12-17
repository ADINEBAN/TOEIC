package org.example.backend.dto.response;

import lombok.Getter;
import lombok.Setter;

import java.time.LocalDateTime;

@Getter
@Setter
public class GrammarResponse {
    private Long id;
    private String title;
    private String category;
    private String categoryLabel;
    private String difficultyLevel;
    private Integer sortOrder;
    private String content;
    private String tips;
    private String example;
    private String examplesJson;
    private String exercisesJson;
    private Boolean active;
    private LocalDateTime createdAt;
    private LocalDateTime updatedAt;
}
