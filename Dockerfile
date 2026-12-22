FROM oven/bun:1.4
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

ENV NODE_ENV=production
EXPOSE 3100
# 直接以 Bun 进程作 1 号进程，终止信号不经中间层，应用自己的收尾流程才收得到。
CMD ["bun", "--no-env-file", "scripts/serve.ts"]
