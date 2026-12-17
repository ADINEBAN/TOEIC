package org.example.backend.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.example.backend.dto.response.ImageObjectRecognitionResponse;
import org.example.backend.entity.Vocabulary;
import org.example.backend.entity.VocabularyTopic;
import org.example.backend.repository.DictionaryCacheEntryRepository;
import org.example.backend.repository.UserDictionaryHistoryRepository;
import org.example.backend.repository.UserRepository;
import org.example.backend.repository.VocabularyRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Pageable;
import org.springframework.mock.web.MockMultipartFile;

import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class SmartDictionaryYoloServiceTest {

    @Mock
    private VocabularyRepository vocabularyRepository;
    @Mock
    private DictionaryCacheEntryRepository dictionaryCacheEntryRepository;
    @Mock
    private UserDictionaryHistoryRepository userDictionaryHistoryRepository;
    @Mock
    private UserRepository userRepository;

    @Test
    void recognizeObjectsFromImageUsesCustomYoloBoxesAndEnrichesToeicCatalog() throws Exception {
        VocabularyTopic officeTopic = new VocabularyTopic();
        officeTopic.setId(5L);
        officeTopic.setName("Office & Tech");

        Vocabulary laptopVocab = new Vocabulary();
        laptopVocab.setId(101L);
        laptopVocab.setWord("laptop");
        laptopVocab.setIpa("/ˈlæp.tɒp/");
        laptopVocab.setMeaningVi("máy tính xách tay (DB)");
        laptopVocab.setDifficultyLevel("A2");
        laptopVocab.setTopic(officeTopic);

        Vocabulary printerVocab = new Vocabulary();
        printerVocab.setId(102L);
        printerVocab.setWord("printer");
        printerVocab.setIpa("/ˈprɪn.tər/");
        printerVocab.setMeaningVi("máy in văn phòng");
        printerVocab.setDifficultyLevel("B1");
        printerVocab.setTopic(officeTopic);

        when(vocabularyRepository.findByWordInIgnoreCase(anyCollection()))
                .thenReturn(List.of(laptopVocab));
        when(vocabularyRepository.findSameTopicNeighbors(eq(5L), eq(101L), any(Pageable.class)))
                .thenReturn(List.of(printerVocab));

        ObjectMapper mapper = new ObjectMapper();
        JsonNode mockYoloOutput = mapper.readTree("""
                {
                  "status": "OK",
                  "engine": "YOLOV8_ONNX",
                  "modelName": "yolov8n_toeic_vocab.onnx",
                  "imageWidth": 1280,
                  "imageHeight": 960,
                  "inferenceMs": 36,
                  "detections": [
                    {
                      "classId": 1,
                      "label": "laptop",
                      "confidence": 0.945,
                      "bbox": {"x1": 0.10, "y1": 0.22, "x2": 0.56, "y2": 0.84},
                      "boxColor": "#2563EB"
                    },
                    {
                      "classId": 2,
                      "label": "keyboard",
                      "confidence": 0.861,
                      "bbox": {"x1": 0.58, "y1": 0.51, "x2": 0.90, "y2": 0.88},
                      "boxColor": "#10B981"
                    },
                    {
                      "classId": 3,
                      "label": "computer mouse",
                      "confidence": 0.774,
                      "bbox": {"x1": 0.91, "y1": 0.55, "x2": 0.98, "y2": 0.80},
                      "boxColor": "#F59E0B"
                    },
                    {
                      "classId": 18,
                      "label": "stapler",
                      "confidence": 0.712,
                      "bbox": {"x1": 0.22, "y1": 0.12, "x2": 0.34, "y2": 0.24},
                      "boxColor": "#8B5CF6"
                    }
                  ]
                }
                """);

        SmartDictionaryService service = spy(new SmartDictionaryService(
                vocabularyRepository,
                dictionaryCacheEntryRepository,
                userDictionaryHistoryRepository,
                userRepository,
                mapper
        ));
        doReturn(mockYoloOutput).when(service).executeYoloBridge(any(Path.class));

        MockMultipartFile photo = new MockMultipartFile(
                "file",
                "workspace.jpg",
                "image/jpeg",
                new byte[]{1, 2, 3, 4}
        );

        ImageObjectRecognitionResponse res = service.recognizeObjectsFromImage(photo);
        assertEquals("YOLOV8_CUSTOM_ONNX", res.getSource());
        assertEquals("yolov8n_toeic_vocab.onnx", res.getModelName());
        assertEquals(1280, res.getImageWidth());
        assertEquals(960, res.getImageHeight());

        assertNotNull(res.getPrimaryObject());
        assertEquals("laptop", res.getPrimaryObject().getWord());
        assertEquals(101L, res.getPrimaryObject().getVocabularyId());
        assertEquals("#2563EB", res.getPrimaryObject().getBoxColor());
        assertNotNull(res.getPrimaryObject().getBbox());
        assertEquals(0.10, res.getPrimaryObject().getBbox().getX1(), 0.0001);

        assertEquals(3, res.getDetectedObjects().size());
        assertEquals("keyboard", res.getDetectedObjects().get(0).getWord());
        assertEquals("bàn phím", res.getDetectedObjects().get(0).getMeaningVi());
        assertEquals("mouse", res.getDetectedObjects().get(1).getWord());
        assertEquals("chuột máy tính", res.getDetectedObjects().get(1).getMeaningVi());
        assertEquals("stapler", res.getDetectedObjects().get(2).getWord());
        assertEquals("cái dập ghim", res.getDetectedObjects().get(2).getMeaningVi());

        assertEquals(1, res.getRelatedWords().size());
        assertEquals("printer", res.getRelatedWords().get(0).getWord());
    }

    @Test
    void hybridPipelineDropsOverlappingGhostBoxAndRefinesWithOpenAiKeepingYoloBoxes() throws Exception {
        when(vocabularyRepository.findByWordInIgnoreCase(anyCollection())).thenReturn(List.of());

        ObjectMapper mapper = new ObjectMapper();
        JsonNode mockYoloOutput = mapper.readTree("""
                {
                  "status": "OK",
                  "engine": "YOLOV8_ONNX",
                  "modelName": "yolov8n_toeic_vocab.onnx",
                  "imageWidth": 1000,
                  "imageHeight": 600,
                  "detections": [
                    {
                      "classId": 14,
                      "label": "bird",
                      "confidence": 0.83,
                      "bbox": {"x1": 0.20, "y1": 0.40, "x2": 0.45, "y2": 0.72},
                      "boxColor": "#2563EB"
                    },
                    {
                      "classId": 88,
                      "label": "flag",
                      "confidence": 0.27,
                      "bbox": {"x1": 0.21, "y1": 0.41, "x2": 0.44, "y2": 0.71},
                      "boxColor": "#8B5CF6"
                    },
                    {
                      "classId": 55,
                      "label": "tree",
                      "confidence": 0.53,
                      "bbox": {"x1": 0.60, "y1": 0.08, "x2": 0.88, "y2": 0.96},
                      "boxColor": "#10B981"
                    }
                  ]
                }
                """);

        String mockOpenAiRefinedJson = """
                {
                  "refinedBoxes": [
                    {
                      "boxIndex": 0,
                      "keep": true,
                      "isPrimary": true,
                      "word": "eagle",
                      "ipa": "/ˈiː.ɡəl/",
                      "partOfSpeech": "noun",
                      "cefrLevel": "B1",
                      "meaningVi": "đại bàng",
                      "meaningEn": "a large bird of prey with broad wings",
                      "exampleSentence": "A bald eagle soared above the misty pine forest.",
                      "exampleTranslation": "Một con đại bàng đầu trắng sải cánh trên khu rừng thông mù sương.",
                      "category": "Nature & Wildlife",
                      "confidence": 0.94
                    },
                    {
                      "boxIndex": 1,
                      "keep": true,
                      "isPrimary": false,
                      "word": "pine tree",
                      "ipa": "/paɪn triː/",
                      "partOfSpeech": "noun",
                      "cefrLevel": "A2",
                      "meaningVi": "cây thông",
                      "meaningEn": "an evergreen tree with needle-shaped leaves",
                      "exampleSentence": "Tall pine trees stood through the morning fog.",
                      "exampleTranslation": "Những cây thông cao vươn lên giữa màn sương sớm.",
                      "category": "Nature",
                      "confidence": 0.89
                    }
                  ],
                  "missedObjects": [],
                  "sceneDescriptionEn": "An eagle flies across a misty evergreen mountain forest.",
                  "sceneDescriptionVi": "Một con đại bàng đang sải cánh bay qua khu rừng thông mù sương.",
                  "relatedWords": [
                    {"word": "wing", "meaningVi": "đôi cánh", "partOfSpeech": "noun"},
                    {"word": "mist", "meaningVi": "sương mù", "partOfSpeech": "noun"}
                  ]
                }
                """;

        SmartDictionaryService service = spy(new SmartDictionaryService(
                vocabularyRepository,
                dictionaryCacheEntryRepository,
                userDictionaryHistoryRepository,
                userRepository,
                mapper
        ));
        org.springframework.test.util.ReflectionTestUtils.setField(service, "openAiApiKey", "sk-test-key");
        doReturn(mockYoloOutput).when(service).executeYoloBridge(any(Path.class));
        doReturn(mockOpenAiRefinedJson).when(service).callOpenAiVisionRefineYoloBoxes(anyString(), anyList());

        MockMultipartFile photo = new MockMultipartFile("file", "eagle.jpg", "image/jpeg", new byte[]{1, 2, 3, 4});
        ImageObjectRecognitionResponse res = service.recognizeObjectsFromImage(photo);

        assertEquals("YOLOV8_CUSTOM_ONNX", res.getSource());
        assertEquals("yolov8n_toeic_vocab.onnx", res.getModelName());
        assertNotNull(res.getPrimaryObject());
        assertEquals("eagle", res.getPrimaryObject().getWord());
        assertEquals("đại bàng", res.getPrimaryObject().getMeaningVi());
        assertEquals(0.20, res.getPrimaryObject().getBbox().getX1(), 0.0001);
        assertEquals(1, res.getDetectedObjects().size());
        assertEquals("pine tree", res.getDetectedObjects().get(0).getWord());
        assertEquals(0.60, res.getDetectedObjects().get(0).getBbox().getX1(), 0.0001);
        assertEquals(2, res.getRelatedWords().size());
    }

    @Test
    void hybridPipelineParsesArrayBboxAndFallsBackToFullVisionWhenEmpty() throws Exception {
        when(vocabularyRepository.findByWordInIgnoreCase(anyCollection())).thenReturn(List.of());

        ObjectMapper mapper = new ObjectMapper();
        JsonNode mockYoloOutput = mapper.readTree("""
                {
                  "status": "OK",
                  "engine": "YOLOV8_ONNX",
                  "modelName": "yolov8n_toeic_vocab.onnx",
                  "imageWidth": 1000,
                  "imageHeight": 700,
                  "detections": [
                    {"classId": 1, "label": "box", "confidence": 0.36, "bbox": {"x1": 0.05, "y1": 0.10, "x2": 0.35, "y2": 0.75}, "boxColor": "#2563EB"}
                  ]
                }
                """);

        SmartDictionaryService service = spy(new SmartDictionaryService(
                vocabularyRepository,
                dictionaryCacheEntryRepository,
                userDictionaryHistoryRepository,
                userRepository,
                mapper
        ));
        org.springframework.test.util.ReflectionTestUtils.setField(service, "openAiApiKey", "sk-test-key");
        doReturn(mockYoloOutput).when(service).executeYoloBridge(any(Path.class));

        // Case 1: refinedBoxes drops all YOLO boxes, missedObjects uses array [x1, y1, x2, y2]
        doReturn("""
                {
                  "refinedBoxes": [{"boxIndex": 0, "keep": false}],
                  "missedObjects": [{"word": "glasses", "meaningVi": "kính mắt", "bbox": [0.60, 0.30, 0.95, 0.85], "confidence": 0.93}],
                  "sceneDescriptionEn": "Glasses on a dark desk.",
                  "sceneDescriptionVi": "Cặp kính mắt trên bàn tối.",
                  "relatedWords": [{"word": "lens", "meaningVi": "tròng kính", "partOfSpeech": "noun"}]
                }
                """).when(service).callOpenAiVisionRefineYoloBoxes(anyString(), anyList());

        MockMultipartFile photo = new MockMultipartFile("file", "desk.jpg", "image/jpeg", new byte[]{1, 2, 3});
        ImageObjectRecognitionResponse res1 = service.recognizeObjectsFromImage(photo);
        assertEquals("glasses", res1.getPrimaryObject().getWord());
        assertEquals(0.60, res1.getPrimaryObject().getBbox().getX1(), 0.0001);
        assertEquals(0.85, res1.getPrimaryObject().getBbox().getY2(), 0.0001);

        // Case 2: refinement produces 0 usable boxes -> falls back to full OpenAI Vision preserving model badge
        doReturn("""
                {"refinedBoxes": [{"boxIndex": 0, "keep": false}], "missedObjects": []}
                """).when(service).callOpenAiVisionRefineYoloBoxes(anyString(), anyList());
        doReturn("""
                {
                  "primaryObject": {
                    "word": "phone stand",
                    "meaningVi": "giá đỡ điện thoại",
                    "confidence": 0.95,
                    "bbox": {"x1": 0.05, "y1": 0.10, "x2": 0.35, "y2": 0.75}
                  },
                  "detectedObjects": [],
                  "sceneDescriptionEn": "A phone stand on a desk.",
                  "sceneDescriptionVi": "Một giá đỡ điện thoại trên bàn.",
                  "relatedWords": []
                }
                """).when(service).callOpenAiVision(anyString());

        ImageObjectRecognitionResponse res2 = service.recognizeObjectsFromImage(photo);
        assertEquals("YOLOV8_CUSTOM_ONNX", res2.getSource());
        assertEquals("yolov8n_toeic_vocab.onnx", res2.getModelName());
        assertEquals("phone stand", res2.getPrimaryObject().getWord());
    }
}
