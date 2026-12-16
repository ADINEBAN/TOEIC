"""Fine-tune YOLOv8n on the custom TOEIC Vocabulary dataset, evaluate, and export ONNX.

Usage:
  python train_yolov8_toeic.py --data ./dataset/data.yaml --epochs 50 --imgsz 640
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

from ultralytics import YOLO

SCRIPT_DIR = Path(__file__).resolve().parent


def main() -> None:
    parser = argparse.ArgumentParser(description="Train custom YOLOv8n TOEIC Vocabulary model")
    parser.add_argument("--data", default=str(SCRIPT_DIR / "dataset" / "data.yaml"))
    parser.add_argument("--base-weights", default="yolov8n.pt")
    parser.add_argument("--epochs", type=int, default=50)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--device", default="0", help="'0' for GPU, 'cpu' for CPU")
    parser.add_argument("--deploy-dir", default=str(SCRIPT_DIR / "exports"))
    args = parser.parse_args()

    model = YOLO(args.base_weights)
    results = model.train(
        data=args.data,
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        patience=15,
        project=str(SCRIPT_DIR / "runs"),
        name="yolov8n_toeic_vocab",
        exist_ok=True,
        plots=True,
    )

    best_pt = Path(results.save_dir) / "weights" / "best.pt"
    best_model = YOLO(str(best_pt))

    metrics = best_model.val(data=args.data, imgsz=args.imgsz, plots=True)
    summary = {
        "mAP50": round(float(metrics.box.map50), 4),
        "mAP50_95": round(float(metrics.box.map), 4),
        "precision": round(float(metrics.box.mp), 4),
        "recall": round(float(metrics.box.mr), 4),
        "classCount": len(best_model.names),
        "saveDir": str(results.save_dir),
    }
    print("[eval] Validation Metrics:", json.dumps(summary, indent=2))

    onnx_out = best_model.export(
        format="onnx",
        imgsz=args.imgsz,
        opset=12,
        simplify=True,
        dynamic=False,
    )

    deploy_dir = Path(args.deploy_dir)
    deploy_dir.mkdir(parents=True, exist_ok=True)
    target_onnx = deploy_dir / "yolov8n_toeic_vocab.onnx"
    shutil.copy2(onnx_out, target_onnx)

    labels_path = deploy_dir / "yolov8n_toeic_vocab.labels.json"
    labels_payload = {str(k): str(v) for k, v in best_model.names.items()}
    labels_path.write_text(json.dumps(labels_payload, indent=2, ensure_ascii=False), encoding="utf-8")
    (deploy_dir / "metrics.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print(f"[export] Custom model ready at: {target_onnx}")
    print(f"[export] Labels map saved at:   {labels_path}")
    print(
        "[deploy] Copy yolov8n_toeic_vocab.onnx to backend/scripts/models/ OR VPS /opt/toeic/data/models/yolov8n_toeic_vocab.onnx"
    )


if __name__ == "__main__":
    main()
