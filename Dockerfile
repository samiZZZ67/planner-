FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
    tesseract-ocr \
  && python3 -m venv /opt/venv \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json requirements.txt ./

RUN npm ci --no-audit --no-fund \
  && /opt/venv/bin/pip install --no-cache-dir -r requirements.txt

COPY . .

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PYTHON_BIN=/opt/venv/bin/python \
    TESSERACT_CMD=/usr/bin/tesseract \
    PDF_EXTRACT_WORKERS=1

RUN npm run build

CMD ["npm", "start"]
