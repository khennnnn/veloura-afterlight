FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
# Hugging Face Spaces chạy container bằng user 1000 (node); thư mục
# snapshot phòng phải ghi được, còn lại chỉ cần đọc.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production
ENV PORT=7860
EXPOSE 7860
CMD ["node","dist-server/server/index.js"]
