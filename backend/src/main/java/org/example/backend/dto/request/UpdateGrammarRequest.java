package org.example.backend.dto.request;

import lombok.Data;

@Data
public class UpdateGrammarRequest {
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
}
