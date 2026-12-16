import argparse
import ast
import json
import os
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageOps

BOX_COLORS = [
    "#2563EB",
    "#10B981",
    "#F59E0B",
    "#8B5CF6",
    "#EC4899",
    "#06B6D4",
    "#EF4444",
    "#84CC16",
]

DEFAULT_CLASS_NAMES: Dict[int, str] = {
    0: "person",
    1: "laptop",
    2: "keyboard",
    3: "computer mouse",
    4: "monitor",
    5: "printer",
    6: "desk",
    7: "chair",
    8: "book",
    9: "notebook",
    10: "pen",
    11: "briefcase",
    12: "backpack",
    13: "clock",
    14: "lamp",
    15: "telephone",
    16: "cell phone",
    17: "camera",
    18: "headphones",
    19: "microphone",
    20: "glasses",
    21: "tie",
    22: "suit",
    23: "hat",
    24: "helmet",
    25: "watch",
    26: "umbrella",
    27: "shoe",
    28: "handbag",
    29: "suitcase",
    30: "cup",
    31: "coffee cup",
    32: "bottle",
    33: "bowl",
    34: "plate",
    35: "fork",
    36: "knife",
    37: "spoon",
    38: "dining table",
    39: "sofa",
    40: "bed",
    41: "refrigerator",
    42: "microwave",
    43: "oven",
    44: "sink",
    45: "potted plant",
    46: "vase",
    47: "whiteboard",
    48: "scissors",
    49: "car",
    50: "bus",
    51: "train",
    52: "airplane",
    53: "bicycle",
    54: "truck",
    55: "bench",
}


def resolve_model_path(explicit: Optional[str]) -> Optional[str]:
    candidates = [
        (explicit or "").strip(),
        (os.environ.get("TOEIC_YOLO_MODEL_PATH") or "").strip(),
        "/app/data/models/yolov8n_toeic_vocab.onnx",
        "/opt/toeic/data/models/yolov8n_toeic_vocab.onnx",
        os.path.join("data", "models", "yolov8n_toeic_vocab.onnx"),
        os.path.join(os.path.dirname(__file__), "models", "yolov8n_toeic_vocab.onnx"),
        os.path.join("scripts", "models", "yolov8n_toeic_vocab.onnx"),
        os.path.join("backend", "scripts", "models", "yolov8n_toeic_vocab.onnx"),
    ]
    for cand in candidates:
        if cand and os.path.isfile(cand) and os.path.getsize(cand) > 0:
            return os.path.abspath(cand)
    return None


