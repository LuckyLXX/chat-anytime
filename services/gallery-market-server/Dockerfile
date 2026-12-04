FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY src ./src

ENV HOST=0.0.0.0
ENV PORT=8788
ENV DATA_DIR=/data
ENV MARKET_NAME="ChatAnyTime 作品市场"

VOLUME ["/data"]
EXPOSE 8788

CMD ["node", "src/server.mjs"]
