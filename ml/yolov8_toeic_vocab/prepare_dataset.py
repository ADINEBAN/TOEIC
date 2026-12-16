"""Build a custom YOLOv8 dataset of TOEIC Part 1 & Everyday Vocabulary objects.

Usage:
  1) From Open Images V7 via FiftyOne (recommended - covers all 56 TOEIC classes):
     python prepare_dataset.py --source openimages --max-per-class 250 --out ./dataset

  2) From COCO 2017 via FiftyOne (smaller quick subset):
     python prepare_dataset.py --source coco --max-samples 4000 --out ./dataset

  3) Optionally merge your own labeled photos from Roboflow / LabelImg:
     python prepare_dataset.py --source openimages --extra-dir ./my_office_photos --out ./dataset
"""

from __future__ import annotations

import argparse
import os
import random
import shutil
from pathlib import Path
from typing import Dict, List

import yaml

SCRIPT_DIR = Path(__file__).resolve().parent


def load_class_spec(spec_path: Path) -> tuple[Dict[int, str], Dict[str, str]]:
    with open(spec_path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f)
    names = {int(k): str(v) for k, v in cfg["names"].items()}
    oi_map = {str(k): str(v) for k, v in cfg.get("openimages_mapping", {}).items()}
    return names, oi_map


def export_from_openimages(
    out_dir: Path,
    names: Dict[int, str],
    oi_map: Dict[str, str],
    split_name: str,
    max_per_class: int,
    max_samples: int,
    val_ratio: float,
) -> None:
    import fiftyone as fo
    import fiftyone.zoo as foz

    target_by_name = {v.lower(): k for k, v in names.items()}
    oi_classes = list(oi_map.keys())
    max_total = max(500, min(max_samples, len(oi_classes) * max_per_class))

    print(
        f"[dataset] Downloading Open Images V7 ({split_name}) for {len(oi_classes)} object classes (max_samples={max_total})..."
    )
    dataset = foz.load_zoo_dataset(
        "open-images-v7",
        split=split_name,
        label_types=["detections"],
        classes=oi_classes,
        max_samples=max_total,
        only_matching=True,
        dataset_name="toeic_oi_v7_custom",
    )

    samples = list(dataset)
    random.Random(42).shuffle(samples)
    val_cutoff = max(1, int(len(samples) * val_ratio))

    for split in ("train", "val"):
        (out_dir / "images" / split).mkdir(parents=True, exist_ok=True)
        (out_dir / "labels" / split).mkdir(parents=True, exist_ok=True)

    written = {"train": 0, "val": 0}
    for idx, sample in enumerate(samples):
        split = "val" if idx < val_cutoff else "train"
        detections = getattr(sample, "ground_truth", None)
        det_list = getattr(detections, "detections", []) if detections else []
        lines: List[str] = []
        for det in det_list:
            mapped_name = oi_map.get(det.label)
            if not mapped_name:
                continue
            cls_id = target_by_name.get(mapped_name.lower())
            if cls_id is None:
                continue
            x, y, w, h = det.bounding_box
            cx = min(max(x + w / 2.0, 0.0), 1.0)
            cy = min(max(y + h / 2.0, 0.0), 1.0)
            bw = min(max(w, 0.001), 1.0)
            bh = min(max(h, 0.001), 1.0)
            lines.append(f"{cls_id} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")

        if not lines:
            continue

        src_img = Path(sample.filepath)
        stem = f"oi_{idx:06d}"
        dst_img = out_dir / "images" / split / f"{stem}{src_img.suffix.lower()}"
        dst_lbl = out_dir / "labels" / split / f"{stem}.txt"
        shutil.copy2(src_img, dst_img)
        dst_lbl.write_text("\n".join(lines) + "\n", encoding="utf-8")
        written[split] += 1

    fo.delete_dataset("toeic_oi_v7_custom")
    print(f"[dataset] Wrote train={written['train']}, val={written['val']} labeled images.")


