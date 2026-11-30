# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS models
ENV MEMOMIND_MODELS_DIR=/opt/memomind/models \
    MEMOMIND_PYTHON=/opt/memomind/python/bin/python \
    HF_HOME=/opt/memomind/models/huggingface \
    HF_HUB_DISABLE_XET=1 \
    PYTHONDONTWRITEBYTECODE=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libgomp1 python3-venv \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY scripts/prepare-speech.py scripts/speech-requirements.txt ./scripts/
RUN python3 -m venv /opt/memomind/python \
    && "$MEMOMIND_PYTHON" -m pip install --no-cache-dir --only-binary=:all: -r scripts/speech-requirements.txt \
    && "$MEMOMIND_PYTHON" scripts/prepare-speech.py \
    && rm "$MEMOMIND_MODELS_DIR/segmentation.tar.bz2"
RUN mkdir -p "$MEMOMIND_MODELS_DIR/review/runtime" \
    && curl -fsSL --retry 3 -o /tmp/llama.tar.gz https://github.com/ggml-org/llama.cpp/releases/download/b12843/llama-b12843-bin-ubuntu-x64.tar.gz \
    && echo '742c6c06c363a6f58812d3bef9862a98d3c204ee167cc22edfaa9b1b9e9d386f  /tmp/llama.tar.gz' | sha256sum -c - \
    && tar -xzf /tmp/llama.tar.gz --strip-components=1 -C "$MEMOMIND_MODELS_DIR/review/runtime" \
    && curl -fsSL --retry 3 -o "$MEMOMIND_MODELS_DIR/review/model.gguf" https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf \
    && echo "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db  $MEMOMIND_MODELS_DIR/review/model.gguf" | sha256sum -c - \
    && "$MEMOMIND_MODELS_DIR/review/runtime/llama-completion" --version

FROM node:24-trixie-slim
ENV NODE_ENV=production \
    PORT=3000 \
    MEMOMIND_BIND_ADDRESS=0.0.0.0 \
    MEMOMIND_DATA_DIR=/var/lib/memomind \
    MEMOMIND_MODELS_DIR=/opt/memomind/models \
    MEMOMIND_PYTHON=/opt/memomind/python/bin/python \
    HF_HOME=/opt/memomind/models/huggingface \
    HF_HUB_OFFLINE=1 \
    PYTHONDONTWRITEBYTECODE=1
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 python3 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /var/lib/memomind
WORKDIR /app
COPY --from=models /opt/memomind /opt/memomind
COPY public/ public/
COPY scripts/ scripts/
USER node
EXPOSE 3000
VOLUME ["/var/lib/memomind"]
CMD ["node", "scripts/preview.mjs"]
