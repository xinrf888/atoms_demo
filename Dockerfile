# 部署镜像在服务器上构建，只做"复制文件"（ADR-0007）。
# 构建上下文由 scripts/deploy.mjs 打包：app/ 是 Next.js standalone 输出，static/ 是 .next/static。
FROM node:24-slim

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

COPY app ./
COPY static ./.next/static
COPY public ./public
COPY seeds ./seeds

# 数据目录给非 root 用户；SQLite 文件放在挂载进来的宿主机目录里
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3000
CMD ["node", "server.js"]
