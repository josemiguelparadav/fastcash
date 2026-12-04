# Imagen para Cloud Run (Firebase). La base SQLite se respalda en Cloud Storage con Litestream.
FROM node:22-slim
ARG LITESTREAM_VERSION=0.3.13
ADD https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-v${LITESTREAM_VERSION}-linux-amd64.tar.gz /tmp/litestream.tar.gz
RUN tar -C /usr/local/bin -xzf /tmp/litestream.tar.gz && rm /tmp/litestream.tar.gz
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production DB_PATH=/var/lib/fastcash/fastcash.db TRUST_PROXY=1 COOKIE_SECURE=1
RUN mkdir -p /var/lib/fastcash && chmod +x deploy/iniciar.sh
CMD ["deploy/iniciar.sh"]
