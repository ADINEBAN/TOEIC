package org.example.backend.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.Setter;

@Entity
@Table(name = "grammars")
@Getter
@Setter
public class Grammar extends BaseEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, length = 255)
    private String title;

    @Column(columnDefinition = "TEXT", nullable = false)
    private String content;

    @Column(columnDefinition = "TEXT")
    private String tips;

    @Column(columnDefinition = "TEXT")
    private String example;

    @Column(name = "category", nullable = false, length = 60)
    private String category = "GENERAL";

    @Column(name = "category_label", nullable = false, length = 100)
    private String categoryLabel = "Ngữ pháp TOEIC";

    @Column(name = "difficulty_level", nullable = false, length = 20)
    private String difficultyLevel = "B1";

    @Column(name = "sort_order", nullable = false)
    private Integer sortOrder = 100;

    @Column(name = "examples_json", columnDefinition = "LONGTEXT")
    private String examplesJson;

    @Column(name = "exercises_json", columnDefinition = "LONGTEXT")
    private String exercisesJson;

    @Column(name = "is_active", nullable = false)
    private Boolean active = true;
}
