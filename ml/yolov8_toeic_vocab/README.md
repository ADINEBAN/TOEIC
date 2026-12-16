# YOLOv8n Custom Dataset — Nhận diện nhiều từ vựng TOEIC qua Camera

Pipeline gồm 2 phần tách biệt giúp VPS chạy nhẹ bằng CPU mà không cần cài PyTorch (~2.5 GB) vào server:

1. **Train & Export ONNX (Google Colab GPU / máy cá nhân):**
   - Bộ lớp từ vựng TOEIC: [`toeic_classes.yaml`](toeic_classes.yaml) (**387 lớp đồ vật thông dụng & TOEIC Part 1**: văn phòng, công nghệ, đồ gia dụng, thực phẩm, trang phục, phương tiện, công cụ, động vật...).
   - Chuẩn bị dataset từ Open Images V7 / COCO + gộp ảnh tự gán nhãn:
     ```bash
     python prepare_dataset.py --source openimages --split train --max-samples 12000 --out ./dataset
     ```
   - Train `YOLOv8n`, đánh giá (`mAP@50`, `Precision`, `Recall`, `confusion_matrix.png`), xuất `.onnx`:
     ```bash
     python train_yolov8_toeic.py --data ./dataset/data.yaml --epochs 50 --imgsz 640
     ```
   - Hoặc mở trực tiếp [`TOEIC_YOLOv8n_Colab.ipynb`](TOEIC_YOLOv8n_Colab.ipynb) trên Google Colab (T4 GPU miễn phí) rồi tải `yolov8n_toeic_vocab.onnx` về.

2. **Deploy model `.onnx` lên server (không cần rebuild Docker):**
   Chép `yolov8n_toeic_vocab.onnx` (và tùy chọn `yolov8n_toeic_vocab.labels.json`) vào thư mục `/opt/toeic/data/models/` trên VPS Azure:
   ```powershell
   ssh -i "$env:USERPROFILE\.ssh\toeic-server_key.pem" azureuser@toeic-trainer-api.koreacentral.cloudapp.azure.com "mkdir -p /opt/toeic/data/models"
   scp -i "$env:USERPROFILE\.ssh\toeic-server_key.pem" .\exports\yolov8n_toeic_vocab.onnx azureuser@toeic-trainer-api.koreacentral.cloudapp.azure.com:/opt/toeic/data/models/yolov8n_toeic_vocab.onnx
   ```
   Backend tự động ưu tiên mô hình **YOLOv8n ONNX** (`yolo_vocab_bridge.py`), trả về nhiều vật thể + tọa độ khung chuẩn hóa `bbox` (`x1, y1, x2, y2`), ghép IPA/nghĩa Việt/ví dụ từ bảng `vocabularies`, và app vẽ khung màu + nhãn `%` tương tác ngay lên ảnh.