def load_class_names(model_path: str, explicit_labels: Optional[str], session: Any) -> Dict[int, str]:
    sibling_json = os.path.splitext(model_path)[0] + ".labels.json"
    for cand in [explicit_labels, sibling_json]:
        if cand and os.path.isfile(cand):
            try:
                with open(cand, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    return {int(k): str(v).strip() for k, v in raw.items()}
                if isinstance(raw, list):
                    return {i: str(v).strip() for i, v in enumerate(raw)}
            except Exception:
                pass

    try:
        meta_map = session.get_modelmeta().custom_metadata_map or {}
        raw_names = meta_map.get("names")
        if raw_names:
            try:
                parsed = json.loads(raw_names)
            except Exception:
                parsed = ast.literal_eval(raw_names)
            if isinstance(parsed, dict):
                return {int(k): str(v).strip() for k, v in parsed.items()}
            if isinstance(parsed, list):
                return {i: str(v).strip() for i, v in enumerate(parsed)}
    except Exception:
        pass

    return dict(DEFAULT_CLASS_NAMES)


def letterbox_rgb(
    im: Image.Image, target_w: int, target_h: int
) -> Tuple[np.ndarray, float, float, float]:
    orig_w, orig_h = im.size
    ratio = min(target_w / max(1, orig_w), target_h / max(1, orig_h))
    new_w = max(1, int(round(orig_w * ratio)))
    new_h = max(1, int(round(orig_h * ratio)))

    resample = getattr(Image, "Resampling", Image).BILINEAR
    resized = im.resize((new_w, new_h), resample)

    canvas = Image.new("RGB", (target_w, target_h), (114, 114, 114))
    pad_x = (target_w - new_w) / 2.0
    pad_y = (target_h - new_h) / 2.0
    canvas.paste(resized, (int(round(pad_x)), int(round(pad_y))))

    arr = np.asarray(canvas, dtype=np.float32) / 255.0
    chw = np.transpose(arr, (2, 0, 1))[None, ...]  # [1, 3, H, W]
    return np.ascontiguousarray(chw), ratio, pad_x, pad_y


def nms_boxes(boxes: np.ndarray, scores: np.ndarray, iou_threshold: float) -> List[int]:
    if len(boxes) == 0:
        return []
    x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
    areas = np.maximum(0.0, x2 - x1) * np.maximum(0.0, y2 - y1)
    order = scores.argsort()[::-1]

    keep: List[int] = []
    while order.size > 0:
        i = int(order[0])
        keep.append(i)
        if order.size == 1:
            break
        rest = order[1:]
        xx1 = np.maximum(x1[i], x1[rest])
        yy1 = np.maximum(y1[i], y1[rest])
        xx2 = np.minimum(x2[i], x2[rest])
        yy2 = np.minimum(y2[i], y2[rest])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        union = areas[i] + areas[rest] - inter + 1e-6
        iou = inter / union
        order = rest[iou <= iou_threshold]
    return keep


def decode_yolov8_output(
    raw_out: np.ndarray,
    conf_thresh: float,
    iou_thresh: float,
) -> List[Tuple[np.ndarray, float, int]]:
    out = np.asarray(raw_out, dtype=np.float32)
    if out.ndim == 3:
        out = out[0]

    # Case A: Pre-NMS exported output [K, 6] => [x1, y1, x2, y2, score, class_id]
    if out.ndim == 2 and out.shape[1] == 6 and out.shape[0] <= 1000:
        results: List[Tuple[np.ndarray, float, int]] = []
        for row in out:
            score = float(row[4])
            if score >= conf_thresh:
                results.append((row[:4], score, int(row[5])))
        results.sort(key=lambda item: item[1], reverse=True)
        return results

    # Case B: Standard YOLOv8 head output [4 + num_classes, num_anchors] -> transpose to [num_anchors, 4 + C]
    if out.ndim == 2 and out.shape[0] < out.shape[1]:
        out = out.T

    if out.ndim != 2 or out.shape[1] < 5:
        return []

    boxes_cxcywh = out[:, :4]
    class_scores = out[:, 4:]
    class_ids = np.argmax(class_scores, axis=1)
    scores = class_scores[np.arange(len(class_scores)), class_ids]

    mask = scores >= conf_thresh
    if not np.any(mask):
        return []

    boxes_cxcywh = boxes_cxcywh[mask]
    scores = scores[mask]
    class_ids = class_ids[mask]

    cx, cy, w, h = (
        boxes_cxcywh[:, 0],
        boxes_cxcywh[:, 1],
        boxes_cxcywh[:, 2],
        boxes_cxcywh[:, 3],
    )
    boxes_xyxy = np.stack([cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0], axis=1)

    # Class-aware offset NMS so overlapping distinct objects keep distinct labels
    max_wh = 4096.0
    offsets = class_ids.astype(np.float32) * max_wh
    boxes_for_nms = boxes_xyxy + offsets[:, None]
    keep = nms_boxes(boxes_for_nms, scores, iou_thresh)

    return [(boxes_xyxy[k], float(scores[k]), int(class_ids[k])) for k in keep]


def run_yolo_detection(
    image_path: str,
    model_path: Optional[str],
    labels_path: Optional[str],
    conf_thresh: float,
    iou_thresh: float,
    max_det: int,
) -> Dict[str, Any]:
    with Image.open(image_path) as raw_im:
        im = ImageOps.exif_transpose(raw_im).convert("RGB")
        orig_w, orig_h = im.size

    resolved_model = resolve_model_path(model_path)
    if not resolved_model:
        return {
            "status": "MODEL_NOT_FOUND",
            "engine": "YOLOV8_ONNX",
            "imageWidth": orig_w,
            "imageHeight": orig_h,
            "detections": [],
        }

    import onnxruntime as ort

    t0 = time.perf_counter()
    session = ort.InferenceSession(resolved_model, providers=["CPUExecutionProvider"])
    input_meta = session.get_inputs()[0]
    shape = input_meta.shape
    target_h = int(shape[2]) if len(shape) >= 4 and isinstance(shape[2], int) and shape[2] > 0 else 640
    target_w = int(shape[3]) if len(shape) >= 4 and isinstance(shape[3], int) and shape[3] > 0 else 640

    tensor, ratio, pad_x, pad_y = letterbox_rgb(im, target_w, target_h)
    outputs = session.run(None, {input_meta.name: tensor})
    raw_det = decode_yolov8_output(outputs[0], conf_thresh=conf_thresh, iou_thresh=iou_thresh)
    class_names = load_class_names(resolved_model, labels_path, session)

    detections: List[Dict[str, Any]] = []
    for box_xyxy, score, cls_id in raw_det[: max(1, max_det)]:
        x1 = (float(box_xyxy[0]) - pad_x) / ratio
        y1 = (float(box_xyxy[1]) - pad_y) / ratio
        x2 = (float(box_xyxy[2]) - pad_x) / ratio
        y2 = (float(box_xyxy[3]) - pad_y) / ratio

        nx1 = round(min(max(x1 / max(1, orig_w), 0.0), 1.0), 4)
        ny1 = round(min(max(y1 / max(1, orig_h), 0.0), 1.0), 4)
        nx2 = round(min(max(x2 / max(1, orig_w), 0.0), 1.0), 4)
        ny2 = round(min(max(y2 / max(1, orig_h), 0.0), 1.0), 4)
        if nx2 <= nx1 or ny2 <= ny1:
            continue

        label = class_names.get(cls_id, f"object_{cls_id}")
        area_ratio = round((nx2 - nx1) * (ny2 - ny1), 4)
        detections.append(
            {
                "classId": cls_id,
                "label": label,
                "confidence": round(score, 4),
                "bbox": {"x1": nx1, "y1": ny1, "x2": nx2, "y2": ny2},
                "areaRatio": area_ratio,
                "boxColor": BOX_COLORS[len(detections) % len(BOX_COLORS)],
            }
        )

    detections.sort(key=lambda d: d["confidence"], reverse=True)
    for idx, det in enumerate(detections):
        det["boxColor"] = BOX_COLORS[idx % len(BOX_COLORS)]

    elapsed_ms = int(round((time.perf_counter() - t0) * 1000))
    return {
        "status": "OK",
        "engine": "YOLOV8_ONNX",
        "modelName": os.path.basename(resolved_model),
        "imageWidth": orig_w,
        "imageHeight": orig_h,
        "inferenceMs": elapsed_ms,
        "detections": detections,
    }


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="YOLOv8n ONNX Object Vocabulary Detector")
    parser.add_argument("image_path")
    parser.add_argument("--model", default="")
    parser.add_argument("--labels", default="")
    parser.add_argument("--conf", type=float, default=0.25)
    parser.add_argument("--iou", type=float, default=0.45)
    parser.add_argument("--max-det", type=int, default=8)
    args = parser.parse_args()

    try:
        payload = run_yolo_detection(
            image_path=args.image_path,
            model_path=args.model,
            labels_path=args.labels,
            conf_thresh=args.conf,
            iou_thresh=args.iou,
            max_det=args.max_det,
        )
        print(json.dumps(payload, ensure_ascii=False))
    except Exception as exc:
        print(
            json.dumps(
                {
                    "status": "ERROR",
                    "engine": "YOLOV8_ONNX",
                    "error": str(exc),
                    "detections": [],
                },
                ensure_ascii=False,
            )
        )
        sys.exit(2)


if __name__ == "__main__":
    main()
