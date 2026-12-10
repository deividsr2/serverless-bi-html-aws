FROM node:20-slim

# Install DuckDB CLI (auto-detects amd64 / arm64)
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip ca-certificates \
  && ARCH=$(dpkg --print-architecture) \
  && if [ "$ARCH" = "arm64" ]; then DUCK_ARCH="aarch64"; else DUCK_ARCH="amd64"; fi \
  && curl -fsSL "https://github.com/duckdb/duckdb/releases/latest/download/duckdb_cli-linux-${DUCK_ARCH}.zip" -o /tmp/duckdb.zip \
  && unzip -q /tmp/duckdb.zip -d /usr/local/bin/ \
  && chmod +x /usr/local/bin/duckdb \
  && rm -rf /tmp/duckdb.zip /var/lib/apt/lists/*

WORKDIR /app

# Copy application files (zero .env or private data)
COPY package.json server.js ./
COPY public ./public
COPY demo_data ./demo_data

RUN mkdir -p /app/data /app/generated

# Safe Public Demo Mode enabled by default (zero AWS credentials required)
ENV NODE_ENV=production
ENV PORT=3050
ENV DEMO_MODE=true

EXPOSE 3050

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://localhost:3050/api/demo/status || exit 1

CMD ["node", "server.js"]
