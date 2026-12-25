FROM oven/bun:1.4 AS dependencies
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM dependencies AS app
COPY . .
RUN bun run build

ENV NODE_ENV=production
EXPOSE 3100
# 直接以 Bun 进程作 1 号进程，终止信号不经中间层，应用自己的收尾流程才收得到。
CMD ["bun", "--no-env-file", "scripts/serve.ts"]

FROM dependencies AS guard
COPY --from=ghcr.io/astral-sh/uv:0.11.28 /uv /usr/local/bin/uv
ENV TALENT_PII_DIR=/opt/talent-search/pii UV_PYTHON_INSTALL_DIR=/opt/talent-search/python
COPY tsconfig.json ./
COPY scripts/install-pii.ts ./scripts/
COPY scripts/pii/ ./scripts/pii/
COPY src/kernel/concurrent.ts src/kernel/errors.ts ./src/kernel/
COPY src/platform/ai/pii-guard.ts ./src/platform/ai/
RUN bun --no-env-file scripts/install-pii.ts

FROM app AS workspace
ENV TALENT_PII_DIR=/opt/talent-search/pii
COPY --from=guard /opt/talent-search/ /opt/talent-search/