def export_from_coco(
    out_dir: Path,
    names: Dict[int, str],
    max_samples: int,
    val_ratio: float,
) -> None:
    import fiftyone as fo
    import fiftyone.zoo as foz

    coco_aliases = {
        "person": "person",
        "laptop": "laptop",
        "keyboard": "keyboard",
        "mouse": "computer mouse",
        "tv": "monitor",
        "chair": "chair",
        "book": "book",
        "backpack": "backpack",
        "clock": "clock",
        "cell phone": "cell phone",
        "tie": "tie",
        "umbrella": "umbrella",
        "handbag": "handbag",
        "suitcase": "suitcase",
        "cup": "cup",
        "bottle": "bottle",
        "bowl": "bowl",
        "fork": "fork",
        "knife": "knife",
        "spoon": "spoon",
        "dining table": "dining table",
        "couch": "sofa",
        "bed": "bed",
        "refrigerator": "refrigerator",
        "microwave": "microwave",
        "oven": "oven",
        "sink": "sink",
        "potted plant": "potted plant",
        "vase": "vase",
        "scissors": "scissors",
        "car": "car",
        "bus": "bus",
        "train": "train",
        "airplane": "airplane",
        "bicycle": "bicycle",
        "truck": "truck",
        "bench": "bench",
    }
    target_by_name = {v.lower(): k for k, v in names.items()}

    dataset = foz.load_zoo_dataset(
        "coco-2017",
        split="validation",
        label_types=["detections"],
        classes=list(coco_aliases.keys()),
        max_samples=max_samples,
        only_matching=True,
        dataset_name="toeic_coco_custom",
    )

    samples = list(dataset)
    random.Random(42).shuffle(samples)
    val_cutoff = max(1, int(len(samples) * val_ratio))

    for split in ("train", "val"):
        (out_dir / "images" / split).mkdir(parents=True, exist_ok=True)
        (out_dir / "labels" / split).mkdir(parents=True, exist_ok=True)

    written = {"train": 0, "val": 0}
    for idx, sample in enumerate(samples):
        split = "val" if idx < val_cutoff else "train"
        detections = getattr(sample, "ground_truth", None)
        det_list = getattr(detections, "detections", []) if detections else []
        lines: List[str] = []
        for det in det_list:
            mapped = coco_aliases.get(det.label)
            if not mapped:
                continue
            cls_id = target_by_name.get(mapped.lower())
            if cls_id is None:
                continue
            x, y, w, h = det.bounding_box
            cx = min(max(x + w / 2.0, 0.0), 1.0)
            cy = min(max(y + h / 2.0, 0.0), 1.0)
            lines.append(f"{cls_id} {cx:.6f} {cy:.6f} {max(w, 0.001):.6f} {max(h, 0.001):.6f}")
        if not lines:
            continue

        src_img = Path(sample.filepath)
        stem = f"coco_{idx:06d}"
        shutil.copy2(src_img, out_dir / "images" / split / f"{stem}{src_img.suffix.lower()}")
        (out_dir / "labels" / split / f"{stem}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        written[split] += 1

    fo.delete_dataset("toeic_coco_custom")
    print(f"[dataset] Wrote train={written['train']}, val={written['val']} COCO images.")


def merge_extra_yolo_dir(out_dir: Path, extra_dir: Path, val_ratio: float) -> None:
    if not extra_dir.exists():
        print(f"[dataset] Extra dir skipped (not found): {extra_dir}")
        return

    extra_images = sorted(
        p for p in extra_dir.rglob("*") if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}
    )
    random.Random(99).shuffle(extra_images)
    merged = 0
    for idx, img_path in enumerate(extra_images):
        lbl_candidates = [
            img_path.with_suffix(".txt"),
            img_path.parent.parent / "labels" / f"{img_path.stem}.txt",
        ]
        lbl_path = next((cand for cand in lbl_candidates if cand.is_file()), None)
        if not lbl_path:
            continue
        split = "val" if (idx % max(1, int(round(1.0 / val_ratio)))) == 0 else "train"
        stem = f"custom_{idx:05d}"
        shutil.copy2(img_path, out_dir / "images" / split / f"{stem}{img_path.suffix.lower()}")
        shutil.copy2(lbl_path, out_dir / "labels" / split / f"{stem}.txt")
        merged += 1
    print(f"[dataset] Merged {merged} custom labeled images from {extra_dir}.")


def write_data_yaml(out_dir: Path, names: Dict[int, str]) -> Path:
    data_yaml = {
        "path": str(out_dir.resolve()),
        "train": "images/train",
        "val": "images/val",
        "nc": len(names),
        "names": {int(k): v for k, v in sorted(names.items())},
    }
    yaml_path = out_dir / "data.yaml"
    with open(yaml_path, "w", encoding="utf-8") as f:
        yaml.safe_dump(data_yaml, f, sort_keys=False, allow_unicode=True)
    return yaml_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare custom YOLOv8 TOEIC Vocabulary dataset")
    parser.add_argument("--spec", default=str(SCRIPT_DIR / "toeic_classes.yaml"))
    parser.add_argument("--source", choices=["openimages", "coco"], default="openimages")
    parser.add_argument("--split", choices=["train", "validation"], default="train")
    parser.add_argument("--max-per-class", type=int, default=45)
    parser.add_argument("--max-samples", type=int, default=12000)
    parser.add_argument("--val-ratio", type=float, default=0.15)
    parser.add_argument("--extra-dir", default="", help="Optional custom Roboflow/LabelImg YOLO dir")
    parser.add_argument("--out", default=str(SCRIPT_DIR / "dataset"))
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    names, oi_map = load_class_spec(Path(args.spec))

    if args.source == "openimages":
        export_from_openimages(
            out_dir,
            names,
            oi_map,
            args.split,
            args.max_per_class,
            args.max_samples,
            args.val_ratio,
        )
    else:
        export_from_coco(out_dir, names, args.max_samples, args.val_ratio)

    if args.extra_dir:
        merge_extra_yolo_dir(out_dir, Path(args.extra_dir), args.val_ratio)

    yaml_path = write_data_yaml(out_dir, names)
    print(f"[dataset] Ready: {yaml_path}")


if __name__ == "__main__":
    main()
