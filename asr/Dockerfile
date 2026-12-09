FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 HF_HOME=/models
RUN pip install --no-cache-dir "onnx-asr[cpu,hub]==0.12.0" fastapi "uvicorn[standard]" python-multipart

WORKDIR /app
COPY app.py .

EXPOSE 8000
# Model (~700 MB INT8) is downloaded on first start into the /models volume.
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
