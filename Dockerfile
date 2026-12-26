# WR Link — Clinical QC Report (Production Dockerfile)
FROM node:22-alpine

# ติดตั้ง tzdata สำหรับ Asia/Bangkok ให้เวลาตรงกับฐานข้อมูล HI / MariaDB
RUN apk add --no-cache tzdata

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3003 \
    TZ=Asia/Bangkok

WORKDIR /app

# ติดตั้งเฉพาะ production dependencies (ใช้ layer cache)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# คัดลอกซอร์สโค้ดและไฟล์ static
COPY src ./src
COPY public ./public
COPY database ./database
COPY scripts ./scripts

RUN chown -R node:node /app
USER node

EXPOSE 3003

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3003) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.js"]
